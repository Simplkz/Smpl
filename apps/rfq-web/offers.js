// TAP-186: the pages of a supplier - the feed, a request with the form of an offer, the offers sent. Loaded when opened.
import { act, api, ApiError, base, can, categoryName, cityName, company, companyName, dateText, dateTimeText, errorText, go, itemsTable, loadReference, money, page, route, setFlash, soon, state, submitting, unitName } from './app.js';
import { append, badge, button, check, emptyBox, factList, field, h, input, noteBox, radios, select, t, box, icon, metric, metricStrip, rowList, split } from './ui.js';
import { checkPanel, draftNote, filesPanel, goodsFields, keepDraft, loadDesk, ownGoods, putLine, putTerms, readGoodsFields, typedLines, typedTerms, versionsPanel, whyBox } from './desk.js';
import { loadContact, offerConsents, questionsPanel, talksPanel } from './agreements.js';
import { analogFields, readAnalog } from './analogs.js';
import { answerFor, answerNote, feedbackPanel, loadOwnPrices, ownPrices, ownTerms } from './answers.js';
import { dueBadge, saveButton } from './cabinet.js';
import { dealPanel, declinePanel, termFacts, termFields } from './deals.js';
import { chatButton } from './dock.js';
import { dropAnswer, purposeNote } from './early.js';
import { strict } from './legal.js';
import { offerFilePanel } from './offerfile.js';
import { loadPlan, planNotice, planSpent } from './plans.js';
import { aktobeLocal, aktobeToday, contactText, fromMinor, listFilters, loadReviews, reportForm, reviewsPanel, showItemErrors, toMinor } from './shared.js';
import { fileList, requestFiles, requirementFacts } from './requirements.js';

// ---------- Supplier ----------
/** `draft`: line entries typed for an earlier revision that the server refused (TAP-089). */
export async function feedItemPage(id, draft = null) {
  // Whoever left the page or switched the company while it loads must not get the draft on another page.
  const left = (node) => draft && (!node.isConnected || draft.companyId !== state.companyId);
  const asked = soon(api('GET', `${base()}/requests/${id}/questions`).catch(() => ({ items: [] })));
  const planned = can('sell') ? soon(loadPlan()) : null, own = can('sell') ? loadOwnPrices(id) : [];
  const [requestResult, offerResult, contact, desk] = await Promise.all([
    api('GET', `${base()}/feed/${id}`).catch((error) => { if (error instanceof ApiError && error.status === 404) return null; throw error; }),
    api('GET', `${base()}/feed/${id}/offer`).catch((error) => { if (error instanceof ApiError && error.status === 404) return null; throw error; }),
    strict() && can('sell') ? loadContact() : null, loadDesk(id), loadReference(),
  ]);
  const r = requestResult?.item ?? requestResult;
  const offer = offerResult?.offer ?? offerResult;
  if (!r && !offer) throw new ApiError(404, {});
  // A closed request is no longer in the feed: its title comes from the supplier's offer list.
  const title = r?.title ?? (await api('GET', `${base()}/offers`).then((x) => x.items.find((o) => o.requestId === id)?.title).catch(() => null));
  if (left(draft?.form)) return;
  const toForm = () => { const title = document.getElementById('offer-form-h'); if (!title) return; title.tabIndex = -1; title.focus({ preventScroll: true }); title.scrollIntoView(); };
  const feedback = offer ? soon(feedbackPanel(id, toForm)) : null, talking = offer && strict() ? soon(talksPanel(id, can('sell'))) : null, reviews = offer ? loadReviews(id) : null;
  const questions = r ? soon(questionsPanel(id, 'supplier', r.status === undefined || r.status === 'open', asked)) : null;
  const top = page(title ?? t('requestNo'), r ? h('p', { class: 'over' }, badge('ok', t('st_open')), dueBadge(r.offersDueAt)) : null, r ? h('p', { class: 'muted' }, [r.publicNo, cityName(r.cityCode), categoryName(r.categoryCode)].join(' · ')) : null,
    h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: r ? '#/feed' : '#/offers' }, icon('back'), t(r ? 'toPublic' : 'navOffers'))));
  const heading = top.querySelector('h1'), frame = split([], []), root = frame.firstChild;
  top.append(frame);
  if (r) {
    const jump = (key, target, main) => button(t(key), { class: main ? 'btn' : 'btn btn-secondary', onclick: () => {
      const title = document.getElementById(target);
      if (!title) return go('#/plan'); // no answers left this month
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      title.scrollIntoView();
    } });
    frame.lastChild.append(box(t('answerTitle'), { sub: t('feedPrivate') }, h('div', { class: 'box-b request-top' },
      can('sell') ? [jump(offer ? 'toUpdate' : 'toAnswer', 'offer-form-h', !offer || offer.outdated), jump('toQuestion', 'questions-h')] : '', saveButton({ ...r, id }) ?? '')), whyBox(desk?.why) ?? '');
  }
  // Not only the lines: the buyer may have changed what the offer was answering to.
  const moved = offer?.outdated ? r?.changesSinceOffer?.terms ?? [] : [], NAMES = { neededBy: 'neededBy', offersDueAt: 'offersDueAt', deliveryMode: 'deliveryMode', paymentTerms: 'paymentTerms', vatRequired: 'vatRequired', description: 'requestDescription', warrantyMonths: 'bwWarranty', documents: 'bwDocs', supplierNeeds: 'bwNeeds', criteria: 'bwCriteria' };
  if (moved.length) root.append(noteBox({ kind: 'warn', 'data-terms-changed': '' }, t('bwTermsChanged', { names: moved.map((x) => t(NAMES[x])).join(', ') })));
  if (r) append(root, [purposeNote(r), r.declined ? declinePanel(id, r, offer) : null]);
  if (offer) {
    const [ask, why] = await feedback.catch(() => []);
    append(root, [ask, myOfferPanel(id, offer), why]);
  }
  if (offer?.outcome === 'selected') {
    const contacts = await api('GET', `${base()}/feed/${id}/offer/contacts`).catch(() => null);
    const buyer = contacts?.buyer ?? contacts?.selection?.buyer ?? null;
    if (buyer) {
      root.append(h('section', { class: 'panel', 'aria-labelledby': 'buyer-h' }, h('h2', { id: 'buyer-h' }, t('buyerContact')),
        factList(
          h('dt', null, t('company')), h('dd', null, companyName(buyer)),
          h('dt', null, t('contactOf')), h('dd', null, contactText(buyer)))));
    }
    // C9: the buyer gave this supplier some lines only; it sees just its own lines.
    if (contacts?.partial) {
      const names = new Map([...(r?.items ?? []), ...(contacts.allocations ?? []).filter((a) => a.name)].map((x) => [x.lineNo, x]));
      root.append(h('section', { class: 'panel', 'aria-labelledby': 'mine-h' }, h('h2', { id: 'mine-h' }, t('allocMine')),
        h('table', { class: 'stack' },
          h('thead', null, h('tr', null, ...[t('itemName'), t('qty'), t('unitPrice'), t('lineTotal')].map((x, i) => h('th', { scope: 'col', class: i ? 'num' : null }, x)))),
          h('tbody', null, (contacts.allocations ?? []).map((a) => h('tr', null,
            h('th', { scope: 'row', 'data-label': t('itemName') }, `${a.lineNo}. ${names.get(a.lineNo)?.name ?? ''}`),
            h('td', { 'data-label': t('qty'), class: 'num' }, `${a.qty} ${names.get(a.lineNo)?.unit ? unitName(names.get(a.lineNo).unit) : ''}`.trim()),
            h('td', { 'data-label': t('unitPrice'), class: 'num' }, money(a.unitPriceMinor)),
            h('td', { 'data-label': t('lineTotal'), class: 'num' }, money(a.lineTotalMinor)))))),
        h('p', null, h('strong', null, `${t('total')}: ${money(contacts.totalMinor)}`))));
    }
  }
  if (offer?.outcome === 'selected' && !strict()) append(root, [await dealPanel(id)]);
  if (talking) append(root, [await talking]);
  if (offer) await reviewsPanel(root, id, reviews);
  if (!r) {
    root.append(noteBox('', t('requestUnavailable')));
    return;
  }
  root.append(
    box(t('pfNeed'), { sub: r.description || null }, itemsTable(r.items ?? [])),
    box(t('pfTerms'), {}, h('div', { class: 'box-b' }, factList(
      h('dt', null, t('requestNo')), h('dd', null, r.publicNo),
      h('dt', null, t('category')), h('dd', null, categoryName(r.categoryCode)),
      h('dt', null, t('city')), h('dd', null, cityName(r.cityCode)),
      h('dt', null, t('neededBy')), h('dd', null, dateText(r.neededBy)),
      h('dt', null, t('offersDueAt')), h('dd', null, dateTimeText(r.offersDueAt)),
      h('dt', null, t('deliveryMode')), h('dd', null, t({ to_buyer: 'dmToBuyer', pickup: 'dmPickup', any: 'dmAny' }[r.deliveryMode] ?? 'dmAny')),
      h('dt', null, t('paymentTerms')), h('dd', null, t({ prepay: 'ptPrepay', postpay: 'ptPostpay', on_delivery: 'ptOnDelivery', any: 'ptAny' }[r.paymentTerms] ?? 'ptAny')),
      h('dt', null, t('vatRequired')), h('dd', null, r.vatRequired ? t('yes') : t('no')),
      r.budgetMinor ? [h('dt', null, t('budget')), h('dd', null, money(r.budgetMinor))] : null,
      requirementFacts(r)))));
  append(root, [requestFiles({ ...r, id })]);
  const plan = offer ? null : await planned, before = await own;
  if (left(heading)) return;
  append(root, [planNotice(plan), planSpent(plan) ? null : can('sell') ? offerForm(id, r, offer, contact, draft, before, desk) : h('p', { class: 'hint' }, t('roleCannot')), r.declined ? null : declinePanel(id, r, offer)]);
  append(root, [await questions]);
  if (can('act')) root.append(h('div', { class: 'panel' }, reportForm({ requestId: id })));
}
function myOfferPanel(id, offer) {
  const status = offer.outcome ? t(`oc_${offer.outcome}`) : t(`of_${offer.status}`);
  const actions = h('div', { class: 'actions' });
  if (offer.status === 'active' && can('sell')) actions.append(chatButton({ requestId: id }, 'msgToBuyer'));
  if (offer.status === 'active' && !offer.outcome && can('sell')) {
    actions.append(button(t('withdraw'), { class: 'btn btn-danger', onclick: (event) => {
      if (!confirm(t('withdrawConfirm'))) return;
      act(event.target, async () => { await api('POST', `${base()}/feed/${id}/offer/withdraw`); setFlash(t('withdrawn')); });
    } }));
  }
  return h('section', { class: 'panel', 'aria-labelledby': 'my-offer-h' },
    h('h2', { id: 'my-offer-h' }, t('offerFormTitle')),
    factList(
      h('dt', null, t('myOfferStatus')), h('dd', null, badge(offer.outcome === 'selected' ? 'ok' : '', status)),
      h('dt', null, t('total')), h('dd', null, money(offer.totalMinor)),
      h('dt', null, t('leadDays')), h('dd', null, t('leadDaysShort', { n: offer.leadDays })),
      h('dt', null, t('validUntil')), h('dd', null, dateTimeText(offer.validUntil)),
      termFacts(offer), offer.files?.length ? [h('dt', null, t('gaFiles')), h('dd', null, fileList(offer.files, `${base()}/requests/${id}/offer-files`))] : null),
    offer.outdated && offer.status === 'active' && !offer.outcome ? noteBox('warn', t('outdatedMine')) : null,
    actions, versionsPanel(id, offer));
}
/**
 * What changed between two revisions, and `same`: the new number of every untouched line with its old number. A line is
 * untouched when its description, unit and quantity are; a line that only moved to another number still is.
 */
function offerRevisionChanges(before, after) {
  const alike = (a, b) => ['name', 'unit', 'brand', 'model', 'specs', 'analogsAllowed'].every((key) => a[key] === b[key]);
  const old = new Map(before.map((item) => [item.lineNo, item]));
  const same = new Map();
  const keep = (item, prior) => {
    if (!prior || !alike(item, prior) || item.qty !== prior.qty) return;
    same.set(item.lineNo, prior.lineNo);
    old.delete(prior.lineNo);
  };
  for (const item of after) keep(item, old.get(item.lineNo));
  for (const item of after) if (!same.has(item.lineNo)) keep(item, [...old.values()].find((x) => alike(item, x) && item.qty === x.qty));
  const changes = [];
  for (const item of after) {
    if (same.has(item.lineNo)) continue;
    // The same name is the same goods, wherever the line stands now; other goods under the old number replace the line.
    const named = [...old.values()].filter((x) => x.name === item.name);
    const there = old.get(item.lineNo);
    const prior = named.find((x) => x.lineNo === item.lineNo) ?? named[0] ?? (there && after.some((x) => !same.has(x.lineNo) && x.name === there.name) ? undefined : there);
    old.delete(prior?.lineNo);
    if (!prior) changes.push({ ...item, kind: 'added' });
    else if (!alike(item, prior)) changes.push({ ...item, kind: 'changed' });
    else changes.push({ ...item, kind: 'quantity', beforeQty: prior.qty, afterQty: item.qty });
  }
  return { same, changes: changes.concat([...old.values()].map((item) => ({ ...item, kind: 'removed' }))) };
}
function offerForm(id, r, offer, contact, draft, before, desk) {
  const { companyId } = state;
  const legal = strict() ? offerConsents(id, contact) : null;
  // Prices typed on the page of the link, before there was an account (TAP-133).
  const kept_ = !draft && desk?.draft && Array.isArray(desk.draft.body?.items) ? desk.draft : null, own = new Map((desk?.goods ?? []).map((g) => [g.lineNo, g.items]));
  const typedBefore = !offer && !draft && !kept_ ? answerFor(id, r.revision) : null;
  const prior = new Map((offer?.items ?? typedBefore?.items ?? []).map((x) => [x.lineNo, x]));
  const revision = offer?.outdated && r.changesSinceOffer?.revision === offer.requestRevision ? r.changesSinceOffer : null;
  const savedChanges = new Map((revision?.items ?? []).map((x) => [x.lineNo, x]));
  const reopened = draft && draft.request.revision < r.revision;
  const compared = reopened ? offerRevisionChanges(draft.request.items, r.items) : null;
  // By line number; a removed line may share its number with a new one, so it is kept apart.
  const changes = compared ? new Map(compared.changes.filter((x) => x.kind !== 'removed').map((x) => [x.lineNo, x])) : savedChanges;
  const typed = new Map((draft?.items ?? []).map((x) => [x.lineNo, x]));
  // Draft recovery only carries line entries. General terms start fresh on the revised request.
  const start = !reopened && offer ? { deliveryMode: offer.deliveryMode, deliveryCost: fromMinor(offer.deliveryCostMinor), leadDays: offer.leadDays,
    validUntil: aktobeLocal(offer.validUntil).slice(0, 10), vatIncluded: offer.vatIncluded, comment: offer.comment,
    paymentTerms: offer.paymentTerms, prepayPercent: offer.prepayPercent, paymentDays: offer.paymentDays, warrantyMonths: offer.warrantyMonths,
    kit: offer.kit, returnDays: offer.returnDays, documents: offer.documents } : null;
  // Fields that lose their value because the buyer changed what they were about: empty, marked and listed above the form.
  const refill = [];
  const again = (label, control, group) => {
    const node = field(label, control, { hint: t('refillField') });
    node.classList.add('refill');
    refill.push({ control, label, group, hint: node.querySelector('.hint') });
    return node;
  };
  const lines = (r.items ?? []).map((item) => {
    const change = changes.get(item.lineNo);
    const savedChange = savedChanges.get(item.lineNo);
    const kept = compared ? typed.get(compared.same.get(item.lineNo)) : null;
    const p = compared ? kept : savedChange?.kind === 'changed' || savedChange?.kind === 'added' || (offer?.outdated && !revision) ? null : prior.get(item.lineNo);
    const group = `${item.lineNo}. ${item.name}`;
    const put = (label, control) => (compared && !kept ? again(label, control, group) : field(label, control));
    // A revision without parts of the order had no such field: then the whole quantity was offered.
    const qty = compared ? kept && (kept.qty ?? item.qty) : savedChange?.kind === 'quantity' && p?.qty &&
      (Number(p.qty) === Number(savedChange.beforeQty) || Number(p.qty) > Number(item.qty)) ? item.qty : p?.qty ?? item.qty;
    const block = h('fieldset', { class: 'item-block', 'data-line': item.lineNo, 'data-revision-change': change?.kind },
      h('legend', null, `${item.lineNo}. ${item.name} - ${item.qty} ${unitName(item.unit)}`),
      change ? h('p', { class: 'hint' }, change.kind === 'quantity'
        ? t('revisionQuantity', { before: change.beforeQty, after: change.afterQty })
        : t(change.kind === 'added' ? 'revisionAdded' : 'revisionChanged')) : null,
      h('div', { class: 'grid2' },
        put(t('availability'), select('availability', [['in_stock', t('av_in_stock')], ['to_order', t('av_to_order')], ['unavailable', t('av_unavailable')]],
          p?.availability ?? (compared ? '' : 'in_stock'), { placeholder: compared && !kept ? t('refillChoose') : null })),
        put(`${t('priceTenge')} (${unitName(item.unit)})`, input('price', 'text', kept ? kept.price : fromMinor(p?.unitPriceMinor), { inputmode: 'decimal', maxlength: 16 }))),
      r.partialAllowed ? put(t('offeredQty'), input('qty', 'text', qty, { inputmode: 'decimal', maxlength: 20 })) : null,
      item.analogsAllowed ? [check(t('analog'), h('input', { name: 'analog', checked: p?.analog })),
        field(t('analogNote'), input('analogNote', 'text', p?.analogNote, { maxlength: 300 })), analogFields(item, p)] : null,
      goodsFields(item, p),
      h('p', { class: 'line-total', hidden: true }));
    block.querySelector('.grid2').after(ownGoods(item, block, own.get(item.lineNo), () => form.dispatchEvent(new Event('change'))) ?? '');
    return block;
  });
  // An offer has to live at least until the offers close, so the buyer can compare.
  const dueDay = aktobeLocal(r.offersDueAt).slice(0, 10);
  const validDefault = [aktobeToday(10), aktobeLocal(new Date(new Date(r.offersDueAt).getTime() + 5 * 86400_000).toISOString()).slice(0, 10)].sort().at(-1);
  // What the buyer fixed in the request is not offered as a choice: the server would refuse the other one.
  const ways = [['delivery', t('odDelivery')], ['pickup', t('odPickup')]].filter(([way]) => !(r.deliveryMode === 'to_buyer' && way === 'pickup') && !(r.deliveryMode === 'pickup' && way === 'delivery'));
  const way = ways.some(([x]) => x === start?.deliveryMode) ? start.deliveryMode : ways[0][0];
  const sum = factList();
  const removed = compared ? compared.changes.filter((x) => x.kind === 'removed') : [...changes.values()].filter((x) => x.kind === 'removed');
  // After a refusal the supplier gives delivery and the lead time anew: our usual figures must not pass for theirs.
  const redo = (label, control) => (reopened ? again(label, Object.assign(control, { value: '' }), t('secTerms')) : field(label, control));
  const list = h('ul');
  const todo = noteBox({ kind: 'warn', 'data-refill': '' }, h('strong', null, t('refillTitle')), list);
  const terms = termFields(r, start, reopened ? draft.terms : null, again);
  // One line is quicker to type than to download.
  const fromFile = lines.length > 1 ? offerFilePanel(r, lines, () => form.dispatchEvent(new Event('change'))) : null;
  const files = filesPanel(id, desk, draft ? draft.files : Array.isArray(kept_?.body.files) ? kept_.body.files : offer ? (offer.files ?? []).map((f) => f.id) : null, () => form.dispatchEvent(new Event('change')));
  const form = h('form', { novalidate: true },
    kept_ ? draftNote(id, kept_, r.items) : null,
    reopened ? noteBox({ kind: 'ok', role: 'status' }, t('offerRevisionOpened')) : null,
    todo, answerNote(typedBefore),
    h('p', { class: 'hint' }, t(state.invites && r.invited ? 'ivOfferLead' : 'offerLead')),
    removed.length ? noteBox('warn revision-removed', h('strong', null, t('revisionRemoved')),
      h('ul', null, removed.map((x) => h('li', null, `${x.lineNo}. ${x.name}`)))) : null,
    (revision || reopened) && !changes.size && !removed.length ? noteBox('', t('revisionTermsOnly')) : null,
    fromFile?.node,
    ownPrices(before, lines, () => form.dispatchEvent(new Event('change'))),
    lines,
    h('fieldset', null, h('legend', null, t('secTerms')),
      radios(t('offerDelivery'), 'deliveryMode', ways, way),
      h('div', { class: 'grid2' },
        redo(t('deliveryCostTenge'), input('deliveryCost', 'text', start?.deliveryCost ?? (typedBefore?.deliveryCost || '0'), { inputmode: 'decimal', maxlength: 16 })),
        redo(t('leadDays'),
          input('leadDays', 'number', start?.leadDays ?? (typedBefore?.leadDays || 3), { min: 0, max: 365, inputmode: 'numeric' }))),
      terms?.node,
      field(t('validUntil'), input('validUntil', 'date', start ? start.validUntil : validDefault, { min: dueDay, max: aktobeToday(90) })),
      check(t('vatIncluded'), h('input', { name: 'vatIncluded', checked: r.vatRequired || (start?.vatIncluded ?? true), disabled: r.vatRequired })),
      r.vatRequired ? h('p', { class: 'hint' }, t('vatMust')) : null,
      field(t('comment'), h('textarea', { name: 'comment', maxlength: 1000 }, start?.comment ?? ''), { optional: true, hint: t('descriptionHint') })),
    files.node,
    h('section', { class: 'offer-sum', 'aria-labelledby': 'offer-sum-h' }, h('h3', { id: 'offer-sum-h' }, t('offerSum')), sum),
    h('div', { 'data-check-place': '' }), legal?.node,
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, offer && offer.status === 'active' ? t('updateOffer') : t('sendOffer'))));
  const looked = checkPanel(r, lines, form, files);
  form.querySelector('[data-check-place]').replaceWith(looked.node);
  if (kept_) {
    for (const block of lines) {
      const lineNo = Number(block.dataset.line), was = kept_.changed.includes(lineNo) ? null : kept_.body.items.find((y) => y?.lineNo === lineNo);
      if (was) putLine(block, was);
    }
    // The terms belong to the revision they were typed for, as after a refusal.
    if (kept_.revision === r.revision && kept_.body.terms) putTerms(form, kept_.body.terms);
  }
  const keeper = keepDraft(id, r.revision, () => ({ items: typedLines(lines), terms: typedTerms(form, terms), files: files.ids() }));
  form.lastChild.after(keeper.said);
  // The sum as the server will count it: price by quantity, rounded to a tiyn line by line.
  const count = () => {
    let goods = 0n;
    let priced = 0;
    for (const block of lines) {
      const get = (name) => block.querySelector(`[name="${name}"]`);
      const off = get('availability').value === 'unavailable';
      for (const name of ['price', 'qty', 'analog', 'analogNote']) {
        const holder = get(name)?.closest('.field, .check');
        if (holder) holder.hidden = off || (name === 'analogNote' && !get('analog').checked);
      }
      for (const extra of block.querySelectorAll('[data-goods], [data-own-goods]')) extra.hidden = off;
      const points = block.querySelector('[data-analog]');
      if (points) points.hidden = off || !get('analog').checked;
      const item = r.items.find((x) => x.lineNo === Number(block.dataset.line));
      const price = toMinor(get('price').value);
      const [whole, part = ''] = String(get('qty')?.value ?? item.qty).trim().replace(',', '.').split('.');
      const ok = !off && price !== null && /^\d{1,12}$/.test(whole) && /^\d{0,3}$/.test(part);
      const total = ok ? (BigInt(price) * BigInt(whole + part.padEnd(3, '0')) + 500n) / 1000n : 0n;
      if (ok) { goods += total; priced += 1; }
      const out = block.querySelector('.line-total');
      out.hidden = !ok;
      out.textContent = ok ? `${t('lineTotal')}: ${money(total)}` : '';
    }
    const pickup = form.elements.deliveryMode.value === 'pickup';
    form.deliveryCost.closest('.field').hidden = pickup;
    const delivery = pickup ? '0' : toMinor(form.deliveryCost.value || '0') ?? '0';
    sum.replaceChildren(h('dt', null, t('linesPriced')), h('dd', null, t('linesOf', { n: priced, all: lines.length })),
      h('dt', null, t('itemsTotal')), h('dd', null, money(goods)),
      h('dt', null, t('deliveryCost')), h('dd', null, pickup ? t('odPickup') : money(delivery)),
      h('dt', null, t('total')), h('dd', null, h('strong', null, money(goods + BigInt(delivery)))));
    looked.draw();
  };
  if (!offer && !reopened) form.querySelector('[name=deliveryMode]').closest('fieldset').before(ownTerms(id, form, () => form.dispatchEvent(new Event('change'))));
  form.addEventListener('input', count);
  form.addEventListener('change', count);
  count();
  for (const kind of ['input', 'change']) form.addEventListener(kind, keeper.soon);
  // The list shows what is still empty; a field not needed any more (no goods, pickup) leaves it too.
  const missing = () => refill.filter(({ control }) => !control.value.trim() && !control.closest('.field').hidden);
  const showMissing = () => {
    const left = missing();
    for (const { control, hint } of refill) {
      const empty = left.some((x) => x.control === control);
      control.closest('.field').classList.toggle('refill', empty);
      // Hidden without moving the fields below; a screen reader no longer hears it either.
      hint.style.visibility = empty ? '' : 'hidden';
      const others = (control.getAttribute('aria-describedby') ?? '').split(' ').filter((x) => x && x !== hint.id);
      control.setAttribute('aria-describedby', [...others, ...(empty ? [hint.id] : [])].join(' '));
    }
    const link = ({ control, label }, i) => [i ? ', ' : '', h('a', { href: `#${control.id}`, onclick: (event) => { event.preventDefault(); control.focus(); } }, label)];
    list.replaceChildren(...[...new Set(left.map((x) => x.group))].map((group) => h('li', null, `${group}: `, left.filter((x) => x.group === group).map(link))));
    todo.hidden = !left.length;
  };
  form.addEventListener('change', showMissing);
  showMissing();
  let stale = false;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (stale) return;
    const errors = [];
    const left = fromFile?.waiting();
    if (left) errors.push(left);
    const sending = files.waiting();
    if (sending) errors.push(sending);
    const items = lines.map((block) => {
      const lineNo = Number(block.dataset.line);
      const get = (name) => block.querySelector(`[name="${name}"]`);
      const availability = get('availability').value;
      const item = { lineNo, availability };
      if (availability !== 'unavailable') {
        const price = toMinor(get('price').value);
        if (price === null) errors.push({ control: get('price'), message: t('errField'), label: `${lineNo}, ${t('priceTenge')}` });
        item.unitPriceMinor = price;
        if (get('qty')) item.qty = get('qty').value.trim().replace(',', '.');
        if (get('analog')?.checked) {
          item.analog = true;
          item.analogNote = get('analogNote').value.trim();
          if (!item.analogNote) errors.push({ control: get('analogNote'), message: t('errRequired'), label: `${lineNo}, ${t('analogNote')}` });
          Object.assign(item, readAnalog(block, errors, lineNo));
        }
        Object.assign(item, readGoodsFields(block));
      }
      return item;
    });
    const deliveryCost = form.deliveryMode.value === 'pickup' ? '0' : toMinor(form.deliveryCost.value || '0');
    if (deliveryCost === null) errors.push({ control: form.deliveryCost, message: t('errField'), label: t('deliveryCostTenge') });
    if (!form.validUntil.value) errors.push({ control: form.validUntil, message: t('errRequired'), label: t('validUntil') });
    // An empty lead time would be sent as 0 days and an empty delivery cost as free delivery.
    for (const { control, label, group } of missing()) if (!errors.some((x) => x.control === control)) errors.push({ control, message: t('errRequired'), label: `${group}, ${label}` });
    const named = terms?.body(errors);
    if (legal) errors.push(...legal.errors(form));
    if (errors.length) return showItemErrors(form, errors);
    const body = { ...legal?.body(), ...named, requestRevision: r.revision, deliveryMode: form.deliveryMode.value, deliveryCostMinor: deliveryCost, leadDays: Number(form.leadDays.value),
      vatIncluded: form.vatIncluded.checked, validUntil: `${form.validUntil.value}T23:59:00+05:00`, items };
    if (form.comment.value.trim()) body.comment = form.comment.value.trim();
    if (files.ids().length) body.files = files.ids();
    const send = () => api('PUT', `${base()}/feed/${id}/offer`, body);
    submitting(form, async () => {
      await keeper.stop();
      try {
        await (legal ? legal.send(send) : send());
      } catch (error) {
        if (!(error instanceof ApiError) || error.body.message !== 'REQUEST_REVISION_CHANGED') { keeper.again(); throw error; }
        stale = true;
        form.querySelector('button[type=submit]').remove();
        const reload = button(t('offerRevisionReload'), { onclick: async () => {
          reload.disabled = true;
          reload.parentElement.parentElement.querySelector('.error-text')?.remove();
          const typedNow = typedLines(lines);
          try {
            await feedItemPage(id, { request: r, items: typedNow, terms: terms?.typed(), files: files.ids(), form, companyId });
            const title = document.getElementById('offer-form-h');
            if (title) {
              title.tabIndex = -1;
              title.focus();
            }
          } catch (error) {
            notice.append(h('p', { class: 'error-text', role: 'alert' }, errorText(error)));
            reload.disabled = false;
          }
        } });
        const notice = noteBox({ kind: 'warn', 'data-offer-revision-conflict': '' },
          h('p', { role: 'alert' }, t('offerRevisionConflict')), h('div', { class: 'actions' }, reload));
        form.prepend(notice);
        reload.focus();
        return;
      }
      if (typedBefore) dropAnswer();
      setFlash(t('offerSent'));
      route();
    });
  });
  return h('section', { 'aria-labelledby': 'offer-form-h' }, h('h2', { id: 'offer-form-h' }, offer ? t('updateOffer') : t('sendOffer')), h('div', { class: 'panel' }, form));
}
/** Where an offer is now. The states are the server's own: its status, the outcome, the deadline of the request, a question that waits. */
const live = (o) => o.status === 'active' && !o.outcome;
const GROUPS = [['draft', 'tl_draft', (o) => o.draft], ['update', 'tabUpdate', (o) => live(o) && o.outdated], ['asks', 'moAsks', (o) => live(o) && o.asks], ['wait', 'tabWait', (o) => live(o) && !o.outdated], ['selected', 'oc_selected', (o) => o.outcome === 'selected' && !o.done],
  ['lost', 'moLost', (o) => o.outcome === 'other_selected'], ['expired', 'of_expired', (o) => o.status === 'expired' && !o.outcome], ['done', 'tl_done', (o) => o.done], ['archive', 'moArchive', (o) => !o.draft && !live(o) && !['selected', 'other_selected'].includes(o.outcome) && o.status !== 'expired']];
function offerState(o) {
  if (o.draft) return [badge(o.open ? 'warn' : '', t(o.open ? 'fwDraft' : 'moLate')), o.old && o.open ? badge('warn', t('nk_revised')) : null];
  const name = o.done ? 'tl_done' : o.outcome ? `oc_${o.outcome}` : live(o) && o.requestStatus !== 'open' ? 'tabWait' : `of_${o.status}`;
  return [badge(o.outcome === 'selected' || (live(o) && !o.outdated) ? 'ok' : '', t(name)), live(o) && o.outdated ? badge('warn', t('nk_revised')) : null, live(o) && o.asks ? badge('warn', t('moAsks')) : null];
}
export async function myOffersPage() {
  if (!company().isSupplier) return page(t('offersListTitle'), h('p', null, t('supplierOnly')));
  const [{ items: sent }, drafts] = await Promise.all([api('GET', `${base()}/offers`), can('sell') ? api('GET', `${base()}/offer-drafts`).then((x) => x.items) : [], loadReference()]);
  const items = [...drafts.map((x) => ({ ...x, draft: true })), ...sent], n = (test) => String(sent.filter(test).length);
  const root = page(t('offersListTitle'), h('p', { class: 'muted' }, t('offersLead')), h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/feed' }, t('offersFind'))), sent.length ? metricStrip(t('offersListTitle'), [metric(t('offersAll'), String(sent.length), null, { plain: true }),
    metric(t('offersWait'), n((o) => live(o) && !o.outdated), null, { plain: true }), metric(t('tabUpdate'), n((o) => live(o) && o.outdated), null, { plain: true }), metric(t('hmChosen'), n((o) => o.outcome === 'selected'), null, { plain: true })]) : null);
  if (!items.length) return root.append(emptyBox(t('noMyOffers')));
  const filtered = listFilters('/offers', items, { plain: true, groups: GROUPS.map(([code, key, test]) => [code, t(key), test]) });
  root.append(...filtered.nodes);
  if (!filtered.items.length) return;
  const about = (o) => h('span', { class: 'sr-only' }, `: ${o.publicNo}`), way = (o, key) => h('a', { class: 'btn btn-secondary btn-sm', href: `#/feed/${o.requestId}` }, t(key), about(o));
  const action = (o) => (!can('sell') || (o.draft && !o.open) ? null : o.draft ? way(o, 'fwGoOn') : live(o) && o.outdated ? way(o, 'td_outdatedGo') : live(o) && o.asks ? way(o, 'td_questionGo') : null) ?? h('span', { class: 'btn btn-secondary btn-sm', 'aria-hidden': 'true' }, t('pfOpen'));
  root.append(rowList([t('wfColName'), t('hmSum'), t('leadDays'), t('wfColState'), t('validUntil')], filtered.items.map((o) => [o.draft && !o.open ? o.title : h('a', { class: 'stretch', href: `#/feed/${o.requestId}` }, o.title), o.publicNo,
    o.draft ? ['-', '-', offerState(o), t('moSaved', { date: dateText(o.savedAt) })] : [h('strong', null, money(o.totalMinor)), t('leadDaysShort', { n: o.leadDays }), offerState(o), dateText(o.validUntil)], o.draft && !o.open ? '' : action(o)])));
}
