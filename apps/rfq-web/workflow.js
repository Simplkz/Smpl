// TAP-126, TAP-151, TAP-176: one purchase, six stages - the need, the market, the offers, the decision, the approval, the report. "Purchases" shows price requests,
// preparations and lists of positions together, and each of them names its next step. Nothing is stored here: the step
// is read from what the server already says about a request or a research.
import { api, base, can, categoryName, company, dateText, go, loadReference, page, seen } from './app.js';
import { badge, box, field, h, icon, metric, metricStrip, split, t, task } from './ui.js';
import { heroPanel } from './agreements.js';
import { dueBadge, steps } from './cabinet.js';
import { loadDecisions } from './decision.js';
import { dropList, keepList, LIST_MAX, readList, stepNames, STEPS, versionHref, waitingForMe } from './early.js';
import { hasResearch, path as researchPath, statusBadge } from './preparation.js';
import { listFilters } from './shared.js';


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
  return { open: { 0: `${at}?part=need`, ...(from ? { 1: versionHref(from) } : {}), 2: `${at}?part=${answered ? 'compare' : 'offers'}`, ...(answered ? { 3: `${at}/decision` } : {}), ...(decided ? { 4: `${at}/report`, 5: `${at}/report` } : {}) }, skipped: from ? [] : [1] };
}
export const linkOf = (links, id) => links.find((x) => x.requestId === id);

/** The step in words, with a bar that repeats it for the eye. */
function stepBar(step) {
  const now = Math.min(step, STEPS.length - 1);
  return h('div', { class: 'wf-steps' }, h('span', { class: 'wf-bar', 'aria-hidden': 'true' }, STEPS.map((_, i) => h('i', { class: i < step ? 'is-done' : i === step ? 'is-now' : null }))),
    h('span', null, step >= STEPS.length ? t('wfAllDone') : t('wfStep', { n: now + 1, all: STEPS.length, name: t(STEPS[now]) })));
}
function card({ title, kind, badges, facts, at }, heading = 'h2') {
  return h('li', { class: 'card wf-card' },
    h('div', { class: 'wf-main' }, h(typeof heading === 'string' ? heading : 'h2', null, h('a', { class: 'stretch', href: at.href }, title)),
      h('ul', { class: 'badges' }, h('li', null, badge('', t(kind))), badges.filter(Boolean).map((x) => h('li', null, x))),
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
export function listBox(title) {
  const area = h('textarea', { name: 'list', rows: 3, maxlength: LIST_MAX, spellcheck: 'false', placeholder: t('lbExample') }, readList());
  const form = h('form', { novalidate: true, class: 'panel list-box' }, title ? h('h2', null, title) : null, field(t('lbLabel'), area, { hint: t('lbHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('lbGo')), hasResearch(company()) ? [h('button', { type: 'submit', class: 'btn btn-secondary', value: '#/research/search' }, t('seFind')), h('button', { type: 'submit', class: 'btn btn-secondary', value: '#/research/new' }, t('wfPrepareAhead'))] : null, h('a', { class: 'btn btn-quiet', href: '#/requests/new', onclick: dropList }, t('lbByHand'))));
  form.addEventListener('submit', (event) => { event.preventDefault(); keepList(area.value); go(event.submitter?.value || '#/requests/new'); });
  return form;
}

/** One way to begin (TAP-151): a list, a search of prices, a document, an earlier purchase or an empty form. Nothing is sent to anybody from here. */
export function newPurchasePage() {
  if (!company().isBuyer) return page(t('topCreate'), h('p', null, t('buyerOnly')));
  if (!can('buy')) return page(t('topCreate'), h('p', { class: 'hint' }, t('roleCannot')));
  const way = (href, sign, key, hint, verb) => task(sign, t(key), t(hint), h('a', { class: 'btn btn-secondary btn-sm', href }, t(verb), h('span', { class: 'sr-only' }, `: ${t(key)}`)));
  const prepares = hasResearch(company());
  page(t('topCreate'), h('p', { class: 'muted' }, t('nwLead')), h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: '#/purchases' }, icon('back'), t('navPurchases'))),
    split([listBox(t('nwWhat')), box(t('nwImport'), {}, h('ul', { class: 'tasks nw-ways' }, prepares ? way('#/research/new', 'layers', 'nwDocs', 'nwDocsHint', 'nwChoose') : null, way('#/purchases', 'swap', 'nwAgain', 'nwAgainHint', 'nwChoose')))],
      box(t('nwTask'), {}, h('ul', { class: 'tasks' }, prepares ? way('#/research/search', 'search', 'nwPrepare', 'nwPrepareHint', 'hmBeginGo') : null, way('#/requests/new', 'mail', 'nwAsk', 'nwAskHint', 'hmBeginGo')), h('div', { class: 'box-b' }, h('p', { class: 'note' }, t('nwNote'))))));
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
      // The exact state, as the server has it; "open" is said by the days left.
      badges: [r.status === 'open' ? null : badge(['draft', 'pending_moderation'].includes(r.status) ? 'warn' : '', t(`st_${r.status}`)), r.offerCount ? badge('brand', t('offersCount', { n: r.offerCount })) : null, r.status === 'open' ? dueBadge(r.offersDueAt) : null, from.has(r.id) ? badge('ok', t('wfPrepared')) : null],
      facts: [`${t('requestNo')} ${r.publicNo}`, categoryName(r.categoryCode), `${t('items')}: ${r.itemCount}`, r.status === 'open' ? `${t('dueShort')}: ${dateText(r.offersDueAt)}` : null, r.responsible ? `${t('bwResponsible')}: ${r.responsible.name}` : null] })),
    ...researches.items.filter((x) => !x.group && !went.has(x.id)).map((x) => ({ ...x, at: researchStep(x), date: x.updatedAt, kind: 'wfPrepare', publicNo: '',
      badges: [x.version ? statusBadge(x.versionStatus) : null], facts: [categoryName(x.categoryCode), t('rsPricesN', { n: x.prices }), dateText(x.updatedAt)] })),
    ...groups.items.filter((x) => !went.has(x.id)).map((x) => ({ ...x, at: researchStep(x, true), date: x.updatedAt, kind: 'wfPrepareList', publicNo: '',
      badges: [x.version ? statusBadge(x.versionStatus) : null], facts: [t('rgPriced', { n: x.priced, all: x.positions }), dateText(x.updatedAt)] })),
  ].sort((a, b) => Boolean(a.at.over || a.at.step >= STEPS.length) - Boolean(b.at.over || b.at.step >= STEPS.length) || when(b.date) - when(a.date));
  const buys = can('buy'), ahead = h('div', { class: 'actions' }, buys ? h('a', { class: 'btn', href: '#/new' }, icon('plus'), t('topCreate')) : null,
    c.serviceRole === 'sales' ? null : h('a', { class: 'btn btn-secondary', href: '#/research/approvals' }, t('navApprovals'), asked ? [h('span', { class: 'count', 'aria-hidden': 'true' }, String(asked)), h('span', { class: 'sr-only' }, ` (${t('cntApprovals', { n: asked })})`)] : null));
  const over = (x) => Boolean(x.at.over || x.at.step >= STEPS.length), live = all.filter((x) => !over(x)), n = (test) => String(live.filter(test).length);
  const strip = all.length ? metricStrip(t('navPurchases'), [metric(t('wfNow'), String(live.length), t('wfNowHint'), { plain: true }), metric(t('hmHasOffers'), n((x) => x.kind === 'wfRequest' && x.status === 'open'), null, { plain: true }),
    metric(t('wfPrepares'), n((x) => x.kind !== 'wfRequest'), null, { plain: true }), metric(t('kpApprove'), n((x) => x.at.step === 4), null, { plain: true })], true) : null;
  const root = page(t('navPurchases'), h('p', { class: 'muted' }, t('wfLead')), ahead, buys ? null : h('p', { class: 'hint' }, t('roleCannot')), strip);
  if (!all.length) return root.append(h('section', { class: 'panel' }, h('h2', null, t('wfEmptyTitle')), h('p', null, t('wfEmpty'))), buys ? listBox() : '', buys ? heroPanel() : '');
  const people = new Map(all.filter((x) => x.responsible).map((x) => [x.responsible.id, x.responsible])), states = [...new Set(requests.items.map((r) => r.status))];
  const stage = (x) => (x.at.over ? 'over' : x.at.step >= STEPS.length ? 'done' : String(x.at.step)), stageText = (key) => (key === 'over' ? t('bwStopped') : key === 'done' ? t('wfAllDone') : `${Number(key) + 1}. ${t(STEPS[key])}`);
  const WAYS = { stage: [stage, stageText], person: [(x) => x.responsible?.id ?? '', (key) => people.get(key)?.name ?? t('bwNobody')], category: [(x) => x.categoryCode ?? '', (key) => (key ? categoryName(key) : t('bwNoCategory'))] };
  const list = listFilters('/purchases', all, { found: 'wfFound', groups: [['mine', t('wfTabMine'), (x) => Boolean(x.at.mine)], ['wait', t('wfTabWait'), (x) => !x.at.mine && !over(x)], ['done', t('bwArchive'), over]], more: [
    states.length > 1 && ['state', t('bwStatus'), states.map((s) => [s, t(`st_${s}`)]), (x, value) => x.kind === 'wfRequest' && x.status === value],
    people.size && ['person', t('bwResponsible'), [...[...people.values()].map((p) => [p.id, p.me ? `${p.name} (${t('bwMe')})` : p.name]), ['none', t('bwNobody')]], (x, value) => (value === 'none' ? !x.responsible : x.responsible?.id === value)],
    all.length > 3 && ['by', t('bwGroup'), [['stage', t('bwGroupStage')], ...(people.size ? [['person', t('bwGroupPerson')]] : []), ['category', t('bwGroupCategory')]], null, t('bwGroupNone')]].filter(Boolean) });
  const heads = h('div', { class: 'wf-head', 'aria-hidden': 'true' }, ['wfColName', 'wfColState', 'wfColStep', ''].map((key) => h('span', null, key ? t(key) : '')));
  const way = WAYS[new URLSearchParams(location.hash.split('?')[1] ?? '').get('by')], bags = new Map();
  if (way) for (const x of list.items) bags.set(way[0](x), [...(bags.get(way[0](x)) ?? []), x]);
  const groupsOf = way ? [...bags].sort(([p], [q]) => p.localeCompare(q)) : null;
  if (groupsOf && list.items.length) return root.append(h('div', { class: 'sheet' }, ...list.nodes, heads, groupsOf.map(([key, rows]) => h('section', { class: 'wf-group' }, h('h2', null, `${way[1](key)} (${rows.length})`), h('ul', { class: 'cards rows' }, rows.map((x) => card(x, 'h3')))))));
  root.append(h('div', { class: 'sheet' }, ...list.nodes, list.items.length ? heads : '', h('ul', { class: 'cards rows' }, list.items.map((x) => card(x)))));
}
