import {
  BadRequestException, Body, Controller, Delete, Get, Header, Headers, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards,
} from '@nestjs/common';
import type { PoolClient, QueryConfig } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import type { AuthSession } from '../auth/auth.types';
import { recordModeratorAudit } from '../auth/moderator-audit';
import { setPrivilegedSession } from '../auth/moderator-mfa';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';
import { RequestContentType } from '../request-origin.guard';
import { importFields, importTypes, readPriceList, type ImportOptions } from './import-file';

// CR-001 / TAP-058: Proffer Wholesale. The controller reads the shape of a request; the rules (who may do it, prices, minimums,
// states) are in the database functions of migrations 077-084. No payment, no order, no stock reservation.
type Form = Record<string, unknown>;
const uuid = new ParseUUIDPipe({ version: '4' });
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const states = ['SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED', 'SUPPLIER_CONFIRMED', 'CLOSED_EXTERNALLY', 'REJECTED', 'CANCELLED', 'EXPIRED'];

const invalid = (field: string): never => { throw new BadRequestException({ message: 'Invalid field', field, statusCode: 400 }); };

function readForm(input: unknown, allowed: string[]): Form {
  if (input === null || typeof input !== 'object' || Array.isArray(input) || Buffer.isBuffer(input)) throw new BadRequestException('Expected an object');
  const unknown = Object.keys(input).find((key) => !allowed.includes(key));
  if (unknown) throw new BadRequestException({ message: 'Unknown field', field: unknown, statusCode: 400 });
  return input as Form;
}

function readPage(value: string | undefined) {
  if (value !== undefined && !/^\d{1,4}$/.test(value)) invalid('page');
  return Number(value ?? 0);
}

function readText(value: unknown, field: string, limit: number) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) return invalid(field);
  return value;
}

function readId(value: unknown, field: string): string {
  return typeof value === 'string' && uuidPattern.test(value) ? value : invalid(field);
}

function readRevision(form: Form): number {
  return Number.isInteger(form.revision) && (form.revision as number) > 0 && (form.revision as number) <= 50 ? form.revision as number : invalid('revision');
}

const listingFields = ['sku', 'gtin', 'brand', 'nameRu', 'nameKk', 'categoryCode', 'sellUnit', 'packSize', 'baseUnit', 'minQty', 'orderMultiple',
  'availability', 'status', 'basePriceMinor', 'vat'];

/** A cell of a CSV file; one that a spreadsheet would run as a formula is made plain text. */
function csvCell(value: unknown) {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[";\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
const csvFile = (table: unknown[][]) => '\ufeff' + table.map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
const stateNames: Record<string, string> = { SUBMITTED: 'Отправлен', UNDER_REVIEW: 'Рассматривается', PROPOSED_CHANGE: 'Предложены изменения', BUYER_CONFIRMED: 'Покупатель согласен',
  SUPPLIER_CONFIRMED: 'Условия согласованы предварительно', CLOSED_EXTERNALLY: 'Закрыт', REJECTED: 'Поставщик отказал', CANCELLED: 'Отозван покупателем', EXPIRED: 'Срок ответа истёк' };
const vatNames: Record<string, string> = { included: 'включён', excluded: 'не включён', not_applicable: 'не применяется' };

function readDay(value: unknown, field: string) {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return invalid(field);
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? value : invalid(field);
}

/** What to look for among supply requests: the same for the list and the file. */
function readSearch(query: Record<string, unknown>): Form {
  if (query.state !== undefined && !states.includes(query.state as string)) invalid('state');
  return { q: readText(query.q, 'q', 100), state: query.state ?? null, from: readDay(query.from, 'from'), to: readDay(query.to, 'to') };
}
const tenge = (minor: string) => `${minor.padStart(3, '0').slice(0, -2)},${minor.padStart(3, '0').slice(-2)}`;

@Injectable()
export class WholesaleService {
  constructor(private readonly database: Database) {}

  async run<T>(auth: AuthSession, companyId: string, operation: (client: PoolClient) => Promise<T>) {
    try {
      return await this.database.withCompanyContext(auth.userId, companyId, operation);
    } catch (error) {
      return databaseError(error);
    }
  }

  /** One database function and its single answer. The name comes from this file only, never from a request. */
  one<T = unknown>(auth: AuthSession, companyId: string, call: string, values: unknown[] = [], publisher = false): Promise<T> {
    return this.run(auth, companyId, async (client) => {
      if (publisher) await client.query('SELECT public.legal_require_publisher($1)', [auth.sessionId]);
      return (await client.query<{ value: T }>(`SELECT public.${call} AS value`, values)).rows[0].value;
    });
  }

  /** The same for a whole price list: up to 20 seconds, both in the database and in the driver, which would otherwise stop waiting after two. */
  private async long<T>(client: PoolClient, call: string, values: unknown[]): Promise<T> {
    await client.query("SET LOCAL statement_timeout = '20s'");
    const slow: QueryConfig & { query_timeout: number } = { text: `SELECT public.${call} AS value`, values, query_timeout: 21000 };
    return (await client.query<{ value: T }>(slow)).rows[0].value;
  }

  undoImport(auth: AuthSession, companyId: string, id: string) {
    return this.run(auth, companyId, async (client) => {
      await client.query('SELECT public.legal_require_publisher($1)', [auth.sessionId]);
      await this.long(client, 'ws_import_undo($1)', [id]);
    });
  }

  /** A moderator with a confirmed second factor; the database checks it again. Every action is written to the operator's journal. */
  async moderate<T>(auth: AuthSession, operation: (client: PoolClient) => Promise<T>) {
    try {
      return await this.database.withCompanyContext(auth.userId, '', async (client) => {
        await client.query("SELECT set_config('smpl.moderation', 'on', true)");
        await setPrivilegedSession(client, auth.token);
        return operation(client);
      });
    } catch (error) {
      return databaseError(error);
    }
  }

  async import(auth: AuthSession, companyId: string, file: unknown, query: Record<string, unknown>, preview: boolean) {
    const options: ImportOptions = { category: readText(query.category, 'category', 60) ?? undefined };
    if (query.columns !== undefined) {
      options.columns = {};
      for (const part of String(query.columns).split(',')) {
        const match = /^([A-Za-z]+):(\d{1,2})$/.exec(part);
        if (!match || !(importFields as readonly string[]).includes(match[1]) || Number(match[2]) > 31) return invalid('columns');
        options.columns[match[1]] = Number(match[2]);
      }
    }
    // Who may import is checked before the file is opened.
    await this.one(auth, companyId, 'ws_may_sell()', [], !preview);
    const { rows: names } = await this.database.pool.query<{ kind: string; code: string; names: string[] }>(
      `SELECT 'category' AS kind, code, ARRAY[code, name_ru, name_kk, name_en] AS names FROM rfq_categories
       UNION ALL SELECT 'unit', code, ARRAY[code, name_ru, name_kk, name_en] FROM rfq_units`);
    const dictionary = (kind: string) => new Map(names.filter((entry) => entry.kind === kind)
      .flatMap((entry) => entry.names.map((name) => [name.toLowerCase(), entry.code] as [string, string])));
    const { rows, digest, ...found } = await readPriceList(file, options, { categories: dictionary('category'), units: dictionary('unit') });
    if (found.missing.length) return { ...found, written: false, created: 0, updated: 0, errors: [] };
    return this.run(auth, companyId, async (client) => {
      const value = await this.long<object>(client, 'ws_import($1, $2, $3, $4, $5)',
        [JSON.stringify(rows), digest, readText(query.vat, 'vat', 20), query.skipErrors === 'yes', preview]);
      return { ...found, ...value };
    });
  }
}

@Controller('v1/companies/:companyId/wholesale')
@UseGuards(AuthGuard)
class WholesaleController {
  constructor(private readonly service: WholesaleService) {}

  @Get('home')
  @Header('Cache-Control', 'no-store')
  home(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.service.one(auth, company, 'ws_home()');
  }

  // ---------- locations ----------
  @Get('locations')
  @Header('Cache-Control', 'no-store')
  async locations(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { items: await this.service.one(auth, company, 'ws_locations_list()') };
  }

  @Post('locations')
  async addLocation(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown) {
    return { id: await this.service.one(auth, company, 'ws_location_save(NULL, $1)', [readForm(body, ['kind', 'name', 'cityCode', 'address'])]) };
  }

  @Put('locations/:id')
  async changeLocation(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() body: unknown) {
    return { id: await this.service.one(auth, company, 'ws_location_save($1, $2)', [id, readForm(body, ['kind', 'name', 'cityCode', 'address'])]) };
  }

  @Delete('locations/:id')
  @HttpCode(204)
  async removeLocation(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.service.one(auth, company, 'ws_location_archive($1)', [id]);
  }

  // ---------- the seller ----------
  @Get('terms')
  @Header('Cache-Control', 'no-store')
  async terms(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { terms: await this.service.one(auth, company, 'ws_my_terms()') };
  }

  @Put('terms')
  async saveTerms(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown) {
    const form = readForm(body, ['minTotalMinor', 'delivery', 'pickup', 'cityCodes', 'weekdays', 'cutoff', 'note']);
    return { terms: await this.service.one(auth, company, 'ws_terms_save($1)', [form], true) };
  }

  @Get('listings')
  @Header('Cache-Control', 'no-store')
  listings(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query() query: Record<string, unknown>) {
    const status = query.status ?? 'active';
    if (status !== 'active' && status !== 'archived') invalid('status');
    return this.service.one(auth, company, 'ws_my_listings($1, $2, $3)', [status, readText(query.q, 'q', 100), readPage(query.page as string)]);
  }

  @Get('listings/:id')
  @Header('Cache-Control', 'no-store')
  listing(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.service.one(auth, company, 'ws_my_listing($1)', [id]);
  }

  @Post('listings')
  async addListing(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown) {
    return { id: await this.service.one(auth, company, 'ws_listing_save(NULL, $1)', [readForm(body, listingFields)], true) };
  }

  @Put('listings/:id')
  async changeListing(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() body: unknown) {
    const form = readForm(body, listingFields);
    // Taking goods off sale must always be possible, also after a consent was withdrawn.
    const only = Object.keys(form).length === 1 && form.status === 'archived';
    return { id: await this.service.one(auth, company, 'ws_listing_save($1, $2)', [id, form], !only) };
  }

  @Post('imports/preview')
  @HttpCode(200)
  @RequestContentType(importTypes)
  preview(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() file: unknown, @Query() query: Record<string, unknown>) {
    return this.service.import(auth, company, file, query, true);
  }

  @Post('imports')
  @HttpCode(200)
  @RequestContentType(importTypes)
  import(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() file: unknown, @Query() query: Record<string, unknown>) {
    return this.service.import(auth, company, file, query, false);
  }

  @Get('imports')
  @Header('Cache-Control', 'no-store')
  async imports(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { items: await this.service.one(auth, company, 'ws_my_imports()') };
  }

  @Post('imports/:id/undo')
  @HttpCode(204)
  async undo(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() body: unknown) {
    readForm(body, []);
    await this.service.undoImport(auth, company, id);
  }

  @Get('clients')
  @Header('Cache-Control', 'no-store')
  clients(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.service.one(auth, company, 'ws_my_clients()');
  }

  @Put('clients/:buyerId')
  @HttpCode(204)
  async clientGroup(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('buyerId', uuid) buyer: string, @Body() body: unknown) {
    const form = readForm(body, ['groupId']);
    await this.service.one(auth, company, 'ws_client_group($1, $2)', [buyer, form.groupId === null ? null : readId(form.groupId, 'groupId')]);
  }

  @Post('groups')
  async addGroup(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown) {
    return { id: await this.service.one(auth, company, 'ws_group_save(NULL, $1)', [readForm(body, ['name'])]) };
  }

  @Put('groups/:id')
  async renameGroup(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() body: unknown) {
    return { id: await this.service.one(auth, company, 'ws_group_save($1, $2)', [id, readForm(body, ['name'])]) };
  }

  @Get('price-lists')
  @Header('Cache-Control', 'no-store')
  async priceLists(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { items: await this.service.one(auth, company, 'ws_my_price_lists()') };
  }

  @Put('price-lists')
  async savePriceList(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown) {
    return { id: await this.service.one(auth, company, 'ws_price_list_save($1)', [readForm(body, ['kind', 'targetId', 'vat', 'validUntil'])], true) };
  }

  @Get('price-lists/:id/prices')
  @Header('Cache-Control', 'no-store')
  async prices(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return { items: await this.service.one(auth, company, 'ws_list_prices($1)', [id]) };
  }

  @Put('price-lists/:id/prices')
  setPrices(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() body: unknown) {
    const form = readForm(body, ['items']);
    return this.service.one(auth, company, 'ws_set_prices($1, $2)', [id, JSON.stringify(form.items ?? null)], true);
  }

  // ---------- the buyer ----------
  @Get('catalog')
  @Header('Cache-Control', 'no-store')
  catalog(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query() query: Record<string, unknown>) {
    const form: Form = {};
    for (const [field, limit] of [['q', 100], ['category', 60], ['availability', 20], ['gtin', 14]] as const) {
      const value = readText(query[field], field, limit);
      if (value !== null) form[field] = value;
    }
    if (query.seller) form.seller = readId(query.seller, 'seller');
    return this.service.one(auth, company, 'ws_catalog($1, $2)', [form, readPage(query.page as string)]);
  }

  /** W14: the suppliers of a price request whose contacts are open and who sell here. */
  @Get('from-request/:requestId')
  @Header('Cache-Control', 'no-store')
  requestSellers(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('requestId', uuid) request: string) {
    return this.service.one(auth, company, 'ws_request_sellers($1)', [request]);
  }

  @Get('catalog/:id')
  @Header('Cache-Control', 'no-store')
  item(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.service.one(auth, company, 'ws_catalog_item($1)', [id]);
  }

  @Get('catalog/:id/compare')
  @Header('Cache-Control', 'no-store')
  compare(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Query() query: Record<string, unknown>) {
    const form: Form = {};
    const need = readText(query.need, 'need', 20);
    if (need !== null) form.need = need;
    if (query.place) form.place = readId(query.place, 'place');
    return this.service.one(auth, company, 'ws_compare($1, $2)', [id, form]);
  }

  @Post('sellers/:sellerId/introduce')
  @HttpCode(204)
  async introduce(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('sellerId', uuid) seller: string, @Body() body: unknown) {
    readForm(body, []);
    await this.service.one(auth, company, 'ws_introduce($1)', [seller], true);
  }

  @Get('locations/:id/basket')
  @Header('Cache-Control', 'no-store')
  async basket(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) location: string) {
    return { sellers: await this.service.one(auth, company, 'ws_basket($1)', [location]) };
  }

  @Put('locations/:id/basket/:listingId')
  @HttpCode(204)
  async setLine(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) location: string,
    @Param('listingId', uuid) listing: string, @Body() body: unknown) {
    await this.service.one(auth, company, 'ws_basket_set($1, $2, $3)', [location, listing, readForm(body, ['qty'])]);
  }

  // W13: favourites and templates belong to the company; a template keeps no prices.
  @Get('favorites')
  @Header('Cache-Control', 'no-store')
  favorites(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query('page') page?: string) {
    return this.service.one(auth, company, 'ws_my_favorites($1)', [readPage(page)]);
  }

  @Put('favorites/:listingId')
  @HttpCode(204)
  async addFavorite(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('listingId', uuid) listing: string) {
    await this.service.one(auth, company, 'ws_favorite_set($1, true)', [listing]);
  }

  @Delete('favorites/:listingId')
  @HttpCode(204)
  async dropFavorite(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('listingId', uuid) listing: string) {
    await this.service.one(auth, company, 'ws_favorite_set($1, false)', [listing]);
  }

  @Get('templates')
  @Header('Cache-Control', 'no-store')
  async templates(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { items: await this.service.one(auth, company, 'ws_my_templates()') };
  }

  @Post('templates')
  async addTemplate(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown) {
    const form = readForm(body, ['name', 'locationId', 'requestId']);
    for (const field of ['locationId', 'requestId']) if (form[field] !== undefined) readId(form[field], field);
    return { id: await this.service.one(auth, company, 'ws_template_save(NULL, $1)', [form]) };
  }

  @Get('templates/:id')
  @Header('Cache-Control', 'no-store')
  template(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.service.one(auth, company, 'ws_template($1)', [id]);
  }

  @Put('templates/:id')
  @HttpCode(204)
  async saveTemplate(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() body: unknown) {
    await this.service.one(auth, company, 'ws_template_save($1, $2)', [id, readForm(body, ['name', 'lines'])]);
  }

  @Delete('templates/:id')
  @HttpCode(204)
  async dropTemplate(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.service.one(auth, company, 'ws_template_drop($1)', [id]);
  }

  @Post('templates/:id/use')
  @HttpCode(200)
  useTemplate(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.service.one(auth, company, 'ws_template_use($1, $2)', [id, readId(readForm(body, ['locationId']).locationId, 'locationId')]);
  }

  @Post('requests')
  async submit(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined) {
    const form = readForm(body, ['locationId', 'sellers']);
    if (Array.isArray(form.sellers)) for (const part of form.sellers) readForm(part, ['sellerId', 'totalMinor', 'desiredDate', 'deliveryMode', 'comment']);
    return { ids: await this.service.one(auth, company, 'ws_submit($1, $2)', [form, key ?? null], true) };
  }

  // ---------- complaints ----------
  @Get('reports')
  @Header('Cache-Control', 'no-store')
  async reports(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { items: await this.service.one(auth, company, 'ws_my_reports()') };
  }

  @Post('reports')
  report(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown) {
    return this.service.one(auth, company, 'ws_report_file($1)', [readForm(body, ['listingId', 'requestId', 'category', 'details'])]);
  }

  // ---------- requests, both sides ----------
  @Get('requests')
  @Header('Cache-Control', 'no-store')
  requests(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query() query: Record<string, unknown>) {
    if (query.side !== 'buyer' && query.side !== 'seller') invalid('side');
    return this.service.one(auth, company, 'ws_my_requests($1, $2, $3)', [query.side, readSearch(query), readPage(query.page as string)]);
  }

  /** The seller's numbers for a period. */
  @Get('summary')
  @Header('Cache-Control', 'no-store')
  summary(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query() query: Record<string, unknown>) {
    return this.service.one(auth, company, 'ws_seller_summary($1)', [{ from: readDay(query.from, 'from'), to: readDay(query.to, 'to') }]);
  }

  /** Every line of the requests found, with the same search as the list. The delivery cost stands once per request, so that a column can be added up. */
  @Get('requests.csv')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Disposition', 'attachment; filename="supply-requests.csv"')
  async requestsFile(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query() query: Record<string, unknown>) {
    const lines = await this.service.one<Array<Record<string, string>>>(auth, company, 'ws_seller_lines($1)', [readSearch(query)]);
    let last = '';
    return csvFile([['Запрос', 'Отправлен', 'Состояние', 'Клиент', 'Точка', 'Желаемая дата', 'Получение', 'Версия', 'Артикул', 'Название', 'Единица', 'Количество', 'Цена, тенге', 'НДС', 'Сумма, тенге', 'Доставка запроса, тенге'],
      ...lines.map((x) => {
        const delivery = x.publicNo !== last && x.deliveryCostMinor ? tenge(x.deliveryCostMinor) : '';
        last = x.publicNo;
        return [x.publicNo, x.sentOn, stateNames[x.state] ?? x.state, x.buyer, x.place, x.desiredDate, x.deliveryMode === 'pickup' ? 'Самовывоз' : 'Доставка', x.revision, x.sku, x.nameRu, x.sellUnit,
          x.qty.replace('.', ','), tenge(x.priceMinor), vatNames[x.vat] ?? x.vat, tenge(x.totalMinor), delivery];
      })]);
  }

  @Get('requests/:id')
  @Header('Cache-Control', 'no-store')
  request(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.service.one(auth, company, 'ws_request($1)', [id]);
  }

  /** The current terms for an accounting program or a spreadsheet: semicolons and a BOM, as Excel here expects. */
  @Get('requests/:id/lines.csv')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Disposition', 'attachment; filename="supply-request.csv"')
  async csv(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    const request = await this.service.one<{ publicNo: string; revision: number; revisions: Array<{ revision: number; lines: Array<Record<string, string>> }> }>(
      auth, company, 'ws_request($1)', [id]);
    const lines = request.revisions.find(({ revision }) => revision === request.revision)?.lines ?? [];
    const table = [['Запрос', 'Версия', 'Артикул', 'Название', 'Единица', 'Количество', 'Цена, тенге', 'НДС', 'Сумма, тенге'],
      ...lines.map((line) => [request.publicNo, request.revision, line.sku, line.nameRu, line.sellUnit, line.qty.replace('.', ','), tenge(line.priceMinor), line.vat, tenge(line.totalMinor)])];
    return csvFile(table);
  }

  @Post('requests/:id/propose')
  @HttpCode(204)
  async propose(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() body: unknown) {
    const form = readForm(body, ['revision', 'lines', 'desiredDate', 'deliveryMode', 'deliveryCostMinor', 'comment']);
    const seen = readRevision(form);
    if (Array.isArray(form.lines)) for (const line of form.lines) readForm(line, ['lineNo', 'qty', 'priceMinor']);
    await this.service.one(auth, company, 'ws_propose($1, $2, $3)', [id, seen, form], true);
  }

  @Post('requests/:id/repeat')
  @HttpCode(200)
  repeat(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() body: unknown) {
    return this.service.one(auth, company, 'ws_repeat($1, $2)', [id, readId(readForm(body, ['locationId']).locationId, 'locationId')]);
  }

  @Post('requests/:id/:action')
  @HttpCode(204)
  async act(@Req() { auth }: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string,
    @Param('action') action: string, @Body() body: unknown) {
    if (!['review', 'confirm', 'reject', 'cancel', 'close'].includes(action)) invalid('action');
    const form = readForm(body, ['revision', 'reason']);
    // Giving up a request must always be possible; agreeing to terms needs what publishing needs.
    await this.service.one(auth, company, 'ws_act($1, $2, $3, $4)', [id, action, readRevision(form), readText(form.reason, 'reason', 500)], action === 'confirm');
  }
}

// Complaints (migration 080): the same second factor, rules and journal as for the RFQ.
@Controller('v1/moderation/wholesale/reports')
@UseGuards(AuthGuard)
class WholesaleModerationController {
  constructor(private readonly service: WholesaleService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  queue(@Req() { auth }: AuthenticatedRequest, @Query('status') status: unknown) {
    return this.service.moderate(auth, async (client) => {
      const { rows: [{ items }] } = await client.query('SELECT public.ws_report_queue($1) AS items', [status === undefined ? 'open' : readText(status, 'status', 20)]);
      await recordModeratorAudit(client, 'report_queue', 'succeeded', null);
      return { items };
    });
  }

  @Post(':id/decision')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  decide(@Req() { auth }: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() body: unknown) {
    const form = readForm(body, ['decision', 'reason', 'hideOffer', 'blockCompany']);
    for (const flag of ['hideOffer', 'blockCompany']) if (form[flag] !== undefined && typeof form[flag] !== 'boolean') invalid(flag);
    return this.service.moderate(auth, async (client) => {
      const { rows: [{ result }] } = await client.query<{ result: { subjectCompanyId: string; companyBlocked: string | null } }>(
        'SELECT public.ws_report_decide($1, $2, $3, $4, $5) AS result',
        [id, readText(form.decision, 'decision', 20), readText(form.reason, 'reason', 500), form.blockCompany === true, form.hideOffer === true]);
      await recordModeratorAudit(client, 'report_decision', 'succeeded', id);
      if (result.companyBlocked) {
        await recordModeratorAudit(client, 'company_block', result.companyBlocked === 'blocked' ? 'succeeded' : 'unchanged', result.subjectCompanyId);
      }
      return result;
    });
  }

  /** Takes back the hiding of goods; the journal has it as a second decision on the same complaint. */
  @Post(':id/restore')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  restore(@Req() { auth }: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() body: unknown) {
    const form = readForm(body, ['reason']);
    return this.service.moderate(auth, async (client) => {
      const { rows: [{ result }] } = await client.query('SELECT public.ws_report_restore($1, $2) AS result', [id, readText(form.reason, 'reason', 500)]);
      await recordModeratorAudit(client, 'report_decision', 'succeeded', id);
      return result;
    });
  }
}

@Module({ imports: [DatabaseModule, AuthModule], controllers: [WholesaleController, WholesaleModerationController], providers: [WholesaleService] })
export class WholesaleModule {}
