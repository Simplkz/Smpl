import { intentPanel } from './intent.js';
// TAP-190: what a supplier looks through - the requests that suit it and why, every open request, invitations, saved, answered and
// finished ones. The reasons come ready from the server (request_why); neither a plan nor a payment changes the order.
import { act, api, base, can, categoryName, cityName, company, dateText, dateTimeText, go, loadReference, page, placeName, soon, state } from './app.js';
import { append, badge, button, emptyBox, h, icon, t, tabBar } from './ui.js';
import { dueBadge, saveButton } from './cabinet.js';
import { declinedBadge, purposeBadge } from './early.js';
import { invitingPanel } from './invites.js';
import { listFilters } from './shared.js';

const MOST = 200; // as many rows as the server gives at once
const SCOPES = [['matching', '#/feed', 'feedFit'], ['all', '#/feed/all', 'feedAll'], ['invited', '#/feed/invited', 'feedInvited'], ['saved', '#/saved', 'navSaved'], ['answered', '#/feed/answered', 'feedAnswered'], ['finished', '#/feed/finished', 'feedFinished']];
const EMPTY = { matching: 'feedEmpty', all: 'fwNoneAll', invited: 'fwNoneInvited', saved: 'savedEmpty', answered: 'fwNoneAnswered', finished: 'fwNoneFinished' };

export const whyText = ({ code, ...vars }) => t(`fwBy_${code}`, vars);
/** Why this request is here: facts with their numbers, never a mark or a place in a rating. */
export const whyLine = (why) => (why?.length ? h('p', { class: 'why-line' }, h('b', null, `${t('fwWhy')}: `), why.map(whyText).join(', ')) : null);

/** One request in a supplier's list. A request outside the profile opens by the supplier's own press and stays open to its company. */
function feedCard(r) {
  const open = !r.status || r.status === 'open', outside = r.reach === false, waits = open && !r.answered && !r.declined;
  const openUp = (event) => act(event.currentTarget, async () => { await api('POST', `${base()}/open-requests/${r.id}`); go(`#/feed/${r.id}`); }, { stay: true });
  const about = h('span', { class: 'sr-only' }, `: ${r.publicNo}`);
  return h('li', { class: 'card slip' },
    h('div', { class: 'slip-head' }, h('span', { class: 'slip-icon', 'aria-hidden': 'true' }, icon('list')), h('div', null, h('p', { class: 'hint' }, `${r.publicNo} · ${categoryName(r.categoryCode)}`),
      h('h2', null, !outside && (open || r.answered) ? h('a', { class: 'stretch', href: `#/feed/${r.id}` }, r.title) : r.title)),
    h('p', { class: 'badges' }, open ? dueBadge(r.offersDueAt) : badge('', t(`st_${r.status}`)), r.invited ? badge('brand', t('invited')) : null, purposeBadge(r), r.draft && !r.answered ? badge('warn', t('fwDraft')) : null, r.answered ? badge('ok', t('answered')) : declinedBadge(r))),
    h('p', { class: 'meta' }, h('span', null, cityName(r.cityCode)), r.itemCount ? h('span', null, `${t('items')}: ${r.itemCount}`) : null, r.neededBy ? h('span', null, `${t('neededBy')}: ${dateText(r.neededBy)}`) : null),
    whyLine(r.why),
    h('div', { class: 'slip-foot' }, h('p', null, h('span', { class: 'hint' }, t('pfUntil')), h('b', null, dateTimeText(r.offersDueAt))),
      can('sell') ? h('div', { class: 'actions card-actions' }, outside ? null : saveButton(r),
        outside ? button([t('fwOpen'), about], { class: 'btn btn-secondary', onclick: openUp })
          : waits ? h('a', { class: 'btn', href: `#/feed/${r.id}` }, t(r.draft ? 'fwGoOn' : 'td_invitedGo'), about, icon('go')) : null) : null));
}

async function load(scope, params) {
  if (scope !== 'all') return (await api('GET', `${base()}/feed?scope=${scope}`)).items;
  const ask = async (more = {}) => (await api('GET', `${base()}/open-requests?${new URLSearchParams({ q: (params.get('q') ?? '').trim(), ...more })}`)).items;
  const items = await ask(), category = params.get('category'), region = params.get('region');
  // The newest come first; when there are more than fit, the choice of the person is asked for by itself as well.
  if (items.length < MOST || !(category || region)) return items;
  const known = new Set(items.map((x) => x.id)), inside = state.ref?.regions.some((x) => x.code === region);
  return [...items, ...(await ask({ ...(category ? { category } : {}), ...(inside ? { region } : {}) })).filter((x) => !known.has(x.id))];
}

export async function feedPage(scope) {
  const title = t(scope === 'saved' ? 'navSaved' : 'feedTitle');
  if (!company().isSupplier) return page(title, h('p', null, t('supplierOnly')));
  const params = new URLSearchParams(location.hash.split('?')[1] ?? ''), path = SCOPES.find(([x]) => x === scope)[1].slice(1);
  const buyers = scope === 'invited' ? soon(invitingPanel()) : null;
  if (scope === 'all') await loadReference();
  const [items] = await Promise.all([load(scope, params), loadReference()]);
  const root = page(title, h('p', { class: 'muted' }, t(scope === 'saved' ? 'savedLead' : scope === 'all' ? 'fwAllLead' : 'feedLead')),
    tabBar(t('feedTitle'), SCOPES.map(([x, href, key]) => ({ href, text: t(key), current: x === scope && 'page' }))));
  if (can('sell') && state.lang !== 'en') root.append(intentPanel(state.ref));
  const inviting = await buyers;
  if (!items.length && !params.size) {
    root.append(emptyBox(t(EMPTY[scope]), h('a', { class: 'btn', href: scope === 'all' ? '#/company' : '#/feed/all' }, t(scope === 'all' ? 'navProfile' : 'fwSeeAll'))));
    if (scope === 'matching') root.append(h('p', null, h('a', { href: '#/company' }, t('feedNoProfile'))));
    append(root, [inviting]);
    return;
  }
  const place = (r) => state.ref?.cities.find((c) => c.code === r.cityCode)?.regionCode ?? r.cityCode;
  const places = [...new Set(items.map(place))].map((code) => [code, placeName(code)]).sort((a, b) => a[1].localeCompare(b[1]));
  const groups = ['answered', 'finished'].includes(scope) ? [] : [['new', t('tabNew'), (r) => !r.answered && !r.declined], ['draft', t('fwDraft'), (r) => r.draft && !r.answered], ['answered', t('answered'), (r) => r.answered],
    ...(state.deals ? [['declined', t('tmDeclined'), (r) => r.declined]] : [])];
  const fits = (x) => x.why?.length ?? 0;
  const filtered = listFilters(path, items, { groups, asked: scope === 'all', more: places.length > 1 || params.get('region') ? [['region', t('fwRegion'), places, (r, value) => place(r) === value, t('allCities')]] : [],
    sorts: items.some((x) => x.why) ? [['fit', t('fwSortFit'), (a, b) => fits(b) - fits(a)]] : [] });
  root.append(...filtered.nodes, h('ul', { class: 'cards slips' }, filtered.items.map(feedCard)));
  if (scope === 'all' && items.length >= MOST) root.append(h('p', { class: 'hint' }, t('fwMost', { n: MOST })));
  append(root, [inviting]);
}
