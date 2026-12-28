import { type Basis, type countRange, ENOUGH, lineState, type Observation, type PriceKind, type SpecLine, type Warning } from './range';
import { part, readinessOf, type Score, summed, trustOf } from './trust';

// TAP-118: what the figures say together - the budget, the company's own earlier prices and how far the research can be trusted.
// Plain counting; the rules for people are in docs/research/METHOD.md, change both together.
type Counted = ReturnType<typeof countRange>;
interface Body {
  need: { purpose?: string; neededBy?: string; place?: string; qty: string; unit: string };
  spec: { lines: SpecLine[] }; basis: Basis; prices: Observation[];
}
/** `market`: enough independent and comparable prices to speak of a market; without it the figure is only what these prices say. */
export interface Estimate { market?: boolean; kind: PriceKind; by: 'median' | 'mean' | 'single'; count: number; unitMinor: string; minMinor: string; midMinor: string; maxMinor: string }
/** `shift`: how today's price stands to the earlier one, in tenths of a percent. */
export interface Past { count: number; meanMinor: string; from: string; to: string; shift: number | null }
export const MARKET_SOURCES = 3;
export interface Summary { estimate: Estimate | null; past: Past | null; quality: Score; /** absent in a version fixed before TAP-141 */ trust?: Score; readiness?: Score; excluded: Partial<Record<string, number>> }

const milli = (qty: string) => { const [whole, part = ''] = qty.split('.'); return BigInt(whole) * 1000n + BigInt((part + '000').slice(0, 3)); };
const half = (a: bigint, b: bigint) => (a * 2n + b) / (b * 2n);
export const FRESH_DAYS = 90, WANTED_SOURCES = 5;
/** Prices of today: an offer and a price list. A contract, an own purchase and a plan say what was or what is wished. */
const CURRENT: PriceKind[] = ['offer', 'catalog'], EARLIER: PriceKind[] = ['own', 'contract'];
/** "ТОО А, КП № 5" and "тоо  а, КП № 7" are one source. */
const sourceKey = (source: string) => source.toLowerCase().replaceAll('ё', 'е').split(',')[0].replace(/[«»"“”']/g, '').replace(/\s+/g, ' ').trim();

export function summarize(body: Body, counted: Counted, today: string, warnings: Warning[] = []): Summary {
  const range = CURRENT.map((kind) => counted.ranges.find((x) => x.kind === kind)).find(Boolean);
  let estimate: Estimate | null = null;
  if (range) {
    const by = range.medianMinor !== null ? 'median' : range.meanMinor !== null ? 'mean' : 'single';
    const unitMinor = range.medianMinor ?? range.meanMinor ?? range.minMinor;
    estimate = { kind: range.kind, by, count: range.count, unitMinor, minMinor: range.budget.minMinor, midMinor: half(BigInt(unitMinor) * milli(body.need.qty), 1000n).toString(), maxMinor: range.budget.maxMinor };
  }
  // An earlier purchase may be older than the limit for today's prices: it is compared with, never mixed in.
  const earlier = body.prices.filter((x, i) => EARLIER.includes(x.kind) && (counted.rows[i].used || counted.rows[i].reason === 'old'));
  let past: Past | null = null;
  if (earlier.length) {
    const mean = half(earlier.reduce((sum, x) => sum + BigInt(counted.rows[body.prices.indexOf(x)].unitMinor), 0n), BigInt(earlier.length));
    const dates = earlier.map((x) => x.date).sort();
    past = { count: earlier.length, meanMinor: mean.toString(), from: dates[0], to: dates[dates.length - 1], shift: estimate && mean > 0n ? Math.round((Number(BigInt(estimate.unitMinor) - mean) / Number(mean)) * 1000) : null };
  }

  const excluded: Summary['excluded'] = {};
  for (const x of counted.rows) if (x.reason) excluded[x.reason] = (excluded[x.reason] ?? 0) + 1;
  const now = body.prices.filter((x, i) => counted.rows[i].used && CURRENT.includes(x.kind));
  const sources = new Set(now.map((x) => sourceKey(x.source))).size;
  const fresh = now.filter((x) => Date.parse(today) - Date.parse(x.date) <= FRESH_DAYS * 86400_000).length;
  const asked = body.prices.filter((x, i) => CURRENT.includes(x.kind) && counted.rows[i].reason !== 'duplicate').length;
  // What a price says of itself: the terms, the place, the quantity and the last day. A blank is a blank, not "all right".
  const told = now.reduce((sum, x) => sum + [x.vat !== 'unknown', x.delivery !== 'unknown', x.region, x.offered, x.validUntil || x.kind === 'catalog'].filter(Boolean).length, 0);
  const parts = [part('sources', 30, sources, WANTED_SOURCES), part('count', 15, now.length, ENOUGH), part('fresh', 20, fresh, now.length), part('comparable', 20, now.length, asked), part('told', 15, told, now.length * 5)];
  const score = summed(parts);
  if (estimate) estimate.market = sources >= MARKET_SOURCES && estimate.count >= ENOUGH;
  // Without enough independent prices the data is never "high", however tidy the rest is.
  return { estimate, past, excluded, quality: { score, parts, level: score >= 75 && sources >= MARKET_SOURCES && now.length >= ENOUGH ? 'high' : score >= 45 && sources >= 2 ? 'medium' : 'low' },
    trust: trustOf(now, sources, today, FRESH_DAYS), readiness: readinessOf(body.need, body.spec.lines, body.spec.lines.map(lineState), warnings) };
}
