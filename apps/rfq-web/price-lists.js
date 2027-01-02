// TAP-202. Private price lists: no DOM, storage or network. Prices are integer minor units.
import { readMinor } from './prices.js';

const names = {
  sku: ['артикул','арт','артикул производителя','код товара','номенклатурный номер','тауар коды','артикулы','артикул нөмірі','sku','part number','item code','mpn','код','арт №','код номенклатуры','код производителя','vendor code','product code','part no','тауардың коды'],
  title: ['товар','наименование','наименование товара','название','номенклатура','тауар','атауы','тауар атауы','name','product','item','description','product name','наименование продукции','название товара','наим товара','описание товара','номенклатура наименование','өнім атауы','item name','item description'],
  brand: ['бренд','производитель','марка','өндіруші','brand','manufacturer'],
  unit: ['ед','ед изм','единица измерения','единица','бірлік','өлшем бірлігі','unit','uom','ед измерения','ед изм товара','единицы измерения','едизм','бірл','unit of measure'],
  currency: ['валюта','валюта цены','currency'],
  price: ['цена','цена за единицу','цена за ед','оптовая цена','цена опт','опт','баға','бағасы','бірлік бағасы','price','unit price','unit cost','розница','ррц','мрц','закуп','дилерская','розничная','прайс','dealer','retail','көтерме','бөлшек'],
};
const clean = (x) => String(x ?? '').trim().replace(/\s+/gu, ' ');
const key = (x) => clean(x).toLowerCase();
const units = new Map([['шт','штука','штук','штуки','дана','pcs','pc','piece'], ['кг','kg'], ['м','m','метр','метры'], ['л','l'], ['м2','м²','m2','m²']]
  .flatMap((group) => group.map((word) => [word, group[0]])));
function header(row) {
  const index = {};
  row.forEach((text, i) => {
    const label = key(text).replace(/[.,:()/_-]/g, ' ').replace(/\s+/g, ' ').trim().replace(/ (₸|kzt|тг|тенге|теңге)$/, '');
    for (const [field, labels] of Object.entries(names)) {
      if (labels.includes(label) || (field === 'price' && /(^| )(цена|цены|опт|розница|ррц|баға|бағасы|price|cost)( |$)/.test(label))) index[field] = field in index ? -1 : i;
    }
  });
  return index;
}
// TAP-203. Each sheet has its own last header row and selected columns.
export function columnCode(i) {
  let code = '';
  for (let n = i + 1; n; n = Math.floor((n - 1) / 26)) code = String.fromCharCode(65 + (n - 1) % 26) + code;
  return code;
}
export function planSheet(rows, chosen) {
  let start = chosen ?? 0, score = 0;
  if (chosen === undefined) rows.slice(0, 100).forEach((row, i) => {
    const cols = header(row);
    const weight = ['sku','title','unit','price'].filter((k) => k in cols).length;
    if (weight > score) { start = i; score = weight; }
  });
  const fields = header(rows[start] ?? []);
  const width = Math.min(200, rows.reduce((n, row) => Math.max(n, row.length), 0));
  const labels = Array.from({ length: width }, (_, i) => clean(rows[start]?.[i]) || clean(rows[start - 1]?.[i]));
  for (const k of Object.keys(fields)) if (fields[k] < 0 || fields[k] >= width) delete fields[k];
  return { start, fields, labels, skip: false };
}
export function readySheet(plan) {
  const { fields, labels } = plan, picks = Object.values(fields);
  return ['sku','title','unit','price'].every((k) => Number.isInteger(fields[k])) &&
    picks.every((i) => i >= 0 && i < labels.length) && new Set(picks).size === picks.length &&
    !/(?:[$€₽¥]|(?:^|[^a-zа-я])(?:usd|eur|rub|cny|руб|долл|юань)(?:[^a-zа-я]|$))/iu.test(labels[fields.price]);
}
export function parseList(tables, file, plans) {
  const lines = [], issues = [];
  tables.forEach((rows, sheet) => {
    const plan = plans?.[sheet] ?? planSheet(rows);
    if (!rows.length || plan.skip) return;
    const fields = plan.fields, tab = rows.sheetName || sheet + 1;
    const issue = (row, reason) => issues.push({ file, sheet: tab, row, reason });
    if (!readySheet(plan)) { issue(plan.start + 1, 'pxHeaders'); return; }
    const priceLabel = columnCode(fields.price) + ' · ' + plan.labels[fields.price];
    for (let n = plan.start + 1; n < rows.length; n++) {
      const row = rows[n], pos = rows.positions?.[n] || n + 1;
      if (!row.some((x) => clean(x))) continue;
      const cols = header(row);
      if ('price' in cols && ('title' in cols || 'sku' in cols)) {
        if (row.length === rows[plan.start].length && row.every((x, i) => key(x) === key(rows[plan.start][i]))) continue;
        issue(pos, 'pxChanged'); break;
      }
      const get = (field) => clean(row[fields[field]]);
      const sku = get('sku'), title = get('title'), brand = get('brand'), currency = key(get('currency'));
      const unit = units.get(key(get('unit')).replace(/\.$/, ''));
      const raw = get('price');
      const amount = /^\s*(?:\d+|\d{1,3}(?: \d{3})+)(?:[.,]\d{1,2})?\s*(?:₸|тг\.?|тенге|теңге|kzt)?$/iu.test(raw) ? readMinor(raw) : null;
      if (!amount || (currency && !['₸','тг','kzt','тенге','теңге'].includes(currency))) { issue(pos, 'pxAmount'); continue; }
      if (!unit || !title || !sku || /^(?:[-\u2013\u2014]+|0+|n\/a|null|нет)$/i.test(sku) || sku.length > 100 || title.length > 500) {
        issue(pos, 'pxIdentity'); continue;
      }
      lines.push({ file, sheet: tab, row: pos, priceLabel, sku, title, brand, unit, amount });
    }
  });
  return { lines, issues };
}

// Keep punctuation and leading zeros. Never equate supplier codes by fuzzy similarity.
export function compareLists(lists) {
  const groups = new Map();
  for (const { lines } of lists) for (const line of lines) {
    const id = key(line.sku);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(line);
  }
  return [...groups.values()].map((rows) => {
    const first = rows[0];
    const same = rows.every((x) => x.unit === first.unit && key(x.title) === key(first.title) && key(x.brand) === key(first.brand));
    const unique = new Set(rows.map((x) => x.file)).size === rows.length;
    const reason = !unique ? 'pxDuplicate' : !same ? 'pxConflict' : rows.length < 2 ? 'pxSingle' : '';
    const best = reason ? null : rows.reduce((min, x) => BigInt(x.amount) < BigInt(min) ? x.amount : min, first.amount);
    return { rows, reason, best };
  });
}

// TAP-204. Reconstruct rows from word coordinates, independent of OCR block order.
export function priceRows(words) {
  if (words.length > 12000) throw new Error('words');
  const lines = [];
  for (const w of [...words].sort((a, b) => a[3] - b[3])) {
    let line = lines.at(-1);
    if (!line || w[3] - line.y > Math.min(line.height, w[4]) * 0.55) {
      line = { y: w[3], height: w[4], words: [] };
      lines.push(line);
    }
    line.words.push(w);
  }
  return lines.map((line) => {
    const cells = [];
    let end = -Infinity;
    for (const w of line.words.sort((a, b) => a[1] - b[1])) {
      if (w[1] - end > line.height * 0.85) cells.push(w[6]);
      else cells[cells.length - 1] += ' ' + w[6];
      end = w[2];
    }
    return cells;
  });
}
