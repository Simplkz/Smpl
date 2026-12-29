// TAP-076: a list copied from Excel, Google Sheets or Word becomes the lines of a request. Pure functions without the
// page: everything happens in the browser, nothing is sent. What is not clear is never guessed: the quantity or the
// unit stays empty with the original text beside it (qtyNote, unitNote), and the buyer decides.

const HEADERS = [
  ['number', /^(№|n|no|#|номер|(№ )?(п ?п|р ?с)|(№ )?п п \d*|рет саны)$/],
  ['qty', /^(кол во|колво|количество|к во|кол|саны|мөлшері|qty|quantity|amount)( |$)/],
  ['unit', /^(ед|единица|единицы|өлшем|өлш|unit|units|uom)( |$)/],
  ['brand', /^(бренд|производитель|торговая марка|изготовитель|өндіруші|brand|manufacturer|maker)( |$)/],
  ['model', /^(модель|артикул|марка|код товара|үлгі|үлгісі|model|sku|part number|article)( |$)/],
  ['specs', /^(характеристик|характеристика|характеристики|технические|описание|примечани|примечание|комментарий|гост|размер|сипаттама|сипаттамасы|сипаттамалары|ескерту|specs|specification|specifications|description|note|notes|comment)( |$)/],
  ['name', /^(наименование|название|товар|товары|позиция|номенклатура|продукция|материал|материалы|атауы|тауар|тауардың атауы|name|item|product|material)( |$)/],
];
// How units are written in real lists. Spaces, dots and slashes are dropped before the lookup.
const UNITS = {
  pcs: ['шт', 'штука', 'штук', 'штуки', 'дана', 'pc', 'pcs', 'piece', 'pieces', 'ea'],
  m: ['м', 'метр', 'метра', 'метров', 'пм', 'мп', 'погм', 'погметр', 'мпог', 'm', 'meter', 'metre', 'meters', 'metres'],
  m2: ['м2', 'м²', 'квм', 'мкв', 'квметр', 'm2', 'm²', 'sqm', 'шм'],
  kg: ['кг', 'килограмм', 'килограммов', 'kg'],
  t: ['т', 'тн', 'тонна', 'тонны', 'тонн', 't', 'ton', 'tons', 'tonne', 'tonnes'],
  m3: ['м3', 'м³', 'кубм', 'мкуб', 'куб', 'куба', 'кубов', 'кубометр', 'кубометра', 'кубометров', 'текшем', 'текшеметр', 'm3', 'm³', 'cbm'],
  l: ['л', 'литр', 'литра', 'литров', 'l', 'liter', 'liters', 'litre', 'litres'],
  pack: ['уп', 'упак', 'упаковка', 'упаковки', 'упаковок', 'пачка', 'пачек', 'пач', 'қаптама', 'қап', 'pack', 'packs'],
  hour: ['ч', 'час', 'часа', 'часов', 'сағ', 'сағат', 'h', 'hour', 'hours'],
  job: ['услуга', 'услуги', 'услуг', 'усл', 'қызмет', 'job', 'service'],
};
/** "Домкрат 10 т", "Канистра 20 л": behind the name these are as often what the goods are as how much of them is needed. */
export const SIZES = new Set(['t', 'm3', 'l']);
export const TOTAL = /^(итого|всего|барлығы|жиыны|total|subtotal)(?![\p{L}])/iu;
const LIMIT = { name: 200, brand: 100, model: 100, specs: 1000 };

const clean = (cell) => String(cell ?? '').replace(/[\s\u00a0\u202f\u200b\ufeff]+/g, ' ').trim();
export const headerWord = (cell) => clean(cell).toLowerCase().replace(/[^\p{L}№#]+/gu, ' ').trim();
const unitWord = (cell) => clean(cell).toLowerCase().replace(/[\s.\/-]+/g, '');

/** How a unit is written in a list to the unit of the reference; undefined - not known. */
export function unitLookup(units) {
  const known = new Map();
  for (const unit of units) {
    for (const word of [unit.code, ...Object.values(unit.name ?? {}), ...(UNITS[unit.code] ?? [])]) known.set(unitWord(word), unit);
  }
  return (cell) => known.get(unitWord(cell));
}

/** Rows of cells. Excel puts a cell in quotes when it holds a line break, a tab or a quote. */
export function splitCells(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  const separator = source.includes('\t') ? '\t' : source.includes(';') && source.split('\n').filter((x) => x.trim()).every((x) => x.includes(';')) ? ';' : '\t';
  const rows = [[]];
  let i = 0;
  while (i <= source.length) {
    let cell = null;
    if (source[i] === '"') {
      const quoted = /^"((?:[^"]|"")*)"(?=[\t;\n]|$)/.exec(source.slice(i));
      const after = quoted ? source[i + quoted[0].length] : null;
      if (quoted && (after === undefined || after === '\n' || after === separator)) { cell = quoted[1].replaceAll('""', '"'); i += quoted[0].length; }
    }
    if (cell === null) {
      let end = i;
      while (end < source.length && source[end] !== separator && source[end] !== '\n') end += 1;
      cell = source.slice(i, end);
      i = end;
    }
    rows.at(-1).push(clean(cell));
    if (i >= source.length) break;
    if (source[i] === '\n') rows.push([]);
    i += 1;
  }
  return rows.filter((row) => row.some(Boolean));
}

/** A number as people write it: "1 500", "12,5", "40,00". "1,500" may be 1.5 or 1500, so it is not read. */
export function readQty(cell, scale = 3) {
  const text = clean(cell).replace(/(\d) (?=\d{3}(?!\d))/g, '$1');
  const match = /^(\d{1,11})(?:[.,](\d+))?$/.exec(text);
  if (!match) return null;
  const [, whole, part = ''] = match;
  if (part.length === 3 && whole.length <= 3 && whole !== '0') return null;
  const fraction = part.replace(/0+$/, '');
  if (fraction.length > scale || !/[1-9]/.test(whole + fraction)) return null;
  return whole.replace(/^0+(?=\d)/, '') + (fraction ? `.${fraction}` : '');
}
const isNumber = (cell) => /^\d[\d ]*([.,]\d+)?$/.test(cell);
const WITH_UNIT = /^([\d ]+(?:[.,]\d+)?) ?([^\d\s].*)$/; // "500 м" in one cell

// TAP-128: a line written by hand - "Кабель ВВГнг-LS 3×2,5 500 м", "10 шт перчаток", "Перчатки - 200". The unit must be known:
// "Светильник 36 Вт" has no quantity. A number that can be read two ways ("Труба 20 300 м") is left to the buyer.
const AMOUNT = '(\\d{1,3}(?: \\d{3})+|\\d+(?:[.,]\\d+)?)';
const LAST = new RegExp(`^(.*?\\S)(\\s*[;:\\u2013\\u2014]\\s*|\\s+-\\s+|,\\s+|\\s+)${AMOUNT}\\s*(\\p{L}+(?:[.\\s/]{1,2}\\p{L}+)?[²2³3]?)\\.?$`, 'u');
const FIRST = new RegExp(`^${AMOUNT}\\s*(куб\\.?\\s?м|\\p{L}+[²2³3]?)\\.?\\s+(.{3,})$`, 'u');
const BARE = new RegExp(`^(.*?\\p{L}.*?)(?:\\s+[-\\u2013\\u2014]\\s*|\\s*:\\s*)${AMOUNT}$`, 'u');
function handLine(source, unitOf) {
  const text = source.replace(/^(?:\d{1,2}[.)]|[-•*·])\s+/, '');
  const last = LAST.exec(text);
  if (last && SIZES.has(unitOf(last[4])?.code) && !last[2].trim()) return { name: text, qty: last[3], unit: last[4], unsure: true };
  if (last && unitOf(last[4])) return { name: last[1], qty: last[3], unit: last[4], unsure: last[3].includes(' ') && !last[2].trim() };
  const first = FIRST.exec(text);
  if (first && unitOf(first[2])) return { name: first[3], qty: first[1], unit: first[2] };
  const bare = BARE.exec(text);
  return bare ? { name: bare[1], qty: bare[2], unit: '' } : { name: text, qty: '', unit: '' };
}
/** "кабель 500 м, автомат 40 шт" in one line: parted only when every part has its own quantity. */
function oneLine(source, unitOf) {
  const text = String(source ?? '').trim();
  if (/[\t\n]/.test(text)) return source;
  const parts = text.split(/;\s*|,\s+/).map(clean).filter(Boolean);
  return parts.length > 1 && parts.every((x) => { const line = handLine(x, unitOf); return line.qty && line.unit && !line.unsure; }) ? parts.join('\n') : source;
}

export function columnsByHeader(row) {
  const columns = {};
  const extra = [];
  const ignored = [];
  row.forEach((cell, i) => {
    const word = headerWord(cell);
    const kind = word && HEADERS.find(([, pattern]) => pattern.test(word))?.[0];
    // A standard or a size means nothing without its word: "ГОСТ 31996-2012".
    if (kind === 'specs') extra.push({ i, label: /^(гост|размер)/.test(word) ? cell : '' });
    else if (kind && kind !== 'number' && columns[kind] === undefined) columns[kind] = i;
    else if (word && kind !== 'number') ignored.push(cell);
  });
  // "Описание" alone is the name of the goods, not a specification of nothing.
  if (columns.name === undefined && extra.length) columns.name = extra.shift().i;
  return columns.name !== undefined && Object.keys(columns).length + extra.length > 1 ? { columns, extra, ignored } : null;
}

function columnsByContent(rows, unitOf) {
  const width = Math.max(...rows.map((row) => row.length));
  const cells = (i) => rows.map((row) => row[i] ?? '').filter(Boolean);
  const most = (i, test) => { const list = cells(i); return list.length > 0 && list.filter(test).length * 2 > list.length; };
  const all = [...Array(width).keys()].filter((i) => cells(i).length);
  const units = all.filter((i) => most(i, (cell) => unitOf(cell)));
  let numbers = all.filter((i) => most(i, (cell) => isNumber(cell) || unitOf(WITH_UNIT.exec(cell)?.[2] ?? '')));
  // The first column that counts 1, 2, 3 is the number of the line.
  const first = cells(all[0]);
  const counts = numbers[0] === all[0] && first.every((cell, i) => cell === String(i + 1)) && (numbers.length > 1 || first.length > 2);
  if (counts) numbers = numbers.slice(1);
  const texts = all.filter((i) => !units.includes(i) && !numbers.includes(i) && !(counts && i === all[0]));
  const size = (i) => cells(i).reduce((sum, cell) => sum + cell.length, 0);
  const name = [...texts].sort((a, b) => size(b) - size(a))[0];
  if (name === undefined) return null;
  const unit = units[0];
  const near = unit === undefined ? undefined : [unit - 1, unit + 1].find((i) => numbers.includes(i));
  return { columns: { name, unit, qty: near ?? numbers.find((i) => i > name) ?? numbers[0] }, extra: texts.filter((i) => i !== name).map((i) => ({ i, label: '' })) };
}

/**
 * Text from the clipboard to lines of a request.
 * units: [{ code, scale, name: { ru, kk, en } }] from the reference of the server.
 * Returns { items, skipped, ignored, noUnit }: skipped rows (headings, totals) and columns not taken are named to the buyer.
 */
export function parseItems(text, units) {
  const unitOf = unitLookup(units);
  let rows = splitCells(oneLine(text, unitOf));
  const result = { items: [], skipped: [], ignored: [], noUnit: false };
  if (!rows.length) return result;

  let columns = null;
  let extra = [];
  for (let i = 0; i < Math.min(rows.length, 10) && !columns; i += 1) {
    const found = columnsByHeader(rows[i]);
    if (!found) continue;
    result.skipped.push(...rows.slice(0, i).map((row) => row.filter(Boolean).join(' ')));
    ({ columns, extra, ignored: result.ignored } = found);
    rows = rows.slice(i + 1);
  }
  if (!columns) {
    const found = columnsByContent(rows, unitOf);
    if (!found) { result.skipped = rows.map((row) => row.filter(Boolean).join(' ')); return result; }
    ({ columns, extra } = found);
  }
  const cell = (row, kind) => (columns[kind] === undefined ? '' : row[columns[kind]] ?? '');
  const wide = columns.qty !== undefined || columns.unit !== undefined;
  const byHand = !wide && !extra.length && columns.brand === undefined && columns.model === undefined;

  for (const row of rows) {
    const filled = row.filter(Boolean);
    let name = cell(row, 'name');
    // A heading of a section, a total, the row "1 2 3 4" under the header of a form.
    if (!name || filled.some((value) => TOTAL.test(value)) || (wide && filled.length === 1) || (filled.length > 2 && filled.every((value, i) => value === String(i + 1)))) {
      result.skipped.push(filled.join(' '));
      continue;
    }
    let qtyText = cell(row, 'qty');
    let unitText = cell(row, 'unit');
    let unsure = false;
    if (byHand) ({ name, qty: qtyText, unit: unitText, unsure = false } = handLine(name, unitOf));
    const both = WITH_UNIT.exec(qtyText);
    if (both && (!unitText || unitOf(both[2]) === unitOf(unitText))) { qtyText = both[1].trim(); unitText ||= both[2]; }
    const unit = unitText ? unitOf(unitText) : undefined;
    const qty = unsure ? null : readQty(qtyText, unit?.scale ?? 3);
    if (!unitText) result.noUnit = true;
    const item = { name, qty: qty ?? '', unit: unit?.code ?? (unitText ? '' : units.find((x) => x.code === 'pcs')?.code ?? units[0].code), analogsAllowed: true };
    if (qty === null) item.qtyNote = qtyText;
    if (unitText && !unit) item.unitNote = unitText;
    const specs = extra.map(({ i, label }) => (row[i] && label && !row[i].toLowerCase().startsWith(label.toLowerCase()) ? `${label} ${row[i]}` : row[i] ?? ''));
    for (const kind of ['brand', 'model']) {
      const value = cell(row, kind);
      if (value.length > LIMIT[kind]) specs.push(value); else if (value) item[kind] = value;
    }
    if (name.length > LIMIT.name) {
      const cut = name.lastIndexOf(' ', LIMIT.name);
      const at = cut > 0 ? cut : LIMIT.name;
      specs.unshift(name.slice(at).trim());
      item.name = name.slice(0, at);
    }
    const all = specs.filter(Boolean).join('; ');
    if (all) item.specs = all.slice(0, LIMIT.specs);
    if (all.length > LIMIT.specs) item.cut = true;
    result.items.push(item);
  }
  return result;
}