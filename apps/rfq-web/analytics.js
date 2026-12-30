// TAP-099: the figures of the open cabinet. The numbers come ready from the server (rfq_analytics); a supplier never sees the
// prices of others. Every chart has its values in a table as well, so nothing depends on colour or on a pointer.
import { api, base, categoryName, company, loadReference, money, page, placeName, state } from './app.js';
import { factList, h, metric, metrics, t, tabBar } from './ui.js';
import { side } from './cabinet.js';
import { ratingText } from './shared.js';

const share = (part, all) => (all ? `${Math.round((part / all) * 100)}%` : '-');
const wait = (hours) => (hours === null || hours === undefined ? '-' : hours < 1 ? t('anUnderHour') : hours < 48 ? t('anHours', { n: Math.round(hours) }) : t('anDays', { n: Math.round(hours / 24) }));
const tenth = (value) => value.toFixed(1).replace(/\.0$/, '').replace('.', state.lang === 'en' ? '.' : ',');
function monthName(value, long) {
  const [year, month] = value.split('-').map(Number);
  const names = t('anMonths').split(' ');
  return long ? `${names[month - 1]} ${year}` : names[month - 1];
}
/** Whole steps of the axis: 0, the middle and the top. */
function top(most) {
  for (let step = 1; ; step *= 10) for (const x of [2, 4, 10]) if (x * step >= most) return x * step;
}
const sized = (node, name, value) => { node.style.setProperty(name, value); return node; };
const table = (head, rows) => h('details', { class: 'an-table' }, h('summary', null, t('anTable')), h('table', null,
  h('thead', null, h('tr', null, head.map((x, i) => h('th', { scope: 'col', class: i ? 'num' : null }, x)))),
  h('tbody', null, rows.map(([name, ...cells]) => h('tr', null, h('th', { scope: 'row' }, name), cells.map((x) => h('td', { class: 'num' }, x)))))));

function columns(id, title, rows, names) {
  const max = top(Math.max(1, ...rows.flatMap((x) => [x.a, x.b])));
  const bar = (n, kind) => sized(h('span', { class: `an-col ${kind}` }), 'height', `${(n / max) * 100}%`);
  return h('section', { class: 'panel', 'aria-labelledby': id }, h('h2', { id }, title),
    h('p', { class: 'an-legend' }, names.map((name, i) => h('span', null, h('i', { class: i ? 'is-b' : 'is-a', 'aria-hidden': 'true' }), name))),
    h('div', { class: 'an-plot' }, h('div', { class: 'an-axis', 'aria-hidden': 'true' }, [max, max / 2, 0].map((x) => h('span', null, String(x)))),
      h('div', { class: 'an-cols', role: 'group', 'aria-labelledby': id }, rows.map((x) => h('div', { class: 'an-group', tabindex: '0', role: 'img', 'aria-label': `${monthName(x.month, true)}: ${names[0]} - ${x.a}, ${names[1]} - ${x.b}` },
        h('span', { class: 'an-bars' }, bar(x.a, 'is-a'), bar(x.b, 'is-b')), h('span', { class: 'an-x' }, monthName(x.month)),
        h('span', { class: 'an-tip' }, h('b', null, monthName(x.month, true)), names.map((name, i) => h('span', null, `${name}: ${i ? x.b : x.a}`))))))),
    table([t('anMonth'), ...names], rows.map((x) => [monthName(x.month, true), String(x.a), String(x.b)])));
}
/** Horizontal bars: the name, the number, one hue. */
function bars(id, title, rows, note) {
  const max = Math.max(1, ...rows.map(([, n]) => n));
  return h('section', { class: 'panel', 'aria-labelledby': id }, h('h2', { id }, title), note ? h('p', { class: 'hint' }, note) : null,
    h('ul', { class: 'an-rows' }, rows.map(([name, n, extra]) => h('li', null, h('span', null, name), h('b', null, String(n), extra ? h('span', { class: 'hint' }, ` ${extra}`) : null),
      h('span', { class: 'an-track', 'aria-hidden': 'true' }, sized(h('span', { class: 'an-fill' }), 'width', `${(n / max) * 100}%`))))));
}
const figure = (value, name, why) => metric(name, value, why);

/** TAP-158: against the plan. Only a paid sum confirms a difference; what is expected stands apart and is never added to it. */
function planPanel(x) {
  const planned = x.confirmed.n + x.expected.n;
  if (!planned && !x.noPlan) return null;
  const by = (plan, other) => BigInt(plan) - BigInt(other), size = (d) => money(String(d < 0n ? -d : d));
  const tile = (kind, n, d, why) => { const node = figure(n ? size(d) : '-', t(`pf${kind}${n && d < 0n ? 'Over' : 'Under'}`), n ? why : t(`pf${kind}None`)); node.dataset.plan = kind; return node; };
  const cell = (key, value) => h('td', { 'data-label': t(key) }, h('div', null, value));
  const words = (d) => (d === 0n ? t('pfSame') : t(d > 0n ? 'pfBelow' : 'pfAbove', { sum: size(d) }));
  return h('section', { class: 'panel', 'aria-labelledby': 'an-plan' }, h('h2', { id: 'an-plan' }, t('dcPlanFact')), h('p', { class: 'hint' }, t('pfLead')),
    planned ? h('ul', { class: 'tiles figures' },
      tile('Confirmed', x.confirmed.n, by(x.confirmed.planMinor, x.confirmed.paidMinor), [t('pfPurchases', { n: x.confirmed.n }), x.confirmed.over ? t('pfOver', { n: x.confirmed.over }) : null].filter(Boolean).join(' ')),
      tile('Expected', x.expected.n, by(x.expected.planMinor, x.expected.decidedMinor), `${t('pfPurchases', { n: x.expected.n })} ${t('pfNotSaved')}`)) : null,
    x.noPlan ? h('p', { class: 'hint' }, t('pfNoPlan', { n: x.noPlan }), planned ? null : ` ${t('pfAddPlan')}`) : null,
    x.items.length ? h('table', { class: 'stack rh-table' }, h('thead', null, h('tr', null, ['pfPurchase', 'pfPlan', 'pfDecided', 'pfPaid', 'pfDifference'].map((key) => h('th', { scope: 'col' }, t(key))))),
      h('tbody', null, x.items.map((r) => h('tr', null, cell('pfPurchase', h('a', { href: `#/requests/${r.requestId}/report` }, r.title)), cell('pfPlan', [money(r.planMinor), h('br'), h('span', { class: 'hint' }, r.source)]), cell('pfDecided', money(r.decidedMinor)),
        cell('pfPaid', r.paidMinor ? money(r.paidMinor) : t('pfWaits')), cell('pfDifference', r.paidMinor ? words(by(r.planMinor, r.paidMinor)) : `${words(by(r.planMinor, r.decidedMinor))} (${t('pfAwaited')})`))))) : null,
    planned > x.items.length ? h('p', { class: 'hint' }, t('pfLast', { n: x.items.length })) : null);
}

/** TAP-163: the company's own time. There is no "before Klick" here: nobody measured it, so nothing is compared with it. */
function timePanel(x) {
  if (!x.report.of && !x.decision.of) return null;
  const tile = (key, name) => { const { n, hours, of } = x[key], node = figure(wait(hours), t(name), `${t('ptDone', { n, of })} ${t(hours === null ? 'ptFew' : 'anMedian')}`); node.dataset.time = key; return node; };
  return h('section', { class: 'panel', 'aria-labelledby': 'an-time' }, h('h2', { id: 'an-time' }, t('ptTitle')), h('p', { class: 'hint' }, t('ptLead')),
    metrics(x.report.of ? [tile('report', 'ptReport'), tile('approval', 'ptApproval')] : null, x.decision.of ? tile('decision', 'ptDecision') : null));
}

/**
 * TAP-190: what became of the offers. An opened contact, a chosen offer and a purchase confirmed by both sides stand apart and are never
 * added up; the sum of the offers is not an income. Of the others the server says neither names nor prices.
 */
function supplierPanels(x) {
  if (!x?.sent && !x?.declines?.length) return null;
  const { quality: q } = x, part = (n) => share(n, x.sent), whys = Object.entries(x.whyNot).sort((a, b) => b[1] - a[1]);
  const row = (key, value) => [t(key), value];
  return [h('div', { class: 'duo' }, x.sent ? bars('an-end', t('sfEnd'), [['sfSent', x.sent], ['sfOpened', x.opened], ['sfChosen', x.chosen, part(x.chosen)], ['sfDone', x.done, part(x.done)], ['sfFell', x.fell], ['sfUnsaid', x.unsaid], ['sfWithdrawn', x.withdrawn]].filter(([key, n]) => n || ['sfSent', 'sfChosen', 'sfDone'].includes(key)).map(([key, ...more]) => [t(key), ...more]), t('sfEndHint')) : null,
    h('section', { class: 'panel', 'aria-labelledby': 'an-quality', 'data-quality': '' }, h('h2', { id: 'an-quality' }, t('sfQuality')), h('p', { class: 'hint' }, t('sfQualityHint')), factList(
      row('sfVerified', t(q.verified ? 'verified' : 'notVerified')), row('sfRating', q.rating?.count ? ratingText(q.rating) : t('sfNoReviews')), row('sfWhole', x.sent ? t('sfOf', { n: q.whole, all: x.sent }) : '-'), row('sfAnswer', q.asked ? wait(q.answerHours) : t('sfNotAsked'))),
      h('p', null, h('a', { href: '#/reviews' }, t('navReviews'))))),
  h('div', { class: 'duo' }, x.regions.length ? bars('an-region', t('sfRegions'), x.regions.map((r) => [r.code ? placeName(r.code) : t('sfCities'), r.n, r.agreed ? t('sfAgreed', { n: r.agreed }) : null]), t('sfRegionsHint')) : null,
    whys.length ? bars('an-why', t('sfWhy'), whys.map(([state_, n]) => [t(`saWhy_${state_}`), n]), t('sfWhyHint')) : null, x.declines.length ? bars('an-no', t('sfDeclines'), x.declines.map((d) => [t(`tmWhy_${d.reason}`), d.n]), t('sfDeclinesHint')) : null)];
}
export async function analyticsPage() {
  const view = side(company());
  const picked = Number(new URLSearchParams(location.hash.split('?')[1] ?? '').get('months'));
  const months = [3, 6, 12].includes(picked) ? picked : 6;
  const [d, , results, times, own] = await Promise.all([api('GET', `${base()}/analytics?side=${view}&months=${months}`), loadReference(), view === 'buyer' ? api('GET', `${base()}/plan-results?months=${months}`) : null, view === 'buyer' ? api('GET', `${base()}/preparation-times?months=${months}`) : null, view === 'supplier' ? api('GET', `${base()}/supplier-figures?months=${months}`) : null]);
  const plan = results && planPanel(results), time = times && timePanel(times);
  const period = tabBar(t('anPeriod'), [3, 6, 12].map((n) => ({ href: `#/analytics?months=${n}`, text: t('anLast', { n }), current: n === months && 'page' })));
  const lead = h('p', { class: 'muted' }, t(view === 'buyer' ? 'anLeadBuyer' : 'anLeadSupplier'));
  if (view === 'buyer' ? !d.requests : !d.offers && !d.seen) {
    return page(t('navAnalytics'), lead, period, plan ?? '', time ?? '', h('div', { class: 'panel' }, h('p', null, t(view === 'buyer' ? 'anEmptyBuyer' : 'anEmptySupplier')),
      h('p', null, h('a', { href: view === 'buyer' ? '#/requests/new' : '#/feed' }, t(view === 'buyer' ? 'newRequest' : 'homeFeed')))));
  }
  const categories = d.categories.length ? bars('an-cat', t('anCategories'), d.categories.map((x) => [categoryName(x.code), x.n]), t(view === 'buyer' ? 'anCatBuyer' : 'anCatSupplier')) : null;
  const advice = (list) => (list.filter(Boolean).length ? h('section', { class: 'panel', 'aria-labelledby': 'an-advice' }, h('h2', { id: 'an-advice' }, t('anAdvice')), h('ul', null, list.filter(Boolean).map((x) => h('li', null, x)))) : null);
  if (view === 'buyer') {
    const saved = BigInt(d.savedMinor), none = d.requests - d.answered;
    return page(t('navAnalytics'), lead, period, h('ul', { class: 'tiles figures' },
      figure(String(d.requests), t('anRequests'), t('anRequestsWhy', { n: d.answered })),
      figure(tenth(d.offers / d.requests), t('anPerRequest'), t('anPerRequestWhy', { n: d.offers })),
      figure(wait(d.firstHours), t('anFirst'), t('anMedian')),
      figure(d.comparedLines ? money(String(saved < 0n ? -saved : saved)) : '-', t(saved < 0n ? 'anDearer' : 'anSaved'), t(d.comparedLines ? 'anSavedWhy' : 'anSavedNone', { n: d.comparedLines })),
      figure(money(d.agreedMinor), t('anAgreedSum'), t('anAgreedSumWhy'))),
    h('div', { class: 'duo' }, columns('an-months', t('anByMonth'), d.byMonth, [t('anSerRequests'), t('anSerOffers')]),
    bars('an-way', t('anWay'), [[t('anWayPublished'), d.requests], [t('anWayAnswered'), d.answered, share(d.answered, d.requests)], [t('anWayAgreed'), d.agreed, share(d.agreed, d.requests)]])), plan ?? '', h('div', { class: 'duo' }, categories, advice([none > 0 && t('anTipNone', { n: none }), d.offers / d.requests < 3 && t('anTipFew'), d.answered > d.agreed && t('anTipDecide', { n: d.answered - d.agreed })])), time ?? '');
  }
  const missed = Math.max(0, d.seen - d.offers);
  return page(t('navAnalytics'), lead, period, h('ul', { class: 'tiles figures' },
    figure(String(d.offers), t('anSent'), t('anSentWhy', { n: d.seen })),
    figure(share(d.agreed, d.offers), t('anWin'), t('anWinWhy', { n: d.agreed })),
    figure(wait(d.firstHours), t('anReply'), t('anMedian')),
    figure(money(d.offersMinor), t('anOfferSum'), t('anOfferSumWhy')),
    figure(money(d.agreedMinor), t('anWonSum'), t('anWonSumWhy'))),
  h('div', { class: 'duo' }, columns('an-months', t('anByMonth'), d.byMonth, [t('anSerSent'), t('anSerWon')]),
  bars('an-way', t('anWay'), [[t('anWaySeen'), d.seen], [t('anWaySent'), d.offers, share(d.offers, d.seen)], [t('anWayWon'), d.agreed, share(d.agreed, d.offers)]])),
  h('div', { class: 'duo' }, categories, advice([missed > 0 && t('anTipMissed', { n: missed }), d.firstHours > 24 && t('anTipSlow'), d.offers >= 5 && d.agreed / d.offers < 0.1 && t('anTipWin')])), supplierPanels(own));
}