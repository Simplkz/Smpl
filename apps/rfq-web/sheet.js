// TAP-108: an Excel or CSV file with a supplier's prices, read and written in the browser. No page here and no network.
// The file is data only: formulas are not run, links are not followed, macros are not looked at. What does not agree with
// the request is not taken and is named with its reason.
import { headerWord, unitLookup } from './paste.js';
import { readMinor, readQty, splitTable } from './prices.js';

export const MAX_FILE = 2_000_000;
// Other imports retain their original limits. A price list is processed one file at a time.
export const PRICE_BYTES = 50_000_000;
export const PRICE_ROWS = 50_000;
const PRICE_OPEN = 120_000_000;
const MAX_OPEN = 12_000_000; // a small file may unpack into a huge one
const MAX_ROWS = 2000;
const decoder = new TextDecoder();
const encoder = new TextEncoder();
export class SheetError extends Error {}

// ---------- Reading ----------
/** The parts of a zip by their names; only the named ones are unpacked. */
function zipParts(bytes,limit) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && end > bytes.length - 65_600 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw new SheetError('broken');
  const parts = new Map();
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n -= 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new SheetError('broken');
    const nameLength = view.getUint16(at + 28, true);
    parts.set(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)), { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), at: view.getUint32(at + 42, true) });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  let left = limit;
  return async (name) => {
    const part = parts.get(name);
    if (!part) return null;
    const start = part.at + 30 + view.getUint16(part.at + 26, true) + view.getUint16(part.at + 28, true);
    const packed = bytes.subarray(start, start + part.size);
    if (part.method === 0) {
      left -= packed.length;
      if (left < 0) throw new SheetError('big');
      return decoder.decode(packed);
    }
    if (part.method !== 8) throw new SheetError('broken');
    if (typeof DecompressionStream === 'undefined') throw new SheetError('browser');
    const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      left -= value.length;
      if (left < 0) { await reader.cancel(); throw new SheetError('big'); }
      chunks.push(value);
    }
    return new Blob(chunks).text();
  };
}
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const plainXml = (text) => text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|amp|quot|apos));/gi, (whole, hex, dec, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = hex ? parseInt(hex, 16) : Number(dec);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '';
});
const tags = (xml, name) => xml.matchAll(new RegExp(`<(?:\\w+:)?${name}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, 'g'));
const attr = (text, name) => { const found = new RegExp(`(?:^|\\s)(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(text); return found ? plainXml(found[1] ?? found[2]) : ''; };
// A reading aid over Japanese text (rPh) is not a part of the text.
const textOf = (xml) => [...tags(xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, ''), 't')].map((x) => plainXml(x[2] ?? '')).join('');
/** Excel keeps 1400.0000000000002 where it shows 1400: fifteen digits, as it does itself. */
const numberText = (text) => { const x = Number(text); return text.trim() && Number.isFinite(x) ? String(Number(x.toPrecision(15))) : text; };

async function readXlsx(bytes,prices) {
  const open = zipParts(bytes,prices ? PRICE_OPEN : MAX_OPEN);
  let remaining = prices ? PRICE_ROWS : Infinity, cellsLeft = 1_000_000;
  const book = await open('xl/workbook.xml');
  const links = await open('xl/_rels/workbook.xml.rels');
  if (!book || !links) throw new SheetError('broken');
  const targets = new Map([...tags(links, 'Relationship')].map((x) => [attr(x[1], 'Id'), attr(x[1], 'Target')]));
  const shared = [];
  for (const x of tags((await open('xl/sharedStrings.xml')) ?? '', 'si')) {
    if (shared.length >= 1_000_000) throw new SheetError('big');
    shared.push(textOf(x[2] ?? ''));
  }
  const tables = [];
  for (const [, about] of tags(book, 'sheet')) {
    if (tables.length >= 10) break;
    const target = targets.get(attr(about, 'id')) ?? '';
    if (/hidden/i.test(attr(about, 'state')) || !target) continue;
    const xml = await open(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    if (!xml) continue;
    const rows = [], positions = [];
    Object.defineProperties(rows, { sheetName: { value: attr(about, 'name') }, positions: { value: positions } });
    for (const [, rowAttrs, inside] of tags(xml, 'row')) {
      const row = [];
      for (const [, cell, body = ''] of tags(inside ?? '', 'c')) {
        const letters = /^[A-Z]{1,3}/.exec(attr(cell, 'r'))?.[0];
        const at = letters ? [...letters].reduce((sum, x) => sum * 26 + x.charCodeAt(0) - 64, 0) - 1 : row.length;
        if (at >= 200) continue;
        const type = attr(cell, 't');
        const value = plainXml([...tags(body, 'v')][0]?.[2] ?? '');
        row[at] = (type === 's' ? shared[Number(value)] ?? '' : type === 'inlineStr' ? textOf(body) : type === '' || type === 'n' ? numberText(value) : value).trim();
      }
      positions.push(Number(attr(rowAttrs, 'r')) || rows.length + 1);
      rows.push(Array.from(row, (x) => x ?? ''));
      cellsLeft -= row.length;
      if (--remaining < 0 || cellsLeft < 0 || (!prices && rows.length > MAX_ROWS)) throw new SheetError('big');
    }
    tables.push(rows);
  }
  return tables;
}
/** A file to tables of text cells. Throws SheetError: 'old' (.xls or a password), 'big', 'broken', 'browser'. */
export async function readSheet(buffer, { prices = false } = {}) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length > (prices ? PRICE_BYTES : MAX_FILE)) throw new SheetError('big');
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new SheetError('old');
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try { return await readXlsx(bytes,prices); } catch (error) { throw error instanceof SheetError ? error : new SheetError('broken'); }
  }
  let text;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes);
  else try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1251').decode(bytes); }
  if (text.includes('\0')) throw new SheetError('broken');
  if (prices) return [priceCsv(text)];
  const rows = splitTable(text, true);
  if (rows.length > MAX_ROWS) throw new SheetError('big');
  return [rows];
}

// Slice runs instead of building a string object per character on large CSVs.
function priceCsv(text) {
  const sep = text.includes('\t') ? '\t' : text.includes(';') ? ';' : ',';
  const rows = [];
  let row = [], start = 0, quoted = false, escaped = false, left = 1_000_000;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (i === start && !quoted) { quoted = true; continue; }
      if (quoted && text[i+1] === '"') { escaped = true; i++; continue; }
      if (quoted) { quoted = false; continue; }
    }
    if (i < text.length && (quoted || (c !== sep && c !== '\n' && c !== '\r'))) continue;
    if (quoted) throw new SheetError('broken');
    if (i === text.length && start === i && !row.length) break;
    if (row.length >= 200 || --left < 0) throw new SheetError('big');
    let value = text.slice(start,i).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1,-1).trim();
    row.push(escaped ? value.replace(/""/g,'"') : value);
    escaped = false;
    if (c !== sep) {
      if (rows.length >= PRICE_ROWS) throw new SheetError('big');
      rows.push(row); row = [];
      if (c === '\r' && text[i+1] === '\n') i++;
    }
    start = i+1;
  }
  return rows;
}

// ---------- Writing ----------
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (bytes) => { let c = 0xffffffff; for (const x of bytes) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(parts) {
  const head = [], tail = [];
  let at = 0;
  for (const [name, text] of parts) {
    const title = encoder.encode(name), body = encoder.encode(text);
    const common = new DataView(new ArrayBuffer(26));
    [[0, 20], [2, 0x0800], [4, 0], [6, 0], [8, 0x21]].forEach(([i, x]) => common.setUint16(i, x, true)); // a fixed date: 1 January 1980
    [[10, crc32(body)], [14, body.length], [18, body.length]].forEach(([i, x]) => common.setUint32(i, x, true));
    common.setUint16(22, title.length, true);
    const about = new Uint8Array(common.buffer);
    head.push(new Uint8Array([0x50, 0x4b, 3, 4]), about, title, body);
    const place = new DataView(new ArrayBuffer(14));
    place.setUint32(10, at, true);
    tail.push(new Uint8Array([0x50, 0x4b, 1, 2, 20, 0]), about, new Uint8Array(place.buffer), title);
    at += 30 + title.length + body.length;
  }
  const size = tail.reduce((sum, x) => sum + x.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, parts.length, true);
  end.setUint16(10, parts.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, at, true);
  const all = [...head, ...tail, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((sum, x) => sum + x.length, 0));
  let i = 0;
  for (const x of all) { out.set(x, i); i += x.length; }
  return out;
}
const xmlText = (text) => String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]);
const letter = (i) => String.fromCharCode(65 + i);
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/**
 * One sheet. columns: [{ title, width, fill, number, choices }] - `fill` marks the cells to fill in, `choices` gives a list.
 * Texts are written as texts, so nothing in a request can become a formula.
 */
export function writeSheet(name, columns, rows) {
  const cell = (value, i, n, style) => {
    if (value === '' || value === null || value === undefined) return `<c r="${letter(i)}${n}" s="${style}"/>`;
    return columns[i].number && n > 1 && /^\d+(\.\d+)?$/.test(value) ? `<c r="${letter(i)}${n}" s="${style}"><v>${value}</v></c>`
      : `<c r="${letter(i)}${n}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
  };
  const lists = columns.map((x, i) => (x.choices ? `<dataValidation type="list" allowBlank="1" sqref="${letter(i)}2:${letter(i)}${rows.length + 1}"><formula1>"${xmlText(x.choices.join(','))}"</formula1></dataValidation>` : '')).filter(Boolean);
  const sheet = `${HEAD}<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + `<cols>${columns.map((x, i) => `<col min="${i + 1}" max="${i + 1}" width="${x.width}" customWidth="1"/>`).join('')}</cols><sheetData>`
    + `<row r="1">${columns.map((x, i) => cell(x.title, i, 1, 1)).join('')}</row>`
    + rows.map((row, r) => `<row r="${r + 2}">${row.map((x, i) => cell(x, i, r + 2, columns[i].fill ? 3 : 2)).join('')}</row>`).join('')
    + `</sheetData>${lists.length ? `<dataValidations count="${lists.length}">${lists.join('')}</dataValidations>` : ''}</worksheet>`;
  const border = '<border><left/><right/><top/><bottom/><diagonal/></border>';
  const line = ['left', 'right', 'top', 'bottom'].map((x) => `<${x} style="thin"><color rgb="FFD9D9D4"/></${x}>`).join('');
  const styles = `${HEAD}<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>`
    + '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF2F3EF"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF2F7DA"/></patternFill></fill></fills>'
    + `<borders count="2">${border}<border>${line}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`
    + [[1, 2], [0, 0], [0, 3]].map(([font, fill]) => `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>`).join('')
    + '</cellXfs></styleSheet>';
  const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zip([
    ['[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${types}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${types}.styles+xml"/></Types>`],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="${xmlText(name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/worksheets/sheet1.xml', sheet],
    ['xl/styles.xml', styles],
  ]);
}

// ---------- Prices for the lines of a request ----------
const HEADERS = [
  ['number', /^(№|n|no|#|номер|(№ )?п ?п|рет саны)$/],
  ['offered', /^(предлагаемое (количество|кол во)|ұсынылатын сан|ұсынылатын саны|offered (qty|quantity))$/],
  ['qty', /^(количество|кол во|к во|кол|саны|мөлшері|өтінімдегі саны|qty|quantity)( |$)/],
  ['unit', /^(ед|единица|единицы|өлшем|өлш|unit|units|uom)( изм| измерения| бірлігі| бірл|$)/],
  // The column our own file has: the specifications exactly as they stand in the request.
  ['asked', /^(характеристики в заявке|өтінімдегі сипаттамалары|specifications in the request)$/],
  ['price', /^(цена|бағасы|баға|бірлік бағасы|unit price|price)( |$)/],
  ['availability', /^(наличие|қолда бар болуы|қолда бар|availability|stock)( |$)/],
  ['analog', /^(аналог|балама|equivalent|analog|analogue)$/],
  ['analogNote', /^(что предлагаете вместо|орнына не ұсынасыз|what you offer instead)$/],
  ['name', /^(наименование|название|товар|номенклатура|позиция|атауы|тауар|name|item|product)( |$)/],
];
const FOREIGN = /[$€₽¥]|usd|eur|rub|cny|руб|долл|евро|юан/i;
const WORDS = {
  availability: { unavailable: ['недоступно', 'нет', 'нет в наличии', 'қолжетімсіз', 'жоқ', 'not available', 'unavailable', 'no'], to_order: ['под заказ', 'тапсырыс бойынша', 'to order'],
    in_stock: ['в наличии', 'есть', 'қоймада бар', 'бар', 'in stock', 'yes'] },
  analog: { yes: ['да', 'иә', 'yes'], no: ['нет', 'жоқ', 'no'] },
};
const flat = (text) => String(text ?? '').replace(/[\s\u00a0]+/g, ' ').trim().toLowerCase();
const wordOf = (kind, text) => Object.entries(WORDS[kind]).find(([, words]) => words.includes(flat(text)))?.[0] ?? null;
const same = (a, b) => flat(a).replaceAll(' ', '') === flat(b).replaceAll(' ', '');
const bare = (qty) => String(qty).replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
/** Brand, model and specifications of a line in one cell, as our file gives them. */
export const askedText = (item) => [item.brand, item.model, item.specs].filter(Boolean).join('; ');

function columnsOf(row) {
  const at = {}, ignored = [], prices = [];
  row.forEach((title, i) => {
    const word = headerWord(title);
    let kind = word && HEADERS.find(([, pattern]) => pattern.test(word))?.[0];
    // "Price for 100 m" or a price in dollars is not the price for a unit in tenge.
    if (kind === 'price' && (/\d/.test(title) || FOREIGN.test(title))) kind = null;
    if (kind === 'price') prices.push(title);
    if (kind && at[kind] === undefined) at[kind] = i; else if (word) ignored.push(title);
  });
  return at.name !== undefined && prices.length ? { at, ignored, prices } : null;
}
/**
 * Tables of a file against the lines of the request.
 * lines: [{ lineNo, name, qty, unit, brand, model, specs, analogsAllowed }]. partial: a part of the quantity may be offered.
 * Returns { error } ('columns', 'prices') or { rows, ignored, priceTitle }. A row: { row, name, lineNo, take } - `take` holds only
 * what the file says - or { row, name, lineNo, wrong, fields }, or { ..., empty: true } where no price is given.
 */
export function readOffer(tables, lines, units, { partial = false } = {}) {
  const unitOf = unitLookup(units);
  let table, head, found;
  for (table of tables) {
    head = table.slice(0, 30).findIndex((row) => columnsOf(row));
    if (head >= 0) { found = columnsOf(table[head]); break; }
  }
  if (!found) return { error: 'columns' };
  if (found.prices.length > 1) return { error: 'prices', titles: found.prices };
  const { at } = found;
  const rows = [];
  table.slice(head + 1).forEach((cells, i) => {
    const get = (kind) => (at[kind] === undefined ? '' : String(cells[at[kind]] ?? '').trim());
    const name = get('name');
    const out = { row: head + i + 2, name, lineNo: null };
    // Headings, totals and blank rows: nothing is asked for and nothing is given.
    if (!name || /^(итого|всего|барлығы|жиыны|total)(?![\p{L}])/iu.test(name)) return;
    const wrong = (code, fields) => rows.push({ ...out, wrong: code, fields });
    const named = lines.filter((x) => same(x.name, name));
    const numbered = lines.find((x) => String(x.lineNo) === get('number'));
    const item = named.length > 1 ? named.find((x) => x === numbered) : named[0];
    if (!item) {
      if (named.length) return void wrong('which');
      if (get('price')) wrong('unknown');
      return;
    }
    out.lineNo = item.lineNo;
    // The request must be the one the file was filled in for.
    const differs = [
      at.qty !== undefined && get('qty') && bare(readQty(get('qty')) ?? '?') !== bare(item.qty) ? 'qty' : null,
      get('unit') && unitOf(get('unit'))?.code !== item.unit ? 'unit' : null,
      at.asked !== undefined && !same(get('asked'), askedText(item)) ? 'specs' : null,
    ].filter(Boolean);
    if (differs.length) return void wrong('differs', differs);
    const take = {};
    if (get('availability')) {
      take.availability = wordOf('availability', get('availability'));
      if (!take.availability) return void wrong('availability');
    }
    if (take.availability === 'unavailable') return void rows.push({ ...out, take });
    if (!get('price')) return void rows.push({ ...out, empty: true });
    take.priceMinor = readMinor(get('price'));
    if (!take.priceMinor) return void wrong('price');
    if (get('offered')) {
      const qty = bare(readQty(get('offered')) ?? '');
      const scale = units.find((x) => x.code === item.unit)?.scale ?? 3;
      if (!qty || (qty.split('.')[1]?.length ?? 0) > scale) return void wrong('offered');
      if (Number(qty) > Number(item.qty)) return void wrong('more');
      if (!partial && qty !== bare(item.qty)) return void wrong('whole');
      take.qty = qty;
    }
    if (get('analog')) {
      const analog = wordOf('analog', get('analog'));
      if (!analog) return void wrong('analog');
      if (analog === 'yes' && !item.analogsAllowed) return void wrong('noAnalog');
      take.analog = analog === 'yes';
    }
    if (take.analog && get('analogNote')) {
      if (get('analogNote').length > 300) return void wrong('note');
      take.analogNote = get('analogNote');
    }
    rows.push({ ...out, take });
  });
  // Two rows for one line: which price is meant is not for us to say.
  const count = new Map();
  for (const x of rows) if (x.lineNo !== null) count.set(x.lineNo, (count.get(x.lineNo) ?? 0) + 1);
  return { ignored: found.ignored, priceTitle: found.prices[0],
    rows: rows.map((x) => (count.get(x.lineNo) > 1 ? { row: x.row, name: x.name, lineNo: x.lineNo, wrong: 'twice' } : x)) };
}
