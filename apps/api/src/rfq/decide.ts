// TAP-130: whom to buy what from, counted under the buyer's own rules. Plain enumeration, no model; weights only when the buyer sets them (TAP-150): every sum can be
// checked by hand. Klick shows three ways and why; the person decides. The rules are written down in docs/adr/0012-purchase-decision.md.
/** What a supplier told the buyer besides the offer: the least sum it ships, and a discount from a sum. The offer has no such fields, so the buyer enters it. */
export interface Extra { supplierNo: number; minMinor: string | null; fromMinor: string | null; percent: number | null }
/** The last four came with TAP-143; a decision saved before has none of them. `receivingMinor`: what taking in one delivery costs the buyer. */
/** How much each thing matters to the buyer, 0 to 3 (TAP-150). */
export interface Weights { price: number; time: number; payment: number; suppliers: number }
export const WEIGHTS = ['price', 'time', 'payment', 'suppliers'] as const;
export interface Rules { weights?: Weights | null; verified: boolean; noPrepay: boolean; pickup: boolean; maxDays: number | null; analogs: string[]; minWarranty?: number | null; documents?: boolean; receivingMinor?: string | null; extras?: Extra[] }
interface Cell { supplierNo: number; availability: string; unitPriceMinor: string | null; qty: string | null; analog: boolean; analogNote: string | null; short: boolean; expired: boolean }
export interface Line { lineNo: number; name: string; brand: string | null; model: string | null; unit: string; qty: string; offers: Cell[] }
export interface Offer {
  supplierNo: number; supplierVerified: boolean; version: number; comparable: boolean; outdated: boolean; status: string; offeredLines: number | null; deliveryMode: 'delivery' | 'pickup'; deliveryCostMinor: string;
  vatIncluded: boolean; leadDays: number; validUntil: string; paymentTerms: string | null; prepayPercent: number | null; paymentDays: number | null; warrantyMonths?: number | null; documents?: unknown;
  /** An answer by a link that has not named the delivery, the VAT, the time or how long it holds (TAP-149). */
  incomplete?: boolean;
}
export interface Comparison { request: { id: string; publicNo: string; title: string; status: string; revision: number; vatRequired: boolean; deliveryMode: string; partialAllowed: boolean }; lines: Line[]; offers: Offer[] }

export interface Taken { lineNo: number; name: string; qty: string; unit: string; unitPriceMinor: string; lineTotalMinor: string; analog: boolean; analogNote: string | null; availability: string }
export interface Share {
  supplierNo: number; offerVersion: number; verified: boolean; deliveryMode: string; deliveryCostMinor: string; leadDays: number; validUntil: string; vatIncluded: boolean;
  paymentTerms: string | null; prepayPercent: number | null; paymentDays: number | null; itemsMinor: string; totalMinor: string; discountMinor?: string; part: boolean; lines: Taken[];
}
export type Kind = 'cheapest' | 'single' | 'fastest' | 'fewest' | 'terms' | 'balanced';
export const KINDS = ['cheapest', 'single', 'fastest', 'fewest', 'terms', 'balanced'] as const;
export type Pro = 'low' | 'soon' | 'one' | 'after' | 'checked';
export type Risk = 'prepay' | 'payment_unknown' | 'unverified' | 'many' | 'part' | 'no_vat' | 'pickup' | 'analog' | 'to_order';
export interface Option { kind: Kind; totalMinor: string; itemsMinor: string; deliveryMinor: string; discountMinor?: string; receivingMinor?: string; upfrontMinor?: string; leadDays: number; suppliers: Share[]; risks: Risk[];
  /** What speaks for it, and how far each thing is from the best one, in per cent: 0 the best, 100 the worst of the ways that are shown. */
  pros?: Pro[]; points?: Weights }
export type Reason = 'outdated' | 'incomplete' | 'expired' | 'unverified' | 'prepay' | 'payment_unknown' | 'pickup' | 'late' | 'warranty' | 'documents';
export interface Decision {
  /** Every supplier that has answered, by number; `approx`: with a least sum or a discount the best way is not promised. */
  numbers: number[]; approx: boolean;
  revision: number; rules: Rules; whole: boolean; answers: number; considered: number; limited: number; options: Record<Kind, Option | null>;
  excluded: Array<{ supplierNo: number; reason: Reason }>; missing: number[]; relax: string[];
  analogs: Array<{ key: string; lineNo: number; name: string; supplierNo: number; note: string | null; unitPriceMinor: string; accepted: boolean }>;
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
  if (rules.maxDays !== null && o.leadDays > rules.maxDays) return 'late';
  if (rules.minWarranty && (o.warrantyMonths ?? 0) < rules.minWarranty) return 'warranty'; // not named: not fulfilled
  if (rules.documents && !(Array.isArray(o.documents) ? o.documents.length : o.documents)) return 'documents';
  return null;
}

interface Way { total: bigint; days: number; who: Offer[]; upfront: bigint; credit: bigint }
/** What of a sum is paid before the goods come. Terms nobody has named are taken for the worst ones. */
const before = (o: Offer, sum: bigint) => (!o.paymentTerms || o.paymentTerms === 'prepay' ? sum : o.paymentTerms === 'partial' ? (sum * BigInt(o.prepayPercent ?? 100) + 50n) / 100n : 0n);
const discount = (extra: Extra | undefined, items: bigint) => (extra?.percent && items >= BigInt(extra.fromMinor ?? 0) ? (items * BigInt(Math.round(extra.percent * 100)) + 5000n) / 10000n : 0n);

function count(x: Comparison, rules: Rules) {
  const extras = new Map((rules.extras ?? []).map((e) => [e.supplierNo, e])), receiving = BigInt(rules.receivingMinor ?? 0);
  const accepted = new Set(rules.analogs), lines = x.lines, excluded: Decision['excluded'] = [];
  const suited = x.offers.filter((o) => { const reason = refusal(o, rules); if (reason) excluded.push({ supplierNo: o.supplierNo, reason }); return !reason; });
  // A line counts only with the whole quantity; an equivalent only after the buyer has accepted it.
  const cost = new Map(suited.map((o) => [o.supplierNo, lines.map((line) => {
    const cell = line.offers.find((c) => c.supplierNo === o.supplierNo);
    return !cell || cell.availability === 'unavailable' || cell.short || cell.unitPriceMinor === null || (cell.analog && !accepted.has(analogKey(line.lineNo, o.supplierNo))) ? null : lineTotal(cell.unitPriceMinor, line.qty);
  })]));
  const useful = suited.filter((o) => cost.get(o.supplierNo)!.some((c) => c !== null));
  const missing = lines.filter((_, i) => !useful.some((o) => cost.get(o.supplierNo)![i] !== null)).map((line) => line.lineNo);
  // Too many answers: first those that cover more lines, then those that are the cheapest on more of them.
  const best = lines.map((_, i) => useful.reduce<bigint | null>((a, o) => { const c = cost.get(o.supplierNo)![i]; return c !== null && (a === null || c < a) ? c : a; }, null));
  const rank = (o: Offer) => { const own = cost.get(o.supplierNo)!; return [own.filter((c) => c !== null).length, own.filter((c, i) => c !== null && c === best[i]).length]; };
  const taken = useful.length <= MAX_SUPPLIERS ? useful : [...useful].sort((a, b) => { const [p, q] = [rank(a), rank(b)]; return q[0] - p[0] || q[1] - p[1] || a.supplierNo - b.supplierNo; }).slice(0, MAX_SUPPLIERS);

  const pick: Record<Kind, Way | null> = { cheapest: null, single: null, fastest: null, fewest: null, terms: null, balanced: null };
  const ways: Way[] = [];
  if (!missing.length && lines.length) {
    for (let mask = 1; mask < 1 << taken.length; mask += 1) {
      const group = taken.filter((_, i) => (mask >> i) & 1);
      if (!x.request.partialAllowed && group.length > 1) continue;
      let total = 0n;
      const used = new Map<Offer, bigint>();
      const whole = lines.every((_, i) => {
        let low: bigint | null = null, from: Offer | null = null;
        for (const o of group) { const c = cost.get(o.supplierNo)![i]; if (c !== null && (low === null || c < low)) { low = c; from = o; } }
        if (low === null) return false;
        total += low; used.set(from!, (used.get(from!) ?? 0n) + low);
        return true;
      });
      if (!whole || used.size !== group.length) continue; // somebody got nothing: this way is counted without them
      if (extras.size && group.some((o) => used.get(o)! < BigInt(extras.get(o.supplierNo)?.minMinor ?? 0))) continue; // this supplier does not ship so little
      let upfront = 0n, credit = 0n;
      total += receiving * BigInt(group.length);
      for (const o of group) {
        const cut = discount(extras.get(o.supplierNo), used.get(o)!), own = used.get(o)! - cut + BigInt(o.deliveryCostMinor);
        total += BigInt(o.deliveryCostMinor) - cut; upfront += before(o, own);
        if (o.paymentTerms === 'postpay') credit += own * BigInt(o.paymentDays ?? 0);
      }
      const way: Way = { total, days: Math.max(...group.map((o) => o.leadDays)), who: group, upfront, credit };
      if (rules.weights) ways.push(way);
      const less = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);
      const better = (now: Way | null, by: Array<(y: Way) => bigint>) => !now || by.map((f) => less(f(way), f(now))).find((c) => c !== 0) === -1;
      const sum = (y: Way) => y.total, late = (y: Way) => BigInt(y.days), many = (y: Way) => BigInt(y.who.length);
      if (better(pick.cheapest, [sum, many, late])) pick.cheapest = way;
      if (group.length === 1 && better(pick.single, [sum, late])) pick.single = way;
      if (better(pick.fastest, [late, sum, many])) pick.fastest = way;
      if (better(pick.fewest, [many, sum, late])) pick.fewest = way;
      if (better(pick.terms, [(y) => y.upfront, (y) => -y.credit, sum])) pick.terms = way;
    }
  }
  // The weighed way: each thing is measured between the best and the worst of the five ways above, so that a way nobody would take changes nothing.
  let points: Weights | undefined;
  if (rules.weights && pick.cheapest) {
    const shown = Object.values(pick).filter((y) => y !== null), marks = (y: Way) => [y.total, BigInt(y.days), y.upfront, BigInt(y.who.length)];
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
  return { points, pick, cost, excluded, missing, taken, limited: useful.length - taken.length };
}

function describe(x: Comparison, kind: Kind, way: Way, cost: Map<number, Array<bigint | null>>, rules: Rules): Option {
  const { who } = way, extras = new Map((rules.extras ?? []).map((e) => [e.supplierNo, e]));
  const shares = new Map(who.map((o) => [o.supplierNo, [] as Taken[]]));
  x.lines.forEach((line, i) => {
    const from = who.reduce<Offer | null>((a, o) => { const c = cost.get(o.supplierNo)![i]; return c !== null && (!a || c < cost.get(a.supplierNo)![i]!) ? o : a; }, null)!;
    const cell = line.offers.find((c) => c.supplierNo === from.supplierNo)!;
    shares.get(from.supplierNo)!.push({ lineNo: line.lineNo, name: [line.name, line.brand, line.model].filter(Boolean).join(' '), qty: line.qty, unit: line.unit, unitPriceMinor: cell.unitPriceMinor!, lineTotalMinor: cost.get(from.supplierNo)![i]!.toString(),
      analog: cell.analog, analogNote: cell.analogNote, availability: cell.availability });
  });
  const suppliers = who.map((o): Share => {
    const lines = shares.get(o.supplierNo)!, items = lines.reduce((a, y) => a + BigInt(y.lineTotalMinor), 0n), cut = discount(extras.get(o.supplierNo), items);
    return { supplierNo: o.supplierNo, offerVersion: o.version, verified: o.supplierVerified, deliveryMode: o.deliveryMode, deliveryCostMinor: o.deliveryCostMinor, leadDays: o.leadDays, validUntil: o.validUntil, vatIncluded: o.vatIncluded,
      paymentTerms: o.paymentTerms, prepayPercent: o.prepayPercent, paymentDays: o.paymentDays, itemsMinor: items.toString(), totalMinor: (items - cut + BigInt(o.deliveryCostMinor)).toString(), ...(cut ? { discountMinor: cut.toString() } : {}), part: lines.length < (o.offeredLines ?? lines.length), lines };
  });
  const items = suppliers.reduce((a, s) => a + BigInt(s.itemsMinor), 0n), delivery = suppliers.reduce((a, s) => a + BigInt(s.deliveryCostMinor), 0n), cut = suppliers.reduce((a, s) => a + BigInt(s.discountMinor ?? 0), 0n), taking = BigInt(rules.receivingMinor ?? 0) * BigInt(suppliers.length), all = suppliers.flatMap((s) => s.lines);
  const risks = ([['prepay', suppliers.some((s) => s.paymentTerms === 'prepay' || s.paymentTerms === 'partial')], ['payment_unknown', suppliers.some((s) => !s.paymentTerms)], ['unverified', suppliers.some((s) => !s.verified)], ['many', suppliers.length > 1],
    ['part', suppliers.some((s) => s.part)], ['no_vat', suppliers.some((s) => !s.vatIncluded)], ['pickup', suppliers.some((s) => s.deliveryMode === 'pickup')], ['analog', all.some((y) => y.analog)], ['to_order', all.some((y) => y.availability === 'to_order')]] as Array<[Risk, boolean]>).filter(([, yes]) => yes).map(([code]) => code);
  return { kind, totalMinor: way.total.toString(), itemsMinor: items.toString(), deliveryMinor: delivery.toString(), ...(cut ? { discountMinor: cut.toString() } : {}), ...(taking ? { receivingMinor: taking.toString() } : {}), upfrontMinor: way.upfront.toString(), leadDays: Math.max(...suppliers.map((s) => s.leadDays)), suppliers, risks };
}

export function decide(x: Comparison, rules: Rules): Decision {
  const { points, pick, cost, excluded, missing, taken, limited } = count(x, rules);
  const option = (kind: Kind): Option | null => {
    const way = pick[kind];
    if (!way) return null;
    const pros = ([['low', way.total === pick.cheapest!.total], ['soon', way.days === pick.fastest!.days], ['one', way.who.length === 1], ['after', way.upfront === 0n], ['checked', way.who.every((o) => o.supplierVerified)]] as Array<[Pro, boolean]>).filter(([, yes]) => yes).map(([code]) => code);
    return { ...describe(x, kind, way, cost, rules), pros, ...(kind === 'balanced' && points ? { points } : {}) };
  };
  const suited = new Set(x.offers.filter((o) => !refusal(o, rules)).map((o) => o.supplierNo)), accepted = new Set(rules.analogs);
  const analogs = x.lines.flatMap((line) => line.offers.filter((c) => c.analog && suited.has(c.supplierNo) && !c.short && c.availability !== 'unavailable' && c.unitPriceMinor !== null).map((c) => {
    const key = analogKey(line.lineNo, c.supplierNo);
    return { key, lineNo: line.lineNo, name: line.name, supplierNo: c.supplierNo, note: c.analogNote, unitPriceMinor: c.unitPriceMinor!, accepted: accepted.has(key) };
  }));
  // Nothing fits: which one rule stands in the way. Each is taken off alone and counted again.
  const every = x.lines.flatMap((line) => line.offers.filter((c) => c.analog).map((c) => analogKey(line.lineNo, c.supplierNo)));
  const relax = pick.cheapest ? [] : ([['verified', { verified: false }], ['noPrepay', { noPrepay: false }], ['maxDays', { maxDays: null }], ['pickup', { pickup: true }], ['minWarranty', { minWarranty: null }], ['documents', { documents: false }], ['extras', { extras: [] }], ['analogs', { analogs: every }]] as Array<[keyof Rules, Partial<Rules>]>)
    .filter(([name, change]) => JSON.stringify(rules[name] ?? (name === 'documents' ? false : name === 'extras' ? [] : null)) !== JSON.stringify(change[name]) && count(x, { ...rules, ...change }).pick.cheapest).map(([name]) => name);
  return { numbers: x.offers.map((o) => o.supplierNo).sort((a, b) => a - b), approx: Boolean(rules.extras?.length), revision: x.request.revision, rules, whole: !x.request.partialAllowed, answers: x.offers.length, considered: taken.length, limited, options: { cheapest: option('cheapest'), single: option('single'), fastest: option('fastest'), fewest: option('fewest'), terms: option('terms'), balanced: option('balanced') }, excluded, missing, relax, analogs };
}
