// TAP-131, TAP-132: the decision of a purchase and its report. The server counts the ways under the buyer's rules; this page shows them,
// says why and what can go wrong, and keeps the one a person has chosen. Contacts are opened afterwards, with the consents they always need.
import { act, api, ApiError, base, can, dateText, dateTimeText, errorText, go, money, page, route, setFlash, soon, state, submitting, unitName } from './app.js';
import { announce, badge, button, check, decisionPanel, factList, failedBox, field, h, input, noteBox, select, showErrors, skeleton, t, icon } from './ui.js';
import { loadContact, talksControl, talksPanel } from './agreements.js';
import { paymentText } from './deals.js';
import { reportHref } from './early.js';
import { guestName, guestNext, isGuest, loadGuests } from './guests.js';
import { strict } from './legal.js';
import { fromMinor, toMinor } from './shared.js';
import { purchaseTrack, stageWays, verdictStep } from './workflow.js';


const KINDS = ['cheapest', 'single', 'fastest', 'fewest', 'terms', 'balanced'];
const WEIGHTS = ['price', 'time', 'payment', 'suppliers'];
const marksText = (x) => WEIGHTS.map((name) => `${t(`dcW_${name}`).toLowerCase()} ${x[name]}`).join(', ');
const FLAGS = ['verified', 'noPrepay', 'pickup', 'documents'];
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
  const asked = [...FLAGS.slice(0, 2).filter((name) => x.rules[name]).map((name) => t(`dcRule_${name}`)), x.rules.maxDays === null ? null : t('dcWithin', { n: x.rules.maxDays }), t(x.rules.pickup ? 'dcRule_pickup' : 'dcNoPickup'), x.rules.documents ? t('dcRule_documents') : null, x.rules.minWarranty ? t('dcWarrantyFrom', { n: x.rules.minWarranty }) : null, x.rules.receivingMinor ? t('dcReceivingIs', { sum: money(x.rules.receivingMinor) }) : null,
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
const query = (rules) => { const x = new URLSearchParams(); for (const name of FLAGS) if (rules[name]) x.set(name, '1'); if (rules.maxDays !== null) x.set('maxDays', rules.maxDays); if (rules.analogs.length) x.set('analogs', rules.analogs.join(',')); if (rules.minWarranty) x.set('minWarranty', rules.minWarranty); if (rules.receivingMinor) x.set('receivingMinor', rules.receivingMinor); if (rules.extras?.length) x.set('extras', rules.extras.map((e) => [e.supplierNo, e.minMinor ?? '', e.fromMinor ?? '', e.percent ?? ''].join(':')).join(',')); if (rules.weights) x.set('weights', WEIGHTS.map((name) => rules.weights[name]).join(':')); return x.toString(); };
function rulesHere() {
  const x = new URLSearchParams(location.hash.split('?')[1] ?? ''), limit = x.get('maxDays') ?? '';
  const months = x.get('minWarranty') ?? '', taking = x.get('receivingMinor') ?? '', extras = (x.get('extras') ?? '').split(',').filter((row) => /^\d{1,4}:\d{0,15}:\d{0,15}:[\d.]{0,5}$/.test(row)).map((row) => { const [no, least, from, percent] = row.split(':'); return { supplierNo: Number(no), minMinor: least || null, fromMinor: from || null, percent: percent ? Number(percent) : null }; });
  const marks = x.get('weights') ?? '', weights = /^[0-3](:[0-3]){3}$/.test(marks) && /[1-3]/.test(marks) ? Object.fromEntries(WEIGHTS.map((name, i) => [name, Number(marks.split(':')[i])])) : null;
  return { ...(weights ? { weights } : {}), minWarranty: /^\d{1,3}$/.test(months) && Number(months) ? Number(months) : null, receivingMinor: /^\d{1,15}$/.test(taking) && Number(taking) ? taking : null, extras, ...Object.fromEntries(FLAGS.map((name) => [name, x.get(name) === '1'])), maxDays: /^\d{1,3}$/.test(limit) ? Number(limit) : null, analogs: (x.get('analogs') ?? '').split(',').filter((key) => /^\d{1,3}:\d{1,4}$/.test(key)) };
}
export async function decisionPage(id) {
  let rules = rulesHere(), kind = rules.weights ? 'balanced' : 'cheapest', turn = 0;
  const load = () => api('GET', at(id, `/options?${query(rules)}`));
  const first = await load(), r = first.request, live = ['open', 'expired'].includes(r.status), may = can('buy') && live;
  const result = h('div', { class: 'dc-result' }), best0 = h('section', { class: 'panel aside dc-best', 'aria-labelledby': 'best-h' });
  const ask = async (change) => {
    rules = { ...rules, ...change };
    const mine = ++turn;
    result.setAttribute('aria-busy', 'true');
    try {
      const x = await load();
      if (mine !== turn) return;
      history.replaceState(null, '', `${decisionHref(id)}${query(rules) ? `?${query(rules)}` : ''}`);
      draw(x);
      announce(x.options.cheapest ? `${t('dcCounted')}: ${money(x.options.cheapest.totalMinor)}` : t('dcNone'));
    } catch (error) { if (mine === turn) result.replaceChildren(noteBox({ kind: 'warn', role: 'alert' }, errorText(error))); }
    if (mine === turn) result.removeAttribute('aria-busy');
  };
  const chips = FLAGS.map((name) => button(t(`dcRule_${name}`), { class: 'chip', 'data-rule': name, onclick: () => ask({ [name]: !rules[name] }) }));
  const limits = [...new Set([...DAYS, ...(rules.maxDays === null ? [] : [rules.maxDays])])].sort((a, b) => a - b);
  const within = select('maxDays', [['', t('dcAnyDays')], ...limits.map((n) => [String(n), t('dcUpTo', { n })])], String(rules.maxDays ?? ''));
  within.addEventListener('change', () => ask({ maxDays: within.value ? Number(within.value) : null }));
  const warranty = select('minWarranty', [['', t('dcAnyWarranty')], ...[...new Set([6, 12, 24, 36, ...(rules.minWarranty ? [rules.minWarranty] : [])])].sort((a, b) => a - b).map((n) => [String(n), t('dcWarrantyFrom', { n })])], String(rules.minWarranty ?? ''));
  warranty.addEventListener('change', () => ask({ minWarranty: warranty.value ? Number(warranty.value) : null }));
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
    const form = h('form', { novalidate: true }, field(t('dcReceiving'), taking, { hint: t('dcReceivingHint'), optional: true }),
      rows.length ? h('table', { class: 'stack' }, h('thead', null, h('tr', null, ['dcSupplier', 'dcLeastSum', 'dcCutPercent', 'dcCutFrom'].map((key) => h('th', { scope: 'col' }, t(key))))),
        h('tbody', null, rows.map((r) => h('tr', null, h('th', { scope: 'row', 'data-label': t('dcSupplier') }, supplier(r.no)), h('td', { 'data-label': t('dcLeastSum') }, r.least), h('td', { 'data-label': t('dcCutPercent') }, r.percent), h('td', { 'data-label': t('dcCutFrom') }, r.from))))) : null,
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('dcCount'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const wrong = [], sum = (node) => { const raw = node.value.trim(), minor = raw ? toMinor(raw) : null; const bad = Boolean(raw) && !minor; node.setAttribute('aria-invalid', String(bad)); if (bad) wrong.push(node); return minor && String(minor) !== '0' ? String(minor) : null; };
      const percent = (node) => { const raw = node.value.trim().replace(',', '.').replace('%', ''), bad = Boolean(raw) && !(/^\d{1,2}(\.\d{1,2})?$/.test(raw) && Number(raw) > 0); node.setAttribute('aria-invalid', String(bad)); if (bad) wrong.push(node); return raw && !bad ? Number(raw) : null; };
      const receivingMinor = sum(taking), extras = rows.map((r) => ({ supplierNo: r.no, minMinor: sum(r.least), fromMinor: sum(r.from), percent: percent(r.percent) })).filter((e) => e.minMinor || e.percent);
      if (wrong.length) { announce(t('dcBadCost')); wrong[0].focus(); return; }
      ask({ receivingMinor, extras });
    });
    return h('details', { class: 'dc-costs', open: Boolean(rules.receivingMinor || rules.extras.length) }, h('summary', null, t('dcCosts')), h('p', { class: 'hint' }, t('dcCostsHint')), form);
  };
  const analogs = (x) => (x.analogs.length ? h('section', { class: 'panel' }, h('h2', null, t('dcAnalogs')), h('p', { class: 'hint' }, t('dcAnalogsHint')), x.analogs.map((a) => {
    const box = h('input', { name: 'analog', value: a.key, checked: a.accepted });
    box.addEventListener('change', () => ask({ analogs: box.checked ? [...rules.analogs, a.key] : rules.analogs.filter((key) => key !== a.key) }));
    return check(`${a.lineNo}. ${a.name}: ${a.note ?? t('analog')}, ${supplier(a.supplierNo)}, ${money(a.unitPriceMinor)}`, box);
  })) : null);
  function draw(x) {
    const focus = result.contains(document.activeElement) ? document.activeElement.dataset.kind ?? document.activeElement.value : null;
    for (const chip of chips) chip.setAttribute('aria-pressed', String(rules[chip.dataset.rule]));
    within.value = String(rules.maxDays ?? '');
    warranty.value = String(rules.minWarranty ?? '');
    best0.hidden = !x.options.cheapest;
    if (!x.options.cheapest) {
      const none = x.answers === 0;
      result.replaceChildren(h('section', { class: 'panel', 'data-none': '' }, h('h2', null, t('dcNone')), none ? h('p', null, t('noOffers')) : [
        x.missing.length ? h('p', null, `${t('dcMissing')}: ${x.missing.join(', ')}`) : h('p', null, t('dcNobodyWhole')), x.excluded.length ? h('p', null, `${t('dcExcluded')}: ${excludedText(x.excluded)}`) : null,
        x.relax.filter((name) => name !== 'analogs').length ? [h('p', null, t('dcRelax')), h('div', { class: 'chips' }, x.relax.filter((name) => name !== 'analogs').map((name) => button(t(`dcRelax_${name}`), { class: 'chip', 'data-relax': name, onclick: () => ask({ [name]: name === 'extras' ? [] : ['maxDays', 'minWarranty'].includes(name) ? null : name === 'pickup' }) })))] : null,
        x.relax.includes('analogs') ? h('p', null, t('dcRelaxAnalogs')) : null]), analogs(x) ?? '');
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
      factList([['itemsTotal', money(option.itemsMinor)], ['deliveryCost', money(option.deliveryMinor)], ['leadDays', days(option.leadDays)], other ? ['dcOther', money(other.totalMinor)] : null, other ? ['dcApart', apart(other.totalMinor, option.totalMinor)] : null].filter(Boolean).map(([key, value]) => [h('dt', null, t(key)), h('dd', null, value)])), h('p', { class: 'hint' }, t('dcNotSaving')));
    const save = button(t('dcSave'), { 'data-save': '', onclick: (event) => { const baseline = plan(); if (baseline === false) return; act(event.currentTarget, async () => {
      try { await api('POST', at(id), { kind, rules, totalMinor: option.totalMinor, ...(baseline ? { baseline } : {}) }); } catch (error) {
        if (!(error instanceof ApiError && error.status === 409)) throw error;
        setFlash(t('dcChanged'), 'warn');
        return;
      }
      setFlash(t('dcSaved2'));
      go(reportHref(id));
    }); } });
    result.replaceChildren(h('div', { class: 'dc-ways', role: 'group', 'aria-label': t('dcWays') }, cards),
      h('div', { class: 'dc-two' }, block('dcWhy', whyList(kind, x)), block('dcRisks', risksList(option))),
      may ? h('div', { class: 'panel' }, h('p', null, t('dcSaveHint')), planForm, h('div', { class: 'actions' }, save)) : h('p', { class: 'hint' }, t(live ? 'roleCannot' : 'dcClosed')),
      h('h2', null, t('dcWho')), h('div', null, sharesList(option)), analogs(x) ?? '', matrix(x.prices, x.numbers, option), block('dcPast', savingsText(x.savings[kind])));
    if (focus) [...result.querySelectorAll('.dc-way, [name="analog"]')].find((node) => (node.dataset.kind ?? node.value) === focus)?.focus();
  }
  const saved = first.saved;
  page(t('dcTitle'), h('p', { class: 'over' }, h('a', { class: 'hint', href: `#/requests/${id}` }, r.publicNo), badge('brand', t(`st_${r.status}`))), h('p', { class: 'muted' }, r.title), h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: `#/requests/${id}` }, icon('back'), t('dcBack'))), purchaseTrack(3, stageWays(id, { answered: true, decided: Boolean(first.saved) })),
    saved ? noteBox(saved.status === 'returned' ? 'warn' : '', t('dcHas', { n: saved.no }), ' ', badge(STATUS[saved.status], t(`dcSt_${saved.status}`)), saved.status === 'returned' ? ` ${saved.remark} ` : ' ', h('a', { href: reportHref(id) }, t('wfOpenReport'))) : null,
    h('div', { class: 'dc-work' }, h('div', { class: 'dc-aside' }, best0, h('section', { class: 'panel dc-rules' }, h('h2', null, t('dcRulesTitle')), h('p', { class: 'hint' }, t('dcRulesHint')), h('div', { class: 'chips' }, chips), h('div', { class: 'grid2' }, field(t('dcDays'), within), field(t('dcWarranty'), warranty)), balance(), costs())), result));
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
  const who = (x) => (x?.me ? t('rsYou') : x?.name ?? t('apGone'));
  const alive = d.current;
  const facts = h('section', { class: 'panel dc-total' }, h('p', { class: 'dc-name' }, t(`dcKind_${d.kind}`)), h('p', { class: 'dc-sum' }, money(option.totalMinor)),
    factList([['itemsTotal', money(option.itemsMinor)], ['deliveryCost', money(option.deliveryMinor)], option.discountMinor ? ['dcCutSum', `-${money(option.discountMinor)}`] : null, option.receivingMinor ? ['dcReceivingSum', money(option.receivingMinor)] : null, option.upfrontMinor ? ['dcUpfront', money(option.upfrontMinor)] : null, ['leadDays', String(option.leadDays)], ['dcSuppliers', option.suppliers.map((s) => supplier(s.supplierNo)).join(', ')], ['dcMade', `${who(d.by)}, ${dateTimeText(d.createdAt)}`],
      d.decidedAt ? ['dcAnswered', `${who(d.decidedBy)}, ${dateTimeText(d.decidedAt)}`] : null, d.remark ? ['dcRemark', d.remark] : null].filter(Boolean).map(([key, value]) => [h('dt', null, t(key)), h('dd', null, value)])));
  const again = can('buy') ? h('a', { class: 'btn btn-secondary', href: `${decisionHref(id)}?${query(d.body.rules)}` }, t('dcAgain')) : null;
  page(t('dcReport'), h('p', { class: 'over' }, h('span', { class: 'hint' }, request.publicNo), h('span', { class: 'hint' }, t('dcNo', { n: d.no })), badge(STATUS[d.status], t(`dcSt_${d.status}`))), h('p', { class: 'muted' }, request.title), h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: `#/requests/${id}` }, icon('back'), t('dcBack'))),
    purchaseTrack(verdictStep(d.status), stageWays(id, { answered: true, decided: true })), alive ? null : noteBox({ kind: 'warn', 'data-stale': '' }, t('dcStale')), facts,
    d.status === 'review' ? verdictPanel(id, d) : null, d.status === 'approved' && alive ? [option.suppliers.some((s) => isGuest(s.supplierNo)) && can('buy') ? guestNext(option.suppliers, await ahead.guests) : null, option.suppliers.every((s) => isGuest(s.supplierNo)) ? null : await nextPanel(id, d, ahead)] : null,
    h('div', { class: 'dc-two' }, block('dcWhy', whyList(d.kind, { ...d.body })), block('dcRisks', risksList(option))), h('h2', null, t('dcWho')), sharesList(option),
    others.length ? block('dcOthers', h('table', { class: 'stack' }, h('thead', null, h('tr', null, ['dcWay', 'total', 'dcApart', 'leadDays'].map((key, i) => h('th', { scope: 'col', class: i ? 'num' : null }, t(key))))),
      h('tbody', null, others.map((o) => h('tr', null, h('th', { scope: 'row', 'data-label': t('dcWay') }, t(`dcKind_${o.kind}`)), h('td', { 'data-label': t('total'), class: 'num' }, money(o.totalMinor)), h('td', { 'data-label': t('dcApart'), class: 'num' }, apart(o.totalMinor, option.totalMinor)), h('td', { 'data-label': t('leadDays'), class: 'num' }, String(o.leadDays))))))) : null,
    matrix(d.body.prices, [...new Set(d.body.prices.flatMap((x) => x.offers.map((o) => o.supplierNo)))].sort((a, b) => a - b), option), block('dcPast', savingsText(savings)), planPanel(id, d), h('section', { class: 'panel' }, h('h2', null, t('dcFiles')), h('div', { class: 'actions' }, file('pdf', 'PDF'), file('docx', 'Word'), file('xlsx', 'Excel'), again, can('buy') ? h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/repeat` }, t('repeatRequest')) : null)),
    h('section', { class: 'panel', 'data-package': '' }, h('h2', null, t('dcPackage')), h('p', { class: 'hint' }, t('dcPackageHint')), h('div', { class: 'actions' }, pack('pdf', 'PDF'), pack('docx', 'Word'), pack('xlsx', 'Excel'))));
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
