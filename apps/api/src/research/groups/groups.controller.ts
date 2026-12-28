import { BadRequestException, Body, Controller, Get, Header, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../../auth/auth.guard';
import type { AuthenticatedRequest } from '../../auth/auth.guard';
import { Database } from '../../database';
import { databaseError } from '../../database-error';
import { readDocumentLanguage } from '../../document-language';
import { passportDocx, passportPdf, passportXlsx } from '../passport-files';
import type { ResearchDocument } from '../report';
import { checkDocuments, contexts, count, flag, list, MAX_PRICES, object, one, pick, readPrice, readResearch, refuse, text, today } from '../research-body';
import { groupPassport, type GroupDocument } from './group-passport';
import { type Position, row, total } from './total';

// TAP-119: a purchase of many positions (migration 104, ADR 0009). A position is an ordinary research; here is what belongs to the
// whole list: making it, the sum, prices of one offer for several positions, versions, the passport and the way to one price request.
const uuid = new ParseUUIDPipe({ version: '4' });
export const MAX_POSITIONS = 50;

interface Group { id: string; title: string; context: string; archived: boolean; positions: Position[]; versions: Array<{ no: number; status: string; createdAt: string; title: string; positions: Array<{ id: string; no: number }> }> }
type Version = Omit<GroupDocument, 'trial' | 'units' | 'positions'> & { positions: Array<{ id: string; no: number }>; current: boolean };

/** Positions as a list gives them: a name, a section, a quantity, characteristics. The rest of a research starts empty. */
function readItems(input: unknown, common: { context: string; place?: unknown; neededBy?: unknown }) {
  const items = list(input, 'items', MAX_POSITIONS);
  if (!items.length) refuse('items');
  return items.map((value, i) => {
    const at = `items.${i + 1}`, x = object(value, at, ['title', 'categoryCode', 'qty', 'unit', 'lines']);
    try {
      const { title, categoryCode, body } = readResearch({ title: x.title, categoryCode: x.categoryCode, context: common.context, prices: [], need: { qty: x.qty, unit: x.unit, place: common.place, neededBy: common.neededBy },
        spec: { lines: x.lines ?? [] }, basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 } }, false);
      if (body.spec.lines.some((line) => line.doc)) refuse('lines');
      return { title, categoryCode, body };
    } catch (error) {
      if (error instanceof BadRequestException) refuse(`${at}.${(error.getResponse() as { field?: string }).field ?? ''}`);
      throw error;
    }
  });
}
async function readGroup(client: PoolClient, id: string) {
  const found = await one<Group>(client, 'research_group_read($1)', [id]);
  const live = found.positions.filter((x) => !x.archived), rows = live.map((x) => row(x, count(x.body, x.categoryCode)));
  return { found, live, rows, page: { id: found.id, title: found.title, context: found.context, archived: found.archived, rows, result: { total: total(rows), asOf: today() },
    // What a page needs to spread an offer over the positions, without the rest of their content.
    positions: live.map((x) => ({ id: x.id, no: x.no, title: x.title, unit: x.body.need.unit, revision: x.revision, place: x.body.need.place, context: x.context })),
    removed: found.positions.filter((x) => x.archived).map((x) => ({ id: x.id, no: x.no, title: x.title })), versions: found.versions.map(({ no, status, createdAt }) => ({ no, status, createdAt })), 
    documents: await one<unknown[]>(client, 'research_documents_of($1)', [id]) } };
}

@Controller('v1/companies/:companyId/research/groups')
@UseGuards(AuthGuard)
export class GroupsController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext(request.auth.userId, company, work); } catch (error) { return databaseError(error); }
  }

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => ({ items: await one(client, 'research_group_list()', []) }));
  }

  @Post()
  @Header('Cache-Control', 'no-store, private')
  create(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const form = object(input, 'body', ['title', 'context', 'place', 'neededBy', 'items']);
    const title = text(form.title, 'title', 200, 3), context = pick(form.context, 'context', contexts);
    const items = readItems(form.items, { context, place: form.place, neededBy: form.neededBy });
    return this.run(request, company, async (client) => {
      const id = await one<string>(client, 'research_group_create($1, $2)', [title, context]);
      await one(client, 'research_group_add($1, $2)', [id, JSON.stringify(items)]);
      return (await readGroup(client, id)).page;
    });
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store, private')
  get(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.run(request, company, async (client) => (await readGroup(client, id)).page);
  }

  @Post(':id/positions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  add(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const form = object(input, 'body', ['place', 'neededBy', 'items']);
    // The context is the list's own: the database puts it on every position.
    const items = readItems(form.items, { context: 'internal', place: form.place, neededBy: form.neededBy });
    return this.run(request, company, async (client) => {
      await one(client, 'research_group_add($1, $2)', [id, JSON.stringify(items)]);
      return (await readGroup(client, id)).page;
    });
  }

  @Put(':id')
  @Header('Cache-Control', 'no-store, private')
  async change(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const form = object(input, 'body', ['title', 'archived']);
    if (form.title === undefined && form.archived === undefined) refuse('title');
    const title = form.title === undefined ? null : text(form.title, 'title', 200, 3), away = form.archived === undefined ? null : flag(form.archived, 'archived');
    await this.run(request, company, (client) => one(client, 'research_group_change($1, $2, $3)', [id, title, away]));
    return { saved: true };
  }

  /** One offer, prices for several positions: the person has said which line is for which position. All of them or none. */
  @Post(':id/documents/:document/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  confirm(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('document', uuid) document: string, @Body() input: unknown) {
    const given = list(object(input, 'body', ['positions']).positions, 'positions', MAX_POSITIONS);
    const seen = new Set<string>();
    const positions = given.map((value, i) => {
      const at = `positions.${i + 1}`, x = object(value, at, ['id', 'revision', 'prices']);
      if (typeof x.id !== 'string' || seen.has(x.id)) refuse(`${at}.id`);
      if (!Number.isInteger(x.revision)) refuse(`${at}.revision`);
      seen.add(x.id as string);
      const prices = list(x.prices, `${at}.prices`, MAX_PRICES).map((y, k) => ({ ...readPrice(y, `${at}.prices.${k + 1}`), checked: true as const }));
      if (!prices.length || prices.some((y) => y.doc?.id !== document)) refuse(`${at}.prices`);
      return { id: x.id as string, revision: x.revision as number, prices };
    });
    if (!positions.length) refuse('positions');
    return this.run(request, company, async (client) => {
      const { positions: own } = await one<Group>(client, 'research_group_read($1)', [id]);
      let added = 0;
      for (const { id: place, revision, prices } of positions) {
        const saved = own.find((x) => x.id === place && !x.archived) ?? refuse('positions');
        const body = { ...saved.body, prices: [...saved.body.prices, ...prices] };
        if (body.prices.length > MAX_PRICES) refuse('prices');
        await checkDocuments(client, place, body);
        await one(client, 'research_save($1, $2, $3, $4, $5, $6)', [place, revision, saved.title, saved.categoryCode, saved.context, body]);
        await one(client, "research_log($1, 'saved', $2)", [place, String(revision + 1)]);
        added += prices.length;
      }
      await one(client, 'research_confirm_document($1, $2, $3)', [id, document, added]);
      return (await readGroup(client, id)).page;
    });
  }

  /** Fixes every position and the sum. `positions` is what the person has on the screen: a change of a colleague stops it. */
  @Post(':id/versions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  fix(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const seen = new Map(list(object(input, 'body', ['positions']).positions, 'positions', MAX_POSITIONS).map((value) => { const x = object(value, 'positions', ['id', 'revision']); return [x.id, x.revision] as const; }));
    return this.run(request, company, async (client) => {
      const { live, rows, page } = await readGroup(client, id);
      if (!live.length) refuse('positions');
      const refs: Array<{ id: string; no: number }> = [];
      for (const x of live) {
        const no = await one<number>(client, 'research_fix($1, $2, $3)', [x.id, seen.get(x.id) ?? -1, count(x.body, x.categoryCode)]);
        refs.push({ id: x.id, no });
      }
      return { no: await one<number>(client, 'research_group_fix($1, $2, $3)', [id, JSON.stringify(refs), { rows, ...page.result }]) };
    });
  }

  @Get(':id/versions/:no')
  @Header('Cache-Control', 'no-store, private')
  version(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number) {
    return this.run(request, company, (client) => one(client, 'research_group_version($1, $2)', [id, no]));
  }

  @Post(':id/versions/:no/remarks')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  remark(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Body() input: unknown) {
    const form = object(input, 'body', ['kind', 'remark']), kind = pick(form.kind, 'kind', ['comment', 'approved', 'returned'] as const);
    const remark = text(form.remark, 'remark', 2000, kind === 'approved' ? 0 : 1) ?? null;
    return this.run(request, company, (client) => one(client, 'research_group_remark($1, $2, $3, $4)', [id, no, kind, remark]));
  }

  /** What goes into the form of one price request, after the person has confirmed it. No price goes with it and nothing is published. */
  @Post(':id/versions/:no/carry')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  carry(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Body() input: unknown) {
    if (object(input, 'body', ['confirmed']).confirmed !== true) refuse('confirmed');
    return this.run(request, company, async (client) => {
      const positions = await one<ResearchDocument[]>(client, 'research_group_carry($1, $2)', [id, no]), { title } = await one<Version>(client, 'research_group_version($1, $2)', [id, no]);
      const sections = new Set((positions as unknown as Array<{ categoryCode: string }>).map((x) => x.categoryCode)), dates = positions.flatMap((x) => (x.body.need.neededBy ? [x.body.need.neededBy] : [])).sort();
      // A request has one section: with several in the list the person chooses. The earliest date holds for all.
      return { title, categoryCode: sections.size === 1 ? [...sections][0] : null, neededBy: dates[0] ?? null,
        items: positions.map((x) => ({ title: x.title, qty: x.body.need.qty, unit: x.body.need.unit, lines: x.body.spec.lines.filter((y) => y.value).map(({ name, value, unit, must }) => ({ name, value, unit, must })) })) };
    });
  }

  /** A version as a file: the figures of that version, not of today. */
  private async file(request: AuthenticatedRequest, company: string, id: string, no: number, format: string, lang: unknown) {
    const language = readDocumentLanguage(lang);
    const found = await this.run(request, company, async (client) => {
      const version = await one<Version>(client, 'research_group_version($1, $2)', [id, no]), content = await one<Array<ResearchDocument & { categoryCode: string }>>(client, 'research_group_content($1, $2)', [id, no]);
      const { rows: [names] } = await client.query<{ sections: Record<string, { ru: string; kk: string }>; units: ResearchDocument['units'] }>(`SELECT (SELECT jsonb_object_agg(code, jsonb_build_object('ru', name_ru, 'kk', name_kk)) FROM rfq_categories WHERE code = ANY($1)) AS sections,
        (SELECT jsonb_object_agg(code, jsonb_build_object('ru', name_ru, 'kk', name_kk)) FROM rfq_units) AS units`, [content.map((x) => x.categoryCode)]);
      await one(client, "intelligence_spend('exports')", []);
      await one(client, "research_log($1, 'exported', $2)", [id, format]);
      const trial = process.env.DEMO_MODE === 'on';
      return { ...version, trial, units: names.units, positions: content.map((x) => ({ ...x, trial, units: names.units, category: names.sections[x.categoryCode] })) };
    });
    return { language, createdAt: found.createdAt, passport: groupPassport(found, language) };
  }

  @Get(':id/versions/:no/report.pdf')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdf(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    const x = await this.file(request, company, id, no, 'pdf', lang);
    return new StreamableFile(await passportPdf(x.passport, x.language, x.createdAt), { type: 'application/pdf', disposition: `attachment; filename="klick-list-v${no}.pdf"` });
  }

  @Get(':id/versions/:no/passport.xlsx')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async xlsx(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    return new StreamableFile(passportXlsx((await this.file(request, company, id, no, 'xlsx', lang)).passport), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', disposition: `attachment; filename="klick-list-v${no}.xlsx"` });
  }

  @Get(':id/versions/:no/passport.docx')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async docx(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    return new StreamableFile(passportDocx((await this.file(request, company, id, no, 'docx', lang)).passport), { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', disposition: `attachment; filename="klick-list-v${no}.docx"` });
  }
}
