// TAP-121: what the company paid before for the same goods - the list, one goods, and its own table of purchases.
// The figures come from the server (history.ts). A past price is never shown as a price of today.
import { act, api, ApiError, can, categoryName, company, dateText, go, loadReference, money, named, page, setFlash, state, submitting, unitName } from './app.js';
import { badge, button, check, factList, field, h, input, metric, metrics, noteBox, select, showErrors, t, metricStrip } from './ui.js';
import { closed, hasResearch, path, today } from './preparation.js';
import { negotiationPlan, purchaseRisks, purchaseAdvice, deliveryDays, allocation, demandRows, supplierTerms, quoteTrends, quoteRows, savingOptions, reviewPairs, catalogGroups, catalogItem, priceRows, parseList, compareLists, planSheet, readySheet, columnCode } from './price-lists.js';
import { splitTable } from './prices.js';
import { parsePurchases } from './purchases.js';
import { fromMinor } from './shared.js';
import { MAX_FILE, PRICE_BYTES, PRICE_ROWS, readSheet, SheetError, writeSheet } from './sheet.js';


const at = (rest = '') => path(`history${rest}`);
const HERE = '#/research/history';
const PART = 100, SHOWN = 50;
const comma = (value) => (state.lang === 'en' ? String(value) : String(value).replace('.', ','));
const cash = (minor, currency) => (currency === 'KZT' ? money(minor) : `${comma(fromMinor(minor))} ${currency}`);
const tenth = (n) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${comma((Math.abs(n) / 10).toFixed(1))}%`;
const terms = (x) => `${t('rsVat')}: ${t(`rsSide_${x.vat}`)}, ${t('rsDelivery')}: ${t(`rsSide_${x.delivery}`)}`;
const who = (x) => `${dateText(x.date)}, ${x.supplier}`;
const changed = (x) => (x.change === null ? '-' : x.change === 0 ? t('rhSame') : badge(`nowrap ${x.change > 0 ? 'warn' : 'ok'}`, tenth(x.change)));

export async function historyPage() {
  if (!hasResearch(company())) return closed();
  const [{ items, left }] = await Promise.all([api('GET', at()), loadReference()]);
  const compare = can('buy') ? h('a', { class: 'btn btn-secondary', href: `${HERE}/prices` }, t('pxTitle')) : null;
  const summary = h('a', { class: 'btn btn-secondary', href: `${HERE}/summary` }, t('rhSummary'));
  const load = can('buy') ? h('a', { class: items.length ? 'btn btn-secondary' : 'btn', href: `${HERE}/add` }, t('rhLoad')) : null;
  if (!items.length) return page(t('rhTitle'), h('p', { class: 'muted' }, t('rhLead')), h('div', { class: 'panel' }, h('p', null, t('rhEmpty')), h('ul', null, ['rhFrom1', 'rhFrom2', 'rhFrom3'].map((x) => h('li', null, t(x)))), h('div', { class: 'actions' }, load, compare)));
  const find = input('find', 'search', '', { maxlength: 100, autocomplete: 'off' }), body = h('tbody'), status = h('p', { class: 'hint', role: 'status' }), more = button(t('showMore'), { class: 'btn btn-secondary' });
  let shown = SHOWN;
  const cell = (label, value, cls) => h('td', { 'data-label': t(label), class: cls }, h('div', null, value));
  const draw = () => {
    const words = find.value.toLowerCase().split(/\s+/).filter(Boolean), found = items.filter((x) => { const text = [...x.names.map((y) => y.name), x.main.last.supplier, x.card?.maker, x.card?.model, x.card?.article, x.card?.gtin, x.card?.code].filter(Boolean).join(' ').toLowerCase(); return words.every((y) => text.includes(y)); });
    body.replaceChildren(...found.slice(0, shown).map(({ key, name, unit, count, main }) => h('tr', null,
      h('td', { 'data-label': t('rgName') }, h('div', null, h('a', { href: `${HERE}/${key}` }, name), h('span', { class: 'hint' }, `${t(`rhKind_${main.kind}`)}, ${t('rhCount', { n: count })}`))),
      cell('rhLast', [`${cash(main.last.unitMinor, main.currency)} / ${unitName(unit)}`, h('span', { class: 'hint' }, who(main.last))]),
      cell('rhChange', main.comparable ? changed(main) : t('rhNotCompared')),
      cell('rhLowest', main.lowest ? [cash(main.lowest.unitMinor, main.currency), h('span', { class: 'hint' }, who(main.lowest))] : '-'))));
    status.textContent = found.length === items.length ? t('rhGoods', { n: items.length }) : t('rhFound', { n: found.length, all: items.length });
    more.hidden = found.length <= shown;
  };
  find.addEventListener('input', () => { shown = SHOWN; draw(); });
  more.addEventListener('click', () => { const next = shown; shown += SHOWN; draw(); body.children[next]?.querySelector('a').focus(); });
  draw();
  const n = (test) => String(items.filter(test).length), plain = { plain: true };
  page(t('rhTitle'), h('p', { class: 'muted' }, t('rhLead')), h('div', { class: 'actions' }, summary, load, compare), metricStrip(t('navHistory'), [metric(t('gdLines'), String(items.length), null, plain), metric(t('rhSeen'), String(items.reduce((sum, x) => sum + x.count, 0)), null, plain), metric(t('rhDearer'), n((x) => x.main.comparable && x.main.change > 0), t('rhToBefore'), plain), metric(t('rhCheaper'), n((x) => x.main.comparable && x.main.change < 0), t('rhToBefore'), plain)], true), noteBox('', t('rhPastOnly')),
    h('section', { class: 'panel' }, items.length > 5 ? field(t('rhFind'), find) : null, status, h('table', { class: 'stack rh-table' }, h('thead', null, h('tr', null, ['rgName', 'rhLast', 'rhChange', 'rhLowest'].map((x) => h('th', { scope: 'col' }, t(x))))), body), h('div', { class: 'actions' }, more)),
    left ? h('p', { class: 'hint' }, t('rhLeft', { n: left })) : null);
}

/** Who made it, which one exactly, how the company calls it: the same card for a request, a research and the history. */
function cardPanel(x, may) {
  const c = x.card ?? {}, shown = [['rhMaker', c.maker], ['rhModel', c.model], ['rhArticle', c.article], ['rhGtin', c.gtin], ['rhCode', c.code], ['category', c.category ? categoryName(c.category) : null], ...(c.params ?? []).map((p) => [null, p.value, p.name])].filter(([, value]) => value);
  const facts = shown.length ? factList(shown.map(([key, value, name]) => [h('dt', null, name ?? t(key)), h('dd', null, value)])) : h('p', { class: 'hint' }, t('rhNoCard'));
  if (!may) return h('section', { class: 'panel' }, h('h2', null, t('rhCard')), facts);
  const box = (name, max) => input(name, 'text', c[name], { maxlength: max, autocomplete: 'off' }), leaves = state.ref.categories.filter((y) => y.parentCode || !state.ref.categories.some((z) => z.parentCode === y.code));
  const params = h('textarea', { name: 'params', rows: 3, maxlength: 6000 }, (c.params ?? []).map((p) => `${p.name}: ${p.value}`).join('\n'));
  const form = h('form', { novalidate: true }, h('div', { class: 'grid2' }, field(t('rhMaker'), box('maker', 100), { optional: true }), field(t('rhModel'), box('model', 100), { optional: true })), h('div', { class: 'grid2' }, field(t('rhArticle'), box('article', 100), { optional: true }), field(t('rhGtin'), box('gtin', 20), { optional: true })),
    h('div', { class: 'grid2' }, field(t('rhCode'), box('code', 100), { optional: true }), field(t('category'), select('category', [['', t('rdChoose')], ...leaves.map((y) => [y.code, named(y.name)])], c.category ?? ''), { optional: true })), field(t('rhParams'), params, { hint: t('rhParamsHint'), optional: true }), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('save'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const lines = params.value.split('\n').map((y) => y.trim()).filter(Boolean).map((y) => { const i = y.indexOf(':'); return { name: y.slice(0, Math.max(i, 0)).trim(), value: y.slice(i + 1).trim() }; });
    if (lines.some((y) => !y.name || !y.value)) return showErrors(form, [{ name: 'params', message: t('rhParamsHint') }]);
    submitting(form, async () => {
      try { await api('PUT', at(`/${x.key}/card`), { ...Object.fromEntries(['maker', 'model', 'article', 'gtin', 'code', 'category'].flatMap((name) => { const value = form.elements[name].value.trim(); return value ? [[name, value]] : []; })), params: lines }); } catch (error) { if (error instanceof ApiError && error.status === 400) return showErrors(form, [{ name: 'gtin', message: t('rhBadGtin') }]); throw error; }
      setFlash(t('rhCardSaved'));
      await historyGoodsPage(x.key);
    });
  });
  return h('section', { class: 'panel' }, h('h2', null, t('rhCard')), facts, h('details', { class: 'dc-costs' }, h('summary', null, t(shown.length ? 'rhCardEdit' : 'rhCardAdd')), form));
}
/** What was bought between two days. Sums of different currencies and VAT terms are never added up. */
export async function historySummaryPage() {
  if (!hasResearch(company())) return closed();
  const query = new URLSearchParams(location.hash.split('?')[1] ?? ''), good = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(x ?? '') ? x : null), to = good(query.get('to')) ?? today(), from = good(query.get('from')) ?? `${to.slice(0, 4)}-01-01`;
  const form = h('form', { novalidate: true, class: 'panel' }, h('div', { class: 'grid2' }, field(t('rhFrom'), input('from', 'date', from, { max: today() })), field(t('rhTo'), input('to', 'date', to, { max: today() }))), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('rhShow'))));
  form.addEventListener('submit', (event) => { event.preventDefault(); if (!good(form.from.value) || !good(form.to.value) || form.from.value > form.to.value) return showErrors(form, [{ name: 'from', message: t('rhBadPeriod') }]); go(`${HERE}/summary?from=${form.from.value}&to=${form.to.value}`); });
  const [x] = await Promise.all([api('GET', at(`/report?from=${from}&to=${to}`)), loadReference()]), sum = (y) => `${cash(y.minor, y.currency)}, ${t('rsVat')}: ${t(`rsSide_${y.vat}`)}`;
  const table = (key, heads, rows, hint) => (rows.length ? h('section', { class: 'panel' }, h('h2', null, t(key)), hint ? h('p', { class: 'hint' }, t(hint)) : null, h('table', { class: 'stack rh-table' }, h('thead', null, h('tr', null, heads.map((y) => h('th', { scope: 'col' }, t(y))))), h('tbody', null, rows.map((row) => h('tr', null, row.map((value, i) => h('td', { 'data-label': t(heads[i]) }, h('div', null, value)))))))) : null);
  const link = (y) => h('a', { href: `${HERE}/${y.key}` }, y.name), file = button(t('rhExport'), { class: 'btn btn-secondary' });
  file.addEventListener('click', () => act(file, async () => {
    const plain = (minor) => fromMinor(minor), columns = [['rhPart', 24], ['rgName', 44], ['rhTimes', 12], ['rhSum', 18], ['rsCurrency', 10], ['rsVat', 20]].map(([key, width]) => ({ title: t(key), width }));
    const line = (part, name, y) => [t(part), name, String(y.count), plain(y.minor), y.currency, t(`rsSide_${y.vat}`)];
    download(`klick-${from}-${to}.xlsx`, columns, [...x.sums.map((y) => line('rhSpent', `${from} - ${to}`, y)), ...x.suppliers.map((y) => line('rhSuppliers', y.supplier, y)), ...x.categories.map((y) => line('rhSections', y.category ? categoryName(y.category) : t('rhNoSection'), y))]);
  }));
  page(t('rhSummary'), h('p', { class: 'muted' }, t('rhSummaryLead')), form,
    x.sums.length ? metrics(x.sums.map((y) => metric(`${t('rhSpent')}, ${t('rsVat')}: ${t(`rsSide_${y.vat}`)}`, cash(y.minor, y.currency), t('rhCount', { n: y.count })))) : noteBox('', t('rhNothing')),
    x.withoutQty ? noteBox('warn', t('rhWithoutQty', { n: x.withoutQty })) : null, x.oneSide ? h('p', { class: 'hint' }, t('rhOneSided', { n: x.oneSide })) : null,
    table('rhSuppliers', ['rdSupplier', 'rhTimes', 'rhSum'], x.suppliers.map((y) => [y.supplier, String(y.count), sum(y)])), table('rhSections', ['category', 'rhTimes', 'rhSum'], x.categories.map((y) => [y.category ? categoryName(y.category) : t('rhNoSection'), String(y.count), sum(y)]), 'rhSectionsHint'),
    table('rhVolumes', ['rgName', 'qty', 'rhTimes'], x.goods.map((y) => [link(y), `${comma(y.qty)} ${unitName(y.unit)}`, String(y.count)])), table('rhMoved', ['rgName', 'rhWas', 'rhNow', 'rhChange'], x.changes.map((y) => [link(y), cash(y.beforeMinor, y.currency), cash(y.nowMinor, y.currency), changed(y)]), 'rhMovedHint'),
    table('rhOver', ['rgName', 'rhDate', 'rhNow', 'rhUsualPrice', 'rhOverSum'], x.above.map((y) => [link(y), who(y), cash(y.unitMinor, y.currency), cash(y.usualMinor, y.currency), cash(y.overMinor, y.currency)]), 'rhOverHint'),
    x.sums.length ? h('div', { class: 'actions' }, file) : null);
}

/** The purchases of one series: a bar from zero shows what the figures say, the figures stand beside it. */
function purchases(x, only) {
  const most = x.entries.reduce((a, y) => Math.max(a, Number(y.unitMinor)), 1);
  return h('ul', { class: 'an-rows' }, x.entries.map((y) => {
    const fill = h('span', { class: 'an-fill' });
    fill.style.setProperty('width', `${(Number(y.unitMinor) / most) * 100}%`);
    let remove = null;
    if (y.from === 'file' && can('buy')) {
      remove = button(t('rhRemove'), { class: 'btn btn-quiet', 'aria-label': `${t('rhRemove')}: ${who(y)}` });
      // The second press removes: one slip of a finger does not.
      remove.addEventListener('click', () => { if (!remove.sure) { remove.sure = true; remove.textContent = t('rhSure'); remove.setAttribute('aria-label', `${t('rhSure')} ${who(y)}`); return; } act(remove, async () => { await api('DELETE', at(`/records/${y.id}`)); setFlash(t('rhRemoved')); if (only) go(HERE); }); });
    }
    const from = y.from === 'klick' ? h('a', { href: `#/requests/${y.id}` }, t('rhToRequest')) : y.from === 'research' ? h('a', { href: `#/research/${y.id}` }, t('rhToResearch')) : null;
    return h('li', null, h('span', null, who(y), y.qty ? `, ${comma(y.qty)} ${unitName(y.unit)}` : '', from ? [' ', from] : null, y.from === 'klick' && !y.agreed ? h('span', { class: 'hint' }, ` ${t('rhOneSide')}`) : null), h('b', null, cash(y.unitMinor, x.currency)), h('span', { class: 'an-track', 'aria-hidden': 'true' }, fill), remove);
  }));
}
function seriesPanel(x, unit, i, only) {
  const id = `rh-${i}`, per = (minor) => `${cash(minor, x.currency)} / ${unitName(unit)}`, tile = metric;
  return h('section', { class: 'panel', 'aria-labelledby': id }, h('h2', { id }, t(`rhKind_${x.kind}`)), h('p', { class: 'hint' }, [terms(x), x.currency === 'KZT' ? null : x.currency].filter(Boolean).join(', ')),
    x.kind === 'klick' ? noteBox('', t('rhKlick')) : null, x.comparable ? null : noteBox('warn', t('rhUnknown')),
    metrics(tile(t('rhLast'), per(x.last.unitMinor), who(x.last)),
      x.change === null ? null : tile(t('rhChange'), x.change === 0 ? t('rhSame') : tenth(x.change), t('rhBefore', { price: per(x.previous.unitMinor), who: who(x.previous) })),
      x.lowest ? tile(t('rhLowest'), per(x.lowest.unitMinor), [who(x.lowest), x.aboveLowest ? t('rhAbove', { x: tenth(x.aboveLowest) }) : null].filter(Boolean).join('. ')) : null,
      x.medianMinor ? tile(t('rhMedian'), per(x.medianMinor), t('rhCount', { n: x.count })) : x.meanMinor ? tile(t('rhMean'), per(x.meanMinor), t('rhCount', { n: x.count })) : null),
    x.suppliers.length > 1 ? [h('h3', null, t('rhBySupplier')), h('table', { class: 'stack rh-table' }, h('thead', null, h('tr', null, [t('rdSupplier'), t('rhTimes'), t('rhLast'), t('rhLowest')].map((y) => h('th', { scope: 'col' }, y)))),
      h('tbody', null, x.suppliers.map((y) => h('tr', null, h('td', { 'data-label': t('rdSupplier') }, y.supplier), h('td', { 'data-label': t('rhTimes') }, String(y.count)), h('td', { 'data-label': t('rhLast') }, h('div', null, cash(y.last.unitMinor, x.currency), h('span', { class: 'hint' }, dateText(y.last.date)))),
        h('td', { 'data-label': t('rhLowest') }, h('div', null, cash(y.lowest.unitMinor, x.currency), h('span', { class: 'hint' }, dateText(y.lowest.date))))))))] : null,
    h('h3', null, t('rhAll', { n: x.count })), purchases(x, only));
}
export async function historyGoodsPage(key) {
  if (!hasResearch(company())) return closed();
  const [x] = await Promise.all([api('GET', at(`/${key}`)), loadReference()]), may = can('buy');
  const join = (goods, as, told) => async () => { const made = await api('PUT', at(`/${goods}/same`), { as }); setFlash(t(told)); if (made.key !== key) go(`${HERE}/${made.key}`); };
  const other = select('other', [['', t('rdChoose')], ...x.others.map((y) => [y.key, y.name])], ''), same = button(t('rhJoin'), { class: 'btn btn-secondary' }), status = h('p', { role: 'status' });
  same.addEventListener('click', () => { if (!other.value) { status.textContent = t('rhJoinChoose'); other.focus(); return; } act(same, join(x.key, other.value, 'rhJoined')); });
  const joined = x.names.filter((y) => y.key !== x.key), alike = x.others.filter((y) => y.like);
  const asks = may && alike.length ? h('section', { class: 'panel', 'data-alike': '' }, h('h2', null, t('rhAlike')), h('p', { class: 'hint' }, t('rhAlikeHint')), h('ul', { class: 'rs-lines' }, alike.slice(0, 10).map((y) => { const yes = button(t('rhYesSame'), { class: 'btn btn-secondary', 'aria-label': `${t('rhYesSame')}: ${y.name}` }); yes.addEventListener('click', () => act(yes, join(y.key, x.key, 'rhJoined'))); return h('li', null, h('a', { href: `${HERE}/${y.key}` }, y.name), ' ', h('span', { class: 'hint' }, t(`rhLike_${y.like}`)), ' ', yes); }))) : null;
  page(x.name, noteBox('', t('rhPastOnly')), asks, cardPanel(x, may), x.series.length > 1 ? h('p', { class: 'hint' }, t('rhSeries')) : null, x.series.map((y, i) => seriesPanel(y, x.unit, i, x.count === 1)), h('p', { class: 'hint' }, t('rhVolume')),
    joined.length || (may && x.others.length) ? h('details', { class: 'panel', open: joined.length > 0 }, h('summary', null, t('rhNames')), h('p', { class: 'hint' }, t('rhNamesHint')),
      joined.length ? h('ul', { class: 'rs-lines' }, joined.map((y) => { const apart = button(t('rhApart'), { class: 'btn btn-quiet', 'aria-label': `${t('rhApart')}: ${y.name}` }); apart.addEventListener('click', () => act(apart, async () => { await api('PUT', at(`/${y.key}/same`), { as: null }); setFlash(t('rhParted')); })); return h('li', null, y.name, ' ', may ? apart : null); })) : null,
      may && x.others.length ? [field(t('rhSameAs'), other), h('div', { class: 'actions' }, same), status] : null) : null);
}

function download(name, columns, rows) {
  const url = URL.createObjectURL(new Blob([writeSheet(t('navHistory'), columns, rows)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** An empty table with the right headings and one invented row. */
function sample() {
  const columns = [['rgName', 40], ['rdSupplier', 30], ['rhDate', 14], ['rhPrice', 16], ['qty', 14], ['unit', 12], ['rsVat', 18], ['rsDelivery', 18]].map(([title, width]) => ({ title: t(title), width, fill: true }));
  download('klick-history.xlsx', columns, [[t('rhExampleGoods'), t('rhExampleSupplier'), '15.03.2026', '410', '600', unitName('m'), t('rhWordIncluded'), t('rhWordExcluded')]]);
}
export async function historyLoadPage() {
  if (!hasResearch(company()) || !can('buy')) return closed();
  const ref = await loadReference(), sided = () => ['included', 'excluded', 'unknown'].map((x) => [x, t(`rsSide_${x}`)]);
  const file = h('input', { type: 'file', name: 'purchasesFile', accept: '.xlsx,.csv' }), area = h('textarea', { name: 'purchasesText', rows: 4, spellcheck: 'false' }), status = h('div', { role: 'status' }), rows = h('tbody');
  const usual = { kind: select('kind', ['own', 'contract'].map((x) => [x, t(`rhKind_${x}`)]), 'own'), unit: select('unit', [['', t('rdChoose')], ...ref.units.map((u) => [u.code, named(u.name)])], ''), vat: select('vat', sided(), 'unknown'), delivery: select('delivery', sided(), 'unknown') };
  const save = h('button', { type: 'submit', class: 'btn' }, t('rhAdd', { n: 0 })), rest = h('p', { class: 'hint' });
  const box = h('div', { hidden: true }, h('h3', null, t('rhCheck')), h('table', { class: 'stack rh-table' }, h('thead', null, h('tr', null, ['rgName', 'rdSupplier', 'rhDate', 'rhPrice', 'qty', 'rhTerms'].map((x) => h('th', { scope: 'col' }, t(x))))), rows), rest);
  let tables = null, found = { rows: [], bad: [], missing: [] };
  const say = (text, warn) => h('p', { class: warn ? 'notice notice-warn' : '' }, text);
  const show = () => {
    found = tables ? parsePurchases(tables, ref.units, Object.fromEntries(Object.entries(usual).map(([k, x]) => [k, x.value])), today()) : { rows: [], bad: [], missing: [] };
    status.replaceChildren(...(!tables ? [] : found.missing.length ? [say(t('rhMissing', { x: found.missing.map((x) => t({ name: 'rgName', supplier: 'rdSupplier', date: 'rhDate', price: 'rhPrice' }[x])).join(', ') }), true)]
      : [say(t('rhUnderstood', { n: found.rows.length })), found.bad.length ? say(t('rhBad', { n: found.bad.length, rows: found.bad.slice(0, 15).join(', ') + (found.bad.length > 15 ? '...' : '') }), true) : null].filter(Boolean)));
    const td = (label, value) => h('td', { 'data-label': t(label) }, h('div', null, value));
    rows.replaceChildren(...found.rows.slice(0, 20).map((x) => h('tr', null, td('rgName', x.name), td('rdSupplier', x.supplier), td('rhDate', dateText(x.date)), td('rhPrice', `${cash(x.priceMinor, x.currency)} / ${unitName(x.unit)}`), td('qty', x.qty ? comma(x.qty) : '-'), td('rhTerms', terms(x)))));
    rest.textContent = found.rows.length > 20 ? t('rhMoreRows', { n: found.rows.length - 20 }) : '';
    box.hidden = !found.rows.length;
    save.hidden = !found.rows.length;
    save.textContent = t('rhAdd', { n: found.rows.length });
  };
  for (const x of Object.values(usual)) x.addEventListener('change', show);
  // The file is read in the browser and sent nowhere: only the rows that were understood go to the server, after the button.
  file.addEventListener('change', async () => {
    const [chosen] = file.files;
    if (!chosen) return;
    try {
      if (chosen.size > MAX_FILE) throw new SheetError('big');
      tables = await readSheet(await chosen.arrayBuffer());
      area.value = '';
      show();
    } catch (error) { tables = null; show(); status.replaceChildren(say(t(error instanceof SheetError ? `ofFile_${error.message}` : 'ofFile_broken'), true)); }
    file.value = '';
  });
  area.addEventListener('input', () => { tables = area.value.trim() ? [splitTable(area.value)] : null; show(); });
  const example = button(t('rhSample'), { class: 'btn btn-secondary' });
  example.addEventListener('click', sample);
  const form = h('form', { novalidate: true, class: 'rs-form' }, h('fieldset', null, h('legend', null, t('rhTable')), h('p', { class: 'hint' }, t('rhColumns')), field(t('rhFile'), file, { hint: t('rhFileHint') }), h('details', null, h('summary', null, t('rgPaste')), field(t('rgPasteLabel'), area)), h('div', { class: 'actions' }, example)),
    h('fieldset', null, h('legend', null, t('rhUsual')), h('div', { class: 'grid2' }, field(t('rhTheKind'), usual.kind), field(t('unit'), usual.unit)), h('div', { class: 'grid2' }, field(t('rsVat'), usual.vat), field(t('rsDelivery'), usual.delivery)), h('p', { class: 'hint' }, t('rhUsualHint'))),
    status, box, h('div', { class: 'actions' }, save, h('a', { class: 'btn btn-quiet', href: HERE }, t('cancel'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!found.rows.length) return;
    submitting(form, async () => {
      let added = 0, known = 0;
      for (let i = 0; i < found.rows.length; i += PART) { const made = await api('POST', at(), { rows: found.rows.slice(i, i + PART) }); added += made.added; known += made.known; }
      setFlash([t('rhAdded', { n: added }), known ? t('rhKnown', { n: known }) : ''].filter(Boolean).join(' '));
      go(HERE);
    });
  });
  page(t('rhLoad'), noteBox('', t('rsPrivate')), form);
  show();
}


// TAP-214. Large PDFs never cross the HTTP upload boundary. Use our own static
// PDF.js worker, render bounded previews, and keep OCR and review on the device.
async function localPricePdf(file,current) {
  const pdf = await import('/app/ocr/pdf-5-4-624.js');
  pdf.GlobalWorkerOptions.workerSrc = '/app/ocr/pdf-worker-5-4-624.js';
  const task = pdf.getDocument({ data:new Uint8Array(await file.arrayBuffer()),
    isEvalSupported:false, useWasm:false, enableXfa:false, maxImageSize:32000000,
    disableFontFace:true, useSystemFonts:true, stopAtErrors:true });
  const pages = [];
  try {
    const doc = await task.promise;
    if (!doc.numPages || doc.numPages > 5) throw new SheetError('big');
    for (let n = 1; n <= doc.numPages; n++) {
      if (!current()) throw new Error('cancel');
      const page = await doc.getPage(n);
      const unit = page.getViewport({ scale:1 });
      const viewport = page.getViewport({ scale:2200 / Math.max(unit.width,unit.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      try {
        await page.render({ canvas,canvasContext:canvas.getContext('2d'),viewport }).promise;
        const photo = await new Promise((resolve) => canvas.toBlob(resolve,'image/jpeg',0.92));
        if (!photo) throw new Error('image');
        const { items } = await page.getTextContent();
        const words = items.filter((x) => x.str?.trim()).map((x) => {
          const [left,y] = unit.convertToViewportPoint(x.transform[4],x.transform[5]);
          return [n,left,left+x.width,y,(x.height || 10)*0.8,100,x.str.trim()];
        });
        const cells = priceRows(words);
        pages.push({ photo,cells:cells.some((row) => row.length >= 3) ? cells : null });
      } finally {
        canvas.width = canvas.height = 1;
        page.cleanup();
      }
    }
    return pages;
  } finally { await task.destroy(); }
}


async function documentTables(file, tell, current) {
  let pages;
  if (/\.pdf$/i.test(file.name) && file.size >= MAX_FILE) pages = await localPricePdf(file,current);
  else if (/\.pdf$/i.test(file.name)) {
    const form = new FormData();
    form.append('file', file, 'price.pdf');
    pages = (await api('POST', at('/pdf-preview'), form)).pages;
  } else pages = [{ photo: file }];
  const sheets = [];
  for (const [i, pageData] of pages.entries()) {
    if (!current()) throw new Error('cancel');
    const photo = pageData.photo || (pageData.image && new Blob([Uint8Array.from(atob(pageData.image), (x) => x.charCodeAt(0))], { type: 'image/jpeg' }));
    let rows = pageData.cells;
    if (photo && !rows?.length) {
      const { recognize } = await import('./ocr.js');
      const picture = await createImageBitmap(photo);
      if (picture.width * picture.height > 32000000) { picture.close(); throw new Error('large'); }
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 2400 / Math.max(picture.width, picture.height));
      canvas.width = Math.max(1, Math.round(picture.width * scale));
      canvas.height = Math.max(1, Math.round(picture.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
      picture.close();
      const image = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      canvas.width = canvas.height = 1;
      if (!image || !current()) throw new Error('image');
      const words = await recognize([image], (_, __, done) => tell(i + 1, pages.length, done));
      rows = priceRows(words);
    }
    if (!rows.length) rows = [['']];
    rows.sheetName = t('pxPage', { n: i + 1 });
    rows.review = true;
    rows.photo = photo;
    sheets.push(rows);
  }
  return sheets;
}

// TAP-202. State belongs to this page only. No file, file name or row goes to the API.
// TAP-206. Keep the catalog scoped to this page and company.
function companyCatalog(clearResults) {
  const endpoint = at('/matches');
  const title = h('summary', null, t('cmTitle')), area = h('div'), search = input('catalogSearch','search');
  const error = h('p', { role:'alert' });
  const panel = h('details', { class:'panel', id:'cm-catalog' }, title, field(t('cmSearch'), search), area);
  let records = [], revision = 0, busy = false;
  const label = (x) => [x.supplier,x.sku,x.brand,x.title,x.unit].filter(Boolean).join(' · ');
  const draw = () => {
    const groups = catalogGroups(records), q = search.value.trim().toLowerCase();
    title.textContent = t('cmTitle') + ' (' + groups.length + ')';
    const found = groups.filter((g) => g.links.some((r) => [r.left,r.right].some((x) => label(x).toLowerCase().includes(q))));
    area.replaceChildren();
    if (!found.length) area.append(h('p', null, t('cmEmpty')));
    let cursor = 0;
    const more = button(t('showMore'), { class:'btn btn-secondary' });
    const next = () => {
      more.remove();
      for (const g of found.slice(cursor,cursor+12)) {
        const box = h('details', { class:'panel' }, h('summary', null, label(g.item)));
        box.ontoggle = () => {
          if (!box.open || box.childElementCount > 1) return;
          for (const r of g.links) {
            const remove = button(t('cmForget'), { class:'btn btn-secondary' });
            remove.onclick = async () => {
              if (!remove.sure) { remove.sure = true; remove.textContent = t('rhSure'); return; }
              if (await change(null, r.id)) clearResults();
            };
            box.append(h('section', { class:'panel' }, badge('ok',t(r.kind === 'same' ? 'pmConfirm' : 'pmAccept')),
              h('p', null, label(r.left)), h('p', null, label(r.right)), remove));
          }
        };
        area.append(box);
      }
      cursor += 12;
      if (cursor < found.length) area.append(more);
    };
    more.onclick = next; next();
  };
  search.oninput = draw;
  const refresh = async () => {
    const token = ++revision;
    try {
      const data = await api('GET',endpoint);
      if (token !== revision) return;
      records = data.matches; error.textContent = '';
    } catch {
      if (token !== revision) return;
      records = []; error.textContent = t('cmError');
    }
    draw();
  };
  const change = async (data, id) => {
    if (busy) return false;
    busy = true; revision++;
    try {
      if (id) {
        await api('DELETE',endpoint + '/' + id);
        records = records.filter((x) => x.id !== id);
      } else {
        const saved = await api('PUT',endpoint,data);
        records = [saved,...records.filter((x) => x.id !== saved.id)];
        id = saved.id;
      }
      error.textContent = ''; draw(); return id;
    } catch {
      error.textContent = t('cmError'); return false;
    } finally { busy = false; }
  };
  return { panel, error, refresh, change, get records() { return records; } };
}

// TAP-207. Keep offered prices outside the accounting history.
function quotePanel(catalog) {
  const endpoint = at('/trends'), search = input('trendSearch','search');
  const summary = h('p', { role:'status' }), area = h('div');
  const panel = h('details', { class:'panel', id:'pt-history' },
    h('summary', null, t('ptTrends')), h('p', { class:'hint' }, t('ptRule')),
    field(t('cmSearch'), search), summary, area);
  let rows = [], token = 0;
  const draw = () => {
    const series = quoteTrends(rows,catalog.records);
    search.oninput = () => {
      const q = search.value.trim().toLowerCase();
      const list = series.filter((x) => [x.supplier,x.sku,x.title,x.brand,x.terms,x.tier].some((v) => v.toLowerCase().includes(q)));
      summary.textContent = list.length ? t('ptCounts',{ n:list.length, alerts:list.filter((x) => x.flag).length }) : t('ptEmpty');
      area.replaceChildren();
      const more = button(t('showMore'), { class:'btn btn-secondary' });
      let cursor = 0;
      const next = () => {
        more.remove();
        for (const x of list.slice(cursor,cursor+10)) {
          const delta = x.growth === null ? t('ptFirst') : tenth(Math.round(x.growth*10));
          const box = h('details', { class:'panel', 'data-series':'' },
            h('summary', null, [x.supplier,x.sku,x.title].join(' · '), h('br'), money(x.amount) + ' / ' + x.unit + ' · ' + delta, x.flag ? badge('warn',t('ptCheck')) : null),
            h('p', { class:'hint' }, [x.brand,x.tier,x.terms,dateText(x.date)].filter(Boolean).join(' · ')));
          if (x.flag) box.append(noteBox('warn',t('ptAlert',{ change:tenth(Math.round(x.median*10)) })));
          const peak = Math.max(...x.points.map((p) => Number(p.amount)));
          box.ontoggle = () => {
            if (!box.open || box.querySelector('meter')) return;
            for (const p of x.points) {
              const remove = button(t('rhRemove'), { class:'btn btn-quiet' });
              remove.onclick = async () => {
                if (!remove.sure) { remove.sure = true; remove.textContent = t('rhSure'); return; }
                remove.disabled = true;
                try { await api('DELETE',endpoint + '/' + p.id); await refresh(); }
                catch { summary.textContent = t('ptError'); remove.disabled = false; }
              };
              const label = dateText(p.date) + ' · ' + money(p.amount);
              box.append(h('div', { class:'actions' }, h('span', null, label),
                h('meter', { max:peak, value:p.amount, 'aria-label':label }), remove));
            }
          };
          area.append(box);
        }
        cursor += 10;
        if (cursor < list.length) area.append(more);
      };
      more.onclick = next; next();
    };
    search.oninput();
  };
  const refresh = async () => {
    const current = ++token;
    summary.textContent = t('pxWait');
    try {
      const data = await api('GET',endpoint);
      if (token === current) { rows = data.rows; draw(); }
    } catch { if (token === current) { area.replaceChildren(); summary.textContent = t('ptError'); } }
  };
  panel.ontoggle = () => { if (panel.open) void refresh(); };
  const capture = (entries) => {
    const items = quoteRows(entries);
    const date = input('quoteDate','date',today(),{ min:'2000-01-01', max:today() });
    const terms = input('quoteTerms','text','',{ maxlength:100 });
    const status = h('p',{ role:'status' });
    const save = button(t('ptSave'), { id:'pt-save', disabled:!items.length });
    save.onclick = async () => {
      if (!terms.value.trim() || !date.value || !date.validity.valid) { status.textContent = t('ptMissing'); return; }
      const fixed = { date:date.value, terms:terms.value.trim() };
      delete save.dataset.saved;
      status.textContent = t('pxWait');
      save.disabled = date.disabled = terms.disabled = true;
      let done = 0;
      try {
        while (done < items.length) {
          const batch = items.slice(done,done+20);
          await api('PUT',endpoint,{ ...fixed, rows:batch });
          done += batch.length;
          status.textContent = t('ptProgress',{ n:done, all:items.length });
        }
        save.dataset.saved = 'yes';
        if (panel.open) await refresh();
      } catch { status.textContent = t('ptError') + ' ' + t('ptProgress',{ n:done, all:items.length }); }
      finally { save.disabled = date.disabled = terms.disabled = false; }
    };
    return h('details',{ class:'panel', id:'pt-capture' }, h('summary',null,t('ptSave')),
      h('p',null,t('ptConsent',{ n:items.length, skip:entries.length-items.length })),
      h('div',{ class:'grid2' },field(t('rhDate'),date),field(t('ptTerms'),terms,{ hint:t('ptHint') })),save,status);
  };
  return { panel, capture, draw };
}

// TAP-208. Local planning only. Files and supplier conditions never leave this page.
// The on-screen explanation, clipboard and workbook all use the same sentences.
function decisionNotes(scenarios,label,exact) {
  const base = scenarios[0][1];
  const facts = purchaseAdvice(scenarios,label);
  const plural = new Intl.PluralRules(state.lang);
  const days = (n) => {
    const form = plural.select(n);
    return t(form === 'one' ? 'adOneDay' : form === 'few' ? 'adFewDays' : 'adManyDays',{ n });
  };
  const notes = [];
  for (const { label:key,plan,extra,saved,fewer,tenths,perDay,better } of facts) {
    const parts = [];
    if (key === 'opCost') {
      parts.push(t('adBase',{ price:money(base.total), n:base.groups.length }));
      if (facts.length === 1 && base.days !== null && scenarios[2][1]) parts.push(t('adKeep'));
    } else {
      const pct = tenths === null ? '' : tenths === 0n ? t('adTiny') :
        t('adPercent',{ pct:comma(String(tenths/10n) + (tenths%10n ? '.' + tenths%10n : '')) });
      parts.push(extra ? t('adExtra',{ amount:money(extra), pct, base:money(base.total) }) : t('adEqual'));
      if (fewer) parts.push(t(fewer > 0 ? 'adLess' : 'adMore',{ a:base.groups.length,b:plan.groups.length }));
      if (saved > 0) {
        parts.push(t('adEarlier',{ n:days(saved) }));
        if (extra && perDay) parts.push(t('adDayCost',{ amount:money(perDay) }));
      } else if (saved < 0) parts.push(t('adLater',{ n:days(-saved) }));
      else if (saved === 0) parts.push(t('adSameTime'));
      if (better) {
        const [,alt] = scenarios.find(([name]) => name === better);
        parts.push(t('adBetter',{ name:t(better),money:money(plan.total-alt.total),
          days:plan.days-alt.days,count:plan.groups.length-alt.groups.length }));
      } else if (saved > 0 && extra) parts.push(t('adUrgent'));
      else if (fewer > 0) parts.push(t('adSimple'));
    }
    if (saved === null) parts.push(t('adNoTime'));
    notes.push(t(key) + '. ' + parts.join(' '));
  }
  if (!scenarios[2][1] && base.days !== null) notes.push(t('opNeedDays'));
  if (!exact) notes.push(t('opEstimate'));
  return notes;
}

// Only this supplier's own items and our targets enter the draft.
function negotiationPanel(result,selected,suppliers,isDemo,options = { free:true }) {
  const free = h('input',{ name:'ng-free',checked:options.free,type:'checkbox' });
  const totals = h('div',{ role:'status' }), list = h('div');
  const box = h('section',{ class:'panel','data-negotiation':'' },h('h4',null,t('ngTitle')),
    h('p',{ class:'hint' },t('ngBasis')),check(t('ngFree'),free),totals,list);
  const counters = new Map();
  let lines;
  const render = () => {
    counters.clear();
    const plan = negotiationPlan(result,selected,suppliers,free.checked);
    const summary = t('ngSummary',{ goods:money(plan.goods), freight:money(plan.freight),
      saving:money(plan.saving), target:money(plan.target) });
    totals.replaceChildren(h('p',null,h('strong',null,summary)));
    lines = [[t('ngTitle')],[t('ngBasis')],[summary]];
    list.replaceChildren();
    for (const [index,r] of plan.rows.entries()) {
      const heading = (index+1) + '. ' + r.name + ' · ' + money(r.total);
      const card = h('details',{ class:'panel',open:index === 0 },h('summary',null,heading));
      const rate = comma(String(Number(r.rate)/100)) + '%';
      const request = r.strategy === 'match' ? t('ngMatch') :
        r.strategy === 'waiver' ? t('ngWaive',{ rate }) : t('ngAsk');
      const notes = [request];
      if (r.example) notes.push(t('ngGap',{ rate, gap:money(r.gap), sku:r.example.sku,
        n:String(r.example.units), unit:r.example.unit }));
      const charges = t('ngSplit',{ goods:money(r.saving), freight:money(r.freight) });
      notes.push(charges);
      const items = r.items.map((x) => {
        const label = x.sku + ' · ' + x.qty + ' ' + x.unit;
        if (r.strategy === 'match' && x.target < x.price) counters.set(x.line,x.target);
        return r.strategy === 'match' && x.target < x.price ?
          label + ' · ' + t('ngCounter',{ price:money(x.price),target:money(x.target) }) : label;
      });
      const body = [t('ngHello',{ gross:money(r.gross) }),request,...items];
      if (r.saving) body.push(t('ngTarget',{ amount:money(r.goods) }));
      if (r.freight) body.push(t('ngShip',{ fee:money(r.fee) }));
      body.push(t('ngEnd'));
      const format = select('ng-format',[['wa','WhatsApp'],['mail',t('ngMail')]],'wa');
      const draft = h('textarea',{ name:'ng-message',rows:8 });
      const feedback = h('div',{ role:'status' });
      const edits = new Map();
      const refresh = () => {
        const prefix = isDemo ? [t('spExample')] : [];
        if (format.value === 'mail') prefix.push(t('ngSubject'),'');
        draft.value = edits.get(format.value) ?? [...prefix,...body].join('\n');
        feedback.textContent = '';
      };
      format.onchange = refresh; refresh();
      draft.oninput = () => { edits.set(format.value,draft.value); feedback.textContent = ''; };
      const copy = button(t('ngCopy'),{ class:'btn btn-secondary',onclick:async () => {
        try { await navigator.clipboard.writeText(draft.value); feedback.textContent = t('ngCopied'); }
        catch { draft.focus(); draft.select(); feedback.textContent = t('adSelect'); }
      } });
      card.append(notes.map((x) => h('p',null,x)),field(t('ngChannel'),format),
        field(t('ngMessage'),draft,{ hint:t('ngHint') }),copy,feedback);
      list.append(card);
      lines.push([heading],...notes.map((x) => [x]));
    }
  };
  free.onchange = () => { options.free = free.checked; render(); };
  render();
  return { box,counters,exportRows:() => lines };
}

function riskPanel(result,selected,suppliers,limit) {
  const { risks,unpriced } = purchaseRisks(result,selected,suppliers,limit);
  const heading = t('prkTitle') + ' · ' + risks.length;
  const box = h('section',{ class:'panel','data-risks':'' },h('h4',null,heading));
  const notes = [heading], byLine = new Map();
  const context = [t('prkRules'),limit === null ? t('prkNoLimit') : t('prkLimit') + ' · ' + limit];
  if (unpriced) context.push(t('prkSparse',{ n:unpriced }));
  if (!risks.length) context.push(t('prkClear'));
  box.append(h('p',{ class:'hint' },context.join(' ')));
  notes.push(...context);
  for (const r of risks) {
    const level = t(r.high ? 'prkCritical' : 'prkWatch');
    const key = 'prk'+r.kind;
    const subject = [r.name,t(key)].filter(Boolean).join(' · ');
    const estimate = t(key+'Value',{ amount:money(r.amount), n:r.lines?.length,
      share:comma(String(r.share)), days:r.days, gap:money(r.gap), freight:money(r.freight) });
    const action = t(key+'Action');
    notes.push([level,subject,estimate,action].join(' · '));
    const item = h('div',{ class:'panel','data-risk':r.kind },
      badge(r.high ? 'err' : 'warn',level),' ',h('strong',null,subject),
      h('p',null,estimate),h('p',null,action));
    if (r.lines) {
      const details = h('details',null,h('summary',null,t('prkRows') + ' · ' + r.lines.length));
      const more = button(t('showMore'),{ class:'btn btn-secondary' }), list = h('div');
      for (const line of r.lines) {
        const value = line.reference === null ? money(line.amount) :
          t('prkBenchmark',{ price:money(line.gross),ref:money(line.reference) });
        byLine.set(line.j,[level,t(key),value].join(' · '));
      }
      let cursor = 0;
      const next = () => {
        for (const line of r.lines.slice(cursor,cursor+20)) {
          list.append(h('p',null,line.sku + ' · ' + line.unit + ' · ' + byLine.get(line.j)));
        }
        cursor += 20; more.hidden = cursor >= r.lines.length;
      };
      more.onclick = next; next();
      details.append(list,more); item.append(details);
    }
    box.append(item);
  }
  return { box,notes,byLine };
}

// TAP-212. The demo has no company catalog, price history, uploads or write actions.
export function smartDemoPage() {
  if (!company()?.isBuyer || !hasResearch(company()) || !can('buy')) return closed();
  const products = [
    ['K-01',t('spCable'),'m','200'], ['K-02',t('spSwitch'),'pcs','40'],
    ['K-03',t('spSocket'),'pcs','50'], ['K-04',t('spBox'),'pcs','20']
  ];
  const demo = [
    ['A',10,3000,[500,2500,null,null]],
    ['B',5,2000,[null,null,1800,3500]],
    ['C',8,0,[720,2600,1900,3700]],
    ['D',2,5000,[650,2700,null,null]],
    ['E',2,6000,[null,null,2300,4100]]
  ];
  const entries = demo.flatMap(([code,,,prices]) => {
    const rows = products.flatMap(([sku,name,unit],i) => prices[i] === null ? [] : [[sku,name,unit,String(prices[i])]]);
    return parseList([[['SKU','Name','Unit','Price'],...rows]],'DEMO-'+code+'.csv').lines
      .map((line) => ({ ...line,supplier:'DEMO-'+code }));
  });
  const needs = demandRows([[['SKU','Name','Unit','Qty'],...products]]);
  const { panel } = allocationPanel(entries,{ records:[] },{ demo,needs });
  page(t('spExample'),h('p',{ class:'muted' },t('spNotice')),
    h('div',{ class:'actions' },h('a',{ class:'btn btn-secondary',href:'#/research/smart' },t('spOwnPrices'))),panel);
}

function allocationPanel(entries, catalog, example = null) {
  const deadline = input('op-deadline','text','',{ inputmode:'numeric',maxlength:4 });
  const file = input('demandFile','file','',{ accept:'.csv,.xlsx' });
  const fields = ['fee','minimum','lot','threshold','rate'];
  const labels = ['opFee','opMinimum','opLot','opThreshold','opRate'];
  const terms = [...new Set(entries.map((x) => x.file))].map((name) => {
    const supplier = entries.find((x) => x.file === name).supplier;
    const controls = fields.map((k) => input('op-'+k,'text','0',{ inputmode:'decimal',maxlength:16 }));
    const days = input('op-days','text','',{ inputmode:'numeric',maxlength:4 });
    return { supplier, controls, days, box:h('details',{ class:'panel' },h('summary',null,supplier + ' · ' + name),
      h('div',{ class:'grid2' },controls.map((x,i) => field(t(labels[i]),x)),field(t('opDays'),days,{ optional:true }))) };
  });
  const output = h('div'), status = h('p',{ role:'status' });
  const run = button(t('opRun'),{ id:'op-run',disabled:true });
  let needs = [], version = 0;
  const clear = () => { output.replaceChildren(); status.textContent = ''; };
  deadline.oninput = clear;
  const pins = new Map(), custom = h('details',{ class:'panel',hidden:true });
  // Row numbers refer to the current demand file only. Filtering never changes a pin.
  const manualEditor = () => {
    const search = input('op-find','search'), list = h('div',{ class:'grid2' });
    const summary = h('summary'), more = button(t('showMore'),{ class:'btn btn-secondary' });
    const options = [['',t('opAuto')],...terms.map((row,i) => [String(i),row.supplier])];
    const count = () => { summary.textContent = t('opManual') + ' · ' + pins.size + ' / ' + needs.length; };
    const draw = () => {
      list.replaceChildren();
      const q = search.value.trim().toLowerCase();
      const rows = needs.map((x,i) => [i,[x.sku,x.title,x.unit].join(' ')])
        .filter(([,label]) => label.toLowerCase().includes(q));
      let cursor = 0;
      more.onclick = () => {
        for (const [i,label] of rows.slice(cursor,cursor+20)) {
          const choice = select('op-pin',options,String(pins.get(i) ?? ''));
          choice.onchange = () => {
            if (choice.value === '') pins.delete(i);
            else pins.set(i,Number(choice.value));
            count(); clear();
          };
          list.append(field(label,choice));
        }
        cursor += 20; more.hidden = cursor >= rows.length;
      };
      more.onclick();
    };
    search.oninput = draw;
    custom.replaceChildren(summary,h('p',null,t('opPinHelp')),field(t('opFind'),search),
      button(t('opReset'),{ class:'btn btn-secondary',onclick:() => { pins.clear(); clear(); count(); draw(); } }),list,more);
    count(); draw(); custom.hidden = false;
  };
  for (const row of terms) for (const control of [...row.controls,row.days]) control.oninput = clear;
  file.onchange = async () => {
    clear(); needs = []; run.disabled = true; pins.clear(); custom.hidden = true; custom.replaceChildren();
    const current = ++version, chosen = file.files[0];
    if (!chosen) return;
    status.textContent = t('pxWait');
    try {
      const rows = demandRows(await readSheet(await chosen.arrayBuffer()));
      if (current !== version) return;
      needs = rows; manualEditor(); status.textContent = t('opLoaded',{ n:rows.length }); run.disabled = false;
    } catch { if (current === version) status.textContent = t('opFormat'); }
  };
  const columns = (keys) => keys.map((k) => ({ title:t(k),width:26 }));
  const sample = button(t('opTemplate'),{ class:'btn btn-secondary',onclick:() =>
    download('klick-demand.xlsx',columns(['pxSku','unit','qty','pxName','pxBrand']),[['TEST-001','pcs','10','TEST 001','']]) });
  run.onclick = () => {
    clear();
    let suppliers, limit;
    try {
      limit = deliveryDays(deadline.value);
      suppliers = terms.map(({ supplier,controls,days }) => ({ name:supplier,days:deliveryDays(days.value),
        ...supplierTerms(Object.fromEntries(fields.map((k,i) => [k,controls[i].value]))) }));
      if (suppliers.some((s) => !s.name) || new Set(suppliers.map((s) => s.name.trim().replace(/\s+/g,' ').toLowerCase())).size !== suppliers.length) throw new Error('opInvalid');
    } catch (e) { status.textContent = t(e.message === 'opBadDays' ? 'opBadDays' : 'opInvalid'); return; }
    const result = allocation(needs,entries,catalog.records,suppliers,pins);
    const { best, single, missing, exact, few, fast, balance, manual } = result;
    if (missing.length) {
      status.textContent = t('opMissing',{ n:missing.length,all:needs.length });
      output.append(h('p',null,missing.slice(0,12).map((x) => x.sku).join(', ')),
        button(t('opExportMissing'),{ class:'btn btn-secondary', onclick:() =>
          download('klick-unmatched.xlsx',columns(['pxSku','unit','qty','pxName','pxBrand']),missing.map((x) => [x.sku,x.unit,x.quantity,x.title,x.brand])) }));
      return;
    }
    if (!best) { status.textContent = t('opNone'); return; }
    status.textContent = t(exact ? 'opExactPlan' : 'opEstimate');
    const duration = (x) => x.days === null ? t('opUnknown') : t('opDuration',{ n:x.days });
    const detail = h('div'), cards = h('div',{ class:'grid2' });
    const negotiationOptions = { free:true };
    const show = (label,selected) => {
      detail.replaceChildren(h('h3',{ 'data-plan-total':'' },t(label) + ' · ' + money(selected.total)));
      const notes = decisionNotes(scenarios,label,exact);
      const title = [example ? t('spExample') + ' · ' + t(label) : t(label),money(selected.total),duration(selected),t('opVendors',{ n:selected.groups.length })].join(' · ');
      const negotiation = negotiationPanel(result,selected,suppliers,!!example,negotiationOptions);
      const risk = riskPanel(result,selected,suppliers,limit);
      const report = [title,...notes,...risk.notes].join('\n');
      const feedback = h('div',{ role:'status' });
      const copy = button(t('adCopy'),{ class:'btn btn-secondary',onclick:async () => {
        try {
          await navigator.clipboard.writeText(report);
          feedback.replaceChildren(t('adCopied'));
        } catch {
          const box = h('textarea',{ readonly:true,rows:6,value:report });
          feedback.replaceChildren(field(t('adSelect'),box));
          box.focus(); box.select();
        }
      } });
      detail.append(h('section',{ class:'panel','data-advice':'' },h('h4',null,t('adTitle')),
        notes.map((line) => h('p',null,line)),copy,feedback),negotiation.box,risk.box);
      if (single !== null && single >= selected.total) {
        detail.append(h('p',null,t('opSaving',{ base:money(single),amount:money(single-selected.total) })));
      }
      const caption = (k) => t(k).replace(/, ₸$/, '');
      const summary = ['rdSupplier','opCount','opGross','opDiscount','opFee','total','opDays'];
      const lines = ['pxSku','pxName','qty','unit','rdSupplier','opCode','pxPrice','opGross','opDiscount','opNet','pxFile','prkTitle','ngUnit'];
      const decimal = (n) => (BigInt(n)/100n).toString() + '.' + (BigInt(n)%100n).toString().padStart(2,'0');
      const values = selected.plan.map(({ need,offer,gross,net,i },j) => {
        const group = selected.groups.find((g) => g.name === suppliers[i].name);
        const amount = group.gross >= suppliers[i].threshold ? net : gross;
        return [need.sku,offer.title,need.quantity,need.unit,offer.supplier,offer.sku,decimal(offer.amount),
          decimal(gross),decimal(gross-amount),decimal(amount),offer.file,risk.byLine.get(j) || '',negotiation.counters.has(j) ? decimal(negotiation.counters.get(j)) : ''];
      });
      const summaryRows = selected.groups.map((g) => [g.name,String(g.count),...[g.gross,g.discount,g.fee,g.total].map(decimal),String(g.days ?? '')]);
      detail.append(button(t('opExport'),{ class:'btn btn-secondary',onclick:() =>
        download(example ? 'klick-demo-allocation.xlsx' : 'klick-allocation.xlsx',columns(summary).concat(lines.slice(summary.length).map(() => ({ title:'',width:26 }))),
          [...summaryRows,[t('total'),String(needs.length),'','','',decimal(selected.total),String(selected.days ?? '')],[],[t(label),t(exact ? 'opExactPlan' : 'opEstimate')],[],lines.map((k) => t(k)),...values,[],[t('adTitle')],[title],...notes.map((line) => [line]),[],...risk.notes.map((line) => [line]),[],...negotiation.exportRows()]) }));
      for (const g of selected.groups) {
        const list = h('div'), more = button(t('showMore'),{ class:'btn btn-secondary' });
        const rows = values.filter((v) => v[4] === g.name);
        let cursor = 0;
        const next = () => {
          for (const v of rows.slice(cursor,cursor+20)) list.append(h('p',null,v[0] + ' / ' + v[5] + ' · ' + v[1],
            h('br'),v[2] + ' ' + v[3] + ' × ' + v[6] + ' ₸ · ' + caption('opNet') + ' ' + v[9] + ' ₸'));
          cursor += 20; more.hidden = cursor >= rows.length;
        };
        more.onclick = next; next();
        detail.append(h('details',{ class:'panel' },h('summary',null,g.name + ' · ' + g.count + ' · ' + money(g.total) + ' · ' + duration(g)),
          h('p',null,caption('opGross') + ' ' + money(g.gross),h('br'),caption('opDiscount') + ' ' + money(g.discount),
            h('br'),caption('opFee') + ' ' + money(g.fee)),list,more));
      }
    };
    const scenarios = [['opCost',best],['opFew',few],['opFast',fast],['opBalance',balance],['opManual',manual]];
    const buttons = [];
    for (const [label,plan] of scenarios) {
      const card = h('div',{ class:'panel','data-scenario':label });
      const pick = button(t(label),{ class:'btn btn-secondary',disabled:!plan });
      buttons.push(pick);
      card.append(pick);
      if (plan) {
        const diff = plan.days === null || best.days === null ? null : plan.days-best.days;
        const delta = diff === null ? '' : ' (' + (diff > 0 ? '+' : '') + diff + ')';
        card.append(h('p',null,h('strong',null,money(plan.total)),' (+' + money(plan.total-best.total) + ')',
          h('br'),duration(plan) + delta,' · ',t('opVendors',{ n:plan.groups.length })));
        if (label === 'opManual' && !pins.size) card.append(h('small',null,t('opAuto')));
        pick.onclick = () => {
          for (const b of buttons) {
            b.className = b === pick ? 'btn' : 'btn btn-secondary';
            b.setAttribute('aria-pressed',String(b === pick));
          }
          show(label,plan);
        };
      } else card.append(h('p',null,t(label === 'opManual' ? 'opPinFail' : 'opNeedDays')));
      cards.append(card);
    }
    output.append(h('p',null,t('opCompare')),cards,detail);
    buttons[0].click();
  };
  if (example) {
    needs = example.needs;
    deadline.value = '6';
    terms.forEach(({ controls,days },i) => {
      days.value = String(example.demo[i][1]);
      controls[0].value = String(example.demo[i][2]);
    });
    terms[0].controls[3].value = '210000';
    terms[0].controls[4].value = '5';
    pins.set(2,2); pins.set(3,2);
    manualEditor();
    const prices = h('details',{ class:'panel' },h('summary',null,t('spSource')),
      needs.map((x) => h('div',null,h('strong',null,x.title + ' · ' + x.quantity + ' ' + x.unit),
        h('p',null,entries.filter((y) => y.sku === x.sku).map((y) => y.supplier + ' · ' + money(y.amount)).join(' / ')))));
    const settings = h('details',{ class:'panel' },h('summary',null,t('spEdit')),
      h('p',null,t('opRules')),field(t('prkLimit'),deadline),terms.map((x) => x.box),custom);
    run.disabled = false;
    const panel = h('div',{ id:'op-panel' },prices,settings,run,status,output);
    run.click();
    return { panel,clear };
  }
  const panel = h('details',{ class:'panel',id:'op-panel' },h('summary',null,t('opTitle')),
    h('p',null,t('opIntro')),field(t('opFile'),file),sample,h('p',{ class:'hint' },t('opRules')),
    field(t('prkLimit'),deadline,{ optional:true }),h('p',null,t('opDayHelp')),terms.map((x) => x.box),custom,run,status,output);
  return { panel,clear };
}

function savingsPanel(entries, records) {
  const options = savingOptions(entries,records);
  const box = h('details',{ class:'panel', id:'pt-savings' },h('summary',null,t('ptSavings')));
  if (!options.length) { box.append(h('p',null,t('ptNone'))); return box; }
  const pick = select('quoteBase',options.map(({ from:x },i) => [String(i),[x.supplier,x.sku,x.title,x.unit].join(' · ')]),'0');
  const qty = input('quoteQty','number','1',{ min:1,max:1000000000,step:1 });
  const result = h('p',{ role:'status','data-saving':'' });
  const draw = () => {
    const { from, best, gap } = options[Number(pick.value)];
    result.replaceChildren();
    if (!qty.validity.valid || !qty.value) { result.textContent = t('ptQty'); return; }
    result.append(h('strong',null,money(gap*BigInt(qty.valueAsNumber))), h('br'),
      from.supplier + ' · ' + money(from.amount) + ' / ' + from.unit, h('br'),
      best.supplier + ' · ' + best.sku + ' · ' + money(best.amount) + ' / ' + best.unit);
  };
  pick.onchange = draw; qty.oninput = draw; draw();
  box.append(h('p',{ class:'hint' },t('ptBasis')),h('div',{ class:'grid2' },
    field(t('ptBase'),pick),field(t('ptQty'),qty)),result);
  return box;
}

export function priceListsPage(smart = false) {
  if (!hasResearch(company()) || !can('buy')) return closed();
  const files = h('input', { type: 'file', name: 'priceLists', multiple: true, accept: '.xlsx,.csv,.pdf,.jpg,.jpeg,.png,.webp' });
  const confirmed = h('input', { type: 'checkbox', name: 'sameTerms' });
  const run = button(t('pxTitle'), { id: 'px-run' });
  const status = h('p', { role: 'status', class: 'hint' });
  const results = h('div', { id: 'px-results' });
  let generation = 0;
  const invalidate = () => { generation++; results.replaceChildren(); status.textContent = ''; run.disabled = false; };
  confirmed.onchange = () => { results.replaceChildren(); status.textContent = ''; };
  const mapping = h('div', { id: 'px-mapping' });
  const read = button(t('pxRead'), { id: 'px-read', class: 'btn btn-secondary', hidden: true });
  const reset = button(t('pxReset'), { id: 'px-reset', class: 'btn btn-secondary', onclick: () => {
    files.value = ''; clear(); files.focus();
  } });
  const sampleList = button(t('pxSample'), { class: 'btn btn-secondary', onclick: () => {
    download('klick-sample.xlsx', ['pxSku', 'pxName', 'unit', 'pxPrice'].map((k) => ({ title: t(k), width: 26 })),
      [['TEST-001', 'TEST 001', 'pcs', '1250.50']]);
  } });
  const catalog = companyCatalog(() => { results.replaceChildren(); status.textContent = t('cmAgain'); trends.draw(); });
  const trends = quotePanel(catalog);
  page(t(smart ? 'navSmartBuying' : 'pxTitle'), h('p',{ class:'muted' },t('spIntro')),
    h('div',{ class:'actions' },h('a',{ class:'btn',id:'smart-demo',href:'#/research/smart/demo' },t('spTry'))),
    h('a', { href: HERE }, t('rhTitle')), h('p', null, t('pxLead')), catalog.error, catalog.panel, trends.panel,
    h('div', { class: 'panel' }, field(t('pxFiles'), files, { hint: t('pxHelp') }),
      read, mapping, check(t('pxAgree'), confirmed),
      h('div', { class: 'actions' }, run, sampleList, reset), status), results);
  void catalog.refresh().then(() => { if (trends.panel.open) trends.draw(); });
  let books = [];
  const changed = () => { results.replaceChildren(); confirmed.checked = false; status.textContent = ''; };
  const configure = (book, index) => {
    const rows = book.tables[index];
    if (!rows.length) return;
    const caption = book.name + ' · ' + (rows.sheetName || String(index + 1));
    const summary = h('summary', { class: 'hint' }), controls = h('div');
    const panel = h('details', { class: 'panel' }, summary, controls);
    const draw = () => {
      const plan = book.plans[index];
      const skip = input('ignoreSheet', 'checkbox');
      skip.checked = plan.skip;
      skip.onchange = () => { changed(); plan.skip = skip.checked; plan.verified = plan.dirty = false; draw(); };
      const preview = h('div'), info = h('p', { class: 'hint', role: 'status' });
      const options = [['', '-'], ...plan.labels.map((s, i) => [String(i), columnCode(i) + ' · ' + s.slice(0, 90)])];
      const fields = [['sku','pxSku'], ['title','pxName'], ['unit','unit'], ['price','pxPrice'], ['brand','pxBrand'], ['currency','pxCurrency']];
      const update = () => {
        const p = plan.fields.price, ok = readySheet(plan);
        const label = plan.skip ? t('pxSkip') : ok ? columnCode(p) + ' · ' + plan.labels[p] : t('pxReview');
        summary.textContent = caption + ' / ' + label;
        info.textContent = ok ? t('pxPreview') : t('pxMapHint');
        preview.replaceChildren(...rows.slice(plan.start + 1, plan.start + 4).map((row, offset) => {
          const n = plan.start + offset + 1;
          return h('p', { class: 'hint' }, (rows.positions?.[n] || n + 1) + '. ' +
            fields.map(([k, title]) => t(title) + ': ' + String(row[plan.fields[k]] || '-').slice(0, 80)).join(' · '));
        }));
      };
      controls.replaceChildren(check(t('pxSkip'), skip));
      if (plan.skip) { update(); return; }
      const rowSelect = select('headerRow', rows.slice(0, 100).map((row, n) => [String(n), (rows.positions?.[n] || n + 1) + '. ' + row.filter(Boolean).join(' / ').slice(0, 95)]), String(plan.start));
      rowSelect.onchange = () => { changed(); book.plans[index] = planSheet(rows, Number(rowSelect.value)); draw(); };
      const grid = h('div', { class: 'grid2' });
      for (const [k, title] of fields) {
        const column = select('map-' + k, options, String(plan.fields[k] ?? ''));
        column.onchange = () => {
          changed();
          if (column.value === '') delete plan.fields[k]; else plan.fields[k] = Number(column.value);
          update();
        };
        grid.append(field(t(title), column, { optional: k === 'brand' || k === 'currency' }));
      }
      if (rows.review) {
        const area = h('textarea', { name: 'pxText', rows: 8, maxlength: 150000, spellcheck: 'false' },
          rows.map((row) => row.map((cell) => cell.replace(/[\r\n|]/g, ' ')).join(' | ')).join('\n'));
        const verify = input('pxVerified', 'checkbox');
        verify.checked = !!plan.verified;
        verify.onchange = () => { changed(); plan.verified = verify.checked; };
        const apply = button(t('pxApply'), { 'data-apply-text': '', class: 'btn btn-secondary', onclick: () => {
          const edited = area.value.split(/\r?\n/).map((s) => s.split('|').map((x) => x.trim()));
          if (edited.length > 2000 || edited.some((r) => r.length > 200) || area.value.length > 150000) {
            status.textContent = t('pxProblem'); return;
          }
          changed();
          rows.splice(0, rows.length, ...edited);
          book.plans[index] = planSheet(rows);
          draw();
        } });
        apply.disabled = true;
        area.oninput = () => {
          changed(); skip.disabled = true; plan.dirty = true; plan.verified = verify.checked = false;
          verify.disabled = true; apply.disabled = false;
          for (const x of controls.querySelectorAll('select')) x.disabled = true;
        };
        if (rows.photo) {
          const original = h('div', { class: 'scroll-x' });
          const show = button(t('pxOriginal'), { class: 'btn btn-secondary', onclick: async () => {
            if (original.childElementCount) { original.replaceChildren(); return; }
            const bitmap = await createImageBitmap(rows.photo);
            const canvas = h('canvas', { 'aria-label': t('pxOriginal') });
            const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
            canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
            canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            bitmap.close(); original.replaceChildren(canvas);
          } });
          controls.append(show, original);
        }
        controls.append(field(t('pxEdit'), area, { hint: t('pxEditHelp') }), apply, check(t('pxVerify'), verify));
        grid.onchange = () => { plan.verified = verify.checked = false; };
      }
      controls.append(field(t('pxHeader'), rowSelect), grid, info, preview);
      update();
    };
    draw(); panel.open = !!rows.review || !readySheet(book.plans[index]); mapping.append(panel);
  };
  const clear = () => { invalidate(); books = []; read.hidden = true; mapping.replaceChildren(); confirmed.checked = false; };
  const processBatch = async (approved) => {
    clear();
    const current = generation, batch = Array.from(files.files);
    if (batch.length < 2 || batch.length > 10 || new Set(batch.map((x) => x.name.toLowerCase())).size !== batch.length ||
        batch.some((x) => !/\.(xlsx|csv|pdf|jpe?g|png|webp)$/i.test(x.name) || x.size > PRICE_BYTES)) {
      status.textContent = t('pxLimit'); return;
    }
    run.disabled = true;
    if (!approved && batch.some((x) => /\.pdf$/i.test(x.name))) {
      status.textContent = t('pxPdf'); read.hidden = false; return;
    }
    status.textContent = t('pxWait');
    for (const file of batch) {
      try {
        const active = () => generation === current && results.isConnected;
        if (!active()) return;
        status.textContent = t('pxProgress',{ n:books.length+1,all:batch.length,name:file.name });
        const tables = /\.(xlsx|csv)$/i.test(file.name) ? await readSheet(await file.arrayBuffer(),{ prices:true }) :
          await documentTables(file, (n, all, done) => { if (active()) status.textContent = file.name + ' · ' + t('rdReading', { n, all, done }); }, active);
        if (generation !== current || !results.isConnected) return;
        if (!tables.some((sheet) => sheet.length) || tables.reduce((sum, rows) => sum + rows.length, 0) > PRICE_ROWS) throw new SheetError('big');
        books.push({ name: file.name, tables, plans: tables.map((sheet) => planSheet(sheet)) });
      } catch (error) {
        if (generation !== current) return;
        books.push({ name:file.name,tables:[],plans:[],problem:error.message === 'big' ? 'pxStructure' : 'pxProblem' });
      }
    }
    await catalog.refresh();
    if (generation !== current) return;
    for (const book of books) {
      const supplier = input('catalogSupplier','text');
      supplier.value = book.name.replace(/\.[^.]+$/, '').slice(0,200);
      supplier.maxLength = 200;
      supplier.oninput = changed;
      book.supplier = supplier;
      mapping.append(field(t('cmSupplier') + ' · ' + book.name, supplier, { hint:t('cmHint') }));
      if (!book.tables.length) mapping.append(noteBox('warn', book.name + ': ' + t(book.problem || 'pxProblem')));
      book.tables.forEach((_, index) => configure(book, index));
    }
    status.textContent = t('pxInspect');
    run.disabled = false;
    confirmed.checked = false;
  };
  files.onchange = () => processBatch(false);
  read.onclick = () => processBatch(true);
  run.onclick = () => {
    if (books.some((book) => book.plans.some((p, i) => book.tables[i].review && !p.skip && (!p.verified || p.dirty)))) {
      status.textContent = t('pxMust'); return;
    }
    if (books.filter((book) => book.tables.length).length < 2) { status.textContent = t('pxLimit'); return; }
    if (books.some((book) => book.plans.some((plan, i) => book.tables[i].length && !plan.skip && !readySheet(plan)))) {
      status.textContent = t('pxMapHint'); return;
    }
    if (!confirmed.checked) { status.textContent = t('pxConfirm'); confirmed.focus(); return; }
    results.replaceChildren();
    const lists = books.map((book) => {
      const list = parseList(book.tables, book.name, book.plans);
      for (const line of list.lines) line.supplier = book.supplier.value.trim();
      return list;
    });
    if (!lists.some((list) => list.lines.length || list.issues.length)) { status.textContent = t('pxNo'); return; }
    const groups = compareLists(lists), issues = lists.flatMap((x) => x.issues);
    const n = groups.filter((x) => x.best !== null).length;
    status.textContent = t('pxSummary', { n, other: groups.length - n, bad: issues.length });
    const source = (x) => x.row ? [t('pxWhere', { s: x.sheet, r: x.row }), x.priceLabel].filter(Boolean).join(' · ') : '';
    const headings = ['pxSku', 'pxName', 'unit', 'pxFile', 'pxPrice', 'pxState', 'pxSource'];
    const columns = headings.map((k, i) => ({ title: t(k), width: i === 1 ? 45 : 26, number: i === 4 }));
    const entries = groups.flatMap(({ rows, best, reason }) => rows.map((line) => ({
      ...line, reason: reason || (line.amount === best ? 'pxBest' : ''),
    })));
    const cells = (x) => [x.sku, [x.brand, x.title].filter(Boolean).join(' '), x.unit, x.file,
      fromMinor(x.amount), x.reason ? t(x.reason) : '', source(x)];
    const exportList = button(t('pxExport'), { class: 'btn btn-secondary', onclick: () =>
      download('klick-prices.xlsx', columns, [...entries.map(cells), ...issues.map((x) => ['', '', '', x.file, '', t(x.reason), source(x)])]) });
    results.append(noteBox('', t('pxPartial')));
    if (issues.length) {
      const log = h('ul'), moreIssues = button(t('showMore'), { class: 'btn btn-secondary' });
      let count = 0;
      const add = () => {
        for (const x of issues.slice(count, count + SHOWN)) log.append(h('li', null, [x.file, source(x), t(x.reason)].filter(Boolean).join(' · ')));
        count += SHOWN; moreIssues.hidden = count >= issues.length;
      };
      moreIssues.onclick = add; add();
      results.append(h('details', { class: 'panel' }, h('summary', null, t('pxReview') + ' (' + issues.length + ')'), log, moreIssues));
    }
    if (!entries.length) return;
    const optimizer = allocationPanel(entries,catalog);
    if (smart) optimizer.panel.open = true;
    const savings = h('div',null,savingsPanel(entries,catalog.records));
    const recalculate = () => { optimizer.clear(); savings.replaceChildren(savingsPanel(entries,catalog.records)); trends.draw(); };
    results.append(optimizer.panel,savings,trends.capture(entries),pairReview(entries, source, catalog, recalculate));
    const query = input('priceFind', 'search'), body = h('tbody');
    const more = button(t('showMore'), { class: 'btn btn-secondary' });
    const empty = h('p', null, t('pxNo'));
    const table = h('table', { class: 'stack', 'aria-label': t('pxResult') },
      h('thead', null, h('tr', null, headings.map((k) => h('th', { scope: 'col' }, t(k))))), body);
    let filtered, cursor;
    const next = () => {
      for (const x of filtered.slice(cursor, cursor + SHOWN)) {
        const values = cells(x);
        values[4] = money(x.amount);
        if (x.reason === 'pxBest') values[5] = badge('ok', t('pxBest'));
        body.append(h('tr', { 'data-price-result': x.reason }, values.map((v, i) => h('td', { 'data-label': t(headings[i]) }, h('div', null, v)))));
      }
      cursor += SHOWN; more.hidden = cursor >= filtered.length;
    };
    const filter = () => {
      const q = query.value.trim().toLowerCase();
      filtered = entries.filter((x) => [x.sku, x.title, x.brand].some((v) => v.toLowerCase().includes(q)));
      cursor = 0; body.replaceChildren(); empty.hidden = !!filtered.length; table.hidden = !filtered.length; next();
    };
    query.oninput = filter; more.onclick = next; filter();
    results.append(h('h2', null, t('pxResult')), h('div', { class: 'actions' }, exportList),
      field(t('pxSearch'), query), empty, h('div', { class: 'scroll-x' }, table), more);
  };
}

// TAP-205/206. Only explicit confirmations enter the catalog.
function pairReview(lines, source, catalog, recalculate) {
  const { pairs, limited } = reviewPairs(lines, catalog.records);
  const root = h('details', { class: 'panel', id: 'pm-review' },
    h('summary', null, t('pmTitle') + ' (' + pairs.length + ')'));
  if (limited) root.append(noteBox('warn', t('pmLimit')));
  if (!pairs.length) { root.append(h('p', null, t('pmEmpty'))); return root; }
  const query = input('pairSearch', 'search');
  const counted = h('p', { role: 'status', class: 'hint' });
  const area = h('div');
  const accepted = () => pairs.filter((p) => ['pmConfirm','pmAccept'].includes(p.decision));
  const save = button(t('pmExport'), { class: 'btn btn-secondary', onclick: () => {
    const columns = ['pmPair','pxState','pxFile','pxSku','pxName','unit','pxPrice','pxSource','pmEvidence']
      .map((name,i) => ({ title:t(name), width:i === 4 ? 44 : 26, number:i === 6 }));
    download('klick-matches.xlsx', columns, accepted().flatMap((p) => [p.left,p.right].map((x) =>
      [String(pairs.indexOf(p)+1),t(p.decision),x.file,x.sku,[x.brand,x.title].filter(Boolean).join(' '),x.unit,fromMinor(x.amount),source(x),p.evidence])));
  } });
  const count = () => {
    const n = accepted().length;
    counted.textContent = t('pmApproved') + ': ' + n;
    save.disabled = !n;
  };
  const card = (p) => {
    const box = h('section', { class: 'panel', 'data-pair': p.kind });
    const stateBox = h('div');
    const warning = h('p', { role:'alert' });
    const render = () => {
      const actions = h('div', { class:'actions' });
      for (const k of p.decision ? ['pmUndo'] : ['pmConfirm','pmAccept','pmReject']) {
        const item = button(t(k), { class: 'btn btn-secondary', 'data-choice': k, onclick: async () => {
          if (p.pending) return;
          warning.textContent = '';
          if (p.id || k === 'pmConfirm' || k === 'pmAccept') {
            if (p.ambiguous || !p.left.supplier || !p.right.supplier) { warning.textContent = t('cmAmbiguous'); return; }
            p.pending = true; item.disabled = true;
            const saved = await catalog.change({ kind:k === 'pmConfirm' ? 'same' : 'analog',
              left:catalogItem(p.left), right:catalogItem(p.right) }, p.id);
            p.pending = false; item.disabled = false;
            if (!saved) { warning.textContent = t('cmError'); return; }
            p.id = k === 'pmUndo' ? null : saved;
            p.restored = false;
            recalculate();
          }
          p.decision = k === 'pmUndo' ? '' : k;
          render(); count(); stateBox.querySelector('button').focus();
        } });
        actions.append(item);
      }
      stateBox.replaceChildren();
      if (p.decision) stateBox.append(badge(p.decision === 'pmReject' ? '' : 'ok', t(p.decision)));
      if (p.decision && p.decision !== 'pmReject') {
        const delta = BigInt(p.left.amount) - BigInt(p.right.amount);
        stateBox.append(h('p', { 'data-difference': '' }, !delta ? t('pmEqual') :
          t('pmLower') + ': ' + (delta < 0n ? p.left.file : p.right.file) + '. ' + t('pmDifference') + ': ' + money(delta < 0n ? -delta : delta)));
      }
      if (p.id) stateBox.append(badge('ok', t(p.restored ? 'cmAuto' : 'cmSaved')));
      stateBox.append(actions, warning);
    };
    box.append(h('h3', null, t('pmPair') + ' ' + (pairs.indexOf(p)+1) + ' · ' + t(p.kind)),
      h('p', { class:'hint' }, p.evidence ? t('pmEvidence') + ': ' + p.evidence : t('cmSource')));
    for (const x of [p.left,p.right]) box.append(h('p', null,
      h('strong', null, [x.brand,x.title].filter(Boolean).join(' ')), ' · ' + x.sku, h('br'),
      money(x.amount) + ' / ' + x.unit, h('br'), h('span', { class:'hint' }, x.supplier + ' · ' + x.file + ' · ' + source(x))));
    render(); box.append(stateBox); return box;
  };
  let filtered, cursor;
  const more = button(t('showMore'), { class:'btn btn-secondary' });
  const next = () => {
    for (const p of filtered.slice(cursor,cursor+8)) area.append(card(p));
    cursor += 8; more.hidden = cursor >= filtered.length;
  };
  query.oninput = () => {
    const q = query.value.trim().toLowerCase();
    filtered = pairs.filter((p) => [p.left,p.right].some((x) => [x.title,x.brand,x.sku,x.file].some((v) => v.toLowerCase().includes(q))));
    area.replaceChildren(); cursor = 0; next();
    if (!filtered.length) area.append(h('p', null, t('pmEmpty')));
  };
  more.onclick = next;
  root.append(h('p', null, t('pmLead')), field(t('pmSearch'), query), counted, save, area, more);
  count(); query.oninput(); return root;
}
