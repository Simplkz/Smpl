// TAP-104: market research of a buyer - the need, a draft specification, observed prices and their range, fixed versions.
// The figures come from the server; nothing here is sent to suppliers. A commercial need can be carried into a request form,
// which the buyer checks and publishes by hand.
import { act, api, ApiError, can, categoryName, company, dateText, dateTimeText, errorText, go, loadReference, money, named, page, setFlash, state, submitting, unitName } from './app.js';
import { badge, button, check, field, h, icon, input, metric, metrics, noteBox, required, select, showErrors, t, tip, box, split, factList } from './ui.js';
import { equivalentBlock, equivalentsPanel, readEquivalents, syncEquivalents } from './analogs.js';
import { approvalPanel, askApproval } from './approvals.js';
import { describeBlock } from './describe.js';
import { categorySelect, closed, contextOptions, hasResearch, options, path, statusBadge, today } from './preparation.js';
import { parsePrices, readMinor, readQty } from './prices.js';
import { startRequest } from './requests.js';
import { docText, documentsPanel } from './research-docs.js';
import { fromMinor, showItemErrors } from './shared.js';
import { checksBeside } from './speccheck.js';
import { statisticsPanel } from './statistics.js';
import { categoryFinder } from './unfinished.js';
import { loadLinks, purchaseTrack, requestsOf, verdictStep } from './workflow.js';


const KINDS = ['offer', 'contract', 'catalog', 'own', 'plan'];
const MAX_PRICES = 200, MAX_LINES = 60, MAX_EQUIVALENTS = 10;
const sided = () => options('rsSide_', ['included', 'excluded', 'unknown']);
const number = (value) => (state.lang === 'en' ? value : String(value).replace('.', ','));
const CURRENCIES = ['KZT', 'USD', 'EUR', 'RUB', 'CNY'];
// ---------- The figures ----------
const tenth = (n) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${number((Math.abs(n) / 10).toFixed(1))}%`;
/** A version fixed before TAP-118 has no summary: its own figures stay as they were. */
function summaryTiles({ estimate, past, quality, trust, readiness }, body, tile) {
  const score = (name, x) => (x ? tile(t(name), t(`rsQ_${x.level}`), t('rsQScore', { n: x.score })) : null);
  const amount = `${number(body.need.qty)} ${unitName(body.need.unit)}`;
  return h('ul', { class: 'tiles figures' },
    tile(t('rsBudget', { qty: number(body.need.qty), unit: unitName(body.need.unit) }), estimate ? money(estimate.midMinor) : '-', estimate ? (estimate.count > 1 ? `${money(estimate.minMinor)} - ${money(estimate.maxMinor)}` : t('rsOnePrice')) : t('rsNoEstimate', { amount })),
    estimate ? tile(t('rsUnitPrice'), money(estimate.unitMinor), t(`rsBy_${estimate.by}`, { n: estimate.count })) : null,
    past ? tile(t('rsPast'), past.shift === null ? money(past.meanMinor) : tenth(past.shift), t('rsPastWhy', { price: money(past.meanMinor), n: past.count, from: dateText(past.from), to: dateText(past.to) })) : null,
    score('rsQuality', quality), score('rsTrust', trust), score('rsReady', readiness));
}
function warningsList(warnings, body) {
  const missing = warnings.filter((x) => x.code === 'missing'), rest = warnings.filter((x) => x.code !== 'missing');
  const lines = rest.map((w) => h('li', null, w.line ? `${body.spec.lines[w.line - 1].name}: ` : '', t(`rsWarn_${w.code}`, { n: w.with })));
  if (missing.length) lines.push(h('li', null, t('rsWarn_missing', { names: missing.map((x) => named(x.name)).join(', ') })));
  return lines.length ? h('details', { open: true }, h('summary', null, t('rsWarnings', { n: lines.length })), h('ul', null, lines)) : null;
}
/** Three separate answers: how full the price data is, how far the sources can be believed, whether the specification is ready. */
const scoreWhy = (name, x) => (x ? h('details', { 'data-score': name }, h('summary', null, t(`${name}Why`)), h('ul', null, x.parts.map((p) => h('li', null, `${t(`${name === 'rsQuality' ? 'rsQPart' : name}_${p.code}`, { have: p.have, of: p.of })} ${t('rsQPoints', { n: p.points, most: p.most })}`))), h('p', { class: 'hint' }, t(`${name}Note`))) : null);
/** Beside the page (TAP-188): the landmark in short and how good the data behind it are. Nothing is counted here. */
function resultAside({ summary: s }, body) {
  if (!s) return [];
  const { estimate, past, quality, trust, readiness } = s, amount = `${number(body.need.qty)} ${unitName(body.need.unit)}`, facts = (rows) => factList(rows.filter(Boolean).map(([key, value]) => [h('dt', null, t(key)), h('dd', null, value)]));
  const score = (key, q) => (q ? [key, [badge(q.level === 'high' ? 'ok' : q.level === 'low' ? 'warn' : '', t(`rsQ_${q.level}`)), h('span', { class: 'hint' }, ` ${t('rsQScore', { n: q.score })}`)]] : null);
  return [h('section', { class: 'panel aside dc-best', 'aria-labelledby': 'rs-mark' }, h('h2', { id: 'rs-mark' }, t('rsMark')), h('p', { class: 'hint' }, t('rsBudget', { qty: number(body.need.qty), unit: unitName(body.need.unit) })), h('p', { class: 'dc-sum' }, estimate ? money(estimate.midMinor) : '-'),
    estimate ? facts([estimate.count > 1 ? ['rsRange', `${money(estimate.minMinor)} - ${money(estimate.maxMinor)}`] : null, ['rsUnitPrice', money(estimate.unitMinor)], ['rsHow', estimate.count > 1 ? t(`rsBy_${estimate.by}`, { n: estimate.count }) : t('rsOnePrice')], past ? ['rsPast', past.shift === null ? money(past.meanMinor) : tenth(past.shift)] : null]) : h('p', { class: 'hint' }, t('rsNoEstimate', { amount })), h('p', { class: 'hint' }, t('rsDisclaimer'))),
  quality || trust || readiness ? box(t('rsDataQuality'), {}, h('div', { class: 'box-b' }, facts([score('rsQuality', quality), score('rsTrust', trust), score('rsReady', readiness)]))) : null];
}
/** `editing`: the remarks stand beside the form instead. */
function resultPanel(result, body, open = true, editing = false) {
  const tile = metric;
  const s = result.summary, out = s ? Object.values(s.excluded).reduce((a, b) => a + b, 0) : 0;
  return h('section', { class: 'panel', 'aria-labelledby': 'rs-result' }, h('h2', { id: 'rs-result' }, t('rsResult')),
    h('p', { class: 'hint' }, t('rsResultLead', { date: dateText(result.asOf), vat: t(`rsSide_${body.basis.vat}`), delivery: t(`rsSide_${body.basis.delivery}`), n: body.basis.maxAgeDays })),
    s && !editing ? summaryTiles(s, body, tile) : null,
    s?.estimate?.market === false ? noteBox('warn', t('rsNotMarket')) : null,
    result.ranges.length ? h('details', { open: open || !s }, h('summary', null, t('rsInDetail')), result.ranges.map((r) => [h('h3', null, `${t(`rsKind_${r.kind}`)}: ${t('rsComparable', { n: r.count })}`),
      metrics(tile(t('rsMin'), money(r.minMinor)), r.meanMinor ? tile(t('rsMean'), money(r.meanMinor)) : null, r.weightedMinor ? tile([t('rsWeighted'), ' ', tip(t('rsWeighted'), t('rsWeightedWhy'))], money(r.weightedMinor)) : null, r.enough ? tile(t('rsMedian'), money(r.medianMinor)) : null, tile(t('rsMax'), money(r.maxMinor)),
        tile(t('rsBudget', { qty: number(body.need.qty), unit: unitName(body.need.unit) }), r.enough ? money(r.budget.medianMinor) : `${money(r.budget.minMinor)} - ${money(r.budget.maxMinor)}`, r.enough ? `${money(r.budget.minMinor)} - ${money(r.budget.maxMinor)}` : null)),
      r.enough ? null : noteBox('warn', t('rsFew')), r.outliers ? h('p', { class: 'hint' }, t('rsOutliers', { n: r.outliers })) : null,
      r.spread ? h('div', { class: 'spread' }, h('p', null, t('rsSpread')), h('ul', null, r.spread.map((x) => h('li', null, `${money(x.fromMinor)} - ${money(x.toMinor)}: `, h('b', null, String(x.count)))))) : null,
      h('p', { class: 'hint' }, t('rsPeriod', { from: dateText(r.from), to: dateText(r.to) }))])) : h('p', null, t(body.prices.length ? 'rsNoneComparable' : 'rsNoPrices')),
    out ? h('p', { class: 'hint' }, `${t('rsExcluded', { n: out })} ${Object.entries(s.excluded).map(([code, n]) => `${t(`rsReason_${code}`)} - ${n}`).join(', ')}.`) : null,
    s ? [scoreWhy('rsQuality', s.quality), scoreWhy('rsTrust', s.trust), scoreWhy('rsReady', s.readiness)] : null,
    editing ? null : warningsList(result.warnings, body),
    editing ? null : h('p', { class: 'hint' }, t('rsDisclaimer')));
}
const rowState = (row) => (!row ? t('rsNotCounted') : `${row.used ? (row.outlier ? t('rsOutlier') : t('rsUsed')) : `${t('rsOut')}: ${t(`rsReason_${row.reason}`)}`}${row.steps?.length ? `. ${t('rsSteps', { x: row.steps.map((s) => t(`rsStep_${s}`)).join(', ') })}` : ''}`);

// ---------- The form ----------
const removeButton = (label) => button(label, { class: 'btn btn-quiet', 'data-remove': '' });
function specBlock(x) {
  const block = h('fieldset', { class: 'item-block', 'data-spec': '' }, h('legend', null),
    h('div', { class: 'grid2' }, field(t('rsLineName'), input('lineName', 'text', x?.name, { maxlength: 200 })), field(t('rsLineValue'), input('lineValue', 'text', x?.value, { maxlength: 500 }))),
    h('div', { class: 'grid2' }, field(t('unit'), input('lineUnit', 'text', x?.unit, { maxlength: 30 }), { optional: true }),
      h('div', { 'data-pro': '' }, field(t('rsOrigin'), select('lineOrigin', options('rsOrigin_', ['need', 'system', 'source', 'unverified']), x?.origin ?? 'need')))),
    x?.doc ? h('p', { class: 'hint', 'data-from': '' }, `${t('rsFromDoc')}: ${docText(x.doc)}`) : null,
    h('details', { 'data-pro': '', open: Boolean(x?.source || x?.checkedOn || x?.origin === 'source') }, h('summary', null, t('rsSourceCheck')), h('div', { class: 'grid2' }, field(t('rsSource'), input('lineSource', 'text', x?.source, { maxlength: 500 }), { optional: true }), field(t('rsCheckedOn'), input('lineChecked', 'date', x?.checkedOn, { max: today() }), { optional: true }))),
    check(t('rsMust'), h('input', { name: 'lineMust', checked: x?.must ?? true })),
    h('button', { type: 'button', class: 'btn btn-quiet', 'data-remove': '', title: t('rsRemoveLine') }, icon('close'), h('span', null, t('rsRemoveLine'))));
  block.saved = x;
  // A value changed by hand is not what the document says: it is unchecked until its own source is named.
  if (x?.doc) block.addEventListener('input', (event) => {
    if (!['lineName', 'lineValue', 'lineUnit'].includes(event.target.name)) return;
    const of = (name) => block.querySelector(`[name="${name}"]`);
    if (of('lineSource').value === (x.source ?? '')) { of('lineOrigin').value = 'unverified'; of('lineSource').value = ''; of('lineChecked').value = ''; }
    block.querySelector('[data-from]')?.remove();
  });
  return block;
}
const priceText = (x, row) => (x.currency ? `${number(fromMinor(x.priceMinor))} ${x.currency} / ${number(x.qty)}` : `${money(row?.unitMinor ?? null)} /`);
function priceBlock(x, row, units, open) {
  const checked = h('input', { name: 'checked', checked: x?.checked });
  const block = h('details', { class: 'item-block rs-price', 'data-price': '', open },
    h('summary', null, h('b', null, x?.source || t('rsNewPrice')), ' ', x ? h('span', null, `${priceText(x, row)} ${unitName(x.unit)}, ${dateText(x.date)}`) : null, ' ', h('span', { class: 'hint' }, rowState(row))),
    field(t('rsPriceSource'), input('source', 'text', x?.source, { maxlength: 300 }), { hint: t('rsPriceSourceHint') }),
    h('div', { class: 'grid2' }, field(t('rsKind'), select('kind', options('rsKind_', KINDS), x?.kind ?? 'offer')), field(t('rsDate'), input('date', 'date', x?.date, { max: today() }))),
    h('div', { class: 'grid2' }, field(t('rsPrice'), input('price', 'text', number(fromMinor(x?.priceMinor)), { inputmode: 'decimal', maxlength: 20 })),
      field(t('rsPer'), input('per', 'text', number(x?.qty ?? '1'), { inputmode: 'decimal', maxlength: 20 }), { hint: t('rsPerHint') })),
    h('div', { class: 'grid2' }, field(t('unit'), select('priceUnit', units.map((u) => [u.code, named(u.name)]), x?.unit)), field(t('rsMatch'), select('match', options('rsMatch_', ['same', 'analog', 'unknown']), x?.match ?? 'unknown'))),
    h('div', { class: 'grid2' }, field(t('rsVat'), select('priceVat', sided(), x?.vat ?? 'unknown')), field(t('rsDelivery'), select('priceDelivery', sided(), x?.delivery ?? 'unknown'))),
    field(t('rsNote'), input('note', 'text', x?.note, { maxlength: 500 }), { optional: true }), field(t('rsSkip'), input('skip', 'text', x?.skip, { maxlength: 300 }), { hint: t('rsSkipHint'), optional: true }),
    h('details', { open: Boolean(x?.rate || x?.vatRate || x?.discount || x?.currency || x?.region || x?.offered || x?.deliveryMinor || x?.validUntil) }, h('summary', null, t('rsPriceMore')),
      h('div', { class: 'grid2' }, field(t('rdCurrency'), select('currency', CURRENCIES.map((c) => [c, c]), x?.currency ?? 'KZT'), { hint: t('rdCurrencyHint') }), field(t('rdRegion'), input('region', 'text', x?.region, { maxlength: 100 }), { optional: true })),
      h('div', { class: 'grid2' }, field(t('rdOffered'), input('offered', 'text', number(x?.offered ?? ''), { inputmode: 'decimal', maxlength: 20 }), { optional: true }), field(t('rdDeliveryCost'), input('deliveryCost', 'text', number(fromMinor(x?.deliveryMinor)), { inputmode: 'decimal', maxlength: 20 }), { optional: true })),
      h('div', { class: 'grid2' }, field(t('rsVatRate'), input('vatRate', 'text', number(x?.vatRate ?? ''), { inputmode: 'decimal', maxlength: 5 }), { hint: t('rsVatRateHint'), optional: true }), field(t('rsDiscount'), input('discount', 'text', number(x?.discount ?? ''), { inputmode: 'decimal', maxlength: 5 }), { hint: t('rsDiscountHint'), optional: true })),
      h('p', { 'data-official': '', hidden: (x?.currency ?? 'KZT') === 'KZT' }, button(t('rsRateTake'), { class: 'btn btn-secondary', 'data-rate-take': '' }), ' ', h('span', { class: 'hint', role: 'status' })),
      h('div', { class: 'grid2' }, field(t('rsRate'), input('rate', 'text', number(x?.rate?.value ?? ''), { inputmode: 'decimal', maxlength: 13 }), { hint: t('rsRateHint'), optional: true }), field(t('rsRateDate'), input('rateDate', 'date', x?.rate?.date, { max: today() }), { optional: true })),
      field(t('rsRateSource'), input('rateSource', 'text', x?.rate?.source, { maxlength: 200 }), { optional: true }),
      field(t('rdValid'), input('validUntil', 'date', x?.validUntil), { optional: true })),
    x?.doc ? h('p', { class: 'hint' }, `${t('rsFromDoc')}: ${docText(x.doc)}`) : null, check(t('rsChecked'), checked), check(t('rsParty'), h('input', { name: 'party', checked: x?.party })),
    removeButton(t('rsRemovePrice')));
  block.saved = x;
  const of = (name) => block.querySelector(`[name="${name}"]`), official = block.querySelector('[data-official]'), said = official.querySelector('[role=status]');
  of('currency').addEventListener('change', () => { official.hidden = of('currency').value === 'KZT'; said.textContent = ''; for (const name of ['rate', 'rateDate', 'rateSource']) of(name).value = ''; });
  // TAP-146: put in by a press, with its day and source; the person still checks the price.
  official.querySelector('button').addEventListener('click', async (event) => {
    const take = event.currentTarget, currency = of('currency').value;
    take.disabled = true;
    try {
      const found = await api('GET', path('rates')), rate = found.rates[currency];
      if (of('currency').value !== currency) return;
      if (!rate) { said.textContent = t('rsRateNone'); return; }
      of('rate').value = number(rate); of('rateDate').value = found.date; of('rateSource').value = found.source;
      checked.checked = false;
      said.textContent = t('rsRateTaken', { rate: number(rate), currency, date: dateText(found.date) });
    } catch (error) { said.textContent = errorText(error); } finally { take.disabled = false; }
  });
  // A changed figure is not the one that was checked.
  block.addEventListener('input', (event) => { if (['price', 'per', 'priceUnit', 'date', 'currency', 'vatRate', 'discount', 'rate', 'rateDate', 'rateSource'].includes(event.target.name)) checked.checked = false; });
  return block;
}
function pricePaste(list, units, unit) {
  const area = h('textarea', { name: 'pastedPrices', rows: 6, spellcheck: 'false' });
  const file = h('input', { type: 'file', name: 'priceFile', accept: '.csv,text/csv' });
  const status = h('p', { role: 'status' });
  const usual = { kind: select('usualKind', options('rsKind_', KINDS), 'offer'), match: select('usualMatch', options('rsMatch_', ['same', 'analog', 'unknown']), 'unknown'), vat: select('usualVat', sided(), 'unknown'), delivery: select('usualDelivery', sided(), 'unknown') };
  const add = button(t('rsPasteAdd', { n: 0 }), { class: 'btn', hidden: true, 'data-prices-add': '' });
  let found = { rows: [], bad: [] };
  const show = () => {
    found = parsePrices(area.value, units, { ...Object.fromEntries(Object.entries(usual).map(([k, x]) => [k, x.value])), unit: unit.value }, today());
    const room = Math.max(0, MAX_PRICES - list.children.length);
    const cut = found.rows.length - Math.min(room, found.rows.length);
    found.rows = found.rows.slice(0, room);
    status.textContent = area.value.trim() ? [t('rsPasteFound', { n: found.rows.length }), found.bad.length ? t('rsPasteBad', { n: found.bad.length, rows: found.bad.slice(0, 15).join(', ') }) : '', cut ? t('rsPasteCut', { n: cut, max: MAX_PRICES }) : ''].filter(Boolean).join(' ') : '';
    add.hidden = !found.rows.length;
    add.textContent = t('rsPasteAdd', { n: found.rows.length });
  };
  area.addEventListener('input', show);
  unit.addEventListener('change', show);
  for (const x of Object.values(usual)) x.addEventListener('change', show);
  file.addEventListener('change', async () => {
    const [chosen] = file.files;
    if (!chosen) return;
    if (chosen.size > 500_000) { status.textContent = t('rsFileBig'); return; }
    // The file stays in the browser: only the prices that are added and saved go to the server.
    const bytes = await chosen.arrayBuffer();
    try { area.value = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { area.value = new TextDecoder('windows-1251').decode(bytes); }
    show();
  });
  add.addEventListener('click', () => {
    show();
    const { length } = found.rows;
    list.append(...found.rows.map((x) => priceBlock(x, null, units, false)));
    area.value = ''; file.value = '';
    show();
    status.textContent = t('rsPasteDone', { n: length });
  });
  return h('details', { class: 'panel paste' }, h('summary', null, t('rsPasteTitle')), h('p', { class: 'hint' }, t('rsPasteHint')),
    field(t('rsPasteLabel'), area), field(t('rsFile'), file), h('p', null, t('rsUsual')),
    h('div', { class: 'grid2' }, field(t('rsKind'), usual.kind), field(t('rsMatch'), usual.match)), h('div', { class: 'grid2' }, field(t('rsVat'), usual.vat), field(t('rsDelivery'), usual.delivery)),
    status, h('div', { class: 'actions' }, add));
}
const renumber = (list) => [...list.children].forEach((x, i) => { x.querySelector('legend').textContent = `${t('rsLine')} ${i + 1}`; x.querySelector('[data-remove]').setAttribute('aria-label', `${t('rsRemoveLine')} ${i + 1}`); });

/** Reads the form; wrong places are returned with their controls' numbers, so the person sees which row to mend. */
/** The place in a document stays while the value is the one that was read there. */
const sameDoc = (saved, now, names) => (saved?.doc && names.every((x) => (saved[x] ?? '') === (now[x] ?? '')) ? saved.doc : null);
function readForm(form, lines, prices, equivalents) {
  const lineNo = new Map();
  const errors = required(form, ['title', 'categoryCode', 'qty']);
  const value = (node, name) => node.querySelector(`[name="${name}"]`).value.trim();
  const put = (to, name, text) => { if (text) to[name] = text; return to; };
  const qty = readQty(form.qty.value);
  if (form.qty.value.trim() && !qty) errors.push({ name: 'qty', message: t('errField') });
  const body = { title: form.title.value.trim(), categoryCode: form.categoryCode.value, context: form.context.value, need: { qty, unit: form.unit.value }, spec: { lines: [] },
    basis: { vat: form.basisVat.value, delivery: form.basisDelivery.value, maxAgeDays: Number(form.maxAge.value) }, prices: [] };
  for (const name of ['purpose', 'conditions', 'neededBy', 'place']) put(body.need, name, form[name].value.trim());
  for (const [name, from] of [['delivery', 'specDelivery'], ['kit', 'specKit'], ['warranty', 'specWarranty'], ['documents', 'specDocuments']]) put(body.spec, name, form[from].value.trim());
  [...lines.children].forEach((x, i) => {
    const name = value(x, 'lineName');
    if (!name) { if (value(x, 'lineValue')) errors.push({ message: `${t('rsLine')} ${i + 1}, ${t('rsLineName')}: ${t('errRequired')}` }); return; }
    const line = { name, value: value(x, 'lineValue'), must: x.querySelector('[name="lineMust"]').checked, origin: value(x, 'lineOrigin') };
    for (const [to, from] of [['unit', 'lineUnit'], ['source', 'lineSource'], ['checkedOn', 'lineChecked']]) put(line, to, value(x, from));
    put(line, 'doc', sameDoc(x.saved, line, ['name', 'value', 'unit']));
    lineNo.set(x, body.spec.lines.push(line));
  });
  const own = readEquivalents(equivalents, lineNo, errors);
  if (own.length) body.equivalents = own;
  [...prices.children].forEach((x, i) => {
    const row = { kind: value(x, 'kind'), source: value(x, 'source'), date: value(x, 'date'), priceMinor: readMinor(value(x, 'price')), qty: readQty(value(x, 'per')), unit: value(x, 'priceUnit'), vat: value(x, 'priceVat'), delivery: value(x, 'priceDelivery'), match: value(x, 'match') };
    for (const name of ['note', 'skip', 'region', 'validUntil']) put(row, name, value(x, name));
    const offered = value(x, 'offered'), cost = value(x, 'deliveryCost');
    if (value(x, 'currency') !== 'KZT') row.currency = value(x, 'currency');
    put(row, 'offered', offered && readQty(offered));
    put(row, 'deliveryMinor', cost && readMinor(cost));
    if (x.querySelector('[name="checked"]').checked) row.checked = true;
    if (x.querySelector('[name="party"]').checked) row.party = true;
    const percent = (name, most) => { const y = value(x, name).replace(/[\s%]/g, '').replace(',', '.'); return !y ? undefined : /^\d{1,2}(\.\d{1,2})?$/.test(y) && Number(y) > 0 && Number(y) <= most ? y : null; };
    const vatRate = percent('vatRate', 50), discount = percent('discount', 99), rate = value(x, 'rate').replace(/\s/g, '').replace(',', '.'), rateDate = value(x, 'rateDate'), rateSource = value(x, 'rateSource');
    if (vatRate) row.vatRate = vatRate;
    if (discount) row.discount = discount;
    // A rate counts only whole: how much, on what day, by whom.
    const rateGiven = Boolean(rate || rateDate || rateSource), rateGood = /^\d{1,6}(\.\d{1,6})?$/.test(rate) && Number(rate) > 0 && rateDate && rateDate <= today() && rateSource.length > 1;
    if (rateGood) row.rate = { value: rate, date: rateDate, source: rateSource };
    put(row, 'doc', sameDoc(x.saved, row, ['priceMinor', 'qty', 'unit', 'date', 'currency']));
    const wrong = [[row.source.length > 1, 'rsPriceSource'], [row.date && row.date <= today(), 'rsDate'], [row.priceMinor, 'rsPrice'], [row.qty, 'rsPer'], [!offered || row.offered, 'rdOffered'], [!cost || row.deliveryMinor, 'rdDeliveryCost'], [vatRate !== null, 'rsVatRate'], [discount !== null, 'rsDiscount'], [!rateGiven || rateGood, 'rsRate']].filter(([ok]) => !ok).map(([, name]) => t(name));
    if (wrong.length) { x.open = true; errors.push({ message: `${t('rsPriceNo', { n: i + 1 })}: ${wrong.join(', ')}` }); }
    body.prices.push(row);
  });
  return { body, errors };
}

/** Quick or professional: the same research, only how much of it is on the screen. Kept while the site is open. */
let pro = false;
function modeSwitch(parts) {
  const box = h('div', { class: 'rs-mode', role: 'group', 'aria-label': t('rsMode') }, [false, true].map((x) => button(t(x ? 'rsModePro' : 'rsModeQuick'), { class: null, onclick: () => set(x) })));
  const set = (x) => { pro = x; parts().forEach((part) => part.classList.toggle('rs-quick', !pro)); [...box.children].forEach((b, i) => b.setAttribute('aria-pressed', String(Boolean(i) === pro))); };
  return { node: box, set };
}
const STATE_BADGE = { works: 'ok', needs_key: 'warn', needs_permission: 'warn', not_connected: '' };
function sourcesPanel({ sources, plan }) {
  const used = ['researches', 'documents', 'exports'].map((x) => `${t(`rsUse_${x}`)}: ${plan.used[x] ?? 0}${plan.enforced && plan.limits[x] !== null ? ` / ${plan.limits[x]}` : ''}`).join(', ');
  return h('details', { class: 'panel', 'data-pro': '' }, h('summary', null, t('rsSources')), h('ul', { class: 'rs-lines' }, sources.map((x) => h('li', null, t(`rsSrc_${x.code}`), ' ', badge(STATE_BADGE[x.state], t(`rsSrcState_${x.state}`))))),
    h('p', { class: 'hint' }, t('rsSourcesNote')), h('p', { class: 'hint' }, `${t('rsMonth')} ${used}. ${plan.enforced ? '' : t('rsNoLimits')}`));
}
function journalPanel(id) {
  const list = h('ul', { class: 'rs-lines' });
  const box = h('details', { class: 'panel', 'data-pro': '' }, h('summary', null, t('rsJournal')), list);
  box.addEventListener('toggle', async () => {
    if (!box.open || list.children.length) return;
    try {
      const { items } = await api('GET', `${path(id)}/journal`);
      list.replaceChildren(...items.map((x) => h('li', null, h('b', null, t(`rsAct_${x.action}`)), x.detail && x.action !== 'saved' ? `: ${x.detail}` : '', h('span', { class: 'hint' }, ` ${x.mine ? t('rsYou') : t(`role_${x.role}`)} · ${dateTimeText(x.at)}`))));
    } catch (error) { list.replaceChildren(h('li', null, errorText(error))); }
  });
  return box;
}
/** Prices of the earlier researches of the company, each added by hand. */
function pastPrices(id, add) {
  const list = h('ul', { class: 'rs-lines' }), status = h('p', { role: 'status' }), show = button(t('rsPastPrices'), { class: 'btn btn-secondary' });
  show.addEventListener('click', async () => {
    show.disabled = true;
    try {
      const { items } = await api('GET', `${path(id)}/past`);
      status.textContent = t(items.length ? 'rsPastFound' : 'rsPastNone', { n: items.length });
      list.replaceChildren(...items.map(({ research, price }) => {
        const take = button(t('rsTakePrice'), { class: 'btn btn-quiet', 'aria-label': `${t('rsTakePrice')}: ${price.source}, ${dateText(price.date)}` });
        const row = h('li', null, h('b', null, price.source), `, ${t(`rsKind_${price.kind}`)}, ${dateText(price.date)}: ${number(fromMinor(price.priceMinor))} ${price.currency ?? '₸'} / ${number(price.qty)} ${unitName(price.unit)} `, h('span', { class: 'hint' }, research), ' ', take);
        take.addEventListener('click', () => { if (!add(price)) return; const next = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector('button') ?? show; row.remove(); status.textContent = t('rsPasteDone', { n: 1 }); next.focus(); });
        return row;
      }));
    } catch (error) { status.textContent = errorText(error); }
    show.disabled = false;
  });
  return { show, list: h('div', null, status, list) };
}

export async function researchPage(id) {
  if (!hasResearch(company())) return closed();
  const [ref, found, about] = await Promise.all([loadReference(), api('GET', path(id)), api('GET', path('about'))]);
  const may = can('buy') && !found.archived, up = found.group ? `#/research/groups/${found.group.id}` : '#/purchases';
  const { need, spec, basis, prices, equivalents: known = [] } = found.body;
  const category = categorySelect(ref, found.categoryCode);
  const unit = select('unit', ref.units.map((u) => [u.code, named(u.name)]), need.unit ?? ref.units[0]?.code);
  const lines = h('div', { class: 'rs-lines-table' }, spec.lines.map(specBlock));
  const priceList = h('div', { class: 'rs-prices' }, prices.map((x, i) => priceBlock(x, found.result.rows[i], ref.units, false)));
  const equivalents = h('div', null, known.map(equivalentBlock));
  const template = button(t('rsTemplate'), { class: 'btn btn-secondary', hidden: true });
  const showTemplate = () => { template.hidden = !about.templates[category.value]; };
  category.addEventListener('change', showTemplate);
  const title = input('title', 'text', found?.title, { required: true, maxlength: 200 });
  const finder = categoryFinder(ref.categories, category, () => title.value);
  title.addEventListener('input', finder.refresh);
  showTemplate();
  const more = (name, label, value) => field(t(label), h('textarea', { name, maxlength: 1000, rows: 2 }, value ?? ''), { optional: true });
  const addLine = button(t('rsAddLine'), { class: 'btn btn-secondary' }), addPrice = button(t('rsAddPrice'), { class: 'btn btn-secondary' }), addEquivalent = button(t('rsEqAdd'), { class: 'btn btn-secondary' });
  const past = pastPrices(id, (x) => priceList.children.length < MAX_PRICES && (priceList.append(priceBlock(x, null, ref.units, false)), true));
  const mode = modeSwitch(() => [form, ...document.querySelectorAll('#main > details[data-pro]')]);
  const form = h('form', { novalidate: true, class: 'rs-form' }, h('fieldset', { disabled: !may, class: 'rs-all' },
    h('fieldset', null, h('legend', null, t('rsNeed')),
      field(t('rsTitle'), title),
      may ? finder.node : null,
      h('div', { class: 'grid2' }, field(t('category'), category), field(t('rsContext'), select('context', contextOptions(found.context), found.context), { hint: t('rsContextHint') })),
      h('div', { class: 'grid2' }, field(t('qty'), input('qty', 'text', number(need.qty), { inputmode: 'decimal', required: true, maxlength: 20 })), field(t('unit'), unit)),
      field(t('rsPurpose'), h('textarea', { name: 'purpose', maxlength: 2000, rows: 2 }, need.purpose ?? ''), { optional: true, hint: t('rsPurposeHint') }),
      h('div', { 'data-pro': '' }, field(t('rsConditions'), h('textarea', { name: 'conditions', maxlength: 2000, rows: 2 }, need.conditions ?? ''), { optional: true })),
      h('div', { class: 'grid2' }, field(t('neededBy'), input('neededBy', 'date', need.neededBy), { optional: true }), field(t('rsPlace'), input('place', 'text', need.place, { maxlength: 200 }), { optional: true }))),
    h('fieldset', null, h('legend', null, t('rsSpec')), h('p', { class: 'hint' }, t('rsSpecHint')), may ? describeBlock({ title, category, lines, append: (items) => appendLines(items) }) : null, lines, h('div', { class: 'actions' }, template, addLine),
      h('div', { 'data-pro': '' }, more('specDelivery', 'rsSpecDelivery', spec.delivery), more('specKit', 'rsKit', spec.kit), more('specWarranty', 'rsWarranty', spec.warranty), more('specDocuments', 'rsDocuments', spec.documents))),
    h('fieldset', { 'data-pro': '' }, h('legend', null, t('rsEquivalents')), h('p', { class: 'hint' }, t('rsEqHint')), equivalents, h('div', { class: 'actions' }, addEquivalent)),
    h('fieldset', null, h('legend', null, t('rsPrices')), h('p', { class: 'hint' }, t('rsPricesHint')),
      h('div', { 'data-pro': '' }, h('div', { class: 'grid2' }, field(t('rsBasisVat'), select('basisVat', sided().slice(0, 2), basis.vat)), field(t('rsBasisDelivery'), select('basisDelivery', sided().slice(0, 2), basis.delivery))),
      field(t('rsMaxAge'), select('maxAge', [30, 90, 180, 365, 730].map((n) => [String(n), t('rsDays', { n })]), String(basis.maxAgeDays)))),
      pricePaste(priceList, ref.units, unit), priceList, h('div', { class: 'actions' }, addPrice, past.show), past.list),
    may ? h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn', value: 'save' }, t('rsSave')), h('button', { type: 'submit', class: 'btn btn-secondary', value: 'fix' }, t('rsFix')), h('a', { class: 'btn btn-quiet', href: up }, t(found.group ? 'rgBack' : 'cancel'))) : null));
  const sync = () => syncEquivalents(lines, equivalents);
  renumber(lines);
  sync();
  lines.addEventListener('input', sync);
  const appendLines = (items) => { for (const x of items) if (lines.children.length < MAX_LINES) lines.append(specBlock(x)); renumber(lines); sync(); };
  addEquivalent.addEventListener('click', () => {
    if (equivalents.children.length >= MAX_EQUIVALENTS) return;
    equivalents.append(equivalentBlock(null));
    sync();
    equivalents.lastElementChild.querySelector('[name="eqName"]').focus();
  });
  addLine.addEventListener('click', () => { appendLines([null]); lines.lastElementChild?.querySelector('input').focus(); });
  template.addEventListener('click', () => {
    const known = new Set([...lines.querySelectorAll('[name="lineName"]')].map((x) => x.value.trim().toLowerCase()));
    appendLines(about.templates[category.value].filter((x) => ![x.ru, x.kk, x.en].some((y) => known.has(y.toLowerCase()))).map((x) => ({ name: named(x), value: '', unit: x.unit, must: true, origin: 'system' })));
  });
  addPrice.addEventListener('click', () => {
    if (priceList.children.length >= MAX_PRICES) return;
    priceList.append(priceBlock(null, null, ref.units, true));
    const block = priceList.lastElementChild;
    block.querySelector('[name="priceUnit"]').value = unit.value;
    block.querySelector('[name="source"]').focus();
  });
  form.addEventListener('click', (event) => {
    const block = event.target.closest('[data-remove]')?.closest('[data-spec], [data-price], [data-equivalent]');
    if (!block) return;
    const list = block.parentElement;
    const next = block.nextElementSibling ?? block.previousElementSibling;
    block.remove();
    if (list === lines) renumber(lines);
    if (list !== priceList) sync();
    (next?.querySelector('summary, input') ?? (list === lines ? addLine : list === equivalents ? addEquivalent : addPrice)).focus();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const fix = event.submitter?.value === 'fix';
    const { body, errors } = readForm(form, lines, priceList, equivalents);
    const left = form.pastedPrices;
    if (left.value.trim()) { left.closest('details').open = true; errors.push({ control: left, label: t('rsPasteLabel'), message: t('pasteLeft') }); }
    if (errors.length) {
      if (errors.some((x) => x.control?.closest('[data-pro]'))) mode.set(true);
      return showItemErrors(form, errors);
    }
    submitting(form, async () => {
      try {
        const saved = await api('PUT', path(id), { ...body, revision: found.revision });
        const { no } = fix ? await api('POST', `${path(saved.id)}/versions`, { revision: saved.revision }) : {};
        setFlash(t(fix ? 'rsFixed' : 'rsSaved', { n: no }));
        const next = `#/research/${saved.id}${fix ? `/v/${no}` : ''}`;
        if (location.hash === next) await researchPage(id); else go(next);
      } catch (error) {
        const at = error instanceof ApiError && error.status === 400 && /^(prices|spec|equivalents)\.(\d+)/.exec(error.body.field ?? '');
        if (!at) throw error;
        showErrors(form, [{ message: `${at[1] === 'prices' ? t('rsPriceNo', { n: at[2] }) : at[1] === 'equivalents' ? t('rsEqNo', { n: at[2] }) : `${t('rsLine')} ${at[2]}`}: ${errorText(error)}` }]);
      }
    });
  });
  const archive = found && can('buy') ? button(t(found.group ? (found.archived ? 'rgPutBack' : 'rgTakeOut') : found.archived ? 'rsUnarchive' : 'rsArchive'), { class: 'btn btn-quiet' }) : null;
  archive?.addEventListener('click', () => act(archive, async () => { await api('PUT', `${path(id)}/archive`, { archived: !found.archived }); setFlash(t(found.group ? 'rgSaved' : found.archived ? 'rsUnarchived' : 'rsArchivedDone')); go(up); }));
  page(found.title, h('p', { class: 'over' }, badge('', t('rsPrivateShort'))), h('p', { class: 'muted' }, [categoryName(found.categoryCode), need.qty ? `${number(need.qty)} ${unitName(need.unit)}` : null, need.place].filter(Boolean).join(' · ')), h('div', { class: 'actions' }, mode.node),
    found.group ? h('p', null, h('a', { href: up }, found.group.title), `, ${t('rgLine', { n: found.group.no })}`) : null,
    found?.archived ? noteBox('warn', t('rsIsArchived')) : purchaseTrack(1),
    split([resultPanel(found.result, found.body, pro, true), documentsPanel(id, found.documents, may), equivalentsPanel(found.body, found.result)], [...resultAside(found.result, found.body),
    found?.versions.length ? h('section', { class: 'panel', 'aria-labelledby': 'rs-versions' }, h('h2', { id: 'rs-versions' }, t('rsVersions')), h('ul', { class: 'rs-versions' },
      found.versions.map((v) => h('li', null, h('a', { href: `#/research/${id}/v/${v.no}` }, t('rsVersionNo', { n: v.no })), ' ', statusBadge(v.status), ' ', h('span', { class: 'hint' }, dateText(v.createdAt) + (v.current ? '' : `, ${t('rsChangedAfter')}`)))))) : null]),
    checksBeside(form, { lines, prices: priceList, template, addLine, addPrice, reveal: () => mode.set(true) }, found), statisticsPanel(() => title.value), sourcesPanel(about), journalPanel(id), archive ? h('div', { class: 'actions' }, archive) : null);
  mode.set(pro);
}

export async function researchVersionPage(id, no) {
  if (!hasResearch(company())) return closed();
  const asked = askApproval(id, no);
  const [, v, links] = await Promise.all([loadReference(), api('GET', `${path(id)}/versions/${no}`), loadLinks()]);
  const approval = await approvalPanel(id, v, () => researchVersionPage(id, no), asked);
  const { need, spec, prices } = v.body;
  const pair = (name, value) => [h('dt', null, name), h('dd', null, value || t('rsNotGiven'))];
  const file = (name, label) => h('a', { class: 'btn btn-secondary', href: `${path(id)}/versions/${v.no}/${name}?lang=${state.lang === 'kk' ? 'kk' : 'ru'}`, download: '' }, label);
  const decide = can('members') && v.status === 'review';
  const form = can('buy') ? h('form', { novalidate: true, class: 'panel' }, h('h2', null, t(decide ? 'rsDecision' : 'rsRemark')), decide ? h('p', { class: 'hint' }, t('rsDecisionHint')) : null,
    field(t('rsRemark'), h('textarea', { name: 'remark', maxlength: 2000, rows: 3 }), { hint: decide ? t('rsRemarkHint') : null }),
    h('div', { class: 'actions' }, decide ? [h('button', { type: 'submit', class: 'btn', value: 'approved' }, t('rsApprove')), h('button', { type: 'submit', class: 'btn btn-secondary', value: 'returned' }, t('rsReturn'))] : null,
      h('button', { type: 'submit', class: 'btn btn-secondary', value: 'comment' }, t('rsComment')))) : null;
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const kind = event.submitter?.value ?? 'comment';
    const errors = kind === 'approved' ? [] : required(form, ['remark']);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      await api('POST', `${path(id)}/versions/${v.no}/remarks`, { kind, ...(form.remark.value.trim() ? { remark: form.remark.value.trim() } : {}) });
      setFlash(t(kind === 'comment' ? 'rsRemarkSent' : 'rsDecided'));
      await researchVersionPage(id, no);
    });
  });
  const carry = v.context === 'commercial' && v.status === 'approved' && can('buy') ? h('button', { type: 'submit', class: 'btn' }, t('rsToRequest')) : null;
  const sure = h('input', { name: 'carryConfirmed' });
  const carryForm = carry ? h('form', { novalidate: true, class: 'panel' }, h('h2', null, t('rsToRequest')), h('p', null, t('rsCarryLead')), check(t('rsCarrySure'), sure), h('div', { class: 'actions' }, carry)) : null;
  carryForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!sure.checked) return showItemErrors(carryForm, [{ control: sure, label: t('rsCarrySure'), message: t('errRequired') }]);
    submitting(carryForm, async () => {
      // The server gives only an approved commercial version, and writes down who carried it.
      const x = await api('POST', `${path(id)}/versions/${v.no}/carry`, { confirmed: true });
      const specs = x.lines.filter((y) => y.value).map((y) => `${y.name}: ${y.value}${y.unit ? ` ${y.unit}` : ''}${y.must ? '' : ` (${t('rsWish')})`}`).join('; ');
      startRequest({ title: x.title, categoryCode: x.categoryCode, neededBy: x.need.neededBy, partialAllowed: true, deliveryMode: 'any', paymentTerms: 'any',
        items: [{ name: x.title, qty: number(x.need.qty), unit: x.need.unit, specs: specs.slice(0, 1000), analogsAllowed: true }] }, specs.length > 1000, { of: id, no: v.no });
    });
  });
  page(`${v.title}: ${t('rsVersionNo', { n: v.no })}`,
    h('p', null, statusBadge(v.status), ' ', h('span', { class: 'hint' }, `${dateText(v.createdAt)} · ${t(`rsContext_${v.context}`)}`)), purchaseTrack(verdictStep(v.status)), requestsOf(links, id),
    noteBox('', t('rsVersionLead')), v.current ? null : noteBox('warn', t('rsVersionOld')),
    approval.node, approval.mine ? form : null,
    h('div', { class: 'actions' }, file('report.pdf', t('rsPdf')), file('passport.docx', 'Word'), file('passport.xlsx', 'Excel'), file('table.csv', t('rsCsv')), h('a', { class: 'btn btn-quiet', href: `#/research/${id}` }, t('rsBack'))),
    state.lang === 'en' ? h('p', { class: 'hint' }, t('rsFilesRu')) : null,
    v.context === 'commercial' ? null : h('p', { class: 'hint' }, t('rsRegulated')),
    h('p', { class: 'hint' }, t('rsPassportNote')),
    resultPanel(v.result, v.body),
    h('section', { class: 'panel' }, h('h2', null, t('rsNeed')), h('dl', { class: 'rs-facts' }, pair(t('category'), categoryName(v.categoryCode)), pair(t('qty'), `${number(need.qty)} ${unitName(need.unit)}`), pair(t('rsPurpose'), need.purpose), pair(t('rsConditions'), need.conditions),
      pair(t('neededBy'), need.neededBy && dateText(need.neededBy)), pair(t('rsPlace'), need.place))),
    h('section', { class: 'panel' }, h('h2', null, t('rsSpec')), spec.lines.length ? h('ol', { class: 'rs-lines' }, spec.lines.map((x, i) => h('li', null, h('b', null, x.name), `: ${x.value ? `${x.value}${x.unit ? ` ${x.unit}` : ''}` : t('rsNotGiven')} `,
      badge(v.result.lines[i] === 'unverified' ? 'warn' : '', t(`rsOrigin_${v.result.lines[i]}`)),
      h('span', { class: 'hint' }, ` ${[t(x.must ? 'rsMustShort' : 'rsWish'), x.source, x.checkedOn && dateText(x.checkedOn), x.doc && docText(x.doc)].filter(Boolean).join(' · ')}`)))) : h('p', null, t('rsNotGiven')),
      h('dl', { class: 'rs-facts' }, [['rsSpecDelivery', spec.delivery], ['rsKit', spec.kit], ['rsWarranty', spec.warranty], ['rsDocuments', spec.documents]].filter(([, x]) => x).map(([name, x]) => pair(t(name), x)))),
    equivalentsPanel(v.body, v.result),
    h('details', { class: 'panel' }, h('summary', null, t('rsAllPrices', { n: prices.length })), h('ol', { class: 'rs-lines' }, prices.map((x, i) => h('li', null, h('b', null, x.source), `, ${t(`rsKind_${x.kind}`)}, ${dateText(x.date)}: ${x.currency ? `${number(fromMinor(x.priceMinor))} ${x.currency}` : money(x.priceMinor)} / ${number(x.qty)} ${unitName(x.unit)} `,
      h('span', { class: 'hint' }, [rowState(v.result.rows[i]), x.region, x.checked ? t('rsCheckedShort') : t('rsUncheckedShort'), docText(x.doc), x.note, x.skip].filter(Boolean).join(' · ')))))),
    v.remarks.length ? h('section', { class: 'panel' }, h('h2', null, t('rsRemarks')), h('ul', { class: 'rs-lines' }, v.remarks.map((x) => h('li', null, h('b', null, t(`rsDid_${x.kind}`)), h('span', { class: 'hint' }, ` ${[x.mine ? t('rsYou') : t(`role_${x.role}`), dateText(x.at), x.kind === 'approved' && x.ownVersion ? t('rsOwnVersion') : null].filter(Boolean).join(' · ')}`), x.body ? h('p', null, x.body) : null)))) : null,
    approval.mine ? null : form, carryForm);
}
