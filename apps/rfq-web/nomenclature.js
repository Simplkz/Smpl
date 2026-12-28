// TAP-157: a list of goods is checked before a purchase: spelling, repeats, names that look alike, rows without what is needed.
// Pure functions: everything happens in the browser. Nothing is joined or removed here, a person decides.
import { columnsByHeader, headerWord, readQty, TOTAL, unitLookup } from './paste.js';

export const RULES = '2026-12-29';
export const MAX_LIST = 2000;
const tidy = (cell) => String(cell ?? '').replace(/[\s\u00a0\u202f\u200b\ufeff]+/g, ' ').trim();
const letters = (text) => text.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]/gu, '');
/** The rule of the server (history/goods.ts): the test keeps the two the same. */
export const spelling = (name) => name.toLowerCase().normalize('NFKC').replaceAll('ё', 'е').replace(/(\d)\s*[xх×*]\s*(?=\d)/g, '$1x').replace(/(\d),(?=\d)/g, '$1.').replace(/(^|[^\p{L}])(кв\.?\s*мм|мм2|mm2|мм)(?=$|[^\p{L}\p{N}])/gu, '$1 ').replace(/(\d)(мм2|mm2)(?=$|[^\p{L}\p{N}])/gu, '$1 ')
  .split(/[^\p{L}\p{N}.]+/u).map((x) => x.replace(/^\.+|\.+$/g, '')).filter(Boolean).sort().join(' ');
/** Only the way of writing: spaces, the sign between sizes, a stop at the end, the first letter. Words and numbers stay. */
export function tidyName(name) {
  const text = tidy(name).replace(/(\d) ?[xх×*] ?(?=\d)/giu, '$1×').replace(/ +([,;:])/g, '$1').replace(/[\s.,;:]+$/, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The headings of a list; the name alone is enough when it is one word: "Материал кровельный" is goods, "Материал" is a heading. */
function headOf(cells) {
  const name = cells.findIndex((x) => { const word = headerWord(x); return word && !word.includes(' ') && columnsByHeader([x, 'qty'])?.columns.name === 0; });
  return columnsByHeader(cells) ?? (name < 0 ? null : { columns: { name } });
}

/**
 * tables: rows of cells of a file. Returns { rows, missing, left }; a row keeps its number in the file.
 * state: 'ok' - nothing to ask; 'repeat' - the same goods written the same way; 'alike' - may be the same; 'check' - something is not clear.
 */
export function checkList(tables, units) {
  let table = null, head = null, start = 0;
  for (const rows of tables) for (let i = 0; i < Math.min(rows.length, 30) && !head; i += 1) { head = headOf(rows[i].map(tidy)); if (head) { table = rows; start = i + 1; } }
  if (!head) {
    table = tables.find((rows) => rows.some((row) => row.some(tidy)));
    // Without headings only a plain column of names is clear.
    if (!table || table.some((row) => row.filter(tidy).length > 1 || (row.some(tidy) && !tidy(row[0])))) return { rows: [], missing: true, left: 0 };
    head = { columns: { name: 0 } };
  }
  const unitOf = unitLookup(units), out = [], seen = new Map();
  let left = 0;
  table.forEach((cells, i) => {
    const filled = cells.map(tidy).filter(Boolean);
    if (i < start || !filled.length || TOTAL.test(filled[0])) return;
    if (out.length >= MAX_LIST) { left += 1; return; }
    const get = (kind) => (head.columns[kind] === undefined ? '' : tidy(cells[head.columns[kind]]));
    const source = get('name'), unitText = get('unit'), qtyText = get('qty'), unit = unitText ? unitOf(unitText) : undefined;
    const qty = qtyText ? readQty(qtyText, unit?.scale ?? 3) : '';
    const row = { n: i + 1, source, name: tidyName(source), brand: get('brand'), model: get('model'), unit: unit?.code ?? '', unitText, qty: qty ?? '', qtyText, state: 'ok', why: null, of: null };
    out.push(row);
    const wrong = !source ? 'name' : letters(source).length < 2 || !/\p{L}/u.test(source) ? 'letters' : source.length > 200 ? 'long' : unitText && !unit ? 'unit' : qty === null ? 'qty' : null;
    if (wrong) Object.assign(row, { state: 'check', why: wrong });
    if (['name', 'letters'].includes(wrong)) return;
    const key = spelling(source), same = seen.get(key) ?? [];
    // Makers or models that are both named and differ are different goods, whatever the names say.
    const differ = (x, field) => letters(x[field]) && letters(row[field]) && letters(x[field]) !== letters(row[field]);
    const near = same.filter((x) => !differ(x, 'brand') && !differ(x, 'model'));
    const exact = near.find((x) => ['brand', 'model'].every((f) => letters(x[f]) === letters(row[f])) && x.unit === row.unit);
    if (!wrong && near.length) {
      const twin = exact ?? near[0];
      const why = !exact ? (twin.unit !== row.unit ? 'units' : 'part') : twin.name.toLowerCase() === row.name.toLowerCase() ? 'same' : 'spelling';
      Object.assign(row, { state: why === 'same' ? 'repeat' : 'alike', why, of: twin.n });
    }
    if (row.state !== 'repeat') seen.set(key, [...same, row]);
  });
  return { rows: out, missing: false, left };
}
