import { Body, Controller, Get, Header, HttpCode, Module, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';
import { DocumentsController } from './documents/documents.controller';
import { ApprovalsController } from './approvals.controller';
import { LinksController } from './links.controller';
import { GroupsController } from './groups/groups.controller';
import { HistoryController, pastOf } from './history/history.controller';
import { readDocumentLanguage } from '../document-language';
import { passport } from './passport';
import { passportDocx, passportPdf, passportXlsx } from './passport-files';
import { type Line, readDescription } from './describe';
import { askPrices, nearest, officialPricesOn, PRICE_PAGE, PRICE_SOURCE, type StatTable } from './official-prices';
import { askRates, officialRatesOn, RATE_SOURCE } from './official-rates';
import { pricesCsv, type ResearchDocument } from './report';
import { checkDocuments, flag, MAX_LINES, object, one, pick, readResearch, readSaved, refuse, type Saved, text } from './research-body';
import { SearchController } from './search.controller';
import { sources } from './sources';
import { templates } from './specification';
import { type Fixed, researchDocument } from './version-document';

// TAP-104: market research of a buyer (migration 096). Private to the company, nothing is sent to suppliers or to outside services.
const uuid = new ParseUUIDPipe({ version: '4' });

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

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => ({ items: await one(client, 'research_list()', []) }));
  }

  /** What the form needs to know: characteristics to ask for, the state of every source, the plan. */
  @Get('about')
  @Header('Cache-Control', 'no-store, private')
  about(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => {
      const rates = officialRatesOn() && await one(client, 'official_rates_last()', []);
      const works: Record<string, unknown> = { rates, statistics: officialPricesOn() && await one(client, 'official_prices_there()', []) };
      return { templates, sources: sources.map((x) => (works[x.code] ? { ...x, state: 'works' } : x)), plan: await one(client, 'intelligence_state()', []) };
    });
  }

  /** Official rates of the National Bank. The first question of a day asks the bank, outside of a transaction; the rest read what is kept. */
  @Get('rates')
  @Header('Cache-Control', 'no-store, private')
  async rates(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    const day = officialRatesOn() ? await this.run(request, company, (client) => one<string | null>(client, 'official_rates_claim()', [])) : null;
    const found = day ? await askRates(day) : null;
    return this.run(request, company, async (client) => {
      if (day && found) await one(client, 'official_rates_save($1, $2)', [day, found]);
      const last = await one<{ date: string; rates: Record<string, string> } | null>(client, 'official_rates_last()', []);
      return officialRatesOn() && last ? { ...last, source: RATE_SOURCE } : { date: null, rates: {}, source: RATE_SOURCE };
    });
  }

  /** Average prices of producers from the official statistics: a landmark beside the prices of the research, never one of them. */
  @Get('statistics')
  @Header('Cache-Control', 'no-store, private')
  async statistics(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query('title') asked: unknown) {
    const title = text(asked, 'title', 200, 2)!, on = officialPricesOn();
    const due = on && await this.run(request, company, (client) => one<boolean>(client, 'official_prices_claim()', []));
    const found = due ? await askPrices() : null;
    return this.run(request, company, async (client) => {
      if (found) await one(client, 'official_prices_save($1)', [found]);
      const last = await one<StatTable | null>(client, 'official_prices_last()', []);
      if (!on || !last) return { period: null, items: [], source: PRICE_SOURCE, page: PRICE_PAGE };
      return { period: last.period, published: last.published, old: Date.now() - Date.parse(last.published) > 75 * 86400_000, items: nearest(title, last.goods), source: PRICE_SOURCE, page: PRICE_PAGE };
    });
  }

  /** Characteristics read from the buyer's own words. Nothing is kept: the answer goes back to the form. */
  @Post('describe')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  describe(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const form = object(input, 'body', ['categoryCode', 'text', 'lines']);
    const category = text(form.categoryCode, 'categoryCode', 40) ?? '', source = text(form.text, 'text', 4000, 1)!;
    if (!Array.isArray(form.lines) || form.lines.length > MAX_LINES) refuse('lines');
    const lines = (form.lines as unknown[]).map((x, i): Line => {
      const y = object(x, `lines.${i + 1}`, ['name', 'value', 'unit']);
      return { name: text(y.name, `lines.${i + 1}.name`, 200) ?? '', value: text(y.value, `lines.${i + 1}.value`, 500) ?? '', unit: text(y.unit, `lines.${i + 1}.unit`, 30) || undefined };
    });
    return this.run(request, company, async (client) => {
      await one(client, 'intelligence_state()', []);
      return { items: readDescription(category, source, lines) };
    });
  }

  @Post()
  @Header('Cache-Control', 'no-store, private')
  create(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const x = readResearch(input, false);
    return this.run(request, company, async (client) => {
      await checkDocuments(client, null, x.body);
      const id = await one<string>(client, 'research_save(NULL, NULL, $1, $2, $3, $4)', [x.title, x.categoryCode, x.context, x.body]);
      await one(client, "intelligence_spend('researches')", []);
      await one(client, "research_log($1, 'created', NULL)", [id]);
      return readSaved(client, id);
    });
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store, private')
  get(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.run(request, company, (client) => readSaved(client, id));
  }

  @Put(':id')
  @Header('Cache-Control', 'no-store, private')
  save(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const x = readResearch(input, true);
    return this.run(request, company, async (client) => {
      await checkDocuments(client, id, x.body);
      await one(client, 'research_save($1, $2, $3, $4, $5, $6)', [id, x.revision, x.title, x.categoryCode, x.context, x.body]);
      const saved = await readSaved(client, id);
      if (saved.revision !== x.revision) await one(client, "research_log($1, 'saved', $2)", [id, String(saved.revision)]);
      return saved;
    });
  }

  @Put(':id/archive')
  @Header('Cache-Control', 'no-store, private')
  archive(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const away = flag(object(input, 'body', ['archived']).archived, 'archived');
    return this.run(request, company, async (client) => {
      await one(client, 'research_archive($1, $2)', [id, away]);
      await one(client, 'research_log($1, $2, NULL)', [id, away ? 'archived' : 'unarchived']);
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
      const found = await readSaved(client, id);
      const no = await one<number>(client, 'research_fix($1, $2, $3)', [id, revision, found.result]);
      await one(client, "research_log($1, 'fixed', $2)", [id, String(no)]);
      return { no };
    });
  }

  @Get(':id/journal')
  @Header('Cache-Control', 'no-store, private')
  journal(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.run(request, company, async (client) => ({ items: await one(client, 'research_history($1)', [id]) }));
  }

  /** The company's own earlier prices, to be added by hand: of the same goods from its history, then of the same section from its researches. */
  @Get(':id/past')
  @Header('Cache-Control', 'no-store, private')
  past(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.run(request, company, async (client) => {
      const found = await readSaved(client, id);
      return { items: [...(await pastOf(client, found.title, found.body.need.unit)), ...(await one<unknown[]>(client, 'research_past_prices($1)', [id]))] };
    });
  }

  /** What goes into the form of a price request, after the person has confirmed it. No price goes with it and nothing is published. */
  @Post(':id/versions/:no/carry')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  carry(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Body() input: unknown) {
    if (object(input, 'body', ['confirmed']).confirmed !== true) refuse('confirmed');
    return this.run(request, company, async (client) => {
      const x = await one<Fixed>(client, 'research_carry($1, $2)', [id, no]);
      return { title: x.title, categoryCode: x.categoryCode, need: { qty: x.body.need.qty, unit: x.body.need.unit, neededBy: x.body.need.neededBy }, lines: x.body.spec.lines.filter((y) => y.value).map(({ name, value, unit, must }) => ({ name, value, unit, must })) };
    });
  }

  @Get(':id/versions/:no')
  @Header('Cache-Control', 'no-store, private')
  version(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number) {
    return this.run(request, company, (client) => one(client, 'research_version($1, $2)', [id, no]));
  }

  @Post(':id/versions/:no/remarks')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  remark(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Body() input: unknown) {
    const form = object(input, 'body', ['kind', 'remark']);
    const kind = pick(form.kind, 'kind', ['comment', 'approved', 'returned'] as const);
    const remark = text(form.remark, 'remark', 2000, kind === 'approved' ? 0 : 1) ?? null;
    return this.run(request, company, async (client) => {
      const version = await one(client, 'research_remark($1, $2, $3, $4)', [id, no, kind, remark]);
      await one(client, "research_log($1, 'remarked', $2)", [id, kind]);
      return version;
    });
  }

  private file(request: AuthenticatedRequest, company: string, id: string, no: number, format: string): Promise<ResearchDocument> {
    return this.run(request, company, (client) => researchDocument(client, id, no, format));
  }

  @Get(':id/versions/:no/table.csv')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async csv(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    const language = readDocumentLanguage(lang);
    return new StreamableFile(pricesCsv(await this.file(request, company, id, no, 'csv'), language), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="klick-research-v${no}-table.csv"` });
  }

  @Get(':id/versions/:no/report.pdf')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdf(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    const language = readDocumentLanguage(lang);
    const found = await this.file(request, company, id, no, 'pdf');
    return new StreamableFile(await passportPdf(passport(found, language), language, found.createdAt), { type: 'application/pdf', disposition: `attachment; filename="klick-passport-v${no}.pdf"` });
  }

  @Get(':id/versions/:no/passport.xlsx')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async xlsx(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    const language = readDocumentLanguage(lang);
    return new StreamableFile(passportXlsx(passport(await this.file(request, company, id, no, 'xlsx'), language)), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', disposition: `attachment; filename="klick-passport-v${no}.xlsx"` });
  }

  @Get(':id/versions/:no/passport.docx')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async docx(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    const language = readDocumentLanguage(lang);
    return new StreamableFile(passportDocx(passport(await this.file(request, company, id, no, 'docx'), language)), { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', disposition: `attachment; filename="klick-passport-v${no}.docx"` });
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [GroupsController, HistoryController, SearchController, ApprovalsController, LinksController, ResearchController, DocumentsController] })
export class ResearchModule {}
