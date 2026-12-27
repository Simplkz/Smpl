import { type Basis, type countRange, ENOUGH, lineState, type Observation, type PriceKind, type SpecLine, unitPrice } from './range';

// TAP-118: what the figures say together - the budget, the company's own earlier prices and how far the research can be trusted.
// Plain counting; the rules for people are in docs/research/METHOD.md, change both together.
type Counted = ReturnType<typeof countRange>;
interface Body {
  need: { purpose?: string; neededBy?: string; place?: string; qty: string; unit: string };
  spec: { lines: SpecLine[] }; basis: Basis; prices: Observation[];
}
export interface Estimate { kind: PriceKind; by: 'median' | 'mean' | 'single'; count: number; unitMinor: string; minMinor: string; midMinor: string; maxMinor: string }
/** `shift`: how today's price stands to the earlier one, in tenths of a percent. */
export interface Past { count: number; meanMinor: string; from: string; to: string; shift: number | null }
export interface QualityPart { code: 'sources' | 'fresh' | 'comparable' | 'complete'; points: number; most: number; have: number; of: number }
export interface Quality { score: number; level: 'high' | 'medium' | 'low'; parts: QualityPart[] }
export interface Summary { estimate: Estimate | null; past: Past | null; quality: Quality; excluded: Partial<Record<string, number>> }

const milli = (qty: string) => { const [whole, part = ''] = qty.split('.'); return BigInt(whole) * 1000n + BigInt((part + '000').slice(0, 3)); };
const half = (a: bigint, b: bigint) => (a * 2n + b) / (b * 2n);
export const FRESH_DAYS = 90, WANTED_SOURCES = 5;
/** Prices of today: an offer and a price list. A contract, an own purchase and a plan say what was or what is wished. */
const CURRENT: PriceKind[] = ['offer', 'catalog'], EARLIER: PriceKind[] = ['own', 'contract'];
/** "ТОО А, КП № 5" and "тоо  а, КП № 7" are one source. */
const sourceKey = (source: string) => source.toLowerCase().replaceAll('ё', 'е').split(',')[0].replace(/[«»"“”']/g, '').replace(/\s+/g, ' ').trim();

export function summarize(body: Body, counted: Counted, today: string): Summary {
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
    const mean = half(earlier.reduce((sum, x) => sum + unitPrice(x.priceMinor, x.qty), 0n), BigInt(earlier.length));
    const dates = earlier.map((x) => x.date).sort();
    past = { count: earlier.length, meanMinor: mean.toString(), from: dates[0], to: dates[dates.length - 1], shift: estimate && mean > 0n ? Math.round((Number(BigInt(estimate.unitMinor) - mean) / Number(mean)) * 1000) : null };
  }

  const excluded: Summary['excluded'] = {};
  for (const x of counted.rows) if (x.reason) excluded[x.reason] = (excluded[x.reason] ?? 0) + 1;
  const now = body.prices.filter((x, i) => counted.rows[i].used && CURRENT.includes(x.kind));
  const sources = new Set(now.map((x) => sourceKey(x.source))).size;
  const fresh = now.filter((x) => Date.parse(today) - Date.parse(x.date) <= FRESH_DAYS * 86400_000).length;
  const asked = body.prices.filter((x, i) => CURRENT.includes(x.kind) && counted.rows[i].reason !== 'duplicate').length;
  const must = body.spec.lines.filter((x) => x.must);
  const full = [Boolean(body.need.purpose), Boolean(body.need.neededBy), Boolean(body.need.place), body.spec.lines.length > 0, ...must.map((x) => lineState(x) !== 'unverified')];
  const part = (code: QualityPart['code'], most: number, have: number, of: number): QualityPart => ({ code, most, have, of, points: of ? Math.round((most * Math.min(have, of)) / of) : 0 });
  const parts = [part('sources', 35, sources, WANTED_SOURCES), part('fresh', 20, fresh, now.length), part('comparable', 20, now.length, asked), part('complete', 25, full.filter(Boolean).length, full.length)];
  const score = parts.reduce((sum, x) => sum + x.points, 0);
  // Without enough independent prices the research is never "high", however tidy the rest is.
  return { estimate, past, excluded, quality: { score, parts, level: score >= 75 && sources >= 3 && now.length >= ENOUGH ? 'high' : score >= 45 && sources >= 2 ? 'medium' : 'low' } };
}
