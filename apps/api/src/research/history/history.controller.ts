import { createHash } from 'node:crypto';
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Header, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards, UseInterceptors, UploadedFile, ServiceUnavailableException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { RequestContentType } from '../../request-origin.guard';
import { readDocument, scannedPage } from '../documents/read-document';
import { pdfPages } from '../documents/pdf-text';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../../auth/auth.guard';
import type { AuthenticatedRequest } from '../../auth/auth.guard';
import { Database } from '../../database';
import { databaseError } from '../../database-error';
import type { Observation } from '../range';
import { day, list, object, one, pick, readPrice, refuse, text, today } from '../research-body';
import { type Card, likeness, otherMaker, readCard, spendReport } from './goods';
import { goodsKey, type Purchase, purchaseMark, readHistory } from './history';

// TAP-121: the company's own past purchases (migration 105, ADR 0010). Seen by its buying side only; nothing goes to suppliers.
const uuid = new ParseUUIDPipe({ version: '4' });
const MAX_ROWS = 100;
const key = (value: unknown, field: string) => (typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) ? value : refuse(field));

/** The table of a company says what was bought; the checks of a price are the ones of a research. */
function readRow(value: unknown, at: string) {
  const { name, supplier, ...rest } = object(value, at, ['name', 'supplier', 'kind', 'date', 'priceMinor', 'qty', 'unit', 'currency', 'vat', 'delivery']);
  const x = readPrice({ ...rest, kind: pick(rest.kind, `${at}.kind`, ['own', 'contract'] as const), source: text(supplier, `${at}.supplier`, 200, 2), qty: '1', match: 'same', offered: rest.qty ?? undefined }, at);
  const row = { name: text(name, `${at}.name`, 200, 2)!.replace(/\s+/g, ' '), supplier: x.source.replace(/\s+/g, ' '), kind: x.kind, date: x.date, priceMinor: x.priceMinor, qty: x.offered, unit: x.unit, currency: x.currency ?? 'KZT', vat: x.vat, delivery: x.delivery };
  return { ...row, mark: purchaseMark(row) };
}
const identityFields = ['supplier', 'sku', 'title', 'brand', 'unit'];
function supplierItem(value: unknown, field: string) {
  const x = object(value, field, identityFields);
  const read = (k: string, size: number) => (text(x[k], k, size, k === 'brand' ? 0 : 1) ?? '').replace(/\s+/g, ' ');
  return { supplier: read('supplier', 200), sku: read('sku', 100), title: read('title', 500), brand: read('brand', 200), unit: read('unit', 40) };
}
const cardsOf = (client: PoolClient) => one<Record<string, Card>>(client, 'goods_card_list()', []);
export async function historyOf(client: PoolClient) {
  const { rows, names } = await one<{ rows: Purchase[]; names: Record<string, string> }>(client, 'purchase_history()', []);
  return { ...readHistory(rows, names), names };
}
/** Prices of the company's own table for the goods a research is about, in the form a research takes them. */
export async function pastOf(client: PoolClient, title: string, unit: string): Promise<Array<{ research: string; price: Observation }>> {
  const { items, names } = await historyOf(client), own = goodsKey(title, unit), goods = items.find((x) => x.key === (names[own] ?? own));
  return (goods?.series ?? []).flatMap((x) => x.entries).filter((x) => x.from === 'file').slice(0, 50).map((x) => ({ research: goods!.name, price: { kind: x.kind as 'own' | 'contract', source: x.supplier, date: x.date, priceMinor: x.unitMinor, qty: '1', unit: x.unit,
    vat: x.vat, delivery: x.delivery, match: 'same', ...(x.currency === 'KZT' ? {} : { currency: x.currency as Observation['currency'] }), ...(x.qty ? { offered: x.qty } : {}) } }));
}

@Controller('v1/companies/:companyId/research/history')
@UseGuards(AuthGuard)
export class HistoryController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext(request.auth.userId, company, work); } catch (error) { return databaseError(error); }
  }

  // TAP-204: temporary conversion only. No storage, file names, or outside services.
  private converting = 0;

  @Post('pdf-preview')
  @RequestContentType('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2_000_000, files: 1, fields: 0, parts: 1 } }))
  @Header('Cache-Control', 'no-store, private')
  async pricePdf(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @UploadedFile() file?: { buffer: Buffer }) {
    if (!file?.buffer.subarray(0, 1024).includes('%PDF-')) return refuse('file');
    await this.run(request, company, (client) => one(client, 'purchase_history()', []));
    if (this.converting >= 2) throw new ServiceUnavailableException();
    this.converting++;
    try {
      const count = pdfPages(file.buffer);
      if (!count || count > 5) return refuse('pages');
      const doc = await readDocument(file.buffer);
      if (doc.type !== 'pdf' || doc.notes.includes('cut') || doc.lines.length > 2000) return refuse('file');
      const pages: Array<{ cells: string[][]; image?: string }> = [];
      let size = 0;
      for (let n = 1; n <= count; n++) {
        const cells = doc.lines.filter((x) => x.page === n).map((x) => x.cells);
        const photo = doc.pages || !cells.length ? await scannedPage(file.buffer, n) : null;
        if (!photo && !cells.length) return refuse('page');
        const page = photo ? { image: photo.toString('base64'), cells: [] } : { cells };
        size += Buffer.byteLength(JSON.stringify(page));
        if (size > 3_500_000) return refuse('size');
        pages.push(page);
      }
      return { pages };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      throw new BadRequestException('Unreadable price PDF');
    } finally { this.converting--; }
  }

  /** Every goods with its main figures; the purchases themselves are on the page of the goods. */
  @Get()
  @Header('Cache-Control', 'no-store, private')
  all(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => {
      const { items, left } = await historyOf(client), cards = await cardsOf(client);
      return { left, items: items.map(({ series, ...x }) => { const { entries: _entries, suppliers, ...main } = series[0]; return { ...x, ...(cards[x.key] ? { card: cards[x.key] } : {}), main: { ...main, suppliers: suppliers.length } }; }) };
    });
  }

  /** What was bought between two days: sums, suppliers, sections, how prices moved, what was dearer than usual. */
  @Get('report')
  @Header('Cache-Control', 'no-store, private')
  report(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query('from') from: unknown, @Query('to') to: unknown) {
    const [a, b] = [day(from, 'from', true), to === undefined ? today() : day(to, 'to', true)];
    if (a > b || Date.parse(b) - Date.parse(a) > 3700 * 86400_000) refuse('from');
    return this.run(request, company, async (client) => spendReport((await historyOf(client)).items, await cardsOf(client), a, b));
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  add(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const rows = list(object(input, 'body', ['rows']).rows, 'rows', MAX_ROWS);
    if (!rows.length) refuse('rows');
    const read = rows.map((x, i) => readRow(x, `rows.${i + 1}`));
    return this.run(request, company, async (client) => {
      const units = new Set((await client.query<{ code: string }>('SELECT code FROM rfq_units')).rows.map((x) => x.code));
      read.forEach((x, i) => { if (!units.has(x.unit)) throw new BadRequestException({ message: 'Invalid field', field: `rows.${i + 1}.unit`, statusCode: 400 }); });
      const added = await one<number>(client, 'past_purchases_add($1)', [JSON.stringify(read)]);
      return { added, known: read.length - added };
    });
  }

  @Get('trends')
  @Header('Cache-Control', 'no-store, private')
  trends(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => ({ rows: await one<unknown[]>(client, 'supplier_quote_list()', []) }));
  }

  @Put('trends')
  @Header('Cache-Control', 'no-store, private')
  capture(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const form = object(input, 'body', ['date', 'terms', 'rows']);
    const date = day(form.date, 'date', true);
    const terms = text(form.terms, 'terms', 100, 1)!.replace(/\s+/g, ' ');
    const seen = new Set<string>();
    const rows = list(form.rows, 'rows', MAX_ROWS).map((value) => {
      const { amount, tier, ...rest } = object(value, 'row', [...identityFields, 'amount', 'tier']);
      if (typeof amount !== 'string' || !/^[1-9]\d{0,14}$/.test(amount)) return refuse('amount');
      const item = { ...supplierItem(rest, 'row'), tier: text(tier, 'tier', 300, 1)!.replace(/\s+/g, ' '), terms };
      const series = createHash('sha256').update(JSON.stringify({ ...item, supplier: item.supplier.toLowerCase() })).digest('hex');
      if (seen.has(series)) return refuse('duplicate');
      seen.add(series);
      return { ...item, series, amount };
    });
    if (!rows.length) return refuse('rows');
    return this.run(request, company, async (client) => ({
      written: await one<number>(client, 'supplier_quote_save($1, $2)', [date, JSON.stringify(rows)]),
    }));
  }

  @Delete('trends/:id')
  @HttpCode(204)
  async forgetQuote(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.run(request, company, (client) => one(client, 'supplier_quote_remove($1)', [id]));
  }

  @Get('matches')
  @Header('Cache-Control', 'no-store, private')
  matches(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => ({ matches: await one<unknown[]>(client, 'catalog_match_list()', []) }));
  }

  @Put('matches')
  @Header('Cache-Control', 'no-store, private')
  remember(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const data = object(input, 'body', ['kind', 'left', 'right']);
    const kind = pick(data.kind, 'kind', ['same', 'analog'] as const);
    const left = supplierItem(data.left, 'left'), right = supplierItem(data.right, 'right');
    if (left.unit !== right.unit || left.supplier.toLowerCase() === right.supplier.toLowerCase()) refuse('pair');
    const keys = [left, right].map((x) => JSON.stringify({ ...x, supplier: x.supplier.toLowerCase() })).sort();
    const signature = createHash('sha256').update(JSON.stringify(keys)).digest('hex');
    return this.run(request, company, async (client) => {
      const id = await one<string | null>(client, 'catalog_match_add($1, $2)', [signature, { kind, left, right }]);
      if (!id) throw new ConflictException('Match already decided');
      return { id, kind, left, right };
    });
  }

  @Delete('matches/:id')
  @HttpCode(204)
  async forget(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.run(request, company, (client) => one(client, 'catalog_match_remove($1)', [id]));
  }

  @Get(':goods')
  @Header('Cache-Control', 'no-store, private')
  goods(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('goods') goods: string) {
    return this.run(request, company, async (client) => {
      const { items, names } = await historyOf(client), found = items.find((x) => x.key === (names[goods] ?? goods));
      if (!found) throw new NotFoundException('Purchase not found');
      // Which goods of the same unit it could be joined with: the choice is the person's.
      const cards = await cardsOf(client), own = { ...found, card: cards[found.key] };
      return { ...found, card: cards[found.key] ?? null, others: items.filter((x) => x.key !== found.key && x.unit === found.unit).map(({ key: k, name }) => { const like = likeness(own, { name, unit: found.unit, card: cards[k] }); return { key: k, name, ...(like ? { like } : {}) }; }) };
    });
  }

  /** The card: maker, model, article, GTIN, the company's own code, section, characteristics. The whole card is sent every time. */
  @Put(':goods/card')
  @Header('Cache-Control', 'no-store, private')
  card(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('goods') goods: string, @Body() input: unknown) {
    const own = key(goods, 'goods'), card = readCard(input);
    return this.run(request, company, async (client) => {
      const { items } = await historyOf(client);
      if (!items.some((x) => x.key === own)) throw new NotFoundException('Purchase not found');
      if (card.category && !(await client.query('SELECT 1 FROM rfq_categories WHERE code = $1', [card.category])).rowCount) refuse('category');
      await one(client, 'goods_card_save($1, $2)', [own, card]);
      return { card };
    });
  }

  /** "This is the same goods as that", or on its own again with null. */
  @Put(':goods/same')
  @Header('Cache-Control', 'no-store, private')
  same(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('goods') goods: string, @Body() input: unknown) {
    const form = object(input, 'body', ['as']), own = key(goods, 'goods'), as = form.as === null ? null : key(form.as, 'as');
    return this.run(request, company, async (client) => {
      const { items } = await historyOf(client), from = items.find((x) => x.names.some((y) => y.key === own)), to = items.find((x) => x.key === as);
      if (!from || (as !== null && !to)) throw new NotFoundException('Purchase not found');
      if (to && (to.unit !== from.unit || to.key === own)) refuse('as');
      if (as !== null) { const cards = await cardsOf(client); if (otherMaker(cards[from.key], cards[as])) throw new ConflictException('Different makers'); }
      await one(client, 'past_purchase_same($1, $2)', [own, as]);
      return { key: as ?? own };
    });
  }

  @Delete('records/:id')
  @HttpCode(204)
  async remove(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.run(request, company, (client) => one(client, 'past_purchase_remove($1)', [id]));
  }
}
