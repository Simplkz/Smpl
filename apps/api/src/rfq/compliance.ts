// TAP-189: do the offered goods meet what the request asks for. Plain rules over the answers of the supplier, no model. The reading of the
// points is the one of the page (apps/rfq-web/specs.js); a test keeps the two alike. Described in docs/adr/0025-procurement-intelligence.md.
export interface Answer { asked: string; meets: boolean; value?: string | null }
/** 'ask': the buyer has marked the point as one to be clarified; it never shuts an offer out by itself. */
export interface Point { no: number; asked: string; name: string; weight: 'must' | 'wish' | 'ask' }
/** 'said': the goods are offered as they were asked for, and this very point is confirmed by nobody. */
export type PointState = 'meets' | 'differs' | 'check' | 'unknown' | 'said';
export interface PointFit { no: number; name: string; weight: Point['weight']; given: string | null; state: PointState; /** the requirement was changed in a trial count */ changed?: true }
/** Green, yellow, red, grey. */
export type Colour = 'ok' | 'ask' | 'no' | 'none';
export type FitKind = 'exact' | 'equivalent' | 'potential' | 'unfit';
export interface LineFit { lineNo: number; supplierNo: number; state: Colour; kind: FitKind; document: string | null; points: PointFit[]; goods?: Goods; deviation?: string }
/** What exactly is offered, in the words of the supplier (TAP-190). */
export interface Goods { maker?: string; model?: string; article?: string }
/** A trial change of one point: another value, or null when it is not mandatory any more. */
export interface PointChange { lineNo: number; no: number; value: string | null }

const MOST = 30, LONG = 300;
const WISH = /\s*\((?:желательно|қалаулы|desirable)\)$/iu, MUST = /\s*\((?:обязательно|міндетті|mandatory)\)$/iu, ASK = /\s*\((?:уточнить|нақтылау керек|to be clarified)\)$/iu;
export function specPoints(text: string | null | undefined): Point[] {
  const found = new Map<string, Point>();
  for (const whole of String(text ?? '').split(/[;\n\r]+/).map((x) => x.trim()).filter((x) => /[\p{L}\p{N}]/u.test(x))) {
    const asked = whole.slice(0, LONG).trim();
    if (!found.has(asked)) found.set(asked, { no: found.size + 1, asked, name: asked.replace(WISH, '').replace(MUST, '').replace(ASK, '') || asked, weight: WISH.test(whole) ? 'wish' : ASK.test(whole) ? 'ask' : 'must' });
  }
  return [...found.values()].slice(0, MOST);
}

const plain = (text: string) => text.toLowerCase().replaceAll('ё', 'е').replaceAll('²', '2').replaceAll('³', '3').replace(/\s+/g, ' ').replace(/[.\s]+$/, '').trim();
const LOW = /не менее|не ниже|кемінде|at least|minimum|мин\.|>=|≥/, HIGH = /не более|не выше|аспайтын|at most|up to|maximum|макс\.|<=|≤/;
const toNumber = (text: string) => Number(text.replace(/\s/g, '').replace(',', '.'));
function amount(text: string) {
  const found = /^(\d+(?:[ \u00a0]\d{3})*(?:[.,]\d+)?)\s*([^\d\s][^\d]*[23]?)$/u.exec(plain(text));
  return found ? { n: toNumber(found[1]), unit: found[2].trim() } : null;
}
function between(text: string) {
  const found = /^(?:от |from )?(\d+(?:[.,]\d+)?)\s*(?:-|\u2013|\u2014|\.{2,3}|\u2026| до | to )\s*(\d+(?:[.,]\d+)?)\s*([^\d\s][^\d]*[23]?)$/u.exec(plain(text));
  if (!found) return null;
  const from = toNumber(found[1]), to = toNumber(found[2]);
  return from < to ? { from, to, unit: found[3].trim() } : null;
}
const after = (text: string) => text.slice(text.indexOf(':') + 1).trim();
/** true: the numbers fit, false: they do not, null: cannot be told from the words. */
export function fits(asked: string, given: string | null | undefined): boolean | null {
  const text = plain(asked), low = LOW.test(text), high = HIGH.test(text);
  const wanted = amount(after(text).replace(low ? LOW : high ? HIGH : /$^/, '').replace(/\(.*\)$/, '').trim()), have = amount(given ?? '');
  const range = low || high || !have ? null : between(after(text).replace(/\(.*\)$/, '').trim());
  if (range && have) return range.unit === have.unit ? have.n >= range.from && have.n <= range.to : null;
  if (!wanted || !have || wanted.unit !== have.unit || (low && high)) return null;
  return low ? have.n >= wanted.n : high ? have.n <= wanted.n : have.n === wanted.n;
}

interface Offered { analog: boolean; analogParams?: Answer[] | null; analogDocument?: string | null; goods?: Goods | null; deviation?: string | null }
/**
 * One line of one offer. A mandatory point that differs makes the goods unfit, whatever they cost. Goods offered "as asked" are the word of
 * the supplier: grey, never green; with a difference that the supplier has named itself they are a question to it. An equivalent is confirmed only when every mandatory point is answered and a document is named.
 */
export function lineFit(lineNo: number, supplierNo: number, specs: string | null | undefined, x: Offered, changes: PointChange[] = []): LineFit {
  const points = specPoints(specs).map((p): PointFit => {
    const change = changes.find((c) => c.lineNo === lineNo && c.no === p.no), answer = x.analog ? (x.analogParams ?? []).find((a) => a.asked === p.asked) : undefined;
    const weight = change?.value === null ? 'wish' : p.weight, base = { no: p.no, weight, name: p.name, given: answer?.value ?? null, ...(change ? { changed: true as const } : {}) };
    if (change?.value) {
      // The word "matches" was said about the former value, so only the numbers count here.
      const name = p.name.includes(':') ? `${p.name.slice(0, p.name.indexOf(':'))}: ${change.value}` : change.value, given = x.analog ? (answer ? answer.value ?? (answer.meets ? after(p.name) : null) : null) : after(p.name);
      if (given === null) return { ...base, name, state: 'unknown' };
      const fit = fits(name, given);
      return { ...base, name, given, state: fit === null ? 'check' : fit ? 'meets' : 'differs' };
    }
    if (!x.analog) return { ...base, state: 'said' };
    return { ...base, state: !answer ? 'unknown' : !answer.meets ? 'differs' : fits(p.asked, answer.value) === false ? 'check' : 'meets' };
  });
  const must = points.filter((p) => p.weight === 'must'), open = points.some((p) => p.weight === 'ask' && p.state !== 'meets' && p.state !== 'said'), document = x.analogDocument || null;
  const state: Colour = must.some((p) => p.state === 'differs') ? 'no' : must.some((p) => p.state === 'check' || p.state === 'unknown') || (x.analog && open) || (!x.analog && x.deviation) ? 'ask' : !x.analog || !must.length ? 'none' : 'ok';
  return { lineNo, supplierNo, state, kind: state === 'no' ? 'unfit' : !x.analog && !x.deviation ? 'exact' : x.analog && state === 'ok' && document ? 'equivalent' : 'potential', document, points, ...(x.goods ? { goods: x.goods } : {}), ...(x.deviation ? { deviation: x.deviation } : {}) };
}
