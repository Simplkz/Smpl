// TAP-147: does what was found fit what was asked for? Likeness of words is not an admission: every mandatory point needs its own
// evidence, and what is not stated never counts as met. Plain rules, no model. For people: docs/adr/0015-klick-31.md.
import { templates } from './specification';

export interface AskedPoint { name: string; value: string; unit?: string; must: boolean }
export interface Asked { title: string; category: string; lines: AskedPoint[] }
export interface Found { name: string; brand?: string | null; model?: string | null; params?: Array<{ name: string; value: string; unit?: string }>; /** no source: nothing here is evidence */ source: string | null }
/** 'ask': more than was asked for, and nobody has said whether that is allowed. */
export type PointFit = 'meets' | 'differs' | 'unknown' | 'ask';
export interface Point { name: string; asked: string; must: boolean; given: string | null; from: 'params' | 'name' | null; state: PointFit }
export type Fit = 'full' | 'partial' | 'no' | 'insufficient' | 'review';
export interface FitResult { fit: Fit; kind: PointFit; points: Point[] }

/** Letters that look the same are typed in both alphabets: 1Р and 1P, С16 and C16. */
const TWINS: Record<string, string> = { а: 'a', в: 'b', с: 'c', е: 'e', н: 'h', к: 'k', м: 'm', о: 'o', р: 'p', т: 't', х: 'x', у: 'y' };
export const plain = (text: string) => text.toLowerCase().replaceAll('ё', 'е').replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const latin = (text: string) => plain(text).replace(/[авсенкмортху]/g, (x) => TWINS[x]);

/** Units of one dimension are brought to the smallest one. Units of different dimensions are never turned into each other. */
const UNITS: Record<string, [dimension: string, scale: number]> = {};
for (const [dimension, scale, names] of [
  ['A', 1, 'а a ампер amp'], ['A', 1000, 'ка ka'], ['V', 1, 'в v вольт'], ['V', 1000, 'кв kv'], ['W', 1, 'вт w ватт'], ['W', 1000, 'квт kw'],
  ['mm2', 1, 'мм2 mm2 кв.мм мм.кв'], ['mm', 1, 'мм mm'], ['mm', 10, 'см cm'], ['mm', 1000, 'м m'], ['g', 1, 'г g гр'], ['g', 1000, 'кг kg'],
  ['rpm', 1, 'об/мин rpm'], ['mA', 1, 'ма ma'], ['pole', 1, 'p р п полюс полюса полюсов'],
] as Array<[string, number, string]>) for (const name of names.split(' ')) UNITS[name] = [dimension, scale];
const unitOf = (text: string | undefined) => { const key = plain(text ?? '').replace('²', '2').replace(/\.$/, ''); return UNITS[key] ?? (key ? [key, 1] as [string, number] : null); };

const LOW = /не менее|не ниже|не меньше|кемінде|at least|minimum|мин\.|>=|≥/, HIGH = /не более|не выше|не больше|аспайтын|at most|up to|maximum|макс\.|<=|≤/, EXACT = /ровно|точно|строго|дәл|exactly/;
const NUMBER = '(\\d+(?:[ \\u00a0]\\d{3})*(?:[.,]\\d+)?)';
const toNumber = (text: string) => Number(text.replace(/[ \u00a0]/g, '').replace(',', '.'));
interface Range { from: number; to: number; dimension: string | null; /** one bare number: neither "at least" nor "exactly" was said */ bare: boolean }
function range(value: string, unit?: string): Range | null {
  const text = plain(value).replace('²', '2'), low = LOW.test(text), high = HIGH.test(text), exact = EXACT.test(text);
  if (low && high) return null;
  const rest = text.replace(low ? LOW : high ? HIGH : exact ? EXACT : /$^/, '').replace(/\(.*\)$/, '').trim();
  const make = (from: number, to: number, own: string, bare = false): Range | null => {
    // A unit of its own wins over the one of the line, but they must be of one dimension.
    const mine = unitOf(own), line = unitOf(unit), u = mine ?? line;
    if (mine && line && mine[0] !== line[0]) return null;
    return { from: from * (u?.[1] ?? 1), to: to * (u?.[1] ?? 1), dimension: u?.[0] ?? null, bare };
  };
  const spread = new RegExp(`^(?:от |from )?${NUMBER}\\s*(?:-|\\u2013|\\u2014|\\.{2,3}|…| до | to )\\s*${NUMBER}\\s*([^\\d]*2?)$`, 'u').exec(rest);
  if (spread) { const [a, b] = [toNumber(spread[1]), toNumber(spread[2])]; return a < b && !low && !high ? make(a, b, spread[3]) : null; }
  const around = new RegExp(`^${NUMBER}\\s*(?:±|\\+/-)\\s*${NUMBER}\\s*(%?)\\s*([^\\d]*2?)$`, 'u').exec(rest);
  if (around) { const n = toNumber(around[1]), d = around[3] ? (n * toNumber(around[2])) / 100 : toNumber(around[2]); return make(n - d, n + d, around[4]); }
  const one = new RegExp(`^${NUMBER}\\s*([^\\d]*2?)$`, 'u').exec(rest);
  if (!one) return null;
  const n = toNumber(one[1]);
  return low ? make(n, Infinity, one[2]) : high ? make(-Infinity, n, one[2]) : make(n, n, one[2], !exact);
}
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-9;

/** More of these is usually better, so a bare number may mean "at least": a person has to say which. */
const MORE = new Set(['capacity', 'voltage', 'power']);
export function compare(asked: string, unit: string | undefined, given: string, givenUnit: string | undefined, property: string | null): PointFit {
  const want = range(asked, unit), have = range(given, givenUnit);
  if (want && have) {
    if (want.dimension && have.dimension && want.dimension !== have.dimension) return 'unknown';
    if (!want.dimension !== !have.dimension && (unitOf(unit) || unitOf(givenUnit))) return 'unknown'; // "16" beside "16 А": the unit is not guessed
    if ((have.from > want.from || near(have.from, want.from)) && (have.to < want.to || near(have.to, want.to))) return 'meets';
    return want.bare && have.from > want.from && property && MORE.has(property) ? 'ask' : 'differs';
  }
  if (want || have) return 'unknown';
  const a = latin(asked).replace(/[^\p{L}\p{N}]+/gu, ' ').trim(), b = latin(given).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!a || !b) return 'unknown';
  if (a === b) return 'meets';
  // Codes such as C and D differ for certain; two descriptions in words may say the same thing.
  return a.length <= 3 && b.length <= 3 ? 'differs' : 'unknown';
}

/** What a line of a template means, so that a value may be read from a name such as "ВА47-29 1P C16 6кА". */
const PROPERTIES: Record<string, Array<string | null>> = {
  breakers: ['current', 'poles', 'curve', 'capacity', 'voltage'],
  cables: [null, 'cores', 'section', 'material', 'voltage', null, null],
  power_tools: [null, null, 'power', null, null, null, null],
};
export function propertyOf(category: string, name: string): string | null {
  const at = (templates[category] ?? []).findIndex((row) => [row.ru, row.kk, row.en].some((x) => plain(x) === plain(name)));
  return at < 0 ? null : PROPERTIES[category]?.[at] ?? null;
}
/** Two different readings of one property in a name: neither is taken. */
/** A value and the place in the text it was read from. */
export interface Hit { value: string; at: number; length: number }
export const only = (hits: Hit[]): Hit | null => (new Set(hits.map((x) => x.value)).size === 1 ? hits[0] : null);
const hit = (x: RegExpMatchArray, value: string): Hit => ({ value, at: x.index!, length: x[0].length });
const all = (text: string, look: RegExp) => [...text.matchAll(look)].map((x) => hit(x, x[1]));
const readName = (category: string, property: string, name: string) => readPoint(category, property, name)?.value ?? null;
export function readPoint(category: string, property: string, name: string): Hit | null {
  const text = plain(name), code = latin(name);
  if (category === 'breakers') {
    // Apart from the number the letter must be a capital one: "с 16 А" may simply mean "with 16 A".
    const curves = [...code.matchAll(/(?<![\p{L}\p{N}])([bcd])-?(\d{1,3})\s?a?(?![\p{L}\p{N}])/gu), ...name.matchAll(/(?<![\p{L}\p{N}])([BCDВС])\s(\d{1,3})\s?[AА]?(?![\p{L}\p{N}])/gu)];
    if (property === 'curve') return only([...curves.map((x) => hit(x, latin(x[1]))), ...all(code, /(?:xapaktepиctиka|xap\.?)\s*([bcd])(?!\p{L})/gu)].map((x) => ({ ...x, value: x.value.toUpperCase() })));
    if (property === 'current') return only([...curves.map((x) => hit(x, x[2])), ...all(text, /(?<![\d.,])(\d{1,3})\s?[аa](?!\p{L})/gu)]);
    if (property === 'poles') {
      const words = [['однополюс', '1'], ['двухполюс', '2'], ['трехполюс', '3'], ['четырехполюс', '4']].filter(([word]) => text.includes(word)).map(([word, n]): Hit => ({ value: n, at: text.indexOf(word), length: word.length }));
      return only([...all(code, /(?<![\p{L}\p{N}])([1-4])\s?p(?:\+n)?(?![\p{L}\p{N}])/gu), ...all(text, /(?<!\d)([1-4])\s?-?\s?(?:х\s)?(?:полюс|пол\.)/gu), ...words]);
    }
    if (property === 'capacity') return only([...all(text, /(?<![\d.,])(\d{1,3}(?:[.,]\d)?)\s?(?:ка|ka)(?!\p{L})/gu)].map((x) => ({ ...x, value: x.value.replace(',', '.') })));
  }
  if (category === 'cables') {
    const size = [...text.matchAll(/(?<![\d.,])(\d{1,2})\s?[xх×*]\s?(\d{1,3}(?:[.,]\d+)?)(?!\d)/gu)];
    if (property === 'cores') return only(size.map((x) => hit(x, x[1])));
    if (property === 'section') return only(size.map((x) => hit(x, x[2].replace(',', '.'))));
  }
  if (property === 'voltage') return only(all(text, /(?<![\d.,])(\d{2,4}(?:-\d{2,4})?)\s?[вv](?!\p{L})/gu));
  if (property === 'power') return only(all(text, /(?<![\d.,])(\d{2,5})\s?(?:вт|w)(?!\p{L})/gu));
  return null;
}
/** Units the readers above mean, when the line itself has none. */
export const READ_IN: Record<string, string> = { current: 'А', capacity: 'кА', section: 'мм²', voltage: 'В', power: 'Вт' };

/** Kinds of goods that are easily mixed up: the first that is named decides. */
const KINDS: Array<[string, RegExp]> = [
  ['rcbo', /авдт|дифавтомат|диф\.?\s?автомат|дифференциальн\p{L}* автомат|rcbo/u], ['rcd', /(?<!\p{L})узо(?!\p{L})|вдт|устройств\p{L}* защитного отключения|rccb/u],
  ['breaker', /автоматическ\p{L}* выключател|выключател\p{L}* автоматическ|(?<!\p{L})автомат(?!и)|(?<!\p{L})ва\s?-?\d{2}|circuit breaker|mcb/u],
  ['switch', /рубильник|выключател\p{L}* нагрузки|разъединител/u], ['contactor', /контактор|пускател/u],
  ['cable', /кабел/u], ['wire', /провод/u], ['drill', /дрел/u], ['hammer', /перфоратор/u], ['grinder', /болгарк|ушм|углошлифовальн/u], ['bit', /(?<!\p{L})бур(?!\p{L})|сверл/u],
];
const kindOf = (text: string) => KINDS.find(([, look]) => look.test(plain(text)))?.[0] ?? null;

export function checkFit(asked: Asked, found: Found): FitResult {
  const whole = [found.name, found.brand, found.model].filter(Boolean).join(' ');
  const [wanted, have] = [kindOf(asked.title), kindOf(whole)];
  const words = (text: string) => plain(text).split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 2);
  const shared = words(asked.title).some((x) => words(whole).includes(x));
  // Kinds outside of the list are told by a common word; without one nobody knows whether it is the same thing.
  const kind: PointFit = wanted && have ? (wanted === have ? 'meets' : 'differs') : !wanted && shared ? 'meets' : 'unknown';
  const points = asked.lines.filter((x) => x.value).map((line): Point => {
    const property = propertyOf(asked.category, line.name), own = found.params?.find((x) => plain(x.name) === plain(line.name) && x.value);
    const read = property ? readName(asked.category, property, whole) : null, unit = line.unit ?? (property ? READ_IN[property] : undefined);
    const base = { name: line.name, asked: `${line.value}${line.unit ? ` ${line.unit}` : ''}`, must: line.must };
    if (!own && read === null) return { ...base, given: null, from: null, state: 'unknown' };
    const state = own ? compare(line.value, unit, own.value, own.unit ?? (/^[\d\s.,]+$/.test(own.value) ? unit : undefined), property) : null;
    const named = read === null ? null : compare(line.value, unit, read, property ? READ_IN[property] : undefined, property);
    // The name and the characteristics contradict each other: a violation in either is not talked away by the other.
    if (state === 'differs' || (named === 'differs' && state !== null)) return { ...base, given: own!.value, from: 'params', state: state === 'differs' ? 'differs' : 'unknown' };
    return own ? { ...base, given: `${own.value}${own.unit ? ` ${own.unit}` : ''}`, from: 'params', state: state! } : { ...base, given: `${read}${property && READ_IN[property] ? ` ${READ_IN[property]}` : ''}`, from: 'name', state: named! };
  });
  const must = points.filter((x) => x.must), has = (state: PointFit) => must.some((x) => x.state === state);
  const fit: Fit = kind === 'differs' || has('differs') ? 'no'
    : !must.length || has('unknown') ? 'insufficient' // nothing mandatory was named, or not all of it is known
      : kind === 'unknown' || has('ask') || !found.source ? 'review' : points.every((x) => x.state === 'meets') ? 'full' : 'partial';
  return { fit, kind, points };
}
/** Only these may be offered as suitable: every mandatory point is met by a named source. */
export const admitted = (fit: Fit) => fit === 'full' || fit === 'partial';
