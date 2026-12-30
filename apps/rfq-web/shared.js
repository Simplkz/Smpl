// TAP-186: what the pages of requests, offers and reviews have in common. Loaded with them, not with the first page.
import { api, base, can, categoryName, go, route, setFlash, state, submitting } from './app.js';
import { append, field, foldFilter, h, noteBox, required, searchField, select, showErrors, t, tabBar, unfold } from './ui.js';
import { ownReview } from './agreements.js';

export function toMinor(text) {
  const clean = String(text ?? '').replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, part = ''] = clean.split('.');
  return (BigInt(whole) * 100n + BigInt((part + '00').slice(0, 2))).toString();
}
export const fromMinor = (minor) => (minor === null || minor === undefined ? '' : (Number(minor) / 100).toString());
/** datetime-local in Aktobe time (UTC+5, no daylight saving) to ISO and back. */
export const aktobeIso = (local) => (local ? `${local}:00+05:00` : '');
export const aktobeLocal = (iso) => (iso ? new Date(new Date(iso).getTime() + 5 * 3600_000).toISOString().slice(0, 16) : '');
export const aktobeToday = (days = 0) => new Date(Date.now() + 5 * 3600_000 + days * 86400_000).toISOString().slice(0, 10);
// ---------- Buyer: requests ----------
// P1 (TAP-042): filters for the buyer's requests and the supplier's feed. At most 200 rows come at once, so the
// page filters them itself; the choice lives in the address, so Back and a reload keep it.
/** more: [name, label, options, test(row, value), text of no choice]; without a test the page itself uses the choice. sorts: [code, name, compare]. asked: the server has already looked for the words. */
/** Search and order of a list. groups: [code, name, test] - shown above the search with their numbers, empty ones left out. */
export function listFilters(path, items, { groups = [], plain = false, found = 'publicFound', more = [], sorts = [], asked = false } = {}) {
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const q = (params.get('q') ?? '').trim().toLocaleLowerCase();
  const category = params.get('category') ?? '';
  const group = groups.find(([code]) => code === params.get('status'));
  const order = sorts.find(([code]) => code === params.get('sort')), sort = order?.[0] ?? (params.get('sort') === 'due' ? 'due' : 'new');
  const present = [...new Set(items.map((r) => r.categoryCode).filter(Boolean))]
    .map((code) => [code, categoryName(code)]).sort((a, b) => a[1].localeCompare(b[1]));
  const form = h('form', { class: 'panel', role: 'search', 'aria-label': t('filters') },
    searchField(t('listSearch'), 'q', params.get('q') ?? '', { hint: t('listSearchHint'), placeholder: t('listSearchHint') }),
    h('div', { class: 'grid2' },
      present.length > 1 || category ? field(t('category'), select('category', [['', t('allCategories')], ...present], category)) : null,
      plain ? null : field(t('sortBy'), select('sort', [['new', t('sortNew')], ['due', t('sortDue')], ...sorts], sort)),
      more.map(([name, label, options, , none]) => field(label, select(name, [['', none ?? t('tabAll')], ...options], params.get(name) ?? '')))),
    groups.length ? h('input', { type: 'hidden', name: 'status', value: group?.[0] ?? '' }) : null,
    h('div', { class: 'actions' },
      h('button', { type: 'submit', class: 'btn' }, t('applyFilter')),
      params.size ? h('a', { class: 'btn btn-quiet', href: `#${path}` }, t('resetFilter')) : null));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = new URLSearchParams();
    if (form.q.value.trim()) query.set('q', form.q.value.trim());
    for (const name of ['category', 'status', ...more.map(([name]) => name)]) if (form.elements[name]?.value) query.set(name, form.elements[name].value);
    if (form.elements.sort && form.elements.sort.value !== 'new') query.set('sort', form.elements.sort.value);
    go(`#${path}${query.size ? `?${query}` : ''}`);
  });
  foldFilter(form, (category ? 1 : 0) + (sort === 'new' ? 0 : 1) + more.filter(([name]) => params.get(name)).length);
  const shown = items.filter((r) => (!q || asked || r.title.toLocaleLowerCase().includes(q) || String(r.publicNo).toLocaleLowerCase().includes(q))
    && (!category || r.categoryCode === category) && (!group || group[2](r)) && more.every(([name, , , test]) => !test || !params.get(name) || test(r, params.get(name))));
  // What has no deadline, a preparation, stands after what has one.
  const due = (r) => new Date(r.offersDueAt ?? 8.64e15).getTime();
  if (order) shown.sort(order[2]); else if (sort === 'due') shown.sort((a, b) => due(a) - due(b));
  const tab = (code, name, n) => {
    const query = new URLSearchParams(params);
    if (code) query.set('status', code); else query.delete('status');
    return { href: `#${path}${query.size ? `?${query}` : ''}`, text: name, n, current: code === (group?.[0] ?? '') && 'true' };
  };
  const used = groups.map(([code, name, test]) => [code, name, items.filter(test).length]).filter(([code, , n]) => n || code === group?.[0]);
  const tabs = used.length > 1 || group ? tabBar(t('statusLabel'), [tab('', t('tabAll'), items.length), ...used.map((x) => tab(...x))]) : null;
  const count = h('p', { class: 'muted', role: 'status' }, shown.length ? t(found, { n: shown.length }) : t('filterNothing'));
  return { nodes: [tabs, form, count].filter(Boolean), items: shown };
}
/** Field errors for item lines: the control is known directly. */
export function showItemErrors(form, errors) {
  const plain = errors.filter((e) => !e.control);
  showErrors(form, plain);
  if (!plain.length) form.querySelector('.error-summary')?.remove();
  let summary = form.querySelector('.error-summary');
  if (!summary) {
    summary = h('div', { class: 'error-summary', role: 'alert', tabindex: '-1' }, h('h2', null, t('errorsTitle')), h('ul'));
    form.prepend(summary);
  }
  for (const { control, message, label } of errors.filter((e) => e.control)) {
    const errorId = `${control.id}-err`;
    control.setAttribute('aria-invalid', 'true');
    control.setAttribute('aria-describedby', `${control.getAttribute('aria-describedby') ?? ''} ${errorId}`.trim());
    (control.closest('.field, .check')?.querySelector('label') ?? control).after(h('span', { class: 'error-text', id: errorId }, message));
    summary.querySelector('ul').append(h('li', null, h('a', { href: `#${control.id}`, onclick: (event) => { event.preventDefault(); control.focus(); } }, `${label}: ${message}`)));
  }
  unfold(form);
  summary.focus();
}
// The other side may have withdrawn its consent: then the card comes without the contact.
export function contactText({ contact, contactWithdrawn }) {
  if (contactWithdrawn) return t('contactWithdrawn');
  return [contact?.personName, contact?.phone, contact?.email].filter(Boolean).join(', ') || '-';
}
// ---------- Reports and trust (C7) ----------
export const REPORT_CATEGORIES = ['restricted', 'fake', 'personal_data', 'spam', 'fraud', 'contacts', 'rules', 'other'];
const REPORT_TARGETS = { offerId: 'offer', requestId: 'request', supplierOfferId: 'supplier', questionId: 'question', reviewId: 'review' };
// A company reports an offer on its own request (buyer) or a request it can see or answered (supplier). The company
// itself cannot be named: the moderator sees who is behind the target. One open report per target.
export function reportForm(target) {
  const kind = REPORT_TARGETS[Object.keys(target)[0]];
  const form = h('form', { novalidate: true },
    h('p', { class: 'hint' }, t('reportLead')),
    field(t('reportCategory'), select('category', REPORT_CATEGORIES.map((code) => [code, t(`rc_${code}`)]), '', { required: true, placeholder: t('reportChoose') })),
    field(t('reportDetails'), h('textarea', { name: 'details', maxlength: 1000, rows: 3 }), { hint: t('reportDetailsHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('reportSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['category']);
    if ([...form.details.value.trim()].length < 10) errors.push({ name: 'details', message: t('reportDetailsHint') });
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      const result = await api('POST', `${base()}/reports`, { ...target, category: form.category.value, details: form.details.value.trim() });
      setFlash(result?.created === false ? t('reportAlready') : t('reportFiled'));
      route();
    });
  });
  return h('details', { class: 'report' }, h('summary', null, t(`lgReport_${kind}`)), form);
}
// ---------- Reviews of confirmed participants (P1, migration 070) ----------
// Only the sides of a selection or a line allocation write: the buyer about the supplier, the supplier about the
// buyer. One review per request and side; a correction keeps the earlier version. Under three reviews there is no figure.
export function ratingText(rating) {
  return rating.average === null || rating.average === undefined
    ? t('lgRatingFew')
    : t('ratingAverage', { avg: Number(rating.average).toFixed(1).replace('.', state.lang === 'en' ? '.' : ','), n: rating.count });
}
export const loadReviews = (id) => api('GET', `${base()}/reviews/requests/${id}`).catch(() => null);
export async function reviewsPanel(root, id, loaded) {
  const data = await loaded;
  if (!data?.items?.length) return;
  const section = h('section', { class: 'panel', 'aria-labelledby': 'rev-h' }, h('h2', { id: 'rev-h' }, t('reviewTitle')), h('p', { class: 'hint' }, t('reviewLead')));
  for (const item of data.items) {
    const name = item.subjectName;
    const block = h('div', { class: 'review' }, h('h3', null, name));
    if (item.review) {
      append(block, [h('p', null, h('strong', null, t('reviewYours', { n: item.review.rating }))),
        item.review.body ? h('p', null, item.review.body) : null,
        item.review.hidden ? noteBox('warn', t('reviewHidden')) : null,
        ownReview(item, can(item.side === 'buyer' ? 'buy' : 'sell'), reviewFields)]);
    } else if (can(item.side === 'buyer' ? 'buy' : 'sell')) {
      block.append(reviewForm(id, item));
    }
    section.append(block);
  }
  root.append(section);
}
const reviewFields = (v) => [
  field(t('reviewRating'), select('rating', [5, 4, 3, 2, 1].map((n) => [String(n), t(`rate_${n}`)]), v ? String(v.rating) : '', { required: true, placeholder: t('reviewChoose') })),
  field(t('reviewBody'), h('textarea', { name: 'body', maxlength: 1000, rows: 3 }, v?.body ?? ''), { hint: t('reviewBodyHint'), optional: true })];
function reviewForm(id, item) {
  const form = h('form', { novalidate: true },
    reviewFields(null),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('reviewSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['rating']);
    const body = form.body.value.trim();
    if (body && [...body].length < 3) errors.push({ name: 'body', message: t('reviewBodyHint') });
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      await api('POST', `${base()}/reviews/requests/${id}`, { subjectCompanyId: item.subjectCompanyId, rating: Number(form.rating.value), body: body || null });
      setFlash(t('reviewSaved'));
      route();
    });
  });
  return form;
}
