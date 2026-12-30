// TAP-189: around the decision of a purchase - where every price and characteristic comes from, the assistant's answers in words, and what
// has happened. A source is only what the purchase really has: an offer, an answer by a link with its files, a document the supplier named.
import { api, base, dateText, dateTimeText, errorText, money, unitName } from './app.js';
import { badge, button, emptyBox, failedBox, fitMark, h, input, field, modal, skeleton, sourceView, t } from './ui.js';
import { answer, match, QUESTIONS } from './copilot.js';
import { documentsText } from './deals.js';
import { GUEST_FROM, guestName, isGuest, loadGuests } from './guests.js';
import { fileList } from './requirements.js';
import { answerTo, pointState, specPoints } from './specs.js';

export const supplierName = (n) => (isGuest(n) ? guestName(n) : t('supplierN', { n }));
const POINT = { meets: 'ok', differs: 'no', check: 'ask', unknown: 'ask', said: 'none' };
const plainQty = (value) => String(Number(value));

// ---------- Sources ----------
/** The sources of the page of a decision: { offers, answers, prices }. */
export const sourcesOf = (x) => ({ offers: x.sources, prices: x.prices, answers: x.fits.flatMap((f) => f.points.map((p) => ({ lineNo: f.lineNo, supplierNo: f.supplierNo, name: p.name, given: p.given, state: p.state, document: f.document }))) });
/** The same out of the comparison of a request. */
export function sourcesOfComparison(r, comparison) {
  const answers = [];
  for (const line of comparison.lines) for (const x of line.offers ?? []) for (const p of specPoints(r.items.find((i) => i.lineNo === line.lineNo)?.specs)) {
    const said = answerTo(x.analogParams, p.asked);
    answers.push({ lineNo: line.lineNo, supplierNo: x.supplierNo, name: p.name, given: said?.value ?? null, state: x.analog ? pointState(p.asked, said) : 'said', document: x.analogDocument ?? null });
  }
  return { offers: comparison.offers.map((o) => ({ supplierNo: o.supplierNo, version: o.version, submittedAt: o.submittedAt, validUntil: o.validUntil, documents: o.documents, files: o.files })), answers,
    prices: comparison.lines.map((l) => ({ lineNo: l.lineNo, name: l.name, offers: (l.offers ?? []).filter((x) => x.unitPriceMinor !== null) })) };
}
/** The whole of one source in a window beside the page: the purchase stays where it is. */
export function openSource(id, all, no) {
  const o = all.offers.find((x) => x.supplierNo === no), files = h('div');
  if (!o) return;
  const points = all.answers.filter((a) => a.supplierNo === no), named = [...new Set(points.map((a) => a.document).filter(Boolean))];
  const node = modal({ head: `${t('srSource')}: ${supplierName(no)}`, side: true, onclose: () => node.remove() },
    sourceView({ note: t('cpWord'), rows: [[t('srKind'), t(isGuest(no) ? 'srLink' : 'cpSourceOffer')], [t('srVersion'), String(o.version)], o.submittedAt && [t('cpGiven'), dateTimeText(o.submittedAt)], o.validUntil && [t('validUntil'), dateTimeText(o.validUntil)],
      [t('srDocs'), documentsText(o)], named.length ? [t('eqDocument'), named.join('; ')] : null] }),
    named.length || o.documents?.length ? h('p', { class: 'hint' }, t('srNamed')) : null, files,
    h('h3', null, t('srPrices')), h('ul', { class: 'dc-lines' }, all.prices.flatMap((l) => l.offers.filter((x) => x.supplierNo === no).map((x) => h('li', null, h('span', null, `${l.lineNo}. ${l.name}`), h('strong', null, money(x.unitPriceMinor)))))),
    points.length ? [h('h3', null, t('srPoints')), h('ul', { class: 'sr-points' }, points.map((p) => h('li', null, h('span', null, `${p.lineNo}. ${p.name}`), h('span', { class: 'hint' }, p.state === 'said' ? t('cpFit_asked') : p.given ?? t('eq_unknown')), fitMark(POINT[p.state], t(p.state === 'said' ? 'srSaid' : `eq_${p.state}`)))))] : null,
    h('div', { class: 'actions' }, button(t('dockClose'), { class: 'btn btn-secondary', onclick: () => node.close() })));
  document.body.append(node);
  node.showModal();
  if (o.files?.length) files.append(h('h3', null, t('srFiles')), fileList(o.files, `${base()}/requests/${id}/offer-files`));
  if (isGuest(no)) Promise.resolve(loadGuests(id)).then((guests) => {
    const list = guests?.items?.find((g) => g.no === no - GUEST_FROM)?.files ?? [];
    if (list.length) files.append(h('h3', null, t('srFiles')), h('ul', { class: 'sa-list' }, list.map((f) => h('li', null, h('a', { href: `${base()}/requests/${id}/guest-answers/files/${f.id}`, download: '' }, f.name)))));
  });
}
export function sourcesPanel(id, all) {
  return h('section', { class: 'panel', 'data-sources': '' }, h('h2', null, t('srTitle')), h('p', { class: 'hint' }, t('srHint')), all.offers.length ? h('table', { class: 'stack' },
    h('thead', null, h('tr', null, ['dcSupplier', 'srKind', 'cpGiven', 'validUntil', 'srDocs', 'srSource'].map((key) => h('th', { scope: 'col' }, t(key))))),
    h('tbody', null, all.offers.map((o) => h('tr', null, h('th', { scope: 'row', 'data-label': t('dcSupplier') }, supplierName(o.supplierNo)), h('td', { 'data-label': t('srKind') }, `${t(isGuest(o.supplierNo) ? 'srLink' : 'cpSourceOffer')}, ${t('cpVersion', { n: o.version })}`),
      h('td', { 'data-label': t('cpGiven') }, o.submittedAt ? dateText(o.submittedAt) : '-'), h('td', { 'data-label': t('validUntil') }, o.validUntil ? dateText(o.validUntil) : '-'), h('td', { 'data-label': t('srDocs') }, documentsText(o)),
      h('td', { 'data-label': t('srSource') }, button(t('srOpen'), { class: 'link-btn', 'aria-label': `${t('srOpen')}: ${supplierName(o.supplierNo)}`, onclick: () => openSource(id, all, o.supplierNo) })))))) : emptyBox(t('noOffers')));
}

// ---------- The assistant of the purchase ----------
const NOTE = { prepay: 1, no_warranty: 1, to_order: 1, no_vat: 1, pickup: 1, soon_over: 1, after_need: 1, outdated: 1, expired: 1, unverified: 1, payment_unknown: 1, warranty_unknown: 1, documents_unknown: 1, stock_unknown: 1, fit_unknown: 1, incomplete: 1 };
export const notesText = (list) => list.filter((code) => NOTE[code]).map((code) => t(`dcNote_${code}`)).join(', ');
function words({ key, vars }) {
  const v = { ...vars };
  if (v.who) v.who = v.who.map(supplierName).join(', ');
  for (const name of ['sum', 'sum2']) if (v[name] !== undefined) v[name] = money(v[name]);
  if (v.codes) v.codes = notesText(v.codes);
  if (v.reason) v.reason = t(`dcOut_${v.reason}`);
  if (v.left) v.left = t(`dcLeft_${v.left}`);
  if (v.open) v.open = v.open.map((code) => t(`dcOpen_${code}`)).join('; ');
  if (v.rules) v.rules = v.rules.map((name) => t(`dcRelax_${name}`)).join('; ');
  if (v.way) v.way = t(`dcWhy_${v.way}`, { w: '' });
  if (v.n !== undefined) v.n = String(v.n);
  return t(key, v);
}
/** get(): the count on the page and the chosen way; more(): the same count with a fifth more of everything. The assistant changes nothing. */
export function copilotPanel(id, { get, more }) {
  const out = h('div', { class: 'co-out', 'aria-live': 'polite' }), chips = QUESTIONS.map((q) => button(t(`coQ_${q}`), { class: 'chip', 'data-q': q, onclick: () => say(q) }));
  let turn = 0;
  async function say(q) {
    const mine = ++turn, { x, kind } = get();
    for (const chip of chips) chip.setAttribute('aria-pressed', String(chip.dataset.q === q));
    let bigger = null;
    if (q === 'more' && x.options.cheapest) {
      out.replaceChildren(skeleton(2));
      try { bigger = await more(); } catch (error) { if (mine === turn) out.replaceChildren(failedBox(errorText(error), () => say(q))); return; }
      if (mine !== turn) return;
    }
    const all = sourcesOf(x);
    out.replaceChildren(h('h3', null, t(`coQ_${q}`)), h('ul', { class: 'co-list' }, answer(q, x, { kind, bigger }).map((s) => h('li', { 'data-kind': s.kind }, badge({ fact: 'ok', count: 'brand', guess: 'warn', advice: '' }[s.kind], t(`coKind_${s.kind}`)), h('span', null, words(s), s.kind === 'fact' && s.vars.who?.length === 1 ? [' ', button(t('srSource'), { class: 'link-btn', 'aria-label': `${t('srSource')}: ${supplierName(s.vars.who[0])}`, onclick: () => openSource(id, all, s.vars.who[0]) })] : null)))));
  }
  const text = input('coAsk', 'text', '', { maxlength: 200, autocomplete: 'off' }), form = h('form', { novalidate: true, class: 'co-form' }, field(t('coAsk'), text), h('button', { type: 'submit', class: 'btn btn-secondary' }, t('coGo')));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const q = match(text.value);
    if (q) return say(q);
    for (const chip of chips) chip.setAttribute('aria-pressed', 'false');
    out.replaceChildren(h('p', null, t('coUnknown')));
  });
  return h('section', { class: 'panel', 'data-copilot': '' }, h('h2', null, t('coTitle')), h('p', { class: 'hint' }, t('coHint')), h('div', { class: 'chips' }, chips), form, out);
}

// ---------- The history of the purchase ----------
const person = (x) => (x?.me ? t('rsYou') : x?.name ?? t('apGone'));
function eventText(e) {
  const who = e.supplierNo ? supplierName(e.supplierNo) : '';
  switch (e.what) {
    case 'offer': return `${who}: ${t('trOffer')}${e.totalMinor ? `, ${money(e.totalMinor)}` : ''}`;
    case 'offer_changed': return `${who}: ${t('trOfferChanged', { n: e.version })}${e.totalMinor ? `, ${e.wasMinor && e.wasMinor !== e.totalMinor ? `${money(e.wasMinor)} \u2192 ` : ''}${money(e.totalMinor)}` : ''}`;
    case 'offer_withdrawn': return `${who}: ${t('trWithdrawn')}`;
    case 'decision': return `${t('trDecision', { n: e.no })}: ${t(`dcKind_${e.kind}`)}, ${money(e.totalMinor)}. ${person(e.by)}`;
    case 'paid': return `${t('trPaid', { n: e.no })}: ${money(e.totalMinor)}. ${person(e.by)}`;
    case 'revision': return t('trRevision', { n: e.no });
    default: return `${t('trDecision', { n: e.no })}: ${t(`dcSt_${e.what}`)}${e.remark ? `. ${e.remark}` : ''}. ${person(e.by)}`;
  }
}
const changeText = (c) => `${c.lineNo}. ${c.name}: ${c.what === 'qty' ? `${plainQty(c.was)} \u2192 ${plainQty(c.now)} ${unitName(c.unit)}` : t(`trLine_${c.what}`)}`;
export function trailPanel(id) {
  const body = h('div'), load = async () => {
    body.replaceChildren(skeleton(4));
    try {
      const { events } = await api('GET', `${base()}/requests/${id}/trail`);
      body.replaceChildren(events.length ? h('ol', { class: 'trail' }, events.map((e) => h('li', { 'data-what': e.what }, h('time', { datetime: e.at, class: 'hint' }, dateTimeText(e.at)), h('div', null, eventText(e), e.changes ? h('ul', { class: 'dc-list' }, e.changes.length ? e.changes.map((c) => h('li', null, changeText(c))) : h('li', null, t('trTermsOnly'))) : null)))) : h('p', null, t('trNone')));
    } catch (error) { body.replaceChildren(failedBox(errorText(error), load)); }
  };
  load();
  return h('section', { class: 'panel', 'data-trail': '' }, h('h2', null, t('trTitle')), h('p', { class: 'hint' }, t('trHint')), body);
}
