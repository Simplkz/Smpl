// TAP-104: the price range of a research. Plain counting, no model and no guesses: the same observations give the same answer.
// The rules are written down for people in docs/research/METHOD.md; change both together.
export const priceKinds = ['offer', 'contract', 'catalog', 'own', 'plan'] as const;
export type PriceKind = (typeof priceKinds)[number];
export type Sided = 'included' | 'excluded' | 'unknown';
export interface Observation {
  kind: PriceKind; source: string; date: string; priceMinor: string; qty: string; unit: string;
  vat: Sided; delivery: Sided; match: 'same' | 'analog' | 'unknown'; note?: string; skip?: string;
  /** TAP-118; absent in what was saved before: tenge, no date of the end, no place, not looked at by a person. */
  currency?: Currency; validUntil?: string; region?: string; offered?: string; deliveryMinor?: string; checked?: true;
  /** TAP-141: tenge for one unit of the currency, on a day, from a named source; the rate of VAT and the discount in percent; the company knows this supplier. */
  rate?: { value: string; date: string; source: string }; vatRate?: string; discount?: string; party?: true;
  /** The document this price came from and the place in it. */
  doc?: { id: string; name: string; page?: number; sheet?: string; row?: number };
}
export const currencies = ['KZT', 'USD', 'EUR', 'RUB', 'CNY'] as const;
export type Currency = (typeof currencies)[number];
export interface Basis { vat: 'included' | 'excluded'; delivery: 'included' | 'excluded'; maxAgeDays: number }
export type Reason = 'manual' | 'currency' | 'unit' | 'match_unknown' | 'analog' | 'vat' | 'delivery' | 'expired' | 'old' | 'duplicate';
export type Step = 'discount' | 'delivery' | 'vat' | 'rate';
/** `steps`: what was recalculated to bring the price to the terms of the comparison. */
export interface Row { unitMinor: string; used: boolean; reason?: Reason; outlier?: true; steps?: Step[] }
export interface Range {
  kind: PriceKind; count: number; enough: boolean; minMinor: string; meanMinor: string | null; medianMinor: string | null; maxMinor: string; from: string; to: string;
  outliers: number; budget: { minMinor: string; medianMinor: string | null; maxMinor: string };
  /** The mean by the offered quantity: only when every price names it. */
  weightedMinor?: string;
  /** How the prices are spread: equal steps from the lowest to the highest. */
  spread?: Array<{ fromMinor: string; toMinor: string; count: number }>;
}

/** Fewer comparable prices than this are shown as observations, without a median. */
export const ENOUGH = 5;

const milli = (qty: string) => {
  const [whole, part = ''] = qty.split('.');
  return BigInt(whole) * 1000n + BigInt((part + '000').slice(0, 3));
};
const divide = (a: bigint, b: bigint) => (a * 2n + b) / (b * 2n); // half up
/** The price of one unit: 1 250 for a pack of 100 is 12.50. */
export const unitPrice = (priceMinor: string, qty: string) => divide(BigInt(priceMinor) * 1000n, milli(qty));
/** "12.5" -> [125, 10]: exact, no floating point. */
const exact = (text: string): [bigint, bigint] => { const [whole, tail = ''] = text.split('.'); return [BigInt(whole + tail), 10n ** BigInt(tail.length)]; };
/**
 * The price of one unit on the terms of the comparison. Only what is written on the offer is used: a named rate of VAT, a sum of delivery with
 * the quantity it is for, a discount in percent, a rate of the currency with its day. Nothing is supposed; what cannot be brought to the terms stays out.
 */
export function comparable(x: Observation, basis: Pick<Basis, 'vat' | 'delivery'>): { unitMinor: bigint; steps: Step[]; vat: Sided; delivery: Sided; tenge: boolean } {
  let top = BigInt(x.priceMinor) * 1000n, low = milli(x.qty), { vat, delivery } = x, tenge = !x.currency || x.currency === 'KZT';
  const steps: Step[] = [], by = ([a, b]: [bigint, bigint]) => { top *= a; low *= b; };
  if (x.discount) { const [a, b] = exact(x.discount); by([100n * b - a, 100n * b]); steps.push('discount'); }
  if (delivery === 'excluded' && basis.delivery === 'included' && x.deliveryMinor && x.offered) {
    const add = BigInt(x.deliveryMinor) * 1000n, per = milli(x.offered);
    top = top * per + add * low; low *= per; delivery = 'included'; steps.push('delivery');
  }
  if (vat !== basis.vat && vat !== 'unknown' && x.vatRate) {
    const [a, b] = exact(x.vatRate), whole = 100n * b;
    by(basis.vat === 'included' ? [whole + a, whole] : [whole, whole + a]); vat = basis.vat; steps.push('vat');
  }
  if (!tenge && x.rate) { by(exact(x.rate.value)); tenge = true; steps.push('rate'); }
  return { unitMinor: divide(top, low), steps, vat, delivery, tenge };
}
const middle = (sorted: bigint[]) => {
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : divide(sorted[half - 1] + sorted[half], 2n);
};
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400_000);

export function countRange(prices: Observation[], basis: Basis, need: { qty: string; unit: string }, today: string) {
  const seen = new Set<string>();
  const rows = prices.map((x): Row => {
    const { unitMinor, steps, vat, delivery, tenge } = comparable(x, basis);
    // The first rule that applies is the reason shown. An unknown condition is never taken for a suitable one.
    let reason: Reason | undefined = x.skip ? 'manual' : !tenge ? 'currency' : x.unit !== need.unit ? 'unit' : x.match === 'unknown' ? 'match_unknown' : x.match === 'analog' ? 'analog'
      : vat !== basis.vat ? 'vat' : delivery !== basis.delivery ? 'delivery' : x.kind === 'offer' && x.validUntil && x.validUntil < today ? 'expired' : days(x.date, today) > basis.maxAgeDays ? 'old' : undefined;
    if (!reason) {
      const key = [x.kind, x.source.toLowerCase().replace(/\s+/g, ' '), x.date, unitMinor].join('|');
      if (seen.has(key)) reason = 'duplicate';
      seen.add(key);
    }
    return { unitMinor: unitMinor.toString(), used: !reason, ...(reason ? { reason } : {}), ...(steps.length ? { steps } : {}) };
  });
  const amount = (unit: bigint) => divide(unit * milli(need.qty), 1000n).toString();
  // An offer, a contract and a plan are different things: each kind has its own range.
  const ranges = priceKinds.flatMap((kind): Range[] => {
    const used = rows.map((row, i) => ({ row, x: prices[i] })).filter(({ row, x }) => row.used && x.kind === kind);
    if (!used.length) return [];
    const sorted = used.map(({ row }) => BigInt(row.unitMinor)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const enough = sorted.length >= ENOUGH;
    let outliers = 0;
    if (enough) {
      const half = sorted.length >> 1;
      const low = middle(sorted.slice(0, half)), high = middle(sorted.slice(-half));
      for (const { row } of used) {
        const value = BigInt(row.unitMinor);
        // Tukey: further than one and a half quartile distances. Marked, never dropped by itself.
        if (2n * (low - value) > 3n * (high - low) || 2n * (value - high) > 3n * (high - low)) { row.outlier = true; outliers += 1; }
      }
    }
    const dates = used.map(({ x }) => x.date).sort();
    const [min, median, max] = [sorted[0], enough ? middle(sorted) : null, sorted[sorted.length - 1]];
    const weights = used.map(({ x }) => (x.offered ? milli(x.offered) : 0n)), all = weights.reduce((a, b) => a + b, 0n);
    const weighted = sorted.length > 1 && weights.every((w) => w > 0n) ? divide(used.reduce((sum, { row }, i) => sum + BigInt(row.unitMinor) * weights[i], 0n), all) : null;
    const wide = max - min, edge = (i: bigint) => min + (wide * i) / 5n;
    const spread = enough && wide >= 5n ? [0n, 1n, 2n, 3n, 4n].map((i) => ({ fromMinor: edge(i).toString(), toMinor: edge(i + 1n).toString(), count: sorted.filter((v) => (i === 0n || v > edge(i)) && v <= edge(i + 1n)).length })) : null;
    return [{ kind, count: sorted.length, enough, minMinor: min.toString(), meanMinor: sorted.length > 1 ? divide(sorted.reduce((sum, x) => sum + x, 0n), BigInt(sorted.length)).toString() : null, medianMinor: median?.toString() ?? null, maxMinor: max.toString(), from: dates[0], to: dates[dates.length - 1], outliers,
      ...(weighted === null ? {} : { weightedMinor: weighted.toString() }), ...(spread ? { spread } : {}),
      budget: { minMinor: amount(min), medianMinor: median === null ? null : amount(median), maxMinor: amount(max) } }];
  });
  return { asOf: today, rows, ranges };
}

export type Origin = 'need' | 'system' | 'source' | 'unverified';
export interface SpecLine { name: string; value: string; unit?: string; must: boolean; origin: Origin; source?: string; checkedOn?: string; doc?: Observation['doc'] }
export type Warning = { code: 'no_purpose' | 'no_needed_by' | 'no_spec' | 'no_prices' } | { code: 'empty' | 'unverified' | 'standard' | 'brand' | 'narrow'; line: number } | { code: 'conflict' | 'twice'; line: number; with: number }
  | { code: 'missing'; at: number; name: { ru: string; kk: string; en: string } };

// A named standard or a named make in a requirement. \b does not know Cyrillic letters, so the borders are spelled out.
const standard = /(^|[^\p{L}])(ГОСТ|СТ РК|ҚР СТ|МЕМСТ|ТР ТС|ТР ЕАЭС|КО ТР|ISO|IEC|EN)[^\d]{0,12}\d/iu;
const brand = /(^|[^\p{L}])(марк[аи]|бренд|модель|артикул|производитель|маркасы|үлгісі|өндіруші|brand|model|manufacturer)($|[^\p{L}])/iu;

/** What a line really is: "from a source" without a source, or without a value, is not checked. */
export const lineState = (x: SpecLine): Origin => (!x.value || (x.origin === 'source' && !(x.source && x.checkedOn)) ? 'unverified' : x.origin);

export function findWarnings(body: { need: { purpose?: string; neededBy?: string }; spec: { lines: SpecLine[] }; prices: Observation[] }): Warning[] {
  const found: Warning[] = [];
  if (!body.need.purpose) found.push({ code: 'no_purpose' });
  if (!body.need.neededBy) found.push({ code: 'no_needed_by' });
  if (!body.spec.lines.length) found.push({ code: 'no_spec' });
  if (!body.prices.length) found.push({ code: 'no_prices' });
  body.spec.lines.forEach((x, i) => {
    const line = i + 1;
    if (!x.value) found.push({ code: 'empty', line });
    else if (standard.test(`${x.name} ${x.value}`) && lineState(x) !== 'source') found.push({ code: 'standard', line });
    else if (x.must && lineState(x) === 'unverified') found.push({ code: 'unverified', line });
    if (x.must && x.value && brand.test(x.name)) found.push({ code: 'brand', line });
  });
  return found;
}
