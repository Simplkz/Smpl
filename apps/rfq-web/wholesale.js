// TAP-059 (CR-001, W9): the Wholesale screens - goods, price lists, catalog, selection and supply requests. app.js loads this
// file only when the server says the module is on. Prices, minimums and states come from the server; nothing is decided here.
// app.js and this file import each other: only the texts are added at the top level.
import {
  act, announce, api, base, button, can, categoryName, check, cityName, company, dateText, dateTimeText, field, FIELD_LABELS, fromMinor, go, h, icon, input,
  loadReference, money, named, page, reportForm, required, route, safeGet, safeSet, select, setFlash, showErrors, state, submitting, T, t, toMinor, unitName,
} from './app.js';
import { keepButton, steps } from './cabinet.js';
import { W, W_FIELDS } from './wholesale-i18n.js';

Object.assign(T, W);
Object.assign(FIELD_LABELS, W_FIELDS);

const fileType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// Windows names a CSV differently from computer to computer, so the extension is looked at.
const typeOf = (file) => (/\.(csv|txt)$/i.test(file.name) ? 'text/csv' : fileType);
const importFields = ['sku', 'nameRu', 'sellUnit', 'price', 'categoryCode', 'nameKk', 'gtin', 'brand', 'packSize', 'baseUnit', 'minQty', 'orderMultiple', 'availability'];
const availabilities = ['in_stock', 'to_order', 'unavailable'];
const vats = ['included', 'excluded', 'not_applicable'];
const states = ['SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED', 'SUPPLIER_CONFIRMED', 'CLOSED_EXTERNALLY', 'REJECTED', 'CANCELLED', 'EXPIRED'];

// ---------- Small parts ----------
const ws = (path) => `${base()}/wholesale/${path}`;
const query = () => new URLSearchParams(location.hash.split('?')[1] ?? '');
const goodsName = (g) => (state.lang === 'kk' && g.nameKk) || g.nameRu;
const number = (qty) => (state.lang === 'en' ? String(qty) : String(qty).replace('.', ','));
const quantity = (qty, unit) => `${number(qty)} ${unitName(unit)}`;
const typed = (text) => String(text).replace(/\s/g, '').replace(',', '.');
const dayName = (day) => t(`wsDay_${'abcdefg'[day - 1]}`);
const badge = (text, kind = '') => h('span', { class: `badge ${kind}`.trim() }, text);
const stateBadge = (value) => badge(t(`ws_${value}`), { SUPPLIER_CONFIRMED: 'badge-ok', PROPOSED_CHANGE: 'badge-warn', SUBMITTED: 'badge-brand', UNDER_REVIEW: 'badge-brand', BUYER_CONFIRMED: 'badge-brand' }[value]);
const stockBadge = (value) => badge(t(`ws_${value}`), { in_stock: 'badge-ok', to_order: 'badge-warn' }[value]);
const hidden = (text) => h('span', { class: 'sr-only' }, text);
const submit = (text, kind = '') => h('button', { type: 'submit', class: `btn ${kind}`.trim() }, text);
const link = (href, text, kind = 'btn-secondary') => h('a', { class: `btn ${kind}`.trim(), href }, text);
const cell = (label, attrs, ...children) => h('td', { 'data-label': label, ...attrs }, h('div', null, children));
const table = (columns, rows) => h('table', { class: 'stack panel' },
  h('thead', null, h('tr', null, columns.map(([label, kind]) => h('th', { scope: 'col', class: kind }, label)))), h('tbody', null, rows));
const vatSelect = (value) => field(t('wsVat'), select('vat', vats.map((v) => [v, t(`wsVat_${v}`)]), value ?? undefined, value ? {} : { placeholder: t('wsMapNone') }));

/** A page of the module: what the section is stands on each of them. */
function wpage(title, ...content) {
  return page(title, ...content, h('p', { class: 'hint ws-note' }, t('wsTest')));
}
/** Where a notification of Wholesale leads; the person is already acting for its company. */
export function wholesaleNoticeTarget(n) {
  if (n.kind === 'ws_report_decided') return '#/wholesale/reports';
  if (n.kind === 'ws_prices_asked') return '#/wholesale/prices';
  if (n.listingId) return can('sell') ? `#/wholesale/goods/${n.listingId}` : '#/wholesale/goods?status=archived';
  return `#/wholesale/${pathOf(n.side)}/${n.requestId}`;
}
/** For a moderator: hidden goods can be given back to the seller, with a reason. */
export function restorePart(r) {
  if (r.restoredAt) return h('p', { class: 'notice' }, `${t('wsRestoredAt', { date: dateTimeText(r.restoredAt) })}: ${r.restoreReason}`);
  const form = h('form', { novalidate: true }, field(t('wsHiddenWhy'), input('reason', 'text', '', { maxlength: '500', autocomplete: 'off' }), { hint: t('decisionReasonHint') }),
    h('div', { class: 'actions' }, submit(t('wsRestore'), 'btn-secondary')));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const reason = form.elements.reason.value.trim();
    if ([...reason].length < 3) return showErrors(form, [{ name: 'reason', message: t('decisionReasonHint') }]);
    submitting(form, async () => { await api('POST', `/v1/moderation/wholesale/reports/${r.id}/restore`, { reason }); setFlash(t('wsRestored')); route(); });
  });
  return h('details', null, h('summary', null, t('wsRestore')), form);
}
const complain = (target, kind) => (can('act') ? reportForm(target, { path: 'wholesale/reports', kind }) : null);
/** The server's reason in the person's words; null leaves the general text of app.js. */
export function wholesaleError(error) {
  if (!location.hash.startsWith('#/wholesale')) return null;
  const { status, body } = error;
  const about = body.goods ? `${body.goods}: ` : '';
  if (status === 413) return t('wsErr_size');
  if (status === 409 && T[`wsErr_${body.message}`]) return about + t(`wsErr_${body.message}`);
  if (status !== 400) return null;
  if (body.field === 'gtin' && !body.reason) return t('wsWhy_gtin');
  return T[`wsWhy_${body.reason}`] ? about + t(`wsWhy_${body.reason}`) : null;
}
function pager(path, total, size) {
  const params = query();
  const at = Number(params.get('page') ?? 0);
  const all = Math.ceil(total / size);
  if (all < 2) return null;
  const to = (n, text) => { params.set('page', n); return link(`#${path}?${params}`, text); };
  return h('nav', { class: 'actions pager', 'aria-label': t('wsPageOf', { n: at + 1, all }) },
    at ? to(at - 1, t('wsPrev')) : null, h('span', { class: 'muted' }, t('wsPageOf', { n: at + 1, all })), at + 1 < all ? to(at + 1, t('wsNext')) : null);
}
/** A search form that keeps its fields in the address. */
function finder(path, names, ...fields) {
  const params = query();
  const form = h('form', { class: 'panel', role: 'search', 'aria-label': t('filters') }, fields,
    h('div', { class: 'actions' }, submit(t('applyFilter')), params.size ? link(`#${path}`, t('resetFilter'), 'btn-quiet') : null));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (form.elements.from?.value && form.elements.to?.value && form.elements.from.value > form.elements.to.value) return showErrors(form, [{ name: 'to', message: t('wsRangeWrong') }]);
    const next = new URLSearchParams();
    for (const name of names) {
      const value = (form.elements[name]?.value ?? params.get(name) ?? '').trim();
      if (value) next.set(name, value);
    }
    const target = `#${path}${next.size ? `?${next}` : ''}`;
    if (location.hash === target) route(); else go(target);
  });
  return form;
}
const searchField = () => field(t('listSearch'), input('q', 'search', query().get('q') ?? '', { maxlength: '100', autocomplete: 'off' }), { hint: t('wsFind') });
const search = (names) => { const from = query(); const to = new URLSearchParams(); for (const name of names) if (from.get(name)) to.set(name, from.get(name)); return to; };

function categorySelect(name, value, placeholder) {
  const all = state.ref.categories.filter((c) => c.kind === 'goods');
  return h('select', { name }, h('option', { value: '' }, placeholder),
    all.filter((c) => !c.parentCode).map((group) => h('optgroup', { label: named(group.name) },
      all.filter((c) => c.parentCode === group.code).map((c) => h('option', { value: c.code, selected: c.code === value }, named(c.name))))));
}
const unitSelect = (name, value) => select(name, state.ref.units.map((u) => [u.code, named(u.name)]), value, value ? {} : { placeholder: t('wsMapNone') });

/** The place the selection is for; the choice is kept on this device. */
async function places() {
  const { items } = await api('GET', ws('locations'));
  const saved = safeGet('proffer-ws-place');
  return { items, current: items.find((x) => x.id === saved) ?? items[0] };
}
function placeSelect({ items, current }, after) {
  const node = select('place', items.map((x) => [x.id, x.name]), current.id);
  node.addEventListener('change', () => { safeSet('proffer-ws-place', node.value); after?.(node.value); });
  return field(t('wsPlaceFor'), node);
}
const needPlace = () => h('div', { class: 'panel' }, h('p', null, t('wsPlaceNeed')),
  can('admin') ? h('div', { class: 'actions' }, link('#/wholesale/places', t('wsAddPlace'), '')) : h('p', null, t('wsPlaceAsk')));
const refuse = (side) => wpage(t(side === 'buyer' ? 'wsBuy' : 'wsSell'), h('p', null, t(side === 'buyer' ? 'buyerOnly' : 'supplierOnly')));
const buyer = (render) => (match) => (company().isBuyer ? render(match) : refuse('buyer'));
const seller = (render) => (match) => (company().isSupplier ? render(match) : refuse('seller'));

// ---------- Goods ----------
async function goodsPage() {
  await loadReference();
  const status = query().get('status') === 'archived' ? 'archived' : 'active';
  const params = search(['q', 'page']);
  params.set('status', status);
  const [{ total, items }, { terms }] = await Promise.all([api('GET', ws(`listings?${params}`)), api('GET', ws('terms'))]);
  wpage(t('wsGoods'),
    can('sell') ? h('div', { class: 'actions' }, link('#/wholesale/import', t('wsImport'), ''), link('#/wholesale/goods/new', t('wsAddGoods'))) : null,
    terms ? null : h('p', { class: 'notice notice-warn' }, t('wsTermsNeed'), ' ', h('a', { href: '#/wholesale/terms' }, t('wsTerms'))),
    h('nav', { class: 'actions', 'aria-label': t('wsState') }, [['active', 'wsOnSale'], ['archived', 'wsArchived']].map(([code, key]) =>
      h('a', { class: 'btn btn-quiet', href: `#/wholesale/goods?status=${code}`, 'aria-current': code === status ? 'true' : null }, t(key)))),
    finder('/wholesale/goods', ['q', 'status'], searchField()),
    h('p', { class: 'muted', role: 'status' }, t('wsFound', { n: total })),
    items.length ? table([[t('itemName')], [t('wsPrice'), 'num'], [t('wsAvailability')], [t('category')]], items.map((g) => h('tr', null,
      cell(t('itemName'), null, can('sell') ? h('a', { href: `#/wholesale/goods/${g.id}` }, goodsName(g)) : goodsName(g),
        h('div', { class: 'hint' }, [`${t('wsSku')} ${g.sku}`, g.brand].filter(Boolean).join(', '))),
      cell(t('wsPrice'), { class: 'num' }, g.basePrices.length ? [money(g.basePrices[0].priceMinor), h('div', { class: 'hint' }, t('wsPer', { unit: unitName(g.sellUnit) }))] : badge(t('wsNoPrice'), 'badge-warn')),
      cell(t('wsAvailability'), null, stockBadge(g.availability)),
      cell(t('category'), null, categoryName(g.categoryCode))))) : h('p', { class: 'panel' }, t(query().get('q') || status === 'archived' ? 'wsNothing' : 'wsGoodsEmpty')),
    pager('/wholesale/goods', total, 50));
}

async function goodsForm(id) {
  if (!can('sell')) return wpage(t('wsGoods'), h('p', null, t('errForbidden')));
  await loadReference();
  const [g, lists] = await Promise.all([id ? api('GET', ws(`listings/${id}`)) : {}, api('GET', ws('price-lists'))]);
  const baseList = lists.items.find((l) => l.kind === 'base');
  const prices = g.basePrices ?? [];
  const was = fromMinor(prices[0]?.priceMinor);
  const text = (name, key, extra = {}, options) => field(t(key), input(name, 'text', g[name], { autocomplete: 'off', ...extra }), options);
  const form = h('form', { class: 'panel', novalidate: true },
    text('nameRu', 'wsNameRu', { maxlength: '200', required: true }), text('nameKk', 'wsNameKk', { maxlength: '200' }, { optional: true }),
    h('div', { class: 'grid2' }, text('sku', 'wsSku', { maxlength: '64', required: true }), text('brand', 'wsBrand', { maxlength: '100' }, { optional: true })),
    text('gtin', 'wsGtin', { maxlength: '14', inputmode: 'numeric' }, { hint: t('wsGtinHint'), optional: true }),
    field(t('category'), categorySelect('categoryCode', g.categoryCode, t('wsMapNone'))),
    h('div', { class: 'grid2' }, field(t('wsSellUnit'), unitSelect('sellUnit', g.sellUnit)), field(t('wsBaseUnit'), unitSelect('baseUnit', g.baseUnit), { optional: true })),
    text('packSize', 'wsPackSize', { inputmode: 'decimal', value: g.packSize ?? '1' }, { hint: t('wsPackHint') }),
    h('div', { class: 'grid2' }, text('minQty', 'wsMinQty', { inputmode: 'decimal', value: g.minQty ?? '1' }), text('orderMultiple', 'wsMultiple', { inputmode: 'decimal', value: g.orderMultiple ?? '1' })),
    h('p', { class: 'hint' }, t('wsMultipleHint')),
    field(t('wsAvailability'), select('availability', availabilities.map((x) => [x, t(`ws_${x}`)]), g.availability ?? 'in_stock')),
    // Prices for larger quantities live in the base price list: this form would replace them with one price.
    prices.length > 1 ? h('p', null, `${t('wsBasePrice')}: `, h('a', { href: `#/wholesale/prices/${baseList.id}?q=${encodeURIComponent(g.sku)}` }, prices.map((p) => money(p.priceMinor)).join(' / ')))
      : h('div', { class: 'grid2' }, field(t('wsBasePrice'), input('price', 'text', was, { inputmode: 'decimal', autocomplete: 'off' }), { hint: t('wsNoPriceHint') }), baseList ? null : vatSelect()),
    h('div', { class: 'actions' }, submit(t('save')), link('#/wholesale/goods', t('cancel'), 'btn-quiet')));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['nameRu', 'sku', 'categoryCode', 'sellUnit']);
    const price = form.elements.price?.value.trim();
    const minor = price ? toMinor(price) : null;
    if (price && (!minor || minor === '0')) errors.push({ name: 'price', message: t('wsWhy_number') });
    if (price && form.elements.vat && !form.elements.vat.value) errors.push({ name: 'vat', message: t('errRequired') });
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      const body = {};
      for (const name of ['nameRu', 'nameKk', 'sku', 'brand', 'gtin']) body[name] = form.elements[name].value.trim() || null;
      for (const name of ['categoryCode', 'sellUnit', 'availability']) body[name] = form.elements[name].value;
      body.baseUnit = form.elements.baseUnit.value || body.sellUnit;
      for (const name of ['packSize', 'minQty', 'orderMultiple']) body[name] = typed(form.elements[name].value) || '1';
      if (minor && price !== was) { body.basePriceMinor = minor; if (form.elements.vat) body.vat = form.elements.vat.value; }
      await api(id ? 'PUT' : 'POST', ws(id ? `listings/${id}` : 'listings'), body);
      setFlash(t('saved'));
      go('#/wholesale/goods');
    });
  });
  const active = g.status !== 'archived';
  const toggle = id && !g.hiddenReason ? button(t(active ? 'wsWithdraw' : 'wsReturn'), { class: active ? 'btn btn-danger' : 'btn btn-secondary' }) : null;
  toggle?.addEventListener('click', () => act(toggle, async () => { await api('PUT', ws(`listings/${id}`), { status: active ? 'archived' : 'active' }); setFlash(t('saved')); }));
  wpage(t(id ? 'wsEditGoods' : 'wsAddGoods'), g.hiddenReason ? h('div', { class: 'notice notice-warn' }, h('p', null, h('b', null, t('wsHidden'))), h('p', null, `${t('wsHiddenWhy')}: ${g.hiddenReason}`), h('p', null, t('wsHiddenHint'))) : null, form, toggle ? h('div', { class: 'actions' }, toggle) : null);
}

// ---------- Import ----------
async function importPage() {
  if (!can('sell')) return wpage(t('wsImport'), h('p', null, t('errForbidden')));
  await loadReference();
  const [lists, past] = await Promise.all([api('GET', ws('price-lists')), api('GET', ws('imports'))]);
  const baseList = lists.items.find((l) => l.kind === 'base');
  const result = h('div', { 'aria-live': 'polite' });
  const mapping = h('div');
  let columns = null;
  const file = input('file', 'file', '', { accept: `.xlsx,.csv,${fileType},text/csv`, required: true });
  const form = h('form', { class: 'panel', novalidate: true },
    field(t('wsFile'), file, { hint: t('wsFileHint') }), vatSelect(baseList?.vat),
    field(t('wsDefaultCategory'), categorySelect('categoryCode', '', t('wsMapNone')), { optional: true }),
    mapping, h('div', { class: 'actions' }, submit(t('wsCheckFile')), link('#/wholesale/goods', t('cancel'), 'btn-quiet')));
  file.addEventListener('change', () => { columns = null; mapping.replaceChildren(); result.replaceChildren(); });

  const send = (path, extra = {}) => {
    const params = new URLSearchParams({ vat: form.elements.vat.value, ...extra });
    if (form.elements.categoryCode.value) params.set('category', form.elements.categoryCode.value);
    if (columns) {
      const chosen = [...mapping.querySelectorAll('select')].filter((s) => s.value !== '').map((s) => `${s.name.slice(4)}:${s.value}`);
      if (chosen.length) params.set('columns', chosen.join(','));
    }
    return api('POST', ws(`${path}?${params}`), file.files[0], { 'Content-Type': typeOf(file.files[0]) });
  };
  const label = (name) => t(name === 'categoryCode' ? 'category' : W_FIELDS[name]);
  function drawMapping(found) {
    columns = found.columns;
    const options = [['', t('wsMapNone')], ...found.headers.map((title, i) => [String(i), title || String(i + 1)])];
    mapping.replaceChildren(h('details', { class: 'report', open: found.missing.length > 0 }, h('summary', null, t('wsMapTitle')),
      found.missing.length ? h('p', { class: 'notice notice-warn' }, t('wsMapLead')) : null,
      h('div', { class: 'grid2' }, importFields.map((name) => field(label(name), select(`map-${name}`, options, name in found.columns ? String(found.columns[name]) : ''),
        { optional: !['sku', 'nameRu', 'sellUnit', 'price'].includes(name) })))));
  }
  function drawResult(found) {
    if (found.missing.length) { result.replaceChildren(); mapping.querySelector('select')?.focus(); return; }
    const some = found.errors.length > 0;
    const write = button(t(some ? 'wsWriteSome' : 'wsWrite'));
    write.addEventListener('click', () => act(write, async () => {
      const done = await send('imports', some ? { skipErrors: 'yes' } : {});
      setFlash(t('wsWritten', { created: done.created, updated: done.updated }));
      location.hash = '#/wholesale/goods';
    }));
    const heading = h('h2', { tabindex: '-1' }, t('wsPreview'));
    result.replaceChildren(h('section', { class: 'panel' }, heading,
      h('p', null, t('wsPreviewCount', { created: found.created, updated: found.updated, errors: found.errors.length }), ' ', t('wsNothingWritten')),
      found.created + found.updated ? h('div', { class: 'actions' }, write) : null),
      some ? table([[t('wsRow')], [t('wsWhatWrong')]], found.errors.map((e) => h('tr', null, cell(t('wsRow'), null, String(e.row)),
        cell(t('wsWhatWrong'), null, `${label(e.field) ?? e.field}: ${T[`wsWhy_${e.reason}`] ? t(`wsWhy_${e.reason}`) : e.field === 'gtin' ? t('wsWhy_gtin') : t('errField')}`)))) : null);
    heading.focus();
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['file', 'vat']);
    if (file.files[0]?.size > 512 * 1024) errors.push({ name: 'file', message: t('wsErr_size') });
    if (errors.length) return showErrors(form, errors);
    form.querySelector('.error-summary')?.remove();
    submitting(form, async () => { const found = await send('imports/preview'); drawMapping(found); drawResult(found); });
  });
  wpage(t('wsImport'),
    h('section', { class: 'panel' }, h('h2', null, t('wsColumnsTitle')), h('p', null, t('wsColumnsNeed')), h('p', null, t('wsColumnsMore')), h('p', null, t('wsUnitsKnown')), h('p', { class: 'hint' }, t('wsColumnsOther'))),
    form, result,
    past.items.length ? h('section', null, h('h2', null, t('wsPastImports')), h('ul', { class: 'cards' }, past.items.map((i, at) => {
      const undo = button(t('wsUndo'), { class: 'btn btn-quiet' });
      undo.addEventListener('click', () => act(undo, async () => { await api('POST', ws(`imports/${i.id}/undo`)); setFlash(t('wsUndoDone')); }));
      return h('li', { class: 'card' }, h('h3', null, dateTimeText(i.at)), h('p', { class: 'muted' }, t('wsImportLine', i)),
        i.undoneAt ? badge(t('wsUndone')) : at === 0 ? h('div', { class: 'actions card-actions' }, undo) : null);
    }))) : null);
}

// ---------- Prices and clients ----------
async function pricesPage() {
  const [{ groups, clients }, { items: lists }] = await Promise.all([api('GET', ws('clients')), api('GET', ws('price-lists'))]);
  const sells = can('sell');
  function listPart(kind, targetId, found) {
    const facts = found ? h('p', { class: 'meta' }, h('span', null, t('wsListGoods', { n: found.listings })), h('span', null, `${t('wsVat')}: ${t(`wsVat_${found.vat}`)}`),
      found.validUntil ? h('span', null, found.expired ? t('wsListExpired') : t('wsListUntil', { date: dateText(found.validUntil) })) : null) : null;
    if (!sells) return facts;
    const form = h('form', { novalidate: true }, h('div', { class: 'grid2' }, vatSelect(found?.vat ?? lists.find((l) => l.kind === 'base')?.vat),
      kind === 'base' ? null : field(t('validUntil'), input('validUntil', 'date', found?.validUntil ?? ''), { optional: true })), h('div', { class: 'actions' }, submit(t('save'), 'btn-secondary')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const errors = required(form, ['vat']);
      if (errors.length) return showErrors(form, errors);
      submitting(form, async () => {
        const { id } = await api('PUT', ws('price-lists'), { kind, targetId, vat: form.elements.vat.value, validUntil: form.elements.validUntil?.value || null });
        go(`#/wholesale/prices/${id}`);
      });
    });
    return [facts, found ? h('div', { class: 'actions card-actions' }, link(`#/wholesale/prices/${found.id}`, t('wsOpenPrices'))) : null,
      h('details', { class: 'report' }, h('summary', null, t(found ? 'edit' : 'wsCreateList')), form)];
  }
  const groupForm = h('form', { class: 'panel', novalidate: true }, field(t('wsGroupName'), input('groupName', 'text', '', { maxlength: '100', autocomplete: 'off' })), h('div', { class: 'actions' }, submit(t('wsAddGroup'), 'btn-secondary')));
  groupForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(groupForm, ['groupName']);
    if (errors.length) return showErrors(groupForm, errors);
    submitting(groupForm, async () => { await api('POST', ws('groups'), { name: groupForm.elements.groupName.value.trim() }); setFlash(t('saved')); route(); });
  });
  wpage(t('wsPrices'), h('p', null, t('wsPricesLead')),
    h('section', { class: 'panel' }, h('h2', null, t('wsList_base')), listPart('base', null, lists.find((l) => l.kind === 'base'))),
    h('h2', null, t('wsGroups')),
    groups.length ? h('ul', { class: 'cards' }, groups.map((g) => h('li', { class: 'card' }, h('h3', null, g.name), listPart('group', g.id, lists.find((l) => l.groupId === g.id))))) : h('p', { class: 'muted' }, t('wsGroupsEmpty')),
    sells ? groupForm : null,
    h('h2', null, t('wsClients')),
    clients.length ? h('ul', { class: 'cards' }, clients.map((c) => {
      const pick = select('group', [['', t('wsNoGroup')], ...groups.map((g) => [g.id, g.name])], c.groupId ?? '');
      pick.addEventListener('change', () => act(pick, async () => { await api('PUT', ws(`clients/${c.id}`), { groupId: pick.value || null }); setFlash(t('saved')); }));
      const holder = field(t('wsGroup'), pick);
      holder.querySelector('label').append(hidden(`: ${c.name}`));
      return h('li', { class: 'card' }, h('h3', null, c.name), sells && groups.length ? holder : null, listPart('contract', c.id, lists.find((l) => l.buyerId === c.id)));
    })) : h('p', { class: 'panel' }, t('wsClientsEmpty')));
}

async function priceListPage(id) {
  const params = search(['q', 'page']);
  const [{ items: lists }, { items: priced }, goods, { groups, clients }] = await Promise.all([api('GET', ws('price-lists')), api('GET', ws(`price-lists/${id}/prices`)),
    api('GET', ws(`listings?${params}`)), api('GET', ws('clients')), loadReference()]);
  const list = lists.find((l) => l.id === id);
  if (!list) return wpage(t('wsPrices'), h('p', null, t('errNotFound')));
  const whose = groups.find((g) => g.id === list.groupId)?.name ?? clients.find((c) => c.id === list.buyerId)?.name;
  const tiersOf = new Map(priced.map((x) => [x.listingId, x.tiers]));
  function editor(g, tiers) {
    const rows = h('div');
    const add = (tier = {}) => {
      const row = h('div', { class: 'tier' }, field(t('wsTierFrom'), input('minQty', 'text', tier.minQty ?? (rows.children.length ? '' : g.minQty), { inputmode: 'decimal' })),
        field(t('wsPrice'), input('price', 'text', fromMinor(tier.priceMinor), { inputmode: 'decimal' })));
      rows.append(row);
      return row;
    };
    (tiers.length ? tiers : [{}]).forEach(add);
    const more = button(t('wsAddTier'), { class: 'btn btn-quiet' });
    more.addEventListener('click', () => { if (rows.children.length < 10) add().querySelector('input').focus(); });
    const form = h('form', { novalidate: true }, h('p', { class: 'hint' }, t('wsTierHint')), rows, h('div', { class: 'actions' }, submit(t('save')), more));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const next = [...rows.children].map((row) => row.querySelectorAll('input')).filter(([, price]) => price.value.trim())
        .map(([qty, price]) => ({ minQty: typed(qty.value) || g.minQty, priceMinor: toMinor(price.value) }));
      if (next.some((x) => !x.priceMinor || x.priceMinor === '0')) return showErrors(form, [{ name: 'price', message: t('wsWhy_number') }]);
      submitting(form, async () => {
        const { aboveBase } = await api('PUT', ws(`price-lists/${id}/prices`), { items: [{ listingId: g.id, tiers: next }] });
        const above = Array.isArray(aboveBase) ? aboveBase.length : Number(aboveBase);
        setFlash(t(above ? 'wsAboveBase' : 'saved'), above ? 'warn' : 'ok');
        route();
      });
    });
    return h('details', { class: 'report' }, h('summary', null, t('wsChangePrice'), hidden(`: ${goodsName(g)}`)), form);
  }
  wpage(whose ? `${t(`wsList_${list.kind}`)}: ${whose}` : t(`wsList_${list.kind}`),
    h('p', null, h('a', { href: '#/wholesale/prices' }, t('wsPrices'))),
    h('p', { class: 'meta' }, h('span', null, `${t('wsVat')}: ${t(`wsVat_${list.vat}`)}`), list.validUntil ? h('span', null, list.expired ? t('wsListExpired') : t('wsListUntil', { date: dateText(list.validUntil) })) : null),
    finder(`/wholesale/prices/${id}`, ['q'], searchField()),
    h('p', { class: 'muted', role: 'status' }, t('wsFound', { n: goods.total })),
    h('ul', { class: 'cards' }, goods.items.map((g) => {
      const tiers = tiersOf.get(g.id) ?? [];
      return h('li', { class: 'card' }, h('h2', null, goodsName(g)), h('p', { class: 'meta' }, h('span', null, `${t('wsSku')} ${g.sku}`),
        list.kind !== 'base' && g.basePrices[0] ? h('span', null, `${t('wsList_base')}: ${money(g.basePrices[0].priceMinor)}`) : null),
      tiers.length ? priceSteps(tiers, g) : h('p', { class: 'muted' }, t('wsNoPrice')), can('sell') ? editor(g, tiers) : null);
    })), pager(`/wholesale/prices/${id}`, goods.total, 50));
}
/** A step that costs the same as the one before says nothing new to the reader. */
const priceSteps = (tiers, g) => h('ul', { class: 'price-steps' }, tiers.filter((p, i) => !i || p.priceMinor !== tiers[i - 1].priceMinor).map((p) => h('li', null, h('b', null, money(p.priceMinor)), ' ',
  h('span', { class: 'muted' }, t('wsPer', { unit: unitName(g.sellUnit) }), Number(p.minQty) > Number(g.minQty) ? `, ${t('wsFromQty', { n: number(p.minQty) })}` : ''))));

// ---------- Terms and places ----------
async function termsPage() {
  const [{ terms }] = await Promise.all([api('GET', ws('terms')), loadReference()]);
  const edits = can('admin');
  const v = terms ?? { minTotalMinor: '0', delivery: true, pickup: false, cityCodes: state.ref.cities.map((c) => c.code), weekdays: [1, 2, 3, 4, 5], cutoff: '', note: '' };
  const many = (name, legend, options, chosen) => h('fieldset', { 'data-field': name }, h('legend', null, legend), h('div', { class: 'check-row' },
    options.map(([value, label]) => check(label, h('input', { name, value: String(value), checked: chosen.includes(value) })))));
  const form = h('form', { class: 'panel', novalidate: true }, h('fieldset', { class: 'bare', disabled: !edits },
    field(t('wsMinTotal'), input('minTotalMinor', 'text', fromMinor(v.minTotalMinor), { inputmode: 'decimal' }), { hint: t('wsMinTotalHint') }),
    check(t('wsDelivery'), h('input', { name: 'delivery', checked: v.delivery })), check(t('wsPickup'), h('input', { name: 'pickup', checked: v.pickup })),
    many('cityCodes', t('wsCities'), state.ref.cities.map((c) => [c.code, named(c.name)]), v.cityCodes),
    many('weekdays', t('wsWeekdays'), [1, 2, 3, 4, 5, 6, 7].map((d) => [d, dayName(d)]), v.weekdays),
    field(t('wsCutoff'), input('cutoff', 'time', v.cutoff ?? ''), { hint: t('wsCutoffHint'), optional: true }),
    field(t('wsNote'), h('textarea', { name: 'note', rows: '3', maxlength: '500', value: v.note ?? '' }), { hint: t('wsCommentHint'), optional: true }),
    edits ? h('div', { class: 'actions' }, submit(t('save'))) : null));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const minor = toMinor(form.elements.minTotalMinor.value || '0');
    if (minor === null) return showErrors(form, [{ name: 'minTotalMinor', message: t('errField') }]);
    const chosen = (name) => [...form.querySelectorAll(`input[name="${name}"]:checked`)].map((x) => x.value);
    submitting(form, async () => {
      await api('PUT', ws('terms'), { minTotalMinor: minor, delivery: form.elements.delivery.checked, pickup: form.elements.pickup.checked, cityCodes: chosen('cityCodes'),
        weekdays: chosen('weekdays').map(Number), cutoff: form.elements.cutoff.value || null, note: form.elements.note.value.trim() || null });
      setFlash(t('saved'));
      route();
    });
  });
  wpage(t('wsTerms'), terms ? null : h('p', { class: 'notice notice-warn' }, t('wsTermsNeed')), edits ? null : h('p', { class: 'notice' }, t('wsOwnerOnly')), form);
}

async function placesPage() {
  const [{ items }] = await Promise.all([api('GET', ws('locations')), loadReference()]);
  const edits = can('admin');
  function placeForm(place) {
    const form = h('form', { class: place ? null : 'panel', novalidate: true }, place ? null : h('h2', null, t('wsAddPlace')),
      field(t('wsPlaceName'), input('name', 'text', place?.name, { maxlength: '100', autocomplete: 'off' })),
      h('div', { class: 'grid2' }, field(t('wsPlaceKind'), select('kind', ['store', 'warehouse'].map((k) => [k, t(`ws_${k}`)]), place?.kind)),
        field(t('city'), select('cityCode', state.ref.cities.map((c) => [c.code, named(c.name)]), place?.cityCode))),
      field(t('wsAddress'), input('address', 'text', place?.address, { maxlength: '300', autocomplete: 'off' }), { hint: t('wsAddressHint') }),
      h('div', { class: 'actions' }, submit(t(place ? 'save' : 'wsAddPlace'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const errors = required(form, ['name', 'address']);
      if (errors.length) return showErrors(form, errors);
      submitting(form, async () => {
        await api(place ? 'PUT' : 'POST', ws(place ? `locations/${place.id}` : 'locations'), Object.fromEntries(['name', 'kind', 'cityCode', 'address'].map((n) => [n, form.elements[n].value.trim()])));
        setFlash(t('saved'));
        route();
      });
    });
    return form;
  }
  wpage(t('wsPlaces'), edits ? null : h('p', { class: 'notice' }, t('wsOwnerOnly')),
    items.length ? h('ul', { class: 'cards' }, items.map((x) => {
      const remove = button([t('wsRemovePlace'), hidden(`: ${x.name}`)], { class: 'btn btn-danger' });
      remove.addEventListener('click', () => act(remove, async () => { await api('DELETE', ws(`locations/${x.id}`)); setFlash(t('saved')); }));
      return h('li', { class: 'card' }, h('h2', null, x.name), h('p', { class: 'meta' }, h('span', null, t(`ws_${x.kind}`)), h('span', null, cityName(x.cityCode)), h('span', null, x.address)),
        edits ? h('details', { class: 'report' }, h('summary', null, t('edit'), hidden(`: ${x.name}`)), placeForm(x), h('div', { class: 'actions' }, remove)) : null);
    })) : h('p', { class: 'panel' }, t('wsPlacesEmpty')),
    edits ? h('div', { class: 'ws-after' }, placeForm()) : null);
}

// ---------- Catalog ----------
const pack = (g) => (g.packSize !== '1' ? t('wsPackOf', { n: number(g.packSize), unit: unitName(g.baseUnit) }) : null);
function sellerLine(s) {
  return h('p', { class: 'meta' }, h('span', null, h('a', { href: `#/wholesale/catalog?seller=${s.id}` }, s.name)), s.verified ? h('span', null, t('wsVerified')) : null, h('span', null, cityName(s.cityCode)));
}
function offerPrice(g) {
  if (!g.steps.length) return h('p', { class: 'muted' }, t('wsNoPrice'));
  return [g.steps[0].own ? badge(t('wsYourPrice'), 'badge-brand') : null, priceSteps(g.steps, g),
    h('p', { class: 'hint' }, [g.packSize !== '1' ? t('wsPerBase', { price: money(g.steps[0].perBaseMinor), unit: unitName(g.baseUnit) }) : null, `${t('wsVat')} ${t(`wsVat_${g.steps[0].vat}`)}`].filter(Boolean).join('. '))];
}
/** Quantity and the button; the place is the one chosen on this page. */
function addForm(g, place) {
  if (!can('buy') || !place || !g.steps.length || g.availability === 'unavailable') return null;
  const form = h('form', { class: 'ws-add', novalidate: true },
    field(t('wsQty'), input('qty', 'text', number(g.minQty), { inputmode: 'decimal', autocomplete: 'off' }), { hint: g.minQty !== '1' || g.orderMultiple !== '1' ? t('wsRules', { min: number(g.minQty), step: number(g.orderMultiple) }) : null }),
    h('button', { type: 'submit', class: 'btn' }, t('wsAdd'), hidden(`: ${goodsName(g)}`)));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    form.querySelector('.error-summary')?.remove();
    submitting(form, async () => {
      await api('PUT', ws(`locations/${place()}/basket/${g.id}`), { qty: typed(form.elements.qty.value) });
      form.querySelectorAll('.error-text, .ws-added').forEach((x) => x.remove());
      form.elements.qty.removeAttribute('aria-invalid');
      form.append(h('p', { class: 'ws-added' }, h('a', { href: '#/wholesale/selection' }, t('wsAdded', { name: goodsName(g) }))));
      announce(t('wsAdded', { name: goodsName(g) }));
    });
  });
  return form;
}
/** Favourites are one list for the whole company. */
const favoriteButton = (g, onChange) => (can('buy') ? keepButton({ on: g.favorite, path: ws(`favorites/${g.id}`), about: goodsName(g), sign: 'star',
  texts: ['wsFavAdd', 'wsFavIn', 'wsFavOff', 'wsFavNow'], onChange }) : null);
/** W14: on a price request, the catalogues of the suppliers whose contacts are open. */
export async function requestSellers(requestId) {
  if (!company()?.services?.wholesale?.isBuyer) return null;
  const { items } = await api('GET', ws(`from-request/${requestId}`)).catch(() => ({ items: [] }));
  return items.length ? h('section', { class: 'panel', 'aria-labelledby': 'shops-h' }, h('h2', { id: 'shops-h' }, t('wsFromRfq')), h('p', { class: 'muted' }, t('wsFromRfqLead')),
    h('ul', { class: 'plain shops' }, items.map((s) => h('li', null, h('span', null, h('b', null, s.name), ' ', h('span', { class: 'hint' }, t('wsGoodsN', { n: s.goods }))),
      link(`#/wholesale/catalog?seller=${s.id}`, [t('wsOpenShop'), hidden(`: ${s.name}`)]))))) : null;
}
/** W15: goods named in the address as the start of a price request; null when there are none. */
export async function goodsForRequest() {
  const id = query().get('goods');
  if (!/^[0-9a-f-]{36}$/.test(id ?? '')) return null;
  const g = await api('GET', ws(`catalog/${id}`)).catch(() => null);
  return g && { goodsId: g.id, lead: t('wsToRfqLead'), title: g.nameRu, categoryCode: g.categoryCode,
    items: [{ name: g.nameRu, brand: g.brand?.slice(0, 100), qty: g.minQty, unit: g.sellUnit, specs: pack(g), analogsAllowed: true }] };
}
const toRequest = (text, lead, href) => (can('buy') ? h('section', { class: 'panel ask' }, h('div', null, h('h2', null, text), h('p', { class: 'muted' }, lead)), link(href, t('wsToRfq'))) : null);
const goodsCard = (g, place, onChange) => h('li', { class: 'card' },
  h('div', null, h('h2', null, h('a', { class: 'stretch', href: `#/wholesale/catalog/${g.id}` }, goodsName(g))),
    h('p', { class: 'badges' }, stockBadge(g.availability)), h('p', { class: 'meta' }, [g.brand, pack(g)].filter(Boolean).map((x) => h('span', null, x))), sellerLine(g.seller),
    h('div', { class: 'ws-links' }, favoriteButton(g, onChange), g.others ? h('a', { href: `#/wholesale/catalog/${g.id}/compare` }, t('wsOthers', { n: g.others }), hidden(`: ${goodsName(g)}`)) : null)),
  h('div', null, offerPrice(g), addForm(g, place)));
async function favoritesPage() {
  const [{ total, items }, found] = await Promise.all([api('GET', ws(`favorites?${search(['page'])}`)), places(), loadReference()]);
  let place = found.current?.id;
  // Going back to a page that is now empty would show nothing, so the list starts again.
  if (!items.length && total) return go('#/wholesale/favorites');
  wpage(t('wsFavorites'), h('p', { class: 'muted' }, t('wsFavLead')), can('buy') && total ? place ? placeSelect(found, (x) => { place = x; }) : needPlace() : null,
    total ? h('ul', { class: 'cards ws-goods' }, items.map((g) => (g.visible ? goodsCard(g, place ? () => place : null, () => route())
      : h('li', { class: 'card' }, h('div', null, h('h2', null, goodsName(g)), h('p', { class: 'ws-warn' }, t('wsGone')), favoriteButton(g, () => route()))))))
      : h('div', { class: 'panel' }, h('p', null, t('wsFavEmpty')), h('div', { class: 'actions' }, link('#/wholesale/catalog', t('wsToCatalog'), ''))),
    pager('/wholesale/favorites', total, 24));
}
async function catalogPage() {
  const params = search(['q', 'category', 'availability', 'seller', 'page']);
  const [{ total, items }, found] = await Promise.all([api('GET', ws(`catalog?${params}`)), places(), loadReference()]);
  let place = found.current?.id;
  const shop = params.get('seller') ? items[0]?.seller : null;
  wpage(shop ? `${t('wsCatalog')}: ${shop.name}` : t('wsCatalog'), h('p', { class: 'muted' }, t('wsCatalogLead')),
    can('buy') ? place ? placeSelect(found, (id) => { place = id; }) : needPlace() : null,
    finder('/wholesale/catalog', ['q', 'category', 'availability', 'seller'], searchField(), h('div', { class: 'grid2' },
      field(t('category'), categorySelect('category', params.get('category'), t('allCategories'))),
      field(t('wsAvailability'), select('availability', [['', t('wsAnyAvailability')], ...availabilities.map((x) => [x, t(`ws_${x}`)])], params.get('availability') ?? '')))),
    h('p', { class: 'muted', role: 'status' }, t('wsFound', { n: total })),
    items.length ? h('ul', { class: 'cards ws-goods' }, items.map((g) => goodsCard(g, place ? () => place : null))) : h('p', { class: 'panel' }, t('wsNothing')),
    pager('/wholesale/catalog', total, 24),
    toRequest(t('wsNotFound'), t('wsAskRfq'), '#/requests/new'));
}
async function itemPage(id) {
  const [g, found] = await Promise.all([api('GET', ws(`catalog/${id}`)), places(), loadReference()]);
  let place = found.current?.id;
  const ask = button(t('wsAskPrices'), { class: 'btn btn-secondary' });
  ask.addEventListener('click', () => act(ask, async () => { await api('POST', ws(`sellers/${g.seller.id}/introduce`)); setFlash(t('wsAskedPrices')); }));
  const fact = (label, value) => (value ? [h('dt', null, label), h('dd', null, value)] : null);
  wpage(goodsName(g), h('p', { class: 'badges' }, stockBadge(g.availability)), favoriteButton(g),
    h('section', { class: 'panel' }, offerPrice(g), can('buy') ? place ? [placeSelect(found, (x) => { place = x; }), addForm(g, () => place)] : needPlace() : null),
    h('section', { class: 'panel' }, h('dl', { class: 'facts' }, fact(t('wsBrand'), g.brand), fact(t('category'), categoryName(g.categoryCode)), fact(t('wsSku'), g.sku), fact(t('wsGtin'), g.gtin),
      fact(t('wsPackSize'), pack(g)), fact(t('wsAvailability'), t('wsUpdated', { date: dateText(g.availabilityAt) })))),
    h('section', { class: 'panel' }, h('h2', null, `${t('wsSeller')}: ${g.seller.name}`), termsFacts(g.terms),
      h('div', { class: 'actions' }, link(`#/wholesale/catalog?seller=${g.seller.id}`, t('wsAllOf')), can('buy') && !g.steps[0]?.own ? ask : null), can('buy') && !g.steps[0]?.own ? h('p', { class: 'hint' }, t('wsAskPricesHint')) : null),
    g.sameGoods.length ? h('section', { class: 'panel' }, h('h2', null, t('wsSame')), h('p', { class: 'hint' }, t('wsSameHint')),
      h('div', { class: 'actions' }, link(`#/wholesale/catalog/${id}/compare`, t('wsOthers', { n: g.sameGoods.length })))) : null,
    toRequest(t('wsMoreOffers'), t('wsMoreOffersLead'), `#/requests/new?goods=${id}`),
    complain({ listingId: id }, 'listing'));
}
/** The same goods of several sellers, counted by the server for the quantity needed. */
async function comparePage(id) {
  const found = await places();
  await loadReference();
  const path = (need, place) => `catalog/${id}/compare?${new URLSearchParams({ ...(need ? { need } : {}), ...(place ? { place } : {}) })}`;
  const data = await api('GET', ws(path(query().get('need'), found.current?.id)));
  const unit = unitName(data.baseUnit);
  const form = h('form', { class: 'panel', novalidate: true }, h('div', { class: 'grid2' },
    field(t('wsNeed', { unit }), input('need', 'text', number(data.need), { inputmode: 'decimal', autocomplete: 'off' })),
    found.current ? placeSelect(found, () => route()) : null), h('div', { class: 'actions' }, submit(t('wsCount'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const need = typed(form.elements.need.value);
    // Asked here first, so that a mistake is shown at the field.
    submitting(form, async () => {
      await api('GET', ws(path(need, found.current?.id)));
      const next = `#/wholesale/catalog/${id}/compare?need=${encodeURIComponent(need)}`;
      if (location.hash === next) route(); else go(next);
    });
  });
  const row = (o) => {
    const ok = o.state === 'ok';
    const add = o.able && can('buy') && found.current ? button([t('wsAdd'), hidden(`: ${o.seller.name}, ${quantity(o.qty, o.sellUnit)}`)], { class: 'btn btn-secondary' }) : null;
    add?.addEventListener('click', () => act(add, async () => { await api('PUT', ws(`locations/${found.current.id}/basket/${o.id}`), { qty: o.qty }); setFlash(t('wsAdded', { name: `${goodsName(o)}, ${o.seller.name}` })); }));
    const { terms } = o;
    return h('tr', { class: o.best ? 'is-best' : null },
      cell(t('wsSeller'), null, h('b', null, o.seller.name), o.best ? h('div', null, badge(t('wsBest'), 'badge-ok')) : null, o.seller.verified ? h('div', { class: 'hint' }, t('wsVerified')) : null,
        h('div', null, h('a', { href: `#/wholesale/catalog/${o.id}` }, goodsName(o))), stockBadge(o.availability), h('div', { class: 'hint' }, t('wsUpdated', { date: dateText(o.availabilityAt) }))),
      cell(t('wsUnitPrice', { unit }), { class: 'num' }, ok ? [h('b', { class: 'ws-unit' }, money(o.perBaseMinor)), o.own ? h('div', null, badge(t('wsYourPrice'), 'badge-brand')) : null,
        h('div', { class: 'hint' }, `${t('wsVat')} ${t(`wsVat_${o.vat}`)}`)] : h('span', { class: 'muted' }, t({ other_unit: 'wsOtherUnit', no_price: 'wsNoPrice', unavailable: 'ws_unavailable' }[o.state]))),
      cell(t('wsTake'), null, ok ? [h('b', null, quantity(o.qty, o.sellUnit)), o.packSize !== '1' || o.sellUnit !== o.baseUnit ? h('div', { class: 'hint' }, t('wsBaseQty', { n: number(o.baseQty), unit })) : null,
        h('div', { class: 'hint' }, `${money(o.priceMinor)} ${t('wsPer', { unit: unitName(o.sellUnit) })}`)] : '-'),
      cell(t('wsLineSum'), { class: 'num' }, ok ? h('b', null, money(o.totalMinor)) : '-'),
      cell(t('wsTermsShort'), null, terms ? [
        ok && o.missingMinor !== '0' ? h('p', { class: 'ws-warn' }, t('wsMissing', { sum: money(o.missingMinor) })) : h('div', null, terms.minTotalMinor === '0' ? t('wsNoMin') : t('wsMinShort', { sum: money(terms.minTotalMinor) })),
        o.cityServed === null ? (terms.delivery ? h('div', null, `${t('wsWay_delivery')}: ${terms.cityCodes.map(cityName).join(', ')}`) : null)
          : h('div', null, t(o.cityServed ? 'wsBrings' : 'wsBringsNot')),
        terms.pickup ? h('div', null, t('wsWay_pickup')) : null, h('div', { class: 'hint' }, t('wsNearest', { date: dateText(nextDay(terms)) }))]
        : h('p', { class: 'ws-warn' }, t('wsNoTermsShort')), add));
  };
  wpage(t('wsCompare'), h('p', null, h('b', null, goodsName(data)), data.gtin ? h('span', { class: 'muted' }, `, ${t('wsGtin')} ${data.gtin}`) : null), h('p', { class: 'muted' }, t('wsCompareLead')), form,
    can('buy') && !found.current ? needPlace() : null, data.vatDiffers ? h('p', { class: 'notice notice-warn' }, t('wsVatDiffers')) : null,
    data.offers.length < 2 ? h('p', { class: 'notice' }, t('wsAloneOffer')) : null,
    h('div', { class: 'ws-compare' }, table([[t('wsSeller')], [t('wsUnitPrice', { unit }), 'num'], [t('wsTake')], [t('wsLineSum'), 'num'], [t('wsTermsShort')]], data.offers.map(row))),
    h('p', { class: 'hint' }, `${t('wsSameHint')} ${t('wsCompareNote')}`), h('div', { class: 'actions' }, link('#/wholesale/selection', t('wsSelection'))));
}
function termsFacts(terms) {
  if (!terms) return h('p', { class: 'muted' }, t('wsNoTerms'));
  const row = (label, value) => [h('dt', null, label), h('dd', null, value)];
  return h('dl', { class: 'facts' }, terms.minTotalMinor !== '0' ? row(t('wsMinTotal').replace(', ₸', ''), money(terms.minTotalMinor)) : null,
    row(t('wsWay'), [terms.delivery ? `${t('wsWay_delivery')}: ${terms.cityCodes.map(cityName).join(', ')}` : null, terms.pickup ? t('wsWay_pickup') : null].filter(Boolean).join('. ')),
    row(t('wsWeekdays'), terms.weekdays.map(dayName).join(', ')), terms.cutoff ? row(t('wsCutoff'), terms.cutoff) : null, terms.note ? row(t('wsNote'), terms.note) : null);
}

// ---------- Selection ----------
/** The nearest day the seller works on. */
function nextDay(terms) {
  const day = new Date(`${terms.earliestDate}T12:00:00Z`);
  while (!terms.weekdays.includes(day.getUTCDay() || 7)) day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}
const sent = new Map();
/** The same sending repeated after a lost answer keeps its key, so the server makes no second request. */
async function sendParts(place, parts) {
  const body = { locationId: place, sellers: parts };
  const text = JSON.stringify(body);
  if (!sent.has(text)) sent.set(text, crypto.randomUUID());
  try {
    await api('POST', ws('requests'), body, { 'Idempotency-Key': sent.get(text) });
  } catch (error) {
    // Refused: nothing was made, and the next attempt is a new one. No answer or a server fault: it may have been made.
    if (error.status >= 400 && error.status < 500) sent.delete(text);
    throw error;
  }
  sent.delete(text);
  setFlash(t('wsSendDone'));
  go('#/wholesale/sent');
}
async function selectionPage() {
  const found = await places();
  await loadReference();
  if (!found.current) return wpage(t('wsSelection'), needPlace());
  const place = found.current.id;
  const { sellers } = await api('GET', ws(`locations/${place}/basket`));
  const edits = can('buy');
  const setLine = (l, qty) => api('PUT', ws(`locations/${place}/basket/${l.id}`), { qty }).catch((error) => {
    if (error.body) Object.assign(error.body, { goods: goodsName(l), ...(error.status === 400 ? { field: `qty-${l.id}` } : {}) });
    throw error;
  });
  const ready = [];
  const blocks = sellers.map((part, at) => {
    const { seller: s, terms, lines } = part;
    const dirty = h('p', { class: 'notice notice-warn', hidden: true }, t('wsDirty'));
    const rows = lines.map((l) => {
      FIELD_LABELS[`qty-${l.id}`] = 'wsQty';
      const qty = input(`qty-${l.id}`, 'text', number(l.qty), { id: `qty-${l.id}`, inputmode: 'decimal', autocomplete: 'off', 'aria-label': `${t('wsQty')}: ${goodsName(l)}`, disabled: !edits });
      const out = button([t('wsTakeOut'), hidden(`: ${goodsName(l)}`)], { class: 'btn btn-quiet' });
      out.addEventListener('click', () => act(out, () => setLine(l, null)));
      return h('tr', null,
        cell(t('itemName'), null, h('a', { href: `#/wholesale/catalog/${l.id}` }, goodsName(l)), h('div', { class: 'hint' }, [`${t('wsSku')} ${l.sku}`, pack(l)].filter(Boolean).join(', ')),
          l.state === 'ok' ? null : h('p', { class: 'ws-warn' }, t(`wsLine_${l.state}`, { was: money(l.shownPriceMinor), now: money(l.priceMinor) }))),
        cell(t('wsPrice'), { class: 'num' }, money(l.priceMinor), h('div', { class: 'hint' }, t('wsPer', { unit: unitName(l.sellUnit) }))),
        cell(t('wsQty'), null, h('div', { class: 'ws-qty', 'data-field': `qty-${l.id}` }, qty)),
        cell(t('wsLineSum'), { class: 'num' }, money(l.totalMinor)),
        edits ? h('td', null, out) : null);
    });
    const changed = () => lines.filter((l) => typed(linesForm.elements[`qty-${l.id}`].value) !== l.qty);
    const linesForm = h('form', { novalidate: true }, table([[t('itemName')], [t('wsPrice'), 'num'], [t('wsQty')], [t('wsLineSum'), 'num'], ...(edits ? [[hidden(t('wsTakeOut'))]] : [])], rows),
      dirty, edits ? h('div', { class: 'actions' }, submit(t('wsRecount'), 'btn-secondary')) : null);
    linesForm.addEventListener('submit', (event) => {
      event.preventDefault();
      submitting(linesForm, async () => { for (const l of changed()) await setLine(l, typed(linesForm.elements[`qty-${l.id}`].value)); setFlash(t('wsRecounted')); route(); });
    });
    const repriced = lines.filter((l) => l.state === 'price_changed');
    const agree = repriced.length && edits ? button(t('wsAcceptPrices'), { class: 'btn btn-secondary' }) : null;
    agree?.addEventListener('click', () => act(agree, async () => { for (const l of repriced) await setLine(l, l.qty); setFlash(t('wsRecounted')); }));

    const ways = terms ? [terms.delivery && part.cityServed ? 'delivery' : null, terms.pickup ? 'pickup' : null].filter(Boolean) : [];
    let form = null;
    if (edits && part.ready && ways.length) {
      const date = nextDay(terms);
      form = h('form', { novalidate: true }, h('div', { class: 'grid2' },
        field(t('wsDate'), input('desiredDate', 'date', date, { min: terms.earliestDate }), { hint: t('wsDateHint', { date: dateText(terms.earliestDate), days: terms.weekdays.map(dayName).join(', ') }) }),
        field(t('wsWay'), select('deliveryMode', ways.map((w) => [w, t(`wsWay_${w}`)]), ways[0]))),
      field(t('wsComment'), h('textarea', { name: 'comment', rows: '2', maxlength: '1000' }), { hint: t('wsCommentHint'), optional: true }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('wsSend'), hidden(`: ${s.name}`))));
      const values = () => ({ sellerId: s.id, totalMinor: part.totalMinor, desiredDate: form.elements.desiredDate.value, deliveryMode: form.elements.deliveryMode.value, comment: form.elements.comment.value.trim() || null });
      ready.push({ form, values, dirty: () => changed().length > 0 });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (changed().length) { dirty.hidden = false; return linesForm.querySelector('input').focus(); }
        submitting(form, () => sendParts(place, [values()]));
      });
    }
    return h('section', { class: 'ws-seller', 'aria-labelledby': `seller-${at}` }, h('h2', { id: `seller-${at}` }, s.name), linesForm,
      h('div', { class: 'panel' }, h('p', { class: 'ws-sum' }, `${t('wsSum')}: `, h('b', null, money(part.totalMinor))),
        part.missingMinor !== '0' ? h('p', { class: 'notice notice-warn' }, t('wsMissing', { sum: money(part.missingMinor) })) : null,
        terms ? null : h('p', { class: 'notice notice-warn' }, t('wsNoTerms')), terms && !ways.length ? h('p', { class: 'notice notice-warn' }, t('wsNotCity')) : null,
        agree ? h('div', { class: 'actions' }, agree) : null, form));
  });
  const all = ready.length > 1 ? button(t('wsSendAll', { n: ready.length })) : null;
  all?.addEventListener('click', () => {
    if (ready.some((x) => x.dirty())) { const notice = document.querySelector('.ws-seller .notice[hidden]'); if (notice) notice.hidden = false; return announce(t('wsDirty')); }
    act(all, () => sendParts(place, ready.map((x) => x.values())));
  });
  wpage(t('wsSelection'), h('p', { class: 'muted' }, t('wsSelectionLead')), placeSelect(found, () => route()),
    sellers.length ? blocks : h('div', { class: 'panel' }, h('p', null, t('wsSelectionEmpty')), h('div', { class: 'actions' }, link('#/wholesale/catalog', t('wsToCatalog'), ''))),
    all ? h('div', { class: 'actions' }, all) : null, sellers.length && edits ? templateForm({ locationId: place }) : null);
}

// ---------- Purchase templates ----------
const templateName = (value) => field(t('wsTplName'), input('templateName', 'text', value ?? '', { maxlength: '80', autocomplete: 'off' }));
/** Keeps what is in the selection or in a request for the next time. source: locationId or requestId. */
function templateForm(source) {
  const form = h('form', { novalidate: true }, h('p', { class: 'hint' }, t('wsTplSaveHint')), templateName(), h('div', { class: 'actions' }, submit(t('wsTplSave'), 'btn-secondary')));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['templateName']);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      const { id } = await api('POST', ws('templates'), { name: form.elements.templateName.value.trim(), ...source });
      setFlash(t('wsTplSaved'));
      go(`#/wholesale/templates/${id}`);
    });
  });
  return h('details', { class: 'panel' }, h('summary', null, t('wsTplSaveAs')), form);
}
/** Fills the selection and says what was left out and what costs more or less now. */
async function fillSelection(path, place) {
  const done = await api('POST', ws(path), { locationId: place });
  const parts = [t('wsRepeated', { n: done.added }), ...done.repriced.map((x) => t('wsRepeatPrice', { name: goodsName(x), was: money(x.wasMinor), now: money(x.nowMinor) }))];
  if (done.skipped.length) parts.push(t('wsRepeatSkip', { names: done.skipped.map(goodsName).join(', ') }));
  setFlash(parts.join(' '), done.skipped.length || done.repriced.length ? 'warn' : 'ok');
  location.hash = '#/wholesale/selection';
}
async function templatesPage() {
  const { items } = await api('GET', ws('templates'));
  wpage(t('wsTemplates'), h('p', { class: 'muted' }, t('wsTplLead')),
    items.length ? h('ul', { class: 'cards' }, items.map((x) => h('li', { class: 'card' }, h('div', null, h('h2', null, h('a', { class: 'stretch', href: `#/wholesale/templates/${x.id}` }, x.name)),
      h('p', { class: 'meta' }, h('span', null, t('wsTplLines', { n: x.lines })), h('span', null, t('wsTplUpdated', { date: dateText(x.updatedAt) })))))))
      : h('div', { class: 'panel' }, h('p', null, t('wsTplEmpty')), h('div', { class: 'actions' }, link('#/wholesale/selection', t('wsSelection'), ''), link('#/wholesale/sent', t('wsSent')))));
}
async function templatePage(id) {
  const [x, found] = await Promise.all([api('GET', ws(`templates/${id}`)), places(), loadReference()]);
  const edits = can('buy');
  let place = found.current?.id;
  const usable = x.lines.filter((l) => l.state === 'ok').length;
  const use = button(t('wsTplUse'), { class: 'btn', disabled: !usable });
  use.addEventListener('click', () => {
    if (changed().length) { dirty.hidden = false; return form.elements.templateName.focus(); }
    act(use, () => fillSelection(`templates/${id}/use`, place));
  });
  const key = (l) => `qty-${l.line}`;
  const save = (lines) => api('PUT', ws(`templates/${id}`), { name: form.elements.templateName.value.trim(), lines });
  const rows = x.lines.map((l) => {
    FIELD_LABELS[key(l)] = 'wsQty';
    const qty = input(key(l), 'text', number(l.qty), { id: key(l), inputmode: 'decimal', autocomplete: 'off', 'aria-label': `${t('wsQty')}: ${goodsName(l)}`, disabled: !edits });
    const out = button([t('wsTakeOut'), hidden(`: ${goodsName(l)}`)], { class: 'btn btn-quiet', disabled: x.lines.length === 1 });
    out.addEventListener('click', () => act(out, async () => { await save({ ...edited(), [key(l)]: null }); setFlash(t('saved')); }));
    return h('tr', null,
      cell(t('itemName'), null, l.id ? h('a', { href: `#/wholesale/catalog/${l.id}` }, goodsName(l)) : goodsName(l),
        l.seller ? h('div', { class: 'hint' }, [l.seller.name, pack(l)].filter(Boolean).join(', ')) : null,
        l.state === 'ok' ? null : h('p', { class: 'ws-warn' }, t(`wsTpl_${l.state}`), l.state === 'quantity' ? ` ${t('wsRules', { min: number(l.minQty), step: number(l.orderMultiple) })}` : null)),
      cell(t('wsPrice'), { class: 'num' }, l.priceMinor ? [money(l.priceMinor), h('div', { class: 'hint' }, t('wsPer', { unit: unitName(l.sellUnit) }))] : '-'),
      cell(t('wsQty'), null, h('div', { class: 'ws-qty', 'data-field': key(l) }, qty)),
      cell(t('wsLineSum'), { class: 'num' }, l.totalMinor ? money(l.totalMinor) : '-'),
      edits ? h('td', null, out) : null);
  });
  const dirty = h('p', { class: 'notice notice-warn', hidden: true }, t('wsTplDirty'));
  const form = h('form', { novalidate: true }, edits ? templateName(x.name) : null,
    table([[t('itemName')], [t('wsPrice'), 'num'], [t('wsQty')], [t('wsLineSum'), 'num'], ...(edits ? [[hidden(t('wsTakeOut'))]] : [])], rows), dirty,
    edits ? h('div', { class: 'actions' }, submit(t('save'), 'btn-secondary')) : null);
  const edited = () => Object.fromEntries(x.lines.filter((l) => typed(form.elements[key(l)].value) !== l.qty).map((l) => [key(l), typed(form.elements[key(l)].value)]));
  const changed = () => [...Object.keys(edited()), ...(form.elements.templateName.value.trim() !== x.name ? ['templateName'] : [])];
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['templateName']);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => { await save(edited()); setFlash(t('saved')); route(); });
  });
  const drop = button(t('wsTplDrop'), { class: 'btn btn-quiet' });
  drop.addEventListener('click', () => { if (confirm(t('wsTplDropAsk', { name: x.name }))) act(drop, async () => { await api('DELETE', ws(`templates/${id}`)); setFlash(t('wsTplDropped')); go('#/wholesale/templates'); }); });
  wpage(x.name, h('p', null, h('a', { href: '#/wholesale/templates' }, t('wsTplAll'))),
    edits ? h('section', { class: 'panel' }, h('p', null, t('wsTplReady', { n: usable, all: x.lines.length })), h('p', { class: 'hint' }, t('wsTplUseHint')),
      place ? [placeSelect(found, (v) => { place = v; }), h('div', { class: 'actions' }, use)] : needPlace()) : null,
    form, edits ? h('div', { class: 'actions' }, drop) : null);
}

// ---------- Supply requests ----------
const pathOf = (side) => (side === 'seller' ? 'incoming' : 'sent');
const requestFilters = ['q', 'state', 'from', 'to'];
const dayField = (name, label, value) => field(label, input(name, 'date', value ?? '', { min: '2026-01-01', max: '2099-12-31' }));
async function requestsPage(side) {
  const params = search([...requestFilters, 'page']);
  const chosen = requestFilters.some((name) => query().get(name));
  params.set('side', side);
  const { total, items } = await api('GET', ws(`requests?${params}`));
  const path = `/wholesale/${pathOf(side)}`;
  wpage(t(side === 'seller' ? 'wsIncoming' : 'wsSent'),
    side === 'seller' && (total || chosen) ? h('div', { class: 'actions' }, link('#/wholesale/incoming/summary', t('wsSummary'))) : null,
    total || chosen ? finder(path, requestFilters, field(t('listSearch'), input('q', 'search', query().get('q') ?? '', { maxlength: '100', autocomplete: 'off' }), { hint: t('wsFindRequest') }),
      h('div', { class: 'grid2' }, field(t('wsState'), select('state', [['', t('wsAllStates')], ...states.map((x) => [x, t(`ws_${x}`)])], query().get('state') ?? '')),
        dayField('from', t('wsFrom'), query().get('from')), dayField('to', t('wsTo'), query().get('to')))) : null,
    total || chosen ? h('p', { class: 'muted', role: 'status' }, t('wsFound', { n: total })) : null,
    side === 'seller' && total ? downloadFound() : null,
    items.length ? h('ul', { class: 'cards' }, items.map((r) => h('li', { class: 'card' }, h('h2', null, h('a', { class: 'stretch', href: `#${path}/${r.id}` }, `${r.publicNo}, ${r.party.name}`)),
      h('p', { class: 'badges' }, stateBadge(r.state)),
      h('p', { class: 'meta' }, h('span', null, `${t('wsSum')}: ${money(r.totalMinor)}`), h('span', null, `${t('items')}: ${r.lineCount}`), h('span', null, `${t('wsPlace')}: ${r.locationName}`), h('span', null, `${t('wsDate')}: ${dateText(r.desiredDate)}`),
        ['SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED'].includes(r.state) ? h('span', null, `${t('wsReplyDue')}: ${dateTimeText(r.replyDueAt)}`) : null))))
      : h('p', { class: 'panel' }, t(chosen ? 'wsNothing' : side === 'seller' ? 'wsNoIncoming' : 'wsNoSent')),
    pager(path, total, 50));
}

/** A file with every line of what was found. Fetched first, so that a refusal is shown here in words. */
function downloadFound() {
  const control = button(t('wsDownloadFound'), { class: 'btn btn-quiet' });
  control.addEventListener('click', () => act(control, async () => {
    const response = await fetch(ws(`requests.csv?${search(requestFilters)}`), { credentials: 'same-origin' });
    if (!response.ok) throw Object.assign(new Error('csv'), { status: response.status, body: await response.json().catch(() => ({})) });
    const url = URL.createObjectURL(await response.blob());
    h('a', { href: url, download: 'supply-requests.csv' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    announce(t('wsDone'));
  }));
  return h('div', { class: 'actions' }, control, h('span', { class: 'hint' }, t('wsDownloadHint')));
}

/** The seller's numbers for a period: how requests ended, which goods and which clients. */
async function summaryPage() {
  const [data] = await Promise.all([api('GET', ws(`summary?${search(['from', 'to'])}`)), loadReference()]);
  const path = '/wholesale/incoming/summary';
  const period = `from=${data.from}&to=${data.to}`;
  const form = finder(path, ['from', 'to'], h('div', { class: 'grid2' }, dayField('from', t('wsFrom'), data.from), dayField('to', t('wsTo'), data.to)));
  const fact = (label, value, note) => [h('dt', null, label), h('dd', null, h('b', null, value), note ? h('div', { class: 'hint' }, note) : null)];
  const rest = (shown, n) => (n > shown ? h('p', { class: 'hint' }, t('wsTopOnly', { shown, n })) : null);
  wpage(t('wsSummary'), h('p', { class: 'muted' }, t('wsSummaryLead')), form,
    data.total ? [h('section', { class: 'panel' }, h('dl', { class: 'facts' }, fact(t('wsSumAll'), h('a', { href: `#/wholesale/incoming?${period}` }, String(data.total))), fact(t('wsSumOpen'), String(data.open)),
      fact(t('wsSumAgreed'), String(data.agreed)), fact(t('wsSumLost'), String(data.lost), data.expired ? t('wsSumExpired', { n: data.expired }) : null), fact(t('wsSumTotal'), money(data.agreedMinor), t('wsSumNote')))),
    h('section', { class: 'ws-after' }, h('h2', null, t('wsByGoods')), table([[t('itemName')], [t('wsRequestsN'), 'num'], [t('wsAgreedQty'), 'num'], [t('wsSumTotal'), 'num']], data.goods.map((g) => h('tr', null,
      cell(t('itemName'), null, goodsName(g), h('div', { class: 'hint' }, `${t('wsSku')} ${g.sku}`)), cell(t('wsRequestsN'), { class: 'num' }, String(g.requests)),
      cell(t('wsAgreedQty'), { class: 'num' }, quantity(g.agreedQty, g.sellUnit)), cell(t('wsSumTotal'), { class: 'num' }, money(g.agreedMinor))))), rest(data.goods.length, data.goodsCount)),
    h('section', { class: 'ws-after' }, h('h2', null, t('wsByClients')), table([[t('wsClient')], [t('wsRequestsN'), 'num'], [t('wsSumAgreed'), 'num'], [t('wsSumTotal'), 'num']], data.clients.map((c) => h('tr', null,
      cell(t('wsClient'), null, h('a', { href: `#/wholesale/incoming?${new URLSearchParams({ q: c.name, from: data.from, to: data.to })}` }, c.name)), cell(t('wsRequestsN'), { class: 'num' }, String(c.requests)),
      cell(t('wsSumAgreed'), { class: 'num' }, String(c.agreed)), cell(t('wsSumTotal'), { class: 'num' }, money(c.agreedMinor))))), rest(data.clients.length, data.clientCount))]
      : h('p', { class: 'panel' }, t('wsSummaryEmpty')),
    h('div', { class: 'actions' }, link('#/wholesale/incoming', t('wsIncoming'))));
}

async function requestPage(id) {
  const [r] = await Promise.all([api('GET', ws(`requests/${id}`)), loadReference()]);
  const now = r.revisions.find((x) => x.revision === r.revision);
  const before = r.revisions.find((x) => x.revision === r.revision - 1);
  const mine = can(r.side === 'seller' ? 'sell' : 'buy');
  const at = { SUBMITTED: 0, UNDER_REVIEW: 1, PROPOSED_CHANGE: 2, BUYER_CONFIRMED: 2, SUPPLIER_CONFIRMED: 4, CLOSED_EXTERNALLY: 4 }[r.state];
  const open = ['SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED'].includes(r.state);
  const was = (value, old, show) => (before && value !== old ? h('div', { class: 'ws-was' }, t('wsWas', { value: show(old) })) : null);
  const total = (v) => (BigInt(v.totalMinor) + BigInt(v.deliveryCostMinor ?? 0)).toString();
  const gone = before ? before.lines.filter((l) => !now.lines.some((x) => x.lineNo === l.lineNo)) : [];

  const move = (action, key, kind = '') => {
    const control = button(t(key), { class: `btn ${kind}`.trim() });
    control.addEventListener('click', () => act(control, async () => { await api('POST', ws(`requests/${id}/${action}`), { revision: r.revision }); setFlash(t('wsDone')); }));
    return control;
  };
  const buttons = !mine ? [] : r.side === 'seller'
    ? [r.state === 'SUBMITTED' && move('review', 'wsActReview'), ['UNDER_REVIEW', 'BUYER_CONFIRMED'].includes(r.state) && move('confirm', 'wsActConfirm')]
    : [r.state === 'PROPOSED_CHANGE' && move('confirm', 'wsActAgree'), open && move('cancel', 'wsActCancel', 'btn-danger')];
  if (mine && r.state === 'SUPPLIER_CONFIRMED') buttons.push(move('close', 'wsActClose', 'btn-secondary'));

  function rejectForm() {
    const form = h('form', { novalidate: true }, field(t('wsReason'), h('textarea', { name: 'reason', rows: '2', maxlength: '500' }), { hint: t('wsCommentHint') }), h('div', { class: 'actions' }, submit(t('wsActReject'), 'btn-danger')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const errors = required(form, ['reason']);
      if (errors.length) return showErrors(form, errors);
      submitting(form, async () => { await api('POST', ws(`requests/${id}/reject`), { revision: r.revision, reason: form.elements.reason.value.trim() }); setFlash(t('wsDone')); route(); });
    });
    return h('details', { class: 'report' }, h('summary', null, t('wsActReject')), form);
  }
  function proposeForm() {
    const small = (name, label, value) => h('div', { class: 'ws-qty' }, input(name, 'text', value, { inputmode: 'decimal', autocomplete: 'off', 'aria-label': label }));
    const form = h('form', { novalidate: true }, h('p', { class: 'hint' }, t('wsProposeHint')),
      table([[t('itemName')], [t('wsQty')], [t('wsPrice')]], now.lines.map((l) => h('tr', null, cell(t('itemName'), null, goodsName(l)),
        cell(t('wsQty'), null, small(`q${l.lineNo}`, `${t('wsQty')}: ${goodsName(l)}`, number(l.qty))), cell(t('wsPrice'), null, small(`p${l.lineNo}`, `${t('wsPrice')}: ${goodsName(l)}`, fromMinor(l.priceMinor)))))),
      h('div', { class: 'grid2' }, field(t('wsDate'), input('desiredDate', 'date', now.desiredDate)), field(t('wsWay'), select('deliveryMode', ['delivery', 'pickup'].map((w) => [w, t(`wsWay_${w}`)]), now.deliveryMode))),
      field(t('wsDeliveryCost'), input('deliveryCostMinor', 'text', fromMinor(now.deliveryCostMinor), { inputmode: 'decimal', autocomplete: 'off' }), { optional: true }),
      field(t('wsComment'), h('textarea', { name: 'comment', rows: '2', maxlength: '1000' }), { hint: t('wsCommentHint'), optional: true }),
      h('div', { class: 'actions' }, submit(t('wsSendChanges'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const e = form.elements;
      const lines = [];
      for (const l of now.lines) {
        const line = { lineNo: l.lineNo };
        const qty = typed(e[`q${l.lineNo}`].value);
        const price = toMinor(e[`p${l.lineNo}`].value);
        if (qty !== l.qty) line.qty = qty || '0';
        if (!price || price === '0') return showErrors(form, [{ name: null, message: `${goodsName(l)}: ${t('wsPrice')} - ${t('wsWhy_number')}` }]);
        if (price !== l.priceMinor) line.priceMinor = price;
        if (line.qty !== undefined || line.priceMinor) lines.push(line);
      }
      const cost = e.deliveryCostMinor.value.trim() ? toMinor(e.deliveryCostMinor.value) : null;
      if (e.deliveryCostMinor.value.trim() && cost === null) return showErrors(form, [{ name: 'deliveryCostMinor', message: t('errField') }]);
      submitting(form, async () => {
        const body = { revision: r.revision, lines, deliveryMode: e.deliveryMode.value, comment: e.comment.value.trim() || null };
        if (e.desiredDate.value !== now.desiredDate) body.desiredDate = e.desiredDate.value;
        if (cost !== null && e.deliveryMode.value === 'delivery') body.deliveryCostMinor = cost;
        await api('POST', ws(`requests/${id}/propose`), body);
        setFlash(t('wsDone'));
        route();
      });
    });
    return h('details', { class: 'report' }, h('summary', null, t('wsActPropose')), form);
  }
  async function repeatPart() {
    const found = await places();
    if (!found.current) return needPlace();
    let place = found.current.id;
    const again = button(t('wsRepeat'), { class: 'btn btn-secondary' });
    again.addEventListener('click', () => act(again, () => fillSelection(`requests/${id}/repeat`, place)));
    return h('section', { class: 'panel' }, h('h2', null, t('wsRepeat')), h('p', { class: 'hint' }, t('wsRepeatHint')), placeSelect(found, (x) => { place = x; }), h('div', { class: 'actions' }, again));
  }
  const repeat = r.side === 'buyer' && can('buy') ? [await repeatPart(), templateForm({ requestId: id })] : null;
  const seen = T[`wsNow_${r.side}_${r.state}`] ? `wsNow_${r.side}_${r.state}` : `wsNow_${r.state}`;
  const row = (label, ...value) => [h('dt', null, label), h('dd', null, value)];
  const way = (v) => t(`wsWay_${v}`);

  wpage(`${t(r.side === 'seller' ? 'wsIncoming' : 'wsSent')}: ${r.publicNo}`,
    h('section', { class: 'panel track' }, h('p', { class: 'badges' }, stateBadge(r.state)), at === undefined ? null : steps(t('wsTrack'), ['wsStep_sent', 'wsStep_review', 'wsStep_agree', 'wsStep_done'].map((key) => t(key)), at),
      h('p', null, t(seen)), open ? h('p', { class: 'hint' }, `${t('wsReplyDue')}: ${dateTimeText(r.replyDueAt)}`) : null,
      buttons.some(Boolean) ? h('div', { class: 'actions' }, buttons) : null,
      mine && r.side === 'seller' && ['UNDER_REVIEW', 'BUYER_CONFIRMED'].includes(r.state) ? proposeForm() : null, mine && r.side === 'seller' && open ? rejectForm() : null),
    h('h2', null, t('wsTermsNow', { n: r.revision })),
    table([[t('itemName')], [t('wsQty'), 'num'], [t('wsPrice'), 'num'], [t('wsLineSum'), 'num']], now.lines.map((l) => {
      const old = before?.lines.find((x) => x.lineNo === l.lineNo) ?? l;
      return h('tr', null, cell(t('itemName'), null, goodsName(l), h('div', { class: 'hint' }, [`${t('wsSku')} ${l.sku}`, pack(l)].filter(Boolean).join(', '))),
        cell(t('wsQty'), { class: 'num' }, quantity(l.qty, l.sellUnit), was(l.qty, old.qty, number)), cell(t('wsPrice'), { class: 'num' }, money(l.priceMinor), was(l.priceMinor, old.priceMinor, money)),
        cell(t('wsLineSum'), { class: 'num' }, money(l.totalMinor)));
    })),
    gone.length ? h('p', { class: 'notice notice-warn' }, t('wsRemovedLines', { names: gone.map(goodsName).join(', ') })) : null,
    h('section', { class: 'panel' }, h('dl', { class: 'facts' },
      now.deliveryCostMinor ? row(t('wsDeliveryCost').replace(', ₸', ''), money(now.deliveryCostMinor), was(now.deliveryCostMinor, before?.deliveryCostMinor, money)) : null,
      row(t('wsSum'), h('b', null, money(total(now))), before ? was(total(now), total(before), money) : null, h('div', { class: 'hint' }, `${t('wsVat')} ${[...new Set(now.lines.map((l) => t(`wsVat_${l.vat}`)))].join(', ')}`)),
      row(t('wsDate'), dateText(now.desiredDate), was(now.desiredDate, before?.desiredDate, dateText)), row(t('wsWay'), way(now.deliveryMode), was(now.deliveryMode, before?.deliveryMode, way)),
      row(t(r.side === 'seller' ? 'wsBuyer' : 'wsSeller'), r.party.name, r.party.verified ? h('div', { class: 'hint' }, t('wsVerified')) : null),
      row(t('wsPlace'), [r.location.name, cityName(r.location.cityCode), r.location.address].filter(Boolean).join(', ')), now.comment ? row(t('wsComment'), now.comment) : null),
      h('p', { class: 'hint' }, t('wsNoContacts')),
      h('div', { class: 'actions' }, h('a', { class: 'btn btn-quiet', href: ws(`requests/${id}/lines.csv`), download: `${r.publicNo}.csv` }, t('wsDownload')))),
    repeat,
    h('section', { class: 'panel' }, h('h2', null, t('wsHistory')), h('ol', { class: 'ws-history' }, r.events.map((e) => h('li', null, h('b', null, t(`ws_${e.to}`)), h('div', { class: 'hint' },
      [dateTimeText(e.at), t(`wsBy_${e.side}`), t('wsVersionLine', { n: e.revision })].join(', ')), e.reason ? h('p', null, e.reason) : null)))), complain({ requestId: id }, 'supply'));
}

// ---------- Home, menu and routes ----------
/** The overview of the Wholesale cabinet: what waits for this company, the first steps, the sections. */
async function homePage() {
  const c = company();
  const data = await api('GET', ws('home'));
  const first = [c.isSupplier && !data.listings && can('sell') && ['#/wholesale/import', 'wsImport'], c.isSupplier && !data.terms && can('admin') && ['#/wholesale/terms', 'wsTerms'],
    c.isBuyer && !data.locations && can('admin') && ['#/wholesale/places', 'wsAddPlace']].filter(Boolean);
  const waiting = data.waiting.filter((r) => can(r.side === 'seller' ? 'sell' : 'buy'));
  wpage(t('navHome'),
    h('div', { class: 'actions' }, c.isBuyer ? h('a', { class: 'btn', href: '#/wholesale/catalog' }, icon('search'), t('wsCatalog')) : null,
      c.isSupplier ? h('a', { class: c.isBuyer ? 'btn btn-secondary' : 'btn', href: '#/wholesale/incoming' }, icon('mail'), t('wsIncoming')) : null),
    first.length ? h('section', { class: 'panel', 'aria-labelledby': 'ws-start-h' }, h('h2', { id: 'ws-start-h' }, t('wsHomeStart')), h('div', { class: 'actions' }, first.map(([href, key]) => link(href, t(key))))) : null,
    h('section', { 'aria-labelledby': 'ws-home-h' }, h('h2', { id: 'ws-home-h' }, t('wsHomeTitle')), waiting.length ? h('ul', { class: 'cards' }, waiting.map((r) => h('li', { class: 'card todo' },
      h('div', null, h('p', { class: 'badges' }, stateBadge(r.state)), h('h3', null, `${r.publicNo}, ${r.party}`), h('p', { class: 'meta' }, h('span', null, `${t('wsReplyDue')}: ${dateTimeText(r.replyDueAt)}`))),
      h('a', { class: 'btn btn-secondary', href: `#/wholesale/${pathOf(r.side)}/${r.id}` }, t('wsHomeOpen'), hidden(`: ${r.publicNo}`))))) : h('p', { class: 'panel' }, t(can('act') ? 'todoEmpty' : 'todoViewer'))));
}
/** The whole menu of this cabinet. */
export function wholesaleSections(c) {
  return [
    [null, [['#/wholesale', 'navHome', 'home'], ['#/wholesale/notifications', 'navNotices', 'bell']]],
    c.isBuyer && ['wsBuy', [['#/wholesale/catalog', 'wsCatalog', 'search'], ['#/wholesale/favorites', 'wsFavorites', 'star'], ['#/wholesale/selection', 'wsSelection', 'bookmark'], ['#/wholesale/templates', 'wsTemplates', 'list'], ['#/wholesale/sent', 'wsSent', 'send'], ['#/wholesale/places', 'wsPlaces', 'home']]],
    c.isSupplier && ['wsSell', [['#/wholesale/incoming', 'wsIncoming', 'mail'], ['#/wholesale/goods', 'wsGoods', 'list'], can('sell', c) && ['#/wholesale/import', 'wsImport', 'plus'],
      ['#/wholesale/prices', 'wsPrices', 'users'], ['#/wholesale/terms', 'wsTerms', 'check']]],
    ['groupCompany', [['#/company', 'navProfile', 'briefcase'], ['#/team', 'navTeam', 'users'], ['#/wholesale/reports', 'reportsTitle', 'shield']]],
  ];
}
const id = '([0-9a-f-]{36})';
const to = (path, render) => [new RegExp(`^/wholesale/${path}$`), render];
export const wholesaleRoutes = [
  [/^\/wholesale$/, homePage],
  to('goods', seller(goodsPage)), to('goods/new', seller(() => goodsForm(null))), to(`goods/${id}`, seller((m) => goodsForm(m[1]))), to('import', seller(importPage)),
  to('prices', seller(pricesPage)), to(`prices/${id}`, seller((m) => priceListPage(m[1]))), to('terms', seller(termsPage)), to('incoming', seller(() => requestsPage('seller'))), to('incoming/summary', seller(summaryPage)),
  to('catalog', buyer(catalogPage)), to(`catalog/${id}`, buyer((m) => itemPage(m[1]))), to(`catalog/${id}/compare`, buyer((m) => comparePage(m[1]))), to('selection', buyer(selectionPage)), to('favorites', buyer(favoritesPage)), to('templates', buyer(templatesPage)), to(`templates/${id}`, buyer((m) => templatePage(m[1]))), to('places', buyer(placesPage)), to('sent', buyer(() => requestsPage('buyer'))),
  to(`(?:sent|incoming)/${id}`, (m) => requestPage(m[1])),
];
