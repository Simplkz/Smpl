// TAP-186: the pages of the company and the person - details, team, security, notices, plan, complaints, reviews, transfer. Loaded when opened.
import { act, api, ApiError, base, can, categoryName, cityPicker, company, companyName, dateText, dateTimeText, errorText, fromB64, go, home, keepInvite, loadCompanies, loadReference, money, named, page, passkeyError, passkeysSupported, placeName, refreshUnread, route, setFlash, state, submitting, toB64, unitName } from './app.js';
import { announce, badge, button, check, clearErrors, emptyBox, factList, field, h, icon, input, noteBox, radios, required, safeSet, select, showErrors, t } from './ui.js';
import { contactPanel, inviteForm, receivedReview } from './agreements.js';
import { askChat } from './dock.js';
import { dropAllUnfinished, reportHref, versionHref } from './early.js';
import { section, strict } from './legal.js';
import { pickedPlan, planName } from './plans.js';
import { journalLine, opened } from './service.js';
import { aktobeToday, ratingText } from './shared.js';
import { papersPanel } from './papers.js';

const SESSION_METHODS = { password: 'methodPassword', passkey: 'methodPasskey', email_link: 'methodEmailLink', password_reset: 'methodReset' };
const SECURITY_EVENTS = {
  login_password: 'evLoginPassword', login_passkey: 'evLoginPasskey', passkey_added: 'evPasskeyAdded', passkey_removed: 'evPasskeyRemoved',
  passkey_clone_suspected: 'evPasskeyClone', session_revoked: 'evSessionRevoked', other_sessions_revoked: 'evOthersRevoked', password_reset: 'evPasswordReset',
};
export async function securityPage() {
  const [{ passkeys }, { sessions }, { events }, blockers] = await Promise.all([
    api('GET', '/v1/auth/passkeys'), api('GET', '/v1/auth/sessions'), api('GET', '/v1/auth/security-events'),
    api('GET', '/v1/auth/account/deletion')]);

  // Passkeys
  const keyList = passkeys.length
    ? h('ul', { class: 'cards' }, passkeys.map((key) => h('li', { class: 'card' },
      h('h3', null, key.name),
      h('p', { class: 'meta' },
        h('span', null, `${t('passkeyAdded')}: ${dateTimeText(key.createdAt)}`),
        h('span', null, `${t('passkeyUsed')}: ${key.lastUsedAt ? dateTimeText(key.lastUsedAt) : t('passkeyNeverUsed')}`)),
      h('div', { class: 'actions' }, button(t('passkeyRemove'), { class: 'btn btn-secondary', 'aria-label': `${t('passkeyRemove')}: ${key.name}`, onclick: async () => {
        if (!confirm(t('passkeyRemoveConfirm'))) return;
        try {
          await api('DELETE', `/v1/auth/passkeys/${key.id}`);
          setFlash(t('passkeyRemoved'));
        } catch (error) {
          setFlash(errorText(error), 'warn');
        }
        route();
      } })))))
    : h('p', null, t('passkeyNone'));
  const addForm = h('form', { novalidate: true },
    field(t('passkeyName'), input('passkeyName', 'text', '', { maxlength: 60, autocomplete: 'off' }), { hint: t('passkeyNameHint'), optional: true }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, icon('plus'), t('passkeyAdd'))));
  addForm.addEventListener('submit', (event) => {
    event.preventDefault();
    submitting(addForm, async () => {
      try {
        const o = await api('POST', '/v1/auth/passkeys/options');
        const credential = await navigator.credentials.create({ publicKey: {
          challenge: fromB64(o.challenge), rp: o.rp, timeout: o.timeout, attestation: o.attestation,
          user: { id: fromB64(o.user.id), name: o.user.name, displayName: o.user.displayName },
          pubKeyCredParams: o.pubKeyCredParams, authenticatorSelection: o.authenticatorSelection,
          excludeCredentials: o.excludeCredentials.map((c) => ({ type: c.type, id: fromB64(c.id), transports: c.transports })),
        } });
        const r = credential.response;
        await api('POST', '/v1/auth/passkeys', {
          id: credential.id, rawId: toB64(credential.rawId), type: credential.type, name: addForm.passkeyName.value.trim() || undefined,
          response: { clientDataJSON: toB64(r.clientDataJSON), attestationObject: toB64(r.attestationObject), transports: r.getTransports?.() ?? [] },
        });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) throw error;
        showErrors(addForm, [{ message: passkeyError(error) }]);
        return;
      }
      setFlash(t('passkeyAddedOk'));
      route();
    });
  });

  // Sessions
  const sessionList = h('ul', { class: 'cards' }, sessions.map((s) => h('li', { class: 'card' },
    h('h3', null, s.device || t('deviceUnknown'), s.current ? badge('brand', t('sessionCurrent')) : null),
    h('p', { class: 'meta' },
      h('span', null, t(SESSION_METHODS[s.method] ?? 'methodPassword')),
      h('span', null, `${t('sessionStarted')}: ${dateTimeText(s.createdAt)}`),
      h('span', null, `${t('sessionSeen')}: ${dateTimeText(s.lastSeenAt)}`)),
    s.current ? null : h('div', { class: 'actions' }, button(t('sessionRevoke'), { class: 'btn btn-secondary',
      'aria-label': `${t('sessionRevoke')}: ${s.device || t('deviceUnknown')}, ${dateTimeText(s.createdAt)}`, onclick: async () => {
        try {
          await api('POST', `/v1/auth/sessions/${s.id}/revoke`);
          setFlash(t('sessionRevoked'));
        } catch (error) {
          setFlash(errorText(error), 'warn');
        }
        route();
      } })))));
  const others = sessions.filter((s) => !s.current).length;
  const revokeOthers = others ? button(t('sessionRevokeOthers'), { class: 'btn btn-secondary', onclick: async () => {
    if (!confirm(t('sessionRevokeOthersConfirm'))) return;
    try {
      await api('POST', '/v1/auth/sessions/revoke-others');
      setFlash(t('sessionOthersRevoked'));
    } catch (error) {
      setFlash(errorText(error), 'warn');
    }
    route();
  } }) : null;

  // Events
  const eventList = events.length
    ? h('ul', { class: 'event-list' }, events.map((e) => h('li', { class: e.kind === 'passkey_clone_suspected' ? 'event-warn' : null },
      h('span', null, t(SECURITY_EVENTS[e.kind] ?? 'evLoginPassword')),
      h('span', { class: 'hint' }, [dateTimeText(e.createdAt), e.device].filter(Boolean).join(', ')))))
    : h('p', null, t('eventsNone'));

  // M7: deleting the account. What stops it is shown first, with a way to fix each item.
  const toCompany = (c, label) => h('li', null, c.name, ' - ', h('a', { href: '#/team', onclick: () => {
    state.companyId = c.companyId; safeSet('klick-company', c.companyId);
  } }, label));
  const blocked = blockers.staff || blockers.ownerWithMembers.length > 0 || (!strict() && blockers.liveWork.length > 0);
  let deleteBox;
  if (blocked) {
    deleteBox = noteBox('warn',
      h('p', null, t('deleteBlocked')),
      h('ul', null,
        blockers.staff ? h('li', null, t('deleteStaff')) : null,
        blockers.ownerWithMembers.map((c) => toCompany(c, t('deleteHandOver'))),
        blockers.liveWork.map((c) => toCompany(c, t('deleteFinishWork')))));
  } else {
    deleteBox = h('form', { novalidate: true },
      field(t('deleteConfirmEmail'), input('confirmEmail', 'email', '', { autocomplete: 'off', required: true }), { hint: t('deleteConfirmHint') }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-danger' }, t('deleteSubmit'))));
    deleteBox.addEventListener('submit', (event) => {
      event.preventDefault();
      const typed = deleteBox.confirmEmail.value.trim().toLowerCase();
      if (typed !== String(state.me.email).toLowerCase()) return showErrors(deleteBox, [{ name: 'confirmEmail', message: t('deleteEmailMismatch') }]);
      if (!confirm(t(strict() ? 'lgDeleteAsk' : 'deleteFinalConfirm'))) return;
      submitting(deleteBox, async () => {
        try {
          await api('POST', '/v1/auth/account/delete', { confirmEmail: typed });
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) { setFlash(t('deleteBlocked'), 'warn'); return route(); }
          throw error;
        }
        dropAllUnfinished();
        state.me = null;
        state.companies = [];
        state.access = null;
        setFlash(t('deleteDone'));
        go('#/public');
      });
    });
  }

  page(t('securityTitle'),
    h('p', null, t('securityLead')),
    h('section', { class: 'panel', 'aria-labelledby': 'sec-passkeys-h' },
      h('h2', { id: 'sec-passkeys-h' }, t('passkeysTitle')),
      h('p', null, t('passkeysLead')),
      keyList,
      passkeysSupported() ? addForm : noteBox('warn', t('passkeyUnsupported'))),
    h('section', { class: 'panel', 'aria-labelledby': 'sec-sessions-h' },
      h('h2', { id: 'sec-sessions-h' }, t('sessionsTitle')),
      h('p', null, t('sessionsLead')),
      sessionList,
      revokeOthers ? h('div', { class: 'actions' }, revokeOthers) : null),
    h('section', { class: 'panel', 'aria-labelledby': 'sec-events-h' },
      h('h2', { id: 'sec-events-h' }, t('eventsTitle')),
      h('p', null, t('eventsLead')),
      eventList),
    h('p', null, h('a', { href: '#/privacy' }, t('lgFix'))),
    h('section', { class: 'panel', 'aria-labelledby': 'sec-delete-h' },
      h('h2', { id: 'sec-delete-h' }, t('deleteTitle')),
      h('p', null, t('deleteLead')),
      deleteBox));
}
/** Another city of the company: requests made before stay where they were. */
function cityChange(c) {
  const form = h('form', { novalidate: true }, cityPicker('cityCode', c.cityCode, { hint: t('cityChangeHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('save'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitting(form, async () => {
      await api('PATCH', `/v1/companies/${c.id}`, { cityCode: form.cityCode.value });
      await loadCompanies();
      setFlash(t('saved'));
      route();
    });
  });
  return h('details', { class: 'city-change' }, h('summary', null, t('cityChange')), form);
}
export async function companyPage() {
  const ref = await loadReference();
  const c = company();
  const owner = c.role === 'owner';
  const seller = can('sell', c);
  const rfq = opened(c);
  const [contactResult, profileResult, verification, personal, risk] = await Promise.all([
    strict() ? null : api('GET', `${base()}/contact`),
    rfq && c.isSupplier ? api('GET', `${base()}/supplier-profile`).catch(() => null) : null,
    api('GET', `${base()}/verification`).catch(() => null),
    strict() ? contactPanel() : null,
    riskPanel(),
  ]);
  const contact = contactResult?.contact ?? null;
  const profile = profileResult?.profile ?? profileResult ?? null;

  const contactForm = h('form', { novalidate: true },
    h('p', { class: 'hint' }, t('contactLead')),
    field(t('personName'), input('personName', 'text', contact?.personName, { autocomplete: 'name', required: true, disabled: !owner })),
    field(t('phone'), input('phone', 'tel', contact?.phone, { autocomplete: 'tel', required: true, disabled: !owner }), { hint: t('phoneHint') }),
    field(t('email'), input('email', 'email', contact?.email, { autocomplete: 'email', required: true, disabled: !owner })),
    owner ? h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('save'))) : h('p', { class: 'hint' }, t('ownerOnly')));
  contactForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(contactForm, ['personName', 'phone', 'email']);
    if (errors.length) return showErrors(contactForm, errors);
    submitting(contactForm, async () => {
      await api('PUT', `${base()}/contact`, { personName: contactForm.personName.value.trim(), phone: contactForm.phone.value.trim(), email: contactForm.email.value.trim() });
      clearErrors(contactForm);
      announce(t('saved'));
      contactForm.prepend(noteBox({ kind: 'ok', role: 'status' }, t('saved')));
    });
  });

  let profileForm = null;
  if (rfq && c.isSupplier) {
    const chosen = new Set(profile?.categories ?? []);
    const groups = ref.categories.filter((x) => !x.parentCode);
    profileForm = h('form', { novalidate: true },
      h('p', { class: 'hint' }, t('profileLead')),
      h('fieldset', { 'data-field': 'categories' }, h('legend', null, t('categories')),
        groups.map((group) => {
          const leaves = ref.categories.filter((x) => x.parentCode === group.code);
          const open = leaves.some((x) => chosen.has(x.code)) || chosen.has(group.code);
          // A whole section: one code for the section, which also covers categories added to it later. Its own
          // categories show as chosen and locked while the section is chosen.
          const whole = chosen.has(group.code);
          const all = h('input', { name: 'categories', value: group.code, checked: whole, disabled: !seller, 'data-section': '' });
          const boxes = leaves.map((leaf) => h('input', { name: 'categories', value: leaf.code, checked: whole || chosen.has(leaf.code), disabled: !seller || whole }));
          all.addEventListener('change', () => {
            for (const box of boxes) {
              box.disabled = all.checked;
              box.checked = all.checked || chosen.has(box.value);
            }
          });
          return h('details', { class: 'cat-group', open },
            h('summary', null, named(group.name)),
            h('div', { class: 'cat-whole' }, check(t('wholeSection'), all)),
            leaves.map((leaf, i) => check(named(leaf.name), boxes[i])));
        })),
      radios(t('serviceArea'), 'serviceArea', [['city', t('areaCity')], ['region', t('areaRegion')], ['country', t('areaCountry')]], profile?.serviceArea ?? 'city'),
      check(t('delivery'), h('input', { name: 'delivery', checked: profile?.delivery, disabled: !seller })),
      field(t('description'), h('textarea', { name: 'description', maxlength: 1000, disabled: !seller }, profile?.description ?? ''), { hint: t('descriptionHint'), optional: true }),
      field(t('pfBrands'), h('textarea', { name: 'brands', maxlength: 3000, rows: 2, disabled: !seller }, (profile?.brands ?? []).join(', ')), { hint: t('pfBrandsHint'), optional: true }),
      h('details', { class: 'more-fields', open: Boolean(profile?.regions?.length) }, h('summary', null, t('pfRegions')), h('fieldset', { 'data-field': 'regions' }, h('legend', null, t('pfRegions')), h('p', { class: 'hint' }, t('pfRegionsHint')),
        [...ref.regions, ...ref.cities.filter((c) => !c.regionCode)].map((x) => check(named(x.name), h('input', { name: 'regions', value: x.code, checked: Boolean(profile?.regions?.includes(x.code)), disabled: !seller }))))),
      seller ? h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('save'))) : h('p', { class: 'hint' }, t('profileRoles')));
    if (!seller) profileForm.querySelectorAll('input').forEach((x) => { x.disabled = true; });
    profileForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const categories = [...profileForm.querySelectorAll('input[name="categories"]:checked:not(:disabled)')].map((x) => x.value);
      if (!categories.length) return showErrors(profileForm, [{ name: 'categories', message: t('errRequired') }]);
      const brands = [...new Map(profileForm.brands.value.split(/[,;\n]+/).map((b) => b.trim()).filter(Boolean).map((b) => [b.toLowerCase(), b])).values()];
      if (brands.length > 50 || brands.some((b) => b.length > 120)) return showErrors(profileForm, [{ name: 'brands', message: t('pfBrandsMany') }]);
      submitting(profileForm, async () => {
        await api('PUT', `${base()}/supplier-profile`, { categories, serviceArea: profileForm.serviceArea.value,
          delivery: profileForm.delivery.checked, description: profileForm.description.value.trim(), brands, regions: [...profileForm.querySelectorAll('input[name="regions"]:checked')].map((b) => b.value) });
        clearErrors(profileForm);
        announce(t('saved'));
        profileForm.prepend(noteBox({ kind: 'ok', role: 'status' }, t('saved')));
      });
    });
  }

  const papers = profileForm ? await papersPanel(seller) : null;
  page(t('companyTitle'), h('p', { class: 'muted' }, t('companyLead')),
    h('div', { class: 'panel' },
      factList(
        h('dt', null, t('legalName')), h('dd', null, companyName(c)),
        c.commercialName ? [h('dt', null, t('commercialName')), h('dd', null, c.commercialName)] : null,
        h('dt', null, t('city')), h('dd', null, placeName(c.cityCode)),
        h('dt', null, t('roles')), h('dd', null, [c.isBuyer && t('roleBuyer'), c.isSupplier && t('roleSupplier')].filter(Boolean).join('; '))),
      owner ? cityChange(c) : null, owner && rfq ? sideAdd(c) : null),
    verification ? verificationPanel(verification, owner) : null,
    h('h2', null, t('contactTitle')), personal ?? h('div', { class: 'panel' }, contactForm),
    profileForm ?[h('h2', null, t('profileTitle')), h('div', { class: 'panel' }, profileForm), papers] : null,
    risk,
    h('p', null, h('a', { href: '#/team' }, t('teamTitle'))),
    rfq ? [h('p', null, h('a', { href: '#/reports' }, t('reportsTitle'))),
      h('p', null, h('a', { href: '#/reviews' }, t('reviewsAboutTitle'))),
      h('p', null, h('a', { href: '#/transfer' }, t('transferTitle')))] : null);
}
/** TAP-115: a company that only buys or only sells opens its second cabinet; the switch between them stands in the cabinet bar. */
function sideAdd(c) {
  if (c.isBuyer && c.isSupplier) return null;
  const add = c.isBuyer ? 'Supplier' : 'Buyer';
  const open = button(t(`sideOpen${add}`), { class: 'btn btn-secondary', 'data-side-add': '', onclick: () => act(open, async () => {
    await api('PATCH', base(), { [`is${add}`]: true });
    await loadCompanies();
    setFlash(t('sideAdded'));
  }) });
  return h('div', { class: 'side-add' }, h('p', { class: 'hint' }, t(`sideAdd${add}`)), h('div', { class: 'actions' }, open));
}
// Company check by a moderator (the same API as the old cabinet): a checked buyer's requests open without moderation.
function verificationPanel(v, owner) {
  const canSubmit = owner && ['draft', 'rejected'].includes(v.status);
  const submit = canSubmit ? button(t('verifySubmit'), { class: 'btn', onclick: (event) => act(event.target, async () => {
    await api('POST', `${base()}/verification`);
    setFlash(t('verifySent'));
  }) }) : null;
  return h('section', { class: 'panel', 'aria-labelledby': 'verify-h' },
    h('h2', { id: 'verify-h' }, t('verifyTitle')),
    h('p', null, badge(v.status === 'approved' ? 'ok' : v.status === 'rejected' ? 'warn' : 'brand', t(`vs_${v.status}`)),
      v.decidedAt ? ` ${dateTimeText(v.decidedAt)}` : v.submittedAt ? ` ${dateTimeText(v.submittedAt)}` : null),
    v.status === 'rejected' && v.reason ? h('p', null, `${t('verifyReason')}: ${v.reason}`) : null,
    h('p', { class: 'hint' }, t(v.status === 'approved' ? 'verifyApprovedLead' : 'verifyLead')),
    h('p', { class: 'hint' }, t('lgVerifiedNote')),
    submit ? h('div', { class: 'actions' }, submit) : !owner && ['draft', 'rejected'].includes(v.status) ? h('p', { class: 'hint' }, t('ownerOnly')) : null);
}
// ---------- Notifications (D3) ----------
const noticeKinds = {
  request_matched: 'nk_matched', request_invited: 'nk_invited', offer_received: 'nk_offer',
  supplier_selected: 'nk_selected', lines_allocated: 'nk_allocated',
  request_rejected: 'nk_rejected', report_resolved: 'nk_report', request_revised: 'nk_revised',
  contact_confirm: 'nk_contact_confirm', contacts_opened: 'nk_contacts_opened', contact_revoked: 'nk_contact_revoked',
  question_asked: 'nk_question_asked', question_answered: 'nk_question_answered', message_received: 'nk_message',
  service_connected: 'nk_service_on', service_disconnected: 'nk_service_off',
  approval_asked: 'nk_apAsked', approval_approved: 'nk_apApproved', approval_returned: 'nk_apReturned', approval_recalled: 'nk_apRecalled', approval_comment: 'nk_apComment',
  better_asked: 'nk_better_asked', better_answered: 'nk_better_answered', decision_asked: 'nk_decision_asked', decision_approved: 'nk_decision_approved', decision_returned: 'nk_decision_returned', guest_answered: 'nk_guest_answered', deadline_near: 'nk_deadline_near', offer_ending: 'nk_offer_ending',
};
function noticeTarget(n) {
  if (n.service) return n.kind === 'service_connected' && can('members') ? '#/team' : '#/company';
  if (n.approval) return versionHref(n.approval);
  if (n.kind === 'report_resolved') return '#/reports';
  if (n.kind === 'contact_confirm') return '#/privacy';
  if (n.kind.startsWith('decision_')) return reportHref(n.requestId);
  return ['offer_received', 'request_rejected', 'question_asked', 'better_answered', 'guest_answered'].includes(n.kind) ? `#/requests/${n.requestId}` : `#/feed/${n.requestId}`;
}
export async function notificationsPage() {
  const box = '/v1/rfq/notifications';
  const [data, settings] = await Promise.all([api('GET', box), api('GET', `${box}/settings`)]);
  refreshUnread(data.unread);
  const list = h('ul', { class: 'cards rows' });
  const more = button(t('showMore'), { class: 'btn btn-secondary' });
  function item(n) {
    const title = [n.service ? t('sv_rfq') : n.publicNo, n.title].filter(Boolean).join('. ') || t('modReportsTitle');
    const href = noticeTarget(n);
    const link = h('a', { class: 'stretch', href }, title);
    const action = h('a', { class: 'btn btn-secondary btn-sm notice-open', href, 'aria-label': `${t('pfOpen')}: ${title}` }, t('pfOpen'));
    // TAP-198: the title and the visible action share navigation and read handling.
    let opening = false;
    const open = async (event) => {
      event.preventDefault();
      if (opening) return;
      opening = true;
      try {
        // The notification belongs to one of the person's companies: open the request as that company.
        if (state.companies.some((c) => c.id === n.companyId)) { state.companyId = n.companyId; safeSet('klick-company', n.companyId); }
        // What the company has connected has changed since this page was loaded.
        if (n.service) await loadCompanies();
        if (!n.readAt) await api('POST', `${box}/${n.id}/read`).catch(() => null);
        // Contacts belong to either side: the buyer opens its own request, the supplier the one it answered.
        const own = ['contacts_opened', 'contact_revoked', 'message_received'].includes(n.kind)
          && await api('GET', `${base()}/requests/${n.requestId}`).then(() => true, () => false);
        if (n.kind === 'message_received') askChat({ requestId: n.requestId });
        go(own ? `#/requests/${n.requestId}` : noticeTarget(n));
      } catch (error) {
        announce(errorText(error));
      } finally { opening = false; }
    };
    link.addEventListener('click', open);
    action.addEventListener('click', open);
    const kind = String(n.kind), sign = /_near|_ending/.test(kind) ? 'clock' : /offer|selected|chosen/.test(kind) ? 'mail' : /message|question|answer/.test(kind) ? 'chat' : /approv|decision/.test(kind) ? 'check' : /contact/.test(kind) ? 'phone' : /due|soon|expire/.test(kind) ? 'clock' : 'list';
    return h('li', { class: `card notice-row${n.readAt ? '' : ' unread'}` }, h('span', { class: 'task-icon', 'aria-hidden': 'true' }, icon(sign)),
      h('div', null, h('p', { class: 'notice-kind' }, t(noticeKinds[n.kind] ?? 'nk_matched'), n.readAt ? null : h('span', { class: 'sr-only' }, ` (${t('unread')})`)), h('h2', null, link),
        n.service ? h('p', { class: 'hint' }, t(n.kind === 'service_connected' ? 'nk_service_onWhy' : 'nk_service_offWhy')) : null, h('p', { class: 'hint' }, dateTimeText(n.createdAt))),
      action);
  }
  function add(items) {
    items.forEach((n) => list.append(item(n)));
    more.hidden = items.length < 50;
    more.dataset.before = items.at(-1)?.createdAt ?? '';
  }
  more.addEventListener('click', async () => {
    const first = list.children.length;
    add((await api('GET', `${box}?before=${encodeURIComponent(more.dataset.before)}`)).items);
    list.children[first]?.querySelector('a')?.focus();
  });
  const readAll = button(t('markAllRead'), { class: 'btn btn-secondary', hidden: !data.unread });
  readAll.addEventListener('click', async () => {
    await api('POST', `${box}/read`);
    setFlash(t('allMarkedRead'));
    route();
  });

  const form = h('form', { class: 'panel', novalidate: true, 'aria-labelledby': 'notice-settings-h' },
    h('h2', { id: 'notice-settings-h' }, t('noticeSettings')),
    h('p', null, t('noticeSettingsLead')),
    h('fieldset', null, h('legend', null, t('emailAbout')),
      check(t('emailNewRequests'), input('emailNewRequests', 'checkbox', '', { checked: settings.emailNewRequests })),
      check(t('emailOffers'), input('emailOffers', 'checkbox', '', { checked: settings.emailOffers })),
      check(t('emailSelection'), input('emailSelection', 'checkbox', '', { checked: settings.emailSelection })),
      company()?.isSupplier ? [check(t('ntReminders'), input('emailReminders', 'checkbox', '', { checked: settings.emailReminders })), check(t('ntDaily'), input('matchedDaily', 'checkbox', '', { checked: settings.matchedDaily }))] : null),
    h('p', { class: 'hint' }, t('ntChannels')),
    field(t('emailLanguage'), select('locale', [['ru', 'Русский'], ['kk', 'Қазақша'], ['en', 'English']], settings.locale)),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('save'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitting(form, async () => {
      await api('PUT', `${box}/settings`, {
        locale: form.locale.value, emailNewRequests: form.emailNewRequests.checked,
        emailOffers: form.emailOffers.checked, emailSelection: form.emailSelection.checked,
        ...(form.emailReminders ? { emailReminders: form.emailReminders.checked, matchedDaily: form.matchedDaily.checked } : {}),
      });
      announce(t('saved'));
    });
  });

  page(t('noticesTitle'), h('p', { class: 'muted' }, t('noticesLead')),
    data.items.length ? h('div', { class: 'actions' }, readAll) : emptyBox(t('noNotices')),
    list, h('div', { class: 'actions' }, more), form);
  add(data.items);
}
// ---------- Team, invitations, BIN, block and appeal (M4-M6, ADR-0003) ----------
const TEAM_ROLES = ['admin', 'member', 'procurement', 'sales', 'viewer'];
const roleName = (role) => t(`role_${role}`);
export async function teamPage() {
  const c = company();
  const manage = can('members', c);
  const [team, identity, block, journal] = await Promise.all([
    api('GET', `${base()}/members`), api('GET', `${base()}/identity`), api('GET', `${base()}/block`),
    manage ? api('GET', `${base()}/team-events`) : null]);
  const owner = c.role === 'owner';
  const choices = (current) => TEAM_ROLES.filter((role) => owner || role !== 'admin' || role === current).map((role) => [role, roleName(role)]);

  const save = async (m, body) => {
    try {
      await api('PUT', `${base()}/members/${m.userId}`, body);
      setFlash(t('teamRoleChanged'));
    } catch (error) {
      setFlash(errorText(error), 'warn');
    }
    route();
  };
  const rows = team.members.map((m) => {
    const fixed = m.role === 'owner' || m.me || !manage || (!owner && m.role === 'admin');
    let roleCell = roleName(m.role);
    if (!fixed) {
      const control = select('role', choices(m.role), m.role);
      control.setAttribute('aria-label', `${t('teamRole')}: ${m.email}`);
      control.addEventListener('change', () => save(m, { role: control.value }));
      roleCell = control;
    }
    const removable = m.role !== 'owner' && (m.me || (manage && (owner || m.role !== 'admin')));
    const remove = removable ? button(m.me ? t('teamLeave') : t('teamRemove'), { class: 'btn btn-secondary',
      'aria-label': `${m.me ? t('teamLeave') : t('teamRemove')}: ${m.email}`, onclick: async () => {
        if (!confirm(m.me ? t('teamLeaveConfirm') : t('teamRemoveConfirm'))) return;
        try {
          await api('DELETE', `${base()}/members/${m.userId}`);
          if (m.me) { await loadCompanies(); setFlash(t('teamLeft')); return go(home()); }
          setFlash(t('teamRemoved'));
        } catch (error) {
          setFlash(errorText(error), 'warn');
        }
        route();
      } }) : null;
    return h('tr', null,
      h('td', { 'data-label': t('email') }, m.email, m.me ? [' ', badge('brand', t('teamYou'))] : null),
      h('td', { 'data-label': t('teamRole') }, roleCell),
      h('td', { 'data-label': t('teamSince') }, dateText(m.since)),
      h('td', { 'data-label': t('actionsCol') }, remove ?? '-'));
  });
  const membersTable = h('table', { class: 'stack panel' },
    h('thead', null, h('tr', null, ...[t('email'), t('teamRole'), t('teamSince'), t('actionsCol')].map((x) => h('th', { scope: 'col' }, x)))),
    h('tbody', null, rows));

  let inviteBox = null;
  if (manage) {
    const out = h('div', { 'aria-live': 'polite' });
    const plain = () => { const node = select('inviteRole', choices(''), 'procurement'); return { nodes: [field(t('teamRole'), node)], value: () => ({ role: node.value }) }; };
    const access = plain();
    const form = strict() ? null : h('form', { novalidate: true },
      h('p', { class: 'hint' }, t('inviteLead')),
      field(t('email'), input('inviteEmail', 'email', '', { autocomplete: 'off', required: true })),
      access.nodes,
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('inviteSubmit'))));
    const showLink = (made) => {
      const link = `${location.origin}${location.pathname}#/invite/${made.token}`;
      const field_ = input('inviteLink', 'text', link, { readonly: true, id: 'invite-link' });
      out.replaceChildren(noteBox({ kind: 'ok', role: 'status' },
        h('p', null, made.email ? t(made.emailed ? 'inviteMailed' : 'inviteMade', { email: made.email }) : t('lgInviteMade')),
        field(t('inviteLink'), field_, { hint: made.email ? t('inviteLinkHint') : undefined }),
        h('div', { class: 'actions' }, button(t('inviteCopy'), { class: 'btn btn-secondary', onclick: async () => {
          field_.select();
          try { await navigator.clipboard.writeText(link); announce(t('inviteCopied')); } catch { announce(t('inviteCopyManual')); }
        } }))));
    };
    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      const errors = required(form, ['inviteEmail']);
      if (errors.length) return showErrors(form, errors);
      submitting(form, async () => {
        const made = await api('POST', `${base()}/invitations`, { email: form.inviteEmail.value.trim(), ...access.value(), locale: state.lang });
        clearErrors(form);
        showLink(made);
        form.reset();
      });
    });
    const open = team.invitations.length ? h('ul', { class: 'cards' }, team.invitations.map((i) => h('li', { class: 'card' },
      h('h3', null, i.email ?? t('lgInviteOne')),
      h('p', { class: 'meta' }, h('span', null, roleName(i.role)), h('span', null, `${t('inviteUntil')}: ${dateTimeText(i.expiresAt)}`)),
      h('div', { class: 'actions' }, button(t('inviteRevoke'), { class: 'btn btn-secondary', 'aria-label': `${t('inviteRevoke')}: ${i.email ?? t('lgInviteOne')}`,
        onclick: (event) => act(event.target, async () => {
          await api('POST', `${base()}/invitations/${i.id}/revoke`);
          setFlash(t('inviteRevoked'));
        }) }))))) : h('p', { class: 'hint' }, t('inviteNone'));
    inviteBox = [h('h2', null, t('inviteTitle')), h('div', { class: 'panel' }, form ?? inviteForm(access, showLink), out), h('h3', null, t('inviteOpen')), open];
  }

  // M8: who changed the team and when (owner and admins).
  const person = (email, deleted) => (deleted ? t('journalDeleted') : email ?? t('journalSystem'));
  const journalText = (e) => {
    const target = person(e.target, e.targetDeleted);
    const line = journalLine(e, target);
    if (line) return line;
    if (e.action === 'joined') return t('journalJoined', { who: target, role: roleName(e.newRole) });
    if (e.action === 'role_changed') return t('journalRole', { who: target, from: roleName(e.oldRole), to: roleName(e.newRole) });
    if (e.action === 'removed') return t('journalRemoved', { who: target });
    if (e.action === 'left') return t('journalLeft', { who: target });
    if (e.action === 'invited') return t('journalInvited', { role: roleName(e.newRole) });
    return t('journalRevoked', { role: roleName(e.oldRole) });
  };
  const journalBox = journal ? [h('h2', null, t('journalTitle')), h('p', { class: 'hint' }, t('journalLead')),
    journal.events.length
      ? h('ul', { class: 'event-list' }, journal.events.map((e) => h('li', null,
        h('span', null, journalText(e)),
        h('span', { class: 'hint' }, `${dateTimeText(e.at)}, ${t('journalBy')}: ${person(e.actor, e.actorDeleted)}`))))
      : h('p', null, t('eventsNone'))] : null;

  // M7: the owner hands the company to another member and stays as an admin.
  const others = team.members.filter((m) => !m.me);
  let handOver = null;
  if (owner && others.length) {
    const form = h('form', { novalidate: true },
      h('p', { class: 'hint' }, t('ownerTransferLead')),
      field(t('ownerTransferTo'), select('newOwner', others.map((m) => [m.userId, m.email]), '', { required: true, placeholder: t('ownerTransferChoose') })),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('ownerTransferSubmit'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const errors = required(form, ['newOwner']);
      if (errors.length) return showErrors(form, errors);
      if (!confirm(t('ownerTransferConfirm'))) return;
      submitting(form, async () => {
        await api('POST', `${base()}/owner`, { userId: form.newOwner.value });
        await loadCompanies();
        setFlash(t('ownerTransferred'));
        route();
      });
    });
    handOver = [h('h2', null, t('ownerTransferTitle')), h('div', { class: 'panel' }, form)];
  }

  // The BIN and the authority basis: the owner fills them before the check; a sole proprietor has no BIN, and the
  // IIN is not collected here (TAP-041).
  const identityForm = h('form', { novalidate: true },
    h('p', { class: 'hint' }, t(identity.businessType === 'TOO' ? 'binLead' : 'binLeadIp')),
    identity.businessType === 'TOO'
      ? field(t('bin'), input('bin', 'text', identity.bin ?? '', { inputmode: 'numeric', autocomplete: 'off', maxlength: '14', disabled: !owner }), { hint: t('binHint') })
      : null,
    radios(t('authorityBasis'), 'authorityBasis', [['director', t('basisDirector')], ['power_of_attorney', t('basisPoa')]], identity.authorityBasis ?? 'director'),
    owner ? h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('save'))) : h('p', { class: 'hint' }, t('ownerOnly')));
  if (!owner) identityForm.querySelectorAll('input').forEach((x) => { x.disabled = true; });
  identityForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const bin = identityForm.bin ? identityForm.bin.value.replace(/\s/g, '') : null;
    if (identityForm.bin && !/^\d{12}$/.test(bin)) return showErrors(identityForm, [{ name: 'bin', message: t('binHint') }]);
    submitting(identityForm, async () => {
      try {
        await api('PUT', `${base()}/identity`, { bin, authorityBasis: identityForm.querySelector('input[name="authorityBasis"]:checked').value });
      } catch (error) {
        if (error instanceof ApiError && error.status === 400 && error.body.field === 'bin') return showErrors(identityForm, [{ name: 'bin', message: t('binInvalid') }]);
        if (error instanceof ApiError && error.status === 409) return showErrors(identityForm, [{ name: identityForm.bin ? 'bin' : null, message: t('binTaken') }]);
        throw error;
      }
      clearErrors(identityForm);
      announce(t('saved'));
      identityForm.prepend(noteBox({ kind: 'ok', role: 'status' }, t('saved')));
    });
  });

  page(t('teamTitle'),
    h('p', null, t('teamLead')),
    blockPanel(block),
    h('h2', null, t('teamMembers')), membersTable,
    inviteBox,
    handOver,
    journalBox,
    h('h2', null, t('identityTitle')), h('div', { class: 'panel' }, identityForm),
    h('details', { class: 'panel' }, h('summary', null, t('rolesExplained')), h('p', { class: 'hint' }, t('rolesNotify')),
      factList(['owner', ...TEAM_ROLES].map((role) => [h('dt', null, roleName(role)), h('dd', null, t(`roleHint_${role}`))]))));
}
// M6: a blocked company sees why and may ask once for a review (owner or admin).
function blockPanel(block) {
  if (!block.blocked && !block.appeals.length) return null;
  const last = block.appeals[0];
  let form = null;
  if (block.canAppeal) {
    form = h('form', { novalidate: true },
      field(t('appealText'), h('textarea', { name: 'appealText', maxlength: 2000, rows: 4 }), { hint: t('appealHint') }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('appealSubmit'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if ([...form.appealText.value.trim()].length < 20) return showErrors(form, [{ name: 'appealText', message: t('appealHint') }]);
      submitting(form, async () => {
        await api('POST', `${base()}/block/appeal`, { text: form.appealText.value.trim() });
        setFlash(t('appealFiled'));
        route();
      });
    });
  }
  return h('section', { class: 'panel', 'aria-labelledby': 'block-h' },
    h('h2', { id: 'block-h' }, t(block.blocked ? 'blockedTitle' : 'appealHistory')),
    block.blocked ? h('p', null, badge('warn', t('companyBlocked')), ` ${dateTimeText(block.blockedAt)}`) : null,
    block.blocked ? h('p', null, `${t('blockReasonShown')}: ${block.reason}`) : null,
    last ? h('p', null, `${t('appealStatus')}: ${t(`ap_${last.status}`)}${last.decisionReason ? `. ${last.decisionReason}` : ''}`) : null,
    form ?? (block.blocked && !last ? h('p', { class: 'hint' }, t('appealOwnerAdmin')) : null));
}
export async function invitePage(token) {
  if (!state.me) {
    keepInvite(`#/invite/${token}`);
    return page(t('inviteAcceptTitle'), emptyBox(t('inviteSignIn')),
      h('p', { class: 'actions' }, h('a', { class: 'btn', href: '#/login' }, t('navLogin')), h('a', { class: 'btn btn-secondary', href: '#/signup' }, t('navSignup'))));
  }
  let preview;
  try {
    preview = await api('POST', '/v1/invitations/preview', { token });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return page(t('inviteAcceptTitle'), h('p', { class: 'panel' }, t('inviteGone', { email: state.me.email })));
    }
    throw error;
  }
  const accept = button(t('inviteAccept'), { onclick: (event) => act(event.target, async () => {
    const { companyId } = await api('POST', '/v1/invitations/accept', { token });
    await loadCompanies();
    state.companyId = companyId;
    safeSet('klick-company', companyId);
    setFlash(t('inviteAccepted'));
    go(home());
  }) });
  page(t('inviteAcceptTitle'), h('div', { class: 'panel' },
    h('p', null, t('inviteWhat', { company: preview.companyName, role: roleName(preview.role) })), h('p', { class: 'hint' }, t(`roleHint_${preview.role}`)),
    h('p', { class: 'hint' }, `${t('inviteUntil')}: ${dateTimeText(preview.expiresAt)}`),
    h('div', { class: 'actions' }, accept)));
}
export async function companyReportsPage() {
  const { items } = await api('GET', `${base()}/reports`);
  const root = page(t('reportsTitle'), h('p', null, t('reportsLead')));
  if (!items.length) return root.append(emptyBox(t('reportsEmpty')));
  root.append(h('table', { class: 'stack panel' },
    h('thead', null, h('tr', null, ...[t('requestNo'), t('reportTarget'), t('reportCategory'), t('reportStatus'), t('reportFiledAt')].map((x) => h('th', { scope: 'col' }, x)))),
    h('tbody', null, items.map((r) => h('tr', null,
      h('td', { 'data-label': t('requestNo') }, r.publicNo ?? '-'),
      h('td', { 'data-label': t('reportTarget') }, [t(`lgTarget_${r.target}`), r.name].filter(Boolean).join(': ')),
      h('td', { 'data-label': t('reportCategory') }, t(`rc_${r.category}`)),
      h('td', { 'data-label': t('reportStatus') }, badge(r.status === 'open' ? 'warn' : '', t(`rs_${r.status}`))),
      h('td', { 'data-label': t('reportFiledAt') }, dateTimeText(r.createdAt)))))));
}
export async function companyReviewsPage() {
  const data = await api('GET', `${base()}/reviews`);
  const root = page(t('reviewsAboutTitle'), h('p', null, t('reviewsAboutLead')),
    h('p', { class: 'panel' }, h('strong', null, data.count ? ratingText(data) : t('ratingNone')),
      data.count && data.average === null ? ['. ', t('ratingFromThree')] : null), h('p', { class: 'hint' }, t('lgRatingHow')));
  if (!data.items.length) return;
  root.append(h('ol', { class: 'cards' }, data.items.map((v) => h('li', { class: 'card' },
    h('p', { class: 'meta' }, h('strong', null, t('reviewStars', { n: v.rating })), h('span', null, v.requestNo),
      h('span', null, t(v.side === 'buyer' ? 'reviewFromBuyer' : 'reviewFromSupplier')), h('span', null, dateText(v.createdAt))),
    v.body ? h('p', null, v.body) : null, receivedReview(v)))));
}
// ---------- Pilot transfer (C10) ----------
// The operator gives the person a one-time code by the person's own channel. The person pastes it here (the code is
// never put in a link), sees what the pilot kept, and confirms for a company they own. Nothing moves without that.
export async function transferPage() {
  const ref = await loadReference();
  const c = company();
  const tokenInput = input('transferToken', 'text', '', { autocomplete: 'off', spellcheck: 'false', maxlength: '60' });
  const out = h('div', { 'aria-live': 'polite' });
  const form = h('form', { novalidate: true },
    field(t('transferCode'), tokenInput, { hint: t('transferCodeHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('transferCheck'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const token = tokenInput.value.trim();
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return showErrors(form, [{ name: 'transferToken', message: t('transferCodeBad') }]);
    submitting(form, async () => {
      try {
        const preview = await api('POST', '/v1/pilot-transfers/preview', { token });
        out.replaceChildren(transferPreview(token, preview, ref, c));
        out.querySelector('h2')?.focus();
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return showErrors(form, [{ name: 'transferToken', message: t('transferNotFound') }]);
        throw error;
      }
    });
  });
  page(t('transferTitle'), h('p', null, t('transferLead')), h('div', { class: 'panel' }, form), out);
}
function transferPreview(token, p, ref, c) {
  const buyer = p.kind === 'buyer';
  const facts = factList(
    h('dt', null, t('transferKind')), h('dd', null, t(buyer ? 'roleBuyer' : 'roleSupplier')),
    p.company ? [h('dt', null, t('transferCompanyName')), h('dd', null, p.company)] : null,
    h('dt', null, t('transferReceived')), h('dd', null, dateTimeText(p.receivedAt)),
    h('dt', null, t('transferExpires')), h('dd', null, dateTimeText(p.expiresAt)),
    buyer ? [h('dt', null, t('transferNeed')), h('dd', null, p.need),
      h('dt', null, t('qty')), h('dd', null, `${p.qty} ${unitName(p.unit)}`),
      p.neededBy ? [h('dt', null, t('neededBy')), h('dd', null, dateText(p.neededBy))] : null,
      h('dt', null, t('category')), h('dd', null, categoryName(p.categoryGroup))]
      : [h('dt', null, t('categories')), h('dd', null, (p.categories ?? []).map(categoryName).join(', ')),
        p.stock ? [h('dt', null, t('transferStock')), h('dd', null, p.stock)] : null]);
  const form = h('form', { novalidate: true },
    buyer ? [
      field(t('category'), select('categoryCode', (p.categoryChoices ?? []).map((code) => [code, categoryName(code)]), '', { required: true, placeholder: t('transferChooseCategory') }), { hint: t('transferCategoryHint') }),
      h('div', { class: 'grid2' },
        field(t('qty'), input('qty', 'text', p.qty, { inputmode: 'decimal', autocomplete: 'off' })),
        field(t('unit'), select('unit', ref.units.map((u) => [u.code, named(u.name)]), p.unit))),
      field(t('neededBy'), input('neededBy', 'date', p.neededBy && p.neededBy >= aktobeToday(1) ? p.neededBy : aktobeToday(14), { min: aktobeToday(1) })),
    ] : h('p', null, t('transferSupplierLead')),
    check(t('transferConsent'), h('input', { name: 'transferConsent' })),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t(buyer ? 'transferClaimBuyer' : 'transferClaimSupplier'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = buyer ? required(form, ['categoryCode', 'qty', 'neededBy']) : [];
    if (buyer && form.qty.value.trim() && !/^\d{1,11}([.,]\d{1,3})?$/.test(form.qty.value.trim())) errors.push({ name: 'qty', message: t('errField') });
    if (!form.transferConsent.checked) errors.push({ name: 'transferConsent', message: t('errTransferConsent') });
    if (errors.length) return showErrors(form, errors);
    const body = buyer
      ? { token, consent: true, categoryCode: form.categoryCode.value, qty: form.qty.value.trim().replace(',', '.'), unit: form.unit.value, neededBy: form.neededBy.value }
      : { token, consent: true };
    submitting(form, async () => {
      try {
        const result = await api('POST', `${base()}/pilot-transfers/claim`, body);
        if (result.kind === 'buyer') {
          setFlash(t('transferDoneBuyer'));
          go(`#/requests/${result.requestId}`);
        } else {
          setFlash(result.categoriesAdded ? t('transferDoneSupplier', { n: result.categoriesAdded }) : t('transferDoneSupplierNone'));
          go('#/company');
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 403 && /owner/i.test(error.body?.message ?? '')) return showErrors(form, [{ message: t('transferOwnerOnly') }]);
        if (error instanceof ApiError && error.status === 409 && /not a (buyer|supplier)/.test(error.body?.message ?? '')) return showErrors(form, [{ message: t('transferWrongRole') }]);
        if (error instanceof ApiError && error.body?.field === 'supplierProfile') {
          showErrors(form, [{ message: t('transferNeedProfile') }]);
          form.querySelector('.error-summary ul').append(h('li', null, h('a', { href: '#/company' }, t('profileTitle'))));
          return;
        }
        throw error;
      }
    });
  });
  return h('section', { class: 'panel', 'aria-labelledby': 'transfer-h' },
    h('h2', { id: 'transfer-h', tabindex: '-1' }, t('transferPreview')),
    facts,
    h('p', { class: 'hint' }, t('transferForCompany', { name: c?.commercialName || c?.legalName || '' })),
    form);
}
export async function riskPanel() {
  if (!can('members')) return null;
  const { items } = await api('GET', `${base()}/risk`).catch(() => ({ items: null }));
  if (!items) return null;
  return section('risk-h', t('lgRisk'), h('p', null, t('lgRiskLead'), ' ', h('a', { href: '#/privacy' }, t('lgFix'))), items.length
    ? h('ul', { class: 'event-list' }, items.map((x) => h('li', null, h('span', null, `${t(`risk_${x.rule}`)}: ${t(`lgRisk_${x.status}`)}${x.decisionReason ? `. ${x.decisionReason}` : ''}`),
      h('span', { class: 'hint' }, dateTimeText(x.createdAt))))) : h('p', null, t('lgRiskNone')));
}
export async function planPage() {
  const picked = pickedPlan();
  if (picked && !company().isSupplier) return page(t('navPlan'), h('p', null, t('planLead')), h('div', { class: 'panel' }, h('p', null, t('planSellers')), h('p', null, h('a', { href: '#/company' }, t('navCompany')))));
  const p = await api('GET', `${base()}/plan?from=page`);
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
      own ? badge(p.active ? 'ok' : 'warn', t(p.active ? 'planCurrent' : 'planWaits'))
        : manages ? [choose(), shorter ? h('p', { class: 'hint' }, t('planShorter', { date: dateText(p.trialFrom) })) : null] : null);
  };
  const root = page(t('navPlan'), h('p', null, t('planLead')), mark ? noteBox('', t('planPicked', { plan: planName(mark) })) : null,
    h('section', { class: 'panel', 'aria-labelledby': 'plan-now' }, h('h2', { id: 'plan-now' }, t('planNow')), h('p', null, now),
      !p.active && p.period ? h('p', null, t('planTrialOver')) : null),
    h('h2', null, t('planAll')),
    h('ul', { class: 'plans' },
      card('plan-free', t('planFree'), money('0'), [t('planFreeA', { n: p.limit }), t('planFreeB')], p.active ? h('p', { class: 'hint' }, t('planBack')) : badge('ok', t('planCurrent'))),
      paid('month'), paid('year')),
    manages ? null : h('p', { class: 'hint' }, t('planManager')),
    h('section', { class: 'panel', 'aria-labelledby': 'plan-how' }, h('h2', { id: 'plan-how' }, t('planHow')), h('ul', null, h('li', null, t('planHow1')), h('li', null, t('planHow2')), h('li', null, t('planHow3')))));
  if (mark) root.querySelector('.is-picked').scrollIntoView({ block: 'center' });
}
