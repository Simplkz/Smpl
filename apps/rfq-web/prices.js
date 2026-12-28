// TAP-104: prices from a spreadsheet for a research. Pure text work, no page and no network: what is not understood is
// left out and named by its row, never guessed.
const KNOWN = {
  source: ['источник', 'поставщик', 'дереккөз', 'жеткізуші', 'source', 'supplier'],
  date: ['дата', 'күні', 'date'],
  price: ['цена', 'баға', 'price'],
  qty: ['количество', 'кол-во', 'за количество', 'саны', 'қандай санға', 'quantity', 'qty', 'per'],
  unit: ['единица', 'ед', 'бірлік', 'unit'],
  kind: ['вид', 'түрі', 'kind', 'type'],
  vat: ['ндс', 'ққс', 'vat'],
  delivery: ['доставка', 'жеткізу', 'delivery'],
  match: ['соответствие', 'сәйкестігі', 'match'],
  note: ['примечание', 'ескертпе', 'note'],
};
export const COLUMNS = Object.keys(KNOWN);
const WORDS = {
  kind: { offer: ['предложение', 'кп', 'ұсыныс', 'offer'], contract: ['договор', 'шарт', 'contract'], catalog: ['прайс', 'каталог', 'catalog', 'price list'],
    own: ['закупка', 'своя', 'өз', 'own'], plan: ['план', 'жоспар', 'plan'] },
  vat: { excluded: ['без', 'не включ', 'қосылмаған', 'нет', 'жоқ', 'no', 'excluded', 'without'], included: ['включ', 'с ндс', 'да', 'қосылған', 'иә', 'yes', 'included', 'with'] },
  delivery: { excluded: ['без', 'не включ', 'қосылмаған', 'нет', 'жоқ', 'самовывоз', 'no', 'excluded', 'without'], included: ['включ', 'с доставкой', 'да', 'қосылған', 'иә', 'yes', 'included', 'with'] },
  match: { analog: ['аналог', 'analog', 'equivalent'], same: ['тот же', 'точн', 'дәл', 'same', 'exact'] },
};
const plain = (text) => String(text ?? '').toLowerCase().replaceAll('ё', 'е').replace(/[.\s]+/g, ' ').trim();

/** Cells of one table: tabs from a spreadsheet, or ";" from a CSV file; quotes may hold a separator and a new line. `comma`: an English Excel saves CSV with commas. */
export function splitTable(text, comma = false) {
  const source = text.replace(/^\ufeff/, '');
  const separator = source.includes('\t') ? '\t' : comma && !source.includes(';') ? ',' : ';';
  const rows = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === separator) { rows.at(-1).push(cell.trim()); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell.trim()); cell = ''; rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  rows.at(-1).push(cell.trim());
  return rows;
}
export function readDate(text) {
  const found = /^(\d{4})-(\d{2})-(\d{2})/.exec(text) ?? (/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(text)?.map((x, i, all) => [x, all[3], all[2], all[1]][i]));
  if (!found) return null;
  const value = [found[1], found[2].padStart(2, '0'), found[3].padStart(2, '0')].join('-');
  const at = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value ? null : value;
}
const decimal = (text) => { const x = String(text ?? '').replace(/[\s\u00a0]/g, '').replace(/(₸|тг\.?|тенге|теңге|kzt)$/i, '').replace(',', '.'); return /^\d+(\.\d+)?$/.test(x) ? x : null; };
export function readMinor(text) {
  const x = decimal(text);
  if (!x || !/^\d{1,13}(\.\d{1,2})?$/.test(x) || !/[1-9]/.test(x)) return null;
  const [whole, part = ''] = x.split('.');
  return (BigInt(whole) * 100n + BigInt((part + '00').slice(0, 2))).toString();
}
export function readQty(text) {
  const x = decimal(text);
  return x && /^\d{1,12}(\.\d{1,3})?$/.test(x) && /[1-9]/.test(x) ? x : null;
}
/** undefined - the cell is empty; null - there is something, but not one of the known words. */
export function word(name, text) {
  const value = plain(text);
  if (!value) return undefined;
  if (/^(неизвестно|белгісіз|unknown|\?|-)$/.test(value) && name !== 'kind') return 'unknown';
  for (const [code, words] of Object.entries(WORDS[name])) if (words.some((x) => ` ${value}`.includes(` ${x}`))) return code;
  return null;
}

/**
 * The columns are found by their headings; without a heading they stand in the order of COLUMNS. `usual` holds what to take
 * where a column is missing or a cell is empty: {kind, unit, vat, delivery, match}. `today` closes the future.
 */
export function parsePrices(text, units, usual, today) {
  const table = splitTable(text);
  const at = {};
  const head = table.findIndex((row) => row.some(Boolean));
  if (head < 0) return { rows: [], bad: [] };
  const titles = table[head].map(plain);
  for (const [name, words] of Object.entries(KNOWN)) {
    const found = titles.findIndex((title, i) => !Object.values(at).includes(i) && words.some((x) => title === x || title.startsWith(`${x} `) || title.startsWith(`${x},`)));
    if (found >= 0) at[name] = found;
  }
  const headed = at.price !== undefined && at.source !== undefined;
  if (!headed) COLUMNS.forEach((name, i) => { at[name] = i; });
  const rows = [], bad = [];
  table.forEach((cells, i) => {
    if (i < head || (headed && i === head) || !cells.some(Boolean)) return;
    const get = (name) => (at[name] === undefined ? '' : cells[at[name]] ?? '');
    const unitText = plain(get('unit'));
    const row = {
      kind: word('kind', get('kind')) ?? (plain(get('kind')) ? null : usual.kind), source: get('source').replace(/\s+/g, ' ').slice(0, 300), date: readDate(get('date')), priceMinor: readMinor(get('price')),
      qty: get('qty') ? readQty(get('qty')) : '1',
      unit: unitText ? units.find((u) => [u.code, ...Object.values(u.name)].some((x) => plain(x) === unitText))?.code ?? null : usual.unit,
      vat: word('vat', get('vat')), delivery: word('delivery', get('delivery')), match: word('match', get('match')),
    };
    for (const name of ['vat', 'delivery', 'match']) if (row[name] === undefined) row[name] = usual[name];
    if (get('note')) row.note = get('note').slice(0, 500);
    if (Object.values(row).includes(null) || row.source.length < 2 || row.date > today) bad.push(i + 1); else rows.push(row);
  });
  return { rows, bad };
}
