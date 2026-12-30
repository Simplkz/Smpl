import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Req, StreamableFile, UnprocessableEntityException, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { setPrivilegedSession } from '../auth/moderator-mfa';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';
import { RequestContentType } from '../request-origin.guard';
import { cleanName } from '../research/documents/documents.controller';
import { DocumentError } from '../research/documents/lines';
import { MAX_FILE, readDocument } from '../research/documents/read-document';
import { object, one, refuse } from '../research/research-body';

// TAP-187 (ADR 0024): what the buyer's cabinet has around a request: its files, who is responsible, the goods asked for before and
// the favourite suppliers. Every rule is in the database functions of migration 124; nothing here decides who may see what.
const uuid = new ParseUUIDPipe({ version: '4' });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export interface Stored { name: string; type: string; content: Buffer }

/** Only a picture, written anew by us, has a type of its own; everything else is saved to the disk. */
export function sent({ name, type, content }: Stored) {
  const image = type === 'image', shown = encodeURIComponent(image ? `${name.replace(/\.\w+$/, '')}.jpg` : name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`);
  return new StreamableFile(content, { type: image ? 'image/jpeg' : 'application/octet-stream', length: content.length, disposition: `attachment; filename="document.${image ? 'jpg' : type}"; filename*=UTF-8''${shown}` });
}

@Controller('v1/companies/:companyId')
@UseGuards(AuthGuard)
class BuyerWorkspaceController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext(request.auth.userId, company, work); } catch (error) { return databaseError(error); }
  }

  @Get('request-goods')
  @Header('Cache-Control', 'no-store, private')
  goods(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, (client) => one(client, 'request_goods()', []));
  }

  @Get('request-people')
  @Header('Cache-Control', 'no-store, private')
  people(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => ({ items: await one(client, 'request_people()', []) }));
  }

  @Put('requests/:id/responsible')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async responsible(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const { person } = object(input, 'body', ['person']);
    if (person !== null && !(typeof person === 'string' && UUID.test(person))) refuse('responsible');
    await this.run(request, company, (client) => one(client, 'request_responsible($1, $2)', [id, person]));
  }

  @Put('suppliers/:id/favourite')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async favourite(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const { favourite } = object(input, 'body', ['favourite']);
    if (typeof favourite !== 'boolean') refuse('favourite');
    await this.run(request, company, (client) => one(client, 'supplier_favourite($1, $2)', [id, favourite]));
  }

  @Get('requests/:id/files')
  @Header('Cache-Control', 'no-store, private')
  files(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.run(request, company, async (client) => ({ items: await one(client, 'request_files_own($1)', [id]) }));
  }

  /** The same checks as for the documents of a research: the type by the bytes, no macros, a picture is written anew without its hidden data. */
  @Post('requests/:id/files')
  @RequestContentType('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE + 1, files: 1, fields: 0, parts: 1 } }))
  @Header('Cache-Control', 'no-store, private')
  async add(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @UploadedFile() file?: { buffer: Buffer; originalname: string }) {
    if (!file?.buffer.length) throw new BadRequestException({ message: 'Invalid field', field: 'file', statusCode: 400 });
    // Whose request it is comes first: a file for somebody else's request is not read.
    await this.run(request, company, (client) => one(client, 'request_files_own($1)', [id]));
    const name = cleanName(Buffer.from(file.originalname ?? '', 'latin1').toString('utf8')) || refuse('fileName');
    let read: Awaited<ReturnType<typeof readDocument>>;
    try { read = await readDocument(file.buffer); } catch (error) {
      if (error instanceof DocumentError) throw new UnprocessableEntityException({ message: 'Document not read', problem: error.code, statusCode: 422 });
      throw error;
    }
    const mark = createHash('sha256').update(file.buffer).digest();
    return { items: await this.run(request, company, (client) => one(client, 'request_file_add($1, $2, $3, $4, $5)', [id, name, read.type, read.content, mark])) };
  }

  @Delete('requests/:id/files/:file')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async drop(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('file', uuid) file: string) {
    await this.run(request, company, (client) => one(client, 'request_file_drop($1, $2)', [id, file]));
  }

  /** For the buyer and for a supplier who may see the request: the database decides. */
  @Get('requests/:id/files/:file')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async file(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('file', uuid) file: string) {
    return sent(await this.run(request, company, async (client) => (await client.query<Stored>('SELECT * FROM public.request_file($1, $2)', [id, file])).rows[0]));
  }
}

@Controller('v1/moderation/requests/:id/files')
@UseGuards(AuthGuard)
class ModerationFilesController {
  constructor(private readonly database: Database) {}

  @Get(':file')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async file(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Param('file', uuid) file: string) {
    try {
      return sent(await this.database.withCompanyContext(request.auth.userId, '', async (client) => {
        await client.query("SELECT set_config('smpl.moderation', 'on', true)");
        await setPrivilegedSession(client, request.auth.token);
        return (await client.query<Stored>('SELECT * FROM public.moderation_request_file($1, $2)', [id, file])).rows[0];
      }));
    } catch (error) { return databaseError(error); }
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [BuyerWorkspaceController, ModerationFilesController] })
export class BuyerWorkspaceModule {}
