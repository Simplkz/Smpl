// TAP-077: the plan of a supplier and the operator's list of plans. With plans switched off on the server nothing here is shown.
import { api, base, company, dateText, state } from './app.js';
import { h, noteBox, t } from './ui.js';


/** Whether this server has plans at all: it comes with the list of companies. */
export function loadPlans(enabled) {
  const c = state.companies.find((x) => x.services?.rfq?.status === 'active' && x.services.rfq.role && x.services.rfq.isSupplier);
  state.plans = Boolean(c && enabled);
}
export const loadPlan = () => (state.plans && company()?.isSupplier ? api('GET', `${base()}/plan`).catch(() => null) : null);
export const planName = (period) => t(period === 'year' ? 'planYear' : 'planMonth');
/** The plan picked on the front page: #/plan?period=year. */
export const pickedPlan = () => { const x = new URLSearchParams(location.hash.split('?')[1] ?? '').get('period'); return ['free', 'month', 'year'].includes(x) ? x : null; };
const left = (p) => Math.max(0, p.limit - p.used);

/** Above the form of a new offer: how many answers are left; without any the form gives way to the plans. */
export function planNotice(p) {
  if (!p?.enabled || p.active) return null;
  const link = h('a', { href: '#/plan' }, t('planGo'));
  return left(p) ? h('p', { class: 'hint', 'data-plan-left': left(p) }, t('planLeft', { n: left(p), limit: p.limit }), ' ', link)
    : noteBox({ kind: 'warn', 'data-plan-left': 0 }, t('errPlan'), ' ', link);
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
