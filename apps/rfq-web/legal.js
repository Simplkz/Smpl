// TAP-051: the screens of Offerme_KZ_Legal_Compliance_v1.0 - documents, consents, personal data, contacts by consent,
// questions and the privacy queue. app.js and this file import each other: everything here is used only after both have
// loaded, so nothing at the top level may call app.js.
import {
  api, ApiError, base, button, can, check, companyName, dateText, dateTimeText, errorText, field, go, h, input, main, moderatorOnly, modTabs, page,
  radios, reportForm, required, route, safeGet, safeSet, select, setFlash, showErrors, state, submitting, t,
} from './app.js';
import { outcomeChoices, outcomeText, resultText } from './deals.js';

export const strict = () => Boolean(state.legal?.strict);
/** The current release and the operator's details. A failure keeps what was known. */
export async function loadLegal() {
  const found = await api('GET', '/v1/public/legal').catch(() => null);
  if (found) state.legal = found;
}
export async function loadPerson(asked) {
  state.person = state.me && strict() ? await (asked ?? api('GET', '/v1/auth/person')).catch(() => null) : null;
}

// ---------- Texts ----------
/** A legal text: blank lines part the paragraphs, "## " starts a heading, "- " a list item. */
export function legalText(body, heading = 'h2') {
  return body.split(/\n{2,}/).map((part) => {
    const lines = part.split('\n');
    const nodes = [];
    if (lines[0].startsWith('## ')) nodes.push(h(heading, null, lines.shift().slice(3)));
    let plain = [];
    let points = [];
    const flush = () => {
      if (plain.length) nodes.push(h('p', null, plain.join('\n')));
      if (points.length) nodes.push(h('ul', null, points.map((x) => h('li', null, x))));
      plain = [];
      points = [];
    };
    for (const line of lines) {
      if (line.startsWith('- ')) {
        if (plain.length) flush();
        points.push(line.slice(2));
      } else {
        if (points.length) flush();
        plain.push(line);
      }
    }
    flush();
    return nodes;
  });
}
function saveText(name, text) {
  const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/plain;charset=utf-8' }));
  const link = h('a', { href: url, download: name, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** The whole text before the checkbox, in a box that scrolls with the keyboard too, and a way to keep it. */
function textBox({ kind, version, title, body }) {
  return [h('div', { class: 'consent-doc doc', tabindex: '0', role: 'region', 'aria-label': t('lgFullText', { title }) }, h('h4', null, title), legalText(body, 'h5')),
    h('p', { class: 'consent-save' }, button(t('lgSaveText'), { class: 'btn btn-quiet', onclick: () => saveText(`klick-${kind}-${version}.txt`, `${title}\n\n${body}`) }))];
}
/**
 * A consent for one action: the API gives the text with this person's own values and remembers what was shown.
 * load(context) shows it again, with the checkbox empty, whenever the action changes.
 */
function consentBox(name, kind) {
  const holder = h('div', { class: 'consent-box' });
  let form = null;
  let last = {};
  const box = {
    holder,
    get formId() { return form?.formId; },
    get ticked() { return Boolean(holder.querySelector(`input[name="${name}"]`)?.checked); },
    errors() { return box.ticked && form ? [] : [{ name, message: t('errAccept') }]; },
    clear() {
      last = null;
      form = null;
      holder.replaceChildren();
    },
    async load(context = last) {
      last = context;
      form = null;
      holder.replaceChildren(h('p', { class: 'muted' }, t('loading')));
      try {
        const shown = await api('POST', '/v1/auth/forms', { kind, lang: state.lang, ...context });
        if (last !== context) return;
        form = shown;
        holder.replaceChildren(...[textBox(form), check(form.label, h('input', { name, required: true }))].flat(3));
      } catch (error) {
        if (last === context) holder.replaceChildren(problem(error));
      }
    },
  };
  return box;
}
/** Runs the action; when the text has changed since, it is shown again to be read. */
async function withConsent(box, work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ApiError && error.body.message === 'LEGAL_VERSION_CHANGED') await box?.load();
    throw error;
  }
}
/** What stands in the way, as a key of the interface texts, or null. */
export function legalError(error) {
  const { status, body } = error;
  const byMessage = {
    PROCESSING_RESTRICTED: 'lgErrLimited', CONSENT_REQUIRED: 'lgErrConsent', PHONE_REQUIRED: 'lgErrPhone', SECOND_FACTOR_REQUIRED: 'lgErrFactor',
    PROD_HOLD: 'lgHold', LEGAL_VERSION_CHANGED: 'errConsentText', 'Contacts are not open': 'lgErrClosed', 'Already answered': 'lgErrAlready',
    'Already appealed': 'lgErrAlready', 'These lines are already requested': 'lgErrAlready', 'Already withdrawn': 'lgErrAlready',
  }[body.message];
  if (byMessage) return byMessage;
  if (status !== 400) return null;
  return { contacts: 'reviewNoContacts', restricted: 'lgErrRestricted', iin: 'lgErrIin' }[body.reason]
    ?? { code: 'lgErrCode', fullName: 'lgErrName' }[body.field] ?? null;
}
/** The page where a person puts it right: name, phone, second factor, consents. */
export function legalHelp(error) {
  if (!(error instanceof ApiError)) return null;
  const { message, field: name } = error.body;
  if (!['CONSENT_REQUIRED', 'PHONE_REQUIRED', 'SECOND_FACTOR_REQUIRED', 'PROCESSING_RESTRICTED'].includes(message) && name !== 'fullName') return null;
  return h('a', { href: '#/privacy' }, t('lgFix'));
}
function problem(error) {
  const help = legalHelp(error);
  return h('div', { class: 'notice notice-warn', role: 'alert' }, errorText(error), help ? [' ', help] : null);
}
/** A button that does one thing and draws the page again; an error is told above it. */
function doing(label, attrs, work, done) {
  const control = button(label, { class: 'btn btn-secondary', ...attrs, onclick: async () => {
    if (control.disabled) return;
    control.disabled = true;
    try {
      await work();
      if (done) setFlash(t(done));
      route();
    } catch (error) {
      control.disabled = false;
      (control.closest('.actions') ?? control).before(problem(error));
    }
  } });
  return control;
}
const submit = (label, cls = 'btn') => h('div', { class: 'actions' }, h('button', { type: 'submit', class: cls }, label));
const badge = (text, kind = '') => h('span', { class: `badge ${kind}`.trim() }, text);
const facts = (...rows) => h('dl', { class: 'facts' }, rows.filter(Boolean).map(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
const section = (id, title, ...content) => h('section', { class: 'panel', 'aria-labelledby': id }, h('h2', { id }, title), content);
const size = (text) => [...text.trim()].length;
const lineList = (lines) => (lines ?? []).join(', ');

// ---------- Footer, cookie note, the first page ----------
export function renderFooter() {
  const o = strict() ? state.legal.operator ?? {} : null;
  const line = document.getElementById('foot-operator');
  // Invented details are not shown here; the real ones of an approved release stand in the footer by law (TAP-083).
  line.hidden = !o || Boolean(state.legal.sample);
  line.textContent = !line.hidden ? ['Klick', t('lgOperator', { name: o.OPERATOR_LEGAL_NAME }), o.OPERATOR_ADDRESS, o.SUPPORT_EMAIL, o.OPERATOR_PHONE].filter(Boolean).join(' · ') : '';
  const nav = document.getElementById('foot-docs');
  const docs = ['rules', 'privacy', 'restricted', 'reviews'].map((kind) => (state.texts ?? []).find((x) => x.kind === kind)).filter(Boolean);
  nav.setAttribute('aria-label', t('docsNav'));
  nav.hidden = !docs.length;
  nav.replaceChildren(...docs.map((x) => h('a', { href: `#/docs/${x.kind}` }, x.kind === 'restricted' ? t('lgRestricted') : x.title)),
    h('a', { href: '#/privacy-request' }, t('lgAppeals')));
  const note = document.getElementById('cookie-note');
  note.hidden = !strict() || safeGet('klick-cookie-note') === '1';
  if (!note.hidden) {
    note.replaceChildren(h('div', { class: 'wrap' }, h('p', null, t('lgCookie'), ' ', h('a', { href: '#/docs/privacy' }, t('acceptPrivacyName'))),
      button(t('lgCookieOk'), { class: 'btn btn-secondary', onclick: () => { safeSet('klick-cookie-note', '1'); note.hidden = true; main().focus({ preventScroll: true }); } })));
  }
}
/** For buyers (TAP-086): stands with an empty list of their requests. */
export function heroPanel() {
  return h('section', { class: 'panel', 'aria-labelledby': 'hero-h' }, h('h2', { id: 'hero-h' }, t('lgHeroTitle')), h('p', null, t('lgHeroLead')),
    state.legal?.hold ? h('p', { class: 'notice notice-warn' }, t('lgHold')) : null,
    h('h3', null, t('lgHeroHow')), h('ol', null, ['lgHeroA', 'lgHeroB', 'lgHeroC', 'lgHeroD'].map((key) => h('li', null, t(key)))),
    state.me && can('buy') ? h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/requests/new' }, t('lgHeroAsk'))) : null,
    h('p', { class: 'hint' }, t('lgHeroNote')), h('p', { class: 'hint' }, t('lgHeroTerms')));
}

// ---------- Sign-up ----------
/** Two separate empty checkboxes: the Rules and the consent, each with its whole text above. */
export async function signupConsents(nameInput) {
  const [rules, signup] = await Promise.all(['rules', 'signup'].map((kind) => api('GET', `/v1/public/consents/${kind}?lang=${state.lang}`)));
  const holder = h('div', { class: 'consent-box' });
  const own = h('div');
  const draw = () => {
    const name = nameInput.value.trim() || `[${t('lgFullName')}]`;
    own.replaceChildren(...textBox({ ...signup, body: signup.body.replaceAll('{{SUBJECT_FULL_NAME}}', name) }));
  };
  draw();
  nameInput.addEventListener('change', draw);
  holder.append(...[state.lang === 'en' ? h('p', { class: 'hint' }, t('lgOnlyRu')) : '', ...textBox(rules), check(rules.label, h('input', { name: 'acceptRules', required: true })),
    own, check(signup.label, h('input', { name: 'acceptSignup', required: true }))]);
  return { holder, given: { rules: rules.version, signup: signup.version, lang: signup.lang } };
}

// ---------- Personal data ----------
const phoneText = (value) => value.replace(/[\s()-]/g, '').replace(/^8(?=\d{10}$)/, '+7').replace(/^7(?=\d{10}$)/, '+7');
/** Asks for a one-time code and takes it: a new phone or work email, or the second factor of this sign-in. */
function codeForm({ channel, purpose, label, value = '', done }) {
  const asks = purpose === 'verify';
  const name = channel === 'phone' ? 'phone' : 'workEmail';
  const step = h('div', { 'aria-live': 'polite' });
  const form = h('form', { novalidate: true, class: 'code-form' },
    asks ? field(label, input(name, channel === 'phone' ? 'tel' : 'email', value, { autocomplete: channel === 'phone' ? 'tel' : 'email', required: true }), { hint: channel === 'phone' ? t('phoneHint') : t('lgWorkEmailHint') }) : null,
    submit(t('lgGetCode'), 'btn btn-secondary'));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = asks ? required(form, [name]) : [];
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      const text = asks ? form.elements[name].value.trim() : undefined;
      let sent;
      try {
        sent = await api('POST', '/v1/auth/codes', { channel, purpose, locale: state.lang, ...(asks ? { value: channel === 'phone' ? phoneText(text) : text } : {}) });
      } catch (error) {
        if (asks && error instanceof ApiError && error.status === 400) return showErrors(form, [{ name, message: t('errField') }]);
        throw error;
      }
      form.querySelector('.error-summary')?.remove();
      const code = input('code', 'text', '', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', required: true });
      const confirm_ = h('form', { novalidate: true }, h('p', { class: 'notice notice-ok' }, sent?.testCode ? t('trialCode', { code: sent.testCode }) : t('lgCodeSent')), field(t('lgCode'), code, { hint: t('lgCodeHint') }), submit(t('lgCodeSubmit')));
      confirm_.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (!/^\d{6}$/.test(code.value.trim())) return showErrors(confirm_, [{ name: 'code', message: t('lgErrCode') }]);
        submitting(confirm_, async () => {
          state.person = await api('POST', '/v1/auth/codes/confirm', { channel, purpose, code: code.value.trim() });
          setFlash(t(done));
          route();
        });
      });
      step.replaceChildren(confirm_);
      code.focus();
    });
  });
  return h('div', null, form, step);
}
function personPanel(data, person) {
  const name = h('form', { novalidate: true },
    field(t('lgFullName'), input('fullName', 'text', data.fullName ?? '', { autocomplete: 'name', maxlength: 200, required: true }), { hint: t(data.fullName ? 'lgNameChange' : 'lgFullNameHint') }),
    submit(t('save'), 'btn btn-secondary'));
  name.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!name.fullName.value.trim()) return showErrors(name, [{ name: 'fullName', message: t('errRequired') }]);
    submitting(name, async () => {
      state.person = await api('PUT', '/v1/auth/person/name', { fullName: name.fullName.value.trim() });
      setFlash(t('saved'));
      route();
    });
  });
  const channel = (kind, label, found, done) => [h('h3', null, label),
    found ? h('p', null, found.value, ' ', badge(t(done), 'badge-ok')) : h('p', null, badge(t('lgNotConfirmed'), 'badge-warn')),
    found ? h('details', null, h('summary', null, t('lgChange')), codeForm({ channel: kind, purpose: 'verify', label, done }))
      : codeForm({ channel: kind, purpose: 'verify', label, done })];
  return section('lg-mine', t('lgMine'),
    facts([t('email'), data.email], data.companies.length ? [t('lgMyCompanies'), h('ul', { class: 'plain' }, data.companies.map((c) =>
      h('li', null, `${c.name}, ${t(`role_${c.role}`)}`, c.contact ? ` (${t('lgIsContact')})` : null)))] : null),
    name,
    strict() ? [channel('phone', t('lgPhone'), data.phone, 'lgConfirmed'),
      h('h3', { id: 'lg-factor' }, t('lgFactor')),
      person?.secondFactor ? h('p', null, badge(t('lgFactorYes'), 'badge-ok')) : [h('p', null, t('lgFactorNo')),
        data.phone ? codeForm({ channel: 'phone', purpose: 'second_factor', done: 'lgFactorYes' }) : null],
      channel('email', t('lgWorkEmail'), data.workEmail, 'lgMailConfirmed')] : null);
}
function acceptCard(x) {
  const box = consentBox('accept', x.kind);
  const form = h('form', { novalidate: true }, box.holder, submit(t('consentAccept')));
  box.load({});
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (box.errors().length) return showErrors(form, box.errors());
    submitting(form, async () => {
      await withConsent(box, () => api('POST', '/v1/auth/consents', { kind: x.kind, formId: box.formId, lang: state.lang }));
      await loadPerson();
      setFlash(t('consentSaved'));
      route();
    });
  });
  return h('li', { class: 'card' }, h('h3', null, x.title), form);
}
function consentCard(x) {
  const about = [x.company, x.requestNo].filter(Boolean).join(' - ');
  const ended = x.withdrawnAt || (x.expiresAt && new Date(x.expiresAt) <= new Date());
  return h('li', { class: 'card' },
    h('h3', null, x.title, x.withdrawnAt ? [' ', badge(t('consentWithdrawnBadge'))] : null),
    about ? h('p', null, about) : null,
    h('p', { class: 'meta' },
      h('span', null, `${t('lgVersion')} ${x.version}`),
      h('span', null, `${t('consentGiven')}: ${dateTimeText(x.givenAt)}`),
      x.recipient ? h('span', null, `${t('lgRecipient')}: ${x.recipient}`) : null,
      x.lines?.length ? h('span', null, `${t('lgLines')}: ${lineList(x.lines)}`) : null,
      x.expiresAt && !x.withdrawnAt ? h('span', null, `${t('lgUntil')}: ${dateTimeText(x.expiresAt)}`) : null,
      x.withdrawnAt ? h('span', null, `${t('consentWithdrawnAt')}: ${dateTimeText(x.withdrawnAt)}`) : null),
    h('div', { class: 'actions' },
      x.hasText ? button(t('lgDownload'), { class: 'btn btn-quiet', 'aria-label': `${t('lgDownload')}: ${x.title}`, onclick: async (event) => {
        try {
          const p = await api('GET', `/v1/auth/consents/${x.id}`);
          saveText(`klick-${p.kind}-${p.version}.txt`, `${p.text}\n\n${t('consentGiven')}: ${dateTimeText(p.givenAt)}\nSHA-256: ${p.sha256}`);
        } catch (error) { event.target.closest('.actions').before(problem(error)); }
      } }) : null,
      x.canWithdraw && !ended ? button(t('consentWithdraw'), { class: 'btn btn-secondary', 'aria-label': [t('consentWithdraw'), x.title, about].filter(Boolean).join(': '), onclick: async () => {
        if (!confirm(t(x.kind === 'signup' ? 'lgAskSignup' : 'lgAskContact'))) return;
        try {
          const done = await api('POST', `/v1/auth/consents/${x.id}/withdraw`);
          await loadPerson();
          setFlash(done.request ? t('lgFiledStop', { no: done.request.no, date: dateText(done.request.receivedAt) }) : t('consentWithdrawnOk'));
        } catch (error) { setFlash(errorText(error), 'warn'); }
        route();
      } }) : null));
}
/** Somebody asks to share my own contact: the text opens only when I want to read it. */
function inboxCard(x) {
  const box = consentBox('allow', 'contact_deal');
  const form = h('form', { novalidate: true }, box.holder, h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('lgAllow'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (box.errors().length) return showErrors(form, box.errors());
    submitting(form, async () => {
      const { status } = await withConsent(box, () => api('POST', `/v1/auth/disclosures/${x.id}`, { agree: true, formId: box.formId }));
      setFlash(t(status === 'CONTACTS_OPENED' ? 'lgTalksOk' : 'lgAllowed'));
      route();
    });
  });
  const details = h('details', null, h('summary', null, t('lgInboxOpen')), form);
  details.addEventListener('toggle', () => { if (details.open && !box.formId) box.load({ disclosureId: x.id }); });
  return h('li', { class: 'card' }, h('h3', null, `${x.requestNo}, ${x.offerNo}`), h('p', null, t('lgInboxWhat', { no: x.requestNo })), details,
    h('div', { class: 'actions' }, doing(t('lgRefuse'), { 'aria-label': `${t('lgRefuse')}: ${x.requestNo}` }, () => api('POST', `/v1/auth/disclosures/${x.id}`, { agree: false }), 'lgRefused')));
}
const REQUEST_KINDS = ['access', 'correction', 'violation', 'withdrawal', 'deletion', 'objection', 'other'];
function requestForm(guest) {
  const form = h('form', { novalidate: true },
    h('p', { class: 'hint' }, t('lgRequestLead')),
    field(t('lgKind'), select('kind', REQUEST_KINDS.map((kind) => [kind, t(`lgKind_${kind}`)]), 'access')),
    field(t('lgMessage'), h('textarea', { name: 'message', maxlength: 2000, rows: 4, required: true }), { hint: t('lgMessageHint') }),
    guest ? field(t('lgReplyTo'), input('replyTo', 'text', '', { autocomplete: 'email', maxlength: 254, required: true })) : null,
    submit(t('lgSend')));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = guest ? required(form, ['replyTo']) : [];
    if (size(form.message.value) < 10) errors.unshift({ name: 'message', message: t('lgMessageHint') });
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      const body = { kind: form.kind.value, message: form.message.value.trim() };
      let made;
      try {
        made = guest ? await api('POST', '/v1/public/privacy-requests', { ...body, contact: form.replyTo.value.trim() }) : await api('POST', '/v1/privacy/requests', body);
      } catch (error) {
        if (error instanceof ApiError && error.status === 400 && error.body.field === 'contact') return showErrors(form, [{ name: 'replyTo', message: t('errField') }]);
        throw error;
      }
      const values = { no: made.no, date: dateText(made.receivedAt) };
      if (guest) return page(t('lgAppeals'), h('div', { class: 'notice notice-ok', role: 'status' }, t('lgFiledGuest', values)));
      setFlash(t('lgFiled', values));
      route();
    });
  });
  return form;
}
export function privacyRequestPage() {
  if (state.me) return go('#/privacy');
  page(t('lgAppeals'), h('div', { class: 'panel' }, requestForm(true)));
}
export async function privacyPage() {
  await loadLegal();
  const [mine, consents, inbox, person] = await Promise.all([api('GET', '/v1/privacy'), api('GET', `/v1/auth/consents?lang=${state.lang}`),
    api('GET', '/v1/auth/disclosures'), api('GET', '/v1/auth/person')]);
  state.person = strict() ? person : null;
  const { data, disclosures, requests } = mine;
  const waiting = consents.pending.length ? section('lg-accept', t('consentsPending'), h('p', null, t('lgNeedAccept')),
    data.fullName ? h('ul', { class: 'cards' }, consents.pending.map(acceptCard)) : h('p', null, t('lgNeedName'))) : null;
  const asked = inbox.items.length ? section('lg-inbox', t('lgInbox'), h('ul', { class: 'cards' }, inbox.items.map(inboxCard))) : null;
  page(t('lgTitle'), h('p', null, t('lgLead')),
    data.restrictedAt ? h('p', { class: 'notice notice-warn' }, t('lgErrLimited')) : null,
    data.fullName ? [waiting, asked, personPanel(data, person)] : [personPanel(data, person), waiting, asked],
    section('lg-consents', t('consentsTitle'), h('p', null, t('lgConsentsLead')),
      consents.items.length ? h('ul', { class: 'cards' }, consents.items.map(consentCard)) : h('p', null, t('lgConsentsNone'))),
    section('lg-history', t('lgHistory'), disclosures.length
      ? h('ul', { class: 'event-list' }, disclosures.map((x) => h('li', null, h('span', null, `${x.requestNo ?? '-'}: ${t(`lgAct_${x.action}`)}`),
        h('span', { class: 'hint' }, [dateTimeText(x.at), x.recipient].filter(Boolean).join(', ')))))
      : h('p', null, t('lgHistoryNone'))),
    section('lg-requests', t('lgRequests'), requests.length ? h('ul', { class: 'cards' }, requests.map((x) => h('li', { class: 'card' },
      h('h3', null, `№ ${x.no}. ${t(`lgKind_${x.kind}`)}`), h('p', null, badge(t(`lgSt_${x.status}`), x.status === 'open' ? 'badge-brand' : '')),
      facts([t('lgReceived'), dateTimeText(x.receivedAt)], x.status === 'open' ? [t('lgDue'), dateText(x.dueAt)] : null,
        x.answer ? [t('lgAnswer'), x.answer] : null, x.legalBasis ? [t('lgBasis'), x.legalBasis] : null)))) : h('p', null, t('lgRequestsNone')),
      h('details', null, h('summary', null, t('lgRequestNew')), requestForm(false))),
    h('p', null, h('a', { href: '#/security' }, t('lgDeleteLink'))));
}

// ---------- The company's contact person ----------
export async function contactPanel() {
  const [contact, person, team, mine] = await Promise.all([api('GET', `${base()}/contact-person`), api('GET', '/v1/auth/person'),
    can('members') ? api('GET', `${base()}/members`) : null, api('GET', '/v1/privacy')]);
  const now = contact.current;
  const end = (id, label) => doing(label, { class: 'btn btn-secondary' }, async () => {
    if (!confirm(t('lgContactLeaveAsk'))) return;
    await api('POST', `${base()}/contact-person/${id}/end`);
    setFlash(t('lgContactEnded'));
  });
  const root = h('div', { class: 'panel', id: 'contact-person' }, h('p', { class: 'hint' }, t('lgContactLead')));
  if (now) {
    root.append(h('p', null, badge(now.mine ? t('lgContactMine') : t('lgConfirmed'), 'badge-ok')),
      facts([t('personName'), now.personName], [t('phone'), now.phone], [t('email'), now.email]),
      now.mine || contact.canOffer ? h('div', { class: 'actions' }, end(now.id, t(now.mine ? 'lgContactLeave' : 'lgContactEnd'))) : '');
  } else root.append(h('p', { class: 'notice' }, t('lgContactNone')));
  const myOffer = contact.offeredToMe ? contact.pending.find((x) => x.userId === state.me.id) : null;
  if (myOffer) root.append(h('p', { class: 'notice notice-ok' }, t('lgContactOffered')), h('div', { class: 'actions' }, end(myOffer.id, t('lgRefuse'))));

  if (contact.offeredToMe || contact.canOffer || now?.mine) {
    const inner = h('div');
    if (!person.phone) inner.append(h('p', { class: 'notice notice-warn' }, t('lgErrPhone'), ' ', h('a', { href: '#/privacy' }, t('lgFix'))));
    else {
      const box = consentBox('contactConsent', 'contact_role');
      const form = h('form', { novalidate: true },
        radios(t('lgContactEmail'), 'contactEmail', [['login', t('lgEmailLogin', { email: mine.data.email })],
          ...(person.workEmail ? [['work', t('lgEmailWork', { email: person.workEmail })]] : [])], 'login'),
        box.holder, submit(t(now?.mine ? 'lgContactAgain' : 'lgContactSelf')));
      const email = () => form.querySelector('input[name="contactEmail"]:checked').value;
      form.addEventListener('change', (event) => { if (event.target.name === 'contactEmail') box.load({ companyId: state.companyId, email: email() }); });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (box.errors().length) return showErrors(form, box.errors());
        submitting(form, async () => {
          await withConsent(box, () => api('POST', `${base()}/contact-person`, { email: email(), formId: box.formId }));
          setFlash(t('lgContactSaved'));
          route();
        });
      });
      inner.append(form);
      inner.load = () => box.load({ companyId: state.companyId, email: email() });
    }
    const details = h('details', { open: contact.offeredToMe }, h('summary', null, t(now?.mine ? 'lgContactAgain' : 'lgContactSelf')), inner);
    let loaded = false;
    const load = () => { if (details.open && !loaded) { loaded = true; inner.load?.(); } };
    details.addEventListener('toggle', load);
    load();
    root.append(details);
  }
  if (contact.canOffer) {
    const others = (team?.members ?? []).filter((m) => !m.me);
    for (const p of contact.pending.filter((x) => x.userId !== state.me.id)) {
      const name = others.find((m) => m.userId === p.userId)?.email;
      root.append(h('p', null, [name, t('lgContactPending', { date: dateText(p.offeredAt) })].filter(Boolean).join('. ')), h('div', { class: 'actions' }, end(p.id, t('cancel'))));
    }
    if (others.length) {
      const form = h('form', { novalidate: true }, field(t('lgContactMember'), select('contactMember', others.map((m) => [m.userId, m.email]), others[0].userId)),
        submit(t('lgContactInvite'), 'btn btn-secondary'));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        submitting(form, async () => {
          await api('POST', `${base()}/contact-person/offers`, { userId: form.contactMember.value });
          setFlash(t('lgContactInvited'));
          route();
        });
      });
      root.append(h('details', null, h('summary', null, t('lgContactInvite')), form));
    }
  }
  return root;
}
/** Invitations under the strict rules: a link without an address; the colleague enters their own data. */
export function inviteForm(access, showLink) {
  const form = h('form', { novalidate: true }, h('p', { class: 'hint' }, t('lgInviteLead')),
    access.nodes,
    check(t('lgInviteContact'), h('input', { name: 'asContact' })), submit(t('inviteSubmit')));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitting(form, async () => {
      showLink(await api('POST', `${base()}/invitations`, { ...access.value(), asContact: form.asContact.checked }));
      form.reset();
    });
  });
  return form;
}

// ---------- Talks: contacts open only when both sides agreed ----------
export const loadContact = () => api('GET', `${base()}/contact-person`).catch(() => null);
/** The buyer's step for one offer: a dialog that says what it is and what it is not, the lines, and the consent. */
export function talksControl(request, offer, lines, contact) {
  const mine = Boolean(contact?.current?.mine);
  const label = t(mine ? 'lgTalksOpen' : 'lgTalksAsk');
  const id = `talks-${offer.supplierNo}`;
  const box = mine ? consentBox('talksConsent', 'buyer_contact') : null;
  const boxes = lines.map((x) => h('input', { name: 'talksLine', value: x.lineNo, checked: true }));
  const chosen = () => boxes.filter((x) => x.checked).map((x) => Number(x.value));
  const load = () => {
    if (chosen().length) box?.load({ companyId: state.companyId, requestId: request.id, offerId: offer.id, lines: chosen() });
    else box?.clear();
  };
  const form = h('form', { novalidate: true, class: 'talks-form' },
    h('h2', { id }, t('lgTalksOpen')),
    h('p', null, t('lgTalksText', { no: request.publicNo, alias: t('supplierN', { n: offer.supplierNo }) })),
    lines.length > 1 ? h('fieldset', { 'data-field': 'talksLine' }, h('legend', null, t('lgTalksLines')), lines.map((x, i) => check(`${x.lineNo}. ${x.name}`, boxes[i]))) : null,
    mine ? box.holder : [h('p', { class: 'notice' }, t(contact?.current ? 'lgTalksColleague' : 'lgTalksNobody')), check(t('lgTalksUnderstand'), h('input', { name: 'talksConsent', required: true }))],
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, label), button(t('cancel'), { class: 'btn btn-secondary', onclick: () => dialog.close() })));
  form.addEventListener('change', (event) => { if (event.target.name === 'talksLine') load(); });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = [];
    if (!chosen().length) errors.push({ name: 'talksLine', message: t('errRequired') });
    else if (mine ? box.errors().length : !form.talksConsent.checked) errors.push({ name: 'talksConsent', message: t('errAccept') });
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      const made = await withConsent(box, () => api('POST', `${base()}/requests/${request.id}/disclosures`,
        { offerId: offer.id, lines: chosen(), negotiation: true, ...(mine ? { formId: box.formId } : {}) }));
      const opened = made.items.find((x) => x.id === made.id)?.status === 'CONTACTS_OPENED';
      dialog.close();
      setFlash(t(opened ? 'lgTalksOk' : 'lgTalksWait'));
      route();
    });
  });
  const dialog = h('dialog', { class: 'dialog', 'aria-labelledby': id }, form);
  return h('div', { class: 'actions' }, button(label, { 'data-talks': offer.supplierNo, 'aria-haspopup': 'dialog', 'aria-label': `${label}: ${t('supplierN', { n: offer.supplierNo })}`,
    onclick: () => { dialog.showModal(); load(); } }), dialog);
}
function talksCard(x, right) {
  const live = ['PENDING_CONSENT', 'CONTACTS_OPENED'].includes(x.status);
  const out = h('div', { 'aria-live': 'polite' });
  const actions = h('div', { class: 'actions' });
  const finish = (body, done) => () => api('POST', `${base()}/disclosures/${x.id}/finish`, body).then(() => setFlash(t(done)));
  if (x.status === 'CONTACTS_OPENED' && right) {
    actions.append(button(t('lgShow'), { onclick: async (event) => {
      event.target.disabled = true;
      try {
        const card = await api('POST', `${base()}/disclosures/${x.id}/view`);
        out.replaceChildren(facts([t('company'), [companyName(card.company), card.company.verified ? [' ', badge(t('verified'), 'badge-ok')] : null]],
          [t('personName'), card.contact.personName], [t('phone'), card.contact.phone], [t('email'), card.contact.email], [t('lgUntil'), dateTimeText(card.expiresAt)]));
      } catch (error) { out.replaceChildren(problem(error)); }
      event.target.disabled = false;
    } }));
  }
  // How it ended can be told while the contacts are open; with TAP-106 also later, and by either side.
  const choices = right && (state.deals ? x.openedAt : x.status === 'CONTACTS_OPENED' && x.side === 'buyer') ? outcomeChoices(x.selfReported, x.result) : [];
  actions.append(...choices.map((outcome) => doing(outcomeText(x.side, outcome), {}, finish({ outcome }, 'outcomeSaved'))));
  if (live && right) {
    actions.append(doing(t(x.status === 'CONTACTS_OPENED' ? 'lgFinish' : 'cancel'), { class: 'btn btn-quiet', 'aria-label': `${t('lgFinish')}: ${x.alias}` }, async () => {
      if (confirm(t('lgFinishAsk'))) await finish({ end: true }, 'lgFinished')();
    }));
  }
  const wait = x.status !== 'PENDING_CONSENT' ? null : x.waitingMe ? h('a', { href: '#/privacy' }, t('lgWaitMe'))
    : x.waitingNoContact ? h('a', { href: '#/company' }, t('lgWaitNoContact')) : t(x.waitingOurs ? 'lgWaitOurs' : 'lgWaitTheirs');
  return h('li', { class: 'card' }, h('h3', null, `${x.alias}, ${x.offerNo}`),
    h('p', null, badge(t(`lgDl_${x.status}`), x.status === 'CONTACTS_OPENED' ? 'badge-ok' : x.status === 'PENDING_CONSENT' ? 'badge-warn' : ''), wait ? [' ', wait] : null),
    h('p', { class: 'meta' }, h('span', null, `${t('lgLines')}: ${lineList(x.lines)}`), h('span', null, dateTimeText(x.openedAt ?? x.requestedAt)),
      x.expiresAt && live ? h('span', null, `${t('lgUntil')}: ${dateTimeText(x.expiresAt)}`) : null,
      x.selfReported ? h('span', null, `${t(state.deals ? 'tmYouSaid' : 'lgSelf')}: ${outcomeText(x.side, x.selfReported)}`) : null),
    x.selfReported && x.result ? h('p', { class: 'hint' }, resultText(x.result), choices.length ? ` ${t('tmFix')}` : null) : null,
    out, actions.childElementCount ? actions : null);
}
export async function talksPanel(requestId, right, asked = api('GET', `${base()}/requests/${requestId}/disclosures`)) {
  const { items } = await asked;
  if (!items.length) return null;
  return section('talks-h', t('lgTalks'), h('p', { class: 'hint' }, t('lgShowNote')), h('ul', { class: 'cards' }, items.map((x) => talksCard(x, right))));
}

// ---------- The supplier's consent inside the offer form ----------
export function offerConsents(requestId, contact) {
  const box = contact?.current?.mine ? consentBox('offerConsent', 'supplier_contact') : null;
  box?.load({ companyId: state.companyId, requestId });
  return {
    node: [h('p', { class: 'hint' }, t('lgOfferConsentLead')), box ? box.holder : h('p', { class: 'notice' }, t('lgOfferLater'), ' ', h('a', { href: '#/company' }, t('contactTitle'))),
      check(t('lgPreliminary'), h('input', { name: 'preliminary', required: true }))],
    errors: (form) => [...(box && !box.ticked ? [{ control: form.querySelector('[name="offerConsent"]') ?? form.preliminary, message: t('errAccept'), label: t('lgDisclosureName') }] : []),
      ...(form.preliminary.checked ? [] : [{ control: form.preliminary, message: t('errAccept'), label: t('lgPreliminaryName') }])],
    body: () => ({ preliminary: true, ...(box ? { formId: box.formId } : {}) }),
    send: (work) => withConsent(box, work),
  };
}

// ---------- Questions ----------
export async function questionsPanel(requestId, side, open, asked = api('GET', `${base()}/requests/${requestId}/questions`).catch(() => ({ items: [] }))) {
  const { items } = await asked;
  const may = can(side === 'buyer' ? 'buy' : 'sell');
  const asks = side === 'supplier' && may && open;
  if (!items.length && !asks) return null;
  const textForm = (name, label, hint, least, title, work, done) => {
    const form = h('form', { novalidate: true }, field(label, h('textarea', { name, maxlength: 1000, rows: 3, required: true }), { hint }), submit(title, 'btn btn-secondary'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const text = form.elements[name].value.trim();
      if (size(text) < least) return showErrors(form, [{ name, message: hint }]);
      submitting(form, async () => { await work(text); setFlash(t(done)); route(); });
    });
    return form;
  };
  return section('questions-h', t('lgQuestions'), h('p', { class: 'hint' }, t('lgQuestionsLead')),
    items.length ? h('ul', { class: 'cards' }, items.map((q) => h('li', { class: 'card' },
      h('h3', null, q.question), h('p', { class: 'meta' }, q.alias ? h('span', null, q.alias) : null, h('span', null, dateTimeText(q.askedAt))),
      q.answer ? h('p', null, h('strong', null, `${t('lgAnswer')}: `), q.answer)
        : side === 'buyer' && may ? textForm('answer', t('lgAnswer'), t('lgAnswerHint'), 2, t('lgAnswerSend'), (answer) => api('POST', `${base()}/questions/${q.id}/answer`, { answer }), 'lgAnswerSent')
          : h('p', { class: 'muted' }, t('lgAnswerWait')),
      can('act') && (side === 'buyer' || q.answer) ? reportForm({ questionId: q.id }) : null))) : h('p', null, t('lgQuestionsNone')),
    asks ? textForm('question', t('lgQuestion'), t('lgQuestionHint'), 5, t('lgQuestionSend'), (question) => api('POST', `${base()}/requests/${requestId}/questions`, { question }), 'lgQuestionSent') : null);
}

// ---------- Reviews: a correction, a reply, a dispute, a second look ----------
const interaction = (x) => (x.interaction ? badge(t(x.interaction === 'purchase' ? 'lgPurchase' : 'lgTalksOnly')) : null);
function appealForm(id) {
  const form = h('form', { novalidate: true }, field(t('lgAppealText'), h('textarea', { name: 'appealText', maxlength: 1000, rows: 3 }), { hint: t('lgAppealHint') }), submit(t('lgSend'), 'btn btn-secondary'));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (size(form.appealText.value) < 10) return showErrors(form, [{ name: 'appealText', message: t('lgAppealHint') }]);
    submitting(form, async () => { await api('POST', `${base()}/reviews/${id}/appeal`, { text: form.appealText.value.trim() }); setFlash(t('lgAppealSent')); route(); });
  });
  return h('details', null, h('summary', null, t('lgAppeal')), form);
}
const appealState = (a) => (a ? h('p', { class: 'hint' }, `${t(`lgAppeal_${a.status}`)}${a.reason ? `. ${a.reason}` : ''}`) : null);
/** Under my own review on a request page. */
export function ownReview(item, may, fields) {
  const v = item.review;
  const nodes = [interaction(item), v.reply ? h('p', null, h('strong', null, `${t('lgReplyText')}: `), v.reply) : null];
  if (v.hidden) nodes.push(v.hiddenReason ? h('p', { class: 'hint' }, v.hiddenReason) : null, appealState(v.appeal), may && !v.appeal ? appealForm(v.id) : null);
  else if (may) {
    const form = h('form', { novalidate: true }, fields(v), submit(t('save'), 'btn btn-secondary'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const body = form.body.value.trim();
      if (body && size(body) < 3) return showErrors(form, [{ name: 'body', message: t('reviewBodyHint') }]);
      submitting(form, async () => { await api('PUT', `${base()}/reviews/${v.id}`, { rating: Number(form.rating.value), body: body || null }); setFlash(t('lgReviewEdited')); route(); });
    });
    nodes.push(h('details', null, h('summary', null, t('lgReviewEdit')), form));
  }
  return nodes;
}
/** Under a review about my company. */
export function receivedReview(v) {
  const nodes = [h('p', null, interaction(v)), v.reply ? h('p', null, h('strong', null, `${t('lgReplyText')}: `), v.reply) : null];
  if (v.dispute) nodes.push(h('p', { class: 'hint' }, `${t('lgDispute')}: ${t(`rs_${v.dispute.status}`)}${v.dispute.reason ? `. ${v.dispute.reason}` : ''}`));
  nodes.push(appealState(v.appeal));
  if (!can('act')) return nodes;
  const form = h('form', { novalidate: true }, field(t('lgReplyText'), h('textarea', { name: 'reply', maxlength: 1000, rows: 3 }, v.reply ?? ''), { hint: t('reviewBodyHint') }), submit(t('save'), 'btn btn-secondary'));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (size(form.reply.value) < 3) return showErrors(form, [{ name: 'reply', message: t('reviewBodyHint') }]);
    submitting(form, async () => { await api('POST', `${base()}/reviews/${v.id}/reply`, { reply: form.reply.value.trim() }); setFlash(t('lgReplySaved')); route(); });
  });
  nodes.push(h('details', null, h('summary', null, t('lgReply')), form));
  if (!v.dispute) nodes.push(reportForm({ reviewId: v.id }));
  else if (v.dispute.status === 'dismissed' && !v.appeal) nodes.push(appealForm(v.id));
  return nodes;
}
export async function riskPanel() {
  if (!can('members')) return null;
  const { items } = await api('GET', `${base()}/risk`).catch(() => ({ items: null }));
  if (!items) return null;
  return section('risk-h', t('lgRisk'), h('p', null, t('lgRiskLead'), ' ', h('a', { href: '#/privacy' }, t('lgFix'))), items.length
    ? h('ul', { class: 'event-list' }, items.map((x) => h('li', null, h('span', null, `${t(`risk_${x.rule}`)}: ${t(`lgRisk_${x.status}`)}${x.decisionReason ? `. ${x.decisionReason}` : ''}`),
      h('span', { class: 'hint' }, dateTimeText(x.createdAt))))) : h('p', null, t('lgRiskNone')));
}

// ---------- Moderator: personal data requests, second looks at reviews ----------
export async function privacyQueuePage() {
  const status = new URLSearchParams(location.hash.split('?')[1] ?? '').get('status') === 'decided' ? 'decided' : 'open';
  let data;
  try {
    data = await api('GET', `/v1/moderation/privacy?status=${status}`);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 403)) throw error;
    return page(t('lgModPrivacy'), modTabs('privacy'), h('div', { class: 'notice notice-warn' }, t('lgModPrivacyDenied')), h('p', null, h('a', { class: 'btn btn-secondary', href: '#/moderator-factor' }, t('factorOpen'))));
  }
  const late = (x) => (x.overdue ? [' ', badge(t('lgOverdue'), 'badge-warn')] : null);
  const cards = data.items.map((x) => {
    const card = section(`pr-${x.id}`, `№ ${x.no}. ${t(`lgKind_${x.kind}`)}`,
      facts([t('lgMessage'), x.message], [t('lgModFrom'), [x.contact ?? '-', h('div', { class: 'hint' }, t(x.hasAccount ? 'lgModAccount' : 'lgModGuest'))]],
        [t('lgReceived'), dateTimeText(x.receivedAt)], [t('lgDue'), [dateText(x.dueAt), late(x)]],
        x.answer ? [t('lgAnswer'), x.answer] : null, x.legalBasis ? [t('lgBasis'), x.legalBasis] : null));
    if (x.status !== 'open') return card;
    const form = h('form', { novalidate: true, class: 'decision' },
      radios(t('lgModDecision'), 'decision', [['done', t('lgModDone')], ['refused', t('lgModRefuse')], ...(x.hasAccount ? [x.restricted ? ['unrestrict', t('lgModUnrestrict')] : ['restrict', t('lgModRestrict')]] : [])], 'done'),
      field(t('lgAnswer'), h('textarea', { name: 'answer', maxlength: 2000, rows: 3 }), { hint: t('lgModAnswerHint') }),
      field(t('lgBasis'), input('legalBasis', 'text', '', { maxlength: 500, autocomplete: 'off' }), { hint: t('lgModBasisHint') }), submit(t('decisionSubmit')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const decision = form.querySelector('input[name="decision"]:checked').value;
      const final = decision === 'done' || decision === 'refused';
      const errors = [];
      if (final && size(form.answer.value) < 10) errors.push({ name: 'answer', message: t('lgModAnswerHint') });
      if (decision === 'refused' && size(form.legalBasis.value) < 3) errors.push({ name: 'legalBasis', message: t('lgModBasisHint') });
      if (errors.length) return showErrors(form, errors);
      submitting(form, async () => {
        await api('POST', `/v1/moderation/privacy/${x.id}`, { decision, ...(final ? { answer: form.answer.value.trim() } : {}), ...(form.legalBasis.value.trim() ? { legalBasis: form.legalBasis.value.trim() } : {}) });
        setFlash(t('decisionSaved'));
        route();
      });
    });
    card.append(form);
    return card;
  });
  const listed = (id, title, rows) => section(id, title, rows.length ? h('ul', { class: 'event-list' }, rows) : h('p', null, t('lgModNoneShort')));
  page(t('lgModPrivacy'), modTabs('privacy'), h('p', null, t('lgModPrivacyLead')),
    h('p', { class: 'actions' }, [['open', 'lgSt_open'], ['decided', 'lgSt_done']].map(([key, label]) =>
      h('a', { class: 'btn btn-quiet', href: `#/moderation/privacy?status=${key}`, 'aria-current': key === status ? 'true' : null }, t(label)))),
    cards.length ? cards : h('p', { class: 'panel' }, t('lgModNone')),
    listed('inc-h', t('lgModIncidents'), data.incidents.map((x) => h('li', null, h('span', null, `№ ${x.no}. ${x.summary}`, late(x)), h('span', { class: 'hint' }, `${t('lgDue')}: ${dateTimeText(x.dueAt)}`)))),
    listed('hold-h', t('lgModHolds'), data.holds.map((x) => h('li', null, h('span', null, `№ ${x.no}. ${x.basis}`, late(x)), h('span', { class: 'hint' }, `${t('lgModCheck')}: ${dateText(x.checkAt)}`)))));
}
export async function reviewAppealsPage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/review-appeals'), t('lgModReviewAppeals'));
  if (!data) return;
  page(t('lgModReviewAppeals'), modTabs('review-appeals'), h('p', null, t('lgModReviewLead')), data.items.length ? data.items.map((x) => {
    const form = h('form', { novalidate: true, class: 'decision' },
      radios(t('lgModDecision'), 'decision', [['kept', t('lgModKeep')], ['changed', t(x.hidden ? 'lgModShow' : 'lgModHide')]], 'kept'),
      field(t('decisionReason'), h('textarea', { name: 'decisionReason', maxlength: 500, rows: 2 }), { hint: t('decisionReasonHint') }), submit(t('decisionSubmit')));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (size(form.decisionReason.value) < 3) return showErrors(form, [{ name: 'decisionReason', message: t('decisionReasonHint') }]);
      submitting(form, async () => {
        await api('POST', `/v1/moderation/review-appeals/${x.id}`, { changed: form.querySelector('input[name="decision"]:checked').value === 'changed', reason: form.decisionReason.value.trim() });
        setFlash(t('decisionSaved'));
        route();
      });
    });
    return section(`ra-${x.id}`, `${x.requestNo}: ${t('reviewStars', { n: x.rating })}`,
      facts([t('reviewBody'), x.body ?? '-'], x.hiddenReason ? [t('reviewHideReason'), x.hiddenReason] : null, [t(`lgModBy_${x.by}`), x.text],
        [t('lgDue'), [dateText(x.dueAt), x.overdue ? [' ', badge(t('lgOverdue'), 'badge-warn')] : null]]), form);
  }) : h('p', { class: 'panel' }, t('lgModNone')));
}
