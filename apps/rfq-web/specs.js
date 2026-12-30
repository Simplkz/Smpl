// TAP-110: what the buyer asked for, point by point, and what the supplier of an equivalent answered. Pure functions.
// An unanswered point is "not stated" and never counts as a match; nothing here says that goods are interchangeable.

const MOST = 30, LONG = 300;
// TAP-113: a point is mandatory unless the buyer marked it as desirable. The mark is a word at the end of the point, in the
// buyer's own text, so everyone who reads the request sees it; the market research writes the same mark.
const WISH = /\s*\((?:желательно|қалаулы|desirable)\)$/iu, MUST = /\s*\((?:обязательно|міндетті|mandatory)\)$/iu, ASK = /\s*\((?:уточнить|нақтылау керек|to be clarified)\)$/iu;
const isPoint = (x) => /[\p{L}\p{N}]/u.test(x);

/**
 * The points of a free text: parts between semicolons or lines. `asked` stays an exact piece of the text: the server checks
 * it. `name` is the point without the mark, `wish` tells whether it is only desirable, `ask` (TAP-189) that it is still to be clarified.
 */
export function specPoints(text) {
  const found = new Map();
  for (const whole of String(text ?? '').split(/[;\n\r]+/).map((x) => x.trim()).filter(isPoint)) {
    const asked = whole.slice(0, LONG).trim();
    if (!found.has(asked)) found.set(asked, { asked, name: asked.replace(WISH, '').replace(MUST, '').replace(ASK, '') || asked, wish: WISH.test(whole), ...(ASK.test(whole) ? { ask: true } : {}) });
  }
  return [...found.values()].slice(0, MOST);
}
/** The same text with the point marked as desirable (`word`) or as mandatory (no word). The rest is left as typed. */
export function markPoint(text, asked, word) {
  return String(text ?? '').split(/([;\n\r]+)/).map((part) => {
    const whole = part.trim();
    if (!isPoint(whole) || whole.slice(0, LONG).trim() !== asked) return part;
    const bare = whole.replace(WISH, '').replace(MUST, '').replace(ASK, '');
    return part.replace(whole, () => (word ? `${bare} (${word})` : bare));
  }).join('');
}

const plain = (text) => String(text ?? '').toLowerCase().replaceAll('ё', 'е').replaceAll('²', '2').replaceAll('³', '3').replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
const LOW = /не менее|не ниже|кемінде|at least|minimum|мин\.|>=|≥/, HIGH = /не более|не выше|аспайтын|at most|up to|maximum|макс\.|<=|≤/;
/** One number with a unit and nothing else: "1,5 мм²", "220 В". Anything less plain is left to people. */
function amount(text) {
  const found = /^(\d+(?:[ \u00a0]\d{3})*(?:[.,]\d+)?)\s*([^\d\s][^\d]*[23]?)$/u.exec(plain(text));
  return found ? { n: Number(found[1].replace(/\s/g, '').replace(',', '.')), unit: found[2].trim() } : null;
}
/** "220-240 В", "от 220 до 240 В": two numbers in order and one unit. A minus sign is not read as a range. */
function between(text) {
  const found = /^(?:от |from )?(\d+(?:[.,]\d+)?)\s*(?:-|\u2013|\u2014|\.{2,3}|\u2026| до | to )\s*(\d+(?:[.,]\d+)?)\s*([^\d\s][^\d]*[23]?)$/u.exec(plain(text));
  const [from, to] = found ? [found[1], found[2]].map((x) => Number(x.replace(',', '.'))) : [1, 0];
  return found && from < to ? { from, to, unit: found[3].trim() } : null;
}
/** true: the numbers fit, false: they do not, null: cannot be told from the words. */
export function fits(asked, given) {
  const text = plain(asked), low = LOW.test(text), high = HIGH.test(text);
  const wanted = amount(text.slice(text.indexOf(':') + 1).replace(low ? LOW : high ? HIGH : /$^/, '').replace(/\(.*\)$/, '').trim()), have = amount(given);
  const range = low || high || !have ? null : between(text.slice(text.indexOf(':') + 1).replace(/\(.*\)$/, '').trim());
  if (range && have) return range.unit === have.unit ? have.n >= range.from && have.n <= range.to : null;
  if (!wanted || !have || wanted.unit !== have.unit || (low && high)) return null;
  return low ? have.n >= wanted.n : high ? have.n <= wanted.n : have.n === wanted.n;
}
/**
 * One point with the answer: 'unknown' | 'meets' | 'differs' | 'check'. 'check': the supplier says it matches, but the
 * numbers do not fit - such a point is not counted as a match.
 */
export function pointState(asked, answer) {
  if (!answer) return 'unknown';
  if (!answer.meets) return 'differs';
  return fits(asked, answer.value) === false ? 'check' : 'meets';
}
export const answerTo = (params, asked) => (params ?? []).find((x) => x.asked === asked);
/** How many points are in each state, in the order of importance for the reader. */
export function tally(points, params) {
  const count = { meets: 0, differs: 0, check: 0, unknown: 0 };
  for (const { asked } of points) count[pointState(asked, answerTo(params, asked))] += 1;
  return count;
}
