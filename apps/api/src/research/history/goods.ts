import { list, object, refuse, text } from '../research-body';
import type { Entry, Goods, Series } from './history';

// TAP-142: the card of a goods, names that look like the same goods, and what the company has spent. Plain rules, no model.
// Klick only asks "is it the same?"; a person joins. The rules for people: docs/adr/0014-klick-3.md; change both together.
export interface Card { maker?: string; model?: string; article?: string; gtin?: string; code?: string; category?: string; params?: Array<{ name: string; value: string }> }
export type Likeness = 'gtin' | 'article' | 'spelling';

/** The check digit of GTIN-8, 12, 13 and 14. */
export function goodGtin(value: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(value)) return false;
  const digits = [...value].map(Number), last = digits.pop()!;
  return (10 - (digits.reverse().reduce((sum, d, i) => sum + d * (i % 2 ? 1 : 3), 0) % 10)) % 10 === last;
}
export function readCard(input: unknown): Card {
  const x = object(input, 'body', ['maker', 'model', 'article', 'gtin', 'code', 'category', 'params']);
  const gtin = text(x.gtin, 'gtin', 20)?.replace(/[\s-]/g, ''), params = list(x.params ?? [], 'params', 30).map((row, i) => {
    const y = object(row, `params.${i + 1}`, ['name', 'value']);
    return { name: text(y.name, `params.${i + 1}.name`, 100, 1)!, value: text(y.value, `params.${i + 1}.value`, 200, 1)! };
  });
  if (gtin && !goodGtin(gtin)) refuse('gtin');
  const card: Card = { maker: text(x.maker, 'maker', 100), model: text(x.model, 'model', 100), article: text(x.article, 'article', 100), gtin, code: text(x.code, 'code', 100), category: text(x.category, 'category', 60), ...(params.length ? { params } : {}) };
  return Object.fromEntries(Object.entries(card).filter(([, value]) => value)) as Card;
}

const plain = (value?: string) => (value ?? '').toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]/gu, '');
/** "ВВГнг-LS 3*2,5 мм²", "Кабель"-less order and punctuation aside: the same words and the same numbers, nothing left out. */
export const spelling = (name: string) => name.toLowerCase().normalize('NFKC').replaceAll('ё', 'е').replace(/(\d)\s*[xх×*]\s*(?=\d)/g, '$1x').replace(/(\d),(?=\d)/g, '$1.').replace(/(^|[^\p{L}])(кв\.?\s*мм|мм2|mm2|мм)(?=$|[^\p{L}\p{N}])/gu, '$1 ').replace(/(\d)(мм2|mm2)(?=$|[^\p{L}\p{N}])/gu, '$1 ')
  .split(/[^\p{L}\p{N}.]+/u).map((x) => x.replace(/^\.+|\.+$/g, '')).filter(Boolean).sort().join(' ');
/** Two makers that are both named and differ are two goods, whatever the rest says. */
export const otherMaker = (a?: Card, b?: Card) => Boolean(plain(a?.maker) && plain(b?.maker) && plain(a!.maker) !== plain(b!.maker));
export function likeness(a: { name: string; unit: string; card?: Card }, b: { name: string; unit: string; card?: Card }): Likeness | null {
  if (a.unit !== b.unit || otherMaker(a.card, b.card)) return null;
  const [p, q] = [a.card, b.card];
  if (p?.gtin && q?.gtin) return p.gtin === q.gtin ? 'gtin' : null;
  if (p?.article && q?.article) return plain(p.article) === plain(q.article) && plain(p.maker) && plain(p.maker) === plain(q.maker) ? 'article' : null;
  if (p?.model && q?.model && plain(p.model) !== plain(q.model)) return null;
  return spelling(a.name) === spelling(b.name) ? 'spelling' : null;
}

export interface Sum { currency: string; vat: string; minor: string; count: number }
export interface Report {
  from: string; to: string; sums: Sum[]; withoutQty: number; oneSide: number;
  suppliers: Array<Sum & { supplier: string }>; categories: Array<Sum & { category: string | null }>;
  goods: Array<{ key: string; name: string; unit: string; qty: string; count: number }>;
  changes: Array<{ key: string; name: string; unit: string; currency: string; kind: string; beforeMinor: string; nowMinor: string; change: number }>;
  above: Array<{ key: string; name: string; unit: string; currency: string; date: string; supplier: string; unitMinor: string; usualMinor: string; overMinor: string }>;
}
const milli = (qty: string) => { const [whole, part = ''] = qty.split('.'); return BigInt(whole + part.padEnd(3, '0').slice(0, 3)); };
const half = (a: bigint, b: bigint) => (a * 2n + b) / (b * 2n);
const worth = (unitMinor: bigint, qty: string) => half(unitMinor * milli(qty), 1000n);
const middle = (list: bigint[]) => { const s = [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), n = s.length; return n % 2 ? s[n >> 1] : half(s[(n >> 1) - 1] + s[n >> 1], 2n); };
const back = (day: string, days: number) => new Date(Date.parse(day) - days * 86400_000).toISOString().slice(0, 10);
const plainQty = (x: bigint) => { const s = x.toString().padStart(4, '0'); return `${s.slice(0, -3)}.${s.slice(-3)}`.replace(/\.?0+$/, ''); };

/**
 * What the company bought between two days. Only a purchase counts: its own table, a contract, or a deal in Klick that both sides have named;
 * a deal named by one side is only numbered. Without a quantity there is no sum, and it is said how many are left out.
 */
export function spendReport(items: Goods[], cards: Record<string, Card>, from: string, to: string): Report {
  const add = (map: Map<string, { minor: bigint; count: number; head: Record<string, unknown> }>, head: Record<string, unknown>, minor: bigint) => { const key = JSON.stringify(head), x = map.get(key) ?? { minor: 0n, count: 0, head }; x.minor += minor; x.count += 1; map.set(key, x); };
  const maps = { sums: new Map(), suppliers: new Map(), categories: new Map() }, out: Report = { from, to, sums: [], withoutQty: 0, oneSide: 0, suppliers: [], categories: [], goods: [], changes: [], above: [] };
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400_000) + 1, before = back(from, days);
  const real = (x: Entry) => x.from !== 'klick' || x.agreed === true;
  for (const goods of items) {
    let qty = 0n, count = 0;
    for (const s of goods.series) {
      const inside = s.entries.filter((x) => x.date >= from && x.date <= to);
      out.oneSide += inside.filter((x) => !real(x)).length;
      for (const x of inside.filter(real)) {
        if (!x.qty) { out.withoutQty += 1; continue; }
        const minor = worth(BigInt(x.unitMinor), x.qty), terms = { currency: s.currency, vat: s.vat };
        qty += milli(x.qty); count += 1;
        add(maps.sums, terms, minor); add(maps.suppliers, { supplier: x.supplier, ...terms }, minor); add(maps.categories, { category: cards[goods.key]?.category ?? null, ...terms }, minor);
      }
      if (s.comparable) compare(goods, s, s.entries.filter(real), out, from, to, before);
    }
    if (count) out.goods.push({ key: goods.key, name: goods.name, unit: goods.unit, qty: plainQty(qty), count });
  }
  const rows = <T>(map: Map<string, { minor: bigint; count: number; head: Record<string, unknown> }>) => [...map.values()].sort((a, b) => (a.minor > b.minor ? -1 : 1)).slice(0, 100).map((x) => ({ ...x.head, minor: x.minor.toString(), count: x.count }) as T);
  out.goods.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  out.changes.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  out.above.sort((a, b) => (BigInt(a.overMinor) > BigInt(b.overMinor) ? -1 : 1));
  return { ...out, sums: rows(maps.sums), suppliers: rows(maps.suppliers), categories: rows(maps.categories), goods: out.goods.slice(0, 100), changes: out.changes.slice(0, 50), above: out.above.slice(0, 50) };
}
function compare(goods: Goods, s: Series, entries: Entry[], out: Report, from: string, to: string, before: string) {
  const about = { key: goods.key, name: goods.name, unit: goods.unit, currency: s.currency }, price = (x: Entry) => BigInt(x.unitMinor), mean = (l: Entry[]) => half(l.reduce((a, x) => a + price(x), 0n), BigInt(l.length));
  const now = entries.filter((x) => x.date >= from && x.date <= to), then = entries.filter((x) => x.date >= before && x.date < from);
  if (now.length && then.length) {
    const [a, b] = [mean(then), mean(now)];
    if (a > 0n) out.changes.push({ ...about, kind: s.kind, beforeMinor: a.toString(), nowMinor: b.toString(), change: Math.round((Number(b - a) / Number(a)) * 1000) });
  }
  // Dearer than the company's own middle price before that day, from three earlier purchases on the same terms. A question, not a verdict.
  for (const x of now) {
    const earlier = entries.filter((y) => y.date < x.date).map(price);
    if (earlier.length < 3 || !x.qty) continue;
    const usual = middle(earlier), over = price(x) - usual;
    if (over > 0n) out.above.push({ ...about, date: x.date, supplier: x.supplier, unitMinor: x.unitMinor, usualMinor: usual.toString(), overMinor: worth(over, x.qty).toString() });
  }
}
