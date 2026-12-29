// TAP-126, TAP-151, TAP-176: one purchase, six stages - the need, the market, the offers, the decision, the approval, the report. "Purchases" shows price requests,
// preparations and lists of positions together, and each of them names its next step. Nothing is stored here: the step
// is read from what the server already says about a request or a research.
import {
  api, base, can, categoryName, company, dateText, field, go, h, listFilters, loadReference, page, seen, t,
} from './app.js';
import { dueBadge, steps } from './cabinet.js';
import { versionHref, waitingForMe } from './approvals.js';
import { loadDecisions } from './decision.js';
import { heroPanel } from './legal.js';
import { hasResearch, path as researchPath, statusBadge } from './preparation.js';

const STEPS = ['wfList', 'wfMarket', 'wfPrices', 'wfChoice', 'wfApprove', 'wfReport'];
export const stepNames = () => STEPS.map((key) => t(key));

/** Where a price request is: the step, whether it waits for the buyer, and what to do next. */
export function requestStep(r, decision) {
  const at = `#/requests/${r.id}`, offers = r.offerCount ?? 0;
  if (decision && ['open', 'expired'].includes(r.status)) {
    if (decision.status === 'approved') return { step: 5, mine: true, next: 'wfOpenReport', href: `${at}/report` };
    if (decision.status === 'returned') return { step: 3, mine: true, next: 'wfFix', href: `${at}/decision` };
    return { step: 4, href: `${at}/report`, ...(can('members') ? { mine: true, next: 'wfDecide' } : { note: 'wfOnReview' }) };
  }
  switch (r.status) {
    case 'draft': return { step: 0, mine: true, next: 'wfFinishList', href: at };
    case 'pending_moderation': return { step: 0, note: 'wfChecking', href: at };
    case 'open': return offers ? { step: 2, mine: true, next: 'wfCompare', href: at } : { step: 2, note: 'wfWaiting', href: at };
    case 'expired': return offers ? { step: 3, mine: true, next: 'wfChoose', href: `${at}/decision` } : { step: 2, mine: true, next: 'wfNoPrices', href: at };
    // K-08: the list and the answers go into a new purchase, prices and dates do not.
    case 'closed': return { step: STEPS.length, note: 'wfDone', href: at, again: `${at}/repeat` };
    default: return { step: 0, over: true, note: 'wfCancelled', href: at, again: `${at}/repeat` };
  }
}
/** The same for a preparation: one position (a research) or a list of them (a group). */
export function researchStep(x, group = false) {
  const at = `#/research/${group ? 'groups/' : ''}${x.id}`, priced = group ? x.priced : x.prices;
  if (x.archived) return { step: 0, over: true, note: 'wfArchived', href: at };
  // Prices or needs changed after the version was fixed: the fixed one no longer speaks for the purchase.
  if (x.version && !x.changed) {
    const version = `${at}/v/${x.version}`;
    if (x.versionStatus === 'approved') return { step: 5, mine: true, next: 'wfOpenReport', href: version };
    if (x.versionStatus === 'returned') return { step: 3, mine: true, next: 'wfFix', href: at };
    return { step: 4, mine: true, next: 'wfDecide', href: version };
  }
  if (group && !x.positions) return { step: 0, mine: true, next: 'wfFinishList', href: at };
  return { step: 1, mine: true, next: priced ? 'wfCheckPrices' : 'wfAddPrices', href: at };
}

/** Where a saved decision or a fixed version stands: sent back, waiting for approval, approved. */
export const verdictStep = (status) => ({ returned: 3, approved: 5 })[status] ?? 4;
/** The stages on the page of a preparation, of its fixed version, of a decision; ways: the addresses of the stages that can be opened. */
export const purchaseTrack = (step, ways) => h('div', { class: 'panel track' }, steps(t('trackTitle'), stepNames(), step, ways));
/** Where the stages of a price request are. The market was studied only when the request came from a preparation: nothing else is called done. */
export function stageWays(id, { answered, decided, from } = {}) {
  const at = `#/requests/${id}`;
  return { open: { 0: `${at}?stage=need`, ...(from ? { 1: versionHref(from) } : {}), 2: at, ...(answered ? { 3: `${at}/decision` } : {}), ...(decided ? { 4: `${at}/report`, 5: `${at}/report` } : {}) }, skipped: from ? [] : [1] };
}
export const linkOf = (links, id) => links.find((x) => x.requestId === id);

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
      at.next && can('buy') ? h('a', { class: 'btn btn-secondary', href: at.href }, t(at.next), h('span', { class: 'sr-only' }, `: ${title}`)) : at.note ? h('p', { class: 'hint' }, t(at.note)) : null,
      at.again && can('buy') ? h('a', { class: 'btn btn-secondary', href: at.again }, t('repeatRequest'), h('span', { class: 'sr-only' }, `: ${title}`)) : null));
}

// ---------- One purchase out of a preparation and its request (TAP-127) ----------
export const loadLinks = () => (hasResearch(company()) ? api('GET', researchPath('links')).then((x) => x.items, () => []) : Promise.resolve([]));
const alive = (link) => link.status !== 'cancelled';
/** On a request: the way to the approved version it was filled from. */
export function preparationOf(links, id) {
  const link = linkOf(links, id);
  return link ? h('p', { class: 'panel' }, h('a', { href: versionHref(link) }, t('wfFrom'))) : null;
}
/** On a version: the requests filled from this preparation. */
export function requestsOf(links, id) {
  const own = links.filter((x) => x.of === id);
  return own.length ? h('p', { class: 'panel' }, `${t('wfTo')}: `, own.map((x, i) => [i ? ', ' : '', h('a', { href: `#/requests/${x.requestId}` }, x.publicNo), alive(x) ? '' : ` (${t('st_cancelled')})`])) : null;
}

// ---------- The list typed by hand (TAP-128) ----------
// Kept in this tab only until it becomes the lines of a request: a guest signs up and finds it again. Nothing goes to the server.
const LIST = 'klick-list';
export const LIST_MAX = 4000;
export function keepList(text) { try { const list = String(text ?? '').trim().slice(0, LIST_MAX); if (list) sessionStorage.setItem(LIST, list); else dropList(); } catch { /* private mode */ } }
export function dropList() { try { sessionStorage.removeItem(LIST); } catch { /* nothing was kept */ } }
const readList = () => { try { return sessionStorage.getItem(LIST) ?? ''; } catch { return ''; } };
export function takeList() { const text = readList(); dropList(); return text; }
export function listBox() {
  const area = h('textarea', { name: 'list', rows: 3, maxlength: LIST_MAX, spellcheck: 'false', placeholder: t('lbExample') }, readList());
  const form = h('form', { novalidate: true, class: 'panel list-box' }, field(t('lbLabel'), area, { hint: t('lbHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('lbGo')), hasResearch(company()) ? [h('button', { type: 'submit', class: 'btn btn-secondary', value: '#/research/search' }, t('seFind')), h('button', { type: 'submit', class: 'btn btn-secondary', value: '#/research/new' }, t('wfPrepareAhead'))] : null, h('a', { class: 'btn btn-quiet', href: '#/requests/new', onclick: dropList }, t('lbByHand'))));
  form.addEventListener('submit', (event) => { event.preventDefault(); keepList(area.value); go(event.submitter?.value || '#/requests/new'); });
  return form;
}

/** One way to begin (TAP-151): a list, a search of prices, a document, an earlier purchase or an empty form. Nothing is sent to anybody from here. */
export function newPurchasePage() {
  if (!company().isBuyer) return page(t('topCreate'), h('p', null, t('buyerOnly')));
  if (!can('buy')) return page(t('topCreate'), h('p', { class: 'hint' }, t('roleCannot')));
  const way = (href, key, hint) => h('li', { class: 'card' }, h('h2', null, h('a', { class: 'stretch', href }, t(key))), h('p', { class: 'hint' }, t(hint)));
  page(t('topCreate'), h('p', null, t('nwLead')), listBox(), h('ul', { class: 'cards nw-ways' }, hasResearch(company()) ? way('#/research/new', 'nwDocs', 'nwDocsHint') : null, way('#/purchases', 'nwAgain', 'nwAgainHint')));
}

const when = (value) => (value ? new Date(value).getTime() || 0 : 0);
export async function purchasesPage() {
  const c = company();
  if (!c.isBuyer) return page(t('navPurchases'), h('p', null, t('buyerOnly')));
  const prepares = hasResearch(c);
  const [asked, links, decisions, requests, researches, groups] = await Promise.all([waitingForMe(c), loadLinks(), loadDecisions(), api('GET', `${base()}/requests`), prepares ? api('GET', researchPath()) : { items: [] }, prepares ? api('GET', researchPath('groups')) : { items: [] }, loadReference()]);
  seen(requests.items);
  // A preparation that went into a request is the same purchase: the request speaks for both while it is not cancelled.
  const went = new Set(links.filter(alive).map((x) => x.of)), from = new Set(links.map((x) => x.requestId));
  const all = [
    ...requests.items.map((r) => ({ ...r, at: requestStep(r, decisions.get(r.id)), date: r.updatedAt ?? r.publishedAt ?? r.createdAt, kind: 'wfRequest',
      badges: [r.offerCount ? h('span', { class: 'badge badge-brand' }, t('offersCount', { n: r.offerCount })) : null, r.status === 'open' ? dueBadge(r.offersDueAt) : null, from.has(r.id) ? h('span', { class: 'badge badge-ok' }, t('wfPrepared')) : null],
      facts: [`${t('requestNo')} ${r.publicNo}`, categoryName(r.categoryCode), `${t('items')}: ${r.itemCount}`] })),
    ...researches.items.filter((x) => !x.group && !went.has(x.id)).map((x) => ({ ...x, at: researchStep(x), date: x.updatedAt, kind: 'wfPrepare', publicNo: '',
      badges: [x.version ? statusBadge(x.versionStatus) : null], facts: [categoryName(x.categoryCode), t('rsPricesN', { n: x.prices }), dateText(x.updatedAt)] })),
    ...groups.items.filter((x) => !went.has(x.id)).map((x) => ({ ...x, at: researchStep(x, true), date: x.updatedAt, kind: 'wfPrepareList', publicNo: '',
      badges: [x.version ? statusBadge(x.versionStatus) : null], facts: [t('rgPriced', { n: x.priced, all: x.positions }), dateText(x.updatedAt)] })),
  ].sort((a, b) => Boolean(a.at.over || a.at.step >= STEPS.length) - Boolean(b.at.over || b.at.step >= STEPS.length) || when(b.date) - when(a.date));
  const buys = can('buy'), ahead = h('div', { class: 'actions' },
    c.serviceRole === 'sales' ? null : h('a', { class: 'btn btn-secondary', href: '#/research/approvals' }, t('navApprovals'), asked ? [h('span', { class: 'count', 'aria-hidden': 'true' }, String(asked)), h('span', { class: 'sr-only' }, ` (${t('cntApprovals', { n: asked })})`)] : null));
  const root = page(t('navPurchases'), ahead, buys ? null : h('p', { class: 'hint' }, t('roleCannot')), all.length ? h('p', { class: 'muted' }, t('wfLead')) : null);
  if (!all.length) return root.append(h('section', { class: 'panel' }, h('h2', null, t('wfEmptyTitle')), h('p', null, t('wfEmpty'))), buys ? listBox() : '', buys ? heroPanel() : '');
  const over = (x) => Boolean(x.at.over || x.at.step >= STEPS.length);
  const list = listFilters('/purchases', all, { found: 'wfFound', groups: [['mine', t('wfTabMine'), (x) => Boolean(x.at.mine)], ['wait', t('wfTabWait'), (x) => !x.at.mine && !over(x)], ['done', t('tabDone'), over]] });
  const heads = h('div', { class: 'wf-head', 'aria-hidden': 'true' }, ['wfColName', 'wfColState', 'wfColStep', ''].map((key) => h('span', null, key ? t(key) : '')));
  root.append(h('div', { class: 'sheet' }, ...list.nodes, list.items.length ? heads : '', h('ul', { class: 'cards rows' }, list.items.map(card))));
}
