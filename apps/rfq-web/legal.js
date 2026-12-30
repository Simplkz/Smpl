// TAP-051: the screens of Offerme_KZ_Legal_Compliance_v1.0 - documents, consents, personal data, contacts by consent,
// questions and the privacy queue. app.js and this file import each other: everything here is used only after both have
// loaded, so nothing at the top level may call app.js.
import { api, ApiError, main, state } from './app.js';
import { button, check, h, safeGet, safeSet, t } from './ui.js';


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
export function saveText(name, text) {
  const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/plain;charset=utf-8' }));
  const link = h('a', { href: url, download: name, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** The whole text before the checkbox, in a box that scrolls with the keyboard too, and a way to keep it. */
export function textBox({ kind, version, title, body }) {
  return [h('div', { class: 'consent-doc doc', tabindex: '0', role: 'region', 'aria-label': t('lgFullText', { title }) }, h('h4', null, title), legalText(body, 'h5')),
    h('p', { class: 'consent-save' }, button(t('lgSaveText'), { class: 'btn btn-quiet', onclick: () => saveText(`klick-${kind}-${version}.txt`, `${title}\n\n${body}`) }))];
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
export const submit = (label, cls = 'btn') => h('div', { class: 'actions' }, h('button', { type: 'submit', class: cls }, label));
export const section = (id, title, ...content) => h('section', { class: 'panel', 'aria-labelledby': id }, h('h2', { id }, title), content);
export const size = (text) => [...text.trim()].length;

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
