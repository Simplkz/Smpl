// TAP-105: closed requests - who sees a request, the buyer's own suppliers, one-time links and the supplier's agreement.
// Klick sends the link to nobody: the buyer copies it. Its secret part stands after #, so it reaches no server log.
import {
  act, announce, api, ApiError, base, button, can, clearErrors, company, companyName, dateText, dateTimeText, field, h, input, keepInvite, loadReference, page, radios, required, select, setFlash,
  showErrors, state, submitting, t, go,
} from './app.js';
import { bindAnswer, dropAnswer, hasAnswer, linkFacts, linkLines, linkPrices } from './answers.js';
import { guestLook, guestPage } from './guests.js';

/** The section exists only where the server has it and the role may see it. */
export const hasInvites = (c) => Boolean(state.invites && c?.isBuyer && c.serviceRole !== 'sales');
export const isClosed = (r) => r.visibility === 'invited';
export const closedBadge = (r) => (isClosed(r) ? h('span', { class: 'badge' }, t('ivClosed')) : null);
/** Only what differs from an ordinary purchase is worth a word. */
export const purposeBadge = (r) => (r.purpose && r.purpose !== 'purchase' ? h('span', { class: 'badge badge-warn' }, t(`ivPurpose_${r.purpose}`)) : null);
export const purposeNote = (r) => (r.purpose && r.purpose !== 'purchase' ? h('p', { class: 'notice notice-warn' }, t(`ivPurposeNote_${r.purpose}`)) : null);

// ---------- The request form ----------
/** Who sees the request and what for. After publication the purpose is fixed, and an open request does not become closed. */
export function audience(source, revising) {
  if (!state.invites || (revising && !isClosed(source))) return null;
  return h('fieldset', { class: 'audience' }, h('legend', null, t('ivAudience')),
    revising ? null : field(t('ivPurpose'), select('purpose', ['purchase', 'budget', 'research'].map((x) => [x, t(`ivPurpose_${x}`)]), source?.purpose ?? 'purchase'), { hint: t('ivPurposeHint') }),
    radios(t('ivWho'), 'visibility', [['feed', t('ivWho_feed')], ['invited', t('ivWho_invited')]], source?.visibility ?? 'feed'),
    h('p', { class: 'hint' }, t(revising ? 'ivWhoOpen' : 'ivWhoHint')));
}
export function audienceBody(form, source, revising) {
  // Without the choice on the page a repeated closed request still does not become open.
  if (!form.visibility) return !revising && source && isClosed(source) ? { visibility: 'invited' } : {};
  return { visibility: form.visibility.value, ...(form.purpose ? { purpose: form.purpose.value } : {}) };
}

// ---------- The request page ----------
const linkBox = (token) => {
  const link = `${location.origin}${location.pathname}#/request-invite/${token}`;
  const shown = input('requestLink', 'text', link, { readonly: true });
  return h('div', { class: 'notice notice-ok', role: 'status' }, h('p', null, t('ivLinkReady')), field(t('ivLink'), shown),
    h('div', { class: 'actions' }, button(t('inviteCopy'), { class: 'btn btn-secondary', onclick: async () => {
      shown.select();
      try { await navigator.clipboard.writeText(link); announce(t('inviteCopied')); } catch { announce(t('inviteCopyManual')); }
    } }), navigator.share ? button(t('gaShare'), { class: 'btn btn-secondary', onclick: () => navigator.share({ text: t('gaShareText'), url: link }).catch(() => {}) }) : null));
};
/** Who sees this request: the own suppliers and the links. */
export async function audiencePanel(r, guests) {
  if (!hasInvites(company())) return null;
  const closed = isClosed(r), at = `${base()}/requests/${r.id}`;
  const frame = (...content) => (closed ? h('section', { class: 'panel', 'aria-labelledby': 'who-h' }, h('h2', { id: 'who-h' }, t('ivWho')), ...content)
    : h('details', { class: 'panel' }, h('summary', null, t('ivInviteOwn')), ...content));
  const lead = h('p', null, t(closed ? 'ivPanelClosed' : 'ivPanelOpen'));
  if (r.status === 'draft' || r.status === 'pending_moderation') return closed ? frame(lead, h('p', { class: 'hint' }, t('ivAfterPublish'))) : null;
  if (r.status !== 'open') return null;
  const works = can('buy');
  const lists = h('div', { class: 'iv-part', tabindex: '-1' }), made = h('div', { class: 'iv-part' });
  const draw = async () => {
    const board = await api('GET', `${at}/invitations`);
    const change = (label, name, work, done, attrs = {}) => button(label, { class: 'btn btn-secondary', 'aria-label': `${label}: ${name}`, ...attrs, onclick: (event) => act(event.target, async () => {
      if (await work() === false) { event.target.disabled = false; return; }
      await draw();
      lists.focus({ preventScroll: true }); // the pressed button is gone
      announce(done);
    }, { stay: true }) });
    const own = board.suppliers.map((s) => h('li', { class: 'card' }, h('h3', null, s.name), h('p', { class: 'badges' }, h('span', { class: `badge ${s.state === 'answered' ? 'badge-ok' : ''}` }, t(`ivState_${s.state}`), s.reason ? `: ${t(`tmWhy_${s.reason}`)}` : '')),
      works && s.state === 'none' ? h('div', { class: 'actions' }, change(t('matchInvite'), s.name, async () => {
        if (!confirm(t('ivInviteConfirm', { name: s.name }))) return false;
        return api('PUT', `${at}/invitations/${s.id}`);
      }, t('matchInviteDone', { name: s.name }))) : null,
      works && ['invited', 'seen'].includes(s.state) ? h('div', { class: 'actions' }, change(t('ivTakeBack'), s.name, () => api('DELETE', `${at}/invitations/${s.id}`), t('ivTakenBack'))) : null));
    const answered = new Set((guests?.items ?? []).map((g) => g.linkId));
    const links = board.links.map((x) => (answered.has(x.id) ? { ...x, state: 'answered' } : x)).map((l) => h('li', { class: 'card' }, h('h3', null, l.note), h('p', { class: 'meta' }, h('span', { class: 'badge' }, t(`ivLink_${l.state}`)),
      l.state === 'waiting' ? h('span', null, `${t('inviteUntil')}: ${dateTimeText(l.expiresAt)}`) : null),
      works && l.state === 'waiting' ? h('div', { class: 'actions' }, change(t('inviteRevoke'), l.note, async () => {
        await api('DELETE', `${base()}/request-links/${l.id}`);
        made.replaceChildren();
      }, t('ivLinkRevoked'))) : null));
    lists.replaceChildren(...[h('h3', null, t('navSuppliers')), own.length ? h('ul', { class: 'cards' }, own) : h('p', { class: 'hint' }, t('ivNoneYet')),
      links.length ? h('h3', null, t('ivLinks')) : null, links.length ? h('ul', { class: 'cards' }, links) : null].filter(Boolean));
  };
  const form = works ? h('form', { novalidate: true }, h('h3', null, t('ivNew')), field(t('ivNote'), input('note', 'text', '', { maxlength: 100, required: true }), { hint: t('ivNoteHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('ivMake')))) : null;
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['note']);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      try {
        made.replaceChildren(linkBox((await api('POST', `${at}/links`, { note: form.note.value.trim() })).token));
      } catch (error) {
        if (error instanceof ApiError && error.status === 400 && error.body.field === 'note') return showErrors(form, [{ name: 'note', message: t(error.body.reason === 'contacts' ? 'ivNoteContacts' : 'errField') }]);
        throw error;
      }
      clearErrors(form);
      form.reset();
      await draw();
    });
  });
  await draw();
  return frame(lead, form, made, lists);
}

// ---------- My suppliers ----------
export async function suppliersPage() {
  if (!hasInvites(company())) return page(t('navSuppliers'), h('p', { class: 'panel' }, t(state.invites ? 'roleCannot' : 'errNotFound')));
  const { items } = await api('GET', `${base()}/suppliers`);
  page(t('navSuppliers'), h('p', { class: 'muted' }, t('ivSuppliersLead')),
    items.length ? h('ul', { class: 'cards' }, items.map((s) => h('li', { class: 'card' }, h('h2', null, s.name),
      h('p', { class: 'meta' }, h('span', null, t('ivSince', { date: dateText(s.addedAt) })), h('span', null, t('ivTimes', { n: s.invitations }))),
      can('buy') ? h('div', { class: 'actions' }, button(t('ivRemove'), { class: 'btn btn-secondary', 'aria-label': `${t('ivRemove')}: ${s.name}`, onclick: (event) => {
        if (!confirm(t('ivRemoveConfirm', { name: s.name }))) return;
        act(event.target, async () => { await api('DELETE', `${base()}/suppliers/${s.id}`); setFlash(t('ivRemoved')); });
      } })) : null))) : h('p', { class: 'panel' }, t('ivSuppliersEmpty')),
    h('section', { class: 'panel iv-part', 'aria-labelledby': 'how-h' }, h('h2', { id: 'how-h' }, t('ivHow')), h('ol', null, h('li', null, t('ivHow1')), h('li', null, t('ivHow2')), h('li', null, t('ivHow3'))),
      can('buy') ? h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/requests/new' }, t('newRequest'))) : null));
}

// ---------- The supplier ----------
export async function requestInvitePage(token) {
  const hash = `#/request-invite/${token}`;
  const link = (href, key, quiet) => h('a', { class: `btn${quiet ? ' btn-secondary' : ''}`, href }, t(key));
  let x;
  try {
    [x] = await Promise.all([guestLook(token), loadReference()]);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
    if (hasAnswer(token)) dropAnswer();
    return page(t('ivAcceptTitle'), h('div', { class: 'panel' }, h('p', null, t('ivGone'))));
  }
  // Without an account the answer is given right here (TAP-149); whoever has given one comes back to it, signed in or not.
  if (x.guest && (!state.me || x.answer)) return guestPage(token, x);
  const c = company(), title = x.title ?? t('ivAcceptTitle');
  const show = (...content) => page(title, x.title ? h('p', { class: 'muted' }, t('saLead')) : null, purposeNote(x), h('div', { class: 'panel' }, linkFacts(x)), linkLines(x), content);
  if (!state.me) {
    keepInvite(hash);
    if (!x.items) return show(h('div', { class: 'panel' }, h('p', null, t('ivGuest')), h('p', { class: 'actions' }, link('#/login', 'navLogin'), link('#/signup', 'navSignup', true))));
    return page(title, h('p', { class: 'muted' }, t('saLead')), purposeNote(x), h('div', { class: 'panel' }, linkFacts(x)), linkPrices(token, x, (way) => go(`#/${way}`)));
  }
  const typed = hasAnswer(token) ? h('p', { class: 'notice notice-ok' }, t('saWaiting')) : null;
  if (!c) {
    keepInvite(hash);
    return show(typed, h('div', { class: 'panel' }, h('p', null, t('ivNeedCompany')), h('p', { class: 'actions' }, link('#/company/new', 'createCompany'))));
  }
  if (!c.isSupplier) return show(h('div', { class: 'panel' }, h('p', null, t('supplierOnly')), h('p', { class: 'actions' }, link('#/company', 'navProfile'))));
  if (!can('sell')) return show(h('p', { class: 'hint' }, t('roleCannot')));
  show(typed, h('div', { class: 'panel' }, h('p', null, t('ivAgree', { name: companyName(c) })), state.plans ? h('p', { class: 'hint' }, t('ivCounts')) : null,
    h('div', { class: 'actions' }, button(t('ivAccept'), { onclick: (event) => act(event.target, async () => {
      const { requestId } = await api('POST', `${base()}/request-links/accept`, { token });
      bindAnswer(token, requestId);
      setFlash(t('ivAccepted'));
      go(`#/feed/${requestId}`);
    }) }))));
}
/** Under the invitations: who may invite this company, and the way out. */
export async function invitingPanel() {
  if (!state.invites) return null;
  const { items } = await api('GET', `${base()}/inviting-buyers`);
  if (!items.length) return null;
  return h('details', { class: 'panel iv-part' }, h('summary', null, t('ivBuyers', { n: items.length })), h('p', { class: 'hint' }, t('ivBuyersLead')),
    h('ul', { class: 'cards' }, items.map((x) => h('li', { class: 'card' }, h('h3', null, t('ivBuyerOf', { no: x.publicNo ?? '-' })), h('p', { class: 'meta' }, t('ivSince', { date: dateText(x.since) })),
      can('sell') ? h('div', { class: 'actions' }, button(t('ivLeave'), { class: 'btn btn-secondary', 'aria-label': `${t('ivLeave')}: ${x.publicNo ?? ''}`, onclick: (event) => {
        if (!confirm(t('ivLeaveConfirm'))) return;
        act(event.target, async () => { await api('DELETE', `${base()}/inviting-buyers/${x.id}`); setFlash(t('ivLeft')); });
      } })) : null))));
}
