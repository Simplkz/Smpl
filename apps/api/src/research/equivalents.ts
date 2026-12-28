// TAP-115: equivalents inside a research, point by point against the draft specification. The buyer enters what a data sheet or a
// price list says; nothing is guessed: a point without an answer is "not stated" and never counts as a match, no equivalent is
// called the best. The comparison of numbers is the one of apps/rfq-web/specs.js; test/research.mjs keeps the two the same.
export interface EquivalentAnswer { line: number; meets: boolean; value?: string; /** the point does not concern this equivalent */ na?: true }
export interface Equivalent { name: string; source?: string; checkedOn?: string; answers: EquivalentAnswer[] }
/** What the points say together. 'full' only when every mandatory one is met by a named and dated source. */
export type Verdict = 'full' | 'no' | 'unconfirmed';
/** 'unasked': the specification has no value for this line, so there is nothing to compare with. */
export type PointState = 'meets' | 'differs' | 'check' | 'unknown' | 'unasked' | 'na';

export const MAX_EQUIVALENTS = 10;

const plain = (text: string) => text.toLowerCase().replaceAll('ё', 'е').replaceAll('²', '2').replaceAll('³', '3').replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
const LOW = /не менее|не ниже|кемінде|at least|minimum|мин\.|>=|≥/, HIGH = /не более|не выше|аспайтын|at most|up to|maximum|макс\.|<=|≤/;
/** One number with a unit and nothing else. Anything less plain is left to people. */
function amount(text: string) {
  const found = /^(\d+(?:[ \u00a0]\d{3})*(?:[.,]\d+)?)\s*([^\d\s][^\d]*[23]?)$/u.exec(plain(text));
  return found ? { n: Number(found[1].replace(/\s/g, '').replace(',', '.')), unit: found[2].trim() } : null;
}
/** "220-240 В", "от 220 до 240 В": two numbers in order and one unit. A minus sign is not read as a range. */
function between(text: string) {
  const found = /^(?:от |from )?(\d+(?:[.,]\d+)?)\s*(?:-|\u2013|\u2014|\.{2,3}|\u2026| до | to )\s*(\d+(?:[.,]\d+)?)\s*([^\d\s][^\d]*[23]?)$/u.exec(plain(text));
  const [from, to] = found ? [found[1], found[2]].map((x) => Number(x.replace(',', '.'))) : [1, 0];
  return found && from < to ? { from, to, unit: found[3].trim() } : null;
}
/** true: the numbers fit, false: they do not, null: cannot be told from the words. */
export function fits(asked: string, given: string): boolean | null {
  const text = plain(asked), low = LOW.test(text), high = HIGH.test(text);
  const wanted = amount(text.slice(text.indexOf(':') + 1).replace(low ? LOW : high ? HIGH : /$^/, '').replace(/\(.*\)$/, '').trim()), have = amount(given);
  const range = low || high || !have ? null : between(text.slice(text.indexOf(':') + 1).replace(/\(.*\)$/, '').trim());
  if (range && have) return range.unit === have.unit ? have.n >= range.from && have.n <= range.to : null;
  if (!wanted || !have || wanted.unit !== have.unit || (low && high)) return null;
  return low ? have.n >= wanted.n : high ? have.n <= wanted.n : have.n === wanted.n;
}

/** The state of every line of the specification for every equivalent, in the order of the lines. */
export function compareEquivalents(lines: Array<{ value: string; unit?: string }>, equivalents: Equivalent[] = []): PointState[][] {
  return equivalents.map(({ answers }) => lines.map((line, i): PointState => {
    if (!line.value) return 'unasked';
    const answer = answers.find((x) => x.line === i + 1);
    if (!answer) return 'unknown';
    if (answer.na) return 'na';
    if (!answer.meets) return 'differs';
    // The unit stands in its own field, so a bare number of the equivalent is taken in the same unit.
    const given = answer.value && line.unit && /^[\d\s.,]+$/.test(answer.value) ? `${answer.value.trim()} ${line.unit}` : (answer.value ?? '');
    return fits(`: ${line.value}${line.unit ? ` ${line.unit}` : ''}`, given) === false ? 'check' : 'meets';
  }));
}

/** One mandatory point that is not confirmed is enough: there is no overall match. "Not applicable" to a mandatory point is not a confirmation. */
export function equivalentVerdicts(lines: Array<{ must: boolean }>, equivalents: Equivalent[], states: PointState[][]): Verdict[] {
  return equivalents.map((x, n) => {
    const must = states[n].filter((_, i) => lines[i].must);
    if (must.includes('differs')) return 'no';
    return must.length > 0 && must.every((state) => state === 'meets') && Boolean(x.source && x.checkedOn) ? 'full' : 'unconfirmed';
  });
}
