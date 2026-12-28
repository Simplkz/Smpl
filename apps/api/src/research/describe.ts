// TAP-154: characteristics proposed from the buyer's own words, each with the words it was read from. Plain rules, no model.
// Nothing is saved and nothing is chosen here: a person adds a proposal, and a filled line is only replaced by a press of its own.
import { compare, type Hit, only, plain, propertyOf, READ_IN, readPoint } from './fit';
import { type Template, templates } from './specification';

export interface Line { name: string; value: string; unit?: string }
/** new: no such line; empty: the line has no value; same: already said; other: the line says something else. */
export interface Proposal { name: { ru: string; kk: string; en: string }; value: string; unit?: string; from: string; state: 'new' | 'empty' | 'same' | 'other'; at?: number; now?: string }

const squeeze = (text: string) => text.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const names = (x: Template) => [x.ru, x.kk, x.en].map(plain);
const unitKey = (text: string) => plain(text).replaceAll('²', '2');
/** Only what is said in words: a mark of a cable is not turned into a material. */
function material(text: string): Hit | null {
  const low = plain(text);
  const say = (look: RegExp, value: string) => [...low.matchAll(look)].map((x): Hit => ({ value, at: x.index, length: x[0].length }));
  return only([...say(/(?<!\p{L})(?:медь|медн\p{L}*|copper)/gu, 'медь'), ...say(/(?<!\p{L})(?:алюмини\p{L}*|alumin\p{L}*)/gu, 'алюминий')]);
}
/** "2,5 мм²" under a line measured in мм² is the value 2,5 and its unit; any other unit stays with the value. */
function apart(value: string, unit?: string): { value: string; unit?: string } {
  if (!unit || !unitKey(value).endsWith(unitKey(unit))) return { value };
  const rest = value.slice(0, value.length - unit.length);
  return /\d\s*$/.test(rest) ? { value: rest.trim(), unit } : { value };
}

export function readDescription(category: string, source: string, lines: Line[]): Proposal[] {
  const known = templates[category] ?? [], text = squeeze(source);
  const read = known.map((x): Hit | null => {
    const property = propertyOf(category, x.ru);
    return !property ? null : property === 'material' ? material(text) : readPoint(category, property, text);
  });
  const found: Array<Omit<Proposal, 'state' | 'at' | 'now'>> = [], taken = new Set<string>();
  const add = (name: Proposal['name'], x: { value: string; unit?: string }, from: string) => {
    if (taken.has(plain(name.ru))) return;
    taken.add(plain(name.ru));
    found.push({ name, ...x, from });
  };
  // "Name: value", as in a data sheet: works for every section.
  for (const part of source.split(/[\n;]/).map(squeeze)) {
    const x = /^([^:=]{2,80}?) ?[:=] ?(?!\/\/)(.{1,200})$/u.exec(part);
    if (!x || !/\p{L}/u.test(x[1])) continue;
    const row = known.find((y) => names(y).includes(plain(x[1]))), start = text.indexOf(part);
    // "Сечение: 3×2,5" is read below as two characteristics of the section.
    if (!row && read.some((y) => y && y.at >= start && y.at < start + part.length)) continue;
    add(row ? { ru: row.ru, kk: row.kk, en: row.en } : { ru: x[1], kk: x[1], en: x[1] }, apart(x[2], row?.unit), part);
  }
  read.forEach((x, i) => {
    const row = known[i], unit = row.unit ?? READ_IN[propertyOf(category, row.ru) ?? ''];
    if (x) add({ ru: row.ru, kk: row.kk, en: row.en }, { value: x.value, ...(unit ? { unit } : {}) }, text.slice(x.at, x.at + x.length).trim());
  });
  return found.map((x): Proposal => {
    const mine = lines.map((y, i) => ({ ...y, at: i + 1 })).filter((y) => names(x.name).includes(plain(y.name)));
    const line = mine.find((y) => y.value) ?? mine[0];
    if (!line) return { ...x, state: 'new' };
    if (!line.value) return { ...x, state: 'empty', at: line.at };
    const same = compare(line.value, line.unit, x.value, x.unit, null) === 'meets';
    return { ...x, state: same ? 'same' : 'other', at: line.at, now: `${line.value}${line.unit ? ` ${line.unit}` : ''}` };
  });
}
