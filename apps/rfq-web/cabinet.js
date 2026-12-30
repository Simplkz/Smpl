// TAP-055: the cabinet - the side menu, the home page ("what to do today"), saved requests, the steps of sign-up and of
// a request. app.js and this file import each other: nothing at the top level may call app.js.
import { api, base, can, categoryName, cityName, company, companyLetter, companySwitch, dateText, dateTimeText, errorText, go, loadReference, money, page, route as redraw, signOut, state } from './app.js';
import { announce, badge, barList, box, breadcrumbs, button, h, icon, metric, metricStrip, noteBox, safeGet, safeSet, split, t, tabBar, task, emptyBox } from './ui.js';
import { declinedBadge, hasInvites, keepList, LIST_MAX, purposeBadge, readList, stepNames, waitingForMe } from './early.js';
import { withTexts } from './language.js';
import { loadPlan, planJob } from './plans.js';
import { hasResearch, path as researchPath } from './preparation.js';
import { opened } from './service.js';


// ---------- The side of a company that both buys and supplies (TAP-099) ----------
/** The open cabinet: a company on both sides has two, and the last one chosen is remembered. */
export function side(c = company()) {
  if (!c) return null;
  if (!c.isBuyer || !c.isSupplier) return c.isBuyer ? 'buyer' : c.isSupplier ? 'supplier' : null;
  state.side ??= safeGet('klick-side') ?? (can('sell', c) && !can('buy', c) ? 'supplier' : 'buyer');
  return state.side === 'supplier' ? 'supplier' : 'buyer';
}
function takeSide(value) { state.side = value; safeSet('klick-side', value); }
/** The company as its open cabinet shows it. */
const asSide = (c) => ({ ...c, isBuyer: side(c) === 'buyer', isSupplier: side(c) === 'supplier' });
const openSide = (value) => { takeSide(value); if (location.hash === '#/home') redraw(); else go('#/home'); };
/** The other cabinet of a company that both buys and supplies, in words, under the sections (Klick 3.2). */
function sideSwitch(c) {
  const selling = side(c) === 'supplier';
  return h('button', { type: 'button', class: 'side-switch', onclick: () => openSide(selling ? 'buyer' : 'supplier') }, icon('swap'), h('span', null, t(selling ? 'barBuyer' : 'barSupplier')));
}
/** To the other cabinet of the same company, in words. */
function otherSide(c) {
  const next = side(c) === 'buyer' ? 'supplier' : 'buyer';
  return h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => openSide(next) }, icon('swap'), h('span', null, t(next === 'buyer' ? 'toBuyerSide' : 'toSupplierSide')));
}

// ---------- Layouts (TAP-184) ----------
/**
 * Three shells stand around every page, and this is the only place that chooses one: 'public' - the header of the site and its footer;
 * 'buyer' and 'supplier' - the menu of an open cabinet. 'company' is a cabinet whose company has no connected service yet.
 * It follows what the server says about the company and the person's role; the choice of a cabinet never adds a right.
 */
export const layoutOf = (c) => (!c ? 'public' : side(c) ?? 'company');

// ---------- Side menu ----------
/**
 * The sections of the member's company (TAP-126): few, by what the company does and what the role allows. The pages inside
 * a section are listed only while the section is open. of: the addresses that belong to it; beside: pages of the same level,
 * reached by the tabs or the buttons of the section itself (TAP-137).
 */
function sections(c) {
  return [
    { link: ['#/home', 'navHome', 'home'], of: /^\/home$/ },
    c.isBuyer && hasResearch(c) && { link: ['#/research/history', 'navHistory', 'clock'], of: /^\/research\/history(\/|$)/ },
    c.isBuyer && { link: ['#/goods', 'navGoods', 'layers'], of: /^\/(goods|research\/list)$/ },
    { link: ['#/analytics', 'navAnalytics', 'chart'], of: /^\/analytics$/ },
    c.isBuyer && { link: ['#/purchases', 'navPurchases', 'list'], of: /^\/(new|purchases|requests|research)(\/|$)/ },
    c.isBuyer && hasInvites(c) && { link: ['#/suppliers', 'navSellers', 'users'], of: /^\/suppliers(\/|$)/ },
    c.isSupplier && { link: ['#/feed', 'navFeed', 'list'], of: /^\/feed(\/|$)/, beside: ['/feed/invited'] },
    c.isSupplier && { link: ['#/offers', 'navOffers', 'send'], of: /^\/offers$/ },
    c.isSupplier && { link: ['#/saved', 'navSaved', 'bookmark'], of: /^\/saved$/ },
    { link: ['#/company', 'groupCompany', 'briefcase'], of: /^\/(company|team|reviews|plan|reports|transfer|security)(\/|$)/, beside: COMPANY.map(([href]) => href.slice(1)) },
  ].filter(Boolean);
}
/** The pages about the company are tabs of one section. */
const COMPANY = [['#/company', 'cmProfile'], ['#/team', 'navTeam'], ['#/reviews', 'navReviews'], ['#/plan', 'navPlan'], ['#/security', 'navSecurity']];
export function companyTabs() {
  const c = state.me ? company() : null, now = location.hash.split('?')[0];
  if (!c || !COMPANY.some(([href]) => href === now)) return null;
  return tabBar(t('groupCompany'), COMPANY.filter(([href]) => href !== '#/plan' || (c.isSupplier && state.plans)).map(([href, key]) => ({ href, text: t(key), current: href === now && 'page' })));
}
const tidy = (list) => list.filter(Boolean).map(([title, links]) => [title, links.filter(Boolean)]);
const ORDER = ['navHome', 'navPurchases', 'navFeed', 'navOffers', 'navSaved', 'navSellers', 'navHistory', 'navGoods', 'navAnalytics', 'groupCompany'];
/** Any section by its name: Ctrl+K, or this button. */
export const openQuick = () => withTexts(() => import('./palette.js')).then((x) => x.openPalette());
/** Messages and the assistant (TAP-099): their file comes after the page, and only for a member of a company. */
let dock = null;
function withDock(own, use) {
  if (own) dock ??= withTexts(() => import('./dock.js')).then((x) => { x.setupDock(); return x; });
  dock?.then(use).catch(() => { dock = null; });
}
const quickButton = () => h('button', { type: 'button', class: 'top-quick', 'aria-haspopup': 'dialog', onclick: openQuick }, icon('search'), h('span', null, t('qjTitle')), h('kbd', null, 'Ctrl K'));
/** Draws the menu; on a narrow screen it opens under a button that names the current section. */
export function renderSide(route) {
  const menu = document.getElementById('side');
  const nav = document.getElementById('nav');
  const toggle = document.getElementById('nav-toggle');
  const own = state.me ? company() : null;
  // A page of the other cabinet opens that cabinet.
  const of = /^\/(new|purchases|requests|research|suppliers|goods)(\/|$)/.test(route) ? 'buyer' : /^\/(feed|saved|offers|plan)(\/|$)/.test(route) ? 'supplier' : null;
  if (of && own?.isBuyer && own.isSupplier && side(own) !== of) takeSide(of);
  const c = own && asSide(own);
  document.body.dataset.layout = layoutOf(own);
  document.body.classList.toggle('with-side', Boolean(c));
  // The catalogue and the search of the open requests stand over the open requests only.
  document.body.classList.toggle('market', /^\/public(\/|$)/.test(route));
  menu.hidden = !c;
  renderInside(own, route);
  withDock(own, (d) => d.renderDock(own, route));
  nav.replaceChildren();
  renderTabs(c, route);
  setSideOpen(false);
  renderBack(null);
  crumb = null;
  if (!c) return drawCrumbs('');
  nav.setAttribute('aria-label', t('mainNav'));
  const all = sections(c);
  // The first section that knows the address is the open one: the prices are asked before the purchases they lie beside.
  const section = all.find((x) => x.of.test(route));
  // Any page of the section marks the section itself.
  const current = section?.link[0].slice(1);
  let name = t('navMenu');
  const line = ([href, key, picture]) => {
    const here = href.slice(1) === current || href === `#${route}`;
    if (here) name = t(key);
    return h('li', null, h('a', { href, title: t(key), 'aria-current': here ? 'page' : null }, icon(picture), h('span', null, t(key))));
  };
  const shown = [...all].sort((a, b) => ORDER.indexOf(a.link[1]) - ORDER.indexOf(b.link[1]));
  const both = own.isBuyer && own.isSupplier, label = (key) => h('p', { class: 'nav-label' }, t(key));
  nav.append(whoBox(own), label('navSpace'), h('ul', null, shown.map((x) => line(x.link))), both ? sideSwitch(own) : '',
    h('div', { class: 'nav-foot' }, label('navSupport'), h('ul', null, line(['#/notifications', 'navNotices', 'bell']), line(['#/help', 'hpTitle', 'chat']), h('li', null, h('a', { href: siteHref(''), title: t('navSite') }, icon('globe'), h('span', null, t('navSite'))))), document.body.hasAttribute('data-trial') ? h('p', { class: 'side-hint' }, t('sideTrial')) : ''));
  if (section) crumb = { name: t(section.link[1]), href: section.link[0], root: route === current };
  if (current && route !== current && !section.beside?.includes(route)) renderBack(/\/(edit|repeat)$/.test(route) ? route.replace(/\/\w+$/, '') : current, name);
  if (opened(c)) showCounts(c);
  toggle.replaceChildren(icon('menu'), h('span', { class: 'sr-only' }, `${t('navMenu')}: `), h('span', null, name), icon('chevron', 'acc-chevron'));
}
/** The front page in the language of the visitor. */
const siteHref = (part) => `/${state.lang === 'ru' ? '' : `?lang=${state.lang}`}${part}`;
/** Where the member is: the section and, inside it, the page. */
let crumb = null;
export function drawCrumbs(title) {
  const box = document.getElementById('crumbs');
  box.hidden = !crumb && !(title && document.body.classList.contains('with-side'));
  box.setAttribute('aria-label', t('crumbsLabel'));
  box.replaceChildren(...breadcrumbs(crumb?.root ? { name: crumb.name } : crumb, title));
}
/** The way back from a page inside a section; on a phone it stands where the menu button is on a tablet. */
function renderBack(to, name) {
  const link = document.getElementById('back-link');
  link.hidden = !to;
  if (!to) return link.replaceChildren();
  link.setAttribute('href', `#${to}`);
  link.replaceChildren(icon('back'), h('span', null, name));
}
/** The bottom bar of a phone (TAP-078): the main sections by what the company does; the rest is under "Menu". */
function renderTabs(c, route) {
  const bar = document.getElementById('tabbar');
  const links = c ? tidy([[null, [['#/home', 'navHome', 'home'], c.isBuyer && ['#/purchases', 'navPurchases', 'list'], c.isBuyer && can('buy', c) && ['#/new', 'tabCreate', 'plus'],
    c.isSupplier && ['#/feed', 'tabFeed', 'search'], c.isSupplier && !c.isBuyer && ['#/offers', 'tabOffers', 'send']]]])[0][1]
    : state.me ? [] : [[siteHref(''), 'tabMain', 'home'], ['#/public', 'tabMarket', 'search'], [`/pricing${siteHref('').slice(1)}`, 'topPrices', 'tag'], ['#/login', 'navLogin', 'user']];
  bar.hidden = !links.length;
  document.body.classList.toggle('with-tabs', links.length > 0);
  bar.setAttribute('aria-label', t('tabsLabel'));
  // A request, a preparation, an approval - all of them are inside "Purchases" (TAP-126).
  const inPurchases = c?.isBuyer && !['/new', '/requests/new'].includes(route) && sections(c).find((x) => x.of.test(route))?.link[1] === 'navPurchases';
  const current = inPurchases ? '/purchases' : route === '/requests/new' ? '/new' : links.map(([href]) => href.slice(1)).filter((href) => route === href || route.startsWith(`${href}/`)).sort((a, b) => b.length - a.length)[0];
  bar.replaceChildren(...links.map(([href, key, picture]) => h('a', { href, class: key === 'tabCreate' ? 'tab-new' : null, 'aria-current': href.slice(1) === current ? 'page' : null }, icon(picture), h('span', null, t(key)))),
    ...(c ? [h('button', { type: 'button', 'data-more': '', class: current ? null : 'is-here', 'aria-expanded': 'false', 'aria-controls': 'nav', onclick: () => {
      const open = document.getElementById('nav-toggle').getAttribute('aria-expanded') !== 'true';
      setSideOpen(open);
      if (open) document.querySelector('#nav a').focus();
    } }, icon('menu'), h('span', null, t('navMenu')))] : []));
}
/** What waits for the member stands beside the section; the number has words for a screen reader. */
async function showCounts(c) {
  const path = `${base()}/home`;
  const [data, asked] = await Promise.all([api('GET', path).catch(() => null), waitingForMe(c)]);
  if (!data || !state.me || company()?.id !== c.id) return;
  withDock(c, (d) => d.dockTodo(data));
  const waits = data.todo.filter((x) => TODO[x.kind]?.[0] === 'requests').length;
  for (const [href, n, key] of [['#/purchases', waits + asked, 'cntRequests'], ['#/feed', data.supplier?.matching ?? 0, 'cntFeed']]) {
    for (const link of document.querySelectorAll(`#nav a[href="${href}"], #tabbar a[href="${href}"]`)) {
      link.querySelectorAll('.count, .sr-only').forEach((x) => x.remove());
      if (n) link.append(h('span', { class: 'count', 'aria-hidden': 'true' }, String(n)), h('span', { class: 'sr-only' }, ` (${t(key, { n })})`));
    }
  }
}
export const showTodo = (c) => (c && opened(c) ? showCounts(c) : null);
/** The company and its open cabinet at the top of the menu; a person with several companies chooses here. */
function whoBox(c) {
  const name = c.commercialName || c.legalName, title = t({ buyer: 'barBuyer', supplier: 'barSupplier' }[side(c)] ?? 'barBoth');
  return h('div', { class: 'cabinet-who' }, h('span', { class: 'who-mark', 'aria-hidden': 'true' }, companyLetter(name)),
    h('div', null, h('b', { title: name }, name), h('span', { class: 'hint' }, title)), companySwitch());
}
/** The tools of the cabinet in the header: any page by its name, and the notifications. */
function renderInside(c, route) {
  document.getElementById('top-inside').replaceChildren(...(state.me ? [c ? quickButton() : '',
    h('a', { class: 'top-bell', id: 'nav-notices', href: '#/notifications', title: t('navNotices'), 'aria-current': route === '/notifications' ? 'page' : null }, icon('bell'), h('span', { class: 'sr-only' }, t('navNotices')))] : []));
}
export function setSideOpen(open, focusToggle) {
  const toggle = document.getElementById('nav-toggle');
  document.getElementById('nav').classList.toggle('is-open', open);
  const more = document.querySelector('#tabbar [data-more]');
  for (const x of [toggle, more]) x?.setAttribute('aria-expanded', String(open));
  document.body.classList.toggle('menu-open', open);
  if (!open && focusToggle) (more?.offsetParent ? more : toggle).focus();
}
export function setupSide() {
  const toggle = document.getElementById('nav-toggle');
  const nav = document.getElementById('nav');
  const isOpen = () => toggle.getAttribute('aria-expanded') === 'true';
  toggle.addEventListener('click', () => setSideOpen(!isOpen()));
  nav.addEventListener('click', (event) => { if (event.target.closest('a')) setSideOpen(false); });
  // On a phone the menu is a sheet over the page: a touch or a focus outside closes it.
  const outside = (target) => isOpen() && target instanceof Node && ![nav, toggle, document.getElementById('tabbar')].some((x) => x.contains(target));
  document.addEventListener('pointerdown', (event) => { if (outside(event.target)) setSideOpen(false); });
  nav.addEventListener('focusout', (event) => { if (outside(event.relatedTarget)) setSideOpen(false); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && isOpen()) setSideOpen(false, true); });
}
/** The unread number beside "Notifications" in the header and in the menu. */
export function showUnread(unread) {
  for (const link of document.querySelectorAll('#nav-notices, #nav a[href="#/notifications"]')) {
    link.querySelectorAll('.count, .count-words').forEach((x) => x.remove());
    if (unread > 0) link.append(h('span', { class: 'count', 'aria-hidden': 'true' }, String(unread)), h('span', { class: 'sr-only count-words' }, t('unreadCount', { n: unread })));
  }
}

// ---------- Small parts ----------
/** Steps with the current one marked: for sign-up and for the way of a request. ways.open: addresses of the steps that can be opened; ways.skipped: passed without being done, said so. */
export function steps(label, names, current, ways) {
  return h('ol', { class: 'steps', 'aria-label': label }, names.map((name, i) => {
    const passed = i < current, skipped = passed && ways?.skipped?.includes(i), href = ways?.open?.[i];
    const inside = [h('span', { class: 'step-dot', 'aria-hidden': 'true' }, skipped ? '-' : passed ? icon('check') : String(i + 1)),
      h('span', null, name, passed ? h('span', { class: 'sr-only' }, ` (${t(skipped ? 'stepSkipped' : 'stepDone')})`) : null)];
    return h('li', { class: skipped ? 'is-skipped' : passed ? 'is-done' : null, 'aria-current': i === current ? 'step' : null }, href ? h('a', { href, 'data-step': i }, inside) : inside);
  }));
}
/** Where the request is now and what happens next. A cancelled one has no way to show. */
export function requestTrack(r, offers, step, toOffers, ways) {
  const at = step ?? { draft: 0, pending_moderation: 0, open: 2, expired: offers ? 3 : 2, closed: 6 }[r.status];
  if (at === undefined) return null;
  const now = r.status === 'open' ? (offers ? 'now_open_offers' : state.invites && r.visibility === 'invited' ? 'ivNowOpen' : 'now_open') : `now_${r.status}`;
  return h('section', { class: 'panel track', 'aria-labelledby': 'track-h' }, h('h2', { id: 'track-h', class: 'sr-only' }, t('trackTitle')),
    steps(t('trackTitle'), stepNames(), at, ways),
    h('p', null, t(now, { n: offers })),
    offers && toOffers && r.status !== 'closed' ? h('div', { class: 'actions' }, toOffers) : null);
}
/** Days left until the deadline in words that need no plural forms; the last two days stand out. */
export function dueBadge(value) {
  if (!value) return null;
  const left = new Date(value) - Date.now();
  if (left <= 0) return badge('', t('dueOver'));
  const days = Math.floor(left / 86400_000);
  return badge(days < 2 ? 'warn' : '', days ? t('dueDays', { n: days }) : t('dueToday'));
}
/** A password field with a button that shows what was typed. */
export function withReveal(holder) {
  const input = holder.querySelector('input');
  const button = h('button', { type: 'button', class: 'reveal', 'aria-pressed': 'false', 'aria-label': t('showPassword') }, icon('eye'));
  button.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(show));
  });
  const box = h('div', { class: 'reveal-box' });
  input.replaceWith(box);
  box.append(input, button);
  return holder;
}
/** Saves a request for the whole company, or takes it off the list. */
export function saveButton(r, onChange) {
  if (!can('sell')) return null;
  return keepButton({ on: r.saved, path: `${base()}/feed/${r.id}/saved`, about: r.publicNo, sign: 'bookmark', texts: ['saveRequest', 'savedRequest', 'savedOff', 'savedNow'], onChange });
}
/** A button with two states; texts: to keep, kept, said after letting go, said after keeping. */
export function keepButton({ on, path, about, sign, texts, onChange }) {
  let saved = Boolean(on);
  const text = h('span', null);
  const button = h('button', { type: 'button', class: 'btn btn-quiet save-btn' }, icon(sign), text, h('span', { class: 'sr-only' }, `: ${about}`));
  const draw = () => { text.textContent = t(texts[Number(saved)]); button.setAttribute('aria-pressed', String(saved)); };
  draw();
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true');
    try {
      await api(saved ? 'DELETE' : 'PUT', path);
      saved = !saved;
      draw();
      announce(t(texts[2 + Number(saved)]));
      onChange?.(saved);
    } catch (error) {
      announce(errorText(error));
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
  return button;
}
/** One request in a supplier's list. */
export function feedCard(r, onSave, heading = 'h2') {
  const open = !r.status || r.status === 'open';
  return h('li', { class: 'card slip' },
    h('div', { class: 'slip-head' }, h('span', { class: 'slip-icon', 'aria-hidden': 'true' }, icon('list')), h('div', null, h('p', { class: 'hint' }, `${r.publicNo} · ${categoryName(r.categoryCode)}`),
      h(heading, null, open || r.answered ? h('a', { class: 'stretch', href: `#/feed/${r.id}` }, r.title) : r.title)),
    h('p', { class: 'badges' }, open ? dueBadge(r.offersDueAt) : badge('', t(`st_${r.status}`)), r.invited ? badge('brand', t('invited')) : null, purposeBadge(r), r.answered ? badge('ok', t('answered')) : declinedBadge(r))),
    h('p', { class: 'meta' }, h('span', null, cityName(r.cityCode)), r.itemCount ? h('span', null, `${t('items')}: ${r.itemCount}`) : null, r.neededBy ? h('span', null, `${t('neededBy')}: ${dateText(r.neededBy)}`) : null),
    h('div', { class: 'slip-foot' }, h('p', null, h('span', { class: 'hint' }, t('pfUntil')), h('b', null, dateTimeText(r.offersDueAt))),
      can('sell') ? h('div', { class: 'actions card-actions' }, saveButton(r, onSave), open && !r.answered && !r.declined ? h('a', { class: 'btn', href: `#/feed/${r.id}` }, t('td_invitedGo'), h('span', { class: 'sr-only' }, `: ${r.publicNo}`), icon('go')) : null) : null));
}

// ---------- Saved requests ----------
/** One feed of a supplier: what fits, invitations, saved and answered are its tabs (TAP-137). */
export const feedTabs = (now) => tabBar(t('feedTitle'), [['#/feed', 'feedMatching'], ['#/feed/invited', 'feedInvited']]
  .map(([href, key]) => ({ href, text: t(key), current: href === now ? 'page' : null })));
export async function savedPage() {
  if (!company().isSupplier) return page(t('navSaved'), h('p', null, t('supplierOnly')));
  const [{ items }] = await Promise.all([api('GET', `${base()}/feed?scope=saved`), loadReference()]);
  page(t('navSaved'), h('p', { class: 'muted' }, t('savedLead')),
    items.length ? h('ul', { class: 'cards slips' }, items.map((r) => feedCard(r)))
      : emptyBox(t('savedEmpty'), h('a', { class: 'btn', href: '#/feed' }, t('homeFeed'))));
}

// ---------- Home ----------
export const TODO = {
  returned: ['requests', 'td_returned', 'td_returnedGo'], question: ['requests', 'td_question', 'td_questionGo'], decide: ['requests', 'td_decide', 'td_decideGo'],
  compare: ['requests', 'td_compare', 'td_compareGo'], no_offers: ['requests', 'td_no_offers', 'td_no_offersGo'],
  invited: ['feed', 'td_invited', 'td_invitedGo'], saved_due: ['feed', 'td_saved_due', 'td_invitedGo'], offer_ends: ['feed', 'td_offer_ends', 'td_offer_endsGo'],
  outdated: ['feed', 'td_outdated', 'td_outdatedGo'],
};
const SIGN = { returned: 'back', question: 'chat', decide: 'check', compare: 'mail', no_offers: 'clock', invited: 'send', saved_due: 'bookmark', offer_ends: 'clock', outdated: 'bolt' };
export const URGENT = ['returned', 'decide', 'outdated', 'offer_ends', 'no_offers'];

export async function homePage() {
  const c = company();
  // Two cabinets of one company are shown one at a time.
  const view = side(c), both = c.isBuyer && c.isSupplier;
  const buying = c.isBuyer && (!both || view === 'buyer'), selling = c.isSupplier && (!both || view === 'supplier');
  const get = (path) => api('GET', `${base()}/${path}`).then((x) => x.items).catch(() => []);
  const prepares = buying && hasResearch(c), part = (path) => (path ? api('GET', path).catch(() => null) : null);
  const [data, inbox, plan, mine, feed, sent, asked, , figures, results, ones, lists, news] = await Promise.all([api('GET', `${base()}/home`), state.person ? api('GET', '/v1/auth/disclosures').then((x) => x.items.length).catch(() => 0) : 0,
    loadPlan(), buying ? get('requests') : [], selling ? get('feed?scope=matching') : [], selling && can('sell') ? get('offers') : [], buying ? waitingForMe(c) : 0, loadReference(),
    part(`${base()}/analytics?side=${buying ? 'buyer' : 'supplier'}&months=6`), part(buying && `${base()}/plan-results?months=6`), part(prepares && researchPath()), part(prepares && researchPath('groups')), part(buying && '/v1/rfq/notifications')]);
  const buyer = both && view !== 'buyer' ? null : data.buyer, supplier = both && view !== 'supplier' ? null : data.supplier, { setup } = data;
  const here = (x) => !both || (TODO[x.kind][0] === 'requests') === (view === 'buyer');
  const there = data.todo.filter((x) => !here(x)).length;

  // First steps: only what is really needed to work. The list goes away when they are done.
  const manages = ['owner', 'admin'].includes(c.role);
  const first = [
    [setup.contact, 'fs_contact', '#/company', manages],
    supplier && [setup.profile, 'fs_profile', '#/company', can('sell')],
    buyer && [setup.request, 'fs_request', '#/requests/new', can('buy')],
    supplier && !buyer && [setup.offer, 'fs_offer', '#/feed', can('sell')],
  ].filter(Boolean);
  const done = first.filter(([ok]) => ok).length;
  // The next step has one button; whoever needs no hints puts the list away for this company in this browser.
  const off = `klick-steps-off-${c.id}`, next = first.find(([ok, , , allowed]) => !ok && allowed);
  const start = done < first.length && safeGet(off) !== '1' ? h('section', { class: 'panel start-steps', 'aria-labelledby': 'start-h' },
    h('h2', { id: 'start-h' }, t('startTitle')), h('p', { class: 'muted' }, t('startCount', { n: done, all: first.length })),
    h('ul', { class: 'first-steps' }, first.map(([ok, key, href, allowed]) => h('li', { class: ok ? 'is-done' : null },
      h('span', { class: 'step-dot', 'aria-hidden': 'true' }, ok ? icon('check') : null),
      h('span', null, !ok && allowed ? h('a', { href }, t(key)) : t(key), h('span', { class: 'sr-only' }, ` (${t(ok ? 'stepDone' : 'stepTodo')})`),
        h('span', { class: 'hint' }, t(`${key}_why`)))))),
    h('div', { class: 'actions' }, next ? h('a', { class: 'btn', href: next[2] }, t('startNext'), h('span', { class: 'sr-only' }, `: ${t(next[1])}`)) : null,
      button(t('startHide'), { class: 'btn btn-quiet', onclick: () => { safeSet(off, '1'); start.remove(); document.querySelector('#main h1').focus(); } })),
    setup.verification === 'draft' && c.role === 'owner' ? h('p', { class: 'hint' }, t('startVerify'), ' ', h('a', { href: '#/company' }, t('verifyTitle'))) : null) : null;

  // The buyer changed a request after our answer: until it is updated the offer cannot be chosen.
  const stale = sent.filter((o) => o.outdated && o.status === 'active' && !o.outcome && o.requestStatus === 'open')
    .map((o) => ({ kind: 'outdated', requestId: o.requestId, publicNo: o.publicNo, title: o.title }));
  const jobs = [...stale, ...data.todo.filter((x) => here(x) && !stale.some((o) => o.requestId === x.requestId))].sort((a, b) => URGENT.includes(b.kind) - URGENT.includes(a.kind));
  const row = (n) => {
    const [where, text, verb] = TODO[n.kind];
    const href = n.kind === 'returned' ? `#/requests/${n.requestId}/edit` : `#/${where}/${n.requestId}`;
    return task(SIGN[n.kind] ?? 'list', t(text, { n: n.n ?? 0 }), [n.title, h('span', { class: 'hint' }, `${n.publicNo}${n.at ? ` · ${t(n.kind === 'offer_ends' ? 'validUntil' : 'offersDueAt')}: ${dateTimeText(n.at)}` : ''}`)],
      h('a', { class: 'btn btn-secondary btn-sm', href }, t(verb), h('span', { class: 'sr-only' }, `: ${n.publicNo}`)), URGENT.includes(n.kind) ? { 'data-urgent': '' } : {});
  };
  const list = [
    inbox ? task('phone', t('td_contact'), t('td_contactWhy'), h('a', { class: 'btn btn-secondary btn-sm', href: '#/privacy' }, t('td_contactGo')), { 'data-urgent': '' }) : null,
    asked ? task('check', t('td_approve', { n: asked }), t('td_approveWhy'), h('a', { class: 'btn btn-secondary btn-sm', href: '#/research/approvals' }, t('apOpen'), h('span', { class: 'sr-only' }, `: ${t('navApprovals')}`)), { 'data-urgent': '' }) : null,
    ...jobs.map(row), supplier ? planJob(plan) : null].filter(Boolean);
  const todo = box(t('todoTitle'), { id: 'todo-h', right: list.length ? badge('brand', t('todoCount', { n: list.length })) : null },
    list.length ? h('ul', { class: 'tasks' }, list) : h('p', { class: 'box-b' }, t(can('act') ? 'todoEmpty' : 'todoViewer')),
    there ? h('div', { class: 'box-b' }, noteBox('', t(view === 'buyer' ? 'thereSupplier' : 'thereBuyer', { n: there }), ' ', otherSide(c))) : null);

  // Work that needs no step today, but should not be looked for: my requests in progress and new requests to answer.
  const named = new Set(jobs.map((x) => x.requestId));
  const going = mine.filter((r) => ['open', 'pending_moderation', 'draft', 'expired'].includes(r.status)).slice(0, 5);
  const fresh = feed.filter((r) => !r.answered && !r.declined && !named.has(r.id)).slice(0, 3);
  const all = (href, key) => h('p', { class: 'box-foot' }, h('a', { href }, t(key), icon('go')));
  // TAP-176: the figures come first and only as the server counted them; a sum that nobody confirmed is not called a saving.
  const cell = (value, name, href, note) => metric(name, String(value), note, { href, plain: true });
  const strip = (title, cells) => metricStrip(t(title), cells.filter(Boolean));
  const buys = buyer && mine.length ? strip('groupBuy', [cell(buyer.open, t('tl_open'), '#/purchases', t('hmNeedYou', { n: jobs.length + asked })), cell(buyer.offers, t('tl_offers'), '#/purchases?status=mine', t('hmInOpen')),
    c.serviceRole === 'sales' ? (buyer.draft ? cell(buyer.draft, t('tl_draft'), '#/purchases?status=mine') : null) : !asked ? null : cell(asked, t('kpApprove'), '#/research/approvals', t('hmByYou')),
    figures ? cell(money(figures.agreedMinor), t('kpSpent'), '#/analytics', t('kpMonths')) : null]) : null;
  const sells = supplier ? strip('groupSell', [cell(supplier.matching, t('tl_matching'), '#/feed'), cell(supplier.offers, t('tl_sent'), '#/offers'), supplier.saved ? cell(supplier.saved, t('tl_saved'), '#/saved') : null,
    figures?.offers ? cell(`${figures.agreed} / ${figures.offers}`, t('hmChosen'), '#/analytics', t('kpMonths')) : null]) : null;
  // TAP-187: the days that are near, out of the requests themselves; a new company gets a way to begin instead of zeros.
  const until = Date.now() + 14 * 86400_000, days = mine.flatMap((r) => [r.status === 'open' ? ['offersDueAt', r.offersDueAt] : null, ['open', 'expired', 'pending_moderation'].includes(r.status) ? ['neededBy', `${r.neededBy}T23:59:59+05:00`] : null].filter(Boolean).map(([key, at]) => ({ r, key, at: new Date(at) })))
    .filter((x) => x.at > Date.now() && x.at < until).sort((a, b) => a.at - b.at).slice(0, 5);
  const near = days.length ? box(t('bwNear'), { id: 'near-h' }, h('ul', { class: 'near' }, days.map(({ r, key, at }) => h('li', null, h('a', { href: `#/requests/${r.id}` }, r.title), h('span', { class: 'hint' }, `${t(key)}: ${key === 'neededBy' ? dateText(r.neededBy) : dateTimeText(at)}`))))) : null;
  const way = (href, sign, key) => h('li', null, h('a', { class: 'btn btn-secondary', href }, icon(sign), t(key)));
  const ways = buyer && can('buy') && !mine.length ? h('nav', { 'aria-label': t('bwWays') }, h('ul', { class: 'quick-ways' }, prepares ? way('#/research/search', 'search', 'bwMarketWay') : null, way('#/goods', 'layers', 'bwFromGoodsWay'), hasInvites(c) ? way('#/suppliers', 'users', 'navSellers') : null)) : null;
  const begun = (x) => (x?.items ?? []).filter((y) => !y.group && !y.archived && !y.version).length, late = mine.filter((r) => r.status === 'expired').length;
  const empty = buyer && !mine.length && !begun(ones) && !begun(lists) && can('buy') ? h('section', { class: 'panel begin', 'aria-labelledby': 'begin-h' }, h('h2', { id: 'begin-h' }, t('bwBegin')),
    h('ol', null, ['bwBegin1', 'bwBegin2', 'bwBegin3'].map((key) => h('li', null, t(key))))) : null;
  // The new purchase begins here (TAP-188): what is typed waits in this tab, nothing is sent.
  const area = h('textarea', { name: 'list', rows: 4, maxlength: LIST_MAX, spellcheck: 'false', placeholder: t('hmBeginExample'), 'aria-label': t('lbLabel') }, readList());
  const begin = buyer && can('buy') ? box(t('topCreate'), { kind: 'box-dark', sub: t('hmBegin') }, h('form', { class: 'box-b', novalidate: true, onsubmit: (event) => { event.preventDefault(); keepList(area.value); go('#/new'); } }, area,
    h('button', { type: 'submit', class: 'btn btn-wide' }, t('hmBeginGo'), icon('go')))) : null;
  const shares = figures?.categories?.length ? box(t('hmCategories'), { sub: t('kpMonths') }, h('div', { class: 'box-b' }, barList(figures.categories.slice(0, 5).map((x) => [categoryName(x.code), String(x.n), x.n]))), all('#/analytics', 'hmAnalytics')) : null;
  const state_ = (r) => (r.status === 'open' ? badge(r.offerCount ? 'ok' : 'brand', t(r.offerCount ? 'hmHasOffers' : 'st_open')) : badge(r.status === 'draft' ? '' : 'warn', t(`st_${r.status}`)));
  const table = (names, rows) => h('table', { class: 'stack grid-table' }, h('thead', null, h('tr', null, names.map((key) => h('th', { scope: 'col' }, key ? t(key) : h('span', { class: 'sr-only' }, t('hmAction')))))), h('tbody', null, rows));
  const nameCell = (label, title, sub) => h('td', { 'data-label': t(label), class: 'is-name' }, h('b', null, title), h('span', { class: 'hint' }, sub));
  const openCell = (href, no) => h('td', { class: 'is-act' }, h('a', { class: 'btn btn-secondary btn-sm', href }, t('pfOpen'), h('span', { class: 'sr-only' }, `: ${no}`)));
  const work = going.length ? box(t('goingTitle'), { id: 'going-h' }, table(['wfColName', 'wfColState', 'dueShort', 'hmOffersN', ''], going.map((r) => h('tr', null, nameCell('wfColName', r.title, `${r.publicNo} · ${categoryName(r.categoryCode)}`),
    h('td', { 'data-label': t('wfColState') }, state_(r)), h('td', { 'data-label': t('dueShort') }, r.status === 'open' ? dateText(r.offersDueAt) : '-'), h('td', { 'data-label': t('hmOffersN') }, String(r.offerCount ?? 0)), openCell(`#/requests/${r.id}`, r.publicNo)))),
  h('p', { class: 'box-foot' }, h('span', { class: 'hint' }, t('hmShown', { n: going.length, all: mine.length })), h('a', { href: '#/purchases' }, t('goingAll'), icon('go')))) : null;
  const news_ = fresh.length ? box(t('freshTitle'), { id: 'fresh-h', right: h('a', { class: 'btn btn-secondary btn-sm', href: '#/feed' }, t('freshAll')) }, h('ul', { class: 'tasks' }, fresh.map((r) => task('list', r.title, h('span', { class: 'hint' }, `${cityName(r.cityCode)} · ${t('items')}: ${r.itemCount} · ${t('dueShort')}: ${dateText(r.offersDueAt)}`),
    h('a', { class: 'btn btn-secondary btn-sm', href: `#/feed/${r.id}` }, t('td_invitedGo'), h('span', { class: 'sr-only' }, `: ${r.publicNo}`)))))) : null;
  const answers = sent.length ? box(t('navOffers'), { id: 'sent-h' }, table(['wfColName', 'hmSum', 'wfColState', ''], sent.slice(0, 4).map((o) => h('tr', null, nameCell('wfColName', o.title, o.publicNo),
    h('td', { 'data-label': t('hmSum'), class: 'is-sum' }, o.totalMinor ? money(o.totalMinor) : '-'), h('td', { 'data-label': t('wfColState') }, o.outdated && o.status === 'active' ? badge('warn', t('hmOutdated')) : badge(o.status === 'active' ? 'ok' : '', t(`of_${o.status}`))), openCell(`#/feed/${o.requestId}`, o.publicNo)))), all('#/offers', 'hmAllOffers')) : null;
  const watch = supplier ? box(t('hmWatch'), { kind: 'box-dark', sub: t('hmWatchText') }, h('div', { class: 'box-b' }, h('a', { class: 'btn btn-wide', href: '#/feed' }, t('hmWatchGo')))) : null;
  const win = supplier && figures?.offers ? box(t('hmResult'), { sub: t('kpMonths') }, h('div', { class: 'box-b' }, barList([[t('kpWin'), `${Math.round((figures.agreed / figures.offers) * 100)}%`, 0]])), all('#/analytics', 'hmAnalytics')) : null;
  if (win) win.querySelector('.bars b').style.width = `${Math.round((figures.agreed / figures.offers) * 100)}%`;
  const month = new Date().toLocaleDateString({ kk: 'kk-KZ', en: 'en-GB' }[state.lang] ?? 'ru-RU', { month: 'long', year: 'numeric', timeZone: 'Asia/Almaty' });
  page(t(supplier && !buyer ? 'hmSupplier' : 'navHome'), h('p', { class: 'muted' }, buyer ? `${t('hmSpace')} · ${month}` : t('hmSpaceSupplier')),
    h('div', { class: 'actions' }, buyer ? h('a', { class: 'btn btn-secondary', href: '#/purchases' }, t('goingAll')) : null,
      buyer && can('buy') ? h('a', { class: 'btn', href: '#/new' }, icon('plus'), t('topCreate')) : null, supplier && !buyer ? h('a', { class: 'btn', href: '#/feed' }, t('freshAll')) : null),
    buys, sells, ways, empty, split([start, empty && !list.length ? null : todo, news_, work, answers], [begin, watch, near, shares, win]));
}
