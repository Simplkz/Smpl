import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { Database } from '../database';
import { databaseError } from '../database-error';
import type { Card } from './history/goods';
import { goodsKey, type Purchase } from './history/history';
import type { Observation } from './range';
import { flag, list, object, one, refuse, text, today } from './research-body';
import { askSources, type PriceClass, readHits, type SearchRecord, type SourceAdapter } from './search';
import { authorizeSearch } from '../intelligence/core';
import { sources } from './sources';

// TAP-148: "find prices" (migration 114). Own sources only: what is outside answers with its honest state until the owner of Klick decides on it.
const uuid = new ParseUUIDPipe({ version: '4' });

interface Offered {
  id: string; requestId: string; publicNo: string; supplierNo: number; party: string; name: string; brand: string | null; model: string | null; specs: string | null; answers: Array<{ asked: string; meets: boolean; value?: string }> | null;
  priceMinor: string; unit: string; qty: string | null; vat: 'included' | 'excluded'; delivery: 'included' | 'excluded'; date: string; validUntil: string; cityCode: string; verified: boolean;
}
/** "Номинальный ток: 16 А; Число полюсов: 1" to names and values; a part without a name stays with the name of the goods. */
function paramsOf(specs: string | null) {
  const params: Array<{ name: string; value: string }> = [], rest: string[] = [];
  for (const part of (specs ?? '').split(/[;\n]+/).map((x) => x.replace(/\s*\((?:желательно|қалаулы|desirable|обязательно|міндетті|mandatory|уточнить|нақтылау керек|to be clarified)\)\s*$/iu, '').trim()).filter(Boolean)) {
    const found = /^([^:]{2,100}):\s*(.+)$/u.exec(part);
    if (found) params.push({ name: found[1].trim(), value: found[2].trim() }); else rest.push(part);
  }
  return { params, rest: rest.join(' ') };
}
const CLASS: Record<string, PriceClass> = { offer: 'quote', catalog: 'catalog', plan: 'plan', own: 'purchase', klick: 'purchase', contract: 'contract' };

async function offers(client: PoolClient): Promise<SearchRecord[]> {
  return (await one<Offered[]>(client, 'search_offers()', [])).map((x) => {
    // What the supplier of an equivalent answered point by point; "it fits" without a value is not a value.
    const { params, rest } = x.answers ? { params: x.answers.flatMap((a) => (a.value ? [{ name: a.asked.split(':')[0].trim(), value: a.value }] : [])), rest: '' } : paramsOf(x.specs);
    return { id: x.id, source: 'offers', priceClass: 'quote', name: [x.name, rest].filter(Boolean).join(' '), brand: x.brand, model: x.model, params, priceMinor: x.priceMinor, per: '1', unit: x.unit, currency: 'KZT', vat: x.vat, delivery: x.delivery, qty: x.qty,
      region: x.cityCode, date: x.date, validUntil: x.validUntil, seller: `№ ${x.supplierNo}, ${x.publicNo}`, party: x.party, href: `#/requests/${x.requestId}`, verified: x.verified };
  });
}
async function past(client: PoolClient): Promise<SearchRecord[]> {
  const { rows, names } = await one<{ rows: Purchase[]; names: Record<string, string> }>(client, 'purchase_history()', []), cards = await one<Record<string, Card>>(client, 'goods_card_list()', []);
  return rows.filter((x) => x.match === 'same').map((x, i) => {
    const own = goodsKey(x.name, x.unit), key = names[own] ?? own, card = cards[key] ?? cards[own];
    return { id: `${x.from}:${x.id}:${i}`, source: 'past', priceClass: CLASS[x.kind], name: x.name, brand: card?.maker, model: card?.model, params: card?.params, priceMinor: x.priceMinor, per: x.per, unit: x.unit, currency: x.currency, vat: x.vat, delivery: x.delivery, qty: x.qty,
      date: x.date, seller: x.supplier, party: null, href: `#/research/history/${key}` };
  });
}
async function researched(client: PoolClient): Promise<SearchRecord[]> {
  return (await one<Array<{ id: string; researchId: string; name: string; price: Observation }>>(client, 'search_research_prices()', [])).map(({ id, researchId, name, price: p }) => ({
    id, source: 'researches', priceClass: CLASS[p.kind], name, params: [], priceMinor: p.priceMinor, per: p.qty, unit: p.unit, currency: p.currency ?? 'KZT', vat: p.vat, delivery: p.delivery, qty: p.offered, region: p.region,
    date: p.date, validUntil: p.validUntil, seller: p.source, party: null, href: `#/research/${researchId}`, document: p.doc?.name, checked: p.checked }));
}

export function readQuestion(input: unknown) {
  const x = object(input, 'body', ['title', 'category', 'unit', 'qty', 'lines']);
  const qty = text(x.qty, 'qty', 20);
  if (qty && !/^\d{1,12}(\.\d{1,3})?$/.test(qty)) refuse('qty');
  return { title: text(x.title, 'title', 200, 3)!, category: text(x.category, 'category', 60) ?? '', unit: text(x.unit, 'unit', 20) ?? '', ...(qty ? { qty } : {}),
    lines: list(x.lines ?? [], 'lines', 60).map((row, i) => {
      const at = `lines.${i + 1}`, y = object(row, at, ['name', 'value', 'unit', 'must']), unit = text(y.unit, `${at}.unit`, 30);
      return { name: text(y.name, `${at}.name`, 200, 1)!, value: text(y.value, `${at}.value`, 500, 1)!, ...(unit ? { unit } : {}), must: flag(y.must, `${at}.must`) };
    }) };
}

@Controller('v1/companies/:companyId/research/search')
@UseGuards(AuthGuard)
export class SearchController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext(request.auth.userId, company, work); } catch (error) { return databaseError(error); }
  }

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => ({ items: await one(client, 'search_list()', []) }));
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  search(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const question = readQuestion(input);
    return this.run(request, company, async (client) => {
      const inspect = await authorizeSearch(() => one(client, 'search_list()', []),
        (event) => console.info('research.search.preview', event));
      // A source that fails takes back only its own work and does not stop the others.
      const own = (code: string, read: (client: PoolClient) => Promise<SearchRecord[]>): SourceAdapter => ({ code, outside: false, state: 'works', search: async () => {
        await client.query('SAVEPOINT source');
        try { const found = await read(client); await client.query('RELEASE SAVEPOINT source'); return found; } catch (error) { await client.query('ROLLBACK TO SAVEPOINT source'); throw error; }
      } });
      await client.query("SET LOCAL statement_timeout = '4s'");
      const outside = sources.filter((x) => x.outside && !['rates', 'statistics', 'recognition'].includes(x.code)).map((x): SourceAdapter => ({ code: x.code, outside: true, state: x.state }));
      const { records, sources: answers } = await askSources([own('offers', offers), own('past', past), own('researches', researched), ...outside]);
      const { items, asks, counts } = readHits(question, records, today());
      inspect(question, items);
      const outcome = { ...counts, suitable: items.filter((x) => x.admitted).length, failed: answers.filter((x) => ['failed', 'timeout', 'paused'].includes(x.status)).map((x) => x.code) };
      await one(client, 'search_keep($1, $2, $3)', [question, outcome, createHash('sha256').update(JSON.stringify(question)).digest()]);
      return { question, sources: answers, counts: outcome, asks, items: items.slice(0, 200), cut: Math.max(0, items.length - 200) };
    });
  }

  @Delete(':id')
  @HttpCode(204)
  async forget(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.run(request, company, (client) => one(client, 'search_forget($1)', [id]));
  }
}
