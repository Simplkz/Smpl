// TAP-119: a purchase of many positions. A list from Excel becomes positions, each an ordinary research; here are the list, its sum,
// one offer for several positions (research-docs.js), the versions and the way into one request form. All figures come from the server.
import { categoryIndex } from './categories.js';
import {
  act, api, ApiError, button, can, check, company, dateText, errorText, field, go, h, input, loadReference, money, named, page, required, select, setFlash, showErrors, showItemErrors, startRequest, state, submitting, t, unitName,
} from './app.js';
import { approvalPanel } from './approvals.js';
import { loadLinks, purchaseTrack, requestsOf } from './workflow.js';
import { needOfRow } from './need.js';
import { parseItems, readQty } from './paste.js';
import { documentsPanel } from './research-docs.js';
import { closed, contextOptions, hasResearch, path, statusBadge } from './research.js';
import { readSheet } from './sheet.js';

export const MAX_POSITIONS = 50;
const comma = (value) => (state.lang === 'en' ? value ?? '' : String(value ?? '').replace('.', ','));
const at = (id = '', rest = '') => path(`groups${id && `/${id}`}${rest}`);
const here = (id, rest = '') => `#/research/groups/${id}${rest}`;

/** Rows of a file as the lines of a list; the file is read in the browser and sent nowhere. */
export async function rowsOfFile(file, units) {
  try { return (await readSheet(await file.arrayBuffer())).flatMap((rows) => parseItems(rows.map((row) => row.map((cell) => String(cell ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n'), units).items); } catch { return []; }
}
let prepared = null;
/** From the quick start: the same file, all of its lines. */
export function startList(items) { prepared = items; go('#/research/groups/new'); }

export const groupCard = (x) => h('li', { class: 'card' }, h('h2', null, h('a', { class: 'stretch', href: here(x.id) }, x.title)),
  h('ul', { class: 'badges' }, h('li', null, h('span', { class: 'badge badge-ok' }, t('rgBadge', { n: x.positions }))), h('li', null, h('span', { class: 'badge' }, t(`rsContext_${x.context}`))), x.version ? h('li', null, statusBadge(x.versionStatus)) : null),
  h('p', { class: 'hint' }, [t('rgPriced', { n: x.priced, all: x.positions }), x.version ? t('rsVersionNo', { n: x.version }) : t('rsNoVersion'), dateText(x.updatedAt)].join(' · ')));

// ---------- The list from a file ----------
export async function groupFormPage(id = null) {
  if (!hasResearch(company()) || !can('buy')) return closed();
  const taken = prepared;
  prepared = null;
  const [ref, about, group] = await Promise.all([loadReference(), api('GET', path('about')), id ? api('GET', at(id)) : null]);
  const room = MAX_POSITIONS - (group?.rows.length ?? 0), context = { units: ref.units, index: categoryIndex(ref.categories), templates: about.templates };
  const heads = ref.categories.filter((x) => !x.parentCode), labelled = (node, name) => { node.setAttribute('aria-label', name); return node; };
  const sections = (name, value) => h('select', { name }, h('option', { value: '' }, t('chooseCategory')), heads.map((g) => h('optgroup', { label: named(g.name) }, ref.categories.filter((x) => x.parentCode === g.code).map((x) => h('option', { value: x.code, selected: x.code === value }, named(x.name))))));
  const file = h('input', { type: 'file', name: 'listFile', accept: '.xlsx,.csv' }), area = h('textarea', { name: 'listText', rows: 4, spellcheck: 'false' });
  const status = h('p', { role: 'status' }), rows = h('tbody'), everywhere = sections('categoryAll', '');
  const table = h('table', { class: 'stack rg-form' }, h('thead', null, h('tr', null, ['rgName', 'qty', 'unit', 'category', 'rgRemove'].map((x) => h('th', { scope: 'col' }, t(x))))), rows);
  const box = h('div', { hidden: true }, field(t('rgCategoryAll'), everywhere, { hint: t('rgCategoryAllHint') }), table);
  const cell = (label, ...content) => h('td', { 'data-label': t(label) }, h('div', null, content));
  const count = () => { box.hidden = !rows.children.length; [...rows.children].forEach((row, i) => row.querySelectorAll('[name]').forEach((x) => { x.id ||= `rg-${Math.random().toString(36).slice(2)}`; x.setAttribute('aria-label', `${x.dataset.name}, ${t('rgLine', { n: i + 1 })}`); })); };
  const put = (x) => {
    const own = needOfRow(x, context), said = (name, node) => { node.dataset.name = t(name); return node; };
    const remove = labelled(button(t('rgRemove'), { class: 'btn btn-quiet' }), `${t('rgRemove')}: ${own.title}`);
    const row = h('tr', null, cell('rgName', said('rgName', input('name', 'text', own.title, { maxlength: 200 })), own.points.length ? h('span', { class: 'hint' }, own.points.map((y) => `${y.name}: ${y.value}${y.unit ? ` ${y.unit}` : ''}`).join('; ')) : null),
      cell('qty', said('qty', input('qty', 'text', comma(x.qty), { inputmode: 'decimal', maxlength: 20 })), x.qtyNote ? h('span', { class: 'hint' }, t('rgWas', { x: x.qtyNote })) : null),
      cell('unit', said('unit', select('unit', [['', t('rdChoose')], ...ref.units.map((u) => [u.code, named(u.name)])], x.unit)), x.unitNote ? h('span', { class: 'hint' }, t('rgWas', { x: x.unitNote })) : null), cell('category', said('category', sections('categoryCode', own.category))), h('td', null, remove));
    row.points = own.points;
    remove.addEventListener('click', () => { const next = row.nextElementSibling ?? row.previousElementSibling; row.remove(); count(); (next?.querySelector('input') ?? file).focus(); });
    rows.append(row);
  };
  const take = (items) => {
    const free = room - rows.children.length;
    items.slice(0, free).forEach(put);
    count();
    status.className = items.length ? '' : 'notice notice-warn';
    status.textContent = items.length ? [t('rgFound', { n: Math.min(items.length, free) }), items.length > free ? t('rgCut', { n: items.length - free, max: MAX_POSITIONS }) : ''].join(' ').trim() : t('rqListNone');
  };
  file.addEventListener('change', async () => { const [chosen] = file.files; if (!chosen) return; if (chosen.size > 4_000_000) { status.textContent = t('rsFileBig'); return; } take(await rowsOfFile(chosen, ref.units)); file.value = ''; });
  const paste = button(t('rgTakeText'), { class: 'btn btn-secondary' });
  paste.addEventListener('click', () => { if (!area.value.trim()) return; const { items } = parseItems(area.value, ref.units); take(items); if (items.length) area.value = ''; });
  everywhere.addEventListener('change', () => { for (const x of rows.querySelectorAll('[name="categoryCode"]')) if (!x.value) x.value = everywhere.value; });
  const title = input('title', 'text', '', { maxlength: 200, required: true }), place = input('place', 'text', group?.positions[0]?.place ?? '', { maxlength: 200 });
  const form = h('form', { novalidate: true, class: 'rs-form' },
    group ? null : h('fieldset', null, h('legend', null, t('rgWhat')), field(t('rgTitle'), title, { hint: t('rgTitleHint') }), field(t('rsContext'), select('context', contextOptions(null), 'commercial'), { hint: t('rsContextHint') })),
    h('fieldset', null, h('legend', null, t('rgPositions')), field(t('rqList'), file, { hint: t('rgListHint') }), h('details', null, h('summary', null, t('rgPaste')), field(t('rgPasteLabel'), area), h('div', { class: 'actions' }, paste)), status, box),
    h('fieldset', null, h('legend', null, t('rgForAll')), h('div', { class: 'grid2' }, field(t('rqWhere'), place, { optional: true }), field(t('neededBy'), input('neededBy', 'date'), { optional: true }))),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t(group ? 'rgAdd' : 'rgCreate')), h('a', { class: 'btn btn-quiet', href: group ? here(id) : '#/purchases' }, t('cancel'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = [], need = (control, label, ok, message = 'errRequired') => { if (!ok) errors.push({ control, label, message: t(message) }); };
    if (!group) need(title, t('rgTitle'), title.value.trim().length > 2);
    if (area.value.trim()) { area.closest('details').open = true; need(area, t('rgPasteLabel'), false, 'rgTextLeft'); }
    if (!rows.children.length) need(file, t('rqList'), false, 'rgNoRows');
    const items = [...rows.children].map((row, i) => {
      const of = (name) => row.querySelector(`[name="${name}"]`), line = (name) => `${t('rgLine', { n: i + 1 })}, ${t(name)}`, qty = readQty(of('qty').value);
      need(of('name'), line('rgName'), of('name').value.trim().length > 2);
      need(of('qty'), line('qty'), qty, of('qty').value.trim() ? 'errField' : 'errRequired');
      need(of('unit'), line('unit'), of('unit').value);
      need(of('categoryCode'), line('category'), of('categoryCode').value);
      return { title: of('name').value.trim(), categoryCode: of('categoryCode').value, qty, unit: of('unit').value, lines: row.points.slice(0, 60).map((x) => ({ name: x.name.slice(0, 200), value: x.value.slice(0, 500), ...(x.unit ? { unit: x.unit } : {}), must: true, origin: 'need' })) };
    });
    if (errors.length) return showItemErrors(form, errors);
    const common = { ...(place.value.trim() ? { place: place.value.trim() } : {}), ...(form.neededBy.value ? { neededBy: form.neededBy.value } : {}), items };
    submitting(form, async () => {
      const made = await api('POST', group ? at(id, '/positions') : at(), group ? common : { title: title.value.trim(), context: form.context.value, ...common });
      setFlash(t(group ? 'rgAdded' : 'rgCreated', { n: items.length }));
      go(here(made.id));
    });
  });
  page(t(group ? 'rgAdd' : 'rgNew'), h('p', { class: 'notice' }, group ? group.title : t('rsPrivate')), form);
  if (taken) take(taken);
}

// ---------- The sum and the table ----------
const terms = (x) => `${t('rsVat')}: ${t(`rsSide_${x.vat}`)}, ${t('rsDelivery')}: ${t(`rsSide_${x.delivery}`)}`;
function sumPanel({ total, asOf }, rows) {
  const tile = (name, value, why) => h('li', { class: 'tile' }, h('span', null, name), h('b', null, value), why ? h('span', { class: 'hint' }, why) : null);
  const names = (numbers) => numbers.map((no) => `№ ${no} ${rows.find((x) => x.no === no)?.title ?? ''}`.trim()).join('; ');
  return h('section', { class: 'panel', 'aria-labelledby': 'rg-sum' }, h('h2', { id: 'rg-sum' }, t('rgSum')), h('p', { class: 'hint' }, t('rgSumLead', { date: dateText(asOf) })),
    h('ul', { class: 'tiles figures' }, total.sums.map((x) => tile(total.sums.length > 1 ? terms(x) : t('rgBudget'), money(x.midMinor), `${money(x.minMinor)} - ${money(x.maxMinor)}${total.sums.length > 1 ? `, ${t('rgCount', { n: x.count })}` : ''}`)),
      total.sums.length ? null : tile(t('rgBudget'), '-', t('rgNoBudget')), tile(t('rgWith'), t('rgOf', { n: total.priced, all: total.positions }))),
    total.sums.length > 1 ? h('p', { class: 'notice' }, t('rgMixed')) : null,
    total.without.length && total.sums.length ? h('p', { class: 'notice notice-warn' }, t('rgWithout', { x: names(total.without) })) : null,
    total.single.length ? h('p', { class: 'hint' }, t('rgSingle', { x: names(total.single) })) : null, total.catalog.length ? h('p', { class: 'hint' }, t('rgCatalog', { x: names(total.catalog) })) : null,
    total.sums.length ? h('p', { class: 'hint' }, `${total.sums.length === 1 ? `${terms(total.sums[0])}. ` : ''}${t('rgSumNote')}`) : null);
}
const positionsTable = (rows, link) => h('table', { class: 'stack' }, h('thead', null, h('tr', null, ['№', t('rgName'), t('qty'), t('rgPrices'), t('rsUnitPrice'), t('rgBudgetOne'), t('rsQuality')].map((x, i) => h('th', { scope: 'col', class: i > 3 && i < 6 ? 'num' : null }, x)))),
  h('tbody', null, rows.map((x) => h('tr', null, h('td', { 'data-label': '№' }, String(x.no)), h('td', { 'data-label': t('rgName') }, link ? h('a', { href: `#/research/${x.id}` }, x.title) : x.title), h('td', { 'data-label': t('qty') }, `${comma(x.qty)} ${unitName(x.unit)}`),
    h('td', { 'data-label': t('rgPrices') }, x.used ? t('rgUsed', { n: x.used, all: x.prices }) : h('span', { class: 'badge badge-warn nowrap' }, t(x.prices ? 'rgNoneFit' : 'rgNone'))), h('td', { 'data-label': t('rsUnitPrice'), class: 'num' }, x.estimate ? money(x.estimate.unitMinor) : '-'),
    h('td', { 'data-label': t('rgBudgetOne'), class: 'num' }, x.estimate ? money(x.estimate.midMinor) : '-'), h('td', { 'data-label': t('rsQuality') }, t(`rsQ_${x.level}`))))));

export async function groupPage(id) {
  if (!hasResearch(company())) return closed();
  const [, x] = await Promise.all([loadReference(), api('GET', at(id))]);
  const may = can('buy') && !x.archived;
  const fix = may && x.rows.length ? button(t('rsFix'), { class: 'btn' }) : null;
  fix?.addEventListener('click', () => act(fix, async () => { const { no } = await api('POST', at(id, '/versions'), { positions: x.positions.map(({ id: one, revision }) => ({ id: one, revision })) }); setFlash(t('rsFixed', { n: no })); go(here(id, `/v/${no}`)); }));
  const name = input('groupTitle', 'text', x.title, { maxlength: 200, required: true });
  const rename = may ? h('form', { novalidate: true }, field(t('rgTitle'), name), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('save')))) : null;
  rename?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (name.value.trim().length < 3) return showItemErrors(rename, [{ control: name, label: t('rgTitle'), message: t('errRequired') }]);
    submitting(rename, async () => { await api('PUT', at(id), { title: name.value.trim() }); setFlash(t('rgSaved')); await groupPage(id); });
  });
  const archive = can('buy') ? button(t(x.archived ? 'rgUnarchive' : 'rgArchive'), { class: 'btn btn-quiet' }) : null;
  archive?.addEventListener('click', () => act(archive, async () => { await api('PUT', at(id), { archived: !x.archived }); setFlash(t(x.archived ? 'rgUnarchived' : 'rgArchivedDone')); go('#/purchases'); }));
  page(x.title, h('div', { class: 'actions' }, fix, may && x.rows.length < MAX_POSITIONS ? h('a', { class: 'btn btn-secondary', href: here(id, '/add') }, t('rgAdd')) : null),
    x.archived ? h('p', { class: 'notice notice-warn' }, t('rgIsArchived')) : purchaseTrack(x.rows.length ? 1 : 0), sumPanel(x.result, x.rows),
    h('section', { class: 'panel', 'aria-labelledby': 'rg-rows' }, h('h2', { id: 'rg-rows' }, t('rgPositions')), x.rows.length ? positionsTable(x.rows, true) : h('p', null, t('rgEmpty')),
      x.removed.length ? h('details', null, h('summary', null, t('rgRemoved', { n: x.removed.length })), h('ul', { class: 'rs-lines' }, x.removed.map((y) => h('li', null, h('a', { href: `#/research/${y.id}` }, `№ ${y.no} ${y.title}`))))) : null),
    documentsPanel(id, x.documents, may, true),
    x.versions.length ? h('section', { class: 'panel', 'aria-labelledby': 'rg-versions' }, h('h2', { id: 'rg-versions' }, t('rsVersions')), h('ul', { class: 'rs-versions' }, x.versions.map((v) => h('li', null, h('a', { href: here(id, `/v/${v.no}`) }, t('rsVersionNo', { n: v.no })), ' ', statusBadge(v.status), ' ', h('span', { class: 'hint' }, dateText(v.createdAt)))))) : null,
    rename ? h('details', { class: 'panel' }, h('summary', null, t('rgRename')), rename) : null, archive ? h('div', { class: 'actions' }, archive) : null);
}

export async function groupVersionPage(id, no) {
  if (!hasResearch(company())) return closed();
  const [, v, links] = await Promise.all([loadReference(), api('GET', at(id, `/versions/${no}`)), loadLinks()]);
  const approval = await approvalPanel(id, v, () => groupVersionPage(id, no));
  const file = (name, label) => h('a', { class: 'btn btn-secondary', href: `${at(id, `/versions/${v.no}/${name}`)}?lang=${state.lang === 'kk' ? 'kk' : 'ru'}`, download: '' }, label);
  const decide = can('members') && v.status === 'review';
  const form = can('buy') ? h('form', { novalidate: true, class: 'panel' }, h('h2', null, t(decide ? 'rsDecision' : 'rsRemark')), decide ? h('p', { class: 'hint' }, t('rgDecisionHint')) : null, field(t('rsRemark'), h('textarea', { name: 'remark', maxlength: 2000, rows: 3 }), { hint: decide ? t('rsRemarkHint') : null }),
    h('div', { class: 'actions' }, decide ? [h('button', { type: 'submit', class: 'btn', value: 'approved' }, t('rsApprove')), h('button', { type: 'submit', class: 'btn btn-secondary', value: 'returned' }, t('rsReturn'))] : null, h('button', { type: 'submit', class: 'btn btn-secondary', value: 'comment' }, t('rsComment')))) : null;
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const kind = event.submitter?.value ?? 'comment', errors = kind === 'approved' ? [] : required(form, ['remark']);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => { await api('POST', at(id, `/versions/${v.no}/remarks`), { kind, ...(form.remark.value.trim() ? { remark: form.remark.value.trim() } : {}) }); setFlash(t(kind === 'comment' ? 'rsRemarkSent' : 'rsDecided')); await groupVersionPage(id, no); });
  });
  const sure = h('input', { name: 'carryConfirmed' });
  const carry = v.context === 'commercial' && v.status === 'approved' && can('buy') ? h('form', { novalidate: true, class: 'panel' }, h('h2', null, t('rsToRequest')), h('p', null, t('rgCarryLead')), check(t('rsCarrySure'), sure), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('rsToRequest')))) : null;
  carry?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!sure.checked) return showItemErrors(carry, [{ control: sure, label: t('rsCarrySure'), message: t('errRequired') }]);
    submitting(carry, async () => {
      let x;
      try { x = await api('POST', at(id, `/versions/${v.no}/carry`), { confirmed: true }); } catch (error) {
        if (error instanceof ApiError && error.status === 409) return showErrors(carry, [{ message: error.body?.message === 'A regulated research stays inside' ? t('rgRegulatedInside') : errorText(error) }]);
        throw error;
      }
      const specs = x.items.map((y) => y.lines.map((z) => `${z.name}: ${z.value}${z.unit ? ` ${z.unit}` : ''}${z.must ? '' : ` (${t('rsWish')})`}`).join('; '));
      startRequest({ title: x.title, categoryCode: x.categoryCode ?? '', neededBy: x.neededBy, partialAllowed: true, deliveryMode: 'any', paymentTerms: 'any', items: x.items.map((y, i) => ({ name: y.title, qty: comma(y.qty), unit: y.unit, specs: specs[i].slice(0, 1000), analogsAllowed: true })) }, specs.some((y) => y.length > 1000), { of: id, no: v.no });
    });
  });
  page(`${v.title}: ${t('rsVersionNo', { n: v.no })}`, h('p', null, statusBadge(v.status), ' ', h('span', { class: 'hint' }, `${dateText(v.createdAt)} · ${t(`rsContext_${v.context}`)}`)), purchaseTrack(v.status === 'approved' ? 3 : 2), requestsOf(links, id),
    h('p', { class: 'notice' }, t('rsVersionLead')), v.current ? null : h('p', { class: 'notice notice-warn' }, t('rgVersionOld')),
    approval.node, approval.mine ? form : null,
    h('div', { class: 'actions' }, file('report.pdf', t('rsPdf')), file('passport.docx', 'Word'), file('passport.xlsx', 'Excel'), h('a', { class: 'btn btn-quiet', href: here(id) }, t('rgBack'))),
    state.lang === 'en' ? h('p', { class: 'hint' }, t('rsFilesRu')) : null, v.context === 'commercial' ? null : h('p', { class: 'hint' }, t('rsRegulated')),
    sumPanel(v.result, v.result.rows), h('section', { class: 'panel' }, h('h2', null, t('rgPositions')), positionsTable(v.result.rows, false)),
    v.remarks.length ? h('section', { class: 'panel' }, h('h2', null, t('rsRemarks')), h('ul', { class: 'rs-lines' }, v.remarks.map((x) => h('li', null, h('b', null, t(`rsDid_${x.kind}`)), h('span', { class: 'hint' }, ` ${[x.mine ? t('rsYou') : t(`role_${x.role}`), dateText(x.at), x.kind === 'approved' && x.ownVersion ? t('rsOwnVersion') : null].filter(Boolean).join(' · ')}`), x.body ? h('p', null, x.body) : null)))) : null,
    approval.mine ? null : form, carry);
}
