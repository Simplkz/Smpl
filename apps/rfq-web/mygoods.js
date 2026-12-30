// TAP-190: the supplier's own list of goods. It is a working list for answering requests, not a shop window: only the company sees it, and
// a buyer sees of it only what the supplier puts into an offer. A file is read in this browser; what it does not say stays unsaid.
import { act, api, base, can, company, dateText, errorText, loadReference, money, page, route, setFlash, state, submitting, unitName } from './app.js';
import { badge, button, check, emptyBox, field, h, input, noteBox, select, searchField, showErrors, t } from './ui.js';
import { headerWord, readQty, TOTAL, unitLookup } from './paste.js';
import { fromMinor, toMinor } from './shared.js';
import { MAX_FILE, readSheet, SheetError } from './sheet.js';

const PART = 500, SHOWN = 50;
const HEADERS = [
  ['unit', /^(ед|единица|единицы|өлшем|өлш|unit|units|uom)( |$)/],
  ['stock', /^(остаток|остатки|на складе|наличие|количество|кол во|қалдық|қоймада|саны|stock|in stock|qty|quantity)( |$)/],
  ['leadDays', /^(срок поставки|срок дн|срок|жеткізу мерзімі|мерзімі|lead time|lead days|delivery days)( |$)/],
  ['price', /^(цена|стоимость за ед|прайс|бағасы|баға|unit price|price)( |$)/],
  ['article', /^(артикул|код товара|код|sku|article|part number|артикулы)( |$)/],
  ['maker', /^(производитель|бренд|изготовитель|торговая марка|өндіруші|brand|manufacturer|maker)( |$)/],
  ['model', /^(модель|марка|үлгі|үлгісі|model)( |$)/],
  ['document', /^(документ|паспорт|сертификат|құжат|document|certificate)( |$)/],
  ['specs', /^(характеристик|характеристика|характеристики|описание|технические|гост|сипаттама|сипаттамасы|сипаттамалары|specs|specification|specifications|description)( |$)/],
  ['name', /^(наименование|название|товар|номенклатура|позиция|продукция|атауы|тауар|тауардың атауы|name|item|product)( |$)/],
];
const FOREIGN = /[$€₽¥]|usd|eur|rub|cny|руб|долл|евро|юан/i;
const LIMIT = { name: 300, maker: 120, model: 120, article: 120, specs: 2000, document: 200 };

function columnsOf(row) {
  const found = {}, prices = [], ignored = [];
  row.forEach((cell, i) => {
    const word = headerWord(cell);
    let kind = word && HEADERS.find(([, pattern]) => pattern.test(word))?.[0];
    if (kind === 'price' && FOREIGN.test(cell)) kind = null; // a price in another currency is not a price in tenge
    if (kind === 'price') prices.push(cell);
    if (kind && found[kind] === undefined) found[kind] = i; else if (word) ignored.push(cell);
  });
  return found.name !== undefined && Object.keys(found).length > 1 ? { found, prices, ignored } : null;
}
/** Tables of a file to rows of the list. A row that cannot be read is named with its number and left out. usual: the unit for rows without one. */
export function readGoodsTable(tables, units, usual = '') {
  const unitOf = unitLookup(units);
  for (const table of tables) {
    const head = table.slice(0, 30).findIndex((row) => columnsOf(row));
    if (head < 0) continue;
    const { found, prices, ignored } = columnsOf(table[head]), rows = [], wrong = [];
    if (prices.length > 1) return { error: 'prices', titles: prices };
    let noUnit = false;
    table.slice(head + 1).forEach((cells, i) => {
      const get = (kind) => (found[kind] === undefined ? '' : String(cells[found[kind]] ?? '').trim()), name = get('name'), no = head + i + 2;
      if (!name || TOTAL.test(name) || cells.filter((x) => String(x ?? '').trim()).length < 2) return;
      const out = { name }, bad = (code) => wrong.push({ row: no, name, code });
      const unit = get('unit') ? unitOf(get('unit'))?.code : usual;
      if (!unit) { noUnit ||= !get('unit'); return void bad('unit'); }
      out.unit = unit;
      for (const kind of ['maker', 'model', 'article', 'specs', 'document']) if (get(kind)) out[kind] = get(kind);
      if (Object.entries(LIMIT).some(([kind, most]) => (out[kind]?.length ?? 0) > most)) return void bad('long');
      if (get('price')) { const minor = toMinor(get('price').replace(/\s*(₸|тг\.?|тенге|kzt)$/i, '')); if (!minor || minor === '0') return void bad('price'); out.priceMinor = minor; }
      if (get('stock')) { const qty = /^0+([.,]0+)?$/.test(get('stock')) ? '0' : readQty(get('stock')); if (qty === null) return void bad('stock'); out.stock = qty; }
      if (get('leadDays')) { const days = /^(\d{1,3})( ?(дн|дней|день|дня|күн|days?)\.?)?$/i.exec(get('leadDays'))?.[1]; if (days === undefined || Number(days) > 365) return void bad('leadDays'); out.leadDays = Number(days); }
      rows.push(out);
    });
    return { rows, wrong, ignored, noUnit };
  }
  return { error: 'columns' };
}

const about = (x) => [x.maker, x.model, x.article].filter(Boolean).join(', ');
const vatChoice = (value) => select('vat', [['', t('mgVatNo')], ['yes', t('opVat')], ['no', t('opNoVat')]], value === true ? 'yes' : value === false ? 'no' : '');
const vatOf = (value) => (value ? { vatIncluded: value === 'yes' } : {});

/** One item by hand. The dates of the price and the stock are renewed only when they are named anew or confirmed. */
function itemForm(x, done) {
  const units = state.ref.units.map((u) => [u.code, unitName(u.code)]), text = (name, most, extra) => input(name, 'text', x?.[name] ?? '', { maxlength: most, autocomplete: 'off', ...extra });
  const fresh = x ? h('input', { name: 'fresh' }) : null;
  const form = h('form', { novalidate: true, class: x ? null : 'panel' }, x ? null : h('h2', null, t('mgAdd')), field(t('itemName'), text('name', 300, { required: true })),
    h('div', { class: 'grid2' }, field(t('dk_maker'), text('maker', 120), { optional: true }), field(t('dk_model'), text('model', 120), { optional: true }), field(t('dk_article'), text('article', 120), { optional: true }), field(t('unit'), select('unit', units, x?.unit ?? 'pcs'))),
    field(t('specs'), h('textarea', { name: 'specs', maxlength: 2000, rows: 3 }, x?.specs ?? ''), { optional: true }),
    h('div', { class: 'grid2' }, field(t('priceTenge'), input('price', 'text', fromMinor(x?.priceMinor), { inputmode: 'decimal', maxlength: 16 }), { optional: true }), field(t('mgVat'), vatChoice(x?.vatIncluded)),
      field(t('mgStock'), input('stock', 'text', x?.stock ?? '', { inputmode: 'decimal', maxlength: 16 }), { optional: true }), field(t('leadDays'), input('leadDays', 'number', x?.leadDays ?? '', { min: 0, max: 365, inputmode: 'numeric' }), { optional: true })),
    field(t('eqDocument'), text('document', 200), { optional: true, hint: t('eqDocumentHint') }), fresh ? check(t('mgFresh'), fresh) : null,
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('save'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = (name) => form.elements[name].value.trim(), errors = [], price = value('price') ? toMinor(value('price')) : null, stock = /^0+$/.test(value('stock')) ? '0' : value('stock') ? readQty(value('stock')) : '';
    if (!value('name')) errors.push({ name: 'name', message: t('errRequired') });
    if (value('price') && (!price || price === '0')) errors.push({ name: 'price', message: t('errField') });
    if (stock === null) errors.push({ name: 'stock', message: t('errField') });
    if (value('leadDays') && !(/^\d{1,3}$/.test(value('leadDays')) && Number(value('leadDays')) <= 365)) errors.push({ name: 'leadDays', message: t('errField') });
    if (errors.length) return showErrors(form, errors);
    const item = { ...(x ? { id: x.id, ...(fresh.checked ? { fresh: true } : {}) } : {}), name: value('name'), unit: value('unit'), ...Object.fromEntries(['maker', 'model', 'article', 'specs', 'document'].map((name) => [name, value(name)]).filter(([, v]) => v)),
      ...(price ? { priceMinor: price } : {}), ...vatOf(value('vat')), ...(stock ? { stock } : {}), ...(value('leadDays') ? { leadDays: Number(value('leadDays')) } : {}) };
    submitting(form, async () => { await api('POST', `${base()}/supplier-goods`, { items: [item] }); setFlash(t('saved')); done(); });
  });
  return form;
}

function filePanel() {
  const units = state.ref.units, file = h('input', { type: 'file', name: 'goodsFile', accept: '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const usual = field(t('mgUsualUnit'), select('usualUnit', units.map((u) => [u.code, unitName(u.code)]), '', { placeholder: t('mgUnitPick') })), vat = vatChoice();
  const status = h('p', { role: 'status' }), preview = h('div'), add = button('', { hidden: true, 'data-goods-add': '' });
  let tables = null, ready = [];
  usual.hidden = true;
  const show = () => {
    const x = readGoodsTable(tables, units, usual.querySelector('select').value);
    ready = x.rows ?? [];
    preview.replaceChildren();
    add.hidden = !ready.length;
    if (x.error) { status.textContent = x.error === 'prices' ? t('ofPrices', { text: x.titles.join(', ') }) : t('mgColumns'); return; }
    usual.hidden = !(x.noUnit || usual.querySelector('select').value);
    status.textContent = [t('mgFound', { n: ready.length }), x.wrong.length ? t('mgWrong', { n: x.wrong.length }) : ''].filter(Boolean).join(' ');
    add.textContent = t('mgTake', { n: ready.length });
    const cell = (key, value) => h('td', { 'data-label': t(key) }, value || '-');
    preview.replaceChildren(...[x.ignored.length ? h('p', { class: 'hint' }, `${t('pasteIgnored')} ${x.ignored.slice(0, 12).join(', ')}`) : null,
      x.wrong.length ? h('ul', { class: 'plain check-list' }, x.wrong.slice(0, 20).map((w) => h('li', { class: 'file-wrong' }, `${t('ofRow')} ${w.row}. ${w.name}: ${t(`mgBad_${w.code}`)}`))) : null,
      ready.length ? h('table', { class: 'stack' }, h('thead', null, h('tr', null, ['itemName', 'mgWhat', 'unit', 'priceTenge', 'mgStock', 'leadDays'].map((key) => h('th', { scope: 'col' }, t(key))))),
        h('tbody', null, ready.slice(0, 20).map((r) => h('tr', null, h('th', { scope: 'row', 'data-label': t('itemName') }, r.name), cell('mgWhat', about(r)), cell('unit', unitName(r.unit)), cell('priceTenge', r.priceMinor && money(r.priceMinor)), cell('mgStock', r.stock), cell('leadDays', r.leadDays === undefined ? '' : String(r.leadDays)))))) : null,
      ready.length > 20 ? h('p', { class: 'hint' }, t('hmShown', { n: 20, all: ready.length })) : null].filter(Boolean));
  };
  usual.addEventListener('change', show);
  file.addEventListener('change', async () => {
    tables = null; ready = []; add.hidden = true; usual.hidden = true; preview.replaceChildren(); status.textContent = '';
    const [chosen] = file.files;
    if (!chosen) return;
    try {
      if (chosen.size > MAX_FILE) throw new SheetError('big');
      tables = await readSheet(await chosen.arrayBuffer());
      show();
    } catch (error) { status.textContent = t(`ofFile_${error instanceof SheetError ? error.message : 'broken'}`); }
  });
  add.addEventListener('click', () => act(add, async () => {
    const items = ready.map((x) => ({ ...x, ...(x.priceMinor ? vatOf(vat.value) : {}) })), sum = { added: 0, changed: 0 };
    for (let i = 0; i < items.length; i += PART) { const got = await api('POST', `${base()}/supplier-goods`, { items: items.slice(i, i + PART) }); sum.added += got.added; sum.changed += got.changed; }
    setFlash(t('mgDone', { added: sum.added, changed: sum.changed }));
  }));
  return h('details', { class: 'panel paste' }, h('summary', null, t('mgFile')), h('p', { class: 'hint' }, t('mgFileLead')), field(t('ofFile'), file, { hint: t('ofFileHint') }), h('div', { class: 'grid2' }, field(t('mgVatFile'), vat), usual), status, preview, h('div', { class: 'actions' }, add));
}

export async function myGoodsPage() {
  if (!company().isSupplier) return page(t('navMyGoods'), h('p', null, t('supplierOnly')));
  if (!can('sell')) return page(t('navMyGoods'), h('p', { class: 'muted' }, t('mgLead')), h('p', { class: 'hint' }, t('roleCannot')));
  const params = new URLSearchParams(location.hash.split('?')[1] ?? ''), q = (params.get('q') ?? '').trim();
  const load = (skip) => api('GET', `${base()}/supplier-goods?${new URLSearchParams({ q, skip: String(skip) })}`);
  const [first] = await Promise.all([load(0), loadReference()]);
  const list = h('ul', { class: 'cards rows' }), more = button(t('showMore'), { class: 'btn btn-secondary' });
  let got = 0;
  const row = (x) => {
    const edit = h('details', { class: 'goods-edit' }, h('summary', { class: 'btn btn-secondary btn-sm' }, t('mgEdit'), h('span', { class: 'sr-only' }, `: ${x.name}`)));
    edit.addEventListener('toggle', () => { if (edit.open && edit.children.length === 1) edit.append(itemForm(x, route)); });
    return h('li', { class: 'card', 'data-goods-id': x.id }, h('h2', null, x.name), h('p', { class: 'badges' }, x.priceMinor && x.priceOld ? badge('warn', t('dkPriceOld')) : null, x.stockOld ? badge('warn', t('mgStockOld')) : null),
      h('p', { class: 'meta' }, about(x) ? h('span', null, about(x)) : null, h('span', null, x.priceMinor ? `${money(x.priceMinor)} / ${unitName(x.unit)}${x.vatIncluded === null ? '' : `, ${t(x.vatIncluded ? 'opVat' : 'opNoVat')}`}, ${dateText(x.priceAt)}` : `${t('dkNoPrice')}, ${unitName(x.unit)}`),
        x.stock === null ? null : h('span', null, `${t('mgStock')}: ${x.stock}, ${dateText(x.stockAt)}`), x.leadDays === null ? null : h('span', null, `${t('leadDays')}: ${t('leadDaysShort', { n: x.leadDays })}`), x.document ? h('span', null, x.document) : null),
      x.specs ? h('p', { class: 'hint' }, x.specs) : null, edit, button(t('mgDrop'), { class: 'btn btn-quiet btn-sm', 'aria-label': `${t('mgDrop')}: ${x.name}`, onclick: (event) => { if (confirm(t('mgDropSure', { name: x.name }))) act(event.currentTarget, async () => { await api('DELETE', `${base()}/supplier-goods/${x.id}`); setFlash(t('mgDropped')); }); } }));
  };
  const put = ({ items }) => { items.forEach((x) => list.append(row(x))); got += items.length; more.hidden = items.length < SHOWN; };
  more.addEventListener('click', async () => { const from = got; more.disabled = true; try { put(await load(got)); list.children[from]?.querySelector('summary')?.focus(); } catch (error) { setFlash(errorText(error), 'warn'); } more.disabled = false; });
  const find = h('form', { class: 'panel', role: 'search', novalidate: true }, searchField(t('mgFind'), 'q', q), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('applyFilter')), q ? h('a', { class: 'btn btn-quiet', href: '#/my-goods' }, t('resetFilter')) : null));
  find.addEventListener('submit', (event) => { event.preventDefault(); location.hash = `#/my-goods${find.q.value.trim() ? `?q=${encodeURIComponent(find.q.value.trim())}` : ''}`; });
  put(first);
  page(t('navMyGoods'), h('p', { class: 'muted' }, t('mgLead')), noteBox('', t('mgPrivate')), filePanel(), h('details', { class: 'paste' }, h('summary', null, t('mgAdd')), itemForm(null, route)),
    first.all || q ? find : null, first.items.length ? [h('p', { class: 'hint', role: 'status' }, t('mgCount', { n: first.all })), list, h('div', { class: 'actions' }, more)] : emptyBox(t(q ? 'mgNone' : 'mgEmpty')));
}
