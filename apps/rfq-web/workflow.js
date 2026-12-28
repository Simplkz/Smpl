// TAP-126: one purchase, four steps - the list, the prices, the decision, the report. "Purchases" shows price requests,
// preparations and lists of positions together, and each of them names its next step. Nothing is stored here: the step
// is read from what the server already says about a request or a research.
import {
  api, base, can, categoryName, company, dateText, h, icon, listFilters, loadReference, page, state, t,
} from './app.js';
import { dueBadge, steps } from './cabinet.js';
import { hasResearch, path as researchPath, statusBadge } from './research.js';

const STEPS = ['wfList', 'wfPrices', 'wfChoice', 'wfReport'];
export const stepNames = () => STEPS.map((key) => t(key));

/** Where a price request is: the step, whether it waits for the buyer, and what to do next. */
export function requestStep(r) {
  const at = `#/requests/${r.id}`, offers = r.offerCount ?? 0;
  switch (r.status) {
    case 'draft': return { step: 0, mine: true, next: 'wfFinishList', href: at };
    case 'pending_moderation': return { step: 0, note: 'wfChecking', href: at };
    case 'open': return offers ? { step: 1, mine: true, next: 'wfCompare', href: at } : { step: 1, note: 'wfWaiting', href: at };
    case 'expired': return offers ? { step: 2, mine: true, next: 'wfChoose', href: at } : { step: 1, mine: true, next: 'wfNoPrices', href: at };
    case 'closed': return { step: 4, note: 'wfDone', href: at };
    default: return { step: 0, over: true, note: 'wfCancelled', href: at };
  }
}
/** The same for a preparation: one position (a research) or a list of them (a group). */
export function researchStep(x, group = false) {
  const at = `#/research/${group ? 'groups/' : ''}${x.id}`, priced = group ? x.priced : x.prices;
  if (x.archived) return { step: 0, over: true, note: 'wfArchived', href: at };
  // Prices or needs changed after the version was fixed: the fixed one no longer speaks for the purchase.
  if (x.version && !x.changed) {
    const version = `${at}/v/${x.version}`;
    if (x.versionStatus === 'approved') return { step: 3, mine: true, next: 'wfOpenReport', href: version };
    if (x.versionStatus === 'returned') return { step: 2, mine: true, next: 'wfFix', href: at };
    return { step: 2, mine: true, next: 'wfDecide', href: version };
  }
  if (group && !x.positions) return { step: 0, mine: true, next: 'wfFinishList', href: at };
  return { step: 1, mine: true, next: priced ? 'wfCheckPrices' : 'wfAddPrices', href: at };
}

/** The four steps on the page of a preparation or of its fixed version. */
export const purchaseTrack = (step) => h('div', { class: 'panel track' }, steps(t('trackTitle'), stepNames(), step));

/** The step in words, with a bar that repeats it for the eye. */
function stepBar(step) {
  const now = Math.min(step, STEPS.length - 1);
  return h('div', { class: 'wf-steps' }, h('span', { class: 'wf-bar', 'aria-hidden': 'true' }, STEPS.map((_, i) => h('i', { class: i < step ? 'is-done' : i === step ? 'is-now' : null }))),
    h('span', null, step >= STEPS.length ? t('wfAllDone') : t('wfStep', { n: now + 1, all: STEPS.length, name: t(STEPS[now]) })));
}
function card({ title, kind, badges, facts, at }) {
  return h('li', { class: 'card wf-card' },
    h('div', { class: 'wf-main' }, h('h2', null, h('a', { class: 'stretch', href: at.href }, title)),
      h('ul', { class: 'badges' }, h('li', null, h('span', { class: 'badge' }, t(kind))), badges.filter(Boolean).map((x) => h('li', null, x))),
      h('p', { class: 'meta' }, facts.filter(Boolean).map((x) => h('span', null, x)))),
    h('div', { class: 'wf-side' }, at.over ? null : stepBar(at.step),
      at.next && can('buy') ? h('a', { class: 'btn btn-secondary', href: at.href }, t(at.next), h('span', { class: 'sr-only' }, `: ${title}`)) : at.note ? h('p', { class: 'hint' }, t(at.note)) : null));
}

const when = (value) => (value ? new Date(value).getTime() || 0 : 0);
export async function purchasesPage() {
  const c = company();
  if (!c.isBuyer) return page(t('navPurchases'), h('p', null, t('buyerOnly')));
  const prepares = hasResearch(c);
  const [requests, researches, groups] = await Promise.all([api('GET', `${base()}/requests`), prepares ? api('GET', researchPath()) : { items: [] }, prepares ? api('GET', researchPath('groups')) : { items: [] }, loadReference()]);
  const all = [
    ...requests.items.map((r) => ({ ...r, at: requestStep(r), date: r.updatedAt ?? r.publishedAt ?? r.createdAt, kind: 'wfRequest',
      badges: [r.offerCount ? h('span', { class: 'badge badge-brand' }, t('offersCount', { n: r.offerCount })) : null, r.status === 'open' ? dueBadge(r.offersDueAt) : null],
      facts: [`${t('requestNo')} ${r.publicNo}`, categoryName(r.categoryCode), `${t('items')}: ${r.itemCount}`] })),
    ...researches.items.filter((x) => !x.group).map((x) => ({ ...x, at: researchStep(x), date: x.updatedAt, kind: 'wfPrepare', publicNo: '',
      badges: [x.version ? statusBadge(x.versionStatus) : null], facts: [categoryName(x.categoryCode), t('rsPricesN', { n: x.prices }), dateText(x.updatedAt)] })),
    ...groups.items.map((x) => ({ ...x, at: researchStep(x, true), date: x.updatedAt, kind: 'wfPrepareList', publicNo: '',
      badges: [x.version ? statusBadge(x.versionStatus) : null], facts: [t('rgPriced', { n: x.priced, all: x.positions }), dateText(x.updatedAt)] })),
  ].sort((a, b) => Boolean(a.at.over || a.at.step > 3) - Boolean(b.at.over || b.at.step > 3) || when(b.date) - when(a.date));
  const create = can('buy') ? h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/requests/new' }, icon('plus'), t('wfAsk')),
    prepares ? h('a', { class: 'btn btn-secondary', href: '#/research/new' }, t('wfPrepareAhead')) : null) : null;
  const root = page(t('navPurchases'), create ?? h('p', { class: 'hint' }, t('roleCannot')), h('p', { class: 'muted' }, t('wfLead')));
  if (!all.length) return root.append(h('section', { class: 'panel' }, h('h2', null, t('wfEmptyTitle')), h('p', null, t('wfEmpty'))));
  const over = (x) => Boolean(x.at.over || x.at.step >= STEPS.length);
  const list = listFilters('/purchases', all, { plain: true, groups: [['mine', t('wfTabMine'), (x) => Boolean(x.at.mine)], ['wait', t('wfTabWait'), (x) => !x.at.mine && !over(x)], ['done', t('tabDone'), over]] });
  root.append(...list.nodes, h('ul', { class: 'cards' }, list.items.map(card)));
}
