import { Body, Controller, Delete, Get, Header, HttpCode, NotFoundException, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, Req, StreamableFile, UnprocessableEntityException, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../../auth/auth.guard';
import type { AuthenticatedRequest } from '../../auth/auth.guard';
import { Database } from '../../database';
import { databaseError } from '../../database-error';
import { RequestContentType } from '../../request-origin.guard';
import { checkDocuments, list, MAX_LINES, MAX_PRICES, object, one, pick, readLine, readPrice, readSaved, refuse, type Saved } from '../research-body';
import { readFacts, type Unit } from './facts';
import { DocumentError } from './lines';
import { MAX_FILE, readDocument, scannedPage } from './read-document';
import { doubt, MAX_PICTURES, readWords } from './recognized';

// TAP-118: documents of a research (migration 103). A file is read by rules, shown to a person, and only what the person has confirmed
// becomes prices and characteristics. The file goes to no outside service; its text is data and runs nothing.
const uuid = new ParseUUIDPipe({ version: '4' });
/** The name for people to see: no path, no control characters, no marks that turn the text around. */
// eslint-disable-next-line no-control-regex
export const cleanName = (name: string) => name.normalize('NFC').split(/[\\/]/).at(-1)!.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069"]/g, '').trim().slice(-200);

@Controller('v1/companies/:companyId/research/:id/documents')
@UseGuards(AuthGuard)
export class DocumentsController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext(request.auth.userId, company, work); } catch (error) { return databaseError(error); }
  }

  @Post()
  @RequestContentType('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE + 1, files: 1, fields: 0, parts: 1 } }))
  @Header('Cache-Control', 'no-store, private')
  async upload(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Query('kind') rawKind: unknown, @UploadedFile() file?: { buffer: Buffer; originalname: string }) {
    const kind = pick(rawKind, 'kind', ['offer', 'technical'] as const);
    if (!file?.buffer.length) return refuse('file');
    // Browsers write the name in UTF-8 and the form reader takes it for Latin-1. The name is not in the address: it may name a supplier.
    const name = cleanName(Buffer.from(file.originalname ?? '', 'latin1').toString('utf8')) || refuse('name');
    const digest = createHash('sha256').update(file.buffer).digest();
    // Rights and room first, in a short transaction of its own: reading a file holds no connection.
    const units = await this.run(request, company, async (client) => {
      await one(client, 'research_may_upload($1, $2, $3)', [id, Math.min(file.buffer.length, MAX_FILE), digest]);
      return unitNames(client);
    });
    let read: Awaited<ReturnType<typeof readDocument>>;
    try { read = await readDocument(file.buffer); } catch (error) {
      if (error instanceof DocumentError) throw new UnprocessableEntityException({ message: 'Document not read', problem: error.code, statusCode: 422 });
      throw error;
    }
    const found = readFacts(read.lines, units.map(withSpellings), kind);
    const facts = { ...found, notes: [...read.notes, ...found.notes], ...(read.pages ? { pages: read.pages } : {}) };
    return this.run(request, company, async (client) => {
      const made = await one<string>(client, 'research_add_document($1, $2, $3, $4, $5, $6, $7)', [id, kind, name, read.type, read.content, digest, facts]);
      return one(client, 'research_document($1, $2)', [id, made]);
    });
  }

  @Get(':document')
  @Header('Cache-Control', 'no-store, private')
  get(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('document', uuid) document: string) {
    return this.run(request, company, (client) => one(client, 'research_document($1, $2)', [id, document]));
  }

  /** The file as it is kept. Only a picture, written anew by us, is shown in the page; everything else is saved to the disk. */
  @Get(':document/file')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async file(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('document', uuid) document: string) {
    const { name, type, content } = await this.run(request, company, async (client) => (await client.query<{ name: string; type: string; content: Buffer }>('SELECT * FROM public.research_document_file($1, $2)', [id, document])).rows[0]);
    const image = type === 'image';
    return new StreamableFile(content, { type: image ? 'image/jpeg' : 'application/octet-stream', length: content.length, disposition: `${image ? 'inline' : 'attachment'}; filename="document.${image ? 'jpg' : type}"; filename*=UTF-8''${encodeURIComponent(image ? name.replace(/\.\w+$/, '') + '.jpg' : name).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16)}`)}` });
  }

  /** A page of a scan as a picture: to be seen beside the values and read in the browser. */
  @Get(':document/pages/:page')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async page(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('document', uuid) document: string, @Param('page', ParseIntPipe) page: number) {
    if (page < 1 || page > MAX_PICTURES) throw new NotFoundException();
    const { type, content } = await this.run(request, company, async (client) => (await client.query<{ type: string; content: Buffer }>('SELECT type, content FROM public.research_document_file($1, $2)', [id, document])).rows[0]);
    const picture = type === 'pdf' ? await scannedPage(content, page) : null;
    if (!picture) throw new NotFoundException('The page has no picture');
    return new StreamableFile(picture, { type: 'image/jpeg', length: picture.length, disposition: 'inline' });
  }

  /** The words the browser of the buyer has read from the picture; the same rules make values of them, a person confirms. */
  @Post(':document/text')
  @HttpCode(200)
  @RequestContentType('multipart/form-data')
  @UseInterceptors(FileInterceptor('words', { limits: { fileSize: 1_500_000, files: 1, fields: 0, parts: 1 } }))
  @Header('Cache-Control', 'no-store, private')
  recognized(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('document', uuid) document: string, @UploadedFile() file?: { buffer: Buffer }) {
    const lines = file ? readWords(file.buffer) : null;
    if (!lines) return refuse('words');
    return this.run(request, company, async (client) => {
      const known = await one<{ kind: 'offer' | 'technical'; found: { pages?: number } }>(client, 'research_document($1, $2)', [id, document]);
      const found = doubt(readFacts(lines, (await unitNames(client)).map(withSpellings), known.kind), lines);
      await one(client, 'research_recognize_document($1, $2, $3)', [id, document, { ...found, notes: ['recognized', ...found.notes], ...(known.found.pages ? { pages: known.found.pages } : {}) }]);
      return one(client, 'research_document($1, $2)', [id, document]);
    });
  }

  /** The person has looked through the values: they go into the research with the place they came from. */
  @Post(':document/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  confirm(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('document', uuid) document: string, @Body() input: unknown) {
    const form = object(input, 'body', ['revision', 'prices', 'lines']);
    if (!Number.isInteger(form.revision)) refuse('revision');
    const prices = list(form.prices, 'prices', MAX_PRICES).map((x, i) => ({ ...readPrice(x, `prices.${i + 1}`), checked: true as const }));
    const lines = list(form.lines, 'spec', MAX_LINES).map((x, i) => readLine(x, `spec.${i + 1}`));
    if (!prices.length && !lines.length) refuse('prices');
    if ([...prices, ...lines].some((x) => x.doc?.id !== document)) refuse('doc');
    return this.run(request, company, async (client) => {
      const saved = await one<Saved>(client, 'research_read($1)', [id]);
      const body = { ...saved.body, prices: [...saved.body.prices, ...prices], spec: { ...saved.body.spec, lines: [...saved.body.spec.lines] } };
      for (const line of lines) {
        // A characteristic that stands there empty is filled, and one with the same value gets its source; another value is never
        // overwritten: the two then contradict in the open.
        const plain = (x: { value: string; unit?: string }) => `${x.value} ${x.unit ?? ''}`.toLowerCase().replaceAll(',', '.').replace(/\s+/g, ' ').trim();
        const at = body.spec.lines.findIndex((x) => x.name.toLowerCase() === line.name.toLowerCase() && (!x.value || (!x.source && !x.doc && plain(x) === plain(line))));
        if (at >= 0) body.spec.lines[at] = { ...line, must: body.spec.lines[at].must, unit: line.unit ?? body.spec.lines[at].unit }; else body.spec.lines.push(line);
      }
      for (const x of body.spec.lines) if (x.unit === undefined) delete x.unit;
      if (body.prices.length > MAX_PRICES) refuse('prices');
      if (body.spec.lines.length > MAX_LINES) refuse('spec');
      await checkDocuments(client, id, body);
      await one(client, 'research_save($1, $2, $3, $4, $5, $6)', [id, form.revision, saved.title, saved.categoryCode, saved.context, body]);
      await one(client, 'research_confirm_document($1, $2, $3)', [id, document, prices.length + lines.length]);
      return readSaved(client, id);
    });
  }

  @Delete(':document')
  @Header('Cache-Control', 'no-store, private')
  async remove(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('document', uuid) document: string) {
    await this.run(request, company, (client) => one(client, 'research_remove_document($1, $2)', [id, document]));
    return { removed: true };
  }
}

const unitNames = async (client: PoolClient) => (await client.query<{ code: string; names: string[] }>('SELECT code, ARRAY[lower(name_ru), lower(name_kk), lower(name_en)] AS names FROM rfq_units')).rows;
/** How the units are written in offers besides their own names. */
const SPELLINGS: Record<string, string[]> = { pcs: ['штук', 'штука', 'штуки', 'ед', 'pc', 'piece'], m: ['метр', 'метров', 'пм', 'погм', 'мп', 'погонныйметр'], m2: ['м2', 'квм', 'кв.м'], kg: ['килограмм', 'кгс'], t: ['тонна', 'тонны', 'тонн', 'тн', 'tonne', 'tonnes'], m3: ['м3', 'кубм', 'куб.м', 'куб', 'кубометр', 'текшем'], l: ['литр', 'литра', 'литров', 'liter', 'litre'], pack: ['упак', 'упаковка', 'уп', 'пачка'], hour: ['час', 'часов'], job: ['усл', 'услуга'] };
const withSpellings = (x: { code: string; names: string[] }): Unit => ({ code: x.code, names: [...x.names, ...(SPELLINGS[x.code] ?? [])] });
