// TAP-104: market research of a buyer - the need, a draft specification, observed prices and their range, fixed versions.
// The figures come from the server; nothing here is sent to suppliers. A commercial need can be carried into a request form,
// which the buyer checks and publishes by hand.
import { equivalentBlock, equivalentsPanel, readEquivalents, syncEquivalents } from './analogs.js';
import { categoryFinder } from './unfinished.js';
import {
  act, api, ApiError, base, button, can, categoryName, check, company, dateText, errorText, field, fromMinor, go, h, icon, input, loadReference, money, named, page, required, select, setFlash,
  showErrors, startRequest, state, submitting, t, unitName,
} from './app.js';
import { parsePrices, readMinor, readQty } from './prices.js';

const CONTEXTS = ['commercial', 'state', 'quasi', 'subsoil', 'internal'];
const KINDS = ['offer', 'contract', 'catalog', 'own', 'plan'];
const MAX_PRICES = 200, MAX_LINES = 60, MAX_EQUIVALENTS = 10;
const today = () => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
const options = (prefix, codes) => codes.map((code) => [code, t(prefix + code)]);
const sided = () => options('rsSide_', ['included', 'excluded', 'unknown']);
const number = (value) => (state.lang === 'en' ? value : String(value).replace('.', ','));
const statusBadge = (status) => h('span', { class: `badge ${status === 'approved' ? 'badge-ok' : 'badge-warn'}` }, t(`rsStatus_${status}`));
/** What to ask for in the first sections: names only, the values belong to the buyer. [ru, kk, en, unit] */
const TEMPLATES = {
  cables: [['Тип и назначение кабеля', 'Кабель түрі мен мақсаты', 'Cable type and purpose'], ['Число жил', 'Талсым саны', 'Number of cores'], ['Сечение жилы', 'Талсым қимасы', 'Core cross-section', 'мм²'], ['Материал жилы', 'Талсым материалы', 'Core material'],
    ['Номинальное напряжение', 'Номинал кернеу', 'Rated voltage', 'В'], ['Требования по пожарной безопасности', 'Өрт қауіпсіздігі талаптары', 'Fire safety requirements'], ['Условия прокладки', 'Төсеу шарттары', 'Laying conditions']],
  breakers: [['Номинальный ток', 'Номинал ток', 'Rated current', 'А'], ['Число полюсов', 'Полюс саны', 'Number of poles'], ['Характеристика срабатывания', 'Іске қосылу сипаттамасы', 'Tripping characteristic'], ['Отключающая способность', 'Ажырату қабілеті', 'Breaking capacity', 'кА'], ['Напряжение', 'Кернеу', 'Voltage', 'В']],
  power_tools: [['Вид инструмента', 'Құрал түрі', 'Kind of tool'], ['Питание: сеть или аккумулятор', 'Қуаты: желі немесе аккумулятор', 'Power: mains or battery'], ['Мощность', 'Қуаты', 'Power rating', 'Вт'], ['Рабочий диаметр', 'Жұмыс диаметрі', 'Working diameter', 'мм'],
    ['Частота вращения', 'Айналу жиілігі', 'Rotation speed', 'об/мин'], ['Масса', 'Массасы', 'Weight', 'кг'], ['Режим работы', 'Жұмыс режимі', 'Duty']],
  tool_accessories: [['Вид оснастки', 'Жабдық түрі', 'Kind of accessory'], ['Обрабатываемый материал', 'Өңделетін материал', 'Material to be worked'], ['Диаметр', 'Диаметрі', 'Diameter', 'мм'], ['Рабочая длина', 'Жұмыс ұзындығы', 'Working length', 'мм'], ['Посадка или хвостовик', 'Отырғызу немесе құйрықша', 'Fitting or shank']],
};
const templateOf = (code) => (TEMPLATES[code] ?? []).map((x) => ({ name: x[{ ru: 0, kk: 1, en: 2 }[state.lang]], value: '', unit: x[3], must: true, origin: 'system' }));
const path = (id = '') => `${base()}/research${id && `/${id}`}`;
/** The section exists only where the server has it and the role may see it. */
export const hasResearch = (c) => Boolean(state.research && c?.isBuyer && c.serviceRole !== 'sales');
const closed = () => page(t('navResearch'), h('p', { class: 'panel' }, t(state.research ? 'roleCannot' : 'errNotFound')));

export async function researchListPage() {
  if (!hasResearch(company())) return closed();
  const [{ items }] = await Promise.all([api('GET', path()), loadReference()]);
  const card = (x) => h('li', { class: 'card' }, h('h2', null, h('a', { class: 'stretch', href: `#/research/${x.id}` }, x.title)),
    h('ul', { class: 'badges' }, h('li', null, h('span', { class: 'badge' }, t(`rsContext_${x.context}`))), x.version ? h('li', null, statusBadge(x.versionStatus)) : null),
    h('p', { class: 'hint' }, [categoryName(x.categoryCode), t('rsPricesN', { n: x.prices }), x.version ? t('rsVersionNo', { n: x.version }) + (x.changed ? `, ${t('rsChangedAfter')}` : '') : t('rsNoVersion'), dateText(x.updatedAt)].join(' · ')));
  const live = items.filter((x) => !x.archived), old = items.filter((x) => x.archived);
  page(t('navResearch'), h('p', { class: 'muted' }, t('rsLead')),
    can('buy') ? h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/research/new' }, t('rsNew'))) : null,
    live.length ? h('ul', { class: 'cards' }, live.map(card)) : h('p', { class: 'panel' }, t('rsEmpty')),
    old.length ? h('details', { class: 'panel' }, h('summary', null, t('rsArchived', { n: old.length })), h('ul', { class: 'cards' }, old.map(card))) : null);
}

// ---------- The figures ----------
function resultPanel(result, body) {
  const tile = (name, value, why) => h('li', { class: 'tile' }, h('span', null, name), h('b', null, value), why ? h('span', { class: 'hint' }, why) : null);
  return h('section', { class: 'panel', 'aria-labelledby': 'rs-result' }, h('h2', { id: 'rs-result' }, t('rsResult')),
    h('p', { class: 'hint' }, t('rsResultLead', { date: dateText(result.asOf), vat: t(`rsSide_${body.basis.vat}`), delivery: t(`rsSide_${body.basis.delivery}`), n: body.basis.maxAgeDays })),
    result.ranges.length ? result.ranges.map((r) => [h('h3', null, `${t(`rsKind_${r.kind}`)}: ${t('rsComparable', { n: r.count })}`),
      h('ul', { class: 'tiles figures' }, tile(t('rsMin'), money(r.minMinor)), r.enough ? tile(t('rsMedian'), money(r.medianMinor)) : null, tile(t('rsMax'), money(r.maxMinor)),
        tile(t('rsBudget', { qty: number(body.need.qty), unit: unitName(body.need.unit) }), r.enough ? money(r.budget.medianMinor) : `${money(r.budget.minMinor)} - ${money(r.budget.maxMinor)}`, r.enough ? `${money(r.budget.minMinor)} - ${money(r.budget.maxMinor)}` : null)),
      r.enough ? null : h('p', { class: 'notice notice-warn' }, t('rsFew')), r.outliers ? h('p', { class: 'hint' }, t('rsOutliers', { n: r.outliers })) : null,
      h('p', { class: 'hint' }, t('rsPeriod', { from: dateText(r.from), to: dateText(r.to) }))]) : h('p', null, t(body.prices.length ? 'rsNoneComparable' : 'rsNoPrices')),
    result.warnings.length ? h('details', { open: true }, h('summary', null, t('rsWarnings', { n: result.warnings.length })),
      h('ul', null, result.warnings.map((w) => h('li', null, w.line ? `${body.spec.lines[w.line - 1].name}: ` : '', t(`rsWarn_${w.code}`))))) : null,
    h('p', { class: 'hint' }, t('rsDisclaimer')));
}
const rowState = (row) => (!row ? t('rsNotCounted') : row.used ? (row.outlier ? t('rsOutlier') : t('rsUsed')) : `${t('rsOut')}: ${t(`rsReason_${row.reason}`)}`);

// ---------- The form ----------
const removeButton = (label) => button(label, { class: 'btn btn-quiet', 'data-remove': '' });
function specBlock(x) {
  return h('fieldset', { class: 'item-block', 'data-spec': '' }, h('legend', null),
    h('div', { class: 'grid2' }, field(t('rsLineName'), input('lineName', 'text', x?.name, { maxlength: 200 })), field(t('rsLineValue'), input('lineValue', 'text', x?.value, { maxlength: 500 }))),
    h('div', { class: 'grid2' }, field(t('unit'), input('lineUnit', 'text', x?.unit, { maxlength: 30 }), { optional: true }),
      field(t('rsOrigin'), select('lineOrigin', options('rsOrigin_', ['need', 'system', 'source', 'unverified']), x?.origin ?? 'need'))),
    h('details', { open: Boolean(x?.source || x?.checkedOn || x?.origin === 'source') }, h('summary', null, t('rsSourceCheck')), h('div', { class: 'grid2' }, field(t('rsSource'), input('lineSource', 'text', x?.source, { maxlength: 500 }), { optional: true }), field(t('rsCheckedOn'), input('lineChecked', 'date', x?.checkedOn, { max: today() }), { optional: true }))),
    check(t('rsMust'), h('input', { name: 'lineMust', checked: x?.must ?? true })), removeButton(t('rsRemoveLine')));
}
function priceBlock(x, row, units, open) {
  return h('details', { class: 'item-block rs-price', 'data-price': '', open },
    h('summary', null, h('b', null, x?.source || t('rsNewPrice')), ' ', x ? h('span', null, `${money(row?.unitMinor ?? null)} / ${unitName(x.unit)}, ${dateText(x.date)}`) : null, ' ', h('span', { class: 'hint' }, rowState(row))),
    field(t('rsPriceSource'), input('source', 'text', x?.source, { maxlength: 300 }), { hint: t('rsPriceSourceHint') }),
    h('div', { class: 'grid2' }, field(t('rsKind'), select('kind', options('rsKind_', KINDS), x?.kind ?? 'offer')), field(t('rsDate'), input('date', 'date', x?.date, { max: today() }))),
    h('div', { class: 'grid2' }, field(t('rsPrice'), input('price', 'text', number(fromMinor(x?.priceMinor)), { inputmode: 'decimal', maxlength: 20 })),
      field(t('rsPer'), input('per', 'text', number(x?.qty ?? '1'), { inputmode: 'decimal', maxlength: 20 }), { hint: t('rsPerHint') })),
    h('div', { class: 'grid2' }, field(t('unit'), select('priceUnit', units.map((u) => [u.code, named(u.name)]), x?.unit)), field(t('rsMatch'), select('match', options('rsMatch_', ['same', 'analog', 'unknown']), x?.match ?? 'unknown'))),
    h('div', { class: 'grid2' }, field(t('rsVat'), select('priceVat', sided(), x?.vat ?? 'unknown')), field(t('rsDelivery'), select('priceDelivery', sided(), x?.delivery ?? 'unknown'))),
    field(t('rsNote'), input('note', 'text', x?.note, { maxlength: 500 }), { optional: true }), field(t('rsSkip'), input('skip', 'text', x?.skip, { maxlength: 300 }), { hint: t('rsSkipHint'), optional: true }),
    removeButton(t('rsRemovePrice')));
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
    lineNo.set(x, body.spec.lines.push(line));
  });
  const own = readEquivalents(equivalents, lineNo, errors);
  if (own.length) body.equivalents = own;
  [...prices.children].forEach((x, i) => {
    const row = { kind: value(x, 'kind'), source: value(x, 'source'), date: value(x, 'date'), priceMinor: readMinor(value(x, 'price')), qty: readQty(value(x, 'per')), unit: value(x, 'priceUnit'), vat: value(x, 'priceVat'), delivery: value(x, 'priceDelivery'), match: value(x, 'match') };
    for (const name of ['note', 'skip']) put(row, name, value(x, name));
    const wrong = [[row.source.length > 1, 'rsPriceSource'], [row.date && row.date <= today(), 'rsDate'], [row.priceMinor, 'rsPrice'], [row.qty, 'rsPer']].filter(([ok]) => !ok).map(([, name]) => t(name));
    if (wrong.length) { x.open = true; errors.push({ message: `${t('rsPriceNo', { n: i + 1 })}: ${wrong.join(', ')}` }); }
    body.prices.push(row);
  });
  return { body, errors };
}

export async function researchPage(id) {
  if (!hasResearch(company())) return closed();
  const [ref, found] = await Promise.all([loadReference(), id ? api('GET', path(id)) : null]);
  const may = can('buy') && !found?.archived;
  if (!id && !may) return closed();
  const { need, spec, basis, prices, equivalents: known = [] } = found?.body ?? { need: { qty: '1' }, spec: { lines: [] }, basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 }, prices: [] };
  const category = h('select', { name: 'categoryCode', required: true }, h('option', { value: '' }, t('chooseCategory')),
    ref.categories.filter((x) => !x.parentCode).map((g) => h('optgroup', { label: named(g.name) }, ref.categories.filter((x) => x.parentCode === g.code).map((x) => h('option', { value: x.code, selected: x.code === found?.categoryCode }, named(x.name))))));
  const unit = select('unit', ref.units.map((u) => [u.code, named(u.name)]), need.unit ?? ref.units[0]?.code);
  const lines = h('div', null, spec.lines.map(specBlock));
  const priceList = h('div', { class: 'rs-prices' }, prices.map((x, i) => priceBlock(x, found.result.rows[i], ref.units, false)));
  const equivalents = h('div', null, known.map(equivalentBlock));
  // Once regulated, always inside: the way to a commercial request stays closed (the server refuses it too).
  const contexts = !found || found.context === 'commercial' ? CONTEXTS : CONTEXTS.slice(1);
  const template = button(t('rsTemplate'), { class: 'btn btn-secondary', hidden: true });
  const showTemplate = () => { template.hidden = !TEMPLATES[category.value]; };
  category.addEventListener('change', showTemplate);
  const title = input('title', 'text', found?.title, { required: true, maxlength: 200 });
  const finder = categoryFinder(ref.categories, category, () => title.value);
  title.addEventListener('input', finder.refresh);
  showTemplate();
  const more = (name, label, value) => field(t(label), h('textarea', { name, maxlength: 1000, rows: 2 }, value ?? ''), { optional: true });
  const addLine = button(t('rsAddLine'), { class: 'btn btn-secondary' }), addPrice = button(t('rsAddPrice'), { class: 'btn btn-secondary' }), addEquivalent = button(t('rsEqAdd'), { class: 'btn btn-secondary' });
  const form = h('form', { novalidate: true, class: 'rs-form' }, h('fieldset', { disabled: !may, class: 'rs-all' },
    h('fieldset', null, h('legend', null, t('rsNeed')),
      field(t('rsTitle'), title),
      may ? finder.node : null,
      h('div', { class: 'grid2' }, field(t('category'), category), field(t('rsContext'), select('context', options('rsContext_', contexts), found?.context ?? 'commercial'), { hint: t('rsContextHint') })),
      h('div', { class: 'grid2' }, field(t('qty'), input('qty', 'text', number(need.qty), { inputmode: 'decimal', required: true, maxlength: 20 })), field(t('unit'), unit)),
      field(t('rsPurpose'), h('textarea', { name: 'purpose', maxlength: 2000, rows: 2 }, need.purpose ?? ''), { optional: true, hint: t('rsPurposeHint') }),
      field(t('rsConditions'), h('textarea', { name: 'conditions', maxlength: 2000, rows: 2 }, need.conditions ?? ''), { optional: true }),
      h('div', { class: 'grid2' }, field(t('neededBy'), input('neededBy', 'date', need.neededBy), { optional: true }), field(t('rsPlace'), input('place', 'text', need.place, { maxlength: 200 }), { optional: true }))),
    h('fieldset', null, h('legend', null, t('rsSpec')), h('p', { class: 'hint' }, t('rsSpecHint')), lines, h('div', { class: 'actions' }, template, addLine),
      more('specDelivery', 'rsSpecDelivery', spec.delivery), more('specKit', 'rsKit', spec.kit), more('specWarranty', 'rsWarranty', spec.warranty), more('specDocuments', 'rsDocuments', spec.documents)),
    h('fieldset', null, h('legend', null, t('rsEquivalents')), h('p', { class: 'hint' }, t('rsEqHint')), equivalents, h('div', { class: 'actions' }, addEquivalent)),
    h('fieldset', null, h('legend', null, t('rsPrices')), h('p', { class: 'hint' }, t('rsPricesHint')),
      h('div', { class: 'grid2' }, field(t('rsBasisVat'), select('basisVat', sided().slice(0, 2), basis.vat)), field(t('rsBasisDelivery'), select('basisDelivery', sided().slice(0, 2), basis.delivery))),
      field(t('rsMaxAge'), select('maxAge', [30, 90, 180, 365, 730].map((n) => [String(n), t('rsDays', { n })]), String(basis.maxAgeDays))),
      pricePaste(priceList, ref.units, unit), priceList, h('div', { class: 'actions' }, addPrice)),
    may ? h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn', value: 'save' }, t('rsSave')), h('button', { type: 'submit', class: 'btn btn-secondary', value: 'fix' }, t('rsFix')), h('a', { class: 'btn btn-quiet', href: '#/research' }, t('cancel'))) : null));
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
    appendLines(templateOf(category.value).filter((x) => !known.has(x.name.toLowerCase())));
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
    if (left.value.trim()) { left.closest('details').open = true; errors.push({ name: 'pastedPrices', message: t('pasteLeft') }); }
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      try {
        const saved = id ? await api('PUT', path(id), { ...body, revision: found.revision }) : await api('POST', path(), body);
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
  const archive = found && can('buy') ? button(t(found.archived ? 'rsUnarchive' : 'rsArchive'), { class: 'btn btn-quiet' }) : null;
  archive?.addEventListener('click', () => act(archive, async () => { await api('PUT', `${path(id)}/archive`, { archived: !found.archived }); setFlash(t(found.archived ? 'rsUnarchived' : 'rsArchivedDone')); go('#/research'); }));
  page(found ? found.title : t('rsNew'),
    found ? null : h('p', { class: 'notice' }, t('rsPrivate')),
    found?.archived ? h('p', { class: 'notice notice-warn' }, t('rsIsArchived')) : null,
    found ? resultPanel(found.result, found.body) : null,
    found ? equivalentsPanel(found.body, found.result) : null,
    found?.versions.length ? h('section', { class: 'panel', 'aria-labelledby': 'rs-versions' }, h('h2', { id: 'rs-versions' }, t('rsVersions')), h('ul', { class: 'rs-versions' },
      found.versions.map((v) => h('li', null, h('a', { href: `#/research/${id}/v/${v.no}` }, t('rsVersionNo', { n: v.no })), ' ', statusBadge(v.status), ' ', h('span', { class: 'hint' }, dateText(v.createdAt) + (v.current ? '' : `, ${t('rsChangedAfter')}`)))))) : null,
    form, archive ? h('div', { class: 'actions' }, archive) : null);
}

export async function researchVersionPage(id, no) {
  if (!hasResearch(company())) return closed();
  const [, v] = await Promise.all([loadReference(), api('GET', `${path(id)}/versions/${no}`)]);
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
  const carry = v.context === 'commercial' && v.status === 'approved' && can('buy') ? button(t('rsToRequest'), { class: 'btn' }) : null;
  carry?.addEventListener('click', () => {
    const specs = spec.lines.filter((x) => x.value).map((x) => `${x.name}: ${x.value}${x.unit ? ` ${x.unit}` : ''}${x.must ? '' : ` (${t('rsWish')})`}`).join('; ');
    startRequest({ title: v.title, categoryCode: v.categoryCode, neededBy: need.neededBy, partialAllowed: true, deliveryMode: 'any', paymentTerms: 'any',
      items: [{ name: v.title, qty: number(need.qty), unit: need.unit, specs: specs.slice(0, 1000), analogsAllowed: true }] }, specs.length > 1000);
  });
  page(`${v.title}: ${t('rsVersionNo', { n: v.no })}`,
    h('p', null, statusBadge(v.status), ' ', h('span', { class: 'hint' }, `${dateText(v.createdAt)} · ${t(`rsContext_${v.context}`)}`)),
    h('p', { class: 'notice' }, t('rsVersionLead')), v.current ? null : h('p', { class: 'notice notice-warn' }, t('rsVersionOld')),
    h('div', { class: 'actions' }, carry, file('report.pdf', t('rsPdf')), file('table.csv', t('rsCsv')), h('a', { class: 'btn btn-quiet', href: `#/research/${id}` }, t('rsBack'))),
    state.lang === 'en' ? h('p', { class: 'hint' }, t('rsFilesRu')) : null,
    v.context === 'commercial' ? null : h('p', { class: 'hint' }, t('rsRegulated')),
    resultPanel(v.result, v.body),
    h('section', { class: 'panel' }, h('h2', null, t('rsNeed')), h('dl', { class: 'rs-facts' }, pair(t('category'), categoryName(v.categoryCode)), pair(t('qty'), `${number(need.qty)} ${unitName(need.unit)}`), pair(t('rsPurpose'), need.purpose), pair(t('rsConditions'), need.conditions),
      pair(t('neededBy'), need.neededBy && dateText(need.neededBy)), pair(t('rsPlace'), need.place))),
    h('section', { class: 'panel' }, h('h2', null, t('rsSpec')), spec.lines.length ? h('ol', { class: 'rs-lines' }, spec.lines.map((x, i) => h('li', null, h('b', null, x.name), `: ${x.value ? `${x.value}${x.unit ? ` ${x.unit}` : ''}` : t('rsNotGiven')} `,
      h('span', { class: `badge ${v.result.lines[i] === 'unverified' ? 'badge-warn' : ''}` }, t(`rsOrigin_${v.result.lines[i]}`)),
      h('span', { class: 'hint' }, ` ${[t(x.must ? 'rsMustShort' : 'rsWish'), x.source, x.checkedOn && dateText(x.checkedOn)].filter(Boolean).join(' · ')}`)))) : h('p', null, t('rsNotGiven')),
      h('dl', { class: 'rs-facts' }, [['rsSpecDelivery', spec.delivery], ['rsKit', spec.kit], ['rsWarranty', spec.warranty], ['rsDocuments', spec.documents]].filter(([, x]) => x).map(([name, x]) => pair(t(name), x)))),
    equivalentsPanel(v.body, v.result),
    h('details', { class: 'panel' }, h('summary', null, t('rsAllPrices', { n: prices.length })), h('ol', { class: 'rs-lines' }, prices.map((x, i) => h('li', null, h('b', null, x.source), `, ${t(`rsKind_${x.kind}`)}, ${dateText(x.date)}: ${money(x.priceMinor)} / ${number(x.qty)} ${unitName(x.unit)} `,
      h('span', { class: 'hint' }, [rowState(v.result.rows[i]), x.note, x.skip].filter(Boolean).join(' · ')))))),
    v.remarks.length ? h('section', { class: 'panel' }, h('h2', null, t('rsRemarks')), h('ul', { class: 'rs-lines' }, v.remarks.map((x) => h('li', null, h('b', null, t(`rsDid_${x.kind}`)), h('span', { class: 'hint' }, ` ${[x.mine ? t('rsYou') : t(`role_${x.role}`), dateText(x.at), x.kind === 'approved' && x.ownVersion ? t('rsOwnVersion') : null].filter(Boolean).join(' · ')}`), x.body ? h('p', null, x.body) : null)))) : null,
    form);
}
