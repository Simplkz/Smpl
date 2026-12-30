import { Body, Controller, Delete, Get, Header, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Query, Req, UnprocessableEntityException, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { AuthRateLimit } from '../auth/auth-rate-limit';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';
import { RequestContentType } from '../request-origin.guard';
import { cleanName } from '../research/documents/documents.controller';
import { DocumentError } from '../research/documents/lines';
import { MAX_FILE, readDocument } from '../research/documents/read-document';
import { object, one, refuse } from '../research/research-body';
import { sent, type Stored } from './buyer-workspace.module';
import { readDraft, readGoods, readPaper } from './supplier-goods';

// TAP-190 (ADR 0026): the workspace of a supplier. Every rule is in the database functions of migration 126; nothing here decides who may see what.
const uuid = new ParseUUIDPipe({ version: '4' });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
interface Upload { buffer: Buffer; originalname: string }
const upload = (fields: number) => FileInterceptor('file', { limits: { fileSize: MAX_FILE + 1, files: 1, fields, parts: fields + 1, fieldSize: 2000 } });
const print = (value: string | Buffer) => createHash('sha256').update(value).digest();
const word = (value: unknown, field: string, most: number) => (value === undefined ? '' : typeof value === 'string' && value.length <= most ? value : refuse(field));

/** The same checks as for the files of a request: the type by the bytes, no macros, a picture is written anew without its hidden data. */
async function readUpload(file: Upload | undefined) {
  if (!file?.buffer.length) return refuse('file');
  const name = cleanName(Buffer.from(file.originalname ?? '', 'latin1').toString('utf8')) || refuse('fileName');
  try {
    const { type, content } = await readDocument(file.buffer);
    return { name, type, content, mark: print(file.buffer) };
  } catch (error) {
    if (error instanceof DocumentError) throw new UnprocessableEntityException({ message: 'Document not read', problem: error.code, statusCode: 422 });
    throw error;
  }
}

@Controller('v1/companies/:companyId')
@UseGuards(AuthGuard)
class SupplierWorkspaceController {
  constructor(private readonly database: Database, private readonly limits: AuthRateLimit) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext(request.auth.userId, company, work); } catch (error) { return databaseError(error); }
  }
  private call<T>(request: AuthenticatedRequest, company: string, call: string, values: unknown[] = []) {
    return this.run(request, company, (client) => one<T>(client, call, values));
  }

  // ---------- The overview and the search ----------
  @Get('supplier-counts')
  @Header('Cache-Control', 'no-store, private')
  async counts(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { counts: await this.call(request, company, 'supplier_counts()') };
  }

  @Get('supplier-figures')
  @Header('Cache-Control', 'no-store, private')
  figures(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query('months') months: unknown) {
    if (months !== undefined && !(typeof months === 'string' && /^\d{1,2}$/.test(months))) refuse('months');
    return this.call(request, company, 'supplier_figures($1)', [Number(months ?? 6)]);
  }

  /** Every open request of the feed, not only what suits the profile. */
  @Get('open-requests')
  @Header('Cache-Control', 'no-store, private')
  async open(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query() query: Record<string, unknown>) {
    return { items: await this.call(request, company, 'supplier_open_feed($1, $2, $3)', [word(query.q, 'q', 100), word(query.category, 'category', 40), word(query.region, 'region', 40)]) };
  }

  @Post('open-requests/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async openUp(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.call(request, company, 'request_open_up($1)', [id]);
  }

  // ---------- One request ----------
  @Get('feed/:id/desk')
  @Header('Cache-Control', 'no-store, private')
  desk(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.call(request, company, 'desk($1)', [id]);
  }

  @Get('offer-drafts')
  @Header('Cache-Control', 'no-store, private')
  async drafts(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { items: await this.call(request, company, 'draft_list()') };
  }

  @Put('feed/:id/draft')
  @Header('Cache-Control', 'no-store, private')
  saveDraft(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const { revision, body } = readDraft(input);
    return this.call(request, company, 'draft_save($1, $2, $3::jsonb)', [id, revision, body]);
  }

  @Delete('feed/:id/draft')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async dropDraft(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.call(request, company, 'draft_drop($1)', [id]);
  }

  @Get('feed/:id/offer/versions')
  @Header('Cache-Control', 'no-store, private')
  async versions(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return { items: await this.call(request, company, 'offer_history($1)', [id]) };
  }

  @Post('feed/:id/files')
  @RequestContentType('multipart/form-data')
  @UseInterceptors(upload(0))
  @Header('Cache-Control', 'no-store, private')
  async addFile(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @UploadedFile() file?: Upload) {
    // Whether the request is open to this company comes first: a file for a foreign request is not read.
    await this.call(request, company, 'desk($1)', [id]);
    const read = await readUpload(file);
    return { items: await this.call(request, company, 'offer_file_add($1, $2, $3, $4, $5)', [id, read.name, read.type, read.content, read.mark]) };
  }

  @Post('feed/:id/files/paper')
  @Header('Cache-Control', 'no-store, private')
  async addPaper(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const { paper } = object(input, 'body', ['paper']);
    if (typeof paper !== 'string' || !UUID.test(paper)) refuse('paper');
    return { items: await this.call(request, company, 'offer_file_paper($1, $2)', [id, paper]) };
  }

  @Delete('feed/:id/files/:file')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async dropFile(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('file', uuid) file: string) {
    await this.call(request, company, 'offer_file_drop($1, $2)', [id, file]);
  }

  /** For the supplier itself and for the buyer of the request: the database decides. */
  @Get('requests/:id/offer-files/:file')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async file(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('file', uuid) file: string) {
    return sent(await this.run(request, company, async (client) => (await client.query<Stored>('SELECT * FROM public.offer_file($1, $2)', [id, file])).rows[0]));
  }

  // ---------- The list of goods ----------
  @Get('supplier-goods')
  @Header('Cache-Control', 'no-store, private')
  goods(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query('q') q: unknown, @Query('skip') skip: unknown) {
    if (skip !== undefined && !(typeof skip === 'string' && /^\d{1,5}$/.test(skip))) refuse('skip');
    return this.call(request, company, 'goods_list($1, $2)', [word(q, 'q', 100), Number(skip ?? 0)]);
  }

  @Post('supplier-goods')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  saveGoods(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    return this.call(request, company, 'goods_save($1::jsonb)', [JSON.stringify(readGoods(input))]);
  }

  @Delete('supplier-goods/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async dropGoods(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.call(request, company, 'goods_drop($1)', [id]);
  }

  // ---------- Papers of the company ----------
  @Get('papers')
  @Header('Cache-Control', 'no-store, private')
  async papers(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { items: await this.call(request, company, 'paper_list()') };
  }

  @Post('papers')
  @RequestContentType('multipart/form-data')
  @UseInterceptors(upload(4))
  @Header('Cache-Control', 'no-store, private')
  async savePaper(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown, @UploadedFile() file?: Upload) {
    await this.call(request, company, 'paper_list()');
    // Fields of a form come as an object without a prototype.
    const about = readPaper({ ...(input as object) }), read = await readUpload(file);
    return { items: await this.call(request, company, 'paper_add($1, $2, $3, $4, $5, $6, $7, $8)', [about.kind, about.title, about.brand, about.validUntil, read.name, read.type, read.content, read.mark]) };
  }

  @Delete('papers/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async dropPaper(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.call(request, company, 'paper_drop($1)', [id]);
  }

  @Get('papers/:id/file')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async paper(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return sent(await this.run(request, company, async (client) => (await client.query<Stored>('SELECT * FROM public.paper_file($1)', [id])).rows[0]));
  }

  // ---------- An answer by a link ----------
  /** The link and the key of the browser travel in the body, never in an address. Whatever is wrong with them, the answer is the same. */
  @Post('request-links/bind')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async bind(@Req() request: AuthenticatedRequest & { ip?: string }, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const { token, key } = object(input, 'body', ['token', 'key']);
    if (typeof token !== 'string' || token.length > 1000) refuse('token');
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) refuse('key');
    await this.limits.check('guest-send', request.ip ?? 'unknown', 60);
    return this.call(request, company, 'guest_bind($1, $2)', [print(token as string), print(key as string)]);
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [SupplierWorkspaceController] })
export class SupplierWorkspaceModule {}
