import { Body, ConflictException, Controller, Get, Header, HttpCode, Module, NotFoundException, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';
import { readDocumentLanguage } from '../document-language';
import { goodsKey } from '../research/history/history';
import { historyOf } from '../research/history/history.controller';
import { passportDocx, passportPdf, passportXlsx } from '../research/passport-files';
import { groupPassport } from '../research/groups/group-passport';
import { passport } from '../research/passport';
import { groupDocument, researchDocument } from '../research/version-document';
import { flag, list, object, one, pick, refuse, text } from '../research/research-body';
import { type Comparison, type Cost, COSTS, decide, explain, type Extra, KINDS as kinds, type Kind, lineTotal, type Option, type Rules, snapshot, trial, type Weights, WEIGHTS } from './decide';
import type { PointChange } from './compliance';
import { type GuestAnswer, withGuests } from './guests';
import { type Prepared, purchasePackage } from './purchase-package';
import { type Baseline, type DecisionBody, decisionReport, type Needed, type Saved, type Savings } from './decision-report';

// TAP-131: the decision of a buyer. The server counts the ways and keeps the chosen one; a person chooses, another may approve. No supplier
// is selected and no contact is opened here. The rules are written down in docs/adr/0012-purchase-decision.md.
const uuid = new ParseUUIDPipe({ version: '4' });

function readRules(value: unknown): Rules {
  const x = object(value, 'rules', ['verified', 'noPrepay', 'pickup', 'maxDays', 'analogs', 'minWarranty', 'documents', 'receivingMinor', 'extras', 'weights', 'budgetMinor', 'vatOnly', 'split', 'costs', 'qty', 'points']);
  const days = x.maxDays ?? null;
  if (days !== null && (!Number.isInteger(days) || (days as number) < 0 || (days as number) > 365)) refuse('rules.maxDays');
  const analogs = list(x.analogs ?? [], 'rules.analogs', 200).map((key) => (typeof key === 'string' && /^\d{1,3}:\d{1,4}$/.test(key) ? key : refuse('rules.analogs')));
  const warranty = x.minWarranty ?? null, sum = (value: unknown, field: string) => (value === null || value === undefined ? null : typeof value === 'string' && /^\d{1,15}$/.test(value) ? value : refuse(field));
  if (warranty !== null && (!Number.isInteger(warranty) || (warranty as number) < 1 || (warranty as number) > 240)) refuse('rules.minWarranty');
  const extras = list(x.extras ?? [], 'rules.extras', 50).map((row, i): Extra => {
    const at = `rules.extras.${i + 1}`, y = object(row, at, ['supplierNo', 'minMinor', 'fromMinor', 'percent']), percent = y.percent ?? null;
    if (!Number.isInteger(y.supplierNo) || (y.supplierNo as number) < 1 || (y.supplierNo as number) > 9999) refuse(at);
    if (percent !== null && (typeof percent !== 'number' || !(percent > 0 && percent < 100) || Math.round(percent * 100) !== Number((percent * 100).toFixed(6)))) refuse(at);
    return { supplierNo: y.supplierNo as number, minMinor: sum(y.minMinor, at), fromMinor: sum(y.fromMinor, at), percent: percent as number | null };
  }).filter((e) => e.minMinor || e.percent);
  if (new Set(extras.map((e) => e.supplierNo)).size !== extras.length) refuse('rules.extras');
  let weights: Weights | null = null;
  if (x.weights !== undefined && x.weights !== null) {
    const y = object(x.weights, 'rules.weights', [...WEIGHTS]);
    for (const name of WEIGHTS) if (!Number.isInteger(y[name]) || (y[name] as number) < 0 || (y[name] as number) > 3) refuse('rules.weights');
    if (WEIGHTS.some((name) => y[name])) weights = Object.fromEntries(WEIGHTS.map((name) => [name, y[name]])) as unknown as Weights;
  }
  // TAP-189. What is not set is left out, so that the rules of an earlier decision stay the same document.
  const budget = sum(x.budgetMinor, 'rules.budgetMinor'), more: Partial<Rules> = {}, line = (value: unknown, field: string) => (Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 50 ? value as number : refuse(field));
  if (budget && !/^0+$/.test(budget)) more.budgetMinor = budget;
  if (x.vatOnly !== undefined && flag(x.vatOnly, 'rules.vatOnly')) more.vatOnly = true;
  if (x.split !== undefined && flag(x.split, 'rules.split')) more.split = true;
  const costs = list(x.costs ?? [], 'rules.costs', 200).map((row, i): Cost => {
    const at = `rules.costs.${i + 1}`, y = object(row, at, ['supplierNo', 'kind', 'minor']);
    if (!Number.isInteger(y.supplierNo) || (y.supplierNo as number) < 1 || (y.supplierNo as number) > 9999) refuse(at);
    return { supplierNo: y.supplierNo as number, kind: pick(y.kind, at, COSTS), minor: sum(y.minor, at) ?? refuse(at) };
  });
  if (new Set(costs.map((c) => `${c.supplierNo}:${c.kind}`)).size !== costs.length) refuse('rules.costs');
  if (costs.length) more.costs = costs;
  if (x.qty !== undefined && x.qty !== null) {
    if (typeof x.qty !== 'object' || Array.isArray(x.qty)) refuse('rules.qty');
    const qty = Object.fromEntries(Object.entries(x.qty as Record<string, unknown>).map(([no, value]) => [line(Number(no), 'rules.qty'), typeof value === 'string' && /^\d{1,12}(\.\d{1,3})?$/.test(value) && /[1-9]/.test(value) ? value : refuse('rules.qty')]));
    if (Object.keys(qty).length) more.qty = qty;
  }
  const points = list(x.points ?? [], 'rules.points', 100).map((row, i): PointChange => {
    const at = `rules.points.${i + 1}`, y = object(row, at, ['lineNo', 'no', 'value']);
    return { lineNo: line(y.lineNo, at), no: line(y.no, at), value: y.value === null ? null : text(y.value, at, 100, 1)! };
  });
  if (new Set(points.map((p) => `${p.lineNo}:${p.no}`)).size !== points.length) refuse('rules.points');
  if (points.length) more.points = points;
  const receiving = sum(x.receivingMinor, 'rules.receivingMinor');
  return { ...more, ...(weights ? { weights } : {}), minWarranty: warranty as number | null, documents: x.documents === undefined ? false : flag(x.documents, 'rules.documents'), receivingMinor: receiving && receiving !== '0' ? receiving : null, extras, verified: flag(x.verified, 'rules.verified'), noPrepay: flag(x.noPrepay, 'rules.noPrepay'), pickup: flag(x.pickup, 'rules.pickup'), maxDays: days as number | null, analogs: [...new Set(analogs)].sort() };
}
/** The same rules out of an address: ?verified=1&noPrepay=1&pickup=1&maxDays=5&analogs=1:2,3:1&minWarranty=12&documents=1&receivingMinor=500000&extras=supplier:least:from:percent,...&weights=price:time:payment:suppliers&budgetMinor=100000&vatOnly=1&split=1&costs=supplier:kind:sum,... A trial of other quantities and requirements is only sent in a body. */
function rulesOf(query: Record<string, unknown>): Rules {
  const yes = (name: string) => (query[name] === undefined || query[name] === '0' ? false : query[name] === '1' ? true : refuse(name));
  const { maxDays, analogs } = query;
  if (maxDays !== undefined && (typeof maxDays !== 'string' || !/^\d{1,3}$/.test(maxDays))) refuse('maxDays');
  if (analogs !== undefined && typeof analogs !== 'string') refuse('analogs');
  const { minWarranty, receivingMinor, extras } = query;
  if (minWarranty !== undefined && (typeof minWarranty !== 'string' || !/^\d{1,3}$/.test(minWarranty))) refuse('minWarranty');
  if (extras !== undefined && (typeof extras !== 'string' || (extras && !/^\d{1,4}:\d{0,15}:\d{0,15}:[\d.]{0,5}(,\d{1,4}:\d{0,15}:\d{0,15}:[\d.]{0,5})*$/.test(extras)))) refuse('extras');
  const more = extras ? (extras as string).split(',').map((row) => { const [no, least, from, percent] = row.split(':'); return { supplierNo: Number(no), minMinor: least || null, fromMinor: from || null, percent: percent ? Number(percent) : null }; }) : [];
  if (query.weights !== undefined && (typeof query.weights !== 'string' || !/^[0-3](:[0-3]){3}$/.test(query.weights))) refuse('weights');
  const marks = query.weights ? (query.weights as string).split(':').map(Number) : null;
  const { budgetMinor, costs } = query;
  if (costs !== undefined && (typeof costs !== 'string' || (costs && !/^\d{1,4}:[a-z]{1,10}:\d{1,15}(,\d{1,4}:[a-z]{1,10}:\d{1,15})*$/.test(costs)))) refuse('costs');
  return readRules({ ...(yes('vatOnly') ? { vatOnly: true } : {}), ...(yes('split') ? { split: true } : {}), budgetMinor: budgetMinor ?? null, costs: costs ? (costs as string).split(',').map((row) => { const [no, kind, minor] = row.split(':'); return { supplierNo: Number(no), kind, minor }; }) : [], weights: marks && Object.fromEntries(WEIGHTS.map((name, i) => [name, marks[i]])), minWarranty: minWarranty === undefined ? null : Number(minWarranty), documents: yes('documents'), receivingMinor: receivingMinor ?? null, extras: more, verified: yes('verified'), noPrepay: yes('noPrepay'), pickup: yes('pickup'), maxDays: maxDays === undefined ? null : Number(maxDays), analogs: analogs ? (analogs as string).split(',') : [] });
}

/** Asks the preparation side; it may be switched off, or closed to this person: then there is nothing to add. */
async function ifOpen<T>(client: PoolClient, ask: () => Promise<T>): Promise<T | null> {
  await client.query('SAVEPOINT preparation');
  try { return await ask(); } catch (error) {
    if (!String((error as { code?: string }).code).startsWith('SM')) throw error;
    await client.query('ROLLBACK TO SAVEPOINT preparation');
    return null;
  }
}
/** What the same goods cost the last time, on the same terms. No table of past purchases, or no right to see it: nothing to compare with. */
const past = (client: PoolClient) => ifOpen(client, () => historyOf(client));
export function savingsOf(option: Option, request: string, history: Awaited<ReturnType<typeof historyOf>> | null): Savings | null {
  if (!history) return null;
  const x: Savings = { compared: 0, of: 0, nowMinor: '0', pastMinor: '0', lines: [] };
  let now = 0n, was = 0n;
  for (const s of option.suppliers) {
    const vat = s.vatIncluded ? 'included' : 'excluded', delivery = s.deliveryMode === 'delivery' && s.deliveryCostMinor === '0' ? 'included' : 'excluded';
    for (const line of s.lines) {
      x.of += 1;
      if (line.analog) continue;
      const own = goodsKey(line.name, line.unit), goods = history.items.find((g) => g.key === (history.names[own] ?? own));
      const last = (goods?.series ?? []).filter((q) => q.currency === 'KZT' && q.vat === vat && q.delivery === delivery).flatMap((q) => q.entries).filter((e) => e.id !== request).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))[0];
      if (!last) continue;
      x.compared += 1; now += BigInt(line.lineTotalMinor); was += lineTotal(last.unitMinor, line.qty);
      x.lines.push({ lineNo: line.lineNo, pastUnitMinor: last.unitMinor, date: last.date });
    }
  }
  return { ...x, nowMinor: now.toString(), pastMinor: was.toString() };
}

/** The prices line by line, for the table of positions against suppliers. */
const pricesOf = (table: Comparison): DecisionBody['prices'] => table.lines.map((line) => ({ lineNo: line.lineNo, name: [line.name, line.brand, line.model].filter(Boolean).join(' '), offers: line.offers.filter((c) => c.unitPriceMinor !== null && !c.expired).map((c) => ({ supplierNo: c.supplierNo, unitPriceMinor: c.unitPriceMinor!, analog: c.analog, short: c.short })) }));
/** The sum the buyer had planned, with where it comes from. Kept in the decision and never counted anew. */
function readBaseline(value: unknown): Baseline | null {
  if (value === undefined || value === null) return null;
  const x = object(value, 'baseline', ['minor', 'source']);
  if (typeof x.minor !== 'string' || !/^[1-9]\d{0,14}$/.test(x.minor)) refuse('baseline.minor');
  return { minor: x.minor as string, source: text(x.source, 'baseline.source', 200, 3)! };
}

/** The request as it was when the decision was made, read under the person's own rights. */
async function needOf(client: PoolClient, id: string, revision: number): Promise<Needed> {
  const { rows: [need] } = await client.query<Needed>(`SELECT p.public_no AS "publicNo", r.title, r.revision_no AS revision, r.description, r.needed_by::text AS "neededBy", r.payment_terms AS "paymentTerms", r.vat_required AS "vatRequired", r.delivery_mode AS "deliveryMode",
      r.partial_allowed AS "partialAllowed", r.budget_minor::text AS "budgetMinor", r.warranty_months AS "warrantyMonths", (SELECT jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'name', i.name, 'brand', i.brand, 'model', i.model, 'specs', i.specs, 'qty', i.requested_qty::text, 'unit', i.unit_code,
        'analogsAllowed', i.analogs_allowed) ORDER BY i.line_no) FROM request_items i WHERE i.request_id = r.request_id AND i.revision_no = r.revision_no) AS items
    FROM purchase_requests p JOIN request_revisions r ON r.request_id = p.id WHERE p.id = $1 AND r.revision_no = $2`, [id, revision]);
  if (!need?.items) throw new NotFoundException('Request not found');
  return need;
}

/** The saved input is for counting again; the page only needs to know that it is there. */
const light = <T extends Saved | null>(saved: T): T => {
  if (!saved?.body.input) return saved;
  const { input: _input, ...body } = saved.body;
  return { ...saved, body: { ...body, repeatable: true } };
};
/** How the need has changed from one revision to the next: only what a count depends on. */
function changesOf(was: Needed, now: Needed) {
  const before = new Map(was.items.map((i) => [i.lineNo, i])), out: Array<Record<string, unknown>> = [];
  for (const i of now.items) {
    const old = before.get(i.lineNo);
    before.delete(i.lineNo);
    if (!old) { out.push({ what: 'added', lineNo: i.lineNo, name: i.name }); continue; }
    if (Number(old.qty) !== Number(i.qty) || old.unit !== i.unit) out.push({ what: 'qty', lineNo: i.lineNo, name: i.name, was: String(Number(old.qty)), now: String(Number(i.qty)), unit: i.unit });
    if ([old.name, old.brand, old.model, old.specs].join('\n') !== [i.name, i.brand, i.model, i.specs].join('\n')) out.push({ what: 'specs', lineNo: i.lineNo, name: i.name });
  }
  for (const i of before.values()) out.push({ what: 'removed', lineNo: i.lineNo, name: i.name });
  return out;
}

@Controller('v1/companies/:companyId')
@UseGuards(AuthGuard)
class DecisionsController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext(request.auth.userId, company, work); } catch (error) { return databaseError(error); }
  }
  private async count(client: PoolClient, id: string, rules: Rules) {
    const at = new Date();
    const table = withGuests(await one<Comparison>(client, 'rfq_buyer_comparison($1)', [id]), (await one<{ items: GuestAnswer[] }>(client, 'guest_answers($1)', [id])).items);
    // What was asked for and by when is read under the person's own rights.
    const need = await needOf(client, id, table.request.revision), specs = new Map(need.items.map((i) => [i.lineNo, i.specs]));
    table.request.neededBy = need.neededBy;
    for (const line of table.lines) line.specs = specs.get(line.lineNo) ?? null;
    // A request that asked for a pickup has said so itself.
    const count = (y: Rules) => decide(table, { ...y, pickup: y.pickup || table.request.deliveryMode === 'pickup' }, at);
    return { table, found: count(rules), at, count };
  }

  @Get('decisions')
  @Header('Cache-Control', 'no-store, private')
  async all(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => {
      const items = await one<Array<{ requestId: string }>>(client, 'decision_list()', []);
      // The requests are read under the person's own rights: the title for the list of approvals, the status for "it waits for nobody".
      const { rows } = await client.query<{ id: string; title: string; publicNo: string; status: string }>('SELECT id, title, public_no AS "publicNo", status FROM purchase_requests WHERE id = ANY($1)', [items.map((x) => x.requestId)]);
      const of = new Map(rows.map((r) => [r.id, r]));
      return { items: items.map((x) => ({ ...x, title: of.get(x.requestId)?.title, publicNo: of.get(x.requestId)?.publicNo, requestStatus: of.get(x.requestId)?.status })) };
    });
  }

  /** The plan and the result of all purchases: confirmed by a paid sum and only expected, always apart. */
  @Get('plan-results')
  @Header('Cache-Control', 'no-store, private')
  results(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query('months') months: unknown) {
    const n = months === undefined ? 6 : typeof months === 'string' && /^\d{1,2}$/.test(months) ? Number(months) : null;
    return this.run(request, company, (client) => one(client, 'plan_results($1)', [n]));
  }

  /** Calendar time from the beginning to the report, the approval and the decision; a median only from five cases. */
  @Get('preparation-times')
  @Header('Cache-Control', 'no-store, private')
  times(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query('months') months: unknown) {
    const n = months === undefined ? 6 : typeof months === 'string' && /^\d{1,2}$/.test(months) ? Number(months) : null;
    return this.run(request, company, (client) => one(client, 'preparation_times($1)', [n]));
  }

  /** The three ways under the rules of the address, and the last decision that was saved. */
  @Get('requests/:id/decision/options')
  @Header('Cache-Control', 'no-store, private')
  options(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Query() query: Record<string, unknown>) {
    return this.ways(request, company, id, rulesOf(query));
  }
  /** The same count for a trial of other quantities and requirements, and what has changed since the conditions before. Nothing is kept. */
  @Post('requests/:id/decision/options')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  trial(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const form = object(input, 'body', ['rules', 'before', 'kind']);
    return this.ways(request, company, id, readRules(form.rules), form.before === undefined || form.before === null ? null : readRules(form.before), form.kind === undefined ? 'cheapest' : pick(form.kind, 'kind', kinds));
  }
  private ways(request: AuthenticatedRequest, company: string, id: string, rules: Rules, before: Rules | null = null, kind: Kind = 'cheapest') {
    return this.run(request, company, async (client) => {
      const { table, found, count } = await this.count(client, id, rules), history = found.options.cheapest ? await past(client) : null;
      const { id: _id, revision: _revision, ...about } = table.request;
      if (before) await client.query("SELECT public.product_mark('tried')");
      const ratings = await one<Array<{ supplierNo: number; supplierRating: { count: number } | null }>>(client, 'rfq_buyer_offers($1)', [id]);
      return { request: { id, ...about }, ...found, ...(before ? { change: explain(count(before), found, kind) } : {}), lines: table.lines.map((l) => ({ lineNo: l.lineNo, name: l.name, qty: l.qty, unit: l.unit })),
        sources: snapshot(table).offers.map((o) => ({ supplierNo: o.supplierNo, version: o.version, submittedAt: o.submittedAt, validUntil: o.validUntil, documents: o.documents, files: table.offers.find((y) => y.supplierNo === o.supplierNo)?.files ?? null, warrantyMonths: o.warrantyMonths, rating: ratings.find((r) => r.supplierNo === o.supplierNo)?.supplierRating ?? null })),
        prices: pricesOf(table), savings: Object.fromEntries(kinds.map((name) => [name, found.options[name] && savingsOf(found.options[name]!, id, history)])), saved: light(await one<Saved | null>(client, 'decision_read($1, NULL)', [id])) };
    });
  }

  @Get('requests/:id/decision')
  @Header('Cache-Control', 'no-store, private')
  async last(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return { decision: light(await this.run(request, company, (client) => one<Saved | null>(client, 'decision_read($1, NULL)', [id]))) };
  }

  /** Counts a saved decision again out of its own data: the same input and rules have to give the same sum. */
  @Get('requests/:id/decision/:no/recount')
  @Header('Cache-Control', 'no-store, private')
  recount(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number) {
    return this.run(request, company, async (client) => {
      const saved = await one<Saved | null>(client, 'decision_read($1, $2)', [id, no]);
      if (!saved) throw new NotFoundException('Decision not found');
      const { input, countedAt, rules, option } = saved.body;
      if (!input || !countedAt) return { no, repeatable: false };
      const again = decide(input, rules, new Date(countedAt)).options[saved.kind], brief = (o: Option | null) => o && { totalMinor: o.totalMinor, suppliers: o.suppliers.map((s) => s.supplierNo) };
      return { no, repeatable: true, countedAt, same: JSON.stringify(brief(again)) === JSON.stringify(brief(option)), savedMinor: option.totalMinor, againMinor: again?.totalMinor ?? null };
    });
  }

  /** The history of a purchase: how the need changed, the offers and their prices, every decision and its answer. Suppliers have numbers only. */
  @Get('requests/:id/trail')
  @Header('Cache-Control', 'no-store, private')
  trail(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.run(request, company, async (client) => {
      const found = await one<{ revisions: Array<{ no: number; at: string }>; events: Array<{ at: string; what: string }> }>(client, 'purchase_trail($1)', [id]);
      const events: Array<Record<string, unknown> & { at: string }> = [...found.events];
      let was: Needed | null = null;
      for (const r of found.revisions.slice(-20)) {
        const now: Needed = await needOf(client, id, r.no);
        if (was) events.push({ at: r.at, what: 'revision', no: r.no, changes: changesOf(was, now) });
        was = now;
      }
      return { events: events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)) };
    });
  }

  /** The page names the way, the rules and the sum it has shown; the figures are counted here again. Another sum: the offers have changed since. */
  @Post('requests/:id/decision')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store, private')
  save(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const form = object(input, 'body', ['kind', 'rules', 'totalMinor', 'baseline']), baseline = readBaseline(form.baseline), kind: Kind = pick(form.kind, 'kind', kinds), rules = readRules(form.rules);
    const shown = typeof form.totalMinor === 'string' && /^\d{1,18}$/.test(form.totalMinor) ? form.totalMinor : refuse('totalMinor');
    // Suppliers have answered to the request and not to a trial: another quantity or requirement belongs into the request first.
    if (trial(rules)) refuse('rules.trial');
    return this.run(request, company, async (client) => {
      const { table, found, at } = await this.count(client, id, rules), option = found.options[kind], input = snapshot(table);
      if (!option || option.totalMinor !== shown) throw new ConflictException('The offers have changed');
      const body: DecisionBody = {
        request: { publicNo: table.request.publicNo, title: table.request.title }, rules: found.rules, answers: found.answers, considered: found.considered, limited: found.limited, approx: found.approx, option, excluded: found.excluded, savings: savingsOf(option, id, await past(client)),
        others: kinds.filter((x) => x !== kind).flatMap((x) => { const y = found.options[x]; return y ? [{ kind: x, totalMinor: y.totalMinor, leadDays: y.leadDays, suppliers: y.suppliers.map((s) => s.supplierNo) }] : []; }),
        prices: pricesOf(table), ...(baseline ? { baseline } : {}), fits: found.fits, left: found.left, risks: found.risks, vatMixed: found.vatMixed,
      };
      // The base keeps up to 400 000 bytes. A very large table is saved without its input, and the report says so.
      const whole = { ...body, input, countedAt: at.toISOString() };
      if (Buffer.byteLength(JSON.stringify(whole)) < 330_000) Object.assign(body, whole);
      return { decision: light(await one<Saved>(client, 'decision_save($1, $2, $3, $4, $5)', [id, found.revision, kind, option.totalMinor, JSON.stringify(body)])) };
    });
  }

  @Post('requests/:id/decision/:no/verdict')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  verdict(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Body() input: unknown) {
    const form = object(input, 'body', ['verdict', 'remark']), verdict = pick(form.verdict, 'verdict', ['approved', 'returned'] as const), remark = text(form.remark, 'remark', 2000, verdict === 'returned' ? 3 : 0) ?? null;
    return this.run(request, company, async (client) => ({ decision: light(await one<Saved>(client, 'decision_decide($1, $2, $3, $4)', [id, no, verdict, remark])) }));
  }

  /** What was really paid, said by whoever buys; an empty sum takes it back. */
  @Post('requests/:id/decision/:no/paid')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  paid(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Body() input: unknown) {
    const { paidMinor } = object(input, 'body', ['paidMinor']);
    if (paidMinor !== null && (typeof paidMinor !== 'string' || !/^[1-9]\d{0,14}$/.test(paidMinor))) refuse('paidMinor');
    return this.run(request, company, async (client) => ({ decision: light(await one<Saved>(client, 'decision_paid($1, $2, $3)', [id, no, paidMinor])) }));
  }

  private async file(request: AuthenticatedRequest, company: string, id: string, no: number, lang: unknown) {
    const language = readDocumentLanguage(lang);
    return this.run(request, company, async (client) => {
      const saved = await one<Saved | null>(client, 'decision_read($1, $2)', [id, no]);
      if (!saved) throw new NotFoundException('Decision not found');
      await client.query("SELECT public.product_mark('report')");
      const units = await client.query<{ units: Record<string, { ru: string; kk: string }> }>("SELECT jsonb_object_agg(code, jsonb_build_object('ru', name_ru, 'kk', name_kk)) AS units FROM rfq_units");
      return { language, createdAt: saved.createdAt, report: decisionReport(saved, units.rows[0].units, language, process.env.DEMO_MODE === 'on', await needOf(client, id, saved.revision)) };
    });
  }

  /** TAP-159: the request, its preparation and the decision in one file. */
  @Get('requests/:id/decision/:no/package/:format')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async package(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Param('format') wanted: string, @Query('lang') lang: unknown) {
    const language = readDocumentLanguage(lang), format = pick(wanted, 'format', ['pdf', 'docx', 'xlsx'] as const);
    const made = await this.run(request, company, async (client) => {
      const saved = await one<Saved | null>(client, 'decision_read($1, $2)', [id, no]);
      if (!saved) throw new NotFoundException('Decision not found');
      await client.query("SELECT public.product_mark('report')");
      const need = await needOf(client, id, saved.revision), { rows: [{ units }] } = await client.query<{ units: Record<string, { ru: string; kk: string }> }>("SELECT jsonb_object_agg(code, jsonb_build_object('ru', name_ru, 'kk', name_kk)) AS units FROM rfq_units");
      const links = await ifOpen(client, () => one<Array<{ requestId: string; place: 'research' | 'group'; of: string; no: number }>>(client, 'purchase_link_list()', [])), from = links?.find((x) => x.requestId === id);
      let prepared: Prepared | null = null;
      if (from?.place === 'group') { const x = await groupDocument(client, from.of, from.no, format); prepared = { report: groupPassport(x, language), positions: x.result.total.positions, priced: x.result.total.priced }; }
      else if (from) { const x = await researchDocument(client, from.of, from.no, format); prepared = { report: passport(x, language), positions: 1, priced: x.result.summary?.estimate || (!x.result.summary && x.result.ranges.length) ? 1 : 0 }; }
      return { createdAt: saved.createdAt, file: purchasePackage(saved, need, prepared, decisionReport(saved, units, language, process.env.DEMO_MODE === 'on', need, true), units, language) };
    });
    const [content, type] = format === 'pdf' ? [await passportPdf(made.file, language, made.createdAt), 'application/pdf'] : format === 'docx' ? [passportDocx(made.file), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
      : [passportXlsx(made.file), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'];
    return new StreamableFile(content, { type, disposition: `attachment; filename="klick-package-${no}.${format}"` });
  }

  @Get('requests/:id/decision/:no/report.pdf')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async pdf(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    const x = await this.file(request, company, id, no, lang);
    return new StreamableFile(await passportPdf(x.report, x.language, x.createdAt), { type: 'application/pdf', disposition: `attachment; filename="klick-report-${no}.pdf"` });
  }

  @Get('requests/:id/decision/:no/report.xlsx')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async xlsx(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    return new StreamableFile(passportXlsx((await this.file(request, company, id, no, lang)).report), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', disposition: `attachment; filename="klick-report-${no}.xlsx"` });
  }

  @Get('requests/:id/decision/:no/report.docx')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async docx(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Param('no', ParseIntPipe) no: number, @Query('lang') lang: unknown) {
    return new StreamableFile(passportDocx((await this.file(request, company, id, no, lang)).report), { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', disposition: `attachment; filename="klick-report-${no}.docx"` });
  }
}

@Module({ imports: [DatabaseModule, AuthModule], controllers: [DecisionsController] })
export class DecisionsModule {}
