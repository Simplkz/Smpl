// TAP-110: what the buyer asked for, point by point, and what the supplier of an equivalent answered. Pure functions.
// An unanswered point is "not stated" and never counts as a match; nothing here says that goods are interchangeable.

const MOST = 30, LONG = 300;

/** The points of a free text: parts between semicolons or lines. Each stays an exact piece of the text: the server checks it. */
export function specPoints(text) {
  const parts = String(text ?? '').split(/[;\n\r]+/).map((x) => x.trim().slice(0, LONG).trim()).filter((x) => /[\p{L}\p{N}]/u.test(x));
  return [...new Set(parts)].slice(0, MOST).map((asked) => ({ asked }));
}

const plain = (text) => String(text ?? '').toLowerCase().replaceAll('ё', 'е').replaceAll('²', '2').replaceAll('³', '3').replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
const LOW = /не менее|не ниже|кемінде|at least|minimum|мин\.|>=|≥/, HIGH = /не более|не выше|аспайтын|at most|up to|maximum|макс\.|<=|≤/;
/** One number with a unit and nothing else: "1,5 мм²", "220 В". Anything less plain is left to people. */
function amount(text) {
  const found = /^(\d+(?:[ \u00a0]\d{3})*(?:[.,]\d+)?)\s*([^\d\s][^\d]*[23]?)$/u.exec(plain(text));
  return found ? { n: Number(found[1].replace(/\s/g, '').replace(',', '.')), unit: found[2].trim() } : null;
}
/** true: the numbers fit, false: they do not, null: cannot be told from the words. */
export function fits(asked, given) {
  const text = plain(asked), low = LOW.test(text), high = HIGH.test(text);
  const wanted = amount(text.slice(text.indexOf(':') + 1).replace(low ? LOW : high ? HIGH : /$^/, '').replace(/\(.*\)$/, '').trim()), have = amount(given);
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
