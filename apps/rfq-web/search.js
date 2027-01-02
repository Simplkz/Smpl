import { intentPanel } from './intent.js';
// TAP-148: "find prices". One phrase becomes a question with characteristics; the server looks through the company's own sources and says
// of every result whether it fits, how far it may be believed and how fresh it is - three answers, never one mark. Nothing is sent anywhere.
import { act, api, can, categoryName, cityName, company, dateText, dateTimeText, go, loadReference, money, named, page, setFlash, state, submitting, unitName } from './app.js';
import { announce, badge, button, check, field, h, input, metric, metrics, noteBox, select, t } from './ui.js';
import { categoryIndex } from './categories.js';
import { takeList } from './early.js';
import { parseNeed } from './need.js';
import { readQty } from './paste.js';
import { categorySelect, closed, hasResearch, path } from './preparation.js';
import { startRequest } from './requests.js';
import { showItemErrors } from './shared.js';
import { statisticsBox } from './statistics.js';


const comma = (value) => (state.lang === 'en' ? value : String(value ?? '').replace('.', ','));
const FIT = { full: 'ok', partial: 'ok', review: 'warn', insufficient: 'warn', no: '' };
const KIND = { quote: 'offer', catalog: 'catalog', contract: 'contract', purchase: 'own', plan: 'plan' };

export async function searchPage(id) {
  if (!hasResearch(company())) return closed();
  const [ref, about, { items: before }] = await Promise.all([loadReference(), api('GET', path('about')), api('GET', path('search'))]);
  const old = id ? before.find((x) => x.id === id) : null, index = categoryIndex(ref.categories), touched = new Set();
  const typed = old ? '' : takeList().split('\n')[0];
  const what = h('textarea', { name: 'needText', rows: 2, maxlength: 1000, placeholder: t('rqExample') }, typed);
  const title = input('title', 'text', old?.query.title ?? '', { maxlength: 200 }), qty = input('qty', 'text', comma(old?.query.qty ?? ''), { inputmode: 'decimal', maxlength: 20 });
  const unit = select('unit', [['', t('rdChoose')], ...ref.units.map((u) => [u.code, named(u.name)])], old?.query.unit ?? ''), category = categorySelect(ref, old?.query.category ?? '');
  const doubt = h('p', { class: 'hint', role: 'status' });
  const rows = h('div', { class: 'se-lines' }), out = h('div', { tabindex: '-1' });
  let lines = [], place = '';

  const lineRow = (x) => {
    const label = x.label ?? x.name, value = input('lineValue', 'text', x.value ?? '', { maxlength: 500, placeholder: x.unit ?? null }), must = h('input', { name: 'lineMust', checked: x.must ?? true });
    const row = { name: x.name, unit: x.unit, value, must };
    row.node = h('div', { class: 'se-line' }, field(x.unit ? `${label}, ${x.unit}` : label, value), check(t('rsMust'), must));
    must.setAttribute('aria-label', `${t('rsMust')}: ${label}`);
    return row;
  };
  const draw = (next) => { lines = next.map(lineRow); rows.replaceChildren(...lines.map((x) => x.node)); rows.hidden = !lines.length; };
  const label = (name) => { const row = Object.values(about.templates).flat().find((y) => y.ru === name); return row ? named(row) : name; };
  const wanted = (points) => {
    const rest = (about.templates[category.value] ?? []).filter((x) => !points.some((p) => p.name === x.ru));
    return [...points.map((x) => ({ ...x, label: label(x.name) })), ...rest.map((x) => ({ name: x.ru, unit: x.unit, label: named(x), must: true }))];
  };
  const read = () => {
    const x = parseNeed(what.value, { units: ref.units, cities: ref.cities, index, templates: about.templates });
    for (const [control, value] of [[title, x.title], [qty, comma(x.qty)], [unit, x.unit], [category, x.category]]) if (!touched.has(control.name)) control.value = value;
    place = x.cityCode;
    doubt.textContent = x.unsureUnit ? t(x.unsureSize ? 'rqSize' : 'rqUnit') : '';
    draw(wanted(x.points));
  };
  const answers = () => lines.filter((x) => x.value.value.trim()).map((x) => ({ name: x.name, value: x.value.value.trim(), ...(x.unit ? { unit: x.unit } : {}), must: x.must.checked }));
  what.addEventListener('input', read);
  for (const control of [title, qty, unit, category]) control.addEventListener('change', (e) => { if (e.isTrusted) touched.add(control.name); });
  category.addEventListener('change', () => { touched.add('categoryCode'); draw(wanted(answers())); });

  const form = h('form', { novalidate: true, class: 'panel' }, field(t('lbLabel'), what, { hint: t('rqWhatHint') }),
    intentPanel(ref, (items, city, terms, selected) => {
      const x = items[selected];
      for (const [control,value] of [[title,x.name],[qty,comma(x.qty)],[unit,x.unit],[category,x.category]]) if (!touched.has(control.name)) control.value = value;
      place = city ?? '';
      draw(wanted(x.points)); doubt.textContent = '';
      return true;
    }, what), field(t('rqTitle'), title),
    h('div', { class: 'grid2' }, field(t('qty'), qty, { optional: true }), field(t('unit'), unit)), doubt, field(t('category'), category, { optional: true }),
    h('fieldset', null, h('legend', null, t('sePoints')), h('p', { class: 'hint' }, t('sePointsHint')), rows),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('seFind'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const amount = qty.value.trim() ? readQty(qty.value) : '', errors = [];
    if (title.value.trim().length < 3) errors.push({ control: title, label: t('rqTitle'), message: t('errRequired') });
    if (!unit.value) errors.push({ control: unit, label: t('unit'), message: t('errRequired') });
    if (amount === null) errors.push({ control: qty, label: t('qty'), message: t('errField') });
    if (errors.length) return showItemErrors(form, errors);
    submitting(form, async () => {
      const found = await api('POST', path('search'), { title: title.value.trim(), category: category.value, unit: unit.value, ...(amount ? { qty: amount } : {}), lines: answers() });
      out.replaceChildren(...results(found));
      out.focus();
    }, 0);
  });

  /** One result: what it is, three separate answers, the reasons, and where it lies. */
  const card = (x, chosen) => {
    const why = x.check.points.filter((p) => p.state !== 'meets'), can1 = x.admitted && x.date && x.unitMinor && x.seller;
    const box = h('input', { name: 'take', value: x.id });
    box.addEventListener('change', () => { if (box.checked) chosen.add(x); else chosen.delete(x); });
    const seller = x.source === 'offers' ? t('seOfferOf', { x: x.seller }) : x.seller ?? t('seNoSeller');
    return h('li', { class: 'card', 'data-fit': x.check.fit }, h('h3', null, [x.name, x.brand, x.model].filter(Boolean).join(' ')),
      h('ul', { class: 'badges' }, h('li', null, badge(FIT[x.check.fit], t(`seFit_${x.check.fit}`))), h('li', null, badge('', t(`seClass_${x.priceClass}`))),
        x.freshness === 'fresh' ? null : h('li', null, badge('warn', t(`seFresh_${x.freshness}`)))),
      h('p', { class: 'se-price' }, x.unitMinor ? [h('strong', null, x.currency === 'KZT' ? money(x.unitMinor) : `${comma((Number(x.unitMinor) / 100).toFixed(2))} ${x.currency}`), ` / ${unitName(x.unit)}`] : t('seClass_on_request')),
      h('p', { class: 'meta' }, h('span', null, seller), h('span', null, x.date ? t('seDocDate', { date: dateText(x.date) }) : t('seNoDate')), x.region ? h('span', null, ref.cities.some((c) => c.code === x.region) ? cityName(x.region) : x.region) : null, x.repeats ? h('span', null, t('seRepeats', { n: x.repeats })) : null),
      h('p', { class: 'hint' }, `${t('seTrust')}: ${t(`seTrust_${x.trust.level}`)}. ${t(`seTrustWhy_${x.trust.why}`)}`),
      x.missing.length ? h('p', { class: 'hint' }, `${t('seMissing')}: ${x.missing.map((m) => t(`seMiss_${m}`)).join(', ')}`) : null,
      x.check.kind === 'differs' ? h('p', { class: 'se-why' }, t('seOtherKind')) : null,
      why.length ? h('ul', { class: 'se-why' }, why.map((p) => h('li', null, `${label(p.name)}: ${t(`sePoint_${p.state}`, { asked: p.asked, given: p.given ?? '' })}`))) : null,
      h('div', { class: 'actions' }, can1 && can('buy') ? check(t('seTake'), box) : null, x.href ? h('a', { href: x.href, 'aria-label': `${t('seOpen')}: ${x.name}` }, t('seOpen')) : null));
  };

  function results(found) {
    const chosen = new Set(), q = found.question, n = found.counts;
    const good = found.items.filter((x) => x.admitted), doubt = found.items.filter((x) => ['review', 'insufficient'].includes(x.check.fit)), no = found.items.filter((x) => x.check.fit === 'no');
    const list = (items) => h('ul', { class: 'cards' }, items.map((x) => card(x, chosen)));
    const outside = found.sources.filter((x) => x.outside), own = found.sources.filter((x) => !x.outside);
    const spec = q.lines.map((x) => ({ name: label(x.name).slice(0, 200), value: x.value, ...(x.unit ? { unit: x.unit } : {}), must: x.must, origin: 'need' }));
    const start = (event) => {
      if (!category.value || !q.qty) { announce(t('seNeedMore')); return showItemErrors(form, [[category, 'category', category.value], [qty, 'qty', q.qty]].filter(([, , ok]) => !ok).map(([control, key]) => ({ control, label: t(key), message: t('errRequired') }))); }
      act(event.target, async () => {
        const prices = [...chosen].map((x) => ({ kind: KIND[x.priceClass], source: (x.source === 'offers' ? t('seOfferOf', { x: x.seller }) : x.seller).slice(0, 300), date: x.date, priceMinor: x.unitMinor, qty: '1', unit: x.unit, vat: x.vat, delivery: x.delivery, match: 'same',
          ...(x.currency === 'KZT' ? {} : { currency: x.currency }), ...(x.validUntil ? { validUntil: x.validUntil } : {}), ...(x.qty ? { offered: x.qty } : {}) }));
        const made = await api('POST', path(), { title: q.title, categoryCode: category.value, context: 'commercial', prices, spec: { lines: spec }, need: { qty: q.qty, unit: q.unit, ...(place ? { place: cityName(place) } : {}) }, basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 } });
        setFlash(t('seStarted', { n: prices.length }));
        go(`#/research/${made.id}`);
      });
    };
    const ask = () => startRequest({ title: q.title, categoryCode: category.value, cityCode: place, partialAllowed: true, deliveryMode: 'any', paymentTerms: 'any',
      items: [{ name: q.title, qty: comma(q.qty ?? ''), unit: q.unit, specs: q.lines.map((x) => `${label(x.name)}: ${x.value}${x.unit ? ` ${x.unit}` : ''}${x.must ? '' : ` (${t('seWish')})`}`).join('; ').slice(0, 1000), analogsAllowed: true }] }, false);
    return [
      h('section', { class: 'panel', 'aria-labelledby': 'se-h' }, h('h2', { id: 'se-h' }, t('seResults')),
        metrics([['seFound', n.different], ['seSuitable', n.suitable], ['seSellers', n.sellers], ['seComparable', n.comparable]].map(([key, value]) => metric(t(key), String(value)))),
        own.filter((x) => x.status !== 'ok').map((x) => noteBox('warn', `${t(`seSource_${x.code}`)}: ${t(`seState_${x.status}`)}`)),
        h('details', null, h('summary', null, t('seSources')), h('ul', null, [...own, ...outside].map((x) => h('li', null, `${t(`seSource_${x.code}`)}: ${t(`seState_${x.status}`)}${x.status === 'ok' ? `, ${t('seN', { n: x.found })}` : ''}`))), h('p', { class: 'hint' }, t('seOutside')))),
      ...found.asks.map((a) => noteBox({ kind: 'warn', 'data-ask': '' }, h('p', null, t('seAsk', { name: label(a.name), value: `${a.value}${a.unit ? ` ${a.unit}` : ''}` })),
        h('div', { class: 'actions' }, [['seAtLeast', state.lang === 'kk' ? 'кемінде' : state.lang === 'en' ? 'at least' : 'не менее'], ['seExactly', state.lang === 'kk' ? 'дәл' : state.lang === 'en' ? 'exactly' : 'ровно']].map(([key, word]) => button(t(key), { class: 'btn btn-secondary', onclick: () => {
          const line = lines.find((x) => x.name === a.name);
          if (line) { line.value.value = `${word} ${a.value}`; form.requestSubmit(); }
        } }))))),
      h('h2', null, t('seSuitableTitle')), good.length ? list(good) : h('p', { class: 'panel' }, t(q.lines.some((x) => x.must) ? 'seNone' : 'seNoMust')),
      doubt.length ? h('details', { class: 'panel', open: !good.length }, h('summary', null, t('seDoubt', { n: doubt.length })), list(doubt)) : null,
      no.length ? h('details', { class: 'panel' }, h('summary', null, t('seNo', { n: no.length })), list(no)) : null,
      found.cut ? h('p', { class: 'hint' }, t('seCut', { n: found.cut })) : null,
      statisticsBox(q.title),
      can('buy') ? h('section', { class: 'panel' }, h('h2', null, t('seNext')), h('p', { class: 'hint' }, t('seNextHint')), h('div', { class: 'actions' }, button(t('seStart'), { onclick: start }), button(t('seRequest'), { class: 'btn btn-secondary', onclick: ask }))) : null,
    ].filter(Boolean);
  }

  const earlier = before.filter((x) => x.id !== id).slice(0, 20);
  page(t('seTitle'), h('p', { class: 'muted' }, t('seLead')), form, out, earlier.length ? h('details', { class: 'panel' }, h('summary', null, t('seBefore', { n: earlier.length })), h('ul', { class: 'cards' }, earlier.map((x) => h('li', { class: 'card' },
    h('h3', null, h('a', { href: `#/research/search/${x.id}` }, x.query.title)), h('p', { class: 'meta' }, h('span', null, dateTimeText(x.at)), x.query.category ? h('span', null, categoryName(x.query.category)) : null, h('span', null, `${t('seSuitable')}: ${x.outcome.suitable}`)),
    can('buy') ? h('div', { class: 'actions' }, button(t('seForget'), { class: 'btn btn-quiet', 'aria-label': `${t('seForget')}: ${x.query.title}`, onclick: (event) => act(event.target, () => api('DELETE', path(`search/${x.id}`))) })) : null)))) : null);
  if (old) { touched.add('title'); draw(wanted(old.query.lines)); lines.forEach((x) => { const was = old.query.lines.find((y) => y.name === x.name); if (was) x.must.checked = was.must; }); form.requestSubmit(); } else if (typed) read(); else draw([]);
}
