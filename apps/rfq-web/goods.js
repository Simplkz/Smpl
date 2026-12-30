// TAP-187: the goods a company asked for before, as they were written the last time. A line goes into a new request with its
// characteristics, so an earlier description serves as a template. Prices are not here: they are in "Prices" with their dates.
import { api, base, can, categoryName, company, dateText, loadReference, page, unitName } from './app.js';
import { badge, button, check, emptyBox, field, h, searchField, select, t, metric, metricStrip } from './ui.js';
import { hasResearch } from './preparation.js';
import { spelling } from './nomenclature.js';
import { startRequest } from './requests.js';

const PART = 50;
export async function goodsPage() {
  const c = company();
  if (!c.isBuyer) return page(t('navGoods'), h('p', null, t('buyerOnly')));
  const [{ items, left }] = await Promise.all([api('GET', `${base()}/request-goods`), loadReference()]);
  const buys = can('buy'), other = hasResearch(c) ? h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: '#/research/list' }, t('bwCheckList')), h('a', { class: 'btn btn-secondary', href: '#/research/history' }, t('navHistory'))) : null;
  if (!items.length) return page(t('navGoods'), h('p', { class: 'muted' }, t('bwGoodsLead')), emptyBox(t('bwGoodsEmpty'), buys ? h('a', { class: 'btn', href: '#/new' }, t('topCreate')) : null), other);
  // Names that differ only in the way of writing may be the same goods: a person decides, nothing is joined.
  const same = new Map();
  items.forEach((x) => { x.key = `${spelling(x.name)}|${x.unit}`; same.set(x.key, (same.get(x.key) ?? 0) + 1); });
  const alike = (x) => same.get(x.key) > 1;
  const chosen = new Set(), body = h('ul', { class: 'cards rows' }), status = h('p', { class: 'hint', role: 'status' }), more = button(t('showMore'), { class: 'btn btn-secondary' });
  const make = button('', { hidden: true, onclick: () => take(items.filter((x) => chosen.has(x))) });
  /** The quantity of an earlier request is not a wish of today: it is left for the buyer. */
  const take = (list) => startRequest({ items: list.slice(0, 50).map(({ name, brand, model, specs, unit, analogsAllowed }) => ({ name, brand, model, specs, unit, analogsAllowed, qty: '' })), categoryCode: list[0].categoryCode }, false, undefined, 'bwFromGoods');
  const say = () => { make.hidden = !chosen.size; make.textContent = t('bwMake', { n: chosen.size }); };
  const row = (x) => {
    const tick = h('input', { name: 'goods', checked: chosen.has(x), onchange: () => { if (tick.checked) chosen.add(x); else chosen.delete(x); say(); } });
    const words = [x.brand, x.model].filter(Boolean).join(', ');
    return h('li', { class: 'card goods-card' }, h('div', null, h('h2', null, x.name), h('p', { class: 'badges' }, alike(x) ? badge('warn', t('bwAlike')) : null),
      h('p', { class: 'meta' }, h('span', null, categoryName(x.categoryCode)), words ? h('span', null, words) : null, h('span', null, `${t('unit')}: ${unitName(x.unit)}`), h('span', null, t('bwTimes', { n: x.times })),
        h('span', null, `${t('bwLast')}: `, h('a', { href: `#/requests/${x.requestId}` }, x.publicNo), `, ${dateText(x.at)}`)), x.specs ? h('p', { class: 'hint' }, x.specs) : null),
    buys ? h('div', { class: 'actions' }, check(t('bwPick'), tick), button(t('bwToRequest'), { class: 'btn btn-secondary', 'aria-label': `${t('bwToRequest')}: ${x.name}`, onclick: () => take([x]) })) : null);
  };
  const codes = [...new Set(items.map((x) => x.categoryCode))].map((x) => [x, categoryName(x)]).sort((a, b) => a[1].localeCompare(b[1]));
  const find = h('form', { class: 'panel goods-find', role: 'search', novalidate: true }, searchField(t('bwFind'), 'q', ''), codes.length > 1 ? field(t('category'), select('category', [['', t('allCategories')], ...codes], '')) : null,
    items.some(alike) ? check(t('bwOnlyAlike'), h('input', { name: 'alike' })) : null);
  let shown = PART;
  const draw = () => {
    const words = find.q.value.trim().toLocaleLowerCase('ru').split(/\s+/).filter(Boolean), code = find.elements.category?.value, only = find.elements.alike?.checked;
    let found = items.filter((x) => { const text = [x.name, x.brand, x.model, x.specs].filter(Boolean).join(' ').toLocaleLowerCase('ru'); return words.every((w) => text.includes(w)) && (!code || x.categoryCode === code) && (!only || alike(x)); });
    if (only) found = [...found].sort((a, b) => a.key.localeCompare(b.key));
    body.replaceChildren(...found.slice(0, shown).map(row));
    status.textContent = found.length === items.length ? t('rhGoods', { n: items.length }) : t('rhFound', { n: found.length, all: items.length });
    more.hidden = found.length <= shown;
  };
  find.addEventListener('submit', (event) => event.preventDefault());
  for (const kind of ['input', 'change']) find.addEventListener(kind, () => { shown = PART; draw(); });
  more.addEventListener('click', () => { const next = shown; shown += PART; draw(); body.children[next]?.querySelector('a, button').focus(); });
  draw();
  say();
  page(t('navGoods'), h('p', { class: 'muted' }, t('bwGoodsLead')), other, metricStrip(t('navGoods'), [metric(t('gdLines'), String(items.length), null, { plain: true }), metric(t('spCategories'), String(new Set(items.map((x) => x.categoryCode)).size), null, { plain: true }), metric(t('gdAgain'), String(items.filter((x) => x.times > 1).length), null, { plain: true }), metric(t('gdAlike'), String(items.filter(alike).length), null, { plain: true })], true), find, h('div', { class: 'actions goods-make' }, make), status, body, h('div', { class: 'actions' }, more), left ? h('p', { class: 'hint' }, t('rhLeft', { n: left })) : null);
}
