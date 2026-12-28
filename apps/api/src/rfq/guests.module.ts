import { Body, Controller, Get, Header, HttpCode, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Req, StreamableFile, UnprocessableEntityException, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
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
import { DocumentError } from '../research/documents/lines';
import { MAX_FILE, readDocument } from '../research/documents/read-document';
import { cleanName } from '../research/documents/documents.controller';
import { object, one, refuse, today } from '../research/research-body';
import { CONSENT_VERSION, endOf, type GuestAnswer, lacks, type Question, readAnswer, readContact, readQuestions } from './guests';

// TAP-149: an answer by a one-time link without an account (migration 115). The link and the key of the browser travel in the body or in
// headers, never in an address. Whatever is wrong with them, the answer is the same.
const uuid = new ParseUUIDPipe({ version: '4' });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
interface Incoming { ip?: string; headers: Record<string, string | string[] | undefined> }
interface Look { revision: number; partialAllowed: boolean; items: Array<{ lineNo: number; analogsAllowed: boolean }>; questions: { version: number; items: Question[] } | null; answer: GuestAnswer | null }
const print = (value: string) => createHash('sha256').update(value).digest();
const secretOf = (value: unknown, field: string) => (typeof value === 'string' && value.length <= 1000 ? value : refuse(field));
/** A key is made by the browser of the supplier: 32 random bytes. Anything else is no key. */
const keyOf = (value: unknown) => (typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) ? print(value) : null);

@Controller('v1/public/guest-answers')
class GuestController {
  constructor(private readonly database: Database, private readonly limits: AuthRateLimit) {}

  private async run<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext('', '', work); } catch (error) { return databaseError(error); }
  }

  @Post('look')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async look(@Req() request: Incoming, @Body() input: unknown) {
    const x = object(input, 'body', ['token', 'key']), token = print(secretOf(x.token, 'token')), key = keyOf(x.key);
    await this.limits.check('invite-look', request.ip ?? 'unknown', 120);
    // Without the feature the link shows what it always did.
    const found = await this.run(async (client) => (await one<Look | null>(client, 'guest_look($1, $2)', [token, key])) ?? one<object | null>(client, 'invite_peek($1)', [token]));
    if (!found) throw new NotFoundException('Invitation not found');
    return found;
  }

  @Post('send')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async send(@Req() request: Incoming, @Body() input: unknown) {
    const x = object(input, 'body', ['token', 'key', 'submission', 'revision', 'questions', 'contact', 'answer', 'consent']);
    const token = print(secretOf(x.token, 'token')), key = keyOf(x.key) ?? refuse('key'), submission = typeof x.submission === 'string' && UUID.test(x.submission) ? x.submission : refuse('submission');
    if (!Number.isInteger(x.revision) || !Number.isInteger(x.questions)) refuse('revision');
    // Who only refuses leaves no contacts, so there is nothing to agree to.
    const refusing = object(x.answer, 'answer', ['decline', 'items', 'deliveryMode', 'deliveryCostMinor', 'vat', 'leadDays', 'validUntil', 'paymentTerms', 'prepayPercent', 'paymentDays', 'warrantyMonths', 'comment', 'answers']).decline !== undefined;
    if (!refusing && x.consent !== true) refuse('consent');
    await this.limits.check('guest-send', request.ip ?? 'unknown', 60);
    return this.run(async (client) => {
      const about = await one<Look | null>(client, 'guest_look($1, $2)', [token, key]);
      if (!about) throw new NotFoundException('Invitation not found');
      const contact = refusing ? null : readContact(x.contact);
      // An answer to an earlier revision is refused by the database, whatever its lines are.
      const { body, words } = about.revision === x.revision && (about.questions?.version ?? 0) === x.questions ? readAnswer(x.answer, about, today()) : { body: null, words: {} };
      const made = await one<GuestAnswer>(client, 'guest_send($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [token, key, submission, x.revision, x.questions, contact ?? {}, body ?? {}, contact ? { ...words, company: contact.company, person: contact.person } : words, endOf(body?.validUntil ?? null), refusing ? 'none' : CONSENT_VERSION]);
      return { answer: made };
    });
  }

  @Post('withdraw')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async withdraw(@Req() request: Incoming, @Body() input: unknown) {
    const x = object(input, 'body', ['token', 'key']), token = print(secretOf(x.token, 'token')), key = keyOf(x.key);
    await this.limits.check('guest-send', request.ip ?? 'unknown', 60);
    await this.run((client) => one(client, 'guest_withdraw($1, $2)', [token, key]));
  }

  /** The same checks as for the documents of a research: the type by the bytes, no macros, a picture is written anew. */
  @Post('files')
  @RequestContentType('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE + 1, files: 1, fields: 0, parts: 1 } }))
  @Header('Cache-Control', 'no-store, private')
  async file(@Req() request: Incoming, @UploadedFile() file?: { buffer: Buffer; originalname: string }) {
    const token = print(secretOf(request.headers['x-klick-link'], 'token')), key = keyOf(request.headers['x-klick-key']);
    await this.limits.check('guest-send', request.ip ?? 'unknown', 60);
    if (!file?.buffer.length) return refuse('file');
    // Whose it is comes first: nobody's file is read for a stranger.
    if (!(await this.run((client) => one<Look | null>(client, 'guest_look($1, $2)', [token, key])))?.answer) throw new NotFoundException('Invitation not found');
    const name = cleanName(Buffer.from(file.originalname ?? '', 'latin1').toString('utf8')) || refuse('name');
    let read: Awaited<ReturnType<typeof readDocument>>;
    try { read = await readDocument(file.buffer); } catch (error) {
      if (error instanceof DocumentError) throw new UnprocessableEntityException({ message: 'Document not read', problem: error.code, statusCode: 422 });
      throw error;
    }
    return { files: await this.run((client) => one(client, 'guest_add_file($1, $2, $3, $4, $5, $6)', [token, key, name, read.type, read.content, print(file.buffer.toString('base64'))])) };
  }

  @Post('files/drop')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async drop(@Req() request: Incoming, @Body() input: unknown) {
    const x = object(input, 'body', ['token', 'key', 'file']), file = typeof x.file === 'string' && UUID.test(x.file) ? x.file : refuse('file');
    await this.limits.check('guest-send', request.ip ?? 'unknown', 60);
    await this.run((client) => one(client, 'guest_drop_file($1, $2, $3)', [print(secretOf(x.token, 'token')), keyOf(x.key), file]));
  }
}

@Controller('v1/companies/:companyId/requests/:id')
@UseGuards(AuthGuard)
class GuestAnswersController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext(request.auth.userId, company, work); } catch (error) { return databaseError(error); }
  }

  @Get('guest-answers')
  @Header('Cache-Control', 'no-store, private')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.run(request, company, async (client) => {
      const found = await one<{ enabled: boolean; items: GuestAnswer[] }>(client, 'guest_answers($1)', [id]);
      return { ...found, items: found.items.map((x) => ({ ...x, lacks: x.body && !x.body.decline ? lacks(x.body) : [] })) };
    });
  }

  /** Only a picture, written anew by us, is shown in the page; everything else is saved to the disk. */
  @Get('guest-answers/files/:file')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async file(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('file', uuid) file: string) {
    const { name, type, content } = await this.run(request, company, async (client) => (await client.query<{ name: string; type: string; content: Buffer }>('SELECT * FROM public.guest_file($1, $2)', [id, file])).rows[0]);
    const image = type === 'image', shown = encodeURIComponent(image ? `${name.replace(/\.\w+$/, '')}.jpg` : name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`);
    return new StreamableFile(content, { type: image ? 'image/jpeg' : 'application/octet-stream', length: content.length, disposition: `attachment; filename="document.${image ? 'jpg' : type}"; filename*=UTF-8''${shown}` });
  }

  @Put('questions')
  @Header('Cache-Control', 'no-store, private')
  questions(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const items = readQuestions(object(input, 'body', ['items']).items), words = Object.fromEntries(items.flatMap((q, i) => [q.label, ...(q.options ?? [])].map((x, n) => [`items.${i + 1}.${n ? 'options' : 'label'}${n > 1 ? n : ''}`, x])));
    return this.run(request, company, (client) => one(client, 'guest_questions($1, $2, $3)', [id, JSON.stringify(items), words]));
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [GuestController, GuestAnswersController] })
export class GuestsModule {}
