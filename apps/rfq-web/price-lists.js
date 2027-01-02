// TAP-202. Private price lists: no DOM, storage or network. Prices are integer minor units.
import { readMinor } from './prices.js';

const names = {
  sku: ['артикул','арт','артикул производителя','код товара','номенклатурный номер','тауар коды','артикулы','артикул нөмірі','sku','part number','item code','mpn'],
  title: ['товар','наименование','наименование товара','название','номенклатура','тауар','атауы','тауар атауы','name','product','item','description','product name'],
  brand: ['бренд','производитель','марка','өндіруші','brand','manufacturer'],
  unit: ['ед','ед изм','единица измерения','единица','бірлік','өлшем бірлігі','unit','uom'],
  currency: ['валюта','валюта цены','currency'],
  price: ['цена','цена за единицу','цена за ед','оптовая цена','цена опт','опт','баға','бағасы','бірлік бағасы','бірлік бағасы ₸','price','unit price','wholesale price'],
};
const clean = (x) => String(x ?? '').trim().replace(/\s+/gu, ' ');
const key = (x) => clean(x).toLowerCase();
const units = new Map([['шт','штука','дана','pcs','pc','piece'], ['кг','kg'], ['м','m'], ['л','l'], ['м2','м²','m2','m²']]
  .flatMap((group) => group.map((word) => [word, group[0]])));
function header(row) {
  const index = {};
  row.forEach((text, i) => {
    const label = key(text).replace(/[.,:()/_]/g, ' ').replace(/\s+/g, ' ').trim().replace(/ (₸|kzt|тг|тенге|теңге)$/, '');
    for (const [field, labels] of Object.entries(names)) {
      if (labels.includes(label)) index[field] = field in index ? -1 : i;
    }
  });
  return index;
}
export function parseList(tables, file) {
  const lines = [], issues = [];
  tables.forEach((rows, sheet) => {
    if (!rows.length) return;
    let fields;
    const issue = (row, reason) => issues.push({ file, sheet: sheet + 1, row, reason });
    for (let n = 0; n < rows.length; n++) {
      const row = rows[n];
      if (!row.some((x) => clean(x))) continue;
      const cols = header(row);
      if ('price' in cols && ('title' in cols || 'sku' in cols)) {
        if (Object.values(cols).includes(-1)) { issue(n + 1, 'pxHeaders'); fields = null; break; }
        fields = cols;
        continue;
      }
      if (!fields) continue;
      const get = (field) => clean(row[fields[field]]);
      const sku = get('sku'), title = get('title'), brand = get('brand'), currency = key(get('currency'));
      const unit = units.get(key(get('unit')).replace(/\.$/, ''));
      const raw = get('price');
      const amount = /^\s*(?:\d+|\d{1,3}(?: \d{3})+)(?:[.,]\d{1,2})?\s*(?:₸|тг\.?|тенге|теңге|kzt)?$/iu.test(raw) ? readMinor(raw) : null;
      if (!amount || (currency && !['₸','тг','kzt','тенге','теңге'].includes(currency))) { issue(n + 1, 'pxAmount'); continue; }
      if (!unit || !title || !sku || /^(?:[-\u2013\u2014]+|0+|n\/a|null|нет)$/i.test(sku) || sku.length > 100 || title.length > 500) {
        issue(n + 1, 'pxIdentity'); continue;
      }
      lines.push({ file, sheet: sheet + 1, row: n + 1, sku, title, brand, unit, amount });
    }
    if (fields === undefined) issue(0, 'pxHeaders');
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
