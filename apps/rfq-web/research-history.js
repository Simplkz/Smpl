// TAP-121: what the company paid before for the same goods - the list, one goods, and its own table of purchases.
// The figures come from the server (history.ts). A past price is never shown as a price of today.
import { act, api, button, can, company, dateText, errorText, field, fromMinor, go, h, input, loadReference, money, named, page, select, setFlash, state, submitting, t, unitName } from './app.js';
import { splitTable } from './prices.js';
import { NEEDED, parsePurchases } from './purchases.js';
import { closed, hasResearch, path, today } from './research.js';
import { MAX_FILE, readSheet, SheetError, writeSheet } from './sheet.js';

const at = (rest = '') => path(`history${rest}`);
const HERE = '#/research/history';
const PART = 100, SHOWN = 50;
const comma = (value) => (state.lang === 'en' ? String(value) : String(value).replace('.', ','));
const cash = (minor, currency) => (currency === 'KZT' ? money(minor) : `${comma(fromMinor(minor))} ${currency}`);
const tenth = (n) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${comma((Math.abs(n) / 10).toFixed(1))}%`;
const terms = (x) => `${t('rsVat')}: ${t(`rsSide_${x.vat}`)}, ${t('rsDelivery')}: ${t(`rsSide_${x.delivery}`)}`;
const who = (x) => `${dateText(x.date)}, ${x.supplier}`;
const changed = (x) => (x.change === null ? '-' : x.change === 0 ? t('rhSame') : h('span', { class: `badge nowrap ${x.change > 0 ? 'badge-warn' : 'badge-ok'}` }, tenth(x.change)));

export async function historyPage() {
  if (!hasResearch(company())) return closed();
  const [{ items, left }] = await Promise.all([api('GET', at()), loadReference()]);
  const load = can('buy') ? h('a', { class: items.length ? 'btn btn-secondary' : 'btn', href: `${HERE}/add` }, t('rhLoad')) : null;
  if (!items.length) return page(t('navHistory'), h('p', { class: 'muted' }, t('rhLead')), h('div', { class: 'panel' }, h('p', null, t('rhEmpty')), h('ul', null, ['rhFrom1', 'rhFrom2', 'rhFrom3'].map((x) => h('li', null, t(x)))), h('div', { class: 'actions' }, load)));
  const find = input('find', 'search', '', { maxlength: 100, autocomplete: 'off' }), body = h('tbody'), status = h('p', { class: 'hint', role: 'status' }), more = button(t('showMore'), { class: 'btn btn-secondary' });
  let shown = SHOWN;
  const cell = (label, value, cls) => h('td', { 'data-label': t(label), class: cls }, h('div', null, value));
  const draw = () => {
    const words = find.value.toLowerCase().split(/\s+/).filter(Boolean), found = items.filter((x) => { const text = [...x.names.map((y) => y.name), x.main.last.supplier].join(' ').toLowerCase(); return words.every((y) => text.includes(y)); });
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
  page(t('navHistory'), h('p', { class: 'muted' }, t('rhLead')), h('p', { class: 'notice' }, t('rhPastOnly')), h('div', { class: 'actions' }, load),
    h('section', { class: 'panel' }, items.length > 5 ? field(t('rhFind'), find) : null, status, h('table', { class: 'stack rh-table' }, h('thead', null, h('tr', null, ['rgName', 'rhLast', 'rhChange', 'rhLowest'].map((x) => h('th', { scope: 'col' }, t(x))))), body), h('div', { class: 'actions' }, more)),
    left ? h('p', { class: 'hint' }, t('rhLeft', { n: left })) : null);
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
  const id = `rh-${i}`, per = (minor) => `${cash(minor, x.currency)} / ${unitName(unit)}`, tile = (name, value, why) => h('li', { class: 'tile' }, h('span', null, name), h('b', null, value), why ? h('span', { class: 'hint' }, why) : null);
  return h('section', { class: 'panel', 'aria-labelledby': id }, h('h2', { id }, t(`rhKind_${x.kind}`)), h('p', { class: 'hint' }, [terms(x), x.currency === 'KZT' ? null : x.currency].filter(Boolean).join(', ')),
    x.kind === 'klick' ? h('p', { class: 'notice' }, t('rhKlick')) : null, x.comparable ? null : h('p', { class: 'notice notice-warn' }, t('rhUnknown')),
    h('ul', { class: 'tiles figures' }, tile(t('rhLast'), per(x.last.unitMinor), who(x.last)),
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
  const joined = x.names.filter((y) => y.key !== x.key);
  page(x.name, h('p', { class: 'notice' }, t('rhPastOnly')), x.series.length > 1 ? h('p', { class: 'hint' }, t('rhSeries')) : null, x.series.map((y, i) => seriesPanel(y, x.unit, i, x.count === 1)), h('p', { class: 'hint' }, t('rhVolume')),
    joined.length || (may && x.others.length) ? h('details', { class: 'panel', open: joined.length > 0 }, h('summary', null, t('rhNames')), h('p', { class: 'hint' }, t('rhNamesHint')),
      joined.length ? h('ul', { class: 'rs-lines' }, joined.map((y) => { const apart = button(t('rhApart'), { class: 'btn btn-quiet', 'aria-label': `${t('rhApart')}: ${y.name}` }); apart.addEventListener('click', () => act(apart, async () => { await api('PUT', at(`/${y.key}/same`), { as: null }); setFlash(t('rhParted')); })); return h('li', null, y.name, ' ', may ? apart : null); })) : null,
      may && x.others.length ? [field(t('rhSameAs'), other), h('div', { class: 'actions' }, same), status] : null) : null);
}

/** An empty table with the right headings and one invented row. */
function sample() {
  const columns = [['rgName', 40], ['rdSupplier', 30], ['rhDate', 14], ['rhPrice', 16], ['qty', 14], ['unit', 12], ['rsVat', 18], ['rsDelivery', 18]].map(([title, width]) => ({ title: t(title), width, fill: true }));
  const url = URL.createObjectURL(new Blob([writeSheet(t('navHistory'), columns, [[t('rhExampleGoods'), t('rhExampleSupplier'), '15.03.2026', '410', '600', unitName('m'), t('rhWordIncluded'), t('rhWordExcluded')]])], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const link = h('a', { href: url, download: 'klick-history.xlsx' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  page(t('rhLoad'), h('p', { class: 'notice' }, t('rsPrivate')), form);
  show();
}
