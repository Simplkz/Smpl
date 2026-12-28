// TAP-130: whom to buy what from, counted under the buyer's own rules. Plain enumeration, no model and no weights: every sum can be
// checked by hand. Klick shows three ways and why; the person decides. The rules are written down in docs/adr/0012-purchase-decision.md.
export interface Rules { verified: boolean; noPrepay: boolean; pickup: boolean; maxDays: number | null; analogs: string[] }
interface Cell { supplierNo: number; availability: string; unitPriceMinor: string | null; qty: string | null; analog: boolean; analogNote: string | null; short: boolean; expired: boolean }
export interface Line { lineNo: number; name: string; brand: string | null; model: string | null; unit: string; qty: string; offers: Cell[] }
export interface Offer {
  supplierNo: number; supplierVerified: boolean; version: number; comparable: boolean; outdated: boolean; status: string; offeredLines: number | null; deliveryMode: 'delivery' | 'pickup'; deliveryCostMinor: string;
  vatIncluded: boolean; leadDays: number; validUntil: string; paymentTerms: string | null; prepayPercent: number | null; paymentDays: number | null;
}
export interface Comparison { request: { id: string; publicNo: string; title: string; status: string; revision: number; vatRequired: boolean; deliveryMode: string; partialAllowed: boolean }; lines: Line[]; offers: Offer[] }

export interface Taken { lineNo: number; name: string; qty: string; unit: string; unitPriceMinor: string; lineTotalMinor: string; analog: boolean; analogNote: string | null; availability: string }
export interface Share {
  supplierNo: number; offerVersion: number; verified: boolean; deliveryMode: string; deliveryCostMinor: string; leadDays: number; validUntil: string; vatIncluded: boolean;
  paymentTerms: string | null; prepayPercent: number | null; paymentDays: number | null; itemsMinor: string; totalMinor: string; part: boolean; lines: Taken[];
}
export type Kind = 'cheapest' | 'single' | 'fastest';
export type Risk = 'prepay' | 'payment_unknown' | 'unverified' | 'many' | 'part' | 'no_vat' | 'pickup' | 'analog' | 'to_order';
export interface Option { kind: Kind; totalMinor: string; itemsMinor: string; deliveryMinor: string; leadDays: number; suppliers: Share[]; risks: Risk[] }
export type Reason = 'outdated' | 'expired' | 'unverified' | 'prepay' | 'payment_unknown' | 'pickup' | 'late';
export interface Decision {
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
  if (!o.comparable) return 'expired';
  if (rules.verified && !o.supplierVerified) return 'unverified';
  if (rules.noPrepay && !o.paymentTerms) return 'payment_unknown'; // what is not named is not taken for suitable
  if (rules.noPrepay && ['prepay', 'partial'].includes(o.paymentTerms!)) return 'prepay';
  if (!rules.pickup && o.deliveryMode === 'pickup') return 'pickup'; // the way there costs money nobody has named
  if (rules.maxDays !== null && o.leadDays > rules.maxDays) return 'late';
  return null;
}

function count(x: Comparison, rules: Rules) {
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

  const pick: Record<Kind, { total: bigint; days: number; who: Offer[] } | null> = { cheapest: null, single: null, fastest: null };
  if (!missing.length && lines.length) {
    for (let mask = 1; mask < 1 << taken.length; mask += 1) {
      const group = taken.filter((_, i) => (mask >> i) & 1);
      if (!x.request.partialAllowed && group.length > 1) continue;
      let total = 0n;
      const used = new Set<Offer>();
      const whole = lines.every((_, i) => {
        let low: bigint | null = null, from: Offer | null = null;
        for (const o of group) { const c = cost.get(o.supplierNo)![i]; if (c !== null && (low === null || c < low)) { low = c; from = o; } }
        if (low === null) return false;
        total += low; used.add(from!);
        return true;
      });
      if (!whole || used.size !== group.length) continue; // somebody got nothing: this way is counted without them
      const days = Math.max(...group.map((o) => o.leadDays)), way = { total: total + group.reduce((a, o) => a + BigInt(o.deliveryCostMinor), 0n), days, who: group };
      const less = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);
      const better = (now: typeof way | null, by: Array<(y: typeof way) => bigint>) => !now || by.map((f) => less(f(way), f(now))).find((c) => c !== 0) === -1;
      const sum = (y: typeof way) => y.total, late = (y: typeof way) => BigInt(y.days), many = (y: typeof way) => BigInt(y.who.length);
      if (better(pick.cheapest, [sum, many, late])) pick.cheapest = way;
      if (group.length === 1 && better(pick.single, [sum, late])) pick.single = way;
      if (better(pick.fastest, [late, sum, many])) pick.fastest = way;
    }
  }
  return { pick, cost, excluded, missing, taken, limited: useful.length - taken.length };
}

function describe(x: Comparison, kind: Kind, who: Offer[], cost: Map<number, Array<bigint | null>>): Option {
  const shares = new Map(who.map((o) => [o.supplierNo, [] as Taken[]]));
  x.lines.forEach((line, i) => {
    const from = who.reduce<Offer | null>((a, o) => { const c = cost.get(o.supplierNo)![i]; return c !== null && (!a || c < cost.get(a.supplierNo)![i]!) ? o : a; }, null)!;
    const cell = line.offers.find((c) => c.supplierNo === from.supplierNo)!;
    shares.get(from.supplierNo)!.push({ lineNo: line.lineNo, name: [line.name, line.brand, line.model].filter(Boolean).join(' '), qty: line.qty, unit: line.unit, unitPriceMinor: cell.unitPriceMinor!, lineTotalMinor: cost.get(from.supplierNo)![i]!.toString(),
      analog: cell.analog, analogNote: cell.analogNote, availability: cell.availability });
  });
  const suppliers = who.map((o): Share => {
    const lines = shares.get(o.supplierNo)!, items = lines.reduce((a, y) => a + BigInt(y.lineTotalMinor), 0n);
    return { supplierNo: o.supplierNo, offerVersion: o.version, verified: o.supplierVerified, deliveryMode: o.deliveryMode, deliveryCostMinor: o.deliveryCostMinor, leadDays: o.leadDays, validUntil: o.validUntil, vatIncluded: o.vatIncluded,
      paymentTerms: o.paymentTerms, prepayPercent: o.prepayPercent, paymentDays: o.paymentDays, itemsMinor: items.toString(), totalMinor: (items + BigInt(o.deliveryCostMinor)).toString(), part: lines.length < (o.offeredLines ?? lines.length), lines };
  });
  const items = suppliers.reduce((a, s) => a + BigInt(s.itemsMinor), 0n), delivery = suppliers.reduce((a, s) => a + BigInt(s.deliveryCostMinor), 0n), all = suppliers.flatMap((s) => s.lines);
  const risks = ([['prepay', suppliers.some((s) => s.paymentTerms === 'prepay' || s.paymentTerms === 'partial')], ['payment_unknown', suppliers.some((s) => !s.paymentTerms)], ['unverified', suppliers.some((s) => !s.verified)], ['many', suppliers.length > 1],
    ['part', suppliers.some((s) => s.part)], ['no_vat', suppliers.some((s) => !s.vatIncluded)], ['pickup', suppliers.some((s) => s.deliveryMode === 'pickup')], ['analog', all.some((y) => y.analog)], ['to_order', all.some((y) => y.availability === 'to_order')]] as Array<[Risk, boolean]>).filter(([, yes]) => yes).map(([code]) => code);
  return { kind, totalMinor: (items + delivery).toString(), itemsMinor: items.toString(), deliveryMinor: delivery.toString(), leadDays: Math.max(...suppliers.map((s) => s.leadDays)), suppliers, risks };
}

export function decide(x: Comparison, rules: Rules): Decision {
  const { pick, cost, excluded, missing, taken, limited } = count(x, rules);
  const option = (kind: Kind) => (pick[kind] ? describe(x, kind, pick[kind]!.who, cost) : null);
  const suited = new Set(x.offers.filter((o) => !refusal(o, rules)).map((o) => o.supplierNo)), accepted = new Set(rules.analogs);
  const analogs = x.lines.flatMap((line) => line.offers.filter((c) => c.analog && suited.has(c.supplierNo) && !c.short && c.availability !== 'unavailable' && c.unitPriceMinor !== null).map((c) => {
    const key = analogKey(line.lineNo, c.supplierNo);
    return { key, lineNo: line.lineNo, name: line.name, supplierNo: c.supplierNo, note: c.analogNote, unitPriceMinor: c.unitPriceMinor!, accepted: accepted.has(key) };
  }));
  // Nothing fits: which one rule stands in the way. Each is taken off alone and counted again.
  const every = x.lines.flatMap((line) => line.offers.filter((c) => c.analog).map((c) => analogKey(line.lineNo, c.supplierNo)));
  const relax = pick.cheapest ? [] : ([['verified', { verified: false }], ['noPrepay', { noPrepay: false }], ['maxDays', { maxDays: null }], ['pickup', { pickup: true }], ['analogs', { analogs: every }]] as Array<[keyof Rules, Partial<Rules>]>)
    .filter(([name, change]) => JSON.stringify(rules[name]) !== JSON.stringify(change[name]) && count(x, { ...rules, ...change }).pick.cheapest).map(([name]) => name);
  return { revision: x.request.revision, rules, whole: !x.request.partialAllowed, answers: x.offers.length, considered: taken.length, limited, options: { cheapest: option('cheapest'), single: option('single'), fastest: option('fastest') }, excluded, missing, relax, analogs };
}
