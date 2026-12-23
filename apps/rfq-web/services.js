// TAP-064 (CR-003): the two services of Klick - price requests (RFQ) and Wholesale. A company connects each of them by
// itself, a person gets a role in each of them by itself, and each has its own cabinet: menu, overview, notifications.
// The address says which cabinet is open. The API decides about the access again; this file only shows it.
// app.js and this file import each other: nothing at the top level may call app.js.
import {
  act, api, base, button, can, check, company, errorText, field, go, h, icon, loadCompanies, page, radios, safeGet, safeSet, select, setFlash, showErrors, state,
  submitting, t,
} from './app.js';

const ROLES = ['admin', 'member', 'procurement', 'sales', 'viewer'];
const HOME = { rfq: '#/home', wholesale: '#/wholesale' };
const RFQ_PAGES = /^\/(home|saved|requests|feed|offers|reports|reviews|transfer|notifications)(\/|$)/;

/** The services this server runs. */
export const services = () => (state.ws ? ['rfq', 'wholesale'] : ['rfq']);
export const serviceName = (service) => t(`sv_${service}`);
/** Connected, and the person has a role in it. */
export const opened = (service, c = company()) => Boolean(services().includes(service) && c?.services?.[service]?.status === 'active' && c.services[service].role);
export const serviceHome = (service = state.service) => HOME[service];
/** The service a page belongs to; null for pages of the company and the account. */
export const serviceOf = (path) => (/^\/wholesale(\/|$)/.test(path) ? 'wholesale' : RFQ_PAGES.test(path) ? 'rfq' : null);

/** Sets the cabinet for the page that opens. Pages of the company and the account keep the last one. */
export function chooseService(path, query) {
  const wish = new URLSearchParams(query ?? '').get('service');
  const known = (service) => (services().includes(service) ? service : null);
  state.service = known(serviceOf(path)) ?? known(wish) ?? known(state.service) ?? known(safeGet('klick-service')) ?? 'rfq';
  if (state.me && company() && !serviceOf(path) && !opened(state.service)) state.service = services().find((x) => opened(x)) ?? state.service;
  safeSet('klick-service', state.service);
  document.body.dataset.service = state.service;
}

// ---------- Connecting ----------
/** What a company says when it connects a service: what it will do there, the authority and the rules. */
function connection(service, sides) {
  const card = (name, title, why, picture) => {
    const box = check(t(`${title}_${service}`), h('input', { name, checked: sides[name] }));
    box.className = 'role-card';
    box.querySelector('label').append(h('span', { class: 'hint' }, t(`${why}_${service}`)));
    box.append(icon(picture));
    return box;
  };
  const rules = (state.texts ?? []).some((x) => x.kind === 'rules');
  return [
    h('fieldset', { 'data-field': 'isBuyer' }, h('legend', null, t('svWhat')), h('p', { class: 'hint' }, t('svBoth')),
      h('div', { class: 'role-cards' }, card('isBuyer', 'svBuy', 'svBuyWhy', 'list'), card('isSupplier', 'svSell', 'svSellWhy', 'send'))),
    check(t('svAuthority'), h('input', { name: 'authority' })),
    check(t('svRules', { service: serviceName(service) }), h('input', { name: 'rules' })),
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
/** For a new company: the choice of the first service, and its fields below. */
export function firstService() {
  const part = h('div');
  const draw = (service) => part.replaceChildren(...connection(service, { isBuyer: true, isSupplier: false }).filter(Boolean));
  draw(state.service);
  if (services().length < 2) return { nodes: [part], value: () => 'rfq' };
  const choice = radios(t('svChoose'), 'service', services().map((x) => [x, `${serviceName(x)}. ${t(`svAbout_${x}`)}`]), state.service);
  choice.querySelector('legend').after(h('p', { class: 'hint' }, t('svChooseHint')));
  const value = () => choice.querySelector('input:checked').value;
  choice.addEventListener('change', () => draw(value()));
  return { nodes: [choice, part], value };
}
/** In place of a cabinet the person cannot enter: connect the service, or whom to ask. */
export function connectPage(service) {
  const c = company();
  const mine = c.services?.[service];
  const name = serviceName(service);
  const others = services().filter((x) => opened(x, c));
  const back = others.length ? h('p', null, others.map((x) => h('a', { class: 'btn btn-secondary', href: serviceHome(x) }, t('svOpen', { service: serviceName(x) })))) : null;
  if (mine?.status === 'active') return page(name, h('div', { class: 'panel' }, h('p', null, t('svNoRole', { service: name }))), back);
  const about = h('p', null, t(`svAbout_${service}`));
  if (!can('members')) return page(name, about, h('div', { class: 'panel' }, h('p', null, t(mine ? 'svAskOff' : 'svAsk', { service: name }))), back);
  const form = h('form', { novalidate: true },
    h('p', { class: 'hint' }, t(mine ? 'svAgainLead' : 'svConnectLead')),
    connection(service, { isBuyer: mine?.isBuyer ?? c.isBuyer, isSupplier: mine?.isSupplier ?? c.isSupplier }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('svConnect'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = connectionErrors(form);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      await api('PUT', `${base()}/services/${service}`, connectionBody(form));
      await loadCompanies();
      setFlash(t('svConnected', { service: name }));
      go(serviceHome(service));
    });
  });
  page(t('svConnectTitle', { service: name }), about, h('div', { class: 'panel' }, form), back);
}

// ---------- The switch between cabinets ----------
/** Only connected services where the person has a role; nothing to choose, no switch. */
export function serviceSwitch() {
  const open = services().filter((x) => opened(x));
  if (services().length < 2) return null;
  if (open.length < 2) return h('span', { class: 'side-service' }, serviceName(state.service));
  return h('div', { class: 'service-switch', role: 'group', 'aria-label': t('svSwitch') }, open.map((x) => h('a', { href: serviceHome(x), 'aria-current': x === state.service ? 'true' : null }, t(`svShort_${x}`))));
}

// ---------- On the company page ----------
export function servicesPanel() {
  const c = company();
  const list = services();
  if (list.length < 2 && opened('rfq', c)) return null;
  const owner = c.role === 'owner';
  const item = (service) => {
    const mine = c.services?.[service];
    const active = mine?.status === 'active';
    const name = serviceName(service);
    const sides = active ? sidesForm(service, mine, service === 'rfq' ? owner : mine.role === 'admin') : null;
    const off = active && owner ? h('details', null, h('summary', null, t('svOff')), h('p', null, t('svOffWhat', { service: name })),
      h('div', { class: 'actions' }, button(t('svOffGo'), { class: 'btn btn-danger', 'aria-label': `${t('svOffGo')}: ${name}`, onclick: async (event) => {
        if (!confirm(t('svOffConfirm', { service: name }))) return;
        await act(event.target, async () => { await api('DELETE', `${base()}/services/${service}`); await loadCompanies(); setFlash(t('svOffDone', { service: name })); });
      } }))) : null;
    return h('li', { class: 'card' },
      h('p', { class: 'badges' }, h('span', { class: `badge ${active ? 'badge-ok' : ''}`.trim() }, t(active ? 'svOn' : mine ? 'svWasOn' : 'svNotOn'))),
      h('h3', null, name), h('p', null, t(`svAbout_${service}`)),
      active ? h('p', { class: 'meta' }, h('span', null, [mine.isBuyer && t(`svBuy_${service}`), mine.isSupplier && t(`svSell_${service}`)].filter(Boolean).join('; ')),
        h('span', null, `${t('svMyRole')}: ${mine.role ? t(`role_${mine.role}`) : t('svNone')}`)) : null,
      h('div', { class: 'actions' }, active && mine.role ? h('a', { class: 'btn btn-secondary', href: serviceHome(service) }, t('svGo'), h('span', { class: 'sr-only' }, `: ${name}`)) : null,
        !active && can('members') ? h('a', { class: 'btn btn-secondary', href: serviceHome(service) }, t('svConnect'), h('span', { class: 'sr-only' }, `: ${name}`)) : null),
      sides, off);
  };
  return h('section', { class: 'services', 'aria-labelledby': 'services-h' }, h('h2', { id: 'services-h' }, t('svTitle')), h('p', { class: 'hint' }, t('svLead')), h('ul', { class: 'cards' }, list.map(item)));
}
function sidesForm(service, mine, may) {
  if (!may) return null;
  const form = h('form', { novalidate: true }, h('fieldset', { 'data-field': 'isBuyer' }, h('legend', null, t('svWhat')),
    check(t(`svBuy_${service}`), h('input', { name: 'isBuyer', checked: mine.isBuyer })), check(t(`svSell_${service}`), h('input', { name: 'isSupplier', checked: mine.isSupplier }))),
  h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('save'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!form.isBuyer.checked && !form.isSupplier.checked) return showErrors(form, [{ name: 'isBuyer', message: t('rolesError') }]);
    submitting(form, async () => {
      await api('PATCH', service === 'rfq' ? base() : `${base()}/services/${service}`, { isBuyer: form.isBuyer.checked, isSupplier: form.isSupplier.checked });
      await loadCompanies();
      setFlash(t('saved'));
      go('#/company');
    });
  });
  return h('details', null, h('summary', null, t('svSides')), form);
}

// ---------- Roles ----------
/** The services a company works in now: roles are given only there. */
export const staffed = () => services().filter((x) => company().services?.[x]?.status === 'active');
/** With two services the role in the company says only who manages people; the work is in the roles of services. */
export const separateRoles = () => services().length > 1;
const roleOptions = () => [['', t('svNone')], ...ROLES.map((role) => [role, t(`role_${role}`)])];
const accessOptions = (withAdmin) => [['member', t('svStaff')], ...(withAdmin ? [['admin', t('svManager')]] : [])];
/** For an invitation: the access to the company and a role in each service. */
export function inviteAccess(withAdmin) {
  const access = select('inviteRole', accessOptions(withAdmin), 'member');
  const roles = staffed().map((service) => [service, select(`invite-${service}`, roleOptions(), service === state.service ? 'viewer' : '')]);
  return {
    nodes: [field(t('svAccess'), access), ...roles.map(([service, node]) => field(t('svRoleIn', { service: serviceName(service) }), node))],
    value: () => ({ role: access.value, services: Object.fromEntries(roles.filter(([, node]) => node.value).map(([service, node]) => [service, node.value])) }),
  };
}
/** The cells of one member in the team table. */
export function memberRoles(m, { fixed, manage, withAdmin, save }) {
  const cell = (label, node) => h('td', { 'data-label': label }, node);
  const control = (options, value, label, body) => {
    const node = select('role', options, value);
    node.setAttribute('aria-label', `${label}: ${m.email}`);
    node.addEventListener('change', () => save(m, body(node.value)));
    return node;
  };
  const staff = ['owner', 'admin'].includes(m.role) ? m.role : 'member';
  const accessName = { owner: t('role_owner'), admin: t('svManager'), member: t('svStaff') }[staff];
  return [
    cell(t('svAccess'), fixed ? accessName : control(accessOptions(withAdmin || staff === 'admin'), staff, t('svAccess'), (role) => ({ role, services: {} }))),
    ...staffed().map((service) => {
      const role = m.services?.[service] ?? '';
      return cell(serviceName(service), !manage || m.role === 'owner' || fixed ? (role ? t(`role_${role}`) : t('svNone'))
        : control(roleOptions(), role, serviceName(service), (value) => ({ services: { [service]: value || null } })));
    }),
  ];
}
/** The name of a role in the company: with two services only who manages people matters there. */
export const companyRole = (role) => (separateRoles() && role !== 'owner' ? t(role === 'admin' ? 'svManager' : 'svStaff') : t(`role_${role}`));
export const rolesText = (roles) => Object.entries(roles ?? {}).filter(([service, role]) => role && services().includes(service)).map(([service, role]) => `${serviceName(service)} - ${t(`role_${role}`)}`).join('; ');
/** A line of the team journal about a service; null for the other lines. */
export function journalLine(e, who) {
  const service = e.service ? serviceName(e.service) : '';
  const role = (value) => (value ? t(`role_${value}`) : t('svNone'));
  if (e.action === 'service_connected') return t('svJournalOn', { service });
  if (e.action === 'service_disconnected') return t('svJournalOff', { service });
  if (e.action === 'service_role') return t('svJournalRole', { who, service, from: role(e.oldRole), to: role(e.newRole) });
  return null;
}
/** The server's refusal in the person's words; null leaves the general text. */
export function serviceError({ status, body }) {
  if (status === 409 && body.message === 'service_busy') return t('svBusy');
  if (status === 403 && body.message === 'service_not_connected') return t('svNotConnected');
  if (status === 403 && body.message === 'no_service_role') return t('svNoRoleShort');
  return null;
}
