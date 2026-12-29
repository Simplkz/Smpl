// TAP-180: a landmark from the official statistics - the average price of producers for the group of goods nearest to the need. It stands
// apart from the prices of the research: a group is wider than one article, and an average is not an offer.
import { api, dateText, money } from './app.js';
import { h, noteBox, t } from './ui.js';
import { path } from './preparation.js';

const price = (minor, unit) => `${money(minor)} / ${t(`osUnit_${unit}`)}`;

/** Fills itself; stays hidden when the source has never answered. */
export function statisticsBox(title) {
  const list = h('div', null), box = h('section', { class: 'panel', hidden: true, 'data-statistics': '', 'aria-label': t('osTitle') }, h('h2', null, t('osTitle')), list);
  api('GET', `${path('statistics')}?title=${encodeURIComponent(title.slice(0, 200))}`).then(({ period, published, old, items, source, page }) => {
    if (!period) return;
    list.replaceChildren(...(items.length ? items.map((x) => h('div', { class: 'os-item' },
      h('h3', { lang: 'ru' }, x.name),
      h('p', { class: 'os-price' }, x.country ? price(x.country, x.unit) : t('osNoCountry'), x.country ? h('span', { class: 'hint' }, ` ${t('osCountry')}`) : null),
      x.regions.length ? h('details', null, h('summary', null, t('osRegions', { n: x.regions.length })), h('ul', { class: 'rs-lines' }, x.regions.map(([name, minor]) => h('li', null, h('span', { lang: 'ru' }, name), `: ${price(minor, x.unit)}`)))) : null)) : [h('p', null, t('osNone'))]),
    h('p', { class: 'hint' }, t('osNote')),
    h('p', { class: 'hint' }, `${t('osPeriod', { month: `${period.slice(5, 7)}.${period.slice(0, 4)}`, day: dateText(published) })} · ${t('osSource')}: `, h('a', { href: page, target: '_blank', rel: 'noopener noreferrer' }, h('span', { lang: 'ru' }, source))),
    ...(old ? [noteBox('warn', t('osOld'))] : []));
    box.hidden = false;
  }).catch(() => {}); // a landmark only: the prices of the company work without it
  return box;
}
/** The same behind a button of its own, for the page of a research: asked for only when it is opened. */
export function statisticsPanel(title) {
  const place = h('div', null), box = h('details', { class: 'panel' }, h('summary', null, t('osTitle')), place);
  let asked = '';
  box.addEventListener('toggle', () => {
    const now = title().trim();
    if (!box.open || now === asked) return;
    asked = now;
    place.replaceChildren(now.length < 2 ? h('p', null, t('osName')) : Object.assign(statisticsBox(now), { className: '' }));
  });
  return box;
}
