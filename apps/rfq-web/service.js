// The company and the price requests (TAP-064, TAP-074): the company connects them with its authority confirmed and the rules
// accepted, colleagues work in them by role. The API decides about the access again; this file only shows it.
// app.js and this file import each other: nothing at the top level may call app.js.
import { api, base, can, company, go, loadCompanies, page, setFlash, state, submitting } from './app.js';
import { check, h, icon, showErrors, t } from './ui.js';

const CABINET = /^\/(home|saved|analytics|purchases|requests|suppliers|feed|offers|reports|reviews|transfer|notifications)(\/|$)/;
/** Pages of the work itself; pages of the company and the account open without it too. */
export const inCabinet = (path) => CABINET.test(path);
/** Connected, and the person has a role in it. */
export const opened = (c = company()) => Boolean(c?.services?.rfq?.status === 'active' && c.services.rfq.role);

// ---------- Connecting ----------
/** What a company says when it starts: what it will do, the authority and the rules. */
export function connection(sides) {
  const card = (name, title, why, picture) => {
    const box = check(t(title), h('input', { name, checked: sides[name] }));
    box.className = 'role-card';
    box.querySelector('label').append(h('span', { class: 'hint' }, t(why)));
    box.append(icon(picture));
    return box;
  };
  const rules = (state.texts ?? []).some((x) => x.kind === 'rules');
  return [
    h('fieldset', { 'data-field': 'isBuyer' }, h('legend', null, t('svWhat')), h('p', { class: 'hint' }, t('svBoth')),
      h('div', { class: 'role-cards' }, card('isBuyer', 'svBuy', 'svBuyWhy', 'list'), card('isSupplier', 'svSell', 'svSellWhy', 'send'))),
    check(t('svAuthority'), h('input', { name: 'authority' })),
    check(t('svRules'), h('input', { name: 'rules' })),
    rules ? h('p', { class: 'hint' }, h('a', { href: '#/docs/rules', target: '_blank', rel: 'noopener' }, t('svRulesRead'))) : null,
  ];
}
export function connectionErrors(form) {
  const errors = [];
  if (!form.isBuyer.checked && !form.isSupplier.checked) errors.push({ name: 'isBuyer', message: t('rolesError') });
  if (!form.authority.checked) errors.push({ name: 'authority', message: t('svAuthorityError') });
  if (!form.rules.checked) errors.push({ name: 'rules', message: t('svRulesError') });
  return errors;
}
export const connectionBody = (form) => ({ isBuyer: form.isBuyer.checked, isSupplier: form.isSupplier.checked, authority: form.authority.checked, rules: form.rules.checked });
/** In place of the cabinet the person cannot enter: connect the requests, or whom to ask. */
export function connectPage() {
  const c = company();
  const mine = c.services?.rfq;
  const name = t('sv_rfq');
  if (mine?.status === 'active') return page(name, h('div', { class: 'panel' }, h('p', null, t('svNoRole'))));
  const about = h('p', null, t('svAbout'));
  if (!can('members')) return page(name, about, h('div', { class: 'panel' }, h('p', null, t(mine ? 'svAskOff' : 'svAsk'))));
  const form = h('form', { novalidate: true },
    h('p', { class: 'hint' }, t(mine ? 'svAgainLead' : 'svConnectLead')),
    connection({ isBuyer: mine?.isBuyer ?? true, isSupplier: mine?.isSupplier ?? false }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('svConnect'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = connectionErrors(form);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      await api('PUT', `${base()}/services/rfq`, connectionBody(form));
      await loadCompanies();
      setFlash(t('svConnected'));
      go('#/home');
    });
  });
  page(t('svConnectTitle'), about, h('div', { class: 'panel' }, form));
}

/** A line of the team journal about the service; null for the other lines. */
export function journalLine(e, who) {
  const role = (value) => (value ? t(`role_${value}`) : t('svNone'));
  if (e.action === 'service_connected') return t('svJournalOn');
  if (e.action === 'service_disconnected') return t('svJournalOff');
  if (e.action === 'service_role') return t('svJournalRole', { who, from: role(e.oldRole), to: role(e.newRole) });
  return null;
}
/** The server's refusal in the person's words; null leaves the general text. */
export function serviceError({ status, body }) {
  if (status === 409 && body.message === 'service_busy') return t('svBusy');
  if (status === 403 && body.message === 'service_not_connected') return t('svNotConnected');
  if (status === 403 && body.message === 'no_service_role') return t('svNoRoleShort');
  return null;
}
