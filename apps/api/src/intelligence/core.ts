// Klick v1. Internal contracts only. No client-supplied permission, price or role.
import type { Asked, AskedPoint } from '../research/fit';
import type { Hit, SearchRecord, SourceAdapter, SourceAnswer } from '../research/search';

export type Spec = AskedPoint;
export type Product = Pick<SearchRecord, 'name' | 'brand' | 'model' | 'params' | 'unit'> & { id: string };
export interface Supplier { id: string; companyId: string; verified: boolean }
export type Need = Asked & { unit: string; qty?: string };
export interface Purchase { id: string; companyId: string; revision: number; lines: readonly Need[] }
export interface Offer { id: string; purchaseId: string; revision: number; supplierId: string; lines: readonly SearchRecord[] }
export type Source = SourceAnswer;
export type Result = Pick<Hit, 'id' | 'source' | 'priceClass' | 'check' | 'unitMinor' | 'unit' | 'currency' | 'trust' | 'freshness' | 'missing' | 'comparable'>;
export interface Envelope<T> {
  version: 1; companyId: string; revision: number; data: T;
}
export interface SearchBundle {
  question: Need; sources: readonly Source[]; items: readonly Result[];
}
export type Reader = SourceAdapter;
export type Explanation = { locale: 'ru' | 'kk'; eligible: number; inspected: number };
// Providers only get aggregates. No free text from documents, identifiers or credentials.
export interface LanguageProvider {
  explain(input: Readonly<Explanation>, signal: AbortSignal): Promise<string>;
}
export type Intent = 'research.search' | 'sales.discover' | 'action.send';
// Internal provider port. No remote provider is registered. Only pass constructed scalar fields.
export async function explain(provider: LanguageProvider | null, summary: Explanation, signal: AbortSignal) {
  if (!provider || signal.aborted) return null;
  const { locale, inspected, eligible } = summary;
  if ((locale !== 'ru' && locale !== 'kk') || !Number.isSafeInteger(inspected) ||
      !Number.isSafeInteger(eligible) || eligible < 0 || eligible > inspected) return null;
  try {
    const text = await provider.explain(Object.freeze({ locale, inspected, eligible }), signal);
    return !signal.aborted && typeof text === 'string' && text.trim() && text.length <= 1000 ? text.trim() : null;
  } catch { return null; }
}

export function project(question: Need, sources: readonly Source[], hits: readonly Hit[]): SearchBundle {
  const items = hits.map(({ id, source, priceClass, check, unitMinor, unit, currency, trust, freshness, missing, comparable }) =>
    ({ id, source, priceClass, check, unitMinor, unit, currency, trust, freshness, missing, comparable }));
  return { question, sources, items };
}
type Preview = { version: 1; inspected: number; eligible: number; lowestLineMinor: string | null };
type Event = { version: 1; status: 'denied' | 'ok' | 'failed'; inspected: number; eligible: number };

function milli(raw?: string | null): bigint {
  if (!raw || !/^\d{1,12}(\.\d{1,3})?$/.test(raw)) return 0n;
  const [whole, fraction = ''] = raw.split('.');
  return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
}

// Evaluates a single line, never a basket or an award. Only server records after readHits.
// The capability is bound to one authorized transaction. There is no shared price cache.
function preview(intent: Intent, need: Need, hits: readonly Hit[],
  audit: (event: Event) => void, mode = process.env.KLICK_SEARCH_PREVIEW): Preview | null {
  if (mode !== 'shadow') return null;
  if (intent !== 'research.search') {
    audit({ version: 1, status: 'denied', inspected: 0, eligible: 0 });
    return null;
  }
  const qty = milli(need.qty);
  let best: bigint | null = null, eligible = 0;
  const cache = new Map<string, bigint>();
  try {
    for (const hit of hits) {
      if (!qty || !need.unit || hit.unit !== need.unit || !hit.comparable || hit.check.fit !== 'full' ||
          hit.source !== 'offers' || hit.priceClass !== 'quote' || hit.trust.level !== 'high' ||
          hit.freshness !== 'fresh' || hit.currency !== 'KZT' || hit.vat !== 'included' ||
          hit.delivery !== 'included' || milli(hit.qty) !== qty || !hit.unitMinor ||
          !/^[1-9]\d{0,23}$/.test(hit.unitMinor)) continue;
      const line: bigint = cache.get(hit.unitMinor) ?? (BigInt(hit.unitMinor) * qty + 500n) / 1000n;
      cache.set(hit.unitMinor, line);
      if (best === null || line < best) best = line;
      eligible++;
    }
  } catch {
    audit({ version: 1, status: 'failed', inspected: hits.length, eligible: 0 });
    return null;
  }
  audit({ version: 1, status: 'ok', inspected: hits.length, eligible });
  return { version: 1, inspected: hits.length, eligible, lowestLineMinor: best?.toString() ?? null };
}

// Call the existing SQL permission check even when shadow mode is disabled.
// Failure aborts the caller's transaction before any source or model can run.
export async function authorizeSearch(check: () => Promise<unknown>, audit: (event: Event) => void) {
  try { await check(); }
  catch (error) {
    audit({ version: 1, status: 'denied', inspected: 0, eligible: 0 });
    throw error;
  }
  return (need: Need, hits: readonly Hit[]) => preview('research.search', need, hits, audit);
}
