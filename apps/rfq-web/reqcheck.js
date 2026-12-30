// TAP-187: a request is looked over before it is sent. Plain rules, no model: each remark names the line and the reason, nothing is
// changed for the buyer, and nothing is made up - a rule only points at what is written or is not written.
import { spelling } from './nomenclature.js';
import { specPoints } from './specs.js';

const plain = (text) => String(text ?? '').toLowerCase().replaceAll('ё', 'е').replace(/[\s\u00a0]+/g, ' ').trim();
const VAGUE = /(?<!\p{L})(и т\.? ?д|и т\.? ?п|примерно|приблизительно|около|подешевле|хорош\p{L}*|качественн\p{L}*|нормальн\p{L}*|обычн\p{L}*|различн\p{L}*|люб(?:ой|ая|ое|ые)|жақсы|сапалы|шамамен|кез келген|т\.? ?б\.|good|approximately|etc|any|cheap)(?![\p{L}-])/u;
const OR_EQUAL = /(?<!\p{L})(или (аналог|эквивалент)|немесе (балама|аналог)|or (equivalent|similar))/u;
const LOW = '(?:не менее|не ниже|минимум|от|кемінде|at least|from)', HIGH = '(?:не более|не выше|максимум|до|at most|up to)', NUMBER = '(\\d+(?:[.,]\\d+)?)';
const number = (text) => Number(String(text).replace(',', '.'));
const bound = (text, word) => { const m = new RegExp(`(?<!\\p{L})${word} ${NUMBER}`, 'u').exec(text); return m ? number(m[1]) : null; };

/** The first characteristic that contradicts itself or another one, or null. */
export function clash(specs) {
  const seen = new Map();
  for (const { name } of specPoints(specs)) {
    const text = plain(name), at = text.indexOf(':'), label = at > 0 ? text.slice(0, at).trim() : null, value = label ? text.slice(at + 1).trim() : text;
    const low = bound(value, LOW), high = bound(value, HIGH);
    if (low !== null && high !== null && low > high) return name;
    if (!label) continue;
    const was = seen.get(label) ?? { low: null, high: null, exact: null };
    const exact = low === null && high === null ? value : null;
    if (exact && was.exact && exact !== was.exact) return name;
    const next = { low: low ?? was.low, high: high ?? was.high, exact: exact ?? was.exact };
    if (next.low !== null && next.high !== null && next.low > next.high) return name;
    seen.set(label, next);
  }
  return null;
}
// Goods that are hardly counted in such units. Only a question: a cable may well be bought in coils.
const UNITS = [
  [/(?<!\p{L})(кабел(ь|я|и|ей)(?!\p{L}|-| канал)|провод(а|ов)?(?!\p{L})|труб(а|ы)(?!\p{L})|cable(?! (duct|tie))|pipe(?!\p{L}))/u, ['pcs', 'kg', 'l', 'm2', 'm3']],
  [/(?<!\p{L})(цемент|пес(о|)к(?!\p{L}*оструй)|щеб(е|)н|гравий|бетон(?!о)|құм(?!\p{L})|cement|sand(?!\p{L})|gravel|concrete)/u, ['pcs', 'm', 'm2', 'l']],
  [/(?<!\p{L})(бензин|дизел\p{L}* топлив|антифриз|тосол|petrol|diesel fuel)/u, ['pcs', 'm', 'm2']],
];
const DAY = 86400_000;

/**
 * r: the body of a request. ask(name, details): the first characteristic of known goods the line does not say, or null.
 * Returns [{ level, key, vars, line }]: 'stop' - contradictions, worth a second look before sending; 'look' - may be on purpose.
 */
export function remarks(r, { ask = () => null, detailed = false } = {}) {
  const out = [], say = (level, key, vars = {}, line = null) => out.push({ level, key, vars: { ...vars, ...(line ? { n: line } : {}) }, line });
  const seen = new Map();
  r.items.forEach((x, i) => {
    const line = i + 1, name = plain(x.name), details = [x.brand, x.model, x.specs].filter(Boolean).join(' '), text = `${name} ${plain(details)}`;
    const key = `${spelling(x.name)}|${plain(x.brand)}|${plain(x.model)}|${plain(x.specs)}`;
    if (seen.has(key)) say('look', 'bwRepeat', { of: seen.get(key) }, line); else seen.set(key, line);
    const wrong = clash(x.specs);
    if (wrong) say('stop', 'bwClash', { what: wrong }, line);
    if (!x.analogsAllowed && OR_EQUAL.test(text)) say('stop', 'bwAnalogs', {}, line);
    const what = ask(x.name, details);
    if (what) say('look', 'bwMissing', { what }, line);
    else if (!details && !/\d/.test(name)) say('look', 'bwBare', {}, line);
    const vague = VAGUE.exec(text);
    if (vague) say('look', 'bwVague', { word: vague[1] }, line);
    if (UNITS.some(([goods, odd]) => goods.test(name) && odd.includes(x.unit))) say('look', 'bwUnit', {}, line);
    if (x.brand && !x.analogsAllowed) say('look', 'bwOneBrand', { brand: x.brand }, line);
    if (specPoints(x.specs).filter((p) => !p.wish).length > 12) say('look', 'bwManyMust', {}, line);
  });
  const due = new Date(r.offersDueAt), needed = new Date(`${r.neededBy}T23:59:59+05:00`);
  if (needed < due) say('stop', 'bwLate');
  else if (needed - due < 2 * DAY) say('look', 'bwSoon');
  if (r.deliveryMode === 'any' && !r.description) say('look', 'bwDelivery');
  if (r.warrantyMonths > 60) say('look', 'bwLongWarranty', { months: r.warrantyMonths });
  const years = /(\d+) ?(?:лет|год|жыл|year)/u.exec(plain(r.supplierNeeds));
  if (years && Number(years[1]) >= 5) say('look', 'bwYears', { years: years[1] });
  if (detailed && !r.criteria?.length) say('look', 'bwNoCriteria');
  return out.sort((a, b) => (b.level === 'stop') - (a.level === 'stop'));
}
