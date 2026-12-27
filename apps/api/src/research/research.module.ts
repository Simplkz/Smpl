import { BadRequestException, Body, Controller, Get, Header, HttpCode, Module, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';
import { readDocumentLanguage } from '../document-language';
import { compareEquivalents, type Equivalent, MAX_EQUIVALENTS } from './equivalents';
import { type Basis, countRange, findWarnings, lineState, type Observation, priceKinds, type SpecLine } from './range';
import { pricesCsv, renderResearch, type ResearchDocument } from './report';

// TAP-104: market research of a buyer (migration 096). Private to the company, nothing is sent to suppliers or to outside services.
const uuid = new ParseUUIDPipe({ version: '4' });
const contexts = ['commercial', 'state', 'quasi', 'subsoil', 'internal'] as const;
export const MAX_PRICES = 200;
const MAX_LINES = 60;

type Form = Record<string, unknown>;
const refuse = (field: string): never => { throw new BadRequestException({ message: 'Invalid field', field, statusCode: 400 }); };
function object(value: unknown, field: string, keys: string[]): Form {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return refuse(field);
  for (const key of Object.keys(value)) if (!keys.includes(key)) refuse(`${field}.${key}`);
  return value as Form;
}
/** Trimmed text without control characters; undefined when it is empty and may be. */
function text(value: unknown, field: string, max: number, min = 0): string | undefined {
  if (value === undefined || value === null) return min ? refuse(field) : undefined;
  if (typeof value !== 'string') return refuse(field);
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  if (clean.length > max || clean.length < min) return refuse(field);
  return clean || undefined;
}
const pick = <T extends string>(value: unknown, field: string, options: readonly T[]): T => (options.includes(value as T) ? (value as T) : refuse(field));
const flag = (value: unknown, field: string): boolean => (typeof value === 'boolean' ? value : refuse(field));
function quantity(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d{1,12}(\.\d{1,3})?$/.test(value) || !/[1-9]/.test(value)) return refuse(field);
  return value;
}
export const today = () => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10); // Kazakhstan, UTC+5
function day(value: unknown, field: string, past: boolean): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return refuse(field);
  const at = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value || value < '2000-01-01' || value > '2100-01-01' || (past && value > today())) return refuse(field);
  return value;
}
/** Only what was given: the stored document has no empty names. */
const filled = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, x]) => x !== undefined)) as T;
function list(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) return refuse(field);
  return value;
}

export interface ResearchBody {
  need: { purpose?: string; conditions?: string; qty: string; unit: string; neededBy?: string; place?: string };
  spec: { lines: SpecLine[]; delivery?: string; kit?: string; warranty?: string; documents?: string };
  basis: Basis;
  prices: Observation[];
  /** TAP-115: absent when there are none, so a research saved before stays the same document. */
  equivalents?: Equivalent[];
}
function readEquivalents(value: unknown, lines: number): Equivalent[] | undefined {
  if (value === undefined) return undefined;
  const found = list(value, 'equivalents', MAX_EQUIVALENTS).map((row, i) => {
    const at = `equivalents.${i + 1}`;
    const x = object(row, at, ['name', 'source', 'checkedOn', 'answers']);
    const seen = new Set<number>();
    return filled({ name: text(x.name, `${at}.name`, 200, 2)!, source: text(x.source, `${at}.source`, 500), checkedOn: x.checkedOn ? day(x.checkedOn, `${at}.checkedOn`, true) : undefined,
      answers: list(x.answers, `${at}.answers`, MAX_LINES).map((answer) => {
        const a = object(answer, `${at}.answers`, ['line', 'meets', 'value']);
        const line = Number.isInteger(a.line) && Number(a.line) >= 1 && Number(a.line) <= lines && !seen.has(Number(a.line)) ? Number(a.line) : refuse(`${at}.answers`);
        seen.add(line);
        const meets = flag(a.meets, `${at}.answers`);
        return filled({ line, meets, value: text(a.value, `${at}.answers`, 200, meets ? 0 : 1) }); // "differs" without a word on how helps nobody
      }) });
  });
  return found.length ? found : undefined;
}
function readResearch(input: unknown, saved: boolean) {
  const form = object(input, 'body', ['title', 'categoryCode', 'context', 'need', 'spec', 'basis', 'prices', 'equivalents', ...(saved ? ['revision'] : [])]);
  const need = object(form.need, 'need', ['purpose', 'conditions', 'qty', 'unit', 'neededBy', 'place']);
  const spec = object(form.spec, 'spec', ['lines', 'delivery', 'kit', 'warranty', 'documents']);
  const basis = object(form.basis, 'basis', ['vat', 'delivery', 'maxAgeDays']);
  if (!Number.isInteger(basis.maxAgeDays) || Number(basis.maxAgeDays) < 1 || Number(basis.maxAgeDays) > 1095) refuse('maxAgeDays');
  const body: ResearchBody = {
    need: filled({ purpose: text(need.purpose, 'purpose', 2000), conditions: text(need.conditions, 'conditions', 2000), qty: quantity(need.qty, 'qty'),
      unit: text(need.unit, 'unit', 20, 1)!, neededBy: need.neededBy ? day(need.neededBy, 'neededBy', false) : undefined, place: text(need.place, 'place', 200) }),
    spec: filled({
      lines: list(spec.lines, 'spec', MAX_LINES).map((row, i) => {
        const at = `spec.${i + 1}`;
        const x = object(row, at, ['name', 'value', 'unit', 'must', 'origin', 'source', 'checkedOn']);
        return filled({ name: text(x.name, `${at}.name`, 200, 1)!, value: text(x.value, `${at}.value`, 500) ?? '', unit: text(x.unit, `${at}.unit`, 30), must: flag(x.must, `${at}.must`),
          origin: pick(x.origin, `${at}.origin`, ['need', 'system', 'source', 'unverified'] as const), source: text(x.source, `${at}.source`, 500), checkedOn: x.checkedOn ? day(x.checkedOn, `${at}.checkedOn`, true) : undefined });
      }),
      delivery: text(spec.delivery, 'delivery', 1000), kit: text(spec.kit, 'kit', 1000), warranty: text(spec.warranty, 'warranty', 1000), documents: text(spec.documents, 'documents', 1000),
    }),
    basis: { vat: pick(basis.vat, 'vat', ['included', 'excluded'] as const), delivery: pick(basis.delivery, 'delivery', ['included', 'excluded'] as const), maxAgeDays: Number(basis.maxAgeDays) },
    prices: list(form.prices, 'prices', MAX_PRICES).map((row, i) => {
      const at = `prices.${i + 1}`;
      const x = object(row, at, ['kind', 'source', 'date', 'priceMinor', 'qty', 'unit', 'vat', 'delivery', 'match', 'note', 'skip']);
      if (typeof x.priceMinor !== 'string' || !/^[1-9]\d{0,14}$/.test(x.priceMinor)) refuse(`${at}.priceMinor`);
      return filled({ kind: pick(x.kind, `${at}.kind`, priceKinds), source: text(x.source, `${at}.source`, 300, 2)!, date: day(x.date, `${at}.date`, true), priceMinor: x.priceMinor as string,
        qty: quantity(x.qty, `${at}.qty`), unit: text(x.unit, `${at}.unit`, 20, 1)!, vat: pick(x.vat, `${at}.vat`, ['included', 'excluded', 'unknown'] as const),
        delivery: pick(x.delivery, `${at}.delivery`, ['included', 'excluded', 'unknown'] as const), match: pick(x.match, `${at}.match`, ['same', 'analog', 'unknown'] as const),
        note: text(x.note, `${at}.note`, 500), skip: text(x.skip, `${at}.skip`, 300) });
    }),
  };
  const equivalents = readEquivalents(form.equivalents, body.spec.lines.length);
  if (equivalents) body.equivalents = equivalents;
  return { title: text(form.title, 'title', 200, 3)!, categoryCode: text(form.categoryCode, 'categoryCode', 60, 1)!, context: pick(form.context, 'context', contexts), body,
    revision: saved ? (Number.isInteger(form.revision) ? Number(form.revision) : refuse('revision')) : null };
}
const count = (body: ResearchBody) => ({ ...countRange(body.prices, body.basis, body.need, today()), warnings: findWarnings(body), lines: body.spec.lines.map(lineState),
  ...(body.equivalents ? { equivalents: compareEquivalents(body.spec.lines, body.equivalents) } : {}) });

interface Saved { id: string; title: string; categoryCode: string; context: string; body: ResearchBody; revision: number }
interface Fixed extends Omit<Saved, 'revision'> { no: number; status: string; result: ReturnType<typeof count>; createdAt: string; remarks: ResearchDocument['remarks'] }

@Controller('v1/companies/:companyId/research')
@UseGuards(AuthGuard)
class ResearchController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try {
      return await this.database.withCompanyContext(request.auth.userId, company, work);
    } catch (error) {
      return databaseError(error);
    }
  }
  private async one<T>(client: PoolClient, call: string, values: unknown[]): Promise<T> {
    return (await client.query<{ x: T }>(`SELECT public.${call} AS x`, values)).rows[0].x;
  }
  private async read(client: PoolClient, id: string) {
    const found = await this.one<Saved>(client, 'research_read($1)', [id]);
    return { ...found, result: count(found.body) };
  }

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => ({ items: await this.one(client, 'research_list()', []) }));
  }

  @Post()
  @Header('Cache-Control', 'no-store, private')
  create(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const x = readResearch(input, false);
    return this.run(request, company, async (client) => this.read(client, await this.one(client, 'research_save(NULL, NULL, $1, $2, $3, $4)', [x.title, x.categoryCode, x.context, x.body])));
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store, private')
  get(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.run(request, company, (client) => this.read(client, id));
  }

  @Put(':id')
  @Header('Cache-Control', 'no-store, private')
  save(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const x = readResearch(input, true);
    return this.run(request, company, async (client) => {
      await this.one(client, 'research_save($1, $2, $3, $4, $5, $6)', [id, x.revision, x.title, x.categoryCode, x.context, x.body]);
      return this.read(client, id);
    });
  }

  @Put(':id/archive')
  @Header('Cache-Control', 'no-store, private')
  archive(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const away = flag(object(input, 'body', ['archived']).archived, 'archived');
    return this.run(request, company, async (client) => {
      await this.one(client, 'research_archive($1, $2)', [id, away]);
      return { archived: away };
    });
  }

  /** Fixes the saved content with its figures. The figures are counted here, never taken from the page. */
  @Post(':id/versions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  fix(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const { revision } = object(input, 'body', ['revision']);
    if (!Number.isInteger(revision)) refuse('revision');
    return this.run(request, company, async (client) => {
      const found = await this.read(client, id);
      return { no: await this.one<number>(client, 'research_fix($1, $2, $3)', [id, revision, found.result]) };
    });
  }

  @Get(':id/versions/:no')
  @Header('Cache-Control', 'no-store, private')
  version(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number) {
    return this.run(request, company, (client) => this.one(client, 'research_version($1, $2)', [id, no]));
  }

  @Post(':id/versions/:no/remarks')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  remark(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Body() input: unknown) {
    const form = object(input, 'body', ['kind', 'remark']);
    const kind = pick(form.kind, 'kind', ['comment', 'approved', 'returned'] as const);
    const remark = text(form.remark, 'remark', 2000, kind === 'approved' ? 0 : 1) ?? null;
    return this.run(request, company, (client) => this.one(client, 'research_remark($1, $2, $3, $4)', [id, no, kind, remark]));
  }

  /** A version as a file: the figures of that version, not of today. */
  private async file(request: AuthenticatedRequest, company: string, id: string, no: number): Promise<ResearchDocument> {
    const found = await this.run(request, company, async (client) => {
      const version = await this.one<Fixed>(client, 'research_version($1, $2)', [id, no]);
      const { rows: [names] } = await client.query(`SELECT (SELECT jsonb_build_object('ru', name_ru, 'kk', name_kk) FROM rfq_categories WHERE code = $1) AS category,
        (SELECT jsonb_object_agg(code, jsonb_build_object('ru', name_ru, 'kk', name_kk)) FROM rfq_units) AS units`, [version.categoryCode]);
      return { ...version, ...names };
    });
    return { ...found, trial: process.env.DEMO_MODE === 'on' };
  }

  @Get(':id/versions/:no/table.csv')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async csv(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    const language = readDocumentLanguage(lang);
    return new StreamableFile(pricesCsv(await this.file(request, company, id, no), language), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="klick-research-v${no}-table.csv"` });
  }

  @Get(':id/versions/:no/report.pdf')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdf(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    const language = readDocumentLanguage(lang);
    return new StreamableFile(await renderResearch(await this.file(request, company, id, no), language), { type: 'application/pdf', disposition: `attachment; filename="klick-research-v${no}.pdf"` });
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [ResearchController] })
export class ResearchModule {}
