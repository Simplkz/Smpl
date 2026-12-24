// TAP-099: the figures of the open cabinet. The numbers come ready from the server (rfq_analytics); a supplier never sees the
// prices of others. Every chart has its values in a table as well, so nothing depends on colour or on a pointer.
import { api, base, categoryName, company, h, loadReference, money, page, state, t } from './app.js';
import { side } from './cabinet.js';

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
const figure = (value, name, why) => h('li', { class: 'tile' }, h('span', null, name), h('b', null, value), h('span', { class: 'hint' }, why));

export async function analyticsPage() {
  const view = side(company());
  const picked = Number(new URLSearchParams(location.hash.split('?')[1] ?? '').get('months'));
  const months = [3, 6, 12].includes(picked) ? picked : 6;
  const [d] = await Promise.all([api('GET', `${base()}/analytics?side=${view}&months=${months}`), loadReference()]);
  const period = h('nav', { class: 'tabs', 'aria-label': t('anPeriod') }, [3, 6, 12].map((n) => h('a', { class: 'btn btn-secondary', href: `#/analytics?months=${n}`, 'aria-current': n === months ? 'page' : null }, t('anLast', { n }))));
  const lead = h('p', { class: 'muted' }, t(view === 'buyer' ? 'anLeadBuyer' : 'anLeadSupplier'));
  if (view === 'buyer' ? !d.requests : !d.offers && !d.seen) {
    return page(t('navAnalytics'), lead, period, h('div', { class: 'panel' }, h('p', null, t(view === 'buyer' ? 'anEmptyBuyer' : 'anEmptySupplier')),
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
    columns('an-months', t('anByMonth'), d.byMonth, [t('anSerRequests'), t('anSerOffers')]),
    bars('an-way', t('anWay'), [[t('anWayPublished'), d.requests], [t('anWayAnswered'), d.answered, share(d.answered, d.requests)], [t('anWayAgreed'), d.agreed, share(d.agreed, d.requests)]]),
    categories, advice([none > 0 && t('anTipNone', { n: none }), d.offers / d.requests < 3 && t('anTipFew'), d.answered > d.agreed && t('anTipDecide', { n: d.answered - d.agreed })]));
  }
  const missed = Math.max(0, d.seen - d.offers);
  return page(t('navAnalytics'), lead, period, h('ul', { class: 'tiles figures' },
    figure(String(d.offers), t('anSent'), t('anSentWhy', { n: d.seen })),
    figure(share(d.agreed, d.offers), t('anWin'), t('anWinWhy', { n: d.agreed })),
    figure(wait(d.firstHours), t('anReply'), t('anMedian')),
    figure(money(d.offersMinor), t('anOfferSum'), t('anOfferSumWhy')),
    figure(money(d.agreedMinor), t('anWonSum'), t('anWonSumWhy'))),
  columns('an-months', t('anByMonth'), d.byMonth, [t('anSerSent'), t('anSerWon')]),
  bars('an-way', t('anWay'), [[t('anWaySeen'), d.seen], [t('anWaySent'), d.offers, share(d.offers, d.seen)], [t('anWayWon'), d.agreed, share(d.agreed, d.offers)]]),
  categories, advice([missed > 0 && t('anTipMissed', { n: missed }), d.firstHours > 24 && t('anTipSlow'), d.offers >= 5 && d.agreed / d.offers < 0.1 && t('anTipWin')]));
}