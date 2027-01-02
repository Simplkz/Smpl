// TAP-148: one search over the sources a company may use. Every source answers for itself: one that fails or is not connected says so
// and does not stand in the way of the others. Nothing is made up in place of an answer. For people: docs/adr/0015-klick-31.md.
import { admitted, type Asked, checkFit, type FitResult } from './fit';
import { unitPrice } from './range';

/** An offer, a contract, a plan and a purchase of one's own are different things and never stand in one row. */
export const priceClasses = ['quote', 'catalog', 'contract', 'purchase', 'plan', 'on_request'] as const;
export type PriceClass = (typeof priceClasses)[number];
type Sided = 'included' | 'excluded' | 'unknown';
export interface SearchRecord {
  id: string; source: string; priceClass: PriceClass; name: string; brand?: string | null; model?: string | null; params?: Array<{ name: string; value: string; unit?: string }>;
  priceMinor: string | null; per: string; unit: string; currency: string; vat: Sided; delivery: Sided; qty?: string | null; region?: string | null;
  /** The day of the document, never the day of the search; null when nobody has named it. */
  date: string | null; validUntil?: string | null;
  /** What is shown as the seller, and what tells sellers apart. The second one never leaves the server. */
  seller: string | null; party: string | null;
  /** Where it lies in the company's own cabinet, and the name of the paper. */
  href?: string | null; document?: string | null; checked?: boolean; verified?: boolean;
}

export type SourceStatus = 'ok' | 'failed' | 'timeout' | 'paused' | 'needs_key' | 'needs_permission' | 'not_connected';
export interface SourceAdapter {
  code: string; outside: boolean;
  /** Not 'works': there is no access, and search() is never called. */
  state: 'works' | 'needs_key' | 'needs_permission' | 'not_connected';
  search?(signal: AbortSignal): Promise<SearchRecord[]>;
}
export interface SourceAnswer { code: string; outside: boolean; status: SourceStatus; found: number; at: string | null }

/** After three failures in a row a source rests for a minute: a broken one is not knocked at by every search. */
const failures = new Map<string, { count: number; until: number }>();
const REST = 60_000;
export const forgetFailures = () => failures.clear();

export async function askSources(adapters: SourceAdapter[], limitMs = 5000, now: () => number = Date.now): Promise<{ records: SearchRecord[]; sources: SourceAnswer[] }> {
  const records: SearchRecord[] = [], sources: SourceAnswer[] = [];
  // One after another: the own sources share one connection to the database.
  for (const a of adapters) {
    const say = (status: SourceStatus, found = 0) => sources.push({ code: a.code, outside: a.outside, status, found, at: status === 'ok' ? new Date(now()).toISOString() : null });
    if (a.state !== 'works' || !a.search) { say(a.state === 'works' ? 'not_connected' : a.state); continue; }
    const before = failures.get(a.code);
    if (a.outside && before && before.count >= 3 && before.until > now()) { say('paused'); continue; }
    const stop = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    try {
      const given = await Promise.race([a.search(stop.signal), new Promise<never>((_, no) => { timer = setTimeout(() => { stop.abort(); no(new Error('timeout')); }, limitMs); })]);
      records.push(...given);
      failures.delete(a.code);
      say('ok', given.length);
    } catch {
      failures.set(a.code, { count: (before?.count ?? 0) + 1, until: now() + REST });
      say(stop.signal.aborted ? 'timeout' : 'failed');
    } finally { clearTimeout(timer); }
  }
  return { records, sources };
}

export type Missing = 'price' | 'date' | 'vat' | 'delivery' | 'seller' | 'unit';
export interface Hit extends Omit<SearchRecord, 'party' | 'priceMinor' | 'per'> {
  unitMinor: string | null; check: FitResult; admitted: boolean;
  /** How far the source may be believed, and why. It says nothing about the goods. */
  trust: { level: 'high' | 'medium' | 'low'; why: 'quote' | 'document' | 'purchase' | 'typed' | 'no_source' };
  freshness: 'fresh' | 'old' | 'expired' | 'unknown'; missing: Missing[]; /** the same paper again: this many more */ repeats: number; comparable: boolean;
}
export const FRESH_DAYS = 180;
const words = (text: string) => [...new Set(text.toLowerCase().replaceAll('ё', 'е').replace(/(\d)\s*[xх×*]\s*(?=\d)/g, '$1x').replace(/(\d),(?=\d)/g, '$1.').split(/[^\p{L}\p{N}.]+/u).filter((x) => x.length > 1))];
/** The beginning of a word stands for its endings: кабель, кабеля. */
const same = (a: string, b: string) => a === b || (a.length > 4 && b.length > 4 && !/\d/.test(a + b) && a.slice(0, 5) === b.slice(0, 5));
export function likeness(title: string, name: string): number {
  const [a, b] = [words(title), words(name)];
  return a.length ? a.filter((x) => b.some((y) => same(x, y))).length / a.length : 0;
}
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400_000);
/** Which way a record came: a price taken from a search into a research comes back by another way than its first record. */
const way = (x: { id: string; source: string }) => (x.source === 'past' ? `past ${x.id.split(':')[0]}` : x.source);
/** An offer keeps its number in whatever words a person has written around it. */
const paperOf = (seller: string) => /№\s*\d+,\s*[A-ZА-Я]+-\d+-\d+/u.exec(seller)?.[0].replace(/\s+/g, '') ?? seller.toLowerCase().replace(/\s+/g, ' ').trim();
const ORDER = { full: 0, partial: 1, review: 2, insufficient: 3, no: 4 } as const;

export function readHits(asked: Asked & { unit: string }, records: SearchRecord[], today: string) {
  const seen = new Map<string, Hit>(), papers = new Map<string, Hit[]>(), parties = new Set<string>();
  let looked = 0;
  for (const { party, priceMinor, per, ...x } of records) {
    const whole = [x.name, x.brand, x.model].filter(Boolean).join(' '), check = checkFit(asked, { ...x, source: x.seller ?? x.document ?? null });
    if (likeness(asked.title, whole) < 0.2 && check.kind !== 'meets') continue; // it is about something else
    looked += 1;
    const unitMinor = priceMinor === null || x.priceClass === 'on_request' ? null : unitPrice(priceMinor, per).toString();
    const missing = ([['price', unitMinor === null], ['date', !x.date], ['vat', x.vat === 'unknown'], ['delivery', x.delivery === 'unknown'], ['seller', !x.seller], ['unit', x.unit !== asked.unit]] as Array<[Missing, boolean]>).filter(([, yes]) => yes).map(([code]) => code);
    const freshness = !x.date || x.date > today ? 'unknown' : x.validUntil && x.validUntil < today ? 'expired' : days(x.date, today) > FRESH_DAYS ? 'old' : 'fresh';
    const trust: Hit['trust'] = !x.seller && !x.document ? { level: 'low', why: 'no_source' } : x.source === 'offers' ? { level: x.verified ? 'high' : 'medium', why: 'quote' } : x.document ? { level: x.checked ? 'high' : 'medium', why: 'document' }
      : x.priceClass === 'purchase' ? { level: 'medium', why: 'purchase' } : { level: 'low', why: 'typed' };
    // The same seller, goods, price and day are one paper, whichever way it came here.
    const terms = [x.priceClass, unitMinor, x.currency, x.unit, x.date, x.vat, x.delivery, x.validUntil, x.qty];
    const key = JSON.stringify([party ?? x.seller ?? x.id, whole.trim().toLowerCase(), ...terms, x.params, x.verified, x.checked]), before = seen.get(key);
    if (before) { before.repeats += 1; continue; }
    const ok = admitted(check.fit), paper = x.seller ? JSON.stringify([paperOf(x.seller), ...terms]) : null;
    const first = ok && paper ? papers.get(paper)?.find((y) => y.admitted && way(y) !== way(x)) : null;
    if (first) { first.repeats += 1; continue; }
    const hit: Hit = { ...x, unitMinor, check, admitted: ok, trust, freshness, missing, repeats: 0, comparable: ok && freshness === 'fresh' && !missing.length && x.currency === 'KZT' };
    seen.set(key, hit);
    if (paper) papers.set(paper, [...(papers.get(paper) ?? []), hit]);
    if (ok && (party ?? x.seller)) parties.add((party ?? x.seller)!); // independent sellers of what suits; the rest prove nothing
  }
  const items = [...seen.values()].sort((a, b) => ORDER[a.check.fit] - ORDER[b.check.fit] || Number(b.comparable) - Number(a.comparable) || Number(b.freshness === 'fresh') - Number(a.freshness === 'fresh')
    || (a.unitMinor === null ? (b.unitMinor === null ? 0 : 1) : b.unitMinor === null ? -1 : BigInt(a.unitMinor) < BigInt(b.unitMinor) ? -1 : BigInt(a.unitMinor) > BigInt(b.unitMinor) ? 1 : 0) || a.id.localeCompare(b.id));
  // "6 кА" was asked for and more was found: a person says whether more is allowed.
  const asks = asked.lines.filter((line) => line.must && items.some((x) => x.check.points.some((p) => p.name === line.name && p.state === 'ask'))).map((line) => ({ name: line.name, value: line.value, unit: line.unit ?? null }));
  return { items, asks, counts: { found: looked, different: items.length, sellers: parties.size, comparable: items.filter((x) => x.comparable).length } };
}
