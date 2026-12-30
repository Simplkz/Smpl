// TAP-131, TAP-132: the decision of a purchase and its report. The server counts the ways under the buyer's rules; this page shows them,
// says why and what can go wrong, and keeps the one a person has chosen. Contacts are opened afterwards, with the consents they always need.
import { act, api, ApiError, base, can, dateText, dateTimeText, errorText, go, money, page, route, setFlash, soon, state, submitting, unitName } from './app.js';
import { announce, badge, button, check, decisionPanel, factList, failedBox, field, fitMark, h, input, noteBox, select, showErrors, skeleton, t, icon } from './ui.js';
import { loadContact, talksControl, talksPanel } from './agreements.js';
import { paymentText } from './deals.js';
import { reportHref } from './early.js';
import { copilotPanel, notesText, openSource, sourcesOf, sourcesPanel } from './evidence.js';
import { guestName, guestNext, isGuest, loadGuests } from './guests.js';
import { strict } from './legal.js';
import { fromMinor, toMinor } from './shared.js';
import { purchaseTrack, stageWays, verdictStep } from './workflow.js';


const KINDS = ['cheapest', 'single', 'fastest', 'fewest', 'terms', 'balanced', 'safest'];
const COSTS = ['trip', 'install', 'fee', 'other', 'service'];
const WEIGHTS = ['price', 'time', 'payment', 'suppliers'];
const marksText = (x) => WEIGHTS.map((name) => `${t(`dcW_${name}`).toLowerCase()} ${x[name]}`).join(', ');
const FLAGS = ['verified', 'noPrepay', 'pickup', 'documents', 'vatOnly', 'split'];
const DAYS = [1, 2, 3, 5, 7, 10, 14, 30];
const STATUS = { review: 'brand', approved: 'ok', returned: 'warn' };
const at = (id, rest = '') => `${base()}/requests/${id}/decision${rest}`;
export const decisionHref = (id) => `#/requests/${id}/decision`;
const supplier = (n) => (isGuest(n) ? guestName(n) : t('supplierN', { n }));
const days = (n) => t('leadDaysShort', { n });
const qty = (value) => String(Number(value)).replace('.', state.lang === 'en' ? '.' : ',');
const size = (x) => (x < 0n ? -x : x).toString();
/** One total against another in words: nothing here is called a saving. */
function apart(other, own) {
  const d = BigInt(other) - BigInt(own);
  return d === 0n ? t('dcSame') : t(d > 0n ? 'dcMore' : 'dcLess', { sum: money(size(d)) });
}
/** The last decision of every request, for the list of purchases. */
export const loadDecisions = () => api('GET', `${base()}/decisions`).then((x) => new Map(x.items.map((d) => [d.requestId, d])), () => new Map());

// ---------- What stands in both pages ----------
function sharesList(option) {
  return option.suppliers.map((s) => h('section', { class: 'panel dc-share', 'aria-label': supplier(s.supplierNo) },
    h('h3', null, supplier(s.supplierNo), ' ', s.verified ? badge('ok', t('verified')) : badge('warn', t('dcNotVerified'))),
    h('p', { class: 'meta' }, h('span', null, h('strong', null, money(s.totalMinor))), h('span', null, `${t('deliveryCost')}: ${s.deliveryMode === 'pickup' ? t('odPickup') : money(s.deliveryCostMinor)}`), s.discountMinor ? h('span', null, `${t('dcCutSum')}: -${money(s.discountMinor)}`) : null, h('span', null, days(s.leadDays)),
      h('span', null, `${t('tmPayment')}: ${paymentText(s)}`), h('span', null, `${t('validUntil')}: ${dateText(s.validUntil)}`)),
    h('ul', { class: 'dc-lines' }, s.lines.map((x) => h('li', null, h('span', null, `${x.lineNo}. ${x.name}`, x.analog ? h('span', { class: 'hint' }, ` (${t('analog')}${x.analogNote ? `: ${x.analogNote}` : ''})`) : null),
      h('span', { class: 'hint' }, `${qty(x.qty)} ${unitName(x.unit)} \u00d7 ${money(x.unitPriceMinor)}`), h('strong', null, money(x.lineTotalMinor)))))));
}
const excludedText = (list) => list.map((x) => `${supplier(x.supplierNo)} (${t(`dcOut_${x.reason}`)})`).join(', ');
function whyList(kind, x) {
  const asked = [...FLAGS.slice(0, 2).filter((name) => x.rules[name]).map((name) => t(`dcRule_${name}`)), x.rules.maxDays === null ? null : t('dcWithin', { n: x.rules.maxDays }), t(x.rules.pickup ? 'dcRule_pickup' : 'dcNoPickup'), x.rules.documents ? t('dcRule_documents') : null, x.rules.vatOnly ? t('dcRule_vatOnly') : null, x.rules.split ? t('dcRule_split') : null, x.rules.budgetMinor ? t('dcBudgetTo', { sum: money(x.rules.budgetMinor) }) : null, ...(x.rules.costs ?? []).filter((c) => c.minor !== '0').map((c) => `${supplier(c.supplierNo)}: ${t(`dcCost_${c.kind}`).toLowerCase()} ${money(c.minor)}`), x.rules.minWarranty ? t('dcWarrantyFrom', { n: x.rules.minWarranty }) : null, x.rules.receivingMinor ? t('dcReceivingIs', { sum: money(x.rules.receivingMinor) }) : null,
    ...(x.rules.extras ?? []).map((e) => `${supplier(e.supplierNo)}: ${[e.minMinor ? t('dcLeast', { sum: money(e.minMinor) }) : null, e.percent ? t('dcCut', { p: e.percent, sum: money(e.fromMinor ?? '0') }) : null].filter(Boolean).join(', ')}`)].filter(Boolean);
  const option = x.option ?? x.options[kind];
  return h('ul', { class: 'dc-list' }, h('li', null, t(`dcWhy_${kind}`, { w: x.rules.weights ? marksText(x.rules.weights) : '' })), option.points ? h('li', null, t('dcFar', { w: marksText(option.points) })) : null, option.pros?.length ? h('li', null, `${t('dcPros')}: ${option.pros.map((p) => t(`dcPro_${p}`)).join(', ')}`) : null, h('li', null, t('dcAnswers', { n: x.answers, m: x.considered })), x.limited ? h('li', null, t('dcLimited', { n: x.limited })) : null,
    h('li', null, `${t('dcRules')}: ${asked.join('; ')}`), x.whole ? h('li', null, t('dcWhole')) : null, x.approx ? h('li', { 'data-approx': '' }, t('dcApprox')) : null, x.excluded.length ? h('li', null, `${t('dcExcluded')}: ${excludedText(x.excluded)}`) : null);
}
const risksList = (option) => (option.risks.length ? h('ul', { class: 'dc-list' }, option.risks.map((r) => h('li', null, t(`dcRisk_${r}`)))) : h('p', null, t('dcNoRisks')));
function savingsText(x) {
  if (!x?.compared) return [h('p', null, t('dcNoPast'))];
  const d = BigInt(x.pastMinor) - BigInt(x.nowMinor);
  return [h('p', null, h('strong', null, d === 0n ? t('dcEqual') : t(d > 0n ? 'dcSaved' : 'dcOver', { sum: money(size(d)) }))), h('p', null, t('dcCompared', { n: x.compared, all: x.of, was: money(x.pastMinor), now: money(x.nowMinor) })), h('p', { class: 'hint' }, t('dcPastNote'))];
}
/** Positions against suppliers: the lowest price of a line and the chosen one are named in words. */
function matrix(prices, numbers, option) {
  const chosen = new Map(option?.suppliers.flatMap((s) => s.lines.map((x) => [x.lineNo, s.supplierNo])) ?? []);
  return h('details', { class: 'panel dc-matrix' }, h('summary', null, t('dcMatrix')), h('p', { class: 'hint' }, t('dcMatrixHint')),
    h('div', { class: 'scroll-x', tabindex: '0', role: 'region', 'aria-label': t('dcMatrix') }, h('table', null, h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('dcLine')), numbers.map((no) => h('th', { scope: 'col', class: 'num' }, supplier(no))))),
      h('tbody', null, prices.map((line) => {
        const low = line.offers.filter((o) => !o.short && !o.analog).reduce((a, o) => (a === null || BigInt(o.unitPriceMinor) < a ? BigInt(o.unitPriceMinor) : a), null);
        return h('tr', null, h('th', { scope: 'row' }, `${line.lineNo}. ${line.name}`), numbers.map((no) => {
          const o = line.offers.find((y) => y.supplierNo === no);
          if (!o) return h('td', { class: 'num hint' }, t('dcNoPrice'));
          const notes = [o.analog ? t('analog') : null, o.short ? t('dcShort') : null, !o.short && !o.analog && BigInt(o.unitPriceMinor) === low ? t('dcLowest') : null].filter(Boolean).join(', ');
          return h('td', { class: `num ${chosen.get(line.lineNo) === no ? 'is-chosen' : ''}`.trim() }, money(o.unitPriceMinor), chosen.get(line.lineNo) === no ? h('strong', null, t('dcChosen')) : null, notes ? h('small', { class: 'hint' }, notes) : null);
        }));
      })))));
}
const openText = (option) => (option.open?.length ? noteBox({ kind: 'warn', 'data-open': '' }, h('strong', null, t('dcNotFinal')), ` ${option.open.map((code) => t(`dcOpen_${code}`)).join('; ')}.`) : null);
const costFacts = (option) => [option.receivingMinor ? ['dcReceivingSum', money(option.receivingMinor)] : null, option.costsMinor ? ['dcCostsSum', money(option.costsMinor)] : null, option.ownMinor ? ['dcOwnSum', money(option.ownMinor)] : null].filter(Boolean);
/** What is known about the suppliers and what is not: no marks and no places, an unknown thing is a question. */
const risksTable = (risks, only) => { const rows = risks.filter((r) => !only || only.includes(r.supplierNo)); return rows.length ? [h('table', { class: 'stack', 'data-risks': '' }, h('thead', null, h('tr', null, ['dcSupplier', 'dcKnown', 'dcUnknown'].map((key) => h('th', { scope: 'col' }, t(key))))),
  h('tbody', null, rows.map((r) => h('tr', null, h('th', { scope: 'row', 'data-label': t('dcSupplier') }, supplier(r.supplierNo)), h('td', { 'data-label': t('dcKnown') }, notesText(r.known) || t('dcNothingBad')), h('td', { 'data-label': t('dcUnknown') }, notesText(r.unknown) || '-'))))), h('p', { class: 'hint' }, t('dcUnknownNote'))] : []; };
const COLOUR = { meets: 'ok', differs: 'no', check: 'ask', unknown: 'ask', said: 'none' };
const colourText = (f) => t({ ok: 'cpFit_fits', ask: 'cpFit_ask', no: 'cpFit_differs', none: f.kind === 'exact' ? 'cpFit_asked' : 'cpFit_unknown' }[f.state]);
const missed = (f) => f.points.filter((p) => p.weight === 'must' && p.state === 'differs').map((p) => t(p.given ? 'dcMiss' : 'dcMissWord', { asked: p.name, given: p.given ?? '' })).join('; ');
/** Everything that did not come into the count, each with its reason. */
function outTable(x, names, look) {
  const rows = [...x.excluded.map((e) => [e.supplierNo, t('dcWholeOffer'), t(`dcOut_${e.reason}`)]), ...(x.left ?? []).map((e) => { const f = x.fits.find((y) => y.lineNo === e.lineNo && y.supplierNo === e.supplierNo), line = names.get(e.lineNo); return [e.supplierNo, `${e.lineNo}. ${line?.name ?? ''}`, e.reason === 'unfit' && f ? missed(f) : `${t(`dcLeft_${e.reason}`)}${e.reason === 'short' ? `: ${qty(e.qty)} ${unitName(line?.unit)}` : ''}`]; })];
  return rows.length ? h('section', { class: 'panel', 'data-outs': '' }, h('h2', null, t('dcOuts')), h('p', { class: 'hint' }, t('dcOutsHint')), h('table', { class: 'stack' }, h('thead', null, h('tr', null, ['dcSupplier', 'dcLine', 'dcReason', look ? 'srSource' : null].filter(Boolean).map((key) => h('th', { scope: 'col' }, t(key))))),
    h('tbody', null, rows.map(([no, line, why]) => h('tr', null, h('th', { scope: 'row', 'data-label': t('dcSupplier') }, supplier(no)), h('td', { 'data-label': t('dcLine') }, line), h('td', { 'data-label': t('dcReason') }, why), look ? h('td', { 'data-label': t('srSource') }, button(t('srOpen'), { class: 'link-btn', 'aria-label': `${t('srOpen')}: ${supplier(no)}`, onclick: () => look(no) })) : null))))) : null;
}
/** The goods of the chosen way against the request, line by line; a point opens with its answers. */
function fitPanel(fits, names, option) {
  const own = option.suppliers.flatMap((s) => s.lines.map((l) => fits.find((f) => f.lineNo === l.lineNo && f.supplierNo === s.supplierNo))).filter(Boolean).sort((a, b) => a.lineNo - b.lineNo);
  return own.length ? h('section', { class: 'panel', 'data-fits': '' }, h('h2', null, t('dcFits')), h('p', { class: 'hint' }, t('dcFitsHint')), own.map((f) => h('details', { class: 'dc-fit' }, h('summary', null, h('span', null, `${f.lineNo}. ${names.get(f.lineNo)?.name ?? ''}, ${supplier(f.supplierNo)}`), ' ', fitMark(f.state, colourText(f))),
    h('p', { class: 'hint' }, t(`dcFitKind_${f.kind}`)), f.goods ? h('p', null, `${t('dkOffered')}: ${[f.goods.maker, f.goods.model, f.goods.article].filter(Boolean).join(', ')}`) : null, f.deviation ? h('p', { 'data-deviation': '' }, h('strong', null, `${t('dkDeviation')}: `), f.deviation) : null, f.points.length ? h('ul', { class: 'sr-points' }, f.points.map((p) => h('li', null, h('span', null, `${p.name} (${t({ must: 'rsMustShort', wish: 'rsWish', ask: 'rsToClarify' }[p.weight])})`), h('span', { class: 'hint' }, p.state === 'said' ? t('cpFit_asked') : p.given ?? t('eq_unknown')), fitMark(COLOUR[p.state], t(p.state === 'said' ? 'srSaid' : `eq_${p.state}`))))) : h('p', null, t('cpNoPoints'))))) : null;
}
/** One supplier or several: what is gained and what it brings with it. */
function sharePanel(x) {
  const best = x.options.cheapest, one = x.options.single;
  if (!best || best.suppliers.length < 2) return null;
  return h('section', { class: 'panel', 'data-several': '' }, h('h2', null, t('dcSeveral')), h('p', null, one ? t('dcSeveralGain', { n: best.suppliers.length, sum: money(size(BigInt(one.totalMinor) - BigInt(best.totalMinor))), one: supplier(one.suppliers[0].supplierNo) }) : t('dcSeveralOnly')), h('p', { class: 'hint' }, t('dcSeveralRisk', { n: best.suppliers.length })));
}
const block = (key, ...content) => h('section', { class: 'panel' }, h('h2', null, t(key)), content);
/** Two ways that come to the same suppliers and the same sum are one way with two names. */
const alike = (a, b) => a.totalMinor === b.totalMinor && a.suppliers.map((s) => s.supplierNo).join() === b.suppliers.map((s) => s.supplierNo).join();

// ---------- Beside the offers (TAP-176) ----------
/** The ways in short; nothing is saved here: a person opens the decision and saves it there. Equal marks weigh the balanced way. */
const SCENES = [['cheapest', 'cheapest'], ['fastest', 'fastest'], ['single', 'single'], ['several', 'cheapest'], ['balanced', 'balanced']];
export function decisionAside(id, { decision, counts, offers = [] }) {
  const body = h('div', { class: 'aside-body' }), total = h('span', { class: 'aside-total' });
  const wide = matchMedia('(min-width: 1280px)').matches;
  const box = decisionPanel({ head: t('asHead'), total, open: wide, status: decision?.status },
    decision ? h('p', null, t('dcHas', { n: decision.no }), ' ', badge(STATUS[decision.status], t(`dcSt_${decision.status}`)), ` ${money(decision.totalMinor)} `, h('a', { href: reportHref(id) }, t('wfOpenReport'))) : null, body,
    counts ? h('div', { class: 'actions' }, h('a', { class: 'btn', href: decisionHref(id) }, t(decision ? 'dcAgain' : 'dcEntryGo'))) : null);
  if (!counts) return box;
  // The limits recount the offers already received: nothing is asked from anybody. Another quantity needs an answer of the suppliers.
  const out = h('div', { 'aria-live': 'off' }), within = select('asDays', [['', t('dcAnyDays')], ...DAYS.map((n) => [String(n), t('dcUpTo', { n })])], ''), after = h('input', { name: 'asAfter' }), go2 = box.querySelector('.actions a');
  let turn = 0, scene = 'cheapest';
  body.append(field(t('dcDays'), within), check(t('dcRule_noPrepay'), after), out, can('buy') ? h('p', { class: 'hint' }, t('asChange'), ' ', h('a', { href: `#/requests/${id}/edit` }, t('asChangeGo'))) : '');
  const count = (spoken) => {
  const mine = ++turn, limits = `${after.checked ? '&noPrepay=1' : ''}${within.value ? `&maxDays=${within.value}` : ''}`;
  if (!spoken) out.replaceChildren(skeleton(4));
  go2.setAttribute('href', `${decisionHref(id)}${limits ? `?${limits.slice(1)}` : ''}`);
  return api('GET', at(id, `/options?weights=1:1:1:1${limits}`)).then((x) => {
    if (mine !== turn) return;
    const best = x.options.cheapest;
    const missed = x.excluded.length ? h('p', { class: 'hint' }, `${t('dcExcluded')}: ${excludedText(x.excluded)}`) : null;
    const waiting = x.analogs.some((a) => !a.accepted) ? h('p', { class: 'hint', 'data-left': '' }, t('asAnalogsOut')) : null;
    if (!best) { total.textContent = t('asNone'); if (spoken) announce(t('dcNone')); return out.replaceChildren(h('p', { class: 'aside-none' }, h('strong', null, t('dcNone'))), x.missing.length ? h('p', null, `${t('dcMissing')}: ${x.missing.join(', ')}`) : '', missed ?? '', waiting ?? ''); }
    const several = best.suppliers.length > 1, all = Object.values(x.options).filter(Boolean);
    const scenes = select('scene', SCENES.map(([name]) => [name, t(`asScene_${name}`)]), scene);
    scenes.addEventListener('change', () => { scene = scenes.value; draw(); announce(`${t(`asScene_${scene}`)}${pick() ? `: ${money(pick().totalMinor)}` : ''}`); });
    const part = h('div'), pick = () => (scene === 'several' && !several ? null : x.options[SCENES.find(([name]) => name === scene)[1]] ?? null);
    const fact = (key, ...value) => [h('dt', null, t(key)), h('dd', null, value)];
    const draw = () => {
      const o = pick();
      if (!o) return part.replaceChildren(h('p', null, t(scene === 'several' ? 'asNoSplit' : scene === 'single' ? 'asNoSingle' : 'dcNone')));
      const other = all.filter((y) => !alike(y, o)).sort((a, b) => (BigInt(a.totalMinor) < BigInt(b.totalMinor) ? -1 : 1))[0], whole = offers.filter((y) => !x.excluded.some((e) => e.supplierNo === y.supplierNo) && y.complete && y.comparable && !y.outdated && y.status === 'active' && new Date(y.validUntil) > new Date() && !(o.suppliers.length === 1 && o.suppliers[0].supplierNo === y.supplierNo)).sort((a, b) => (BigInt(a.totalMinor) < BigInt(b.totalMinor) ? -1 : 1))[0], next = other ?? (whole ? { suppliers: [whole], totalMinor: whole.totalMinor, leadDays: whole.leadDays } : null), analog = o.suppliers.flatMap((s) => s.lines).filter((l) => l.analog).length, save = x.savings?.[o.kind];
      part.replaceChildren(h('p', { class: 'dc-sum' }, money(o.totalMinor)),
        h('dl', { class: 'facts aside-facts' }, fact('asWho', o.suppliers.map((s) => supplier(s.supplierNo)).join(', ')), fact('deliveryCost', o.suppliers.every((s) => s.deliveryMode === 'pickup') ? t('odPickup') : money(o.deliveryMinor)), fact('leadDays', days(o.leadDays)), fact('dcUpfront', money(o.upfrontMinor)),
          fact('cpFit', analog ? t('asAnalogs', { n: analog }) : t('asAsAsked')), fact('asAgainst', save?.compared ? savingsText(save)[0].textContent : t('dcNoPast')),
          fact('asNext', next ? `${next.suppliers.map((s) => supplier(s.supplierNo)).join(', ')}: ${money(next.totalMinor)}, ${days(next.leadDays)}` : t('asNoOther'))),
        h('h3', null, t('dcWhy')), h('ul', { class: 'dc-list' }, h('li', null, t(`dcWhy_${o.kind}`, { w: t('asEqual') })), o.pros?.length ? h('li', null, `${t('dcPros')}: ${o.pros.map((p) => t(`dcPro_${p}`)).join(', ')}`) : null),
        h('h3', null, t('dcRisks')), risksList(o), missed ?? '', waiting ?? '', h('p', { class: 'hint' }, t('asPerson')));
    };
    total.textContent = `${money(best.totalMinor)} \u00b7 ${days(best.leadDays)}`;
    out.replaceChildren(field(t('asScene'), scenes), part);
    draw();
    if (spoken) announce(`${t(`asScene_${scene}`)}${pick() ? `: ${money(pick().totalMinor)}` : ''}`);
  }, (error) => { if (mine === turn) out.replaceChildren(failedBox(errorText(error), () => count(true))); });
  };
  within.addEventListener('change', () => count(true));
  after.addEventListener('change', () => count(true));
  count(false);
  return box;
}

// ---------- The decision ----------
const query = (rules) => { const x = new URLSearchParams(); for (const name of FLAGS) if (rules[name]) x.set(name, '1'); if (rules.maxDays !== null) x.set('maxDays', rules.maxDays); if (rules.analogs.length) x.set('analogs', rules.analogs.join(',')); if (rules.minWarranty) x.set('minWarranty', rules.minWarranty); if (rules.receivingMinor) x.set('receivingMinor', rules.receivingMinor); if (rules.extras?.length) x.set('extras', rules.extras.map((e) => [e.supplierNo, e.minMinor ?? '', e.fromMinor ?? '', e.percent ?? ''].join(':')).join(',')); if (rules.budgetMinor) x.set('budgetMinor', rules.budgetMinor); if (rules.costs?.length) x.set('costs', rules.costs.map((c) => [c.supplierNo, c.kind, c.minor].join(':')).join(',')); if (rules.weights) x.set('weights', WEIGHTS.map((name) => rules.weights[name]).join(':')); return x.toString(); };
function rulesHere() {
  const x = new URLSearchParams(location.hash.split('?')[1] ?? ''), limit = x.get('maxDays') ?? '';
  const months = x.get('minWarranty') ?? '', taking = x.get('receivingMinor') ?? '', extras = (x.get('extras') ?? '').split(',').filter((row) => /^\d{1,4}:\d{0,15}:\d{0,15}:[\d.]{0,5}$/.test(row)).map((row) => { const [no, least, from, percent] = row.split(':'); return { supplierNo: Number(no), minMinor: least || null, fromMinor: from || null, percent: percent ? Number(percent) : null }; });
  const marks = x.get('weights') ?? '', weights = /^[0-3](:[0-3]){3}$/.test(marks) && /[1-3]/.test(marks) ? Object.fromEntries(WEIGHTS.map((name, i) => [name, Number(marks.split(':')[i])])) : null;
  const cap = x.get('budgetMinor') ?? '', costs = (x.get('costs') ?? '').split(',').map((row) => /^(\d{1,4}):(trip|install|fee|other|service):(\d{1,15})$/.exec(row)).filter(Boolean).map(([, no, kind, minor]) => ({ supplierNo: Number(no), kind, minor }));
  return { budgetMinor: /^\d{1,15}$/.test(cap) && Number(cap) ? cap : null, costs, ...(weights ? { weights } : {}), minWarranty: /^\d{1,3}$/.test(months) && Number(months) ? Number(months) : null, receivingMinor: /^\d{1,15}$/.test(taking) && Number(taking) ? taking : null, extras, ...Object.fromEntries(FLAGS.map((name) => [name, x.get(name) === '1'])), maxDays: /^\d{1,3}$/.test(limit) ? Number(limit) : null, analogs: (x.get('analogs') ?? '').split(',').filter((key) => /^\d{1,3}:\d{1,4}$/.test(key)) };
}
export async function decisionPage(id) {
  let rules = rulesHere(), kind = rules.weights ? 'balanced' : 'cheapest', turn = 0;
  // TAP-189: a trial changes quantities and requirements only for the count; it goes in a body, never into the address, and is not saved.
  let trial = { qty: {}, points: [] }, now = null;
  const trying = () => Boolean(trial.points.length || Object.keys(trial.qty).length), sent = (extra) => ({ ...rules, ...(trying() ? trial : {}), ...extra });
  const count = (extra, before) => api('POST', at(id, '/options'), { rules: sent(extra), kind, ...(before ? { before } : {}) });
  const first = await api('GET', at(id, `/options?${query(rules)}`)), r = first.request, live = ['open', 'expired'].includes(r.status), may = can('buy') && live;
  const result = h('div', { class: 'dc-result' }), best0 = h('section', { class: 'panel aside dc-best', 'aria-labelledby': 'best-h' });
  const names = new Map(first.lines.map((l) => [l.lineNo, l]));
  const ask = async (change) => {
    const before = sent();
    if (change.trial) trial = change.trial; else rules = { ...rules, ...change };
    const mine = ++turn;
    result.setAttribute('aria-busy', 'true');
    try {
      const x = await count(null, before);
      if (mine !== turn) return;
      history.replaceState(null, '', `${decisionHref(id)}${query(rules) ? `?${query(rules)}` : ''}`);
      draw(x);
      announce(x.options.cheapest ? `${t('dcCounted')}: ${money(x.options.cheapest.totalMinor)}` : t('dcNone'));
    } catch (error) { if (mine === turn) result.replaceChildren(noteBox({ kind: 'warn', role: 'alert' }, errorText(error))); }
    if (mine === turn) result.removeAttribute('aria-busy');
  };
  const chips = FLAGS.filter((name) => name !== 'split' || r.partialAllowed).map((name) => button(t(`dcRule_${name}`), { class: 'chip', 'data-rule': name, onclick: () => ask({ [name]: !rules[name] }) }));
  const limits = [...new Set([...DAYS, ...(rules.maxDays === null ? [] : [rules.maxDays])])].sort((a, b) => a - b);
  const within = select('maxDays', [['', t('dcAnyDays')], ...limits.map((n) => [String(n), t('dcUpTo', { n })])], String(rules.maxDays ?? ''));
  within.addEventListener('change', () => ask({ maxDays: within.value ? Number(within.value) : null }));
  const warranty = select('minWarranty', [['', t('dcAnyWarranty')], ...[...new Set([6, 12, 24, 36, ...(rules.minWarranty ? [rules.minWarranty] : [])])].sort((a, b) => a - b).map((n) => [String(n), t('dcWarrantyFrom', { n })])], String(rules.minWarranty ?? ''));
  warranty.addEventListener('change', () => ask({ minWarranty: warranty.value ? Number(warranty.value) : null }));
  const cap = input('budget', 'text', rules.budgetMinor ? fromMinor(rules.budgetMinor) : '', { inputmode: 'decimal', maxlength: 18 });
  cap.addEventListener('change', () => {
    const raw = cap.value.trim(), minor = raw ? toMinor(raw) : null, bad = Boolean(raw) && (!minor || String(minor) === '0');
    cap.setAttribute('aria-invalid', String(bad));
    if (bad) return announce(t('dcBadCost'));
    ask({ budgetMinor: minor ? String(minor) : null });
  });
  /** "What if": other quantities and requirements. The answers of the suppliers stay as they are. */
  const simulator = () => {
    const box = h('details', { class: 'panel dc-sim', 'data-sim': '', open: trying() }), points = new Map();
    for (const f of first.fits) for (const p of f.points) points.set(`${f.lineNo}:${p.no}`, { lineNo: f.lineNo, no: p.no, name: p.name, weight: p.weight });
    const setQty = (no, value) => { const next = { ...trial.qty }; if (value === null) delete next[no]; else next[no] = value; ask({ trial: { ...trial, qty: next } }); };
    const setPoint = (p, value) => ask({ trial: { ...trial, points: [...trial.points.filter((y) => y.lineNo !== p.lineNo || y.no !== p.no), ...(value === undefined ? [] : [{ lineNo: p.lineNo, no: p.no, value }])] } });
    const line = (l) => {
      const amount = input('simQty', 'text', qty(l.qty), { inputmode: 'decimal', maxlength: 16 });
      amount.addEventListener('change', () => {
        const raw = amount.value.trim().replace(/\s/g, '').replace(',', '.'), bad = !/^\d{1,12}(\.\d{1,3})?$/.test(raw) || !Number(raw);
        amount.setAttribute('aria-invalid', String(bad));
        if (bad) return announce(t('dcBadQty'));
        setQty(l.lineNo, Number(raw) === Number(l.qty) ? null : raw);
      });
      const own = [...points.values()].filter((p) => p.lineNo === l.lineNo).sort((a, b) => a.no - b.no);
      own.splice(0, own.length, ...own.filter((p) => p.name.includes(':') || p.weight === 'must'));
      return h('details', { class: 'dc-sim-line', open: first.lines.length === 1 }, h('summary', null, `${l.lineNo}. ${l.name}`), h('div', { class: 'grid2' }, field(`${t('qty')}, ${unitName(l.unit)}`, amount)), own.map((p) => {
        const cut = p.name.indexOf(':'), was = p.name.slice(cut + 1).trim(), name = cut > 0 ? p.name.slice(0, cut) : p.name, value = input('simPoint', 'text', cut > 0 ? was : '', { maxlength: 100, 'aria-label': `${l.lineNo}. ${name}: ${t('dcSimValue')}` }), free = h('input', { name: 'simFree' });
        const send = () => { value.disabled = free.checked; const text = value.value.trim(); setPoint(p, free.checked ? null : !text || text === was ? undefined : text); };
        value.addEventListener('change', send);
        free.addEventListener('change', send);
        return h('div', { class: 'dc-sim-point' }, cut > 0 ? field(name, value) : h('p', null, name), p.weight === 'must' ? check(t('dcSimFree'), free) : null);
      }));
    };
    const fill = () => box.replaceChildren(h('summary', null, t('dcSim')), h('p', { class: 'hint' }, t('dcSimHint')), ...first.lines.map(line), h('div', { class: 'actions' }, button(t('dcSimBack'), { class: 'btn btn-secondary', onclick: () => { fill(); ask({ trial: { qty: {}, points: [] } }); box.querySelector('summary').focus(); } })));
    fill();
    return box;
  };
  /** Why the recommendation is another one now, or why it is not. */
  const changePanel = (c) => {
    if (!c) return null;
    const side = (y) => (y ? `${y.suppliers.map(supplier).join(', ')}: ${money(y.totalMinor)}, ${days(y.leadDays)}` : t('dcNone')), shut = (list) => list.map((e) => `${supplier(e.supplierNo)}${e.lineNo ? `, ${e.lineNo}. ${names.get(e.lineNo)?.name ?? ''}` : ''} (${t(e.lineNo ? `dcLeft_${e.reason}` : `dcOut_${e.reason}`)})`).join('; ');
    return h('section', { class: 'panel dc-change', 'data-change': c.same ? 'same' : 'other' }, h('h2', null, t('dcChange')), c.same ? h('p', null, t('dcChangeSame')) : factList([t('dcBefore'), side(c.before)], [t('dcNow'), side(c.after)]),
      c.gone.length ? h('p', null, `${t('dcGone')}: ${shut(c.gone)}`) : null, c.back.length ? h('p', null, `${t('dcBackIn')}: ${shut(c.back)}`) : null, !c.same && !c.gone.length && !c.back.length ? h('p', null, t('dcChangeSums')) : null);
  };
  /** What matters more: only then a weighed way is counted. */
  const balance = () => {
    const picks = WEIGHTS.map((name) => {
      const pick = select(`w_${name}`, [0, 1, 2, 3].map((n) => [String(n), t(`dcWeight_${n}`)]), String(rules.weights?.[name] ?? 0));
      pick.addEventListener('change', () => { const next = Object.fromEntries(WEIGHTS.map((x, i) => [x, Number(picks[i].value)])), any = WEIGHTS.some((x) => next[x]); if (any) kind = 'balanced'; ask({ weights: any ? next : undefined }); });
      return pick;
    });
    return h('details', { class: 'dc-costs', open: Boolean(rules.weights) }, h('summary', null, t('dcBalance')), h('p', { class: 'hint' }, t('dcBalanceHint')), h('div', { class: 'grid2' }, picks.map((pick, i) => field(t(`dcW_${WEIGHTS[i]}`), pick))));
  };
  /** The planned sum goes along with the decision and stays as it was. */
  const planned = input('plan', 'text', '', { inputmode: 'decimal', maxlength: 18 }), source = input('planSource', 'text', '', { maxlength: 200 });
  const planForm = h('details', { class: 'dc-costs' }, h('summary', null, t('dcPlan')), h('p', { class: 'hint' }, t('dcPlanHint')), h('div', { class: 'grid2' }, field(t('dcPlanSum'), planned, { optional: true }), field(t('dcPlanSource'), source, { hint: t('dcPlanSourceHint'), optional: true })));
  const plan = () => {
    const raw = planned.value.trim(), minor = raw ? toMinor(raw) : null, words = source.value.trim(), bad = (raw && (!minor || String(minor) === '0')) || (words && !raw), dumb = raw && words.length < 3;
    planned.setAttribute('aria-invalid', String(Boolean(bad))); source.setAttribute('aria-invalid', String(Boolean(dumb)));
    if (bad || dumb) { planForm.open = true; announce(t('dcBadPlan')); (bad ? planned : source).focus(); return false; }
    return raw ? { minor: String(minor), source: words } : null;
  };
  /** What the offer has no field for: said by the supplier, entered by the buyer. */
  const costs = () => {
    const cash = (name, minor, label) => input(name, 'text', minor ? fromMinor(minor) : '', { inputmode: 'decimal', maxlength: 14, 'aria-label': label }), own = new Map(rules.extras.map((e) => [e.supplierNo, e]));
    const taking = cash('receiving', rules.receivingMinor, t('dcReceiving')), rows = first.numbers.map((no) => { const e = own.get(no), of = (key) => `${supplier(no)}: ${t(key)}`; return { no, least: cash('least', e?.minMinor, of('dcLeastSum')), from: cash('from', e?.fromMinor, of('dcCutFrom')), percent: input('percent', 'text', e?.percent ?? '', { inputmode: 'decimal', maxlength: 5, 'aria-label': of('dcCutPercent') }) }; });
    const more = first.numbers.map((no) => ({ no, sums: COSTS.map((k) => cash(`cost_${k}`, rules.costs.find((c) => c.supplierNo === no && c.kind === k)?.minor ?? null, `${supplier(no)}: ${t(`dcCost_${k}`)}`)) }));
    for (const m of more) COSTS.forEach((k, i) => { if (rules.costs.some((c) => c.supplierNo === m.no && c.kind === k && c.minor === '0')) m.sums[i].value = '0'; });
    const full = h('div', { 'data-full': '' }, h('h3', null, t('dcFull')), h('p', { class: 'hint' }, t('dcFullHint')), more.map((m) => h('details', { class: 'dc-sim-line', open: rules.costs.some((c) => c.supplierNo === m.no) }, h('summary', null, supplier(m.no)), h('div', { class: 'grid2' }, m.sums.map((node, i) => field(t(`dcCost_${COSTS[i]}`), node))))));
    const form = h('form', { novalidate: true }, field(t('dcReceiving'), taking, { hint: t('dcReceivingHint'), optional: true }),
      rows.length ? h('table', { class: 'stack' }, h('thead', null, h('tr', null, ['dcSupplier', 'dcLeastSum', 'dcCutPercent', 'dcCutFrom'].map((key) => h('th', { scope: 'col' }, t(key))))),
        h('tbody', null, rows.map((r) => h('tr', null, h('th', { scope: 'row', 'data-label': t('dcSupplier') }, supplier(r.no)), h('td', { 'data-label': t('dcLeastSum') }, r.least), h('td', { 'data-label': t('dcCutPercent') }, r.percent), h('td', { 'data-label': t('dcCutFrom') }, r.from))))) : null,
      full, h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('dcCount'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const wrong = [], sum = (node) => { const raw = node.value.trim(), minor = raw ? toMinor(raw) : null; const bad = Boolean(raw) && !minor; node.setAttribute('aria-invalid', String(bad)); if (bad) wrong.push(node); return minor && String(minor) !== '0' ? String(minor) : null; };
      const percent = (node) => { const raw = node.value.trim().replace(',', '.').replace('%', ''), bad = Boolean(raw) && !(/^\d{1,2}(\.\d{1,2})?$/.test(raw) && Number(raw) > 0); node.setAttribute('aria-invalid', String(bad)); if (bad) wrong.push(node); return raw && !bad ? Number(raw) : null; };
      const receivingMinor = sum(taking), extras = rows.map((r) => ({ supplierNo: r.no, minMinor: sum(r.least), fromMinor: sum(r.from), percent: percent(r.percent) })).filter((e) => e.minMinor || e.percent);
      // A typed zero is an answer: this cost is known and there is none.
      const costs = more.flatMap((m) => m.sums.map((node, i) => { const raw = node.value.trim(), minor = raw === '0' ? '0' : sum(node); return minor === null ? null : { supplierNo: m.no, kind: COSTS[i], minor }; })).filter(Boolean);
      if (wrong.length) { announce(t('dcBadCost')); wrong[0].focus(); return; }
      ask({ receivingMinor, extras, costs });
    });
    return h('details', { class: 'dc-costs', open: Boolean(rules.receivingMinor || rules.extras.length || rules.costs.length) }, h('summary', null, t('dcCosts')), h('p', { class: 'hint' }, t('dcCostsHint')), form);
  };
  const analogs = (x) => (x.analogs.length ? h('section', { class: 'panel' }, h('h2', null, t('dcAnalogs')), h('p', { class: 'hint' }, t('dcAnalogsHint')), x.analogs.map((a) => {
    // What misses a mandatory requirement cannot be accepted: first the requirement has to change.
    if (a.fitKind === 'unfit') return h('p', { class: 'dc-unfit' }, `${a.lineNo}. ${a.name}: ${a.note ?? t('analog')}, ${supplier(a.supplierNo)}, ${money(a.unitPriceMinor)} `, fitMark('no', t('cpFit_differs')));
    const box = h('input', { name: 'analog', value: a.key, checked: a.accepted });
    box.addEventListener('change', () => ask({ analogs: box.checked ? [...rules.analogs, a.key] : rules.analogs.filter((key) => key !== a.key) }));
    return check(`${a.lineNo}. ${a.name}: ${a.note ?? t('analog')}, ${supplier(a.supplierNo)}, ${money(a.unitPriceMinor)}`, box);
  })) : null);
  function draw(x) {
    now = x;
    const all = sourcesOf(x), look = (no) => openSource(id, all, no), testing = trying() ? noteBox({ kind: 'warn', 'data-trial': '' }, t('dcTrial'), ' ', can('buy') ? h('a', { href: `#/requests/${id}/edit` }, t('asChangeGo')) : null) : null;
    const focus = result.contains(document.activeElement) ? document.activeElement.dataset.kind ?? document.activeElement.value : null;
    for (const chip of chips) chip.setAttribute('aria-pressed', String(rules[chip.dataset.rule]));
    within.value = String(rules.maxDays ?? '');
    warranty.value = String(rules.minWarranty ?? '');
    best0.hidden = !x.options.cheapest;
    if (!x.options.cheapest) {
      const none = x.answers === 0;
      result.replaceChildren(testing ?? '', changePanel(x.change) ?? '', h('section', { class: 'panel', 'data-none': '' }, h('h2', null, t('dcNone')), none ? h('p', null, t('noOffers')) : [
        x.overBudgetMinor ? h('p', null, t('dcOverBudget', { sum: money(x.overBudgetMinor) })) : x.missing.length ? h('p', null, `${t('dcMissing')}: ${x.missing.join(', ')}`) : h('p', null, t('dcNobodyWhole')), x.excluded.length ? h('p', null, `${t('dcExcluded')}: ${excludedText(x.excluded)}`) : null,
        x.relax.filter((name) => name !== 'analogs').length ? [h('p', null, t('dcRelax')), h('div', { class: 'chips' }, x.relax.filter((name) => name !== 'analogs').map((name) => button(t(`dcRelax_${name}`), { class: 'chip', 'data-relax': name, onclick: () => (name === 'points' || name === 'qty' ? ask({ trial: { ...trial, [name]: name === 'qty' ? {} : [] } }) : ask({ [name]: name === 'extras' ? [] : ['maxDays', 'minWarranty', 'budgetMinor'].includes(name) ? null : name === 'pickup' })) })))] : null,
        x.relax.includes('analogs') ? h('p', null, t('dcRelaxAnalogs')) : null]), analogs(x) ?? '', outTable(x, names, look) ?? '', sourcesPanel(id, all));
      cap.value = rules.budgetMinor ? fromMinor(rules.budgetMinor) : '';
      return;
    }
    if (!x.options[kind]) kind = 'cheapest';
    const ways = KINDS.filter((name) => x.options[name]), shown = ways.filter((name, i) => !ways.slice(0, i).some((before) => alike(x.options[before], x.options[name])));
    if (!shown.includes(kind)) kind = shown.find((name) => alike(x.options[name], x.options[kind]));
    const option = x.options[kind], best = x.options.cheapest;
    const cards = shown.map((name) => {
      const o = x.options[name], names = ways.filter((other) => alike(x.options[other], o)).map((other) => t(`dcKind_${other}`));
      return h('button', { type: 'button', class: 'dc-way', 'data-kind': name, 'aria-pressed': String(name === kind), onclick: () => { kind = name; draw(x); } },
        h('span', { class: 'dc-name' }, names.join(' · ')), h('span', { class: 'dc-sum' }, money(o.totalMinor)),
        h('span', { class: 'hint' }, `${days(o.leadDays)} · ${o.suppliers.map((s) => supplier(s.supplierNo)).join(', ')}`), h('span', { class: 'hint' }, name === 'cheapest' ? t('dcWithDelivery') : apart(o.totalMinor, best.totalMinor)), h('span', { class: 'hint' }, `${t('dcUpfront')}: ${money(o.upfrontMinor)}`));
    });
    // The chosen way in short, with the nearest other one: the numbers are the server's, a difference is not called a saving.
    const other = shown.filter((name) => name !== kind).map((name) => x.options[name]).sort((a, b) => Number(BigInt(a.totalMinor) - BigInt(b.totalMinor)))[0];
    best0.replaceChildren(h('h2', { id: 'best-h' }, t('asHead')), h('p', { class: 'hint' }, option.suppliers.map((s) => supplier(s.supplierNo)).join(', ')), h('p', { class: 'dc-sum' }, money(option.totalMinor)),
      factList([['itemsTotal', money(option.itemsMinor)], ['deliveryCost', money(option.deliveryMinor)], ...costFacts(option), ['leadDays', days(option.leadDays)], other ? ['dcOther', money(other.totalMinor)] : null, other ? ['dcApart', apart(other.totalMinor, option.totalMinor)] : null].filter(Boolean).map(([key, value]) => [h('dt', null, t(key)), h('dd', null, value)])), option.open?.length ? h('p', { 'data-open': '' }, `${t('dcNotFinal')} ${option.open.map((code) => t(`dcOpen_${code}`)).join('; ')}.`) : '', h('p', { class: 'hint' }, t('dcNotSaving')));
    const save = button(t('dcSave'), { 'data-save': '', onclick: (event) => { const baseline = plan(); if (baseline === false) return; act(event.currentTarget, async () => {
      try { await api('POST', at(id), { kind, rules, totalMinor: option.totalMinor, ...(baseline ? { baseline } : {}) }); } catch (error) {
        if (!(error instanceof ApiError && error.status === 409)) throw error;
        setFlash(t('dcChanged'), 'warn');
        return;
      }
      setFlash(t('dcSaved2'));
      go(reportHref(id));
    }); } });
    result.replaceChildren(testing ?? '', changePanel(x.change) ?? '', h('div', { class: 'dc-ways', role: 'group', 'aria-label': t('dcWays') }, cards),
      h('div', { class: 'dc-two' }, block('dcWhy', whyList(kind, x)), block('dcRisks', risksList(option))), block('dcAbout', risksTable(x.risks, option.suppliers.map((s) => s.supplierNo))), sharePanel(x) ?? '', copilot,
      may && trying() ? '' : may ? h('div', { class: 'panel' }, h('p', null, t('dcSaveHint')), planForm, h('div', { class: 'actions' }, save)) : h('p', { class: 'hint' }, t(live ? 'roleCannot' : 'dcClosed')),
      h('h2', null, t('dcWho')), h('div', null, sharesList(option)), analogs(x) ?? '', fitPanel(x.fits, names, option) ?? '', outTable(x, names, look) ?? '', matrix(x.prices, x.numbers, option), sourcesPanel(id, all), block('dcPast', savingsText(x.savings[kind])));
    if (focus) [...result.querySelectorAll('.dc-way, [name="analog"]')].find((node) => (node.dataset.kind ?? node.value) === focus)?.focus();
  }
  const copilot = copilotPanel(id, { get: () => ({ x: now, kind }), more: () => count({ qty: Object.fromEntries(first.lines.map((l) => [l.lineNo, String(Math.ceil(Number(trial.qty[l.lineNo] ?? l.qty) * 1.2 * 1000) / 1000)])) }) });
  const saved = first.saved;
  page(t('dcTitle'), h('p', { class: 'over' }, h('a', { class: 'hint', href: `#/requests/${id}` }, r.publicNo), badge('brand', t(`st_${r.status}`))), h('p', { class: 'muted' }, r.title), h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: `#/requests/${id}` }, icon('back'), t('dcBack'))), purchaseTrack(3, stageWays(id, { answered: true, decided: Boolean(first.saved) })),
    saved ? noteBox(saved.status === 'returned' ? 'warn' : '', t('dcHas', { n: saved.no }), ' ', badge(STATUS[saved.status], t(`dcSt_${saved.status}`)), saved.status === 'returned' ? ` ${saved.remark} ` : ' ', h('a', { href: reportHref(id) }, t('wfOpenReport'))) : null,
    h('div', { class: 'dc-work' }, h('div', { class: 'dc-aside' }, best0, h('section', { class: 'panel dc-rules' }, h('h2', null, t('dcRulesTitle')), h('p', { class: 'hint' }, t('dcRulesHint')), h('div', { class: 'chips' }, chips), h('div', { class: 'grid2' }, field(t('dcDays'), within), field(t('dcWarranty'), warranty), field(t('dcBudget'), cap, { optional: true })), balance(), costs())), h('div', null, simulator(), result)));
  draw(first);
}

// ---------- The report ----------
export async function reportPage(id) {
  // TAP-174: what comes after the approval is asked for with the report, not after it.
  const ahead = can('buy') ? { request: soon(api('GET', `${base()}/requests/${id}`)), more: soon(nextParts(id)), guests: soon(loadGuests(id)) } : null;
  const { decision: d } = await api('GET', at(id));
  if (!d) return go(decisionHref(id));
  const { option, others, savings, request } = d.body;
  const file = (format, label) => h('a', { class: 'btn btn-secondary', href: `${at(id, `/${d.no}/report.${format}`)}?lang=${state.lang === 'kk' ? 'kk' : 'ru'}`, download: '' }, label);
  const pack = (format, label) => h('a', { class: 'btn btn-secondary', href: `${at(id, `/${d.no}/package/${format}`)}?lang=${state.lang === 'kk' ? 'kk' : 'ru'}`, download: '', 'aria-label': `${t('dcPackage')}, ${label}` }, label);
  const savedNames = new Map(d.body.prices.map((l) => [l.lineNo, { name: l.name, unit: option.suppliers.flatMap((s) => s.lines).find((y) => y.lineNo === l.lineNo)?.unit }]));
  const who = (x) => (x?.me ? t('rsYou') : x?.name ?? t('apGone'));
  const alive = d.current;
  const facts = h('section', { class: 'panel dc-total' }, h('p', { class: 'dc-name' }, t(`dcKind_${d.kind}`)), h('p', { class: 'dc-sum' }, money(option.totalMinor)),
    factList([['itemsTotal', money(option.itemsMinor)], ['deliveryCost', money(option.deliveryMinor)], option.discountMinor ? ['dcCutSum', `-${money(option.discountMinor)}`] : null, ...costFacts(option), option.upfrontMinor ? ['dcUpfront', money(option.upfrontMinor)] : null, ['leadDays', String(option.leadDays)], ['dcSuppliers', option.suppliers.map((s) => supplier(s.supplierNo)).join(', ')], ['dcMade', `${who(d.by)}, ${dateTimeText(d.createdAt)}`],
      d.decidedAt ? ['dcAnswered', `${who(d.decidedBy)}, ${dateTimeText(d.decidedAt)}`] : null, d.remark ? ['dcRemark', d.remark] : null].filter(Boolean).map(([key, value]) => [h('dt', null, t(key)), h('dd', null, value)])));
  const again = can('buy') ? h('a', { class: 'btn btn-secondary', href: `${decisionHref(id)}?${query(d.body.rules)}` }, t('dcAgain')) : null;
  page(t('dcReport'), h('p', { class: 'over' }, h('span', { class: 'hint' }, request.publicNo), h('span', { class: 'hint' }, t('dcNo', { n: d.no })), badge(STATUS[d.status], t(`dcSt_${d.status}`))), h('p', { class: 'muted' }, request.title), h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: `#/requests/${id}` }, icon('back'), t('dcBack'))),
    purchaseTrack(verdictStep(d.status), stageWays(id, { answered: true, decided: true })), alive ? null : noteBox({ kind: 'warn', 'data-stale': '' }, t('dcStale')), facts,
    d.status === 'review' ? verdictPanel(id, d) : null, d.status === 'approved' && alive ? [option.suppliers.some((s) => isGuest(s.supplierNo)) && can('buy') ? guestNext(option.suppliers, await ahead.guests) : null, option.suppliers.every((s) => isGuest(s.supplierNo)) ? null : await nextPanel(id, d, ahead)] : null,
    openText(option), h('div', { class: 'dc-two' }, block('dcWhy', whyList(d.kind, { ...d.body })), block('dcRisks', risksList(option))), d.body.risks ? block('dcAbout', risksTable(d.body.risks, option.suppliers.map((s) => s.supplierNo))) : null, recountPanel(id, d), h('h2', null, t('dcWho')), sharesList(option),
    d.body.fits ? [fitPanel(d.body.fits, savedNames, option), outTable(d.body, savedNames)] : null, others.length ? block('dcOthers', h('table', { class: 'stack' }, h('thead', null, h('tr', null, ['dcWay', 'total', 'dcApart', 'leadDays'].map((key, i) => h('th', { scope: 'col', class: i ? 'num' : null }, t(key))))),
      h('tbody', null, others.map((o) => h('tr', null, h('th', { scope: 'row', 'data-label': t('dcWay') }, t(`dcKind_${o.kind}`)), h('td', { 'data-label': t('total'), class: 'num' }, money(o.totalMinor)), h('td', { 'data-label': t('dcApart'), class: 'num' }, apart(o.totalMinor, option.totalMinor)), h('td', { 'data-label': t('leadDays'), class: 'num' }, String(o.leadDays))))))) : null,
    matrix(d.body.prices, [...new Set(d.body.prices.flatMap((x) => x.offers.map((o) => o.supplierNo)))].sort((a, b) => a - b), option), block('dcPast', savingsText(savings)), planPanel(id, d), h('section', { class: 'panel' }, h('h2', null, t('dcFiles')), h('div', { class: 'actions' }, file('pdf', 'PDF'), file('docx', 'Word'), file('xlsx', 'Excel'), again, can('buy') ? h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/repeat` }, t('repeatRequest')) : null)),
    h('section', { class: 'panel', 'data-package': '' }, h('h2', null, t('dcPackage')), h('p', { class: 'hint' }, t('dcPackageHint')), h('div', { class: 'actions' }, pack('pdf', 'PDF'), pack('docx', 'Word'), pack('xlsx', 'Excel'))));
}
/** The decision counted again out of what was saved with it. */
function recountPanel(id, d) {
  const out = h('p', { role: 'status' });
  return h('section', { class: 'panel', 'data-recount': '' }, h('h2', null, t('dcRecount')), h('p', { class: 'hint' }, t(d.body.repeatable ? 'dcRecountHint' : 'dcRecountNo')), out, d.body.repeatable ? h('div', { class: 'actions' }, button(t('dcRecountGo'), { class: 'btn btn-secondary', onclick: ({ currentTarget: press }) => act(press, async () => {
    const x = await api('GET', at(id, `/${d.no}/recount`));
    out.textContent = x.same ? t('dcRecountSame', { sum: money(x.againMinor) }) : t('dcRecountOther', { was: money(x.savedMinor), now: x.againMinor ? money(x.againMinor) : '-' });
  }, { stay: true }).then(() => { press.disabled = false; }) })) : null);
}
/** The plan, the decision and what was really paid: an expected difference is never called a saving that has been got. */
function planPanel(id, d) {
  const { baseline, option } = d.body, may = can('buy') && d.status === 'approved';
  if (!baseline && !d.paid && !may) return null;
  const rows = [baseline ? ['dcPlanSum', money(baseline.minor)] : null, baseline ? ['dcPlanSource', baseline.source] : null, baseline ? ['dcExpected', apart(option.totalMinor, baseline.minor)] : null, d.paid ? ['dcPaid', money(d.paid.minor)] : null, d.paid ? [baseline ? 'dcReal' : 'dcToDecision', apart(d.paid.minor, baseline?.minor ?? option.totalMinor)] : null].filter(Boolean);
  const sum = input('paid', 'text', d.paid ? fromMinor(d.paid.minor) : '', { inputmode: 'decimal', maxlength: 18 }), form = h('form', { novalidate: true }, field(t('dcPaidSum'), sum, { hint: t('dcPaidHint') }), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('save'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const raw = sum.value.trim(), minor = raw ? toMinor(raw) : null;
    if (raw && (!minor || String(minor) === '0')) return showErrors(form, [{ name: 'paid', message: t('dcBadPaid') }]);
    submitting(form, async () => { await api('POST', at(id, `/${d.no}/paid`), { paidMinor: minor ? String(minor) : null }); setFlash(t('dcPaidKept')); route(); });
  });
  return h('section', { class: 'panel', 'data-plan': '' }, h('h2', null, t('dcPlanFact')), rows.length ? factList(rows.map(([key, value]) => [h('dt', null, t(key)), h('dd', null, value)])) : null, d.paid ? null : h('p', { class: 'hint' }, t('dcNotYetPaid')), may ? form : null);
}
function verdictPanel(id, d) {
  if (!can('members')) return noteBox('', t('dcWaits'));
  const form = h('form', { novalidate: true, class: 'panel' }, h('h2', null, t('dcYourTurn')), h('p', null, t('dcYourTurnHint')), field(t('dcRemark'), h('textarea', { name: 'remark', maxlength: 2000, rows: 2 }), { hint: t('dcRemarkHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn', value: 'approved', disabled: !d.current }, t('dcApprove')), h('button', { type: 'submit', class: 'btn btn-secondary', value: 'returned' }, t('dcReturn'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const verdict = event.submitter?.value ?? 'approved', remark = form.remark.value.trim();
    if (verdict === 'returned' && remark.length < 3) return showErrors(form, [{ name: 'remark', message: t('dcNeedRemark') }]);
    submitting(form, async () => {
      try { await api('POST', at(id, `/${d.no}/verdict`), { verdict, ...(remark ? { remark } : {}) }); } catch (error) {
        if (!(error instanceof ApiError && error.status === 409)) throw error;
        setFlash(t('dcChanged'), 'warn');
        return route();
      }
      setFlash(t(verdict === 'approved' ? 'dcApproved' : 'dcReturned'));
      route();
    });
  });
  return form;
}
/** After the approval: contacts of the chosen suppliers, by the consents that were always asked; nothing opens by itself. */
const nextParts = (id) => Promise.all([api('GET', `${base()}/requests/${id}/offers`), strict() ? loadContact() : null, strict() ? null : api('GET', `${base()}/requests/${id}/allocations`), strict() ? talksPanel(id, true).catch(() => null) : null]);
async function nextPanel(id, d, ahead) {
  if (!ahead) return null;
  const r = await ahead.request, { option } = d.body;
  if (!['open', 'expired'].includes(r.status)) return null;
  const [offers, contact, split, talks] = await ahead.more;
  const ids = new Map(offers.items.map((o) => [o.supplierNo, o.id])), head = (key) => [h('h2', null, t('dcNext')), h('p', null, t(key))];
  if (strict()) {
    return h('div', null, h('section', { class: 'panel' }, head('dcNextStrict'), option.suppliers.filter((s) => ids.has(s.supplierNo)).map((s) => h('div', { class: 'dc-next' }, h('p', null, h('strong', null, supplier(s.supplierNo)), `: ${s.lines.map((x) => `${x.lineNo}. ${x.name}`).join('; ')}`),
      talksControl(r, { id: ids.get(s.supplierNo), supplierNo: s.supplierNo }, s.lines, contact)))), talks);
  }
  const taken = new Set((split?.allocations ?? []).filter((a) => a.status === 'active').map((a) => a.lineNo)), left = option.suppliers.filter((s) => !isGuest(s.supplierNo)).flatMap((s) => s.lines.map((x) => ({ ...x, supplierNo: s.supplierNo }))).filter((x) => !taken.has(x.lineNo));
  if (!left.length) return h('section', { class: 'panel' }, head('dcNextDone'), h('div', { class: 'actions' }, h('a', { class: 'btn', href: `#/requests/${id}` }, t('dcToRequest'))));
  const form = h('form', { novalidate: true, class: 'panel' }, head('dcNextLead'), check(t('dcConsent'), h('input', { name: 'consent', required: true })), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('dcGive'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!form.consent.checked) return showErrors(form, [{ name: 'consent', message: t('errConsent') }]);
    submitting(form, async () => {
      // The key names the decision and the line: a repeated press adds nothing twice.
      for (const x of left) await api('POST', `${base()}/requests/${id}/allocations`, { offerId: ids.get(x.supplierNo), lineNo: x.lineNo, qty: x.qty, consent: true }, { 'Idempotency-Key': `${d.id}-${x.lineNo}` });
      setFlash(t('allocDone'));
      go(`#/requests/${id}`);
    });
  });
  return form;
}
