import type { Observation, SpecLine, Warning } from './range';

// TAP-141: how far a source can be believed and how ready the specification is. Both stand apart from the quality of the data: a form
// filled in to the last field says nothing about whether the price in it is true. The rules for people: docs/research/METHOD.md.
export interface Part { code: string; points: number; most: number; have: number; of: number }
export interface Score { score: number; level: 'high' | 'medium' | 'low'; parts: Part[] }
export const part = (code: string, most: number, have: number, of: number): Part => ({ code, most, have, of, points: of ? Math.round((most * Math.min(have, of)) / of) : 0 });
export const summed = (parts: Part[]) => parts.reduce((sum, x) => sum + x.points, 0);

/** `now`: the prices of today that are counted; `sources`: how many different suppliers they come from. */
export function trustOf(now: Observation[], sources: number, today: string, freshDays: number): Score {
  const n = now.length, some = (of: (x: Observation) => unknown) => now.filter(of).length;
  const papers = some((x) => x.doc), known = some((x) => x.party);
  const parts = [part('document', 35, papers, n), part('checked', 15, some((x) => x.checked), n), part('party', 20, known, n),
    part('valid', 10, some((x) => (x.validUntil ? x.validUntil >= today : Date.parse(today) - Date.parse(x.date) <= freshDays * 86400_000)), n), part('independent', 20, n ? sources : 0, n)];
  const score = summed(parts);
  // Without a paper the origin rests on somebody's word; without a supplier the company knows it is never "high".
  return { score, parts, level: score >= 75 && papers * 5 >= n * 4 && known > 0 && sources >= 3 ? 'high' : score >= 45 && papers > 0 ? 'medium' : 'low' };
}

export function readinessOf(need: { purpose?: string; neededBy?: string; place?: string }, lines: SpecLine[], states: string[], warnings: Warning[]): Score {
  const must = lines.map((x, i) => ({ x, state: states[i] })).filter(({ x }) => x.must), filled = must.filter(({ x }) => x.value).length, sure = must.filter(({ state }) => state !== 'unverified').length;
  const wrong = new Set(warnings.filter((w) => w.code === 'conflict').map((w) => (w as { line: number }).line)).size, missing = warnings.filter((w) => w.code === 'missing').length;
  const parts = [part('filled', 35, filled, must.length + missing), part('confirmed', 30, sure, must.length), part('agreed', 15, lines.length - wrong, lines.length), part('need', 20, [need.purpose, need.neededBy, need.place].filter(Boolean).length, 3)];
  const score = summed(parts);
  return { score, parts, level: must.length && sure === must.length && !wrong && !missing && score >= 90 ? 'high' : must.length && !wrong && score >= 45 ? 'medium' : 'low' };
}