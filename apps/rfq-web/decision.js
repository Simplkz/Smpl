// TAP-131, TAP-132: the decision of a purchase and its report. The server counts the ways under the buyer's rules; this page shows them,
// says why and what can go wrong, and keeps the one a person has chosen. Contacts are opened afterwards, with the consents they always need.
import { act, announce, api, base, button, can, dateText, dateTimeText, errorText, field, go, h, money, page, route, select, setFlash, showErrors, state, submitting, t, unitName, check, ApiError } from './app.js';
import { paymentText } from './deals.js';
import { loadContact, strict, talksControl, talksPanel } from './legal.js';
import { purchaseTrack } from './workflow.js';

const KINDS = ['cheapest', 'single', 'fastest'];
const FLAGS = ['verified', 'noPrepay', 'pickup'];
const DAYS = [1, 2, 3, 5, 7, 10, 14, 30];
const STATUS = { review: 'badge badge-brand', approved: 'badge badge-ok', returned: 'badge badge-warn' };
const at = (id, rest = '') => `${base()}/requests/${id}/decision${rest}`;
export const decisionHref = (id) => `#/requests/${id}/decision`;
export const reportHref = (id) => `#/requests/${id}/report`;
const supplier = (n) => t('supplierN', { n });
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
    h('h3', null, supplier(s.supplierNo), ' ', s.verified ? h('span', { class: 'badge badge-ok' }, t('verified')) : h('span', { class: 'badge badge-warn' }, t('dcNotVerified'))),
    h('p', { class: 'meta' }, h('span', null, h('strong', null, money(s.totalMinor))), h('span', null, `${t('deliveryCost')}: ${s.deliveryMode === 'pickup' ? t('odPickup') : money(s.deliveryCostMinor)}`), h('span', null, days(s.leadDays)),
      h('span', null, `${t('tmPayment')}: ${paymentText(s)}`), h('span', null, `${t('validUntil')}: ${dateText(s.validUntil)}`)),
    h('ul', { class: 'dc-lines' }, s.lines.map((x) => h('li', null, h('span', null, `${x.lineNo}. ${x.name}`, x.analog ? h('span', { class: 'hint' }, ` (${t('analog')}${x.analogNote ? `: ${x.analogNote}` : ''})`) : null),
      h('span', { class: 'hint' }, `${qty(x.qty)} ${unitName(x.unit)} \u00d7 ${money(x.unitPriceMinor)}`), h('strong', null, money(x.lineTotalMinor)))))));
}
const excludedText = (list) => list.map((x) => `${supplier(x.supplierNo)} (${t(`dcOut_${x.reason}`)})`).join(', ');
function whyList(kind, x) {
  const asked = [...FLAGS.slice(0, 2).filter((name) => x.rules[name]).map((name) => t(`dcRule_${name}`)), x.rules.maxDays === null ? null : t('dcWithin', { n: x.rules.maxDays }), t(x.rules.pickup ? 'dcRule_pickup' : 'dcNoPickup')].filter(Boolean);
  return h('ul', { class: 'dc-list' }, h('li', null, t(`dcWhy_${kind}`)), h('li', null, t('dcAnswers', { n: x.answers, m: x.considered })), x.limited ? h('li', null, t('dcLimited', { n: x.limited })) : null,
    h('li', null, `${t('dcRules')}: ${asked.join('; ')}`), x.whole ? h('li', null, t('dcWhole')) : null, x.excluded.length ? h('li', null, `${t('dcExcluded')}: ${excludedText(x.excluded)}`) : null);
}
const risksList = (option) => (option.risks.length ? h('ul', { class: 'dc-list' }, option.risks.map((r) => h('li', null, t(`dcRisk_${r}`)))) : h('p', null, t('dcNoRisks')));
function savingsText(x) {
  if (!x?.compared) return [h('p', null, t('dcNoPast'))];
  const d = BigInt(x.pastMinor) - BigInt(x.nowMinor);
  return [h('p', null, h('strong', null, d === 0n ? t('dcEqual') : t(d > 0n ? 'dcSaved' : 'dcOver', { sum: money(size(d)) }))), h('p', null, t('dcCompared', { n: x.compared, all: x.of, was: money(x.pastMinor), now: money(x.nowMinor) })), h('p', { class: 'hint' }, t('dcPastNote'))];
}
const block = (key, ...content) => h('section', { class: 'panel' }, h('h2', null, t(key)), content);
/** Two ways that come to the same suppliers and the same sum are one way with two names. */
const alike = (a, b) => a.totalMinor === b.totalMinor && a.suppliers.map((s) => s.supplierNo).join() === b.suppliers.map((s) => s.supplierNo).join();

// ---------- The decision ----------
const query = (rules) => { const x = new URLSearchParams(); for (const name of FLAGS) if (rules[name]) x.set(name, '1'); if (rules.maxDays !== null) x.set('maxDays', rules.maxDays); if (rules.analogs.length) x.set('analogs', rules.analogs.join(',')); return x.toString(); };
function rulesHere() {
  const x = new URLSearchParams(location.hash.split('?')[1] ?? ''), limit = x.get('maxDays') ?? '';
  return { ...Object.fromEntries(FLAGS.map((name) => [name, x.get(name) === '1'])), maxDays: /^\d{1,3}$/.test(limit) ? Number(limit) : null, analogs: (x.get('analogs') ?? '').split(',').filter((key) => /^\d{1,3}:\d{1,4}$/.test(key)) };
}
export async function decisionPage(id) {
  let rules = rulesHere(), kind = 'cheapest', turn = 0;
  const load = () => api('GET', at(id, `/options?${query(rules)}`));
  const first = await load(), r = first.request, live = ['open', 'expired'].includes(r.status), may = can('buy') && live;
  const result = h('div', { class: 'dc-result' });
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
    } catch (error) { if (mine === turn) result.replaceChildren(h('div', { class: 'notice notice-warn', role: 'alert' }, errorText(error))); }
    if (mine === turn) result.removeAttribute('aria-busy');
  };
  const chips = FLAGS.map((name) => button(t(`dcRule_${name}`), { class: 'chip', 'data-rule': name, onclick: () => ask({ [name]: !rules[name] }) }));
  const limits = [...new Set([...DAYS, ...(rules.maxDays === null ? [] : [rules.maxDays])])].sort((a, b) => a - b);
  const within = select('maxDays', [['', t('dcAnyDays')], ...limits.map((n) => [String(n), t('dcUpTo', { n })])], String(rules.maxDays ?? ''));
  within.addEventListener('change', () => ask({ maxDays: within.value ? Number(within.value) : null }));
  const analogs = (x) => (x.analogs.length ? h('section', { class: 'panel' }, h('h2', null, t('dcAnalogs')), h('p', { class: 'hint' }, t('dcAnalogsHint')), x.analogs.map((a) => {
    const box = h('input', { name: 'analog', value: a.key, checked: a.accepted });
    box.addEventListener('change', () => ask({ analogs: box.checked ? [...rules.analogs, a.key] : rules.analogs.filter((key) => key !== a.key) }));
    return check(`${a.lineNo}. ${a.name}: ${a.note ?? t('analog')}, ${supplier(a.supplierNo)}, ${money(a.unitPriceMinor)}`, box);
  })) : null);
  function draw(x) {
    const focus = result.contains(document.activeElement) ? document.activeElement.dataset.kind ?? document.activeElement.value : null;
    for (const chip of chips) chip.setAttribute('aria-pressed', String(rules[chip.dataset.rule]));
    within.value = String(rules.maxDays ?? '');
    if (!x.options.cheapest) {
      const none = x.answers === 0;
      result.replaceChildren(h('section', { class: 'panel', 'data-none': '' }, h('h2', null, t('dcNone')), none ? h('p', null, t('noOffers')) : [
        x.missing.length ? h('p', null, `${t('dcMissing')}: ${x.missing.join(', ')}`) : h('p', null, t('dcNobodyWhole')), x.excluded.length ? h('p', null, `${t('dcExcluded')}: ${excludedText(x.excluded)}`) : null,
        x.relax.filter((name) => name !== 'analogs').length ? [h('p', null, t('dcRelax')), h('div', { class: 'chips' }, x.relax.filter((name) => name !== 'analogs').map((name) => button(t(`dcRelax_${name}`), { class: 'chip', 'data-relax': name, onclick: () => ask({ [name]: name === 'maxDays' ? null : name === 'pickup' }) })))] : null,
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
        h('span', { class: 'hint' }, `${days(o.leadDays)} · ${o.suppliers.map((s) => supplier(s.supplierNo)).join(', ')}`), h('span', { class: 'hint' }, name === 'cheapest' ? t('dcWithDelivery') : apart(o.totalMinor, best.totalMinor)));
    });
    const save = button(t('dcSave'), { 'data-save': '', onclick: (event) => act(event.currentTarget, async () => {
      try { await api('POST', at(id), { kind, rules, totalMinor: option.totalMinor }); } catch (error) {
        if (!(error instanceof ApiError && error.status === 409)) throw error;
        setFlash(t('dcChanged'), 'warn');
        return;
      }
      setFlash(t('dcSaved2'));
      go(reportHref(id));
    }) });
    result.replaceChildren(h('div', { class: 'dc-ways', role: 'group', 'aria-label': t('dcWays') }, cards),
      h('div', { class: 'dc-two' }, block('dcWhy', whyList(kind, x)), block('dcRisks', risksList(option))),
      may ? h('div', { class: 'panel' }, h('p', null, t('dcSaveHint')), h('div', { class: 'actions' }, save)) : h('p', { class: 'hint' }, t(live ? 'roleCannot' : 'dcClosed')),
      h('h2', null, t('dcWho')), h('div', null, sharesList(option)), analogs(x) ?? '', block('dcPast', savingsText(x.savings[kind])));
    if (focus) [...result.querySelectorAll('.dc-way, [name="analog"]')].find((node) => (node.dataset.kind ?? node.value) === focus)?.focus();
  }
  const saved = first.saved;
  page(`${t('dcTitle')}: ${r.title}`, h('p', { class: 'meta' }, h('span', null, `${t('requestNo')} ${r.publicNo}`), h('a', { href: `#/requests/${id}` }, t('dcBack'))), purchaseTrack(2),
    saved ? h('p', { class: `notice ${saved.status === 'returned' ? 'notice-warn' : ''}`.trim() }, t('dcHas', { n: saved.no }), ' ', h('span', { class: STATUS[saved.status] }, t(`dcSt_${saved.status}`)), saved.status === 'returned' ? ` ${saved.remark} ` : ' ', h('a', { href: reportHref(id) }, t('wfOpenReport'))) : null,
    h('section', { class: 'panel dc-rules' }, h('h2', null, t('dcRulesTitle')), h('p', { class: 'hint' }, t('dcRulesHint')), h('div', { class: 'chips' }, chips), field(t('dcDays'), within)), result);
  draw(first);
}

// ---------- The report ----------
export async function reportPage(id) {
  const { decision: d } = await api('GET', at(id));
  if (!d) return go(decisionHref(id));
  const { option, others, savings, request } = d.body;
  const file = (format, label) => h('a', { class: 'btn btn-secondary', href: `${at(id, `/${d.no}/report.${format}`)}?lang=${state.lang === 'kk' ? 'kk' : 'ru'}`, download: '' }, label);
  const who = (x) => (x?.me ? t('rsYou') : x?.name ?? t('apGone'));
  const alive = d.current;
  const facts = h('section', { class: 'panel dc-total' }, h('p', { class: 'dc-name' }, t(`dcKind_${d.kind}`)), h('p', { class: 'dc-sum' }, money(option.totalMinor)),
    h('dl', { class: 'facts' }, [['itemsTotal', money(option.itemsMinor)], ['deliveryCost', money(option.deliveryMinor)], ['leadDays', String(option.leadDays)], ['dcSuppliers', option.suppliers.map((s) => supplier(s.supplierNo)).join(', ')], ['dcMade', `${who(d.by)}, ${dateTimeText(d.createdAt)}`],
      d.decidedAt ? ['dcAnswered', `${who(d.decidedBy)}, ${dateTimeText(d.decidedAt)}`] : null, d.remark ? ['dcRemark', d.remark] : null].filter(Boolean).map(([key, value]) => [h('dt', null, t(key)), h('dd', null, value)])));
  const again = can('buy') ? h('a', { class: 'btn btn-secondary', href: `${decisionHref(id)}?${query(d.body.rules)}` }, t('dcAgain')) : null;
  page(`${t('dcReport')}: ${request.title}`, h('p', { class: 'badges' }, h('span', { class: STATUS[d.status] }, t(`dcSt_${d.status}`))), h('p', { class: 'meta' }, h('span', null, `${t('requestNo')} ${request.publicNo}`), h('span', null, t('dcNo', { n: d.no })), h('a', { href: `#/requests/${id}` }, t('dcBack'))),
    purchaseTrack(d.status === 'approved' ? 3 : 2), alive ? null : h('p', { class: 'notice notice-warn', 'data-stale': '' }, t('dcStale')), facts,
    d.status === 'review' ? verdictPanel(id, d) : null, d.status === 'approved' && alive ? await nextPanel(id, d) : null,
    h('div', { class: 'dc-two' }, block('dcWhy', whyList(d.kind, { ...d.body })), block('dcRisks', risksList(option))), h('h2', null, t('dcWho')), sharesList(option),
    others.length ? block('dcOthers', h('table', { class: 'stack' }, h('thead', null, h('tr', null, ['dcWay', 'total', 'dcApart', 'leadDays'].map((key, i) => h('th', { scope: 'col', class: i ? 'num' : null }, t(key))))),
      h('tbody', null, others.map((o) => h('tr', null, h('th', { scope: 'row', 'data-label': t('dcWay') }, t(`dcKind_${o.kind}`)), h('td', { 'data-label': t('total'), class: 'num' }, money(o.totalMinor)), h('td', { 'data-label': t('dcApart'), class: 'num' }, apart(o.totalMinor, option.totalMinor)), h('td', { 'data-label': t('leadDays'), class: 'num' }, String(o.leadDays))))))) : null,
    block('dcPast', savingsText(savings)), h('section', { class: 'panel' }, h('h2', null, t('dcFiles')), h('div', { class: 'actions' }, file('pdf', 'PDF'), file('docx', 'Word'), file('xlsx', 'Excel'), again, can('buy') ? h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/repeat` }, t('repeatRequest')) : null)));
}
function verdictPanel(id, d) {
  if (!can('members')) return h('p', { class: 'notice' }, t('dcWaits'));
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
async function nextPanel(id, d) {
  const r = await api('GET', `${base()}/requests/${id}`), { option } = d.body;
  if (!can('buy') || !['open', 'expired'].includes(r.status)) return null;
  const [offers, contact, split, talks] = await Promise.all([api('GET', `${base()}/requests/${id}/offers`), strict() ? loadContact() : null, strict() ? null : api('GET', `${base()}/requests/${id}/allocations`), strict() ? talksPanel(id, true).catch(() => null) : null]);
  const ids = new Map(offers.items.map((o) => [o.supplierNo, o.id])), head = (key) => [h('h2', null, t('dcNext')), h('p', null, t(key))];
  if (strict()) {
    return h('div', null, h('section', { class: 'panel' }, head('dcNextStrict'), option.suppliers.filter((s) => ids.has(s.supplierNo)).map((s) => h('div', { class: 'dc-next' }, h('p', null, h('strong', null, supplier(s.supplierNo)), `: ${s.lines.map((x) => `${x.lineNo}. ${x.name}`).join('; ')}`),
      talksControl(r, { id: ids.get(s.supplierNo), supplierNo: s.supplierNo }, s.lines, contact)))), talks);
  }
  const taken = new Set((split?.allocations ?? []).filter((a) => a.status === 'active').map((a) => a.lineNo)), left = option.suppliers.flatMap((s) => s.lines.map((x) => ({ ...x, supplierNo: s.supplierNo }))).filter((x) => !taken.has(x.lineNo));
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
