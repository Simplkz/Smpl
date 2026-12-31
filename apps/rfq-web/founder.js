// TAP-192: the founder's page - what the business is judged by. The figures come ready from the server (growth_report); a share is shown
// with what it was counted from, and what cannot be known yet says so instead of a number. Loaded when opened.
import { api, act, dateText, dateTimeText, money, page, route, setFlash, state, submitting } from './app.js';
import { badge, button, factList, field, h, input, metric, metrics, noteBox, select, showErrors, t } from './ui.js';
import { modTabs, moderatorOnly } from './moderation.js';
import { toMinor } from './shared.js';

const KINDS = ['stage', 'time', 'price', 'support', 'cost'];
const STAGES = ['invited', 'started', 'result', 'repeat', 'paying', 'stopped'], REASONS = ['no_need', 'no_offers', 'price', 'hard', 'time', 'other'];
const PLANS = ['buyer_pro', 'buyer_business', 'enterprise', 'supplier_pro', 'supplier_business'], ANSWERS = ['refused', 'thinks', 'agreed', 'paid'];
const TOPICS = ['access', 'request', 'offer', 'intelligence', 'plan', 'mistake', 'other'], COSTS = ['infrastructure', 'ai', 'marketing', 'support', 'development', 'other'];
const ENOUGH = 10; // a share of fewer cases is not judged

const percent = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '-');
const part = (a, b) => (b ? `${percent(a, b)} (${t('fdOf', { a, b })})` : '-');
const took = (x) => (x.hours === null ? t('fdCases', { n: x.n }) : t('plHours', { hours: String(x.hours).replace('.', state.lang === 'en' ? '.' : ','), n: x.n }));
const list = (id, title, rows, hint) => h('section', { class: 'panel fd-facts', 'aria-labelledby': id }, h('h2', { id }, title), hint ? h('p', { class: 'hint' }, hint) : null,
  factList(...rows));
const head = (...keys) => h('thead', null, h('tr', null, keys.map((key) => h('th', { scope: 'col' }, t(key)))));
const cell = (key, ...value) => h('td', { 'data-label': t(key) }, h('div', null, ...value));

/** Sums that need costs or time; each says in words why there is no figure yet. */
export function unitFigures(money_, days) {
  const mrr = Number(money_.mrrMinor), cost = (kind) => Number(money_.costs[kind] ?? 0), a_month = 30 / days;
  const serving = ['infrastructure', 'ai', 'support'].some((kind) => kind in money_.costs) ? ['infrastructure', 'ai', 'support'].reduce((sum, kind) => sum + cost(kind), 0) * a_month : null;
  const cac = !('marketing' in money_.costs) ? null : money_.newPayers ? cost('marketing') / money_.newPayers : undefined;
  const margin = !mrr ? undefined : serving === null ? null : (mrr - serving) / mrr;
  const each = margin > 0 && money_.payers ? (mrr / money_.payers) * margin : null;
  // Half a year of payments and five customers who left: earlier a lifetime is a guess.
  const old = money_.since && Date.now() - Date.parse(money_.since) >= 182 * 86400_000 && money_.lost.n >= 5;
  return { cac, margin, payback: cac && each ? cac / each : null, ltv: old && each ? each / (money_.lost.n / money_.lost.of) : null };
}

function criteria(r) {
  const kept = r.buyers.kept.find((x) => x.days === 30);
  const rows = [['fdCrOffer', r.requests.overWithOffer, r.requests.over, 0.7], ['fdCrTwo', r.requests.overComparable, r.requests.over, null], ['fdCrBack', kept.back, kept.of, 0.4], ['fdCrPaid', r.money.everPaid, null, 5]];
  return h('section', { class: 'panel', 'aria-labelledby': 'fd-criteria' }, h('h2', { id: 'fd-criteria' }, t('fdCriteria')),
    h('table', { class: 'stack' }, head('fdCriterion', 'fdNow', 'fdGoal'), h('tbody', null, rows.map(([key, a, b, goal]) => {
      const few = b !== null && b < ENOUGH, met = b === null ? a >= goal : a / b >= goal;
      return h('tr', { 'data-criterion': key }, cell('fdCriterion', t(key)), cell('fdNow', b === null ? String(a) : part(a, b), ' ', goal === null ? null : few ? badge('neutral', t('fdFew')) : badge(met ? 'ok' : 'warn', t(met ? 'fdMet' : 'fdNotMet'))),
        cell('fdGoal', goal === null ? '-' : b === null ? String(goal) : `${goal * 100}%`));
    }))));
}

function funnel(r) {
  const b = r.buyers, rows = [['fdHome', r.visits.home], ['fdStarted', r.visits.signupStarted], ['fdSigned', r.visits.signedUp], ['fdBuyers', b.companies], ['fdActivated', b.activated, b.companies], ['fdPublished', b.published, b.companies],
    ['fdGot', b.gotOffer, b.published], ['fdCompared', b.compared], ['fdDecided', b.decided, b.published], ['fdRepeated', b.repeated, b.activated]];
  return list('fd-funnel', t('fdFunnel'), [...rows.map(([key, n, of]) => [t(key), of ? part(n, of) : String(n)]), ...b.kept.map((x) => [t('fdKept', { n: x.days }), part(x.back, x.of)])], t('fdFunnelHint'));
}

function moneyPanel(r) {
  const m = r.money, u = unitFigures(m, r.days), months = (x) => t('fdMonths', { n: x < 10 ? x.toFixed(1).replace('.', state.lang === 'en' ? '.' : ',') : Math.round(x) });
  const missing = t('fdNoCosts'), none = t('fdNoPayers'), sum = (x) => money(String(Math.round(x)));
  return list('fd-money', t('fdMoney'), [
    [t('fdMrr'), money(m.mrrMinor)], [t('fdArr'), money(m.arrMinor)], [t('fdArpu'), m.arpuMinor === null ? none : money(m.arpuMinor)], [t('fdConversion'), part(m.payers, r.suppliers.companies)],
    [t('fdInterest'), `${m.planSeen} / ${m.planChosen}`], [t('fdLost'), part(m.lost.n, m.lost.of)],
    [t('fdMargin'), u.margin === undefined ? none : u.margin === null ? missing : `${Math.round(u.margin * 100)}%`], [t('fdCac'), u.cac === null ? missing : u.cac === undefined ? none : sum(u.cac)],
    [t('fdPayback'), u.payback === null ? '-' : months(u.payback)], [t('fdLtv'), u.ltv === null ? t('fdNoHistory') : sum(u.ltv)], [t('fdAi'), String(m.aiCalls)],
    [t('fdCosts'), Object.keys(m.costs).length ? COSTS.filter((x) => m.costs[x]).map((x) => `${t(`fdC_${x}`)}: ${money(m.costs[x])}`).join('; ') : missing]], t('fdMoneyHint'));
}

function send(body, done = t('fdSavedNow')) {
  return api('POST', '/v1/founder/journal', body).then(() => { setFlash(done); route(); });
}

/** Three signs by what the company did, not by what it said: worked in the last two weeks, got a result, came back. */
export function health(x, now = Date.now()) {
  const days = (at) => (now - Date.parse(at)) / 86400_000;
  const signs = { fdSignRecent: Boolean(x.lastAt) && days(x.lastAt) <= 14, fdSignResult: Number(x.useful) > 0 || Number(x.answers) > 0, fdSignBack: Number(x.tasks) > 1 || Number(x.answers) > 1 };
  const missing = Object.keys(signs).filter((key) => !signs[key]), n = 3 - missing.length;
  const state_ = x.stage === 'stopped' ? 'Stopped' : !x.lastAt && days(x.joinedAt) <= 14 ? 'New' : !signs.fdSignRecent ? 'Call' : n === 3 ? 'Steady' : 'Going';
  return { state: state_, n, missing };
}
const HEALTH = { Stopped: 'neutral', New: 'neutral', Call: 'warn', Going: 'neutral', Steady: 'ok' };

function clientsPanel(r) {
  const find = h('form', { novalidate: true, role: 'search' }, field(t('fdFind'), input('q', 'search', '', { maxlength: 100, autocomplete: 'off' })), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('fdFindGo'))));
  const found = h('div', { 'aria-live': 'polite' });
  find.addEventListener('submit', (event) => {
    event.preventDefault();
    const q = find.q.value.trim();
    if (q.length < 2) return showErrors(find, [{ name: 'q', message: t('errRequired') }]);
    submitting(find, async () => {
      const { items } = await api('GET', `/v1/founder/companies?q=${encodeURIComponent(q)}`);
      found.replaceChildren(items.length ? h('ul', { class: 'fd-list' }, items.map((x) => {
        const add = button(t('fdJoin'), { class: 'btn btn-secondary btn-small', 'aria-label': `${t('fdJoin')}: ${x.name}` });
        add.addEventListener('click', () => act(add, () => send({ kind: 'join', companyId: x.id })));
        return h('li', { class: 'actions' }, h('span', null, x.name), add);
      })) : h('p', null, t('fdNotFound')));
    });
  });
  return h('section', { class: 'panel', 'aria-labelledby': 'fd-clients' }, h('h2', { id: 'fd-clients' }, t('fdClients')), r.clients.length ? h('p', { class: 'hint' }, t('fdHealthHint', { n: r.clients.filter((x) => health(x).state === 'Call').length })) : null,
    r.clients.length ? h('table', { class: 'stack' }, head('fdCompany', 'fdHealth', 'fdStageCol', 'fdTasks', 'fdAnswers', 'fdLast'), h('tbody', null, r.clients.map((x) => {
      const leave = button(t('fdLeave'), { class: 'link-btn', 'aria-label': `${t('fdLeave')}: ${x.name}` });
      leave.addEventListener('click', () => { if (confirm(`${t('fdLeave')}: ${x.name}?`)) act(leave, () => send({ kind: 'leave', companyId: x.id })); });
      const now = health(x);
      return h('tr', { 'data-health': now.state }, cell('fdCompany', x.name, h('br'), leave), cell('fdHealth', badge(HEALTH[now.state], t(`fdH${now.state}`)), now.state === 'Stopped' || !now.missing.length ? null : h('div', { class: 'hint' }, `${t('fdNoYet')} ${now.missing.map((key) => t(key)).join(', ')}`)), cell('fdStageCol', x.stage ? t(`fdS_${x.stage}`) : '-', x.reason ? `: ${t(`fdR_${x.reason}`)}` : null), cell('fdTasks', x.buyer ? `${x.useful} / ${x.tasks}` : '-'), cell('fdAnswers', x.supplier ? String(x.answers) : '-'), cell('fdLast', x.lastAt ? dateText(x.lastAt) : '-'));
    }))) : h('p', null, t('fdNoClients')), find, found);
}

function entryForm(clients) {
  const options = (all, prefix) => all.map((x) => [x, t(prefix + x)]);
  const company = (required) => field(t('fdCompany'), select('companyId', [...(required ? [] : [['', t('fdNoCompany')]]), ...clients.map((x) => [x.id, x.name])], ''));
  const amount = (key) => field(t(key), input('amount', 'text', '', { inputmode: 'decimal', maxlength: 14, autocomplete: 'off' }));
  const minutes = (name, key, hint) => field(t(key), input(name, 'text', '', { inputmode: 'numeric', maxlength: 5, autocomplete: 'off' }), hint ? { hint } : {});
  const parts = { // what each kind asks for
    stage: () => { const stage = select('stage', options(STAGES, 'fdS_'), 'invited'), why = field(t('fdReason'), select('reason', options(REASONS, 'fdR_'), 'other')); why.hidden = true; stage.addEventListener('change', () => { why.hidden = stage.value !== 'stopped'; }); return [company(true), field(t('fdStageCol'), stage), why]; },
    time: () => [company(true), minutes('before', 'fdBefore', t('fdTimeHint')), minutes('after', 'fdAfter')],
    price: () => [company(true), field(t('fdPlan'), select('plan', options(PLANS, 'fdP_'), 'buyer_pro')), amount('fdMonthPrice'), field(t('fdAnswer'), select('answer', options(ANSWERS, 'fdA_'), 'thinks'))],
    support: () => [company(false), field(t('fdTopic'), select('topic', options(TOPICS, 'fdT_'), 'request'))],
    cost: () => [field(t('fdCost'), select('cost', options(COSTS, 'fdC_'), 'infrastructure')), amount('fdAmount')],
  };
  const kinds = KINDS.filter((x) => clients.length || !['stage', 'time', 'price'].includes(x)), kind = select('kind', options(kinds, 'fdK_'), kinds[0]), body = h('div', null, parts[kinds[0]]());
  kind.addEventListener('change', () => body.replaceChildren(...parts[kind.value]()));
  const form = h('form', { novalidate: true }, field(t('fdKind'), kind), body, field(t('fdNote'), input('note', 'text', '', { maxlength: 300, autocomplete: 'off' }), { hint: t('fdNoteHint'), optional: true }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('fdSave'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const entry = {}, errors = [];
    for (const x of form.elements) if (x.name && x.name !== 'amount' && x.value.trim() && !x.closest('[hidden]')) entry[x.name] = x.value.trim();
    if (form.elements.amount) { entry.amountMinor = toMinor(form.elements.amount.value); if (!entry.amountMinor || entry.amountMinor === '0') errors.push({ name: 'amount', message: t('errRequired') }); }
    for (const name of ['before', 'after']) if (form.elements[name] && !/^[1-9]\d{0,4}$/.test(entry[name] ?? '')) errors.push({ name, message: t('errRequired') });
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      try { await send(entry); } catch (error) {
        if (error.body?.field === 'note') return showErrors(form, [{ name: 'note', message: t('fdNoteHint') }]);
        throw error;
      }
    });
  });
  return h('details', { 'data-entry': '' }, h('summary', null, t('fdAdd')), form);
}

function journalPanel(items, clients) {
  const words = (x) => {
    const b = x.body;
    return [b.stage && t(`fdS_${b.stage}`), b.reason && t(`fdR_${b.reason}`), b.before && t('fdSavedText', { before: b.before, after: b.after, n: 1 }).replace(/ \(1\)$/, ''), b.plan && t(`fdP_${b.plan}`), b.topic && t(`fdT_${b.topic}`), b.cost && t(`fdC_${b.cost}`), b.amountMinor && money(b.amountMinor), b.answer && t(`fdA_${b.answer}`), b.note].filter(Boolean).join(' · ');
  };
  return h('section', { class: 'panel', 'aria-labelledby': 'fd-journal' }, h('h2', { id: 'fd-journal' }, t('fdJournal')), h('p', { class: 'hint' }, t('fdJournalHint')), entryForm(clients),
    items.length ? h('ul', { class: 'fd-list', 'data-journal': '' }, items.map((x) => {
      const undo = KINDS.includes(x.kind) && !x.cancelled ? button(t('fdCancel'), { class: 'link-btn', 'aria-label': `${t('fdCancel')} ${x.id}` }) : null;
      undo?.addEventListener('click', () => { if (confirm(`${t('fdCancel')} ${x.id}?`)) act(undo, () => api('POST', `/v1/founder/journal/${x.id}/cancel`).then(() => { setFlash(t('fdSavedNow')); route(); })); });
      return h('li', null, h('div', null, h('b', null, `${x.id}. ${t(`fdK_${x.kind}`, { n: x.cancels })}`), x.company ? ` - ${x.company}` : null, x.cancelled ? [' ', badge('neutral', t('fdCancelled'))] : null), h('div', null, words(x)), h('div', { class: 'hint' }, dateTimeText(x.at), undo ? [' ', undo] : null));
    })) : null);
}

export async function founderPage() {
  const asked = new URLSearchParams(location.hash.split('?')[1] ?? ''), days = ['30', '90', '365'].includes(asked.get('days')) ? asked.get('days') : '30', who = asked.get('companies') === 'all' ? 'all' : 'pilot';
  const got = await moderatorOnly(() => Promise.all([api('GET', `/v1/founder/report?days=${days}&companies=${who}`), api('GET', '/v1/founder/journal')]), t('fdTitle'));
  if (!got) return;
  const [r, { items }] = got, i = r.intelligence, q = r.requests, s = r.suppliers;
  const pick = (name, options, value) => { const x = select(name, options, value); x.addEventListener('change', () => { location.hash = `#/moderation/founder?days=${filters.days.value}&companies=${filters.companies.value}`; }); return x; };
  const filters = { days: null, companies: null };
  filters.days = pick('days', ['30', '90', '365'].map((n) => [n, t('fdDays', { n })]), days);
  filters.companies = pick('companies', [['pilot', t('fdPilot')], ['all', t('fdAll')]], who);
  page(t('fdTitle'), modTabs('founder'), r.invented ? noteBox('info', t('fdInvented')) : null,
    h('div', { class: 'duo' }, field(t('fdPeriod'), filters.days), field(t('fdWho'), filters.companies)),
    metrics(metric(t('fdStar'), String(r.northStar.period), `${t('fdStarHint')} ${t('fdStarOf', { total: r.northStar.total, tasks: r.northStar.tasks })}`), metric(t('fdMrr'), money(r.money.mrrMinor), t('fdMoneyHint'))),
    criteria(r),
    h('div', { class: 'duo' }, funnel(r),
      list('fd-suppliers', t('fdSuppliers'), [[t('fdRegistered'), String(s.companies)], [t('fdInvited'), String(s.invited)], [t('fdActive'), part(s.active, s.companies)], [t('fdOpened'), part(s.openedAnswered, s.opened)],
        [t('fdPerRequest'), q.total ? (Number(q.offers) / q.total).toFixed(1).replace('.', state.lang === 'en' ? '.' : ',') : '-'], [t('fdFirstOffer'), took(q.toFirstOffer)], [t('fdSellersBack'), part(s.repeated, s.answered)]])),
    h('div', { class: 'duo' }, list('fd-intel', t('fdIntel'), [[t('fdSearches'), String(i.searches)], [t('fdResearches'), `${i.finished} / ${i.researches}`], [t('fdComparisons'), `${i.comparisons} / ${i.trials}`], [t('fdReports'), String(i.reports)],
      [t('fdIntelBack'), part(i.repeated, i.companies)], [t('fdAlone'), String(i.usefulAlone)], [t('fdSaved'), i.savedTime.before === null ? t('fdCases', { n: i.savedTime.n }) : t('fdSavedText', i.savedTime)]]), moneyPanel(r)),
    r.money.prices.length ? h('section', { class: 'panel', 'aria-labelledby': 'fd-prices' }, h('h2', { id: 'fd-prices' }, t('fdPrices')), h('p', { class: 'hint' }, t('fdPricesHint')), h('table', { class: 'stack' }, head('fdPlan', 'fdMonthPrice', 'fdAsked', 'fdAgreed', 'fdPaidN'),
      h('tbody', null, r.money.prices.map((x) => h('tr', null, cell('fdPlan', t(`fdP_${x.plan}`)), cell('fdMonthPrice', money(x.amountMinor)), cell('fdAsked', String(x.asked)), cell('fdAgreed', String(x.agreed)), cell('fdPaidN', String(x.paid))))))) : null,
    clientsPanel(r),
    list('fd-support', t('fdSupport'), [[t('fdAskedHelp'), String(r.support.asked)], [t('fdOpenCases'), `${r.support.complaints} / ${r.support.appeals} / ${r.support.privacy}`], [t('fdErrors'), String(r.support.errors)]]),
    journalPanel(items, r.clients));
}
