// TAP-130: whom to buy what from, counted under the buyer's own rules. Plain enumeration, no model; weights only when the buyer sets them (TAP-150): every sum can be
// checked by hand. Klick shows three ways and why; the person decides. The rules are written down in docs/adr/0012-purchase-decision.md.
import { type Answer, type Colour, type FitKind, type Goods, type LineFit, lineFit, type PointChange } from './compliance';

/** What a supplier told the buyer besides the offer: the least sum it ships, and a discount from a sum. The offer has no such fields, so the buyer enters it. */
export interface Extra { supplierNo: number; minMinor: string | null; fromMinor: string | null; percent: number | null }
/** The last four came with TAP-143; a decision saved before has none of them. `receivingMinor`: what taking in one delivery costs the buyer. */
/** How much each thing matters to the buyer, 0 to 3 (TAP-150). */
export interface Weights { price: number; time: number; payment: number; suppliers: number }
export const WEIGHTS = ['price', 'time', 'payment', 'suppliers'] as const;
/** Costs beside the offer, by supplier (TAP-189). 'service' is paid while the goods are used: it is no part of the purchase. */
export const COSTS = ['trip', 'install', 'fee', 'other', 'service'] as const;
export type CostKind = (typeof COSTS)[number];
export interface Cost { supplierNo: number; kind: CostKind; minor: string }
/** The last six came with TAP-189. `qty` and `points` are a trial: "what if". Suppliers have not answered to it, so it is never saved as a decision. */
export interface Rules { budgetMinor?: string; vatOnly?: true; split?: true; costs?: Cost[]; qty?: Record<string, string>; points?: PointChange[]; weights?: Weights | null; verified: boolean; noPrepay: boolean; pickup: boolean; maxDays: number | null; analogs: string[]; minWarranty?: number | null; documents?: boolean; receivingMinor?: string | null; extras?: Extra[] }
interface Cell { supplierNo: number; availability: string; unitPriceMinor: string | null; qty: string | null; analog: boolean; analogNote: string | null; short: boolean; expired: boolean; analogParams?: Answer[] | null; analogDocument?: string | null; goods?: Goods | null; deviation?: string | null;
  /** An answer by a link names a price and nothing about the stock. */
  stockUnknown?: true }
export interface Line { lineNo: number; name: string; brand: string | null; model: string | null; unit: string; qty: string; specs?: string | null; offers: Cell[] }
export interface Offer {
  supplierNo: number; supplierVerified: boolean; version: number; comparable: boolean; outdated: boolean; status: string; offeredLines: number | null; deliveryMode: 'delivery' | 'pickup'; deliveryCostMinor: string;
  vatIncluded: boolean; leadDays: number; validUntil: string; paymentTerms: string | null; prepayPercent: number | null; paymentDays: number | null; warrantyMonths?: number | null; documents?: unknown; files?: unknown; submittedAt?: string;
  /** An answer by a link that has not named the delivery, the VAT, the time or how long it holds (TAP-149). */
  incomplete?: boolean;
}
export interface Comparison { request: { id: string; publicNo: string; title: string; status: string; revision: number; vatRequired: boolean; deliveryMode: string; partialAllowed: boolean; neededBy?: string }; lines: Line[]; offers: Offer[] }

export interface Taken { lineNo: number; name: string; qty: string; unit: string; unitPriceMinor: string; lineTotalMinor: string; analog: boolean; analogNote: string | null; availability: string; /** only a part of the quantity comes from here */ part?: true; fit?: Colour }
/** What is known to speak against a supplier, and what nobody has named: the second is uncertainty, not a fault. */
export type Known = 'prepay' | 'no_warranty' | 'to_order' | 'no_vat' | 'pickup' | 'soon_over' | 'after_need' | 'outdated' | 'expired';
export type Unknown = 'unverified' | 'payment_unknown' | 'warranty_unknown' | 'documents_unknown' | 'stock_unknown' | 'fit_unknown' | 'incomplete';
export type Good = 'verified' | 'warranty' | 'documents' | 'in_stock' | 'pay_after' | 'vat';
export interface SupplierRisk { supplierNo: number; known: Known[]; unknown: Unknown[]; good: Good[] }
/** Why a sum is not final yet. */
export type Open = 'pickup' | 'no_vat' | 'assumed' | 'cost_gap';
export interface Share {
  supplierNo: number; offerVersion: number; verified: boolean; deliveryMode: string; deliveryCostMinor: string; leadDays: number; validUntil: string; vatIncluded: boolean;
  paymentTerms: string | null; prepayPercent: number | null; paymentDays: number | null; itemsMinor: string; totalMinor: string; discountMinor?: string; costsMinor?: string; serviceMinor?: string; known?: Known[]; unknown?: Unknown[]; part: boolean; lines: Taken[];
}
export type Kind = 'cheapest' | 'single' | 'fastest' | 'fewest' | 'terms' | 'balanced' | 'safest';
export const KINDS = ['cheapest', 'single', 'fastest', 'fewest', 'terms', 'balanced', 'safest'] as const;
export type Pro = 'low' | 'soon' | 'one' | 'after' | 'checked';
export type Risk = 'prepay' | 'payment_unknown' | 'unverified' | 'many' | 'part' | 'no_vat' | 'pickup' | 'analog' | 'to_order' | 'analog_unconfirmed' | 'line_split' | 'vat_mixed' | 'after_need';
export interface Option { kind: Kind; totalMinor: string; itemsMinor: string; deliveryMinor: string; discountMinor?: string; receivingMinor?: string; upfrontMinor?: string; leadDays: number; suppliers: Share[]; risks: Risk[];
  /** What speaks for it, and how far each thing is from the best one, in per cent: 0 the best, 100 the worst of the ways that are shown. */
  pros?: Pro[]; points?: Weights;
  /** Costs beside the offers that belong to the purchase; the whole cost with the use of the goods, only when it is named for every supplier. */
  costsMinor?: string; ownMinor?: string; open?: Open[]; marks?: { known: number; unknown: number } }
export type Reason = 'outdated' | 'incomplete' | 'expired' | 'unverified' | 'prepay' | 'payment_unknown' | 'pickup' | 'late' | 'warranty' | 'documents' | 'no_vat';
/** Why one line of an offer does not count, though the supplier itself is suitable. */
export type Left = 'unavailable' | 'short' | 'unfit' | 'waits';
export interface Decision {
  /** Every supplier that has answered, by number; `approx`: with a least sum or a discount the best way is not promised. */
  numbers: number[]; approx: boolean;
  revision: number; rules: Rules; whole: boolean; answers: number; considered: number; limited: number; options: Record<Kind, Option | null>;
  excluded: Array<{ supplierNo: number; reason: Reason }>; missing: number[]; relax: string[];
  analogs: Array<{ key: string; lineNo: number; name: string; supplierNo: number; note: string | null; unitPriceMinor: string; accepted: boolean; fit?: Colour; fitKind?: FitKind }>;
  /** TAP-189. */
  whatIf: boolean; vatMixed: boolean; left: Array<{ lineNo: number; supplierNo: number; reason: Left; qty?: string }>; fits: LineFit[]; risks: SupplierRisk[];
  /** The lowest sum of the ways that a budget has shut out. */
  overBudgetMinor?: string;
}

/** With more suppliers than this the best answers are taken first and the page says so: 2^12 ways are counted at once. */
export const MAX_SUPPLIERS = 12;
export const analogKey = (lineNo: number, supplierNo: number) => `${lineNo}:${supplierNo}`;
/** Price by quantity, rounded as the database does it for a chosen line. */
export function lineTotal(unitMinor: string, qty: string): bigint {
  const [whole, part = ''] = qty.split('.');
  return (BigInt(unitMinor) * BigInt(whole + part.padEnd(3, '0').slice(0, 3)) + 500n) / 1000n;
}

function refusal(o: Offer, rules: Rules): Reason | null {
  if (o.outdated) return 'outdated';
  if (o.incomplete) return 'incomplete';
  if (!o.comparable) return 'expired';
  if (rules.verified && !o.supplierVerified) return 'unverified';
  if (rules.noPrepay && !o.paymentTerms) return 'payment_unknown'; // what is not named is not taken for suitable
  if (rules.noPrepay && ['prepay', 'partial'].includes(o.paymentTerms!)) return 'prepay';
  if (!rules.pickup && o.deliveryMode === 'pickup') return 'pickup'; // the way there costs money nobody has named
  if (rules.vatOnly && !o.vatIncluded) return 'no_vat';
  if (rules.maxDays !== null && o.leadDays > rules.maxDays) return 'late';
  if (rules.minWarranty && (o.warrantyMonths ?? 0) < rules.minWarranty) return 'warranty'; // not named: not fulfilled
  if (rules.documents && !(Array.isArray(o.documents) ? o.documents.length : o.documents)) return 'documents';
  return null;
}

/** A quantity in thousandths. */
export const milli = (qty: string) => { const [whole, part = ''] = qty.split('.'); return BigInt(whole + part.padEnd(3, '0').slice(0, 3)); };
const words = (n: bigint) => { const part = (n % 1000n).toString().padStart(3, '0').replace(/0+$/, ''); return `${n / 1000n}${part ? `.${part}` : ''}`; };
const DAY = 86400_000;
const filled = (value: unknown) => Boolean(Array.isArray(value) ? value.length : value);
/** The marks of a supplier from what the offer says. Nothing here is guessed, and a missing answer is never written down as a fault. */
function marksOf(x: Comparison, o: Offer, fits: Map<string, LineFit>, at: Date): SupplierRisk {
  const cells = x.lines.flatMap((line) => line.offers.filter((c) => c.supplierNo === o.supplierNo && c.availability !== 'unavailable')), known: Known[] = [], unknown: Unknown[] = [], good: Good[] = [];
  const say = <T>(list: T[], code: T, yes: boolean) => { if (yes) list.push(code); };
  say(known, 'outdated', o.outdated); say(known, 'expired', o.status === 'expired'); say(unknown, 'incomplete', Boolean(o.incomplete));
  if (o.supplierVerified) good.push('verified'); else unknown.push('unverified');
  if (!o.paymentTerms) unknown.push('payment_unknown'); else if (o.paymentTerms === 'prepay' || o.paymentTerms === 'partial') known.push('prepay'); else good.push('pay_after');
  if (o.warrantyMonths === null || o.warrantyMonths === undefined) unknown.push('warranty_unknown'); else if (o.warrantyMonths === 0) known.push('no_warranty'); else good.push('warranty');
  if (filled(o.documents)) good.push('documents'); else unknown.push('documents_unknown');
  if (!o.incomplete) { if (o.vatIncluded) good.push('vat'); else known.push('no_vat'); }
  say(known, 'pickup', o.deliveryMode === 'pickup');
  say(known, 'to_order', cells.some((c) => c.availability === 'to_order')); say(unknown, 'stock_unknown', cells.some((c) => c.stockUnknown));
  say(good, 'in_stock', cells.length > 0 && cells.every((c) => c.availability === 'in_stock' && !c.stockUnknown));
  say(unknown, 'fit_unknown', x.lines.some((line) => { const fit = fits.get(analogKey(line.lineNo, o.supplierNo)); return fit?.kind === 'potential' || fit?.state === 'ask'; }));
  say(known, 'soon_over', o.status !== 'expired' && Boolean(o.validUntil) && new Date(o.validUntil).getTime() - at.getTime() < 3 * DAY);
  say(known, 'after_need', late(x, o, at));
  return { supplierNo: o.supplierNo, known, unknown, good };
}
/** The goods would come after the day they are needed by. */
const late = (x: Comparison, o: Offer, at: Date) => Boolean(x.request.neededBy) && !o.incomplete && new Date(at.getTime() + 5 * 3600_000 + o.leadDays * DAY).toISOString().slice(0, 10) > x.request.neededBy!;

interface Piece { from: Offer; qty: bigint; cost: bigint }
interface Way { total: bigint; days: number; who: Offer[]; upfront: bigint; credit: bigint; marks: number; known: number }
/** What of a sum is paid before the goods come. Terms nobody has named are taken for the worst ones. */
const before = (o: Offer, sum: bigint) => (!o.paymentTerms || o.paymentTerms === 'prepay' ? sum : o.paymentTerms === 'partial' ? (sum * BigInt(o.prepayPercent ?? 100) + 50n) / 100n : 0n);
const discount = (extra: Extra | undefined, items: bigint) => (extra?.percent && items >= BigInt(extra.fromMinor ?? 0) ? (items * BigInt(Math.round(extra.percent * 100)) + 5000n) / 10000n : 0n);

const PER_LINE = ['to_order', 'stock_unknown', 'fit_unknown'];
function count(x: Comparison, rules: Rules, at: Date) {
  const fits = new Map(x.lines.flatMap((line) => line.offers.filter((c) => c.availability !== 'unavailable').map((c) => [analogKey(line.lineNo, c.supplierNo), lineFit(line.lineNo, c.supplierNo, line.specs, c, rules.points)] as const)));
  const marks = new Map(x.offers.map((o) => [o.supplierNo, marksOf(x, o, fits, at)])), left: Decision['left'] = [], split = Boolean(rules.split && x.request.partialAllowed);
  const costs = new Map(x.offers.map((o) => [o.supplierNo, (rules.costs ?? []).filter((c) => c.supplierNo === o.supplierNo && c.kind !== 'service').reduce((a, c) => a + BigInt(c.minor), 0n)]));
  const budget = rules.budgetMinor ? BigInt(rules.budgetMinor) : null;
  let over: bigint | null = null;
  const extras = new Map((rules.extras ?? []).map((e) => [e.supplierNo, e])), receiving = BigInt(rules.receivingMinor ?? 0);
  const accepted = new Set(rules.analogs), lines = x.lines, excluded: Decision['excluded'] = [];
  const suited = x.offers.filter((o) => { const reason = refusal(o, rules); if (reason) excluded.push({ supplierNo: o.supplierNo, reason }); return !reason; });
  // A line counts with the whole quantity (or with a part of it, when the buyer lets it be split); an equivalent only after the buyer has
  // accepted it; goods that miss a mandatory requirement never, whatever they cost.
  const want = lines.map((line) => milli(rules.qty?.[line.lineNo] ?? line.qty)), room = new Map<string, bigint | null>();
  const cost = new Map(suited.map((o) => [o.supplierNo, lines.map((line, i) => {
    const cell = line.offers.find((c) => c.supplierNo === o.supplierNo), out = (reason: Left, qty?: string) => { left.push({ lineNo: line.lineNo, supplierNo: o.supplierNo, reason, ...(qty ? { qty } : {}) }); return null; };
    if (!cell) return null;
    if (cell.availability === 'unavailable' || cell.unitPriceMinor === null) return out('unavailable');
    if (fits.get(analogKey(line.lineNo, o.supplierNo))!.state === 'no') return out('unfit');
    if (cell.analog && !accepted.has(analogKey(line.lineNo, o.supplierNo))) return out('waits');
    // Who offered less than was asked for has named the limit. Who offered all of it was not asked about more.
    const most = cell.short ? milli(cell.qty ?? '0') : null;
    if (most === null || (most >= want[i] && want[i] < milli(line.qty))) { room.set(analogKey(line.lineNo, o.supplierNo), null); return lineTotal(cell.unitPriceMinor, words(want[i])); }
    if (split) room.set(analogKey(line.lineNo, o.supplierNo), most);
    return out('short', words(most));
  })]));
  /** Who gives how much of a line within a group; null when the group cannot give all of it. */
  const queue = split ? lines.map((line) => line.offers.filter((c) => room.has(analogKey(line.lineNo, c.supplierNo))).sort((a, b) => { const d = BigInt(a.unitPriceMinor!) - BigInt(b.unitPriceMinor!); return d < 0n ? -1 : d > 0n ? 1 : 0; })) : null;
  const assign = (group: Offer[], i: number): Piece[] | null => {
    if (!queue) {
      let low: bigint | null = null, from: Offer | null = null;
      for (const o of group) { const c = cost.get(o.supplierNo)![i]; if (c !== null && (low === null || c < low)) { low = c; from = o; } }
      return low === null ? null : [{ from: from!, qty: want[i], cost: low }];
    }
    const pieces: Piece[] = [];
    let rest = want[i];
    for (const c of queue[i]) {
      const from = group.find((o) => o.supplierNo === c.supplierNo);
      if (!from) continue;
      const most = room.get(analogKey(lines[i].lineNo, c.supplierNo))!, qty = most === null || most > rest ? rest : most;
      pieces.push({ from, qty, cost: lineTotal(c.unitPriceMinor!, words(qty)) });
      rest -= qty;
      if (rest === 0n) return pieces;
    }
    return null;
  };
  const useful = suited.filter((o) => lines.some((line) => room.has(analogKey(line.lineNo, o.supplierNo))));
  const missing = lines.filter((_, i) => !assign(useful, i)).map((line) => line.lineNo);
  // Too many answers: first those that cover more lines, then those that are the cheapest on more of them.
  const best = lines.map((_, i) => useful.reduce<bigint | null>((a, o) => { const c = cost.get(o.supplierNo)![i]; return c !== null && (a === null || c < a) ? c : a; }, null));
  const rank = (o: Offer) => { const own = cost.get(o.supplierNo)!; return [own.filter((c) => c !== null).length, own.filter((c, i) => c !== null && c === best[i]).length]; };
  const taken = useful.length <= MAX_SUPPLIERS ? useful : [...useful].sort((a, b) => { const [p, q] = [rank(a), rank(b)]; return q[0] - p[0] || q[1] - p[1] || a.supplierNo - b.supplierNo; }).slice(0, MAX_SUPPLIERS);

  const pick: Record<Kind, Way | null> = { cheapest: null, single: null, fastest: null, fewest: null, terms: null, balanced: null, safest: null };
  const ways: Way[] = [];
  if (!missing.length && lines.length) {
    for (let mask = 1; mask < 1 << taken.length; mask += 1) {
      const group = taken.filter((_, i) => (mask >> i) & 1);
      if (!x.request.partialAllowed && group.length > 1) continue;
      let total = 0n;
      const used = new Map<Offer, bigint>(), seen = new Map<Offer, Set<string>>();
      const whole = lines.every((_, i) => {
        const pieces = assign(group, i);
        if (!pieces) return false;
        for (const p of pieces) {
          total += p.cost; used.set(p.from, (used.get(p.from) ?? 0n) + p.cost);
          const codes = seen.get(p.from) ?? new Set<string>();
          for (const code of lineMarks(lines[i], p.from.supplierNo, fits)) codes.add(code);
          seen.set(p.from, codes);
        }
        return true;
      });
      if (!whole || used.size !== group.length) continue; // somebody got nothing: this way is counted without them
      if (extras.size && group.some((o) => used.get(o)! < BigInt(extras.get(o.supplierNo)?.minMinor ?? 0))) continue; // this supplier does not ship so little
      let upfront = 0n, credit = 0n, all = group.length - 1, known = 0;
      total += receiving * BigInt(group.length);
      for (const o of group) {
        const cut = discount(extras.get(o.supplierNo), used.get(o)!), own = used.get(o)! - cut + BigInt(o.deliveryCostMinor), m = marks.get(o.supplierNo)!, own2 = [...seen.get(o)!];
        all += m.known.concat(m.unknown as never[]).filter((c) => !PER_LINE.includes(c)).length + own2.length; known += m.known.filter((c) => !PER_LINE.includes(c)).length + own2.filter((c) => c === 'to_order').length;
        total += BigInt(o.deliveryCostMinor) - cut + costs.get(o.supplierNo)!; upfront += before(o, own);
        if (o.paymentTerms === 'postpay') credit += own * BigInt(o.paymentDays ?? 0);
      }
      if (budget !== null && total > budget) { if (over === null || total < over) over = total; continue; }
      const way: Way = { total, days: Math.max(...group.map((o) => o.leadDays)), who: group, upfront, credit, marks: all, known };
      if (rules.weights) ways.push(way);
      const less = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);
      const better = (now: Way | null, by: Array<(y: Way) => bigint>) => !now || by.map((f) => less(f(way), f(now))).find((c) => c !== 0) === -1;
      const sum = (y: Way) => y.total, late = (y: Way) => BigInt(y.days), many = (y: Way) => BigInt(y.who.length);
      if (better(pick.cheapest, [sum, many, late])) pick.cheapest = way;
      if (group.length === 1 && better(pick.single, [sum, late])) pick.single = way;
      if (better(pick.fastest, [late, sum, many])) pick.fastest = way;
      if (better(pick.fewest, [many, sum, late])) pick.fewest = way;
      if (better(pick.terms, [(y) => y.upfront, (y) => -y.credit, sum])) pick.terms = way;
      if (better(pick.safest, [(y) => BigInt(y.marks), (y) => BigInt(y.known), sum, late])) pick.safest = way;
    }
  }
  // The weighed way: each thing is measured between the best and the worst of the five ways above, so that a way nobody would take changes nothing.
  let points: Weights | undefined;
  if (rules.weights && pick.cheapest) {
    const shown = [pick.cheapest, pick.single, pick.fastest, pick.fewest, pick.terms].filter((y) => y !== null), marks = (y: Way) => [y.total, BigInt(y.days), y.upfront, BigInt(y.who.length)];
    const low = WEIGHTS.map((_, i) => shown.map((y) => marks(y)[i]).reduce((a, b) => (b < a ? b : a))), high = WEIGHTS.map((_, i) => shown.map((y) => marks(y)[i]).reduce((a, b) => (b > a ? b : a)));
    const far = (y: Way) => marks(y).map((v, i) => (v === low[i] ? 0n : high[i] === low[i] ? 1_000_000n : ((v - low[i]) * 1_000_000n) / (high[i] - low[i])));
    const score = (y: Way) => far(y).reduce((a, v, i) => a + v * BigInt(rules.weights![WEIGHTS[i]]), 0n);
    let lowest = 0n;
    for (const way of ways) {
      const mine = score(way), now = pick.balanced;
      if (!now || mine < lowest || (mine === lowest && (way.total < now.total || (way.total === now.total && way.who.length < now.who.length)))) { pick.balanced = way; lowest = mine; }
    }
    const [price, time, payment, suppliers] = far(pick.balanced!).map((v) => Number((v + 5000n) / 10_000n));
    points = { price, time, payment, suppliers };
  }
  return { points, pick, assign, fits, marks, left, over, excluded, missing, taken, limited: useful.length - taken.length };
}
type Counted = ReturnType<typeof count>;
/** The marks that belong to a line: they count only for a supplier this very line is taken from. */
function lineMarks(line: Line, supplierNo: number, fits: Map<string, LineFit>): string[] {
  const cell = line.offers.find((c) => c.supplierNo === supplierNo)!, fit = fits.get(analogKey(line.lineNo, supplierNo))!;
  return [cell.availability === 'to_order' && 'to_order', cell.stockUnknown && 'stock_unknown', (fit.kind === 'potential' || fit.state === 'ask') && 'fit_unknown'].filter((c): c is string => Boolean(c));
}

function describe(x: Comparison, kind: Kind, way: Way, c: Counted, rules: Rules): Option {
  const { who } = way, extras = new Map((rules.extras ?? []).map((e) => [e.supplierNo, e])), service = (rules.costs ?? []).filter((e) => e.kind === 'service'), whatIf = trial(rules);
  const shares = new Map(who.map((o) => [o.supplierNo, [] as Taken[]]));
  x.lines.forEach((line, i) => {
    const pieces = c.assign(who, i)!;
    for (const p of pieces) {
      const cell = line.offers.find((y) => y.supplierNo === p.from.supplierNo)!, fit = c.fits.get(analogKey(line.lineNo, p.from.supplierNo))!;
      shares.get(p.from.supplierNo)!.push({ lineNo: line.lineNo, name: [line.name, line.brand, line.model].filter(Boolean).join(' '), qty: whatIf || pieces.length > 1 ? words(p.qty) : line.qty, unit: line.unit, unitPriceMinor: cell.unitPriceMinor!, lineTotalMinor: p.cost.toString(),
        analog: cell.analog, analogNote: cell.analogNote, availability: cell.availability, ...(pieces.length > 1 ? { part: true as const } : {}), ...(line.specs || cell.analog || cell.deviation ? { fit: fit.state } : {}) });
    }
  });
  const suppliers = who.map((o): Share => {
    const lines = shares.get(o.supplierNo)!, items = lines.reduce((a, y) => a + BigInt(y.lineTotalMinor), 0n), cut = discount(extras.get(o.supplierNo), items), m = c.marks.get(o.supplierNo)!, own = new Set(lines.flatMap((y) => lineMarks(x.lines.find((z) => z.lineNo === y.lineNo)!, o.supplierNo, c.fits)));
    const extra = (rules.costs ?? []).filter((e) => e.supplierNo === o.supplierNo), sum = (list: Cost[]) => list.reduce((a, e) => a + BigInt(e.minor), 0n), costs = extra.filter((e) => e.kind !== 'service'), use = extra.filter((e) => e.kind === 'service'), here = (code: string) => !PER_LINE.includes(code) || own.has(code);
    return { supplierNo: o.supplierNo, offerVersion: o.version, verified: o.supplierVerified, deliveryMode: o.deliveryMode, deliveryCostMinor: o.deliveryCostMinor, leadDays: o.leadDays, validUntil: o.validUntil, vatIncluded: o.vatIncluded,
      paymentTerms: o.paymentTerms, prepayPercent: o.prepayPercent, paymentDays: o.paymentDays, itemsMinor: items.toString(), totalMinor: (items - cut + BigInt(o.deliveryCostMinor)).toString(), ...(cut ? { discountMinor: cut.toString() } : {}), ...(costs.length ? { costsMinor: sum(costs).toString() } : {}), ...(use.length ? { serviceMinor: sum(use).toString() } : {}), known: m.known.filter(here), unknown: m.unknown.filter(here), part: lines.length < (o.offeredLines ?? lines.length), lines };
  });
  const items = suppliers.reduce((a, s) => a + BigInt(s.itemsMinor), 0n), delivery = suppliers.reduce((a, s) => a + BigInt(s.deliveryCostMinor), 0n), cut = suppliers.reduce((a, s) => a + BigInt(s.discountMinor ?? 0), 0n), taking = BigInt(rules.receivingMinor ?? 0) * BigInt(suppliers.length), all = suppliers.flatMap((s) => s.lines);
  const risks = ([['prepay', suppliers.some((s) => s.paymentTerms === 'prepay' || s.paymentTerms === 'partial')], ['payment_unknown', suppliers.some((s) => !s.paymentTerms)], ['unverified', suppliers.some((s) => !s.verified)], ['many', suppliers.length > 1],
    ['part', suppliers.some((s) => s.part)], ['no_vat', suppliers.some((s) => !s.vatIncluded)], ['pickup', suppliers.some((s) => s.deliveryMode === 'pickup')], ['analog', all.some((y) => y.analog)], ['to_order', all.some((y) => y.availability === 'to_order')],
    ['analog_unconfirmed', all.some((y) => y.analog && y.fit === 'ask')], ['line_split', all.some((y) => y.part)], ['vat_mixed', new Set(suppliers.map((s) => s.vatIncluded)).size > 1], ['after_need', suppliers.some((s) => s.known!.includes('after_need'))]] as Array<[Risk, boolean]>).filter(([, yes]) => yes).map(([code]) => code);
  // A sum is final only when nothing essential is left out of it; a kind of cost named for one supplier and not for another is left out.
  const named = [...new Set((rules.costs ?? []).filter((e) => e.kind !== 'service' && e.kind !== 'trip').map((e) => e.kind))], has = (no: number, kind2: CostKind) => (rules.costs ?? []).some((e) => e.supplierNo === no && e.kind === kind2);
  const open = ([['pickup', suppliers.some((s) => s.deliveryMode === 'pickup' && !has(s.supplierNo, 'trip'))], ['no_vat', suppliers.some((s) => !s.vatIncluded)], ['assumed', whatIf], ['cost_gap', named.some((k) => suppliers.some((s) => !has(s.supplierNo, k)))]] as Array<[Open, boolean]>).filter(([, yes]) => yes).map(([code]) => code);
  const beside = suppliers.reduce((a, s) => a + BigInt(s.costsMinor ?? 0), 0n), use = suppliers.reduce((a, s) => a + BigInt(s.serviceMinor ?? 0), 0n);
  return { open, marks: { known: way.known, unknown: way.marks - way.known - (who.length - 1) }, ...(suppliers.some((s) => s.costsMinor) ? { costsMinor: beside.toString() } : {}), ...(service.length && suppliers.every((s) => s.serviceMinor !== undefined) ? { ownMinor: (way.total + use).toString() } : {}),
    kind, totalMinor: way.total.toString(), itemsMinor: items.toString(), deliveryMinor: delivery.toString(), ...(cut ? { discountMinor: cut.toString() } : {}), ...(taking ? { receivingMinor: taking.toString() } : {}), upfrontMinor: way.upfront.toString(), leadDays: Math.max(...suppliers.map((s) => s.leadDays)), suppliers, risks };
}

/** A count under conditions the suppliers have not answered to. */
export const trial = (rules: Rules) => Boolean(rules.points?.length || Object.keys(rules.qty ?? {}).length);

export function decide(x: Comparison, rules: Rules, at = new Date()): Decision {
  const counted = count(x, rules, at), { points, pick, fits, marks, left, over, excluded, missing, taken, limited } = counted;
  const option = (kind: Kind): Option | null => {
    const way = pick[kind];
    if (!way) return null;
    const pros = ([['low', way.total === pick.cheapest!.total], ['soon', way.days === pick.fastest!.days], ['one', way.who.length === 1], ['after', way.upfront === 0n], ['checked', way.who.every((o) => o.supplierVerified)]] as Array<[Pro, boolean]>).filter(([, yes]) => yes).map(([code]) => code);
    return { ...describe(x, kind, way, counted, rules), pros, ...(kind === 'balanced' && points ? { points } : {}) };
  };
  const suited = new Set(x.offers.filter((o) => !refusal(o, rules)).map((o) => o.supplierNo)), accepted = new Set(rules.analogs);
  const analogs = x.lines.flatMap((line) => line.offers.filter((c) => c.analog && suited.has(c.supplierNo) && !c.short && c.availability !== 'unavailable' && c.unitPriceMinor !== null).map((c) => {
    const key = analogKey(line.lineNo, c.supplierNo), fit = fits.get(key)!;
    return { fit: fit.state, fitKind: fit.kind, key, lineNo: line.lineNo, name: line.name, supplierNo: c.supplierNo, note: c.analogNote, unitPriceMinor: c.unitPriceMinor!, accepted: accepted.has(key) && fit.state !== 'no' };
  }));
  // Nothing fits: which one rule stands in the way. Each is taken off alone and counted again.
  const every = x.lines.flatMap((line) => line.offers.filter((c) => c.analog).map((c) => analogKey(line.lineNo, c.supplierNo)));
  const relax = pick.cheapest ? [] : ([['verified', { verified: false }], ['noPrepay', { noPrepay: false }], ['maxDays', { maxDays: null }], ['pickup', { pickup: true }], ['minWarranty', { minWarranty: null }], ['documents', { documents: false }], ['vatOnly', { vatOnly: undefined }], ['budgetMinor', { budgetMinor: undefined }], ['points', { points: undefined }], ['qty', { qty: undefined }], ['extras', { extras: [] }], ['analogs', { analogs: every }]] as Array<[keyof Rules, Partial<Rules>]>)
    .filter(([name, change]) => JSON.stringify(rules[name] ?? (name === 'documents' ? false : name === 'extras' ? [] : null)) !== JSON.stringify(change[name] ?? null) && count(x, { ...rules, ...change }, at).pick.cheapest).map(([name]) => name);
  const live = x.offers.filter((o) => o.comparable && !o.outdated);
  return { whatIf: trial(rules), vatMixed: new Set(live.map((o) => o.vatIncluded)).size > 1, left, fits: [...fits.values()], risks: [...marks.values()], ...(!pick.cheapest && over !== null ? { overBudgetMinor: over.toString() } : {}),
    numbers: x.offers.map((o) => o.supplierNo).sort((a, b) => a - b), approx: Boolean(rules.extras?.length), revision: x.request.revision, rules, whole: !x.request.partialAllowed, answers: x.offers.length, considered: taken.length, limited, options: { cheapest: option('cheapest'), single: option('single'), fastest: option('fastest'), fewest: option('fewest'), terms: option('terms'), balanced: option('balanced'), safest: option('safest') }, excluded, missing, relax, analogs };
}

/** Only what the count reads, so that a saved decision can be counted again from its own data. */
export function snapshot(x: Comparison): Comparison {
  const { id, publicNo, title, status, revision, vatRequired, deliveryMode, partialAllowed, neededBy } = x.request;
  return { request: { id, publicNo, title, status, revision, vatRequired, deliveryMode, partialAllowed, ...(neededBy ? { neededBy } : {}) },
    lines: x.lines.map((l) => ({ lineNo: l.lineNo, name: l.name, brand: l.brand, model: l.model, unit: l.unit, qty: l.qty, ...(l.specs ? { specs: l.specs } : {}), offers: l.offers.map((c) => ({ supplierNo: c.supplierNo, availability: c.availability, unitPriceMinor: c.unitPriceMinor, qty: c.qty, analog: c.analog, analogNote: c.analogNote, short: c.short, expired: c.expired,
      ...(c.analogParams?.length ? { analogParams: c.analogParams } : {}), ...(c.analogDocument ? { analogDocument: c.analogDocument } : {}), ...(c.goods ? { goods: c.goods } : {}), ...(c.deviation ? { deviation: c.deviation } : {}), ...(c.stockUnknown ? { stockUnknown: true as const } : {}) })) })),
    offers: x.offers.map((o) => ({ supplierNo: o.supplierNo, supplierVerified: o.supplierVerified, version: o.version, comparable: o.comparable, outdated: o.outdated, status: o.status, offeredLines: o.offeredLines, deliveryMode: o.deliveryMode, deliveryCostMinor: o.deliveryCostMinor, vatIncluded: o.vatIncluded, leadDays: o.leadDays, validUntil: o.validUntil,
      paymentTerms: o.paymentTerms, prepayPercent: o.prepayPercent, paymentDays: o.paymentDays, warrantyMonths: o.warrantyMonths ?? null, documents: o.documents ?? null, ...(o.submittedAt ? { submittedAt: o.submittedAt } : {}), ...(o.incomplete ? { incomplete: true } : {}) })) };
}

interface Brief { totalMinor: string; leadDays: number; suppliers: number[] }
type Shut = { supplierNo: number; lineNo?: number; reason: Reason | Left };
export interface Change { kind: Kind; before: Brief | null; after: Brief | null; same: boolean; /** who does not fit any more, and who fits again */ gone: Shut[]; back: Shut[] }
/** What a change of the conditions has done to a way, and which offers it has shut out or let in. */
export function explain(before: Decision, after: Decision, kind: Kind): Change {
  const brief = (x: Decision): Brief | null => { const o = x.options[kind]; return o && { totalMinor: o.totalMinor, leadDays: o.leadDays, suppliers: o.suppliers.map((s) => s.supplierNo) }; };
  const shut = (x: Decision): Shut[] => [...x.excluded, ...x.left.map(({ supplierNo, lineNo, reason }) => ({ supplierNo, lineNo, reason }))], key = (y: Shut) => `${y.supplierNo}:${y.lineNo ?? ''}`;
  const [was, now] = [shut(before), shut(after)], fresh = (list: Shut[], other: Shut[]) => list.filter((y) => !other.some((z) => key(z) === key(y) || (z.supplierNo === y.supplierNo && z.lineNo === undefined)));
  const [a, b] = [brief(before), brief(after)];
  return { kind, before: a, after: b, same: JSON.stringify(a) === JSON.stringify(b), gone: fresh(now, was), back: fresh(was, now) };
}
