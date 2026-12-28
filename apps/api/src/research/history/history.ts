import { createHash } from 'node:crypto';
import { ENOUGH, unitPrice } from '../range';

// TAP-121: what the company paid for the same goods before. Plain counting over its own records, no model and no guesses.
// The rules are written down for people in docs/adr/0010-purchase-history.md; change both together.
export type HistoryKind = 'own' | 'contract' | 'klick';
type Sided = 'included' | 'excluded' | 'unknown';
export interface Purchase {
  from: 'file' | 'research' | 'klick'; id: string; name: string; supplier: string; kind: HistoryKind; date: string; priceMinor: string; per: string; qty: string | null; unit: string;
  currency: string; vat: Sided; delivery: Sided; match: 'same' | 'analog' | 'unknown'; agreed?: boolean;
}
export type Entry = Omit<Purchase, 'priceMinor' | 'per' | 'match'> & { unitMinor: string };
export interface Mark { unitMinor: string; date: string; supplier: string }
/** Purchases on the same terms: only inside one series are prices compared. */
export interface Series {
  kind: HistoryKind; currency: string; vat: Sided; delivery: Sided; comparable: boolean; count: number; entries: Entry[];
  last: Mark; previous: Mark | null; change: number | null; lowest: Mark | null; highest: Mark | null; aboveLowest: number | null; meanMinor: string | null; medianMinor: string | null;
  suppliers: Array<{ supplier: string; count: number; last: Mark; lowest: Mark }>;
}
export interface Goods { key: string; name: string; unit: string; names: Array<{ key: string; name: string }>; count: number; first: string; last: string; series: Series[] }

/** One spelling for one name: letter case, spaces, ё, 3х2,5 and 3x2.5. Nothing else is taken for the same. */
export const plainName = (name: string) => name.toLowerCase().replaceAll('ё', 'е').replace(/(\d)\s*[xх×*]\s*(?=\d)/g, '$1x').replace(/(\d),(?=\d)/g, '$1.').replace(/\s+/g, ' ').trim();
export const goodsKey = (name: string, unit: string) => createHash('md5').update(`${plainName(name)}|${unit}`).digest('hex');
const plainSupplier = (name: string) => name.toLowerCase().replace(/[«»"“”„'`]/g, '').replace(/\s+/g, ' ').trim();

const half = (a: bigint, b: bigint) => (a * 2n + b) / (b * 2n);
/** Tenths of a percent; null where the first price is not known. */
const shift = (from: bigint, to: bigint) => { const up = to >= from; const x = Number(half((up ? to - from : from - to) * 1000n, from)); return up || !x ? x : -x; };
const mark = (x: Entry): Mark => ({ unitMinor: x.unitMinor, date: x.date, supplier: x.supplier });
const least = (list: Entry[]) => list.reduce((a, x) => (BigInt(x.unitMinor) < BigInt(a.unitMinor) ? x : a));

function readSeries(entries: Entry[]): Series {
  const { kind, currency, vat, delivery } = entries[0], comparable = vat !== 'unknown' && delivery !== 'unknown', last = entries[0], previous = entries[1];
  const sorted = entries.map((x) => BigInt(x.unitMinor)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), n = sorted.length, many = comparable && n > 1;
  const low = least(entries), high = entries.reduce((a, x) => (BigInt(x.unitMinor) > BigInt(a.unitMinor) ? x : a)), by = new Map<string, Entry[]>();
  for (const x of entries) { const key = plainSupplier(x.supplier); by.set(key, [...(by.get(key) ?? []), x]); }
  return { kind, currency, vat, delivery, comparable, count: n, entries, last: mark(last), previous: many ? mark(previous) : null, change: many ? shift(BigInt(previous.unitMinor), BigInt(last.unitMinor)) : null,
    lowest: many ? mark(low) : null, highest: many ? mark(high) : null, aboveLowest: many ? shift(BigInt(low.unitMinor), BigInt(last.unitMinor)) : null,
    meanMinor: many ? half(sorted.reduce((a, x) => a + x, 0n), BigInt(n)).toString() : null,
    medianMinor: comparable && n >= ENOUGH ? (n % 2 ? sorted[n >> 1] : half(sorted[(n >> 1) - 1] + sorted[n >> 1], 2n)).toString() : null,
    suppliers: comparable ? [...by.values()].map((list) => ({ supplier: list[0].supplier, count: list.length, last: mark(list[0]), lowest: mark(least(list)) })) : [] };
}

/** `names`: which name a person has joined to which. `left`: prices of equivalents, or of what nobody has said is the same goods. */
export function readHistory(rows: Purchase[], names: Record<string, string>) {
  const found = new Map<string, { entries: Entry[]; names: Map<string, { name: string; date: string }> }>();
  let left = 0;
  for (const { priceMinor, per, match, ...x } of rows) {
    if (match !== 'same') { left += 1; continue; }
    const own = goodsKey(x.name, x.unit), key = names[own] ?? own;
    let goods = found.get(key);
    if (!goods) found.set(key, (goods = { entries: [], names: new Map() }));
    goods.entries.push({ ...x, unitMinor: unitPrice(priceMinor, per).toString() });
    // The newest spelling is the one shown.
    if (!goods.names.has(own) || goods.names.get(own)!.date < x.date) goods.names.set(own, { name: x.name, date: x.date });
  }
  const items = [...found].map(([key, { entries, names: all }]): Goods => {
    entries.sort((a, b) => (a.date === b.date ? a.supplier.localeCompare(b.supplier) || a.id.localeCompare(b.id) : a.date < b.date ? 1 : -1));
    const series = new Map<string, Entry[]>();
    for (const x of entries) { const terms = [x.kind, x.currency, x.vat, x.delivery].join('|'); series.set(terms, [...(series.get(terms) ?? []), x]); }
    const list = [...all].map(([k, { name }]) => ({ key: k, name }));
    return { key, name: list.find((x) => x.key === key)?.name ?? list[0].name, unit: entries[0].unit, names: list, count: entries.length, first: entries[entries.length - 1].date, last: entries[0].date,
      // The first series is the one to look at: where prices can be compared, then where there are more of them, then the newest.
      series: [...series.values()].map(readSeries).sort((a, b) => Number(b.comparable) - Number(a.comparable) || b.count - a.count || (a.last.date < b.last.date ? 1 : -1)) };
  });
  return { items: items.sort((a, b) => (a.last === b.last ? a.name.localeCompare(b.name) : a.last < b.last ? 1 : -1)), left };
}

/** The same row of a table gives the same mark, whatever the case of its letters. */
export const purchaseMark = (x: { name: string; supplier: string; kind: string; date: string; priceMinor: string; qty?: string; unit: string; currency: string; vat: string; delivery: string }) =>
  createHash('sha256').update(JSON.stringify([plainName(x.name), plainSupplier(x.supplier), x.kind, x.date, x.priceMinor, x.qty ? String(Number(x.qty)) : '', x.unit, x.currency, x.vat, x.delivery])).digest('hex');
