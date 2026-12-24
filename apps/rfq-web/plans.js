// TAP-077: the plan of a supplier and the operator's list of plans. With plans switched off on the server nothing here is shown.
import {
  act, api, base, button, can, company, dateText, field, go, h, input, moderatorOnly, modTabs, money, page, radios, route, setFlash, showErrors, state, submitting, t,
} from './app.js';

/** Whether this server has plans at all; asked once with the list of companies. */
export async function loadPlans() {
  const c = state.companies.find((x) => x.services?.rfq?.status === 'active' && x.services.rfq.role && x.services.rfq.isSupplier);
  state.plans = c ? await api('GET', `/v1/companies/${c.id}/plan`).then((x) => x.enabled, () => false) : false;
}
export const loadPlan = () => (state.plans && company()?.isSupplier ? api('GET', `${base()}/plan`).catch(() => null) : null);
export const planName = (period) => t(period === 'year' ? 'planYear' : 'planMonth');
/** The plan picked on the front page: #/plan?period=year. */
export const pickedPlan = () => { const x = new URLSearchParams(location.hash.split('?')[1] ?? '').get('period'); return ['free', 'month', 'year'].includes(x) ? x : null; };
const left = (p) => Math.max(0, p.limit - p.used);

export async function planPage() {
  const picked = pickedPlan();
  if (picked && !company().isSupplier) return page(t('navPlan'), h('p', null, t('planLead')), h('div', { class: 'panel' }, h('p', null, t('planSellers')), h('p', null, h('a', { href: '#/company' }, t('navCompany')))));
  const p = await api('GET', `${base()}/plan`);
  if (!p.enabled) return go('#/home');
  const manages = can('members') && can('sell');
  const fresh = !p.period; // the free period has not started yet
  const now = p.active ? t(p.paid ? 'planPaidNow' : 'planTrialNow', { plan: planName(p.period), date: dateText(p.until) })
    : [p.period ? `${t('planEnded', { plan: planName(p.period), date: dateText(p.until) })} ` : '', t('planFreeNow', { used: Math.min(p.used, p.limit), limit: p.limit })];
  // A plan picked on the front page is marked; it starts only by the button here.
  const mark = manages && ['month', 'year'].includes(picked) && picked !== p.period ? picked : null;
  const less = BigInt(p.month.priceMinor) * 12n - BigInt(p.year.priceMinor);
  const about = {
    free: [t('planFreeFor'), t('planFreeC'), t('planFreeD')],
    month: [t('planMonthFor', { n: p.limit }), t('planMonthPay', { price: money(p.month.priceMinor) }), t('planOnce'), t('planHow3')],
    year: [t('planYearFor'), t('planYearPay', { price: money(p.year.priceMinor) }), less > 0n ? t('planYearLess', { price: money(String(less)) }) : null, t('planOnce'), t('planHow3')],
  };
  const more = (id, name) => { const [fit, ...facts] = about[id.slice(5)].filter(Boolean);
    return h('details', null, h('summary', null, t('planMore'), h('span', { class: 'sr-only' }, `: ${name}`)), h('p', null, fit), h('ul', null, facts.map((x) => h('li', null, x)))); };
  const card = (id, name, price, points, foot) => h('li', { class: mark && id === `plan-${mark}` ? 'card plan is-picked' : 'card plan' }, h('h3', { id }, name), h('p', { class: 'plan-price' }, price),
    h('ul', null, points.filter(Boolean).map((x) => h('li', null, x))), h('div', { class: 'card-actions' }, foot), more(id, name));
  const paid = (period) => {
    const own = p.period === period;
    const { priceMinor, freeMonths } = p[period];
    const choose = () => button([t('planChoose'), h('span', { class: 'sr-only' }, `: ${planName(period)}`)], { class: period === 'year' ? 'btn' : 'btn btn-secondary', 'data-plan': period,
      onclick: (event) => act(event.currentTarget, async () => { await api('PUT', `${base()}/plan`, { period }); setFlash(t('planSaved')); }) });
    // Before the first payment the free months of the new plan are counted from the first day, so the shorter plan cuts them.
    const shorter = p.active && !p.everPaid && period === 'month' && p.period === 'year';
    return card(`plan-${period}`, planName(period), t(period === 'year' ? 'planPerYear' : 'planPerMonth', { price: money(priceMinor) }),
      [fresh && freeMonths ? h('strong', null, t(freeMonths === 1 ? 'planFirstMonth' : 'planFirstMonths', { n: freeMonths })) : null, t('planUnlimited'),
        period === 'year' ? t('planYearSaves', { price: money(String(BigInt(priceMinor) / 12n)) }) : null],
      own ? h('span', { class: `badge ${p.active ? 'badge-ok' : 'badge-warn'}` }, t(p.active ? 'planCurrent' : 'planWaits'))
        : manages ? [choose(), shorter ? h('p', { class: 'hint' }, t('planShorter', { date: dateText(p.trialFrom) })) : null] : null);
  };
  const root = page(t('navPlan'), h('p', null, t('planLead')), mark ? h('p', { class: 'notice' }, t('planPicked', { plan: planName(mark) })) : null,
    h('section', { class: 'panel', 'aria-labelledby': 'plan-now' }, h('h2', { id: 'plan-now' }, t('planNow')), h('p', null, now),
      !p.active && p.period ? h('p', null, t('planTrialOver')) : null),
    h('h2', null, t('planAll')),
    h('ul', { class: 'plans' },
      card('plan-free', t('planFree'), money('0'), [t('planFreeA', { n: p.limit }), t('planFreeB')], p.active ? h('p', { class: 'hint' }, t('planBack')) : h('span', { class: 'badge badge-ok' }, t('planCurrent'))),
      paid('month'), paid('year')),
    manages ? null : h('p', { class: 'hint' }, t('planManager')),
    h('section', { class: 'panel', 'aria-labelledby': 'plan-how' }, h('h2', { id: 'plan-how' }, t('planHow')), h('ul', null, h('li', null, t('planHow1')), h('li', null, t('planHow2')), h('li', null, t('planHow3')))));
  if (mark) root.querySelector('.is-picked').scrollIntoView({ block: 'center' });
}

/** Above the form of a new offer: how many answers are left; without any the form gives way to the plans. */
export function planNotice(p) {
  if (!p?.enabled || p.active) return null;
  const link = h('a', { href: '#/plan' }, t('planGo'));
  return left(p) ? h('p', { class: 'hint', 'data-plan-left': left(p) }, t('planLeft', { n: left(p), limit: p.limit }), ' ', link)
    : h('div', { class: 'notice notice-warn', 'data-plan-left': 0 }, t('errPlan'), ' ', link);
}
export const planSpent = (p) => Boolean(p?.enabled && !p.active && !left(p));

/** "To do" of the overview: a plan that ends within a week, or no answers left. */
export function planJob(p) {
  if (!p?.enabled) return null;
  const ends = p.active && new Date(p.until) - Date.now() < 7 * 86400_000;
  if (!ends && !planSpent(p)) return null;
  return h('li', { class: 'card todo' }, h('div', null, h('h3', null, t(ends ? 'td_planEnds' : 'td_planSpent')),
    h('p', null, ends ? t(p.paid ? 'planPaidNow' : 'planTrialNow', { plan: planName(p.period), date: dateText(p.until) }) : t('errPlan'))),
  h('a', { class: 'btn btn-secondary', href: '#/plan' }, t('planGo')));
}

export async function planQueuePage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/plans'), t('modPlansTitle'));
  if (!data) return;
  const root = page(t('modPlansTitle'), modTabs('plans'), h('p', null, t(data.enabled ? 'modPlansLead' : 'planOff')));
  if (!data.items.length) return root.append(h('p', { class: 'panel' }, t('modPlansEmpty')));
  for (const x of data.items) {
    const form = h('form', { novalidate: true, class: 'decision' },
      radios(t('planPeriod'), 'period', [['month', `${t('planMonth')} - ${money(data.month)}`], ['year', `${t('planYear')} - ${money(data.year)}`]], x.period),
      field(t('planRef'), input('reference', 'text', '', { maxlength: 100, autocomplete: 'off' }), { hint: t('planRefHint') }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('planRecord'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const reference = form.reference.value.trim();
      if (reference.length < 3) return showErrors(form, [{ name: 'reference', message: t('planRefHint') }]);
      const period = form.querySelector('input[name="period"]:checked').value;
      if (!confirm(t('planSure', { company: x.company, price: money(data[period]) }))) return;
      submitting(form, async () => {
        const { until } = await api('POST', `/v1/moderation/plans/${x.companyId}`, { period, reference });
        setFlash(t('planRecorded', { date: dateText(until) }));
        route();
      });
    });
    root.append(h('article', { class: 'panel', 'aria-labelledby': `plan-${x.companyId}` }, h('h2', { id: `plan-${x.companyId}` }, x.company),
      h('p', { class: 'badges' }, h('span', { class: `badge ${x.active ? 'badge-ok' : 'badge-warn'}` }, t(x.active ? (x.paid ? 'planIsPaid' : 'planIsTrial') : 'planIsOver'))),
      h('dl', { class: 'facts' }, h('dt', null, t('navPlan')), h('dd', null, planName(x.period)), h('dt', null, t('planUntil')), h('dd', null, dateText(x.until)),
        h('dt', null, t('planLast')), h('dd', null, x.lastReference ?? '-')),
      data.enabled ? h('details', null, h('summary', null, t('planRecord')), form) : null));
  }
}
