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

// TAP-205. Evidence for review only. No inferred pair enters compareLists.
const aliases = new Map([
  ['ушм','болгарка','угловая шлифовальная машина','углошлифовальная машина','машина угловая шлифовальная','angle grinder','бұрыштық тегістеу машинасы'],
  ['гайковерт','пневмогайковерт','гайковерт пневматический','пневматический гайковерт','impact wrench'],
  ['дрель','drill','бұрғы'], ['перфоратор','rotary hammer'], ['кабель','cable','кәбіл'],
  ['насос','pump','сорғы'], ['диск','круг','disc'], ['сверло','drill bit'],
  ['аккумулятор','батарея','battery'], ['шуруповерт','screwdriver'], ['фильтр','filter','сүзгі'],
].flatMap(([name, ...others]) => [name,...others].map((word) => [word,name])));
const endings = new Map([['мм','mm'],['см','cm'],['вт','w'],['квт','kw'],['в','v'],['нм','nm'],['шт','pcs'],['мл','ml'],['л','l'],['кг','kg'],['г','g'],['м','m'],['а','a'],['бар','bar']]);
const fold = (x) => key(x).normalize('NFKC').replaceAll('ё','е').replace(/(\d),(\d)/g,'$1.$2').replace(/(\d)\s*[х×x]\s*(?=\d)/gu,'$1x');
const compact = (x) => fold(x).replace(/[^\p{L}\d]/gu, '');
const phrases = [...aliases.keys()].filter((x) => x.includes(' ')).sort((a,b) => b.length - a.length);
function signature(row) {
  let title = ' ' + fold(row.title).replace(/[^\p{L}\d.]+/gu,' ') + ' ';
  for (const phrase of phrases) title = title.replaceAll(' ' + phrase + ' ', ' ' + aliases.get(phrase) + ' ');
  const brand = compact(row.brand);
  const specs = new Set(), models = new Set();
  title = title.replace(/(\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)*)\s*(квт|вт|мм|см|нм|шт|мл|кг|бар|pcs|mm|cm|kw|nm|ml|kg|bar|в|w|v|г|g|м|m|л|l|а|a)(?![\p{L}\d])/gu, (_,n,u) => {
    const unit = endings.get(u) || u;
    specs.add(unit === 'kw' && !n.includes('x') ? Math.round(Number(n)*1000) + 'w' : n + unit);
    return ' ';
  });
  title = title.replace(/(?:^| )([\p{L}]{1,8})[ ]?(\d{2,7})(?: ?([a-zа-я]{1,2}))?(?= |$)/gu, (all, prefix, num, tail) => {
    if (aliases.has(prefix) || prefix === brand) return all;
    models.add(prefix + num + (tail || ''));
    return ' ';
  });
  title = title.replace(/\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)*/g, (n) => { specs.add(n); return ' '; });
  const words = new Set((title.match(/[\p{L}\d]+/gu) || []).map((x) => aliases.get(x) || x).filter((x) => x.length > 1 && x !== brand));
  const types = [...words].filter((x) => aliases.has(x));
  const sku = compact(row.sku);
  return { row, brand, words, types, specs, models, sku };
}
const common = (left, right) => [...left].filter((x) => right.has(x));
function relation(a,b) {
  if (a.row.file === b.row.file || a.row.unit !== b.row.unit) return null;
  if (a.types.length && b.types.length && !a.types.some((x) => b.types.includes(x))) return null;
  if (key(a.row.sku) === key(b.row.sku) && key(a.row.title) === key(b.row.title) && key(a.row.brand) === key(b.row.brand)) return null;
  const sharedSpecs = common(a.specs,b.specs);
  const incomplete = sharedSpecs.length !== a.specs.size || sharedSpecs.length !== b.specs.size;
  const words = common(a.words,b.words), model = common(a.models,b.models);
  // A model in the other supplier's SKU is a clue, never proof on its own.
  if (!model.length && !a.models.size && b.models.has(a.sku)) model.push(a.sku);
  if (!model.length && !b.models.size && a.models.has(b.sku)) model.push(b.sku);
  const code = a.sku.length >= 4 && a.sku === b.sku;
  const maker = a.brand && a.brand === b.brand;
  const different = (a.brand && b.brand && !maker) || (a.models.size && b.models.size && !model.length);
  if (incomplete) {
    if (!model.length || different || sharedSpecs.length < Math.min(a.specs.size,b.specs.size)) return null;
    const missing = [...a.specs,...b.specs].filter((value) => !sharedSpecs.includes(value));
    const unitsOf = (value) => value.replace(/^[0-9.x]+/, '');
    if (missing.some((value) => sharedSpecs.some((other) => unitsOf(value) === unitsOf(other)))) return null;
    return { left:a.row, right:b.row, kind:'pmIncomplete', evidence:[...model,...sharedSpecs,...words.slice(0,4)].join(' · '), decision:'' };
  }
  const alike = words.length >= 2 && words.length * 3 >= 2 * Math.max(a.words.size,b.words.size);
  const type = a.types.some((x) => b.types.includes(x));
  const kind = !different && (model.length || (code && words.length) || (alike && maker) || (type && maker && sharedSpecs.length >= 2)) ? 'pmSame'
    : (type && sharedSpecs.length || alike && sharedSpecs.length) ? 'pmAnalog'
    : !different && alike ? 'pmMaybe' : null;
  if (!kind) return null;
  const evidence = [...model, ...sharedSpecs, ...words.slice(0,5)];
  if (maker) evidence.push(a.row.brand);
  if (code) evidence.push(a.row.sku);
  return { left:a.row, right:b.row, kind, evidence: evidence.join(' · '), decision: '' };
}

// Bound both work and output on commodity lists with thousands of identical terms.
export function suggestPairs(lines) {
  const index = new Map(), pairs = [];
  let attempts = 0, limited = false;
  for (const line of lines) {
    const x = signature(line), seen = new Set();
    const keys = [...x.models, ...(x.sku.length >= 3 ? [x.sku] : []), ...x.specs, ...x.words].slice(0,16);
    for (const k of new Set(keys)) {
      const bucket = index.get(k) || [];
      for (const y of bucket) {
        if (++attempts > 250000 || pairs.length >= 300) return { pairs, limited:true };
        if (seen.has(y)) continue;
        seen.add(y);
        const pair = relation(y,x);
        if (pair) pairs.push(pair);
      }
      if (bucket.length < 60) bucket.push(x); else limited = true;
      index.set(k,bucket);
    }
  }
  return { pairs, limited };
}

// TAP-206. A supplier label is stable across files. Keep case and punctuation of model codes.
const cleanPart = (s) => s.trim().replace(/\s+/g, ' ');
export function catalogItem({ supplier, sku, title, brand, unit }) {
  return { supplier: cleanPart(supplier), sku: cleanPart(sku), title: cleanPart(title), brand: cleanPart(brand || ''), unit: cleanPart(unit) };
}
const itemKey = (x) => JSON.stringify({ ...catalogItem(x), supplier: cleanPart(x.supplier).toLowerCase() });

// Group variants for browsing only. Never infer a decision from a chain or merge substitutes.
export function catalogGroups(records) {
  const parents = new Map(), groups = new Map();
  const find = (key) => {
    let root = key;
    while (parents.has(root)) root = parents.get(root);
    while (key !== root) { const next = parents.get(key); parents.set(key, root); key = next; }
    return root;
  };
  for (const r of records) if (r.kind === 'same') {
    const a = find(itemKey(r.left)), b = find(itemKey(r.right));
    if (a !== b) parents.set(b, a);
  }
  for (const r of records) {
    const ids = new Set();
    for (const x of [r.left,r.right]) {
      const id = find(itemKey(x));
      if (!groups.has(id)) groups.set(id, { item:x, links:[] });
      ids.add(id);
    }
    for (const id of ids) groups.get(id).links.push(r);
  }
  return [...groups.values()];
}

export function reviewPairs(lines, records) {
  const index = new Map(), pairs = [], applied = new Set();
  for (const x of lines) {
    const key = itemKey(x);
    index.set(key, index.has(key) ? null : x);
  }
  const pairKey = (a,b) => JSON.stringify([itemKey(a),itemKey(b)].sort());
  for (const r of records) {
    const left = index.get(itemKey(r.left)), right = index.get(itemKey(r.right));
    if (!left || !right || left.file === right.file || left.unit !== right.unit) continue;
    const same = r.kind === 'same';
    pairs.push({ left, right, kind:same ? 'pmSame' : 'pmAnalog', evidence:'', decision:same ? 'pmConfirm' : 'pmAccept', id:r.id, restored:true });
    applied.add(pairKey(left,right));
  }
  const suggested = suggestPairs(lines);
  for (const p of suggested.pairs) if (!applied.has(pairKey(p.left,p.right))) {
    p.ambiguous = !index.get(itemKey(p.left)) || !index.get(itemKey(p.right)) ||
      cleanPart(p.left.supplier).toLowerCase() === cleanPart(p.right.supplier).toLowerCase();
    pairs.push(p);
  }
  return { pairs, limited:suggested.limited };
}

// TAP-207. The column letter can change without changing the tier.
export function quoteRows(lines) {
  const unique = new Map();
  for (const x of lines) {
    const tier = cleanPart(x.priceLabel.replace(/^[A-Z]+ · /, ''));
    if (!tier || tier.length > 300 || !x.supplier.trim() || x.supplier.length > 200 || x.brand.length > 200 || !/^[1-9]\d{0,14}$/.test(String(x.amount))) continue;
    const id = JSON.stringify([itemKey(x),tier]);
    unique.set(id, unique.has(id) ? null : { ...catalogItem(x), tier, amount:String(x.amount) });
  }
  return [...unique.values()].filter(Boolean);
}

// Exact identity or one direct confirmation only. A supplier contributes at most once.
function alternatives(items, records) {
  const index = new Map(), same = new Map();
  const exact = (x) => JSON.stringify([x.sku,x.title,x.brand,x.unit].map(cleanPart));
  const add = (map,k,v) => {
    if (!map.has(k)) map.set(k,new Set());
    map.get(k).add(v);
  };
  for (const r of records) if (r.kind === 'same') {
    add(same,itemKey(r.left),itemKey(r.right)); add(same,itemKey(r.right),itemKey(r.left));
  }
  for (const x of items) { add(index,exact(x),x); add(index,itemKey(x),x); }
  return (x) => {
    const direct = index.get(exact(x));
    if (direct.size > 100) return [];
    const options = new Set(direct);
    for (const id of same.get(itemKey(x)) || []) for (const y of index.get(id) || []) options.add(y);
    const bySupplier = new Map();
    for (const y of options) {
      const name = cleanPart(y.supplier).toLowerCase();
      if (!name || name === cleanPart(x.supplier).toLowerCase() || x.unit !== y.unit) continue;
      bySupplier.set(name, bySupplier.has(name) ? null : y);
    }
    return [...bySupplier.values()].filter(Boolean);
  };
}

export function savingOptions(lines, records) {
  const eligible = lines.filter((x) => x.supplier.trim() && x.reason !== 'pxDuplicate');
  const peers = alternatives(eligible,records), options = [];
  for (const x of eligible) {
    const best = peers(x).reduce((a,b) => BigInt(a.amount) <= BigInt(b.amount) ? a : b,x);
    if (best !== x) options.push({ from:x, best, gap:BigInt(x.amount)-BigInt(best.amount) });
  }
  return options;
}

export function quoteTrends(rows, records) {
  const grouped = new Map(), intervals = new Map(), result = [];
  for (const x of rows) {
    const k = JSON.stringify([itemKey(x),x.tier,x.terms]);
    if (!grouped.has(k)) grouped.set(k,[]);
    grouped.get(k).push(x);
  }
  for (const points of grouped.values()) {
    points.sort((a,b) => b.date.localeCompare(a.date));
    const [last,prior] = points;
    const growth = prior ? (Number(last.amount)-Number(prior.amount))*100/Number(prior.amount) : null;
    const entry = { ...last, points, growth, median:null, flag:false };
    result.push(entry);
    if (!prior) continue;
    const key = JSON.stringify([prior.date,last.date,last.terms]);
    if (!intervals.has(key)) intervals.set(key,[]);
    intervals.get(key).push(entry);
  }
  for (const series of intervals.values()) {
    const peers = alternatives(series,records);
    for (const x of series) {
      if (x.growth < 10) continue;
      const values = peers(x).map((y) => y.growth).sort((a,b) => a-b);
      if (values.length < 2) continue;
      const i = Math.floor(values.length/2);
      x.median = values.length%2 ? values[i] : (values[i-1]+values[i])/2;
      x.flag = x.growth - x.median >= 5;
    }
  }
  return result.sort((a,b) => Number(b.flag)-Number(a.flag) || b.date.localeCompare(a.date) || (b.growth ?? -Infinity)-(a.growth ?? -Infinity));
}

// TAP-208. One demand line is awarded in full. Quantities are thousandths, money is in tiyn.
const scaled = (value, digits) => {
  const raw = clean(value).replace(',', '.');
  if (!/^\d{1,12}(\.\d+)?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  return fraction.length <= digits ? BigInt(whole + fraction.padEnd(digits,'0')) : null;
};

export function demandRows(tables) {
  const rows = [], seen = new Set();
  if (tables.length !== 1) throw new Error('opFormat');
  const table = tables[0];
  const top = table.findIndex((row) => row.some(clean));
  if (top < 0) throw new Error('opFormat');
  const fields = header(table[top]);
  const qty = table[top].flatMap((s,i) => ['qty','quantity','количество','кол-во','кол во','саны','потребность'].includes(key(s)) ? [i] : []);
  if (qty.length !== 1 || !(fields.sku >= 0 && fields.unit >= 0) || fields.title === -1 || fields.brand === -1) throw new Error('opFormat');
  for (const cells of table.slice(top+1)) {
    if (!cells.some(clean)) continue;
    const sku = clean(cells[fields.sku]), unit = units.get(key(cells[fields.unit]).replace(/\.$/,''));
    const quantity = clean(cells[qty[0]]), milli = scaled(quantity,3);
    const id = JSON.stringify([key(sku),unit]);
    if (!sku || !unit || !milli || seen.has(id) || rows.length >= 1000) throw new Error('opFormat');
    seen.add(id);
    rows.push({ sku, unit, quantity, milli, title:clean(cells[fields.title]), brand:clean(cells[fields.brand]) });
  }
  if (!rows.length) throw new Error('opFormat');
  return rows;
}

export function supplierTerms(values) {
  const terms = {};
  for (const k of ['fee','minimum','lot','rate','threshold']) {
    const n = scaled(values[k] ?? '0',k === 'lot' ? 3 : 2);
    if (n === null || (k === 'rate' && n >= 10000n)) throw new Error('opInvalid');
    terms[k] = n;
  }
  return terms;
}

function demandOffers(needs, entries, records, suppliers) {
  const index = new Map(), links = new Map(), byId = new Map();
  const code = (x) => JSON.stringify([key(x.sku),x.unit]);
  const add = (map,k,x) => { if (!map.has(k)) map.set(k,[]); map.get(k).push(x); };
  for (const x of entries) {
    add(index,code(x),x);
    add(byId,itemKey(x),x);
  }
  for (const r of records) if (r.kind === 'same') {
    add(links,code(r.left),[r.left,r.right]); add(links,code(r.right),[r.right,r.left]);
  }
  const choices = [], missing = [];
  for (const need of needs) {
    const fits = (x) => (!need.title || key(x.title) === key(need.title)) && (!need.brand || key(x.brand) === key(need.brand));
    const direct = (index.get(code(need)) || []).filter(fits);
    const pairs = (links.get(code(need)) || []).filter(([x]) => fits(x));
    const variants = new Set([...direct,...pairs.map(([x]) => x)].map((x) => JSON.stringify([key(x.title),key(x.brand)])));
    const candidates = new Set(direct);
    if (variants.size === 1) for (const [,other] of pairs) {
      for (const x of byId.get(itemKey(other)) || []) if (x.unit === need.unit) candidates.add(x);
    }
    const options = [];
    if (variants.size === 1) for (const x of candidates) {
      const i = suppliers.findIndex((s) => s.name === x.supplier);
      if (i < 0 || x.reason === 'pxDuplicate' || need.milli < suppliers[i].lot) continue;
      const gross = (BigInt(x.amount)*need.milli+500n)/1000n;
      if (!gross) continue;
      const net = gross - (gross*suppliers[i].rate+5000n)/10000n;
      options.push({ i, need, offer:x, gross, net, base:suppliers[i].threshold ? gross : net });
    }
    if (options.length) choices.push(options);
    else missing.push(need);
  }
  return { choices, missing };
}

// TAP-209. Blank is unknown, zero means same-day delivery.
export function deliveryDays(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (!/^\d{1,4}$/.test(raw)) throw new Error('opBadDays');
  return Number(raw);
}

export function allocation(needs, entries, records, suppliers, pins = new Map()) {
  if (!suppliers.length || suppliers.length > 10 || suppliers.some((s) => !key(s.name)) ||
      new Set(suppliers.map((s) => key(s.name))).size !== suppliers.length) throw new Error('opInvalid');
  const { choices, missing } = demandOffers(needs,entries,records,suppliers);
  if (missing.length) return { missing };
  const days = suppliers.map((s) => deliveryDays(s.days));
  const timed = choices.every((row) => row.every((x) => days[x.i] !== null));
  const byDay = new Map();
  let best = null, single = null, few = null, manual = null;
  const cheaper = (a,b) => !b || a.total < b.total || (a.total === b.total &&
    (a.groups.length < b.groups.length || (a.groups.length === b.groups.length &&
      (a.days ?? Infinity) < (b.days ?? Infinity))));
  const check = (plan) => {
    const groups = suppliers.map((s,i) => ({ days:days[i], name:s.name, fee:s.fee, gross:0n, discount:0n, count:0 }));
    for (const x of plan) {
      const g = groups[x.i]; g.gross += x.gross; g.discount += x.gross-x.net; g.count++;
    }
    let total = 0n;
    for (const [i,g] of groups.entries()) if (g.count) {
      if (g.gross < suppliers[i].minimum) return;
      if (g.gross < suppliers[i].threshold) g.discount = 0n;
      g.total = g.gross-g.discount+g.fee;
      total += g.total;
    }
    const active = groups.filter((g) => g.count);
    if (active.length === 1 && (single === null || total < single)) single = total;
    const times = active.map((g) => g.days);
    const last = times.includes(null) ? null : Math.max(...times);
    const candidate = { total, groups:active, days:last };
    const costWin = cheaper(candidate,best);
    const countWin = !few || active.length < few.groups.length ||
      (active.length === few.groups.length && cheaper(candidate,few));
    const timeWin = timed && cheaper(candidate,byDay.get(last));
    const customWin = pins.size && cheaper(candidate,manual) &&
      plan.every((x,j) => !pins.has(j) || pins.get(j) === x.i);
    if (!(costWin || countWin || timeWin || customWin)) return;
    candidate.plan = plan.slice();
    if (costWin) best = candidate;
    if (countWin) few = candidate;
    if (timeWin) byDay.set(last,candidate);
    if (customWin) manual = candidate;
  };
  const coupled = suppliers.some((s) => s.minimum || (s.threshold && s.rate));
  // A pinned subset can have a different cheapest line even for the same supplier mask.
  const search = (choices) => {
    const count = choices.reduce((n,row) => n*row.length,1);
    const enumerate = coupled && count*choices.length <= 1500000;
    if (enumerate) {
      const positions = choices.map(() => 0);
      for (let n = 0; n < count; n++) {
        check(choices.map((row,i) => row[positions[i]]));
        for (let i = 0; i < positions.length && ++positions[i] === choices[i].length; i++) positions[i] = 0;
      }
    } else {
      // For fixed fees and unconditional discounts, the cheapest line in each supplier subset suffices.
      // With thresholds try both discount states, then move lines to reach each supplier's breakpoints.
      const full = (1 << suppliers.length)-1;
      for (const field of coupled ? ['base','net'] : ['base']) {
        const ranked = choices.map((row) => [...row].sort((a,b) => Number(a[field]-b[field])));
        for (let mask = 1; mask <= full; mask++) {
          const plan = [];
          for (const row of ranked) {
            const x = row.find((o) => mask & (1 << o.i));
            if (!x) break;
            plan.push(x);
          }
          if (plan.length !== choices.length) continue;
          check(plan);
          if (!coupled || mask !== full) continue;
          suppliers.forEach((s,i) => {
            const moved = plan.slice(), moves = [];
            let subtotal = 0n;
            ranked.forEach((row,j) => {
              if (plan[j].i === i) subtotal += plan[j].gross;
              else {
                const x = row.find((o) => o.i === i);
                if (x) moves.push({ x,j,cost:Number(x[field]-plan[j][field])/Number(x.gross) });
              }
            });
            moves.sort((a,b) => a.cost-b.cost);
            for (const { x,j } of moves) {
              moved[j] = x;
              if ([s.minimum,s.threshold].some((t) => subtotal < t && subtotal+x.gross >= t)) check(moved);
              subtotal += x.gross;
            }
          });
        }
      }
    }
    return !coupled || enumerate;
  };
  const exact = search(choices);
  if (pins.size && (!coupled || !exact)) {
    const restricted = choices.map((row,j) => pins.has(j) ? row.filter((x) => x.i === pins.get(j)) : row);
    if (restricted.every((row) => row.length)) search(restricted);
  }
  let fast = null, balance = null;
  if (timed && best) {
    fast = byDay.get(Math.min(...byDay.keys()));
    const deadline = Math.floor((best.days + fast.days) / 2);
    for (const plan of byDay.values()) {
      if (plan.days <= deadline && cheaper(plan,balance)) balance = plan;
    }
  }
  return { choices, best, single, missing, exact, few, fast, balance, timed, manual:pins.size ? manual : best };
}

// TAP-210. Compare complete plans only. Unknown dates never establish dominance.
export function purchaseAdvice(scenarios, selectedLabel) {
  const plans = scenarios.filter(([,p]) => p);
  if (!plans.length) return [];
  const [,base] = plans[0];
  const same = (a,b) => a.total === b.total && a.days === b.days && a.groups.length === b.groups.length;
  const dominates = (a,b) => a.days !== null && b.days !== null && !same(a,b) &&
    a.total <= b.total && a.days <= b.days && a.groups.length <= b.groups.length;
  const facts = [];
  for (const [label,p] of plans) {
    const selected = label === selectedLabel;
    const better = plans.find(([,q]) => dominates(q,p));
    // Keep a selected manual plan visible even if another plan would beat it on all metrics.
    if (!selected && (selectedLabel !== plans[0][0] || better ||
        facts.some((x) => same(x.plan,p)) || ((base.days === null || p.days === null) && p.groups.length >= base.groups.length))) continue;
    const extra = p.total-base.total;
    const saved = p.days === null || base.days === null ? null : base.days-p.days;
    const days = saved > 0 ? BigInt(saved) : null;
    facts.push({
      label, plan:p, extra, saved, fewer:base.groups.length-p.groups.length,
      tenths:base.total ? (extra*1000n+base.total/2n)/base.total : null,
      perDay:days ? (extra+days/2n)/days : null,
      better:better?.[0] ?? null
    });
  }
  return facts;
}

// TAP-211. All amounts in tiyn. Exposures overlap and must never be summed as losses.
export function purchaseRisks(result, selected, suppliers, deadline = null) {
  if (!selected || !result.best) return { risks:[], unpriced:0 };
  const { choices,best } = result;
  const risks = [], buckets = new Map();
  const goods = (p) => p.groups.reduce((v,g) => v+g.gross-g.discount,0n);
  const value = goods(selected);
  // A supplier unable to reach its minimum even with all matching items cannot be a fallback.
  const capacity = suppliers.map(() => 0n);
  for (const row of choices) {
    const max = new Map();
    for (const x of row) if (x.gross > (max.get(x.i) ?? 0n)) max.set(x.i,x.gross);
    for (const [i,amount] of max) capacity[i] += amount;
  }
  let unpriced = 0;
  for (const group of selected.groups) {
    const i = suppliers.findIndex((s) => s.name === group.name);
    const s = suppliers[i], net = group.gross-group.discount;
    const flag = (kind,high,amount,info = {}) => risks.push({ kind,high,amount,name:s.name,...info });
    if (value && net*10n >= value*7n) {
      flag('Share',net*10n >= value*9n,net,{ share:Number(net*1000n/value)/10 });
    }
    if (group.days === null) flag('Unknown',false,net);
    else if (deadline !== null && group.days > deadline) flag('Late',true,net,{ days:group.days-deadline });
    if (s.rate && s.threshold > group.gross) {
      const potential = selected.plan.reduce((v,x) => x.i === i ? v+x.gross-x.net : v,0n);
      if (potential) flag('Discount',false,potential,{ gap:s.threshold-group.gross });
    }
  }
  selected.plan.forEach((x,j) => {
    const supplier = suppliers[x.i], peers = new Map();
    for (const y of choices[j]) {
      if (y.i === x.i || capacity[y.i] < suppliers[y.i].minimum) continue;
      if (!peers.has(y.i) || peers.get(y.i) > y.gross) peers.set(y.i,y.gross);
    }
    const record = (kind,high,amount,reference = null) => {
      const key = [kind,x.i,high].join('/');
      if (!buckets.has(key)) buckets.set(key,{ kind,high,name:supplier.name,amount:0n,lines:[] });
      const b = buckets.get(key);
      b.amount += amount;
      b.lines.push({ j,sku:x.need.sku,unit:x.need.unit,gross:x.gross,reference,amount });
    };
    if (!peers.size) {
      const group = selected.groups.find((g) => g.name === supplier.name);
      record('Only',true,group.gross >= supplier.threshold ? x.net : x.gross);
    }
    if (peers.size < 2) { unpriced++; return; }
    // Twice the median avoids rounding when the sample size is even.
    const sorted = [...peers.values()].sort((a,b) => a < b ? -1 : a > b ? 1 : 0);
    const mid = sorted[Math.floor((sorted.length-1)/2)] + sorted[Math.floor(sorted.length/2)];
    const diff = x.gross*2n-mid, abs = diff < 0n ? -diff : diff;
    if (abs*4n >= mid) record(diff < 0n ? 'Low' : 'High',abs*2n >= mid,(abs+1n)/2n,(mid+1n)/2n);
  });
  risks.push(...buckets.values());
  const extra = selected.total-best.total;
  const freight = extra-(value-goods(best));
  if (extra > 0n && freight > 0n) {
    risks.push({ kind:'Freight',high:extra*10n >= best.total,amount:extra,
      freight,name:null });
  }
  risks.sort((a,b) => Number(b.high)-Number(a.high) || (a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1));
  return { risks,unpriced };
}

// TAP-213. Keep quantities and awards fixed. Price matching and a threshold
// exception are alternative requests. Freight is a separate, optional concession.
export function negotiationPlan(result,selected,suppliers,freeDelivery = true) {
  const rows = selected.groups.map((group) => {
    const i = suppliers.findIndex((s) => s.name === group.name);
    const terms = suppliers[i], current = group.gross-group.discount;
    const items = [];
    let gross = 0n, discount = 0n, exception = 0n;
    selected.plan.forEach((x,j) => {
      if (x.i !== i) return;
      const price = BigInt(x.offer.amount);
      let target = price;
      for (const other of result.choices[j]) {
        if (other.i !== i && BigInt(other.offer.amount) < target) target = BigInt(other.offer.amount);
      }
      const amount = (target*x.need.milli+500n)/1000n;
      gross += amount;
      discount += (amount*terms.rate+5000n)/10000n;
      exception += x.gross-x.net;
      items.push({ line:j, sku:x.offer.sku, unit:x.need.unit, qty:x.need.quantity, price, target });
    });
    const gap = terms.rate && group.gross < terms.threshold ? terms.threshold-group.gross : 0n;
    const match = gross >= terms.minimum ? current-gross+(gross >= terms.threshold ? discount : 0n) : 0n;
    const waiver = gap ? exception : 0n;
    const saving = match > waiver ? match : waiver;
    const strategy = saving === 0n ? 'ask' : match > waiver ? 'match' : 'waiver';
    const freight = freeDelivery ? group.fee : 0n;
    const sample = items.reduce((a,b) => a.price >= b.price ? a : b);
    return { name:group.name, items, strategy, saving, freight, fee:group.fee, gap,
      rate:terms.rate, gross:group.gross, goods:current-saving, total:saving+freight,
      example:gap ? { ...sample, units:(gap+sample.price-1n)/sample.price } : null };
  });
  rows.sort((a,b) => a.total === b.total ? 0 : a.total > b.total ? -1 : 1);
  const goods = rows.reduce((sum,x) => sum+x.saving,0n);
  const freight = rows.reduce((sum,x) => sum+x.freight,0n);
  return { rows, goods, freight, saving:goods+freight, target:selected.total-goods-freight };
}
