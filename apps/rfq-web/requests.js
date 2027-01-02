import { intentPanel } from './intent.js';
// TAP-186: the pages of a buyer's request - the form, the request, the offers side by side, the choice. Loaded when opened.
import { act, api, ApiError, base, can, categoryName, cityName, cityPicker, company, companyName, dateText, dateTimeText, errorText, go, itemsTable, lastStatus, loadReference, money, named, page, route, setFlash, soon, state, submitting, unitName } from './app.js';
import { announce, append, badge, button, check, emptyBox, factList, field, h, input, metric, metrics, modal, noteBox, required, safeGet, safeSet, select, showErrors, t, tabBar, box } from './ui.js';
import { loadContact, questionsPanel, talksControl, talksPanel } from './agreements.js';
import { analogSection, pointsText, priorityFields } from './analogs.js';
import { betterControl, loadBetter } from './answers.js';
import { nextQuestion, questionBox } from './ask.js';
import { dueBadge, requestTrack } from './cabinet.js';
import { offeredGoods, offeredNotes, leftOut, offerLines } from './compare.js';
import { COMPLETENESS, declinesNote, isComplete, outcomeChoices, outcomeText, paymentText, resultText, termFacts, warrantyText } from './deals.js';
import { decisionAside } from './decision.js';
import { chatButton } from './dock.js';
import { sourcesOfComparison, sourcesPanel, trailPanel } from './evidence.js';
import { closedBadge, isClosed, keepList, takeList } from './early.js';
import { guestsPanel, liveGuests, loadGuests } from './guests.js';
import { audience, audienceBody, audiencePanel } from './invites.js';
import { FIELD_LABELS, hasText, LANGS } from './language.js';
import { strict } from './legal.js';
import { parseItems } from './paste.js';
import { hasResearch } from './preparation.js';
import { remarks } from './reqcheck.js';
import { fileField, fileList, hasRequirements, requestFiles, requirementFacts, requirementFields } from './requirements.js';
import { aktobeIso, aktobeLocal, aktobeToday, contactText, loadReviews, ratingText, reportForm, reviewsPanel, showItemErrors } from './shared.js';
import { autosave, categoryFinder, unfinished } from './unfinished.js';
import { linkOf, loadLinks, preparationOf, requestStep, stageWays } from './workflow.js';

const statusBadge = (status) => badge(status === 'open' ? 'ok' : status === 'pending_moderation' || status === 'draft' ? 'warn' : '', t(`st_${status}`));
/** Phones (TAP-078): rows of tabs scroll sideways, so the chosen one is brought into view. */
const onPhone = () => matchMedia('(max-width: 767px)').matches;
// TAP-129: the questions stand under a line of a request that can still be changed freely.
let askLines = false;
function questions(specs, name) {
  return questionBox({ name, read: () => specs.value,
    add: (text) => {
      const next = [specs.value.trim().replace(/;$/, ''), text].filter(Boolean).join('; ');
      if (next.length > specs.maxLength) return false;
      specs.value = next;
      specs.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    } });
}
function itemBlock(item, index, units) {
  const specs = h('textarea', { name: 'specs', maxlength: 1000 }, item?.specs ?? '');
  const name = input('name', 'text', item?.name, { required: true, maxlength: 200 });
  const block = h('fieldset', { class: 'item-block', 'data-item': '' },
    h('legend', null, `${t('item')} ${index + 1}`),
    field(t('itemName'), name),
    h('div', { class: 'grid2' },
      field(t('qty'), input('qty', 'text', item?.qty, { inputmode: 'decimal', required: true, maxlength: 20 }), { hint: item?.qtyNote ? t('pasteWas', { text: item.qtyNote }) : null }),
      field(t('unit'), select('unit', units.map((u) => [u.code, named(u.name)]), item?.unit ?? units[0]?.code, { placeholder: item?.unit === '' ? t('pasteChooseUnit') : null }), { hint: item?.unitNote ? t('pasteWas', { text: item.unitNote }) : null })),
    h('details', { class: 'more-fields', open: Boolean(item?.brand || item?.model || item?.specs) }, h('summary', null, t('itemMore')),
      h('div', { class: 'grid2' },
        field(t('brand'), input('brand', 'text', item?.brand, { maxlength: 100 }), { optional: true }),
        field(t('model'), input('model', 'text', item?.model, { maxlength: 100 }), { optional: true })),
      field(t('specs'), specs, { optional: true, hint: state.deals ? t('eqSpecsHint') : null }), priorityFields(specs)),
    askLines ? questions(specs, name) : null,
    check(t('analogsAllowed'), h('input', { name: 'analogsAllowed', checked: item ? item.analogsAllowed : true })),
    h('div', { class: 'actions' }, button(t('bwCopyLine'), { class: 'btn btn-quiet', 'data-copy': '' }), button(t('removeItem'), { class: 'btn btn-quiet', 'data-remove': '' })));
  return block;
}
function renumber(list) {
  const blocks = [...list.querySelectorAll('[data-item]')];
  blocks.forEach((block, i) => {
    block.querySelector('legend').textContent = `${t('item')} ${i + 1}`;
    const remove = block.querySelector('[data-remove]');
    remove.hidden = blocks.length === 1;
    remove.setAttribute('aria-label', `${t('removeItem')} ${i + 1}`);
    block.querySelector('[data-copy]').setAttribute('aria-label', `${t('bwCopyLine')} ${i + 1}`);
  });
}
const lineOf = (block) => ({ ...Object.fromEntries(['name', 'qty', 'unit', 'brand', 'model', 'specs'].map((name) => [name, block.querySelector(`[name="${name}"]`).value])), analogsAllowed: block.querySelector('[name="analogsAllowed"]').checked });
// TAP-187: the facts of a request, the same on its page and in the look before sending.
const conditions = (r) => [
  h('dt', null, t('category')), h('dd', null, r.categoryCode ? categoryName(r.categoryCode) : '-'),
  h('dt', null, t('city')), h('dd', null, r.cityCode ? cityName(r.cityCode) : '-'),
  state.invites && r.purpose ? [h('dt', null, t('ivPurpose')), h('dd', null, t(`ivPurpose_${r.purpose}`))] : null,
  h('dt', null, t('neededBy')), h('dd', null, dateText(r.neededBy)),
  h('dt', null, t('offersDueAt')), h('dd', null, dateTimeText(r.offersDueAt)),
  h('dt', null, t('deliveryMode')), h('dd', null, t({ to_buyer: 'dmToBuyer', pickup: 'dmPickup', any: 'dmAny' }[r.deliveryMode] ?? 'dmAny')),
  h('dt', null, t('paymentTerms')), h('dd', null, t({ prepay: 'ptPrepay', postpay: 'ptPostpay', on_delivery: 'ptOnDelivery', any: 'ptAny' }[r.paymentTerms] ?? 'ptAny')),
  h('dt', null, t('vatRequired')), h('dd', null, r.vatRequired ? t('yes') : t('no')),
  r.description ? [h('dt', null, t('requestDescription')), h('dd', null, r.description)] : null, requirementFacts(r)];
const askFor = (name, details) => nextQuestion(name, details)?.name[LANGS.indexOf(state.lang)] ?? null;
const remarkList = (found) => h('ul', null, found.map((x) => h('li', { class: x.level === 'stop' ? 'is-stop' : null }, x.line ? `${t('item')} ${x.line}: ` : '', t(x.key, x.vars))));
/** Two ways to fill one form: nothing typed is lost between them. The last choice is remembered on this device. */
function modeSwitch(detailed, turn) {
  const words = h('p', { class: 'hint' }), ways = [['quick', 'bwQuick'], ['detailed', 'bwDetailed']].map(([key, text]) => button(t(text), { 'data-mode': key, onclick: () => { look(key === 'detailed'); safeSet('klick-request-mode', key); announce(t(text)); } }));
  const look = (on) => { for (const w of ways) w.setAttribute('aria-pressed', String((w.dataset.mode === 'detailed') === on)); words.textContent = t(on ? 'bwDetailedHint' : 'bwQuickHint'); turn(on); };
  look(detailed);
  return h('div', { class: 'request-mode' }, h('div', { class: 'views', role: 'group', 'aria-label': t('bwMode') }, ways), words);
}
// TAP-076: a list from Excel. The preview shows what was understood before anything enters the form; nothing is sent.
const MAX_ITEMS = 50;
const isBlankItem = (block) => ['name', 'qty', 'brand', 'model', 'specs'].every((name) => !block.querySelector(`[name="${name}"]`).value.trim());
function pastePanel(list, units) {
  const area = h('textarea', { name: 'pasted', rows: 6, spellcheck: 'false' });
  const status = h('p', { role: 'status' });
  const preview = h('div');
  const addAll = button(t('pasteAdd', { n: 0 }), { class: 'btn', 'data-paste-add': '', hidden: true });
  const panel = h('details', { class: 'panel paste' }, h('summary', null, t('pasteTitle')),
    field(t('pasteLabel'), area, { hint: t('pasteHint') }), status, preview, h('div', { class: 'actions' }, addAll));
  let ready = [];
  const show = () => {
    const parsed = parseItems(area.value, units);
    const room = MAX_ITEMS - [...list.children].filter((block) => !isBlankItem(block)).length;
    ready = parsed.items.slice(0, Math.max(0, room));
    const doubts = ready.filter((item) => item.qty === '' || item.unit === '' || item.cut).length;
    status.textContent = !area.value.trim() ? '' : ready.length ? t('pasteFound', { n: ready.length }) + (doubts ? ' ' + t('pasteDoubts', { n: doubts }) : '') : parsed.items.length ? '' : t('pasteNone');
    addAll.hidden = !ready.length;
    addAll.textContent = t('pasteAdd', { n: ready.length });
    const doubt = (text) => badge('warn', text ? t('pasteCheckText', { text }) : t('pasteCheck'));
    preview.replaceChildren();
    append(preview, [
      parsed.items.length > ready.length ? noteBox('warn', t('pasteLimit', { n: parsed.items.length - ready.length, max: MAX_ITEMS })) : null,
      parsed.noUnit && ready.length ? h('p', { class: 'hint' }, t('pasteNoUnit')) : null,
      parsed.ignored.length ? h('p', { class: 'hint' }, t('pasteIgnored') + ' ' + parsed.ignored.join(', ')) : null,
      parsed.skipped.length ? h('p', { class: 'hint' }, t('pasteSkipped') + ' ' + parsed.skipped.slice(0, 10).join('; ') + (parsed.skipped.length > 10 ? '...' : '')) : null,
      ready.length ? h('table', { class: 'stack' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, '№'), h('th', { scope: 'col' }, t('itemName')), h('th', { scope: 'col', class: 'num' }, t('qty')), h('th', { scope: 'col' }, t('unit')))),
        h('tbody', null, ready.map((item, i) => h('tr', null,
          h('td', { 'data-label': '№' }, i + 1),
          h('td', { 'data-label': t('itemName') }, [item.name, item.brand, item.model].filter(Boolean).join(', '), item.specs ? h('div', { class: 'hint' }, item.specs) : null, item.cut ? h('div', null, doubt(t('pasteCut'))) : null),
          h('td', { 'data-label': t('qty'), class: 'num' }, item.qty === '' ? doubt(item.qtyNote) : item.qty),
          h('td', { 'data-label': t('unit') }, item.unit === '' ? doubt(item.unitNote) : named(units.find((x) => x.code === item.unit)?.name)))))) : null]);
  };
  area.addEventListener('input', show);
  addAll.addEventListener('click', () => {
    for (const block of [...list.children].filter(isBlankItem)) block.remove();
    const start = list.children.length;
    list.append(...ready.map((item, i) => itemBlock(item, start + i, units)));
    renumber(list);
    const added = [...list.children].slice(start);
    const n = added.length;
    area.value = '';
    show();
    status.textContent = t('pasteDone', { n });
    // The first line that needs an answer, or the first one added.
    const empty = added.flatMap((block) => [...block.querySelectorAll('[name="qty"], [name="unit"]')]).find((control) => !control.value);
    (empty ?? added[0].querySelector('input')).focus();
  });
  // Cells pasted straight into the first name open the same preview instead of one long name.
  list.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (event.target.name !== 'name' || !/[\t\n]/.test(text.trim())) return;
    event.preventDefault();
    panel.open = true;
    area.value = text;
    show();
    area.focus();
  });
  /** A list that came with the person: straight into the lines; what was not taken is named above them. */
  panel.take = (text) => {
    area.value = text;
    show();
    const { skipped, items } = parseItems(text, units), left = items.length - ready.length, noUnit = !preview.hidden && preview.textContent.includes(t('pasteNoUnit'));
    if (!ready.length) { panel.open = true; return area.focus(); }
    addAll.click();
    list.before(noteBox({ kind: 'ok', role: 'status', 'data-list': '' }, h('p', null, t('lbDone', { n: items.length - left })), noUnit ? h('p', null, t('pasteNoUnit')) : null,
      left ? h('p', null, t('pasteLimit', { n: left, max: MAX_ITEMS })) : null, skipped.length ? h('p', null, `${t('pasteSkipped')} ${skipped.slice(0, 10).join('; ')}`) : null));
  };
  return panel;
}
// P1 (TAP-042): "repeat" opens a new request form filled from an earlier one. Nothing is stored until the buyer
// saves; the dates start fresh because the old ones have passed.
// TAP-104: an approved commercial research opens the same form filled in. It lives in the page only, for one opening.
let prepared = null;
/** from: the approved version it was filled from; the saved request is joined to it (TAP-127). */
export function startRequest(source, cut, from, said) { prepared = { source, cut, from, said }; go('#/requests/new'); }
/** An earlier request once more, as a new one. */
export const repeatPage = (id) => requestFormPage(null, id);
export async function requestFormPage(id, fromId = null) {
  const ready = id || fromId ? null : prepared;
  prepared = null;
  if (!company().isBuyer) return page(t('newRequest'), h('p', null, t('buyerOnly')));
  if (!can('buy')) return page(t('newRequest'), h('p', { class: 'panel' }, t('roleCannot')));
  const [ref, current] = await Promise.all([loadReference(), id ? api('GET', `${base()}/requests/${id}`) : null]);
  const revising = ['open', 'pending_moderation'].includes(current?.status);
  if (current && current.status !== 'draft' && !revising) return go(`#/requests/${id}`);
  const origin = current ?? (fromId ? await api('GET', `${base()}/requests/${fromId}`) : ready?.source ?? null);
  // TAP-109: what was typed here before and never saved comes back; a form opened filled in (from a research) starts with its own text.
  const place = unfinished(id ?? (fromId ? `repeat-${fromId}` : 'new'), current?.updatedAt ?? '');
  const kept = ready ? null : place.kept;
  const source = kept ? { ...origin, ...kept.form } : origin;
  const from = ready?.from ?? kept?.form.from ?? null;
  askLines = !revising;
  const keptDue = kept?.form.offersDueAt > aktobeLocal(new Date(Date.now() + 3600_000).toISOString()) ? kept.form.offersDueAt : null;
  const keptNeeded = kept?.form.neededBy >= aktobeToday(0) ? kept.form.neededBy : null;
  const groups = ref.categories.filter((x) => !x.parentCode);
  const category = h('select', { name: 'categoryCode', required: true, disabled: revising },
    h('option', { value: '' }, t('chooseCategory')),
    groups.map((g) => h('optgroup', { label: named(g.name) },
      ref.categories.filter((x) => x.parentCode === g.code).map((leaf) => h('option', { value: leaf.code, selected: leaf.code === source?.categoryCode }, named(leaf.name))))));
  const list = h('div', null, (source?.items?.length ? source.items : [null]).map((item, i) => itemBlock(item, i, ref.units)));
  const paste = pastePanel(list, ref.units);
  const add = button(t('addItem'), { class: 'btn btn-secondary' });
  const defaultDue = aktobeLocal(new Date(Date.now() + 3 * 86400_000).toISOString()).slice(0, 11) + '18:00';
  // TAP-107: one form for a quick request and a detailed one. In sight: the lines, the category, the city and the dates; the rest
  // is folded with a line that says what is chosen there, and is open when the form comes filled in.
  const chosen = h('span', { class: 'hint' });
  const terms = h('fieldset', null, h('legend', null, t('secTerms')),
    h('div', { class: 'grid2' },
      field(t('deliveryMode'), select('deliveryMode', [['to_buyer', t('dmToBuyer')], ['pickup', t('dmPickup')], ['any', t('dmAny')]], source?.deliveryMode ?? 'any')),
      field(t('paymentTerms'), select('paymentTerms', [['any', t('ptAny')], ['prepay', t('ptPrepay')], ['postpay', t('ptPostpay')], ['on_delivery', t('ptOnDelivery')]], source?.paymentTerms ?? 'any'))),
    check(t('vatRequired'), h('input', { name: 'vatRequired', checked: source?.vatRequired })),
    check(t('partialAllowed'), h('input', { name: 'partialAllowed', checked: source?.partialAllowed ?? true })));
  const say = () => { chosen.textContent = [...[...terms.querySelectorAll('select')].map((x) => `${x.closest('.field').querySelector('label').textContent}: ${x.selectedOptions[0].textContent}`),
    ...[...terms.querySelectorAll('input:checked')].map((x) => x.closest('.check').textContent)].join('; '); };
  terms.addEventListener('change', say);
  say();
  const finder = revising ? null : categoryFinder(ref.categories, category, () => [...list.querySelectorAll('[name="name"]')].slice(0, 10).map((x) => x.value).join(' '));
  const saved = h('p', { class: 'hint', 'data-kept': '' });
  // TAP-187: the detailed form asks for more; the quick one hides it, says what is filled there, and sends it all the same.
  const wants = requirementFields(source), papers = revising ? null : fileField(id, current?.files);
  const more = h('div', null, wants.node), also = h('p', { class: 'hint', hidden: true });
  const checked = h('section', { class: 'panel request-check', 'aria-labelledby': 'check-h', hidden: true });
  let detailed = kept?.form.detailed ?? (hasRequirements(source) || (!origin && safeGet('klick-request-mode') === 'detailed'));
  const form = h('form', { novalidate: true },
    h('fieldset', { 'data-field': 'items' }, h('legend', null, t('secMain')), list, h('div', { class: 'actions' }, add), paste, finder?.node,
      field(t('category'), category, { hint: revising ? t('reviseCategory') : null })),
    h('fieldset', null, h('legend', null, t('secWhen')),
      revising ? h('p', null, `${t('city')}: ${cityName(source.cityCode)}`) : cityPicker('cityCode', source?.cityCode ?? company().cityCode, { hint: t('requestCityHint') }),
      h('div', { class: 'grid2' },
        field(t('neededBy'), input('neededBy', 'date', keptNeeded ?? current?.neededBy ?? (ready?.source.neededBy >= aktobeToday(0) ? ready.source.neededBy : aktobeToday(14)), { required: true, min: aktobeToday(0) })),
        field(t('offersDueAt'), input('offersDueAt', 'datetime-local', keptDue ?? (current ? aktobeLocal(current.offersDueAt) : defaultDue), { required: true }), { hint: t('offersDueHint') }))),
    h('details', { class: 'panel more-fields', open: Boolean(origin || source?.title || source?.description) }, h('summary', null, h('span', null, t('requestMore'), chosen)),
      field(t('title'), input('title', 'text', source?.title, { maxlength: 200 }), { hint: t('titleAuto'), optional: true }),
      field(t('requestDescription'), h('textarea', { name: 'description', maxlength: 4000 }, source?.description ?? ''), { optional: true }),
      terms, papers?.node ?? (current.files?.length ? h('p', { class: 'hint' }, t('bwFilesFixed')) : null)),
    also, more,
    audience(source, revising),
    checked, saved,
    h('div', { class: 'actions' },
      revising ? h('button', { type: 'submit', class: 'btn', value: 'revise' }, t('reviseSave'))
        : [h('button', { type: 'submit', class: 'btn', value: 'publish' }, t('saveAndPublish')), h('button', { type: 'submit', class: 'btn btn-secondary', value: 'draft' }, t('saveDraft'))],
      h('button', { type: 'submit', class: 'btn btn-secondary', value: 'look' }, t('bwLook')),
      h('a', { class: 'btn btn-quiet', href: id ? `#/requests/${id}` : fromId ? `#/requests/${fromId}` : '#/purchases' }, t('cancel'))));
  if (!revising && state.lang !== 'en') {
    let inserted = [];
    const panel = intentPanel(ref, (items, city, termsFound) => {
      if (inserted.some(({node, before}) => node.isConnected && JSON.stringify(lineOf(node)) !== before)) return false;
      const left = [...list.children].filter(node => !isBlankItem(node) && !inserted.some(x => x.node === node));
      if (left.length + items.length > MAX_ITEMS) return false;
      const blocks = items.map((item,i) => itemBlock(item, left.length + i, ref.units));
      list.replaceChildren(...left, ...blocks);
      inserted = blocks.map(node => ({ node, before: JSON.stringify(lineOf(node)) }));
      renumber(list);
      if (!category.value && items[0].category && items.every(x => x.category === items[0].category)) category.value = items[0].category;
      if (!source && !left.length) {
        const destination = [...form.querySelectorAll('[name="cityCode"]')].find(x => x.value === city);
        if (destination && !manual.has('cityCode')) { destination.checked = true; destination.dispatchEvent(new Event('change', {bubbles:true})); }
        if (['pickup','to_buyer'].includes(termsFound.delivery?.value) && !manual.has('deliveryMode')) form.elements.namedItem('deliveryMode').value = termsFound.delivery.value;
        if (termsFound.vat && !manual.has('vatRequired')) form.elements.namedItem('vatRequired').checked = termsFound.vat.value === 'included';
        say();
      }
      list.dispatchEvent(new Event('input', {bubbles:true}));
      return true;
    });
    const manual = new Set();
    form.addEventListener('change', e => { if (e.isTrusted) manual.add(e.target.name); });
    list.before(panel);
  }
  renumber(list);
  const typedForm = () => {
    const get = (name) => form.elements.namedItem(name)?.value ?? undefined;
    return { items: [...list.querySelectorAll('[data-item]')].map(lineOf), ...wants.typed(), detailed, ...(revising ? {} : { categoryCode: get('categoryCode'), cityCode: get('cityCode') }),
    title: get('title'), description: get('description'), neededBy: get('neededBy'), offersDueAt: get('offersDueAt'), deliveryMode: get('deliveryMode'), paymentTerms: get('paymentTerms'),
    vatRequired: form.vatRequired.checked, partialAllowed: form.partialAllowed.checked, ...(form.visibility ? { visibility: form.visibility.value } : {}), ...(form.purpose ? { purpose: form.purpose.value } : {}), ...(from ? { from } : {}) };
  };
  const say2 = (at) => { saved.textContent = at ? t('kfSaved', { time: aktobeLocal(new Date(at).toISOString()).slice(11) }) : ''; };
  const keeping = autosave(form, list, () => {
    // An untouched or emptied new form is nothing to keep.
    if (!origin && [...list.children].every(isBlankItem) && !form.title.value.trim() && !form.description.value.trim()) { place.drop(); return say2(null); }
    say2(place.keep(typedForm()));
  });
  if (kept) say2(kept.at);
  list.addEventListener('input', () => finder?.refresh());
  add.addEventListener('click', () => {
    if (list.children.length >= MAX_ITEMS) return;
    const block = itemBlock(null, list.children.length, ref.units);
    list.append(block);
    renumber(list);
    block.querySelector('input').focus();
  });
  list.addEventListener('click', (event) => {
    const copy = event.target.closest('[data-copy]');
    if (copy && list.children.length < MAX_ITEMS) {
      const block = copy.closest('[data-item]'), twin = itemBlock(lineOf(block), 0, ref.units);
      block.after(twin);
      renumber(list);
      twin.querySelector('input').focus();
      twin.querySelector('input').select();
      announce(t('bwCopied'));
      return;
    }
    const remove = event.target.closest('[data-remove]');
    if (!remove) return;
    const block = remove.closest('[data-item]');
    const next = block.nextElementSibling ?? block.previousElementSibling;
    block.remove();
    renumber(list);
    next?.querySelector('input')?.focus();
  });
  /** The body of the request, or null with the mistakes shown. */
  const collect = () => {
    const errors = required(form, ['categoryCode', 'neededBy', 'offersDueAt']).map(({ name, message }) => ({ control: form.elements.namedItem(name), message, label: t(FIELD_LABELS[name] ?? name) }));
    const pasted = paste.querySelector('textarea');
    if (pasted.value.trim()) { paste.open = true; errors.push({ control: pasted, message: t('pasteLeft'), label: t('pasteTitle') }); }
    const items = [...list.querySelectorAll('[data-item]')].map((block) => {
      const get = (name) => block.querySelector(`[name="${name}"]`);
      for (const name of ['name', 'qty', 'unit']) {
        const control = get(name);
        if (!control.value.trim()) errors.push({ control, message: t('errRequired'), label: `${t('item')} ${[...list.children].indexOf(block) + 1}, ${t(name === 'name' ? 'itemName' : name)}` });
      }
      const item = { name: get('name').value.trim(), qty: get('qty').value.trim().replace(',', '.'), unit: get('unit').value, analogsAllowed: get('analogsAllowed').checked };
      for (const name of ['brand', 'model', 'specs']) if (get(name).value.trim()) item[name] = get(name).value.trim();
      return item;
    });
    const wrong = wants.wrong();
    if (wrong) { turn(true); errors.push(wrong); }
    // The list of mistakes goes in the order of the page.
    errors.sort((a, b) => (a.control.compareDocumentPosition(b.control) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    if (errors.length) { showItemErrors(form, errors); return null; }
    // Without a title of its own a request is called by its first line.
    const rest = items.length > 1 ? ` ${t('titleRest', { n: items.length - 1 })}` : '';
    const body = { title: form.title.value.trim() || items[0].name.slice(0, 200 - rest.length) + rest, ...(form.cityCode ? { cityCode: form.cityCode.value } : {}), categoryCode: form.categoryCode.value, neededBy: form.neededBy.value,
      offersDueAt: aktobeIso(form.offersDueAt.value), deliveryMode: form.deliveryMode.value, paymentTerms: form.paymentTerms.value,
      vatRequired: form.vatRequired.checked, partialAllowed: form.partialAllowed.checked, items, ...wants.read(), ...audienceBody(form, source, revising) };
    if (form.description.value.trim()) body.description = form.description.value.trim();
    // The form has no budget: one set earlier stays as it was.
    if (current?.budgetMinor) Object.assign(body, { budgetMinor: String(current.budgetMinor), budgetVisible: Boolean(current.budgetVisible) });
    return body;
  };
  const find = (body) => remarks(body, { ask: askFor, detailed });
  let shown = '';
  /** What the rules noticed stands above the buttons. A contradiction holds the first press; the second one sends it as it is. */
  const show = (found) => {
    shown = JSON.stringify(found);
    checked.hidden = !found.length;
    checked.replaceChildren(h('h2', { id: 'check-h', tabindex: '-1' }, t('bwCheck', { n: found.length })), h('p', { class: 'hint' }, t('bwCheckLead')), remarkList(found));
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const action = event.submitter?.value ?? 'draft', body = collect();
    if (!body) return;
    const found = action === 'draft' ? [] : find(body);
    if (action === 'look') return preview(body, found, papers?.some() || current?.files?.length);
    if (found.some((x) => x.level === 'stop') && shown !== JSON.stringify(found)) { show(found); document.getElementById('check-h').focus(); return; }
    submitting(form, async () => {
      if (revising) {
        const revised = await api('POST', `${base()}/requests/${id}/revisions`, body);
        keeping.stop();
        place.drop();
        setFlash(t(revised?.status === 'pending_moderation' ? 'revisedCheck' : 'revisedDone'));
        return go(`#/requests/${id}`);
      }
      const stored = id ? await api('PUT', `${base()}/requests/${id}`, body) : await api('POST', `${base()}/requests`, body);
      // The request is saved by now: without the link it is only shown apart from its preparation.
      const joined = !from || id || fromId ? true : await api('POST', `${base()}/research/links`, { requestId: stored.id, ...from }).then(() => true, () => false);
      const lost = papers ? await papers.send(stored.id) : [];
      keeping.stop();
      place.drop();
      // Without a file the buyer meant to send, the request is not sent: it waits as a draft.
      if (lost.length) { setFlash(`${t('bwDraftFiles')} ${lost.join(' ')}`, 'warn'); return go(`#/requests/${stored.id}`); }
      if (action === 'publish') {
        // The draft is saved already: a failed publish leaves the user on the draft, not on a new form.
        try {
          const published = await api('POST', `${base()}/requests/${stored.id}/publish`);
          setFlash(published?.status === 'open' ? t(state.invites && isClosed(published) ? 'ivPublished' : 'published') : t('sentToModeration'));
        } catch (error) {
          setFlash(errorText(error), 'warn');
        }
      } else {
        setFlash(t('draftSaved'));
      }
      if (!joined) setFlash(t('wfNotJoined'), 'warn');
      go(`#/requests/${stored.id}`);
    });
  });
  const preview = (body, found, files) => {
    const view = modal({ head: t('bwLookTitle'), side: true, name: 'request-look', onclose: () => view.remove() }, h('p', { class: 'hint' }, t(body.visibility === 'invited' ? 'bwLookClosed' : 'bwLookLead')),
      found.length ? h('section', { class: 'panel request-check' }, h('h3', null, t('bwCheck', { n: found.length })), remarkList(found)) : noteBox('ok', t('bwCheckOk')),
      h('h3', null, body.title), h('div', { class: 'panel' }, factList(conditions({ ...body, cityCode: body.cityCode ?? source?.cityCode }))), h('h3', null, t('secItems')), itemsTable(body.items.map((x, i) => ({ ...x, lineNo: i + 1 }))),
      files ? h('p', { class: 'hint' }, t('bwLookFiles')) : null, h('div', { class: 'actions' }, button(t('bwBack'), { onclick: () => view.close() })));
    document.body.append(view);
    view.showModal();
  };
  const turn = (on) => {
    detailed = on;
    more.hidden = !on;
    // Every fold of the detailed form is open; the quick one leaves them as the buyer left them.
    if (on) for (const x of form.querySelectorAll('details.more-fields')) x.open = true;
    const typed = wants.typed(), names = [['warrantyMonths', 'bwWarranty'], ['documents', 'bwDocs'], ['supplierNeeds', 'bwNeeds'], ['criteria', 'bwCriteria']].filter(([name]) => typed[name].length).map(([, key]) => t(key));
    also.hidden = on || !names.length;
    also.textContent = t('bwAlso', { names: names.join(', ') });
  };
  const mode = modeSwitch(detailed, turn);
  page(id ? t('editRequest') : t('newRequest'),
    kept ? noteBox({ kind: 'ok', 'data-restored': '' }, h('p', null, t('kfBack', { time: dateTimeText(new Date(kept.at).toISOString()) }), keptDue ? '' : ` ${t('kfDue')}`),
      h('div', { class: 'actions' }, button(t(id ? 'kfUndo' : 'kfFresh'), { class: 'btn btn-secondary', onclick: () => { keeping.stop(); place.drop(); route(); } }))) : null,
    fromId && !id ? noteBox('ok', t('repeatLead', { no: source.publicNo })) : null,
    ready ? noteBox('ok', t(ready.said ?? (ready.cut ? 'rsCarriedCut' : 'rsCarried'))) : null,
    revising ? noteBox('warn', t('reviseLead')) : null,
    fromId && !id && origin.files?.length ? h('p', { class: 'hint' }, t('bwFilesNotCopied')) : null,
    mode, form);
  const typed = id || fromId || ready ? null : takeList();
  if (typed) paste.take(typed);
}
// of the requests already seen: their page asks for all its parts at once
export async function requestPage(id) {
  const parts = (status) => {
    const deciding = status === 'open' || status === 'expired', offered = deciding || status === 'closed';
    const part = (allowed, name) => (allowed ? api('GET', `${base()}/requests/${id}/${name}`).catch(() => null) : null);
    return Promise.all([part(offered, 'comparison'), part(deciding, 'offers'), part(offered, 'selection')?.then((x) => x?.selection ?? x) ?? null, part(offered, 'allocations'),
      strict() && deciding && can('buy') ? loadContact() : null, part(['draft', 'pending_moderation', 'open'].includes(status), 'reach'), part(state.deals && offered, 'declines'), part(offered, 'decision'), status === 'open' ? loadBetter(id).catch(() => null) : null, loadGuests(id)]);
  };
  const expected = lastStatus.get(id);
  const early = expected ? parts(expected) : null;
  early?.catch(() => {}); // read below, if the request itself has come
  // TAP-174: the panels below need only the number of the request, so for a request already seen they ask in the same breath.
  const at = `${base()}/requests/${id}`, before = Boolean(expected) && expected !== 'draft', ahead = (allowed, path) => (allowed ? soon(api('GET', path)) : undefined);
  const board = ahead(state.invites && expected === 'open', `${at}/invitations`), talks0 = ahead(before && strict(), `${at}/disclosures`), questions0 = ahead(before, `${at}/questions`)?.catch(() => ({ items: [] })), reviews0 = expected && strict() ? loadReviews(id) : null;
  const [, r, links] = await Promise.all([loadReference(), api('GET', `${base()}/requests/${id}`), loadLinks()]);
  lastStatus.set(id, r.status);
  const deciding = r.status === 'open' || r.status === 'expired';
  const asked = r.status === expected ? early : parts(r.status), buys = can('buy'), live = r.status !== 'draft';
  const audience = soon(audiencePanel(r, asked.then((x) => x.at(-1)), board)), talking = live && strict() ? soon(talksPanel(id, buys, talks0)) : null, questions = live ? soon(questionsPanel(id, 'buyer', false, questions0)) : null, reviews = strict() ? reviews0 ?? loadReviews(id) : null;
  const [comparison, offerList, selection, split, contact, reached, declines, decided, asks, guests] = await asked;
  // C9: lines given to suppliers one by one; while any is active, the whole-offer selection and cancelling are closed.
  const allocated = (split?.allocations ?? []).some((a) => a.status === 'active');
  const actions = h('div', { class: 'actions request-actions' });
  if (r.status === 'draft' && buys) {
    actions.append(h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/edit` }, t('edit')));
    actions.append(button(t('publish'), { onclick: (event) => act(event.target, async () => {
      const published = await api('POST', `${base()}/requests/${id}/publish`);
      setFlash(published?.status === 'open' ? t(state.invites && isClosed(published) ? 'ivPublished' : 'published') : t('sentToModeration'));
    }) }));
  }
  if (['open', 'pending_moderation'].includes(r.status) && !selection && !allocated && buys) {
    actions.append(h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/edit` }, t('edit')));
  }
  if (r.status !== 'draft' && company().isBuyer && buys) {
    actions.append(h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/repeat` }, t('repeatRequest')));
  }
  if (['draft', 'pending_moderation', 'open'].includes(r.status) && !selection && !allocated && buys) {
    actions.append(button(t('cancelRequest'), { class: 'btn btn-danger', onclick: (event) => {
      if (!confirm(t('cancelConfirm'))) return;
      act(event.target, async () => { await api('POST', `${base()}/requests/${id}/cancel`); setFlash(t('cancelled')); });
    } }));
  }
  const decision = decided?.decision ?? null, answered = Boolean(comparison?.offers?.length || liveGuests(guests).length);
  const reach = isClosed(r) ? null : reached?.suppliers ?? null, count = (comparison?.offers?.length ?? 0) + liveGuests(guests).length;
  // TAP-187: one purchase, nine sections of one page. All are built at once: a choice made in one is not lost in another.
  const sent = ['open', 'expired', 'closed'].includes(r.status), part = Object.fromEntries(PARTS.map((name) => [name, h('div', { class: 'stage', 'data-part': name })]));
  const present = PARTS.filter((name) => sent || !['offers', 'compare', 'decision'].includes(name));
  const now = selection?.offerId || allocated ? 'decision' : r.status === 'open' || r.status === 'expired' ? (count ? 'compare' : r.status === 'open' ? 'suppliers' : 'offers') : ['closed', 'cancelled'].includes(r.status) ? 'overview' : 'need';
  const tabs = tabBar(t('bwParts'), present.map((name) => ({ href: `#/requests/${id}?part=${name}`, text: t(`bwPart_${name}`), current: null, n: { need: r.items.length, offers: sent ? count : undefined, docs: r.files?.length || undefined }[name] })));
  tabs.classList.add('request-parts');
  const show = (name) => {
    for (const x of present) part[x].hidden = x !== name;
    // The whole history is asked for when somebody looks at it.
    if (name === 'history' && sent && !part.history.querySelector('[data-trail]')) part.history.prepend(trailPanel(id));
    [...tabs.children].forEach((x, i) => { if (present[i] === name) { x.setAttribute('aria-current', 'page'); if (onPhone()) x.scrollIntoView({ block: 'nearest', inline: 'center' }); } else x.removeAttribute('aria-current'); });
    for (const x of document.querySelectorAll('#main .track [data-step]')) x.classList.toggle('is-open', x.dataset.step === { need: '0', offers: '2', compare: '2' }[name]);
  };
  const open = (name) => { history.replaceState(null, '', `#/requests/${id}?part=${name}`); show(name); };
  const next = requestStep({ ...r, offerCount: count }, decision);
  page(r.title,
    h('ul', { class: 'badges over' }, h('li', { class: 'hint' }, r.publicNo), h('li', null, statusBadge(r.status)), r.status === 'open' ? h('li', null, dueBadge(r.offersDueAt)) : null, isClosed(r) ? h('li', null, closedBadge(r)) : null),
    h('p', { class: 'muted' }, [categoryName(r.categoryCode), cityName(r.cityCode), `${t('neededBy')}: ${dateText(r.neededBy)}`].join(' · ')), buys ? actions : null,
    requestTrack(r, count, decision && deciding ? next.step : undefined, button(t('toOffers'), { class: 'btn btn-secondary', onclick: () => {
      open('compare');
      const title = document.getElementById('offers-h') ?? document.getElementById('guests-h');
      if (title.closest('[hidden]')) open('offers');
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      title.scrollIntoView();
    } }), sent ? stageWays(id, { answered: deciding && answered, decided: Boolean(decision), from: linkOf(links, id) }) : undefined),
    r.moderationReason && r.status === 'draft' ? noteBox('warn', h('strong', null, `${t('moderationReason')}: `), r.moderationReason) : null,
    buys ? null : h('p', { class: 'hint' }, t('roleCannot')), tabs, present.map((name) => part[name]));

  const query = new URLSearchParams(location.hash.split('?')[1] ?? ''), wanted = query.get('part') ?? (query.get('stage') === 'need' ? 'need' : null);
  show(present.includes(wanted) ? wanted : now);
  // The sections change in place: the page is not loaded again.
  for (const place of [tabs, document.querySelector('#main .track'), ...present.map((name) => part[name])]) place?.addEventListener('click', (event) => {
    const link = event.target.closest(`a[href^="#/requests/${id}?part="]`);
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const name = new URLSearchParams(link.getAttribute('href').split('?')[1]).get('part');
    open(present.includes(name) ? name : now);
    announce(link.textContent);
  });

  // 1. Overview: what the server knows now, and who runs the purchase.
  const lowest = (comparison?.offers ?? []).find((o) => o.lowestTotal);
  append(part.overview, [metrics(...[metric(t('bwStatus'), t(`st_${r.status}`), next.note ? t(next.note) : null), sent ? metric(t('bwPart_offers'), String(count), null, { href: `#/requests/${id}?part=offers` }) : null,
    lowest ? metric(t('lowestTotal'), money(lowest.totalMinor), t('supplierN', { n: lowest.supplierNo })) : null, metric(t('neededBy'), dateText(r.neededBy))].filter(Boolean)),
  next.next && buys && !next.href.endsWith(`/${id}`) && !next.href.includes('?part=') ? h('div', { class: 'actions' }, h('a', { class: 'btn', href: next.href }, t(next.next))) : null,
  h('div', { class: 'panel' }, factList(h('dt', null, t('requestNo')), h('dd', null, r.publicNo), h('dt', null, t('category')), h('dd', null, categoryName(r.categoryCode)), h('dt', null, t('offersDueAt')), h('dd', null, dateTimeText(r.offersDueAt)),
    buys ? null : [h('dt', null, t('bwResponsible')), h('dd', null, r.responsible?.name ?? t('bwNobody'))]), buys ? responsiblePanel(r) : null)]);

  // 2. The need and the specification.
  append(part.need, [box(t('rqSubject'), { right: badge('brand', t('rqLines', { n: r.items.length })) }, itemsTable(r.items)), box(t('secConditions'), {}, h('div', { class: 'box-b' }, factList(h('dt', null, t('requestNo')), h('dd', null, r.publicNo), conditions(r))))]);

  // 3. The market: only what the company itself has prepared or can look up; nothing is counted here.
  const prepared = preparationOf(links, id), looks = hasResearch(company());
  append(part.market, [prepared ?? h('div', { class: 'panel' }, h('p', null, t(looks ? 'bwNoMarket' : 'bwMarketOff'))), looks ? h('div', { class: 'actions' },
    buys ? h('a', { class: 'btn btn-secondary', href: '#/research/search', onclick: () => keepList(r.items.map((x) => [x.name, x.brand, x.model].filter(Boolean).join(' ') + ` ${x.qty} ${unitName(x.unit)}`).join('\n')) }, t('seFind')) : null,
    h('a', { class: 'btn btn-secondary', href: '#/research/history' }, t('navHistory'))) : null]);

  // 4. Suppliers: who sees the request, who was asked, who refused.
  append(part.suppliers, [reach === null ? null : h('p', { class: 'panel' }, reach ? t('reachSome', { n: reach }) : t('reachNone')), declinesNote(declines), await audience]);
  if (!part.suppliers.children.length) part.suppliers.append(emptyBox(t(live ? 'bwNoSuppliers' : 'bwSuppliersLater')));

  // 5-7. The offers one by one, side by side, and the choice.
  if (sent) {
    const own = comparison && !selection?.offerId && (comparison.offers?.length || !liveGuests(guests).length);
    // The comparison is anonymous (supplier numbers); the offer ids for the selection come from the offer list.
    const ids = new Map((offerList?.items ?? []).map((o) => [o.supplierNo, o]));
    const withIds = own ? { ...comparison, offers: (comparison.offers ?? []).map((o) => ({ ...o, id: ids.get(o.supplierNo)?.id, rating: ids.get(o.supplierNo)?.supplierRating })) } : null;
    const parts = own ? comparisonPanel(id, r, withIds, allocated, contact, asks, () => open('offers')) : null;
    append(part.offers, [parts?.offers, guestsPanel(r, guests)]);
    const aside = deciding && answered || decision ? decisionAside(id, { decision, counts: deciding && answered, offers: (comparison?.offers ?? []).filter((o) => !comparison.lines.some((line) => line.offers.some((x) => x.supplierNo === o.supplierNo && leftOut(x, o, r.items.find((i) => i.lineNo === line.lineNo))))) }) : null;
    append(part.compare, [h('div', { class: aside ? 'work-grid' : null }, h('div', { class: 'work-main' }, parts?.compare ?? h('div', { class: 'panel' }, h('p', null, t(selection?.offerId ? 'bwChosen' : count ? 'bwByLinkOnly' : 'noOffers')))), aside)]);
    if (selection?.offerId) part.decision.append(selectionPanel(id, selection));
    else if (own && split && (!strict() || allocated) && (deciding ? withIds.offers.length > 0 : allocated)) part.decision.append(allocationPanel(id, withIds, split, deciding && buys));
    append(part.decision, [h('section', { class: 'panel', 'aria-labelledby': 'own-decision-h' }, h('h2', { id: 'own-decision-h' }, t('bwDecision')), h('p', null, t(decision ? 'bwDecisionSaved' : answered ? 'bwDecisionNone' : 'bwDecisionLater')),
      h('div', { class: 'actions' }, decision ? h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/report` }, t('wfOpenReport')) : deciding && answered && buys ? h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/decision` }, t('wfChoose')) : null))]);
    if (buys && deciding) {
      if (allocated) part.decision.append(finishPanel(id));
      else if (!selection?.offerId) part.decision.append(closePanel(id));
    }
    if (selection?.offerId || allocated || (split?.allocations ?? []).length || strict()) await reviewsPanel(part.decision, id, reviews ?? loadReviews(id));
  }
  if (live) {
    const talks = await talking, place = sent ? part.offers : part.suppliers;
    if (talks) place.append(talks);
    append(place, [await questions]);
  }

  // 8. Documents: the files of the request, and the report of the decision where it is ready.
  append(part.docs, [requestFiles(r) ?? emptyBox(t(r.status === 'draft' ? 'bwNoFilesDraft' : 'bwNoFiles'), r.status === 'draft' && buys ? h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/edit` }, t('edit')) : null),
    comparison?.offers?.length ? sourcesPanel(id, sourcesOfComparison(r, comparison)) : null, decision ? h('p', { class: 'panel' }, h('a', { href: `#/requests/${id}/report` }, t('wfOpenReport'))) : null]);

  // 9. The events as the server wrote them.
  part.history.append(h('section', { class: 'panel', 'aria-labelledby': 'events-h' }, h('h2', { id: 'events-h' }, t('history')),
    h('ul', null, (r.history ?? []).map((e) => h('li', null, `${dateTimeText(e.occurredAt)} - ${hasText(`ev_${e.action}`) ? t(`ev_${e.action}`) : e.action}${e.reason ? `: ${e.reason}` : ''}`)))));
}
const PARTS = ['overview', 'need', 'market', 'suppliers', 'offers', 'compare', 'decision', 'docs', 'history'];
/** Who of the company runs the purchase. An inner mark: suppliers do not see it, and the request stays as it was. */
function responsiblePanel(r) {
  const box = h('div', null, h('p', { class: 'hint' }, `${t('bwResponsible')}: ${r.responsible?.name ?? t('bwNobody')}`));
  soon(api('GET', `${base()}/request-people`)).then(({ items }) => {
    const who = select('responsible', [['', t('bwNobody')], ...items.map((x) => [x.id, x.me ? `${x.name} (${t('bwMe')})` : x.name])], r.responsible?.id ?? '');
    who.addEventListener('change', () => act(who, async () => { await api('PUT', `${base()}/requests/${r.id}/responsible`, { person: who.value || null }); announce(t('saved')); }, { stay: true }).then(() => { who.disabled = false; }));
    box.replaceChildren(field(t('bwResponsible'), who, { hint: t('bwResponsibleHint') }));
  }).catch(() => {});
  return box;
}
/** Returns the offers side by side and the same offers one by one: two sections of the page. */
function comparisonPanel(id, r, comparison, allocated, contact, asks, openCards) {
  const offers = comparison.offers ?? [];
  const top = h('div', { class: 'head head-wide' }, h('h2', { id: 'offers-h' }, `${t('offersTitle')} (${offers.length})`));
  const section = h('section', { 'aria-labelledby': 'offers-h' }, top);
  if (!offers.length) return { compare: append(section, [emptyBox(t('noOffers'))]), offers: emptyBox(t('noOffers')) };
  const needsUpdate = (o) => r.status === 'open' && o.outdated && o.status === 'active';
  const waiting = offers.filter(needsUpdate).length;
  if (waiting) section.append(noteBox({ kind: 'warn', 'data-offers-awaiting': waiting }, t('offersAwaitingRevision', { n: waiting })));
  const lines = new Map((comparison.lines ?? []).map((line) => [line.lineNo, line]));
  top.append(button(t('exportComparison'), { class: 'btn btn-secondary', onclick: () => downloadComparison(r, offers, lines) }));
  const cards = new Map();
  const list = h('div', null), whole = h('section', { class: 'offers-whole', 'aria-labelledby': 'cards-h' }, h('h2', { id: 'cards-h' }, `${t('bwPart_offers')} (${offers.length})`), list);
  const toCard = (o) => { const title = document.getElementById(`sup-${o.supplierNo}`); openCards(); title.tabIndex = -1; title.focus({ preventScroll: true }); title.scrollIntoView(); };
  const byLine = offerLines(r, offers, lines, { toCard, exportRows: (rows) => downloadComparison(r, offers, lines, new Set(rows.map((x) => x.id))) });
  const analogs = analogSection(r, offers, lines);
  if (offers.length > 1) append(section, compareTables(offers, lines, needsUpdate, (order) => list.append(...order.map((o) => cards.get(o.supplierNo))), analogs, toCard, byLine));
  else append(section, [byLine, analogs]);
  for (const o of offers) {
    const badges = [];
    if (o.supplierVerified) badges.push(badge('ok', t('verified')));
    if (o.rating?.count) badges.push(badge('', ratingText(o.rating)));
    if (o.lowestTotal) badges.push(badge('brand', t('lowestTotal')));
    if (o.fastest) badges.push(badge('brand', t('fastest')));
    if (o.complete === false) badges.push(badge('warn', t('incomplete')));
    if (o.outdated) badges.push(badge('warn', t(needsUpdate(o) ? 'offerUpdateRequired' : 'outdated')));
    if (o.status === 'expired') badges.push(badge('', t('offerExpired')));
    const rows = [];
    for (const [lineNo, line] of lines) {
      const mine = (line.offers ?? []).find((x) => x.supplierNo === o.supplierNo);
      if (!mine) continue;
      rows.push(h('tr', null,
        h('th', { scope: 'row', 'data-label': t('itemName') }, `${lineNo}. ${line.name}`),
        h('td', { 'data-label': t('availability') }, h('div', null, t(`av_${mine.availability}`),
          mine.analog ? h('div', { class: 'hint' }, mine.analogNote ? `${t('analog')}: ${mine.analogNote}` : t('analog')) : null, offeredNotes(mine))),
        h('td', { 'data-label': t('qty'), class: 'num' }, mine.qty ? `${mine.qty} ${unitName(line.unit)}` : '-'),
        h('td', { 'data-label': t('unitPrice'), class: 'num' }, money(mine.unitPriceMinor)),
        h('td', { 'data-label': t('lineTotal'), class: 'num' }, money(mine.lineTotalMinor))));
    }
    const card = h('article', { class: 'panel', 'aria-labelledby': `sup-${o.supplierNo}` },
      h('h3', { id: `sup-${o.supplierNo}` }, t('supplierN', { n: o.supplierNo })),
      badges.length ? h('p', { class: 'badges' }, badges) : null,
      factList(
        h('dt', null, t('total')), h('dd', null, h('strong', null, money(o.totalMinor)), o.vatIncluded ? ` (${t('vatIncluded')})` : ''),
        h('dt', null, t('itemsTotal')), h('dd', null, money(o.itemsTotalMinor)),
        h('dt', null, t('deliveryCost')), h('dd', null, o.deliveryMode === 'pickup' ? t('odPickup') : money(o.deliveryCostMinor)),
        h('dt', null, t('leadDays')), h('dd', null, t('leadDaysShort', { n: o.leadDays })),
        h('dt', null, t('validUntil')), h('dd', null, dateTimeText(o.validUntil)), termFacts(o, r),
        o.comment ? [h('dt', null, t('comment')), h('dd', null, o.comment)] : null,
        o.files?.length ? [h('dt', null, t('gaFiles')), h('dd', null, fileList(o.files, `${base()}/requests/${id}/offer-files`), h('span', { class: 'hint' }, t('dkFilesBuyer')))] : null),
      rows.length ? h('details', { class: 'offer-lines', open: !onPhone() }, h('summary', null, `${t('secItems')} (${rows.length})`), h('table', { class: 'stack' },
        h('thead', null, h('tr', null, ...[t('itemName'), t('availability'), t('qty'), t('unitPrice'), t('lineTotal')].map((x, i) => h('th', { scope: 'col', class: i > 1 ? 'num' : null }, x)))),
        h('tbody', null, rows))) : null);
    if (!allocated) append(card, [betterControl(r, o, [...lines.values()], asks)]);
    if (r.status === 'open' || r.status === 'expired') {
      if (o.status !== 'expired' && !o.outdated && o.id && !allocated && can('buy')) {
        card.append(strict() ? talksControl(r, o, [...lines.values()].filter((line) =>
          (line.offers ?? []).some((x) => x.supplierNo === o.supplierNo && x.availability !== 'unavailable')), contact) : selectForm(id, o));
      }
    }
    if (o.id && can('buy') && ['open', 'expired'].includes(r.status)) card.append(h('div', { class: 'actions' }, chatButton({ offerId: o.id }, 'msgToSupplier')));
    if (o.id && can('act')) card.append(reportForm({ offerId: o.id }), reportForm({ supplierOfferId: o.id }));
    cards.set(o.supplierNo, card);
    list.append(card);
  }
  return { compare: section, offers: whole };
}
/** All offers side by side: the terms, then the unit prices line by line. The buyer picks the order; nothing is advised. */
function compareTables(offers, lines, needsUpdate, reorder, analogs, show, byLine) {
  const live = (o) => o.status !== 'expired' && !o.outdated;
  const by = { no: () => 0, total: (x, y) => Number(BigInt(x.totalMinor) - BigInt(y.totalMinor)), lead: (x, y) => x.leadDays - y.leadDays };
  const toCard = (o) => button(t('supplierN', { n: o.supplierNo }), { class: 'link-btn', onclick: () => show(o) });
  const row = (o) => h('tr', null,
    h('th', { scope: 'row', 'data-label': t('supplierCol') }, h('div', null, toCard(o), live(o) ? null : h('div', { class: 'hint' }, t(needsUpdate(o) ? 'offerUpdateRequired' : o.outdated ? 'outdated' : 'offerExpired')))),
    h('td', { 'data-label': t('total'), class: 'num' }, h('div', { class: o.lowestTotal ? 'is-best' : null }, money(o.totalMinor), o.lowestTotal ? h('div', { class: 'hint' }, t('lowestTotal')) : null)),
    h('td', { 'data-label': t('leadDays'), class: 'num' }, h('div', { class: o.fastest ? 'is-best' : null }, t('leadDaysShort', { n: o.leadDays }), o.fastest ? h('div', { class: 'hint' }, t('fastest')) : null)),
    h('td', { 'data-label': t('deliveryCost'), class: 'num' }, o.deliveryMode === 'pickup' ? t('odPickup') : money(o.deliveryCostMinor)),
    h('td', { 'data-label': t('linesOffered'), class: 'num' }, o.offeredLines === null ? '-' : t('linesOf', { n: o.offeredLines, all: lines.size })),
    state.deals ? [h('td', { 'data-label': t('tmPayment') }, paymentText(o)), h('td', { 'data-label': t('tmWarranty') }, warrantyText(o))] : null,
    h('td', { 'data-label': t('validUntil') }, dateText(o.validUntil)));
  const terms = h('tbody'), rest = h('tbody');
  const prices = h('table', { class: 'price-grid' });
  const priceCell = (line, o) => {
    if (o.outdated) return h('td', { class: 'num muted' }, '-', h('span', { class: 'sr-only' }, t('outdated')));
    const mine = (line.offers ?? []).find((x) => x.supplierNo === o.supplierNo);
    if (!mine || mine.availability === 'unavailable') return h('td', { class: 'num muted' }, t('av_unavailable'));
    const notes = [t(`av_${mine.availability}`), mine.analog ? t('analog') : null, mine.short ? `${mine.qty} ${unitName(line.unit)}` : null].filter(Boolean).join(', ');
    return h('td', { class: 'num' }, h('div', { class: mine.best ? 'is-best' : null }, money(mine.unitPriceMinor), mine.best ? h('span', { class: 'sr-only' }, ` (${t('bestPrice')})`) : null),
      notes ? h('div', { class: 'hint' }, notes) : null);
  };
  const draw = (key) => {
    const order = [...offers].sort((x, y) => live(y) - live(x) || by[key](x, y) || x.supplierNo - y.supplierNo);
    terms.replaceChildren(...order.map(row));
    rest.replaceChildren(...order.map((o) => h('tr', null, h('th', { scope: 'row', 'data-label': t('supplierCol') }, toCard(o)), COMPLETENESS.map(([key, text]) => h('td', { 'data-label': t(key) }, text(o))))));
    prices.replaceChildren(h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('itemName')), order.map((o) => h('th', { scope: 'col', class: 'num' }, t('supplierN', { n: o.supplierNo }))))),
      h('tbody', null, [...lines.values()].map((line) => h('tr', null, h('th', { scope: 'row' }, `${line.lineNo}. ${line.name}`, h('div', { class: 'hint' }, `${line.qty} ${unitName(line.unit)}`)), order.map((o) => priceCell(line, o))))));
    if (order.length) reorder(order);
  };
  const sorts = [['no', 'orderReceived'], ['total', 'orderTotal'], ['lead', 'orderLead']].map(([key, text]) => button(t(text), { class: 'btn btn-secondary', 'aria-pressed': String(key === 'no'), onclick: (event) => {
    for (const x of event.currentTarget.parentElement.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === event.currentTarget));
    draw(key);
    announce(t(text));
  } }));
  reorder = ((move) => (order) => { if (terms.isConnected) move(order); })(reorder);
  draw('no');
  // Three views of the same offers; all are built at once, so a choice made in one is not lost in another.
  const views = [['sellers', 'cpBySeller'], ['lines', 'cpByLine'], ['prices', 'cpMatrix']].map(([key, text]) => button(t(text), { 'data-view': key, onclick: () => { look(key); safeSet('klick-view', key); announce(t(text)); } }));
  const parts = {};
  const look = (key) => { for (const x of views) x.setAttribute('aria-pressed', String(x.dataset.view === key)); for (const [name, node] of Object.entries(parts)) node.hidden = name !== key; };
  parts.sellers = append(h('div', { 'data-part': 'sellers' }), [h('div', { class: 'tabs comparison-sort', role: 'group', 'aria-label': t('sortBy') }, sorts),
    h('div', { class: 'panel scroll-x', role: 'region', tabindex: '0', 'aria-label': t('compareTerms') }, h('table', { class: 'stack', 'aria-label': t('compareTerms') },
      h('thead', null, h('tr', null, [['supplierCol'], ['total', 1], ['leadDays', 1], ['deliveryCost', 1], ['linesOffered', 1], ...(state.deals ? [['tmPayment'], ['tmWarranty']] : []), ['validUntil']].map(([key, num]) => h('th', { scope: 'col', class: num ? 'num' : null }, t(key))))), terms)),
    state.deals && offers.length ? [h('h3', null, t('tmMore')), offers.some(isComplete)
      ? [h('p', { class: 'hint' }, t('tmMoreNotice')), h('div', { class: 'panel scroll-x', role: 'region', tabindex: '0', 'aria-label': t('tmMore') }, h('table', { class: 'stack', 'data-completeness': '', 'aria-label': t('tmMore') },
        h('thead', null, h('tr', null, ['supplierCol', ...COMPLETENESS.map(([key]) => key)].map((key) => h('th', { scope: 'col' }, t(key))))), rest))]
      : h('p', { class: 'hint' }, t('tmMoreNone'))] : '']);
  parts.lines = h('div', null, byLine);
  parts.prices = h('div', null, h('h3', { id: 'prices-h' }, t('pricesByLine')),
    h('div', { class: 'panel scroll-x', role: 'region', 'aria-labelledby': 'prices-h', tabindex: '0' }, prices));
  look(parts[safeGet('klick-view')] ? safeGet('klick-view') : 'sellers');
  return [h('div', { class: 'views', role: 'group', 'aria-label': t('cpViews') }, views), Object.values(parts), analogs ?? ''];
}
// The comparison as a CSV file for a spreadsheet: one row per offer and line, as the buyer sees it (suppliers stay
// numbered, no names or contacts). Russian and Kazakh use ";" and a decimal comma, as their spreadsheets expect.
// A cell that could start a formula gets a leading apostrophe. Built in the browser: nothing is sent anywhere.
function downloadComparison(r, offers, lines, only) {
  const en = state.lang === 'en';
  const sep = en ? ',' : ';';
  const amount = (minor) => {
    if (minor === null || minor === undefined) return '';
    const value = BigInt(minor);
    const abs = value < 0n ? -value : value;
    return `${value < 0n ? '-' : ''}${abs / 100n}${en ? '.' : ','}${String(abs % 100n).padStart(2, '0')}`;
  };
  const cell = (value) => {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  const rows = [[t('supplierCol'), t('lineNoCol'), t('itemName'), t('availability'), t('analog'), t('analogNoteCol'), t('qty'), t('unit'),
    t('unitPrice'), t('lineTotal'), t('itemsTotal'), t('deliveryCost'), t('total'), t('vatIncluded'), t('leadDays'), t('validUntil'), ...(state.deals ? [t('tmPayment'), t('tmWarranty'), ...COMPLETENESS.map(([key]) => t(key)), t('eqTitle'), t('eqDocument')] : []), t('dkOffered'), t('dkDeviation')]];
  for (const o of offers) {
    const common = [amount(o.itemsTotalMinor), o.deliveryMode === 'pickup' ? t('odPickup') : amount(o.deliveryCostMinor),
      amount(o.totalMinor), o.vatIncluded ? t('yes') : t('no'), o.leadDays, dateTimeText(o.validUntil), ...(state.deals ? [paymentText(o), warrantyText(o), ...COMPLETENESS.map(([, text]) => text(o))] : [])];
    for (const [lineNo, line] of lines) {
      const mine = (line.offers ?? []).find((x) => x.supplierNo === o.supplierNo);
      if (!mine || (only && !only.has(`${lineNo}-${o.supplierNo}`))) continue;
      rows.push([t('supplierN', { n: o.supplierNo }), lineNo, line.name, t(`av_${mine.availability}`),
        mine.analog ? t('yes') : t('no'), mine.analog ? mine.analogNote ?? '' : '',
        mine.qty ? (en ? mine.qty : String(mine.qty).replace('.', ',')) : '', unitName(line.unit),
        amount(mine.unitPriceMinor), amount(mine.lineTotalMinor), ...common,
        ...(state.deals ? [mine.analog ? pointsText(r.items.find((x) => x.lineNo === lineNo)?.specs, mine.analogParams) : '', mine.analogDocument ?? ''] : []), offeredGoods(mine), mine.deviation ?? '']);
    }
  }
  const text = '﻿' + rows.map((row) => row.map(cell).join(sep)).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = h('a', { href: url, download: `klick-${r.publicNo}-${t('comparisonFile')}.csv`, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce(t('exportDone'));
}
function selectForm(id, o) {
  const form = h('form', { novalidate: true, class: 'select-form' },
    h('details', null, h('summary', { class: 'btn btn-secondary' }, t('selectOffer')),
      h('p', null, t('selectLead')), h('p', { class: 'hint' }, t('saWhyBuyer')),
      check(t('consent'), h('input', { name: 'consent', required: true })),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('confirmSelect')))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!form.consent.checked) return showErrors(form, [{ name: 'consent', message: t('errConsent') }]);
    submitting(form, async () => {
      try {
        await api('POST', `${base()}/requests/${id}/selection`, { offerId: o.id, consent: true });
      } catch (error) {
        if (error instanceof ApiError && error.body.field === 'contact') {
          showErrors(form, [{ message: t('errContact') }]);
          form.querySelector('.error-summary ul').append(h('li', null, h('a', { href: '#/company' }, t('contactTitle'))));
          return;
        }
        throw error;
      }
      route();
    });
  });
  return form;
}
function selectionPanel(id, s) {
  const supplier = s.supplier ?? {};
  const outcome = h('div', { class: 'actions' });
  const choices = outcomeChoices(s.purchaseOutcome, s.result);
  if (choices.length) {
    for (const value of choices) {
      outcome.append(button(outcomeText('buyer', value), { class: 'btn btn-secondary', onclick: (event) => act(event.target, async () => {
        await api('POST', `${base()}/requests/${id}/selection/outcome`, { outcome: value });
        setFlash(t('outcomeSaved'));
      }) }));
    }
  }
  return h('section', { class: 'panel', 'aria-labelledby': 'sel-h' },
    h('h2', { id: 'sel-h' }, t('selectionTitle')),
    factList(
      h('dt', null, t('company')), h('dd', null, companyName(supplier),
        supplier.verified ? [' ', badge('ok', t('verified'))] : null),
      h('dt', null, t('contactOf')), h('dd', null, contactText(supplier)),
      h('dt', null, t('total')), h('dd', null, money(s.totalMinor)),
      h('dt', null, t('selectedAt')), h('dd', null, dateTimeText(s.selectedAt)),
      s.purchaseOutcome ? [h('dt', null, t('outcomeTitle')), h('dd', null, outcomeText('buyer', s.purchaseOutcome), s.result ? h('div', { class: 'hint' }, resultText(s.result)) : null)] : null),
    !choices.length || !can('buy') ? null : [s.purchaseOutcome ? h('p', { class: 'hint' }, t('tmFix')) : h('h3', null, t('outcomeTitle')), outcome]);
}
// C9 in the interface: the buyer gives a line, or part of its quantity, to one supplier at the price of its offer.
// Allowed while the request is open; an allocation can be cancelled with a reason until the buyer finishes the
// selection (the request closes as supplier_selected and the split is final).
function allocationPanel(id, comparison, data, open) {
  const lines = data?.lines ?? [];
  const all = data?.allocations ?? [];
  const active = all.filter((a) => a.status === 'active');
  const names = new Map(lines.map((line) => [line.lineNo, line]));
  const section = h('section', { class: 'panel', 'aria-labelledby': 'alloc-h' },
    h('h2', { id: 'alloc-h' }, t('allocTitle')),
    open ? h('p', null, t('allocLead')) : null,
    h('table', { class: 'stack' },
      h('thead', null, h('tr', null, ...[t('itemName'), t('allocRequested'), t('allocAllocated'), t('allocRemaining')]
        .map((x, i) => h('th', { scope: 'col', class: i ? 'num' : null }, x)))),
      h('tbody', null, lines.map((line) => h('tr', null,
        h('th', { scope: 'row', 'data-label': t('itemName') }, `${line.lineNo}. ${line.name}`),
        h('td', { 'data-label': t('allocRequested'), class: 'num' }, `${line.requestedQty} ${unitName(line.unit)}`),
        h('td', { 'data-label': t('allocAllocated'), class: 'num' }, `${line.allocatedQty} ${unitName(line.unit)}`),
        h('td', { 'data-label': t('allocRemaining'), class: 'num' }, `${line.remainingQty} ${unitName(line.unit)}`))))));
  if (open) section.append(allocForm(id, comparison, data));
  section.append(h('h3', null, t('allocList')));
  if (!active.length) section.append(h('p', null, t('allocNone')));
  else {
    section.append(h('table', { class: 'stack' },
      h('thead', null, h('tr', null, ...[t('itemName'), t('allocSupplier'), t('qty'), t('unitPrice'), t('lineTotal')]
        .map((x, i) => h('th', { scope: 'col', class: i > 1 ? 'num' : null }, x)), open ? h('td') : null)),
      h('tbody', null, active.map((a) => {
        const line = names.get(a.lineNo);
        return h('tr', null,
          h('th', { scope: 'row', 'data-label': t('itemName') }, `${a.lineNo}. ${line?.name ?? ''}`),
          h('td', { 'data-label': t('allocSupplier') }, t('supplierN', { n: a.supplierNo })),
          h('td', { 'data-label': t('qty'), class: 'num' }, `${a.qty} ${unitName(line?.unit)}`),
          h('td', { 'data-label': t('unitPrice'), class: 'num' }, money(a.unitPriceMinor)),
          h('td', { 'data-label': t('lineTotal'), class: 'num' }, money(a.lineTotalMinor)),
          open ? h('td', null, allocCancelForm(id, a)) : null);
      }))),
    h('p', null, h('strong', null, `${t('total')}: ${money(data.totalMinor)}`)));
  }
  const suppliers = data?.suppliers ?? [];
  if (suppliers.length) {
    section.append(h('h3', null, t('allocSuppliers')), factList(suppliers.map(({ supplierNo, supplier = {} }) => {
      return [h('dt', null, t('supplierN', { n: supplierNo })),
        h('dd', null, companyName(supplier),
          supplier.verified ? [' ', badge('ok', t('verified'))] : null,
          h('div', null, contactText(supplier)))];
    })));
  }
  return section;
}
function allocForm(id, comparison, data) {
  const lines = (data?.lines ?? []).filter((line) => Number(line.remainingQty) > 0);
  if (!lines.length) return noteBox('', t('allocAllDone'));
  const taken = new Map();
  for (const a of data.allocations ?? []) {
    if (a.status === 'active') taken.set(`${a.offerId}:${a.lineNo}`, (taken.get(`${a.offerId}:${a.lineNo}`) ?? 0) + Number(a.qty));
  }
  const byNo = new Map((comparison?.offers ?? []).map((o) => [o.supplierNo, o]));
  const rows = new Map((comparison?.lines ?? []).map((line) => [line.lineNo, line]));
  // Offers that can take the line: active, valid, answering the current revision and priced on that line.
  const choices = (lineNo) => (rows.get(lineNo)?.offers ?? []).flatMap((x) => {
    const o = byNo.get(x.supplierNo);
    if (!o?.id || o.status === 'expired' || o.outdated || x.unitPriceMinor == null) return [];
    const left = Number(x.qty ?? 0) - (taken.get(`${o.id}:${lineNo}`) ?? 0);
    return left > 0 ? [{ id: o.id, no: x.supplierNo, price: x.unitPriceMinor, left }] : [];
  });
  const lineSelect = select('lineNo', lines.map((line) => [String(line.lineNo), `${line.lineNo}. ${line.name}`]), String(lines[0].lineNo));
  const offerSelect = h('select', { name: 'offerId' });
  const qty = input('qty', 'text', '', { inputmode: 'decimal', autocomplete: 'off' });
  const note = h('p', { class: 'hint', 'aria-live': 'polite' });
  let key = null;
  const fill = () => {
    const line = lines.find((x) => String(x.lineNo) === lineSelect.value);
    const options = choices(line.lineNo);
    offerSelect.replaceChildren(...options.map((o) => h('option', { value: o.id },
      `${t('supplierN', { n: o.no })}, ${money(o.price)} / ${unitName(line.unit)}`)));
    offerSelect.disabled = !options.length;
    note.textContent = options.length ? '' : t('allocNoOffers');
    setQty();
  };
  const setQty = () => {
    const line = lines.find((x) => String(x.lineNo) === lineSelect.value);
    const chosen = choices(line.lineNo).find((o) => o.id === offerSelect.value);
    qty.value = chosen ? String(Math.min(Number(line.remainingQty), chosen.left)) : '';
  };
  const form = h('form', { novalidate: true, class: 'alloc-form' },
    h('h3', null, t('allocGive')),
    h('div', { class: 'grid2' }, field(t('allocLineLabel'), lineSelect), field(t('allocSupplier'), offerSelect)),
    note,
    field(t('qty'), qty),
    check(t('allocConsent'), h('input', { name: 'allocConsent', required: true })),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('allocSubmit'))));
  lineSelect.addEventListener('change', fill);
  offerSelect.addEventListener('change', setQty);
  form.addEventListener('input', () => { key = null; });
  form.addEventListener('change', () => { key = null; });
  fill();
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = [];
    if (!offerSelect.value) errors.push({ name: 'offerId', message: t('allocNoOffers') });
    if (!/^\d{1,12}([.,]\d{1,3})?$/.test(qty.value.trim()) || Number(qty.value.trim().replace(',', '.')) <= 0) errors.push({ name: 'qty', message: t('errField') });
    if (!form.allocConsent.checked) errors.push({ name: 'allocConsent', message: t('errConsent') });
    if (errors.length) return showErrors(form, errors);
    // One key per attempt: a retried click repeats the same allocation instead of adding a second one.
    key ??= (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
    submitting(form, async () => {
      await api('POST', `${base()}/requests/${id}/allocations`,
        { offerId: offerSelect.value, lineNo: Number(lineSelect.value), qty: qty.value.trim().replace(',', '.'), consent: true },
        { 'Idempotency-Key': key });
      setFlash(t('allocDone'));
      route();
    });
  });
  return form;
}
function allocCancelForm(id, a) {
  const form = h('form', { novalidate: true },
    field(t('allocCancelReason'), input('cancelReason', 'text', '', { maxlength: '300', autocomplete: 'off' })),
    h('button', { type: 'submit', class: 'btn btn-secondary' }, t('allocCancel')));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (form.cancelReason.value.trim().length < 3) return showErrors(form, [{ name: 'cancelReason', message: t('errReasonShort') }]);
    submitting(form, async () => {
      await api('POST', `${base()}/requests/${id}/allocations/${a.id}/cancel`, { reason: form.cancelReason.value.trim() });
      setFlash(t('allocCancelled'));
      route();
    });
  });
  return h('details', null, h('summary', null, t('allocCancel')), form);
}
function finishPanel(id) {
  const form = h('form', { novalidate: true },
    h('p', null, t('allocFinishLead')), h('p', { class: 'hint' }, t('saWhyBuyer')),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('allocFinishSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitting(form, async () => { await api('POST', `${base()}/requests/${id}/close`, { reason: 'supplier_selected' }); setFlash(t('closed')); route(); });
  });
  return h('section', { class: 'panel', 'aria-labelledby': 'finish-h' }, h('h2', { id: 'finish-h' }, t('allocFinishTitle')), form);
}
function closePanel(id) {
  const form = h('form', { novalidate: true },
    field(t('closeReason'), select('reason', [['not_needed', t('crNotNeeded')], ['no_suitable_offers', t('crNoSuitable')], ['other', t('crOther')]], 'not_needed')),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-danger' }, t('closeSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitting(form, async () => { await api('POST', `${base()}/requests/${id}/close`, { reason: form.reason.value }); setFlash(t('closed')); route(); });
  });
  return h('details', { class: 'panel' }, h('summary', null, t('closeTitle')), form);
}
