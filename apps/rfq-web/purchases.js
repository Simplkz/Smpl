// TAP-121: a company's own table of past purchases, as its accounting gives it. Pure work over cells, no page and no network:
// what is not understood is left out and named by its row, never guessed.
import { headerWord, readQty, unitLookup } from './paste.js';
import { readDate, readMinor, readQty as readDecimal, word } from './prices.js';

const HEADERS = {
  name: /^(наименование|название|товар|товары|номенклатура|продукция|материал|атауы|тауар|name|item|product|goods)( |$)/,
  supplier: /^(поставщик|контрагент|продавец|жеткізуші|контрагенттер|supplier|vendor|seller)( |$)/,
  date: /^(дата|күні|date|period|период)( |$)/,
  price: /^(цена|цена за единицу|бағасы|баға|бірлік бағасы|price|unit price)( |$)/,
  qty: /^(количество|кол во|колво|к во|кол|саны|мөлшері|qty|quantity)( |$)/,
  unit: /^(ед|единица|единицы|өлшем|өлш|бірлік|unit|units|uom)( |$)/,
  kind: /^(вид|вид закупки|түрі|kind|type)( |$)/,
  vat: /^(ндс|ққс|vat)( |$)/,
  delivery: /^(доставка|жеткізу|delivery)( |$)/,
  currency: /^(валюта|currency)( |$)/,
};
export const NEEDED = ['name', 'supplier', 'date', 'price'];
const TOTAL = /^(итого|всего|барлығы|жиыны|total|subtotal)(?!\p{L})/iu;
const CURRENCIES = { KZT: ['kzt', '₸', 'тенге', 'теңге', 'тг'], USD: ['usd', '$', 'доллар', 'доллар сша'], EUR: ['eur', '€', 'евро'], RUB: ['rub', '₽', 'рубль', 'руб'], CNY: ['cny', '¥', 'юань'] };
const clean = (cell) => String(cell ?? '').replace(/[\s\u00a0\u202f]+/g, ' ').trim();

/** Excel keeps a date as the number of days since 1900; 2000 to 2099 only, so that a price is not taken for a day. */
export function readDay(cell) {
  const text = clean(cell);
  if (/^\d{5}(\.\d+)?$/.test(text)) { const n = Math.floor(Number(text)); return n >= 36526 && n <= 73050 ? new Date(Date.UTC(1899, 11, 30) + n * 86400_000).toISOString().slice(0, 10) : null; }
  return readDate(text.split(/[ T]/)[0]);
}
/** Accounting gives 123.4567 for a unit: rounded to a tiyn. "1,250" may be a thousand or one and a quarter, so it is not taken. */
export function readPrice(cell) {
  const text = clean(cell), long = /^(\d{1,13})([.,])(\d{3,})$/.exec(text.replace(/ /g, ''));
  if (!long) return readMinor(text);
  if (long[2] === ',' && long[3].length === 3) return null;
  const minor = BigInt(long[1] + long[3].slice(0, 2)) + (long[3][2] >= '5' ? 1n : 0n);
  return minor > 0n ? minor.toString() : null;
}
const columnsOf = (row) => {
  const at = {};
  row.map(headerWord).forEach((title, i) => { for (const [name, look] of Object.entries(HEADERS)) if (at[name] === undefined && look.test(title)) { at[name] = i; break; } });
  return at;
};

/**
 * tables: sheets of rows of cells. usual: {kind, unit, vat, delivery} for what the table does not say. The heading may stand below a title.
 * Returns the rows, the numbers of the rows that were not understood, and the names of the needed columns that were not found.
 */
export function parsePurchases(tables, units, usual, today) {
  let table = null, head = -1, at = {};
  for (const rows of tables) for (let i = 0; i < Math.min(rows.length, 30); i += 1) {
    const found = columnsOf(rows[i]), n = NEEDED.filter((x) => found[x] !== undefined).length;
    if (n > NEEDED.filter((x) => at[x] !== undefined).length) { table = rows; head = i; at = found; }
  }
  const missing = NEEDED.filter((x) => at[x] === undefined);
  if (missing.length) return { rows: [], bad: [], missing };
  const unitOf = unitLookup(units), title = clean(table[head][at.price]).toLowerCase(), rows = [], bad = [];
  // "Price without VAT" in the heading says it for every row that has no word of its own.
  const headed = /без\s+ндс|ққс-?\s*сыз|without vat|excl/.test(title) ? 'excluded' : /с\s+ндс|вкл[\p{L}.]*\s+ндс|ққс-?\s*пен|with vat|incl/u.test(title) ? 'included' : null;
  table.forEach((cells, i) => {
    if (i <= head || !cells.some((x) => clean(x)) || TOTAL.test(clean(cells.find((x) => clean(x))))) return;
    // A column with the sum or the rate of VAT does not say whether the price includes it.
    const get = (name) => { const text = at[name] === undefined ? '' : clean(cells[at[name]]); return name === 'vat' && /^[\d .,%]+$/.test(text) ? '' : text; };
    const qty = !get('qty') ? undefined : get('qty').includes('.') ? readDecimal(get('qty')) : readQty(get('qty'));
    const row = { name: get('name').slice(0, 200), supplier: get('supplier').slice(0, 200), kind: get('kind') ? word('kind', get('kind')) : usual.kind, date: readDay(get('date')), priceMinor: readPrice(get('price')),
      unit: get('unit') ? unitOf(get('unit'))?.code ?? null : usual.unit || null, vat: word('vat', get('vat')) ?? (get('vat') ? null : headed ?? usual.vat), delivery: word('delivery', get('delivery')) ?? (get('delivery') ? null : usual.delivery),
      currency: get('currency') ? Object.entries(CURRENCIES).find(([, words]) => words.includes(get('currency').toLowerCase().replace(/\.$/, '')))?.[0] ?? null : 'KZT' };
    if (qty !== undefined) row.qty = qty;
    if (Object.values(row).includes(null) || row.name.length < 2 || row.supplier.length < 2 || !['own', 'contract'].includes(row.kind) || row.date > today || row.date < '2000-01-01') bad.push(i + 1); else rows.push(row);
  });
  return { rows, bad, missing: [] };
}
