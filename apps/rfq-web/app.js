// Klick D1 (TAP-031): the critical path of a request on the real API, in Russian, Kazakh and English.
// Plain ES module, no build step, served by the API at /app (same origin, session cookie, strict CSP).
// The DOM is built with h(), never from HTML strings, so text from the API cannot become markup.
import { FIELD_LABELS, hasText, LANGS, loadLanguage, textOf } from './language.js';
import { parseItems } from './paste.js';
import { loadPlan, loadPlans, pickedPlan, planName, planNotice, planPage, planQueuePage, planSpent } from './plans.js';
import { connection, connectionBody, connectionErrors, connectPage, inCabinet, journalLine, opened, serviceError } from './service.js';
import { hasResearch } from './preparation.js';
import { approvalsPage, versionHref } from './approvals.js';
import { audience, audienceBody, audiencePanel, closedBadge, invitingPanel, isClosed, purposeNote, requestInvitePage, supplierPage, suppliersPage } from './invites.js';
import { COMPLETENESS, dealPanel, declinePanel, declinesNote, isComplete, outcomeChoices, outcomeText, paymentText, resultText, termFacts, termFields, warrantyText } from './deals.js';
import { questionBox } from './ask.js';
import { keepList, linkOf, loadLinks, preparationOf, newPurchasePage, purchasesPage, requestStep, stageWays, takeList } from './workflow.js';
import { answerFor, answerNote, betterControl, dropAnswer, feedbackPanel, loadOwnPrices, ownPrices, ownTerms, keptInvite, loadBetter } from './answers.js';
import { guestsPanel, liveGuests, loadGuests } from './guests.js';
import { leftOut, offerLines } from './compare.js';
import { decisionAside, decisionHref, decisionPage, reportHref, reportPage } from './decision.js';
import { offerFilePanel } from './offerfile.js';
import { analogFields, analogSection, pointsText, priorityFields, readAnalog } from './analogs.js';
import { autosave, categoryFinder, dropAllUnfinished, unfinished } from './unfinished.js';
import { askChat, chatButton, setupDock } from './dock.js';
import { installed, installPage, setupInstall } from './install.js';
import { dueBadge, feedCard, feedTabs, homePage, openQuick, renderSide, requestTrack, saveButton, savedPage, setupSide, showUnread, steps, withReveal, side, companyTabs, drawCrumbs } from './cabinet.js';
import {
  contactPanel, inviteForm, legalError, legalHelp, legalText, loadContact, loadLegal, loadPerson, offerConsents, ownReview, privacyPage,
  privacyQueuePage, privacyRequestPage, questionsPanel, receivedReview, renderFooter, reviewAppealsPage, riskPanel, signupConsents, strict, talksControl, talksPanel,
} from './legal.js';

export {
  seen, soon,
  announce, api, ApiError, base, button, can, categoryName, check, cityName, company, companyLetter, companyName, companySwitch, dateText, dateTimeText, errorText, field, go, h, icon,
  input, listFilters, loadReference, main, moderatorOnly, modTabs, page, radios, REPORT_CATEGORIES, reportForm, required, route, safeGet, safeSet, select, setFlash, showErrors, showItemErrors, state, submitting, t,
  act, clearErrors, FIELD_LABELS, fromMinor, keepInvite, startRequest, loadCompanies, money, named, toMinor, unitName,
};

const state = { lang: 'ru', me: null, companies: [], companyId: null, ref: null };

// ---------- Language ----------
function pickLang() {
  // The landing opens /app/?lang=kk: the choice is kept as if made here, and leaves the address.
  const url = new URL(location.href);
  const asked = url.searchParams.get('lang');
  if (asked !== null) {
    url.searchParams.delete('lang');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
    if (LANGS.includes(asked)) { safeSet('klick-lang', asked); return asked; }
  }
  const saved = safeGet('klick-lang');
  if (LANGS.includes(saved)) return saved;
  const nav = (navigator.language || '').slice(0, 2);
  return nav === 'kk' ? 'kk' : nav === 'en' ? 'en' : 'ru';
}
function safeGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
function safeSet(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } }
function t(key, vars) {
  let text = textOf(key);
  for (const [name, value] of Object.entries(vars ?? {})) text = text.replace(`{${name}}`, String(value));
  return text;
}
const named = (value) => (value && typeof value === 'object' ? value[state.lang] ?? value.ru ?? '' : value ?? '');

// ---------- DOM ----------
function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else if (key === 'value') node.value = value;
    else if (key === 'checked' || key === 'selected' || key === 'disabled') node[key] = Boolean(value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  append(node, children);
  return node;
}
function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}
const main = () => document.getElementById('main');
function announce(text) {
  const status = document.getElementById('status');
  status.textContent = '';
  setTimeout(() => { status.textContent = text; }, 50);
}
let flash = null;
function setFlash(text, kind = 'ok') { flash = { text, kind }; }

/** Renders a page: title, content, focus on the heading (WCAG 2.4.3) and the document title (2.4.2). */
function page(title, ...content) {
  const heading = h('h1', { tabindex: '-1' }, title);
  const root = main();
  document.body.classList.remove('is-login', 'is-starting');
  waiting(false);
  root.replaceChildren();
  if (flash) {
    root.append(h('div', { class: `notice notice-${flash.kind}`, role: 'status' }, flash.text));
    flash = null;
  }
  // The main actions of a page stand beside its title.
  const [first, ...rest] = content;
  const beside = first instanceof HTMLElement && first.classList.contains('actions') && first.childElementCount > 0;
  const parts = companyTabs();
  append(root, beside ? [h('div', { class: 'head' }, heading, first), parts, ...rest] : [heading, parts, ...content]);
  drawCrumbs(title);
  document.title = `${title} - Klick`;
  heading.focus({ preventScroll: true });
  scrollTo(0, 0); // a new page starts at its top
  return root;
}
/** A page that does not come at once says so (TAP-103): a pressed link must never look dead. */
let waitTimer = 0;
function waiting(on) {
  clearTimeout(waitTimer);
  const show = (yes) => { document.getElementById('waiting').hidden = !yes; if (yes) main().setAttribute('aria-busy', 'true'); else main().removeAttribute('aria-busy'); };
  if (on) waitTimer = setTimeout(show, 150, true); else show(false);
}
function head(title, action) {
  const heading = h('h1', { tabindex: '-1' }, title);
  return { node: h('div', { class: 'head' }, heading, action), heading };
}

// ---------- API ----------
class ApiError extends Error {
  constructor(status, body) { super(body?.message || `HTTP ${status}`); this.status = status; this.body = body ?? {}; }
}
/** A page that was left must not draw itself over the next one (TAP-098): what it asked for is dropped. The session, the
    company, its plan and the legal texts belong to the whole site, so they always arrive. */
let turn = 0;
const ALWAYS = /^\/v1\/(auth\/(me|person)$|companies$|companies\/[^/]+\/plan$|moderation\/access$|public\/legal$|public\/consents\?|cities$|rfq\/categories$|units$)/;
let started = false; // before the first page a refused answer only means "not signed in"
/** The same question asked twice at once (the home page and the counts of the menu) goes to the server once. */
const asking = new Map();
const one = async (path, options) => {
  let response = await fetch(path, options);
  // TAP-178: the server is busy and says when to come back; a question is asked once more, a change never is.
  if (response.status === 503 && options.method === 'GET' && response.headers.get('retry-after')) {
    await new Promise((done) => setTimeout(done, 800 + Math.random() * 1200));
    response = await fetch(path, options);
  }
  return { ok: response.ok, status: response.status, text: await response.text() };
};
/** TAP-170: on the closed site the questions of a page go in one request (apps/api/src/demo/together.ts); if that fails, one by one. */
let waitingList = null;
function withOthers(path, options) {
  if (!waitingList) {
    const list = waitingList = [];
    setTimeout(async () => {
      waitingList = null;
      for (let i = 0; i < list.length; i += 40) {
        const part = list.slice(i, i + 40);
        let answers = null;
        if (part.length > 1) {
          try {
            const response = await fetch('/demo/together', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(part.map((x) => x.path)) });
            if (response.ok) answers = await response.json();
          } catch { /* asked one by one below */ }
        }
        part.forEach((x, n) => x.done(answers?.[n] ? { ok: answers[n].status >= 200 && answers[n].status < 300, ...answers[n] } : one(x.path, x.options)));
      }
    }, 10); // a page of a separate file asks a few milliseconds after the menu
  }
  return new Promise((done) => waitingList.push({ path, options, done }));
}
export async function ask(method, path, options) {
  const send = () => (method === 'GET' && path.startsWith('/v1/') && document.body.hasAttribute('data-trial') ? withOthers(path, options) : one(path, options));
  if (method !== 'GET') { asking.clear(); try { return await send(); } finally { asking.clear(); } }
  const known = asking.get(path);
  if (known) return known;
  const answer = send().finally(() => { if (asking.get(path) === answer) asking.delete(path); });
  asking.set(path, answer);
  return answer;
}
const never = new Promise(() => {});
async function api(method, path, body, headers = {}) {
  const asked = turn;
  const left = () => method === 'GET' && asked !== turn && !ALWAYS.test(path);
  if (body === undefined && method !== 'GET') body = {};
  let response;
  try {
    response = await ask(method, path, {
      method, credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(body === undefined || body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : body instanceof Blob || body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch {
    if (left()) return never;
    throw new ApiError(0, { message: 'network' });
  }
  const { text } = response;
  let data;
  try { data = text ? JSON.parse(text) : undefined; } catch { data = undefined; }
  if (!response.ok) {
    if (response.status === 401 && started && !path.startsWith('/v1/auth/')) {
      state.me = null;
      setFlash(t('errSession'), 'warn');
      go('#/login');
    }
    if (left()) return never;
    throw new ApiError(response.status, data);
  }
  return left() ? never : data;
}
function errorText(error) {
  if (!(error instanceof ApiError)) return t('errServer');
  const about = serviceError(error);
  if (about) return about;
  const { status, body } = error;
  if (status === 0) return t('errNetwork');
  const legal = legalError(error);
  if (legal) return t(legal);
  if (status === 400 && body.field === 'contact') return t('errContact');
  if (status === 400 && body.field === 'body') return body.reason === 'contacts' ? t('reviewNoContacts') : t('reviewBodyHint');
  if (status === 400) return t('errField');
  if (status === 401) return t('errSession');
    if (status === 403 && body?.reauth) return t('errReauth');
  if (status === 403) return /blocked/i.test(body.message ?? '') ? t('errBlocked') : t('errForbidden');
  if (status === 404) return t('errNotFound');
  if (status === 409 && /left on the line/.test(body?.message ?? '')) return t('errAllocLeft');
  if (status === 409 && /supplier offered/.test(body?.message ?? '')) return t('errAllocOffered');
  if (status === 409 && /already recorded/.test(body?.message ?? '')) return t('errPlanPaid');
  if (status === 409 && /changed by a colleague/.test(body?.message ?? '')) return t('rsConflict');
  if (status === 409) return t('errState');
  if (status === 429 && /^intelligence_/.test(body?.quota ?? '')) return t('rsLimit');
  if (status === 429) return t(body?.quota === 'plan' ? 'errPlan' : 'errRate');
  return t('errServer');
}

// ---------- Form helpers ----------
let uid = 0;
function field(label, input, { hint, optional } = {}) {
  const id = input.id || `f${++uid}`;
  input.id = id;
  const hintId = hint ? `${id}-hint` : null;
  if (hintId) input.setAttribute('aria-describedby', hintId);
  return h('div', { class: 'field', 'data-field': input.name },
    h('label', { for: id }, label, optional ? h('span', { class: 'hint' }, ` (${t('optional')})`) : null),
    hint ? h('span', { class: 'hint', id: hintId }, hint) : null,
    input);
}
function check(label, input) {
  input.type = 'checkbox';
  input.id = input.id || `f${++uid}`;
  return h('div', { class: 'check', 'data-field': input.name }, input, h('label', { for: input.id }, label));
}
function radios(legend, name, options, value) {
  return h('fieldset', { 'data-field': name },
    h('legend', null, legend),
    options.map(([code, label]) => check(label, h('input', { name, value: code, checked: code === value }))).map((node) => {
      node.querySelector('input').type = 'radio';
      return node;
    }));
}
function select(name, options, value, { required, placeholder } = {}) {
  return h('select', { name, required },
    placeholder ? h('option', { value: '' }, placeholder) : null,
    options.map(([code, label]) => h('option', { value: code, selected: code === value }, label)));
}
/**
 * Where (TAP-087): a field that opens a list. Aktobe Region first, then the cities of republican significance, then the
 * other regions; a region unfolds to its cities. The choice is a radio of the form, so form.<name>.value works as usual.
 * With `any` the whole country and a whole region can be chosen too (a filter).
 */
function cityPicker(name, value, { any = false, hint } = {}) {
  const { regions, cities } = state.ref;
  const id = `f${++uid}`;
  const plain = (text) => text.toLowerCase().replaceAll('ё', 'е').replaceAll('-', ' ').trim();
  const option = (code, label, names) => {
    const node = check(label, h('input', { name, value: code, checked: code === value }));
    node.querySelector('input').type = 'radio';
    node.querySelector('input').setAttribute('value', code); // h() leaves an empty value out, and the browser would read "on"
    node.dataset.words = plain(names);
    return node;
  };
  const all = (x) => Object.values(x.name).join(' ');
  const inside = (code) => cities.filter((c) => (c.regionCode ?? null) === code);
  const group = (r) => h('details', { class: 'city-region', open: value === r.code || regionOf(value) === r.code }, h('summary', null, named(r.name)),
    any ? option(r.code, t('wholeRegion'), all(r)) : null, inside(r.code).map((c) => option(c.code, named(c.name), `${all(c)} ${all(r)}`)));
  const none = h('p', { class: 'hint', role: 'status' });
  const list = h('div', { class: 'city-list', role: 'radiogroup', 'aria-label': t('city') },
    any ? option('', t('allCities'), '') : null, regions.slice(0, 1).map(group), inside(null).map((c) => option(c.code, named(c.name), all(c))), regions.slice(1).map(group));
  const search = h('input', { type: 'search', maxlength: '60', autocomplete: 'off', placeholder: t('citySearch'), 'aria-label': t('citySearch') });
  const chosen = h('b', { id: `${id}-value` });
  const summary = h('summary', { id, 'aria-labelledby': `${id}-label ${id}-value`, 'aria-describedby': hint ? `${id}-hint` : null }, chosen);
  const picker = h('details', { class: 'city-pick' }, summary, h('div', { class: 'city-drop' }, search, none, list));
  const show = () => { const code = list.querySelector('input:checked')?.value ?? ''; chosen.textContent = code ? placeName(code) : t('allCities'); };
  const close = () => { picker.open = false; summary.focus(); };
  const starts = [...list.querySelectorAll('details')].map((node) => [node, node.open]);
  search.addEventListener('input', () => {
    const word = plain(search.value);
    let found = 0;
    for (const node of list.querySelectorAll('.check')) {
      node.hidden = Boolean(word) && !` ${node.dataset.words}`.includes(` ${word}`);
      if (!node.hidden) found += 1;
    }
    for (const [node, open] of starts) {
      node.hidden = !node.querySelector('.check:not([hidden])');
      node.open = word ? !node.hidden : open;
    }
    none.textContent = found ? '' : t('cityNone');
  });
  // Enter in the search must not send the form; a choice by mouse or finger closes the list, the arrow keys do not.
  search.addEventListener('keydown', (event) => { if (event.key === 'Enter') event.preventDefault(); });
  picker.addEventListener('keydown', (event) => { if (event.key === 'Escape' && picker.open) { event.stopPropagation(); close(); } });
  list.addEventListener('change', show);
  list.addEventListener('click', (event) => { if (event.detail > 0 && event.target.closest('.check')) setTimeout(() => { show(); close(); }); });
  picker.addEventListener('focusout', (event) => { if (event.relatedTarget && !picker.contains(event.relatedTarget)) picker.open = false; });
  const outside = (event) => {
    if (!picker.isConnected) document.removeEventListener('pointerdown', outside);
    else if (!picker.contains(event.target)) picker.open = false;
  };
  picker.addEventListener('toggle', () => { document.removeEventListener('pointerdown', outside); if (picker.open) document.addEventListener('pointerdown', outside); });
  show();
  return h('div', { class: 'field', 'data-field': name }, h('span', { class: 'label', id: `${id}-label` }, t('city')),
    hint ? h('span', { class: 'hint', id: `${id}-hint` }, hint) : null, picker);
}
function input(name, type = 'text', value = '', extra = {}) {
  return h('input', { name, type, value: value ?? '', ...extra });
}
function button(label, attrs = {}) {
  return h('button', { type: 'button', class: 'btn', ...attrs }, label);
}

/** Clears and shows errors: a summary with links (3.3.1, 3.3.3) and messages tied to the fields (aria-describedby). */
function clearErrors(form) {
  form.querySelector('.error-summary')?.remove();
  for (const node of form.querySelectorAll('.error-text')) node.remove();
  for (const node of form.querySelectorAll('[aria-invalid]')) {
    node.removeAttribute('aria-invalid');
    const describedBy = (node.getAttribute('aria-describedby') || '').split(' ').filter((id) => !id.endsWith('-err')).join(' ');
    if (describedBy) node.setAttribute('aria-describedby', describedBy); else node.removeAttribute('aria-describedby');
  }
}
function showErrors(form, errors) {
  clearErrors(form);
  const list = h('ul');
  for (const { name, message } of errors) {
    const holder = name ? form.querySelector(`[data-field="${CSS.escape(name)}"]`) : null;
    const control = holder?.matches('input, select, textarea') ? holder : holder?.querySelector('input, select, textarea');
    const label = name ? t(FIELD_LABELS[name] ?? name) : '';
    const text = label ? `${label}: ${message}` : message;
    if (control) {
      const errorId = `${control.id}-err`;
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute('aria-describedby', `${control.getAttribute('aria-describedby') ?? ''} ${errorId}`.trim());
      const target = holder.tagName === 'FIELDSET' ? holder.querySelector('legend') : holder.querySelector('label');
      (target ?? holder).after(h('span', { class: 'error-text', id: errorId }, message));
      list.append(h('li', null, h('a', { href: `#${control.id}`, onclick: (event) => { event.preventDefault(); control.focus(); } }, text)));
    } else {
      list.append(h('li', null, text));
    }
  }
  const summary = h('div', { class: 'error-summary', role: 'alert', tabindex: '-1' }, h('h2', null, t('errorsTitle')), list);
  form.prepend(summary);
  unfold(form);
  summary.focus();
}
/** A mistake is never left inside a folded part. */
function unfold(form) {
  for (const part of form.querySelectorAll('details.more-fields')) if (part.querySelector('[aria-invalid="true"]')) part.open = true;
}
function apiErrors(form, error) {
  const name = error instanceof ApiError && error.status === 400 ? error.body.field : null;
  showErrors(form, [{ name: name !== 'contact' && FIELD_LABELS[name] ? name : null, message: errorText(error) }]);
  const help = legalHelp(error);
  if (help) form.querySelector('.error-summary ul').append(h('li', null, help));
}
function required(form, names) {
  const errors = [];
  for (const name of names) {
    const control = form.elements.namedItem(name);
    if (control && !String(control.value).trim()) errors.push({ name, message: t('errRequired') });
  }
  return errors;
}
// One sending at a time: a second click, Enter or submit while the form is busy does nothing. After a success the page
// is usually drawn again, so the form stays locked a little longer: a click in between cannot send it twice.
/** hold: how long the form rests after success; a form that stays on the page (a search) rests not at all. */
async function submitting(form, work, hold = 1500) {
  if (form.dataset.busy) return;
  form.dataset.busy = 'true';
  const buttons = [...form.querySelectorAll('button')];
  buttons.forEach((b) => { b.disabled = true; });
  form.setAttribute('aria-busy', 'true');
  const release = () => {
    delete form.dataset.busy;
    buttons.forEach((b) => { b.disabled = false; });
    form.removeAttribute('aria-busy');
  };
  try {
    await work();
    if (hold) setTimeout(release, hold); else release();
  } catch (error) {
    release();
    if (!(error instanceof ApiError && error.status === 401)) apiErrors(form, error);
  }
}

// ---------- Legal texts ----------
// They come from the API: only approved texts, by version. While no release is published the list is empty.
async function loadTexts() {
  const lang = state.lang;
  const items = await api('GET', `/v1/public/consents?lang=${lang}`).then((x) => x.items, () => null);
  if (items && lang === state.lang) {
    state.texts = items;
    renderFooter();
  }
}
async function docPage(kind, version) {
  const doc = await api('GET', `/v1/public/consents/${kind}?lang=${state.lang}${version ? `&version=${encodeURIComponent(version)}` : ''}`);
  page(doc.title,
    h('p', { class: 'hint' }, t('docVersion', { version: doc.version, date: dateText(doc.registeredAt) })),
    doc.current ? null : h('p', { class: 'notice' }, t('docOld')),
    state.lang === 'en' && doc.lang !== 'en' ? h('p', { class: 'hint' }, t('lgOnlyRu')) : null,
    h('div', { class: 'panel doc', lang: doc.lang }, legalText(doc.body)));
}

// ---------- Formatting ----------
// Money and dates are formatted here, not with Intl locales: browsers often lack Kazakh month names and the tenge
// pattern for kk. Amounts: "275 525,50 ₸" (ru, kk) and "275,525.50 ₸" (en). Dates in Aktobe time.
const companyName = (c) => (/^(ТОО|ИП|ЖШС|ЖК|TOO|LLP|IP)[\s«"]/i.test(c.legalName ?? '') ? c.legalName
  : [t(c.businessType === 'IP' ? 'btIP' : 'btTOO'), c.legalName].filter(Boolean).join(' '));
// The letter in the round sign: of the name itself, not of its legal form.
const companyLetter = (name) => (name.replace(/^(ТОО|ИП|ЖШС|ЖК|TOO|LLP|IP)(?=[\s«"])/i, '').match(/[\p{L}\d]/u)?.[0] ?? name.trim().charAt(0)).toUpperCase();
function money(minor) {
  if (minor === null || minor === undefined) return '-';
  const value = BigInt(minor);
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  const group = state.lang === 'en' ? ',' : ' ';
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, group);
  const cents = abs % 100n;
  return `${sign}${whole}${cents ? (state.lang === 'en' ? '.' : ',') + cents.toString().padStart(2, '0') : ''} ₸`;
}
const MONTHS = {
  ru: ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'],
  kk: ['қаңтар', 'ақпан', 'наурыз', 'сәуір', 'мамыр', 'маусым', 'шілде', 'тамыз', 'қыркүйек', 'қазан', 'қараша', 'желтоқсан'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};
function aktobeParts(value) {
  const at = new Date(new Date(value.length === 10 ? `${value}T12:00:00+05:00` : value).getTime() + 5 * 3600_000);
  return { y: at.getUTCFullYear(), m: at.getUTCMonth(), d: at.getUTCDate(), time: at.toISOString().slice(11, 16) };
}
function dayText({ y, m, d }, withYear) {
  const month = MONTHS[state.lang][m];
  if (state.lang === 'kk') return withYear ? `${y} жылғы ${d} ${month}` : `${d} ${month}`;
  if (state.lang === 'en') return withYear ? `${d} ${month} ${y}` : `${d} ${month}`;
  return withYear ? `${d} ${month} ${y} г.` : `${d} ${month}`;
}
const dateText = (value) => (value ? dayText(aktobeParts(value), true) : '-');
const dateTimeText = (value) => (value ? `${dayText(aktobeParts(value), true)}, ${aktobeParts(value).time}` : '-');
function toMinor(text) {
  const clean = String(text ?? '').replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, part = ''] = clean.split('.');
  return (BigInt(whole) * 100n + BigInt((part + '00').slice(0, 2))).toString();
}
const fromMinor = (minor) => (minor === null || minor === undefined ? '' : (Number(minor) / 100).toString());
/** datetime-local in Aktobe time (UTC+5, no daylight saving) to ISO and back. */
const aktobeIso = (local) => (local ? `${local}:00+05:00` : '');
const aktobeLocal = (iso) => (iso ? new Date(new Date(iso).getTime() + 5 * 3600_000).toISOString().slice(0, 16) : '');
const aktobeToday = (days = 0) => new Date(Date.now() + 5 * 3600_000 + days * 86400_000).toISOString().slice(0, 10);
const statusBadge = (status) => h('span', { class: `badge ${status === 'open' ? 'badge-ok' : status === 'pending_moderation' || status === 'draft' ? 'badge-warn' : ''}` }, t(`st_${status}`));
const unitName = (code) => named(state.ref?.units.find((u) => u.code === code)?.name) || code;
const categoryName = (code) => named(state.ref?.categories.find((c) => c.code === code)?.name) || code;
const cityName = (code) => named(state.ref?.cities.find((c) => c.code === code)?.name) || code;
const regionOf = (code) => state.ref?.cities.find((c) => c.code === code)?.regionCode ?? null;
/** "Alga, Aktobe Region"; a city of republican significance and a whole region stand alone. */
const placeName = (code) => {
  const region = state.ref?.regions.find((r) => r.code === (regionOf(code) ?? code));
  return region?.code === code ? named(region.name) : [cityName(code), region && named(region.name)].filter(Boolean).join(', ');
};

// ---------- Session, company, reference data ----------
/** `inside`: a session is expected, so what belongs to it is asked for together with it, not after it. */
async function loadSession(asked = api('GET', '/v1/auth/me'), inside = true, companies = null) {
  const ahead = inside ? { companies: companies ?? api('GET', '/v1/companies'), access: api('GET', '/v1/moderation/access'), person: strict() ? api('GET', '/v1/auth/person') : undefined } : {};
  for (const answer of Object.values(ahead)) answer?.catch(() => {}); // read below, if there is a session
  try {
    state.me = (await asked).user;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) state.me = null; else throw error;
  }
  if (state.me) await Promise.all([loadCompanies(ahead.companies), loadAccess(ahead.access), loadPerson(ahead.person)]);
}
async function loadCompanies(asked = api('GET', '/v1/companies')) {
  const found = await asked;
  state.companies = found.items ?? [];
  const saved = safeGet('klick-company');
  state.companyId = state.companies.find((c) => c.id === saved)?.id ?? state.companies[0]?.id ?? null;
  loadPlans(found.plans);
  state.research = Boolean(found.research);
  state.invites = Boolean(found.invites);
  state.deals = Boolean(found.deals);
}
/** Cities, categories and units: asked for once, at the start of the site; whoever needs them waits for the same answer. */
let reference = null;
function loadReference() {
  reference ??= Promise.all([api('GET', '/v1/cities'), api('GET', '/v1/rfq/categories'), api('GET', '/v1/units')]).then(([cities, categories, units]) => {
    state.ref = { cities: cities.items, regions: cities.regions ?? [], categories: categories.items, units: units.items };
    return state.ref;
  }).catch((error) => { reference = null; throw error; });
  return reference;
}
/** The company with what it does in the price requests and the person's role there. */
const company = () => {
  const c = state.companies.find((x) => x.id === state.companyId);
  if (!c) return null;
  const mine = c.services?.rfq;
  const on = mine?.status === 'active' && mine.role;
  return { ...c, isBuyer: Boolean(on && mine.isBuyer), isSupplier: Boolean(on && mine.isSupplier), serviceRole: on ? mine.role : null };
};
const base = () => `/v1/companies/${state.companyId}`;
// M5: what the member's role allows (the API checks it again: rfq_role_allows, migration 064). 'member' is the role
// of members added before roles existed: it buys and sells. 'members' is about the company, the rest about the price requests.
const ROLE_RIGHTS = {
  read: ['admin', 'procurement', 'sales', 'viewer', 'member'], act: ['admin', 'procurement', 'sales', 'member'],
  buy: ['admin', 'procurement', 'member'], sell: ['admin', 'sales', 'member'], admin: ['admin'], members: ['owner', 'admin'],
};
const can = (right, c = company()) => Boolean(c && ROLE_RIGHTS[right].includes(right === 'members' ? c.role : c.serviceRole));

function renderNav(route) {
  renderAccount();
  renderSide(route); // Sign-in and sign-up are in the account menu (TAP-037), the sections in the side menu (TAP-055).
  const create = document.getElementById('top-create');
  // The main action of the open cabinet: a purchase for the buyer, the open requests for the supplier.
  const selling = state.me && side() === 'supplier', buying = state.me && side() === 'buyer' && can('buy');
  create.hidden = !(selling || buying);
  create.setAttribute('href', selling ? '#/public' : '#/new');
  create.replaceChildren(icon(selling ? 'search' : 'plus'), h('span', null, t(selling ? 'navPublic' : 'topCreate')));
  if (state.me && opened()) refreshUnread();
}
/** The unread count in the menu (D3). It is a hint only, so a failure leaves the plain link. */
async function refreshUnread(known) {
  let unread = known;
  if (unread === undefined) {
    try { unread = (await api('GET', '/v1/rfq/notifications')).unread; } catch { return; }
  }
  showUnread(unread);
}
// ---------- Catalog drop-down (TAP-035) ----------
// The header button opens every category of requests: groups on the left, the sections of the chosen group on the
// right (on a phone one after the other). A link opens the public feed filtered by that category. Disclosure pattern:
// Escape, a click outside, a link or a new page closes it and nothing else on the page changes.
const catalog = { group: null, timer: 0 };
const catalogToggle = () => document.getElementById('catalog-toggle');
const catalogPanel = () => document.getElementById('catalog');
const wideCatalog = () => matchMedia('(min-width: 720px)').matches;
const catalogHref = (code) => `#/public?category=${encodeURIComponent(code)}`;
function closeCatalog(focusToggle = false) {
  const panel = catalogPanel();
  if (panel.hidden) return;
  clearTimeout(catalog.timer);
  panel.hidden = true;
  catalogToggle().setAttribute('aria-expanded', 'false');
  if (focusToggle) catalogToggle().focus();
}
async function openCatalog() {
  const panel = catalogPanel();
  catalogToggle().setAttribute('aria-expanded', 'true');
  // Each opening renders afresh: the old search field never shows and never swallows what is typed into it.
  panel.replaceChildren();
  panel.hidden = false;
  try {
    await loadReference();
  } catch {
    panel.replaceChildren(h('div', { class: 'wrap catalog-inner' }, h('h2', { id: 'catalog-title' }, t('catalogTitle')), h('p', null, t('catalogLoadError'))));
    return;
  }
  if (panel.hidden) return;
  renderCatalog();
  document.getElementById('catalog-search').focus();
}
function renderCatalog() {
  const search = h('input', { type: 'search', id: 'catalog-search', autocomplete: 'off', placeholder: t('catalogSearchHint') });
  const body = h('div', { class: 'catalog-body', 'data-step': 'groups' });
  search.addEventListener('input', () => fillCatalog(body, search.value));
  catalogPanel().replaceChildren(h('div', { class: 'wrap catalog-inner' },
    h('div', { class: 'catalog-head' },
      h('h2', { id: 'catalog-title' }, t('catalogTitle')),
      h('div', { class: 'catalog-search' }, h('label', { class: 'sr-only', for: 'catalog-search' }, t('catalogSearch')), search),
      h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => closeCatalog(true) }, t('catalogClose'))),
    body));
  fillCatalog(body, '');
}
function fillCatalog(body, text) {
  const categories = state.ref.categories;
  const groups = categories.filter((c) => !c.parentCode);
  const query = text.trim().toLocaleLowerCase();
  if (query) {
    // Search across groups and sections in the chosen language; a section shows its group to tell twins apart.
    const found = categories.filter((c) => named(c.name).toLocaleLowerCase().includes(query)).slice(0, 60);
    body.dataset.step = 'found';
    body.replaceChildren(found.length
      ? h('ul', { class: 'catalog-found' }, found.map((c) => h('li', null,
        h('a', { href: catalogHref(c.code) }, named(c.name)),
        c.parentCode ? h('span', { class: 'muted' }, ` - ${categoryName(c.parentCode)}`) : null)))
      : h('p', null, t('catalogNone'), ' ', h('a', { href: '#/public' }, t('toPublic'))));
    announce(found.length ? t('catalogFound', { n: found.length }) : t('catalogNone'));
    return;
  }
  if (!groups.some((g) => g.code === catalog.group)) catalog.group = groups[0]?.code ?? null;
  body.dataset.step = 'groups';
  const list = h('ul', { class: 'catalog-groups' }, groups.map((g) => h('li', null,
    h('button', {
      type: 'button', class: 'catalog-group', 'data-code': g.code, 'aria-controls': 'catalog-leaves',
      'aria-current': g.code === catalog.group ? 'true' : null,
      onclick: () => pickGroup(body, g.code, true),
      onmouseenter: () => {
        // A short pause, so that a pointer crossing the list on its way to a section does not switch the group.
        if (!wideCatalog()) return;
        clearTimeout(catalog.timer);
        catalog.timer = setTimeout(() => pickGroup(body, g.code, false), 150);
      },
      onmouseleave: () => clearTimeout(catalog.timer),
    }, h('span', null, named(g.name)), h('span', { class: 'catalog-arrow', 'aria-hidden': 'true' }, '›')))));
  // Up and down arrows move through the groups and show their sections; Enter opens the sections.
  list.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const buttons = [...list.querySelectorAll('.catalog-group')];
    const at = buttons.indexOf(document.activeElement);
    if (at < 0) return;
    event.preventDefault();
    const next = buttons[(at + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length];
    next.focus();
    if (wideCatalog()) pickGroup(body, next.dataset.code, false);
  });
  body.replaceChildren(list, catalogLeaves(body));
}
function catalogLeaves(body) {
  const group = state.ref.categories.find((c) => c.code === catalog.group);
  if (!group) return h('section', { id: 'catalog-leaves', class: 'catalog-leaves' });
  const leaves = state.ref.categories.filter((c) => c.parentCode === group.code);
  return h('section', { id: 'catalog-leaves', class: 'catalog-leaves', 'aria-labelledby': 'catalog-group-title' },
    h('button', {
      type: 'button', class: 'btn btn-quiet catalog-back',
      onclick: () => {
        body.dataset.step = 'groups';
        body.querySelector(`.catalog-group[data-code="${CSS.escape(group.code)}"]`)?.focus();
      },
    }, h('span', { 'aria-hidden': 'true' }, '‹'), t('catalogBack')),
    h('h3', { id: 'catalog-group-title', tabindex: '-1' }, named(group.name)),
    h('p', null, h('a', { class: 'catalog-all', href: catalogHref(group.code) }, t('catalogAll'))),
    leaves.length ? h('ul', { class: 'catalog-leaf-list' }, leaves.map((leaf) => h('li', null, h('a', { href: catalogHref(leaf.code) }, named(leaf.name))))) : null);
}
function pickGroup(body, code, enter) {
  catalog.group = code;
  for (const button of body.querySelectorAll('.catalog-group')) {
    if (button.dataset.code === code) button.setAttribute('aria-current', 'true'); else button.removeAttribute('aria-current');
  }
  body.querySelector('#catalog-leaves').replaceWith(catalogLeaves(body));
  if (enter) {
    body.dataset.step = 'leaves';
    body.querySelector('#catalog-group-title').focus();
  }
}
function setupCatalog() {
  catalogToggle().addEventListener('click', () => (catalogPanel().hidden ? openCatalog() : closeCatalog()));
  catalogPanel().addEventListener('click', (event) => {
    // A link to the page already shown does not change the address, so the panel closes here too.
    if (event.target.closest('a')) closeCatalog();
  });
  document.addEventListener('click', (event) => {
    if (!catalogPanel().hidden && !catalogPanel().contains(event.target) && !catalogToggle().contains(event.target)) closeCatalog();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !catalogPanel().hidden) closeCatalog(true);
  });
}

function companySwitch() {
  if (state.companies.length < 2) return null;
  const control = select('company', state.companies.map((c) => [c.id, c.commercialName || c.legalName]), state.companyId);
  control.id = 'company-switch';
  control.addEventListener('change', () => { state.companyId = control.value; safeSet('klick-company', control.value); if (inCabinet(location.hash.slice(1).split('?')[0]) && !opened()) go(home()); else route(); });
  return h('div', { class: 'company-switch' }, h('label', { for: 'company-switch' }, t('companySwitch')), control);
}

// ---------- Account menu (TAP-037) ----------
// One drop-down in the header, as in the mock-ups: sign-in and sign-up for a guest; the company, a new request
// and sign-out for a member. The language has its own drop-down beside it (TAP-040); there is one light theme.
// Escape, a click outside or moving focus out of a drop-down closes it.
let accOpen = false;
let langOpen = false;
const ICONS = {
  phone: 'M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3Zm3 15h2',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0',
  chevron: 'm6 9 6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  tag: 'M4 4h8l8.5 8.5-8 8L4 12V4Zm4 4h.01',
  briefcase: 'M4 8h16v11H4zM9 8V5h6v3M4 13h16',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-9-9h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3Z',
  back: 'M19 12H5m6 6-6-6 6-6',
  cog: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0-12v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.2 2.2m8.4 8.4 2.2 2.2M5.6 18.4l2.2-2.2m8.4-8.4 2.2-2.2',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm9 16-4.35-4.35',
  shield: 'M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6l-7-3Z',
  lock: 'M6 11h12v10H6V11Zm3 0V8a3 3 0 0 1 6 0v3',
  home: 'M4 11 12 4l8 7v9h-5v-6H9v6H4z',
  bell: 'M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15L6 17Zm4 4h4',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  bookmark: 'M7 4h10v16l-5-4-5 4V4Z',
  send: 'M20 4 10 14M20 4l-6 16-4-6-6-4 16-6Z',
  star: 'm12 4 2.4 5 5.6.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.6-.8L12 4Z',
  menu: 'M4 7h16M4 12h16M4 17h16',
  check: 'm5 12 5 5 9-10',
  exit: 'M14 4h5v16h-5M4 12h11m-4-4 4 4-4 4',
  sliders: 'M4 7h9m4 0h3M4 17h3m4 0h9M15 5v4M9 15v4',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Zm9.5 2.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  go: 'M5 12h14m-6-6 6 6-6 6',
  chat: 'M4 5h16v11H9l-5 4V5Zm4 4h8M8 12h5',
  spark: 'm12 3 2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3Z',
  chart: 'M4 20h16M7 16v-5M12 16V5M17 16V9',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-14v5l3.5 2',
  swap: 'M4 8h15l-4-4M20 16H5l4 4',
  close: 'm6 6 12 12M18 6 6 18',
  layers: 'M12 3 2 8l10 5 10-5-10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5',
  bolt: 'M13 3 4 14h7l-1 7 9-11h-7l1-7Z',
  pin: 'M7 3h10M9 3v4l-3 4h12l-3-4V3M12 11v10',
  truck: 'M3 6h11v10H3V6Zm11 4h4l3 3v3h-7v-6ZM7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm11 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  screen: 'M3 4h18v12H3V4Zm6 16h6m-3-4v4',
  printer: 'M7 8V3h10v5M5 8h14a2 2 0 0 1 2 2v6h-4v4H7v-4H3v-6a2 2 0 0 1 2-2Zm2 8h10',
  drop: 'M12 3s6.5 7 6.5 11.5a6.5 6.5 0 0 1-13 0C5.5 10 12 3 12 3Z',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 9a6 6 0 0 1 12 0m1-9a3 3 0 1 0 0-6m2 15a5 5 0 0 0-3-4.6',
};
function icon(name, extra) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', extra ? `icon ${extra}` : 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}
const accountBox = () => document.getElementById('account');
function setAccOpen(open, focusToggle) {
  accOpen = open;
  const panel = document.getElementById('acc-panel');
  const toggle = document.getElementById('acc-toggle');
  if (!panel || !toggle) return;
  panel.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  if (!open && focusToggle) toggle.focus();
}
function renderAccount() {
  const c = state.me ? company() : null;
  const name = c ? c.commercialName || c.legalName : '';
  const letter = companyLetter(name || state.me?.email || '?');
  const toggle = h('button', {
    type: 'button', id: 'acc-toggle', class: state.me ? 'acc-toggle is-user' : 'acc-toggle', 'aria-expanded': String(accOpen),
    'aria-controls': 'acc-panel', 'aria-label': state.me ? t('accMenu') : `${t('navLogin')}, ${t('accMenu')}`, onclick: () => { if (langOpen) setLangOpen(false); setAccOpen(!accOpen); },
  }, state.me ? h('span', { class: 'acc-avatar', 'aria-hidden': 'true' }, letter) : [icon('user'), h('span', { class: 'acc-label' }, t('navLogin'))],
  icon('chevron', 'acc-chevron'));

  const top = state.me
    ? h('div', { class: 'acc-top acc-who' },
      h('span', { class: 'acc-avatar acc-avatar-lg', 'aria-hidden': 'true' }, letter),
      h('span', { class: 'acc-who-text' }, h('b', null, name || state.me.email), name ? h('span', null, state.me.email) : null))
    : h('div', { class: 'acc-top' },
      h('p', { class: 'acc-title' }, t('accGuestTitle')),
      h('p', { class: 'acc-sub' }, t('accGuestSub')),
      h('div', { class: 'acc-auth' }, h('a', { class: 'btn', href: '#/login' }, t('navLogin')), h('a', { class: 'btn btn-secondary', href: '#/signup' }, t('navSignup'))));
  const item = (href, iconName, text) => h('li', null, h('a', { href }, icon(iconName), text));
  const mod = state.me && state.access?.mfa;
  const links = c || mod ? h('ul', { class: 'acc-list' },
    c?.isBuyer && can('buy', c) ? item('#/new', 'plus', t('topCreate')) : null,
    c ? item('#/company', 'briefcase', t('navCompany')) : null,
    c ? item('#/team', 'users', t('navTeam')) : null,
    mod ? item(state.access.mfa === 'verified' ? '#/moderation' : '#/moderator-factor', 'shield', t('navModeration')) : null) : null;
  const phone = installed() ? null : item('#/install', 'phone', t('inMenu'));
  const out = state.me ? h('ul', { class: 'acc-list' }, item('#/privacy', 'user', t('lgTitle')), item('#/security', 'lock', t('navSecurity')), phone, h('li', null,
    h('button', { type: 'button', onclick: () => signOut() }, icon('exit'), t('logout')))) : phone ? h('ul', { class: 'acc-list' }, phone) : null;
  const panel = h('div', { id: 'acc-panel', class: 'acc-panel', role: 'region', 'aria-label': t('accMenu'), tabindex: '-1', hidden: !accOpen },
    top, links, out);
  accountBox().replaceChildren(toggle, panel);
}
// The language drop-down in the header (TAP-040): the short code on the button, the language's own name in the list.
const LANG_NAMES = { ru: ['RU', 'Русский'], kk: ['KZ', 'Қазақша'], en: ['EN', 'English'] };
const langBox = () => document.getElementById('lang-picker');
function setLangOpen(open, focusToggle) {
  langOpen = open;
  const list = document.getElementById('lang-list');
  const toggle = document.getElementById('lang-toggle');
  list.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  if (!open && focusToggle) toggle.focus();
}
function renderLangPicker() {
  const [code, name] = LANG_NAMES[state.lang];
  const toggle = h('button', { type: 'button', id: 'lang-toggle', class: 'lang-toggle', 'aria-expanded': String(langOpen), 'aria-controls': 'lang-list',
    // The visible code starts the name, so voice control finds the button by what it shows (WCAG 2.5.3).
    'aria-label': `${code}, ${t('language')}: ${name}`, onclick: () => { setAccOpen(false); setLangOpen(!langOpen); } },
  icon('globe'), h('span', null, code), icon('chevron', 'acc-chevron'));
  const list = h('ul', { id: 'lang-list', class: 'lang-list', 'aria-label': t('language'), hidden: !langOpen }, LANGS.map((lang) => h('li', null,
    h('button', { type: 'button', lang, 'aria-pressed': String(lang === state.lang), onclick: () => setLang(lang) },
      h('span', { class: 'lang-code', 'aria-hidden': 'true' }, LANG_NAMES[lang][0]), LANG_NAMES[lang][1]))));
  langBox().replaceChildren(toggle, list);
}
// The request search in the header (TAP-039, before in the account menu, TAP-037): words go to the public feed,
// which looks for them in titles and line names. The field shows the words of the feed that is open.
function findHash(words) {
  // Guests do not see titles (TAP-051), so words cannot search them: a number opens its request, a word its category.
  if (strict() && words) {
    const number = /^om-\d{4}-\d{6}$/i.exec(words);
    const found = (state.ref?.categories ?? []).find((c) => named(c.name).toLocaleLowerCase().includes(words.toLocaleLowerCase()));
    return number ? `#/public/${words.toUpperCase()}` : found ? `#/public?category=${found.code}` : '#/public';
  }
  return words ? `#/public?q=${encodeURIComponent(words)}` : '#/public';
}
function setupFind() {
  const form = document.getElementById('top-find');
  const input = document.getElementById('top-find-q');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const words = input.value.trim();
    closeCatalog();
    go(findHash(words));
  });
}
function syncFind() {
  const [path, query = ''] = location.hash.slice(1).split('?');
  const input = document.getElementById('top-find-q');
  if (document.activeElement !== input) input.value = path === '/public' ? new URLSearchParams(query).get('q') ?? '' : '';
}
let wantedLang = null;
async function setLang(code) {
  wantedLang = code;
  let use;
  try { use = await loadLanguage(code); } catch { announce(t('errServer')); return; } // no connection: the page stays in its language
  if (wantedLang !== code) return; // another one was pressed meanwhile
  use();
  state.lang = code;
  safeSet('klick-lang', state.lang);
  applyLang();
  if (!catalogPanel().hidden && state.ref) renderCatalog();
  // The page is drawn again in the new language and takes the focus, so the drop-downs close.
  accOpen = false;
  langOpen = false;
  renderLangPicker();
  route();
}
export async function signOut() {
  try { await api('DELETE', '/v1/auth/sessions/current'); } catch { /* already signed out */ }
  dropAllUnfinished();
  dropAnswer();
  state.me = null;
  state.companies = [];
  state.access = null;
  accOpen = false;
  go('#/login');
}
function setupAccount() {
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (accOpen) setAccOpen(false, true);
    if (langOpen) setLangOpen(false, true);
  });
  document.addEventListener('pointerdown', (event) => {
    if (accOpen && !accountBox().contains(event.target)) setAccOpen(false);
    if (langOpen && !langBox().contains(event.target)) setLangOpen(false);
  });
  accountBox().addEventListener('focusout', (event) => { if (accOpen && !accountBox().contains(event.relatedTarget)) setAccOpen(false); });
  langBox().addEventListener('focusout', (event) => { if (langOpen && !langBox().contains(event.relatedTarget)) setLangOpen(false); });
  accountBox().addEventListener('click', (event) => { if (event.target.closest('#acc-panel a')) setAccOpen(false); });
}

// ---------- Router ----------
function go(hash) {
  if (location.hash === hash) route(); else location.hash = hash;
}
let pendingInvite = null; // an invitation opened before the person had an account or a company
function keepInvite(hash) { pendingInvite = hash; }
let resumed = false; // prices typed on the page of a link are offered again once in a tab
let pendingPlan = null; // picked on the front page before the person had an account or a company
function home() {
  if (!state.me) return '#/public';
  // The letter that confirms an address opens another tab: the invitation goes on there, once.
  const c0 = company();
  if (!pendingInvite && !resumed && (!c0 || c0.isSupplier)) { pendingInvite = keptInvite(); resumed = true; }
  if (pendingInvite) {
    const hash = pendingInvite;
    pendingInvite = null;
    return hash;
  }
  // New Rules or a consent not given yet come before the work.
  if (strict() && state.person && !state.person.agreed) return '#/privacy';
  const c = company();
  if (!c) return '#/company/new';
  if (pendingPlan && c.isSupplier && state.plans) {
    const hash = `#/plan?period=${pendingPlan}`;
    pendingPlan = null;
    return hash;
  }
  return opened(c) ? '#/home' : '#/company';
}
// The pages of the preparation and the analytics: only a buyer opens them, so their files are not part of the first load (TAP-160).
const lateFiles = {
  analytics: () => import('./analytics.js'),
  research: () => import('./research.js'),
  'research-docs': () => import('./research-docs.js'),
  'research-start': () => import('./research-start.js'),
  search: () => import('./search.js'),
  'research-groups': () => import('./research-groups.js'),
  goodscheck: () => import('./goodscheck.js'),
  'research-history': () => import('./research-history.js'),
};
const late = (file, name, ...more) => async (m) => {
  const mine = turn, loaded = await lateFiles[file]();
  if (mine === turn) await loaded[name](...m.slice(1), ...more); // the person may have gone elsewhere meanwhile
};
let fetched = false;
/** They come in the background to those who may need them, so the first press does not wait. */
function fetchLate() {
  if (fetched || !hasResearch(company()) || navigator.connection?.saveData) return;
  fetched = true;
  setTimeout(() => { for (const load of Object.values(lateFiles)) load().catch(() => { fetched = false; }); }, 1000);
}
const routes = [
  [/^\/login$/, () => loginPage(), { guest: true }],
  [/^\/signup$/, () => signupPage(), { guest: true }],
  [/^\/reset$/, () => resetPage(), { guest: true }],
  [/^\/company\/new$/, () => companyNewPage(), { noCompany: true }],
  [/^\/home$/, () => homePage()],
  [/^\/saved$/, () => savedPage()],
  [/^\/analytics$/, late('analytics', 'analyticsPage')],
  [/^\/company$/, () => companyPage()],
  [/^\/research$/, () => moved('#/purchases')],
  [/^\/research\/new$/, late('research-start', 'researchStartPage')],
  [/^\/research\/search(?:\/([0-9a-f-]{36}))?$/, late('search', 'searchPage')],
  [/^\/research\/approvals$/, () => approvalsPage()],
  [/^\/research\/history$/, late('research-history', 'historyPage')],
  [/^\/research\/history\/summary$/, late('research-history', 'historySummaryPage')],
  [/^\/research\/history\/add$/, late('research-history', 'historyLoadPage')],
  [/^\/research\/history\/([0-9a-f]{32})$/, late('research-history', 'historyGoodsPage')],
  [/^\/research\/list$/, late('goodscheck', 'nomenclaturePage')],
  [/^\/research\/groups\/new$/, late('research-groups', 'groupFormPage')],
  [/^\/research\/groups\/([0-9a-f-]{36})$/, late('research-groups', 'groupPage')],
  [/^\/research\/groups\/([0-9a-f-]{36})\/add$/, late('research-groups', 'groupFormPage')],
  [/^\/research\/groups\/([0-9a-f-]{36})\/v\/(\d{1,3})$/, late('research-groups', 'groupVersionPage')],
  [/^\/research\/groups\/([0-9a-f-]{36})\/doc\/([0-9a-f-]{36})$/, late('research-docs', 'researchDocumentPage', true)],
  [/^\/research\/([0-9a-f-]{36})\/doc\/([0-9a-f-]{36})$/, late('research-docs', 'researchDocumentPage')],
  [/^\/research\/([0-9a-f-]{36})$/, late('research', 'researchPage')],
  [/^\/research\/([0-9a-f-]{36})\/v\/(\d{1,3})$/, late('research', 'researchVersionPage')],
  [/^\/purchases$/, () => purchasesPage()],
  [/^\/requests$/, () => moved('#/purchases')],
  [/^\/suppliers$/, () => suppliersPage()],
  [/^\/suppliers\/([0-9a-f-]{36})$/, (m) => supplierPage(m[1])],
  [/^\/request-invite\/([A-Za-z0-9_-]{43})$/, (m) => requestInvitePage(m[1]), { open: true }],
  [/^\/new$/, () => newPurchasePage()],
  [/^\/requests\/new$/, () => requestFormPage(null)],
  [/^\/requests\/([0-9a-f-]{36})\/edit$/, (m) => requestFormPage(m[1])],
  [/^\/requests\/([0-9a-f-]{36})\/repeat$/, (m) => requestFormPage(null, m[1])],
  [/^\/requests\/([0-9a-f-]{36})\/decision$/, (m) => decisionPage(m[1])],
  [/^\/requests\/([0-9a-f-]{36})\/report$/, (m) => reportPage(m[1])],
  [/^\/requests\/([0-9a-f-]{36})$/, (m) => requestPage(m[1])],
  [/^\/feed$/, () => feedPage('matching')],
  [/^\/feed\/invited$/, () => feedPage('invited')],
  [/^\/feed\/([0-9a-f-]{36})$/, (m) => feedItemPage(m[1])],
  [/^\/offers$/, () => myOffersPage()],
  [/^\/plan$/, () => planPage()],
  [/^\/moderation\/plans$/, () => planQueuePage(), { anyUser: true }],
  [/^\/moderation$/, () => moderationPage(), { anyUser: true }],
  [/^\/moderation\/companies$/, () => companyQueuePage(), { anyUser: true }],
  [/^\/moderation\/matching$/, () => matchingPage(), { anyUser: true }],
  [/^\/moderation\/reports$/, () => reportQueuePage(), { anyUser: true }],
  [/^\/moderation\/metrics$/, () => metricsPage(), { anyUser: true }],
  [/^\/reports$/, () => companyReportsPage()],
  [/^\/reviews$/, () => companyReviewsPage()],
  [/^\/moderation\/reviews$/, () => reviewQueuePage(), { anyUser: true }],
  [/^\/transfer$/, () => transferPage()],
  [/^\/moderator-factor$/, () => factorPage(), { anyUser: true }],
  [/^\/notifications$/, () => notificationsPage(), { anyUser: true }],
  [/^\/security$/, () => securityPage(), { anyUser: true }],
  [/^\/privacy$/, () => privacyPage(), { anyUser: true }],
  [/^\/privacy-request$/, () => privacyRequestPage(), { open: true }],
  [/^\/moderation\/privacy$/, () => privacyQueuePage(), { anyUser: true }],
  [/^\/moderation\/review-appeals$/, () => reviewAppealsPage(), { anyUser: true }],
  [/^\/team$/, () => teamPage()],
  [/^\/invite\/([A-Za-z0-9_-]{43})$/, (m) => invitePage(m[1]), { open: true }],
  [/^\/moderation\/risk$/, () => riskQueuePage(), { anyUser: true }],
  [/^\/moderation\/appeals$/, () => appealQueuePage(), { anyUser: true }],
  [/^\/public$/, () => publicFeedPage(), { open: true }],
  [/^\/install$/, () => installPage(), { open: true }],
  [/^\/help$/, () => helpPage(), { open: true }],
  [/^\/docs\/([a-z_]+)(?:\/([a-z0-9.-]{1,40}))?$/, (m) => docPage(m[1], m[2]), { open: true }],
  [/^\/public\/(OM-\d{4}-\d{6})$/, (m) => publicRequestPage(m[1]), { open: true }],
];
let afterLogin = null; // the page a guest asked for; it opens after the sign-in
async function route() {
  turn += 1;
  const hash = location.hash.slice(1);
  // Links from emails: #token=... (confirm the email) and #reset=... (set a new password).
  const params = new URLSearchParams(hash.startsWith('/') && !hash.startsWith('/requests/new?list=') ? '' : hash);
  if (params.get('token')) return confirmPage(params.get('token'));
  if (params.get('reset')) return resetConfirmPage(params.get('reset'));
  // TAP-128: the list typed on the front page comes after "#": it is kept for this tab and leaves the address at once.
  if (hash.startsWith('/requests/new?list=')) {
    keepList(params.get('/requests/new?list'));
    history.replaceState(null, '', '#/requests/new');
    return route();
  }
  const path = hash.startsWith('/') ? hash.split('?')[0] : '/';
  closeCatalog();
  renderNav(path);
  if (path !== '/login') afterLogin = null;
  if (path === '/') return go(home());
  if (!document.body.classList.contains('is-starting')) waiting(true);
  const mine = turn;
  for (const [pattern, render, options = {}] of routes) {
    const match = pattern.exec(path);
    if (!match) continue;
    if (options.guest && state.me) return go(afterLogin ?? home());
    if (path === '/plan' && pickedPlan() && !(state.me && company())) {
      pendingPlan = pickedPlan() === 'free' ? null : pickedPlan();
      if (!state.me) return go('#/signup');
    }
    if (!options.open) {
      if (!options.guest && !state.me) { afterLogin = `#${hash}`; return go('#/login'); }
      if (!options.guest && !options.noCompany && !options.anyUser && !company()) return go('#/company/new');
    }
    try {
      // The cabinet does not open while the requests are not connected, or where the person has no role.
      if (inCabinet(path) && company() && !opened()) connectPage(); else await render(match);
      showCurrentTab();
      fetchLate();
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) page(t('notFoundTitle'), h('p', null, errorText(error)), h('p', null, h('a', { href: '#/' }, t('toHome'))));
    }
    if (mine === turn) waiting(false);
    return;
  }
  page(t('notFoundTitle'), h('p', null, t('notFoundText')), h('p', null, h('a', { href: '#/' }, t('toHome'))));
}

/** Phones (TAP-078): rows of tabs scroll sideways, so the chosen one is brought into view. */
const onPhone = () => matchMedia('(max-width: 767px)').matches;
function showCurrentTab() {
  for (const tab of document.querySelectorAll('#main .tabs [aria-current]')) tab.parentElement.scrollLeft = tab.offsetLeft - tab.parentElement.offsetLeft - 16;
}
/** On a phone a filter shows its search field; the rest opens under a button that counts what is chosen. */
function foldFilter(form, chosen) {
  const more = h('button', { type: 'button', class: 'btn btn-secondary filter-more', 'aria-expanded': 'false', onclick: () => {
    more.setAttribute('aria-expanded', String(form.classList.toggle('is-open')));
  } }, icon('sliders'), h('span', null, t('filters')), chosen ? h('span', { class: 'count' }, String(chosen)) : null);
  form.classList.add('fold');
  form.querySelector('.grid2').before(more);
  return form;
}

/** Help (Klick 3.2): what really exists - the guides, the answers, one address for letters and the form about personal data. */
function helpPage() {
  const site = (part) => `/${part.replace('?', state.lang === 'ru' ? '' : `?lang=${state.lang}`)}`;
  const row = (href, key) => h('li', { class: 'card' }, h('h3', null, h('a', { class: 'stretch', href }, t(key))), h('p', { class: 'hint' }, t(`${key}Hint`)));
  page(t('hpTitle'), h('p', { class: 'muted' }, t('hpLead')),
    h('ul', { class: 'cards' }, row(site('guides?'), 'hpGuides'), row(site('?#faq'), 'hpFaq'), row(site('?#prices'), 'hpPrices'), row('#/install', 'hpInstall')),
    h('section', { class: 'panel' }, h('h2', null, t('hpWrite')), h('p', null, t('hpWriteText'), ' ', h('a', { href: 'mailto:simplkz@yahoo.com' }, 'simplkz@yahoo.com')), h('p', { class: 'hint' }, t('hpWriteHint'))),
    h('section', { class: 'panel' }, h('h2', null, t('hpData')), h('p', null, t('hpDataText')), h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: '#/privacy-request' }, t('hpDataGo')))));
}
// ---------- Auth pages ----------
function loginPage() {
  const form = h('form', { novalidate: true },
    field(t('email'), input('email', 'email', '', { autocomplete: 'email', required: true })),
    withReveal(field(t('password'), input('password', 'password', '', { autocomplete: 'current-password', required: true }))),
    h('p', { class: 'login-forgot' }, h('a', { href: '#/reset' }, t('forgot'))),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('loginSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['email', 'password']);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      try {
        await api('POST', '/v1/auth/sessions', { email: form.email.value.trim(), password: form.password.value });
      } catch (error) {
        if (error instanceof ApiError && (error.status === 400 || error.status === 401)) return showErrors(form, [{ message: t('errLogin') }]);
        throw error;
      }
      await loadSession();
      go(afterLogin ?? home());
    });
  });
  entryPage(t('loginTitle'), h('div', { class: 'panel login-card' }, form,
    h('a', { class: 'btn btn-secondary', href: '#/signup' }, t('toSignup')), passkeyLoginBox()),
  trial ? h('p', { class: 'login-ready' }, h('a', { href: `/demo?lang=${state.lang}` }, t('trialReady'))) : null);
}
/** Sign-in and sign-up (TAP-082): the content on the right, the panel about the site on the left of a wide window. */
function entryPage(title, ...content) {
  const root = page(title, ...content);
  document.body.classList.add('is-login');
  root.replaceChildren(h('div', { class: 'login-side' }, h('div', { class: 'login-box' }, ...root.childNodes)), loginPromo());
  root.querySelector('h1').focus({ preventScroll: true });
}
/** The panel: three slides on what the site does (TAP-093). Turned by the person only. */
let promoSlide = 0;
function loginPromo() {
  const slip = (...content) => h('div', { class: 'art-slip' }, ...content);
  const offer = (letter, price, days) => h('div', { class: 'art-slip art-offer' }, h('span', { class: 'art-mark' }, letter), h('span', null, t('laSupplier')), h('b', null, price), h('small', null, t('laDays', { n: days })));
  const row = (letter, price, days, best) => h('div', { class: best ? 'art-row is-best' : 'art-row' }, h('span', { class: 'art-mark' }, letter), h('b', null, price), h('small', null, t('laDays', { n: days })), best ? icon('check') : null);
  const party = (name, text) => h('div', { class: 'art-party' }, h('span', { class: 'art-round' }, icon(name)), h('b', null, t(text)));
  const art = [
    () => [slip(h('small', null, t('laRequest')), h('b', null, t('laItem'))), offer('A', '48 000 ₸', 3), offer('B', '51 500 ₸', 1), offer('C', '46 900 ₸', 7)],
    () => [slip(h('small', null, t('laItem')), row('A', '48 000 ₸', 3), row('B', '51 500 ₸', 1), row('C', '46 900 ₸', 7, true))],
    () => [h('div', { class: 'art-pair' }, party('briefcase', 'laBuyer'), h('span', { class: 'art-thread' }), party('tag', 'laSupplier')), slip(h('small', null, t('laAgreed')), h('b', null, t('laOpen')))],
  ];
  const picture = h('div', { class: 'login-art', 'aria-hidden': 'true' });
  const title = h('h2', null), text = h('p', null), place = h('span', { class: 'sr-only' });
  const dots = h('span', { class: 'login-dots', 'aria-hidden': 'true' }, art.map(() => h('span')));
  const show = (at) => {
    promoSlide = (at + art.length) % art.length;
    picture.className = `login-art art-${promoSlide + 1}`;
    picture.replaceChildren(...art[promoSlide]());
    title.textContent = t(`loginSlide${promoSlide + 1}`);
    text.textContent = t(`loginSlide${promoSlide + 1}Text`);
    place.textContent = t('loginSlideOf', { n: promoSlide + 1, all: art.length });
    [...dots.children].forEach((dot, i) => dot.classList.toggle('is-on', i === promoSlide));
  };
  const turn = (step, label) => h('button', { type: 'button', class: step > 0 ? 'login-turn is-next' : 'login-turn', 'aria-label': t(label), onclick: () => show(promoSlide + step) }, icon('back'));
  show(promoSlide);
  return h('section', { class: 'login-promo', 'aria-label': t('loginAbout') }, picture,
    h('div', { class: 'login-words', 'aria-live': 'polite' }, title, text, place),
    h('div', { class: 'login-turns' }, turn(-1, 'loginPrev'), dots, turn(1, 'loginNext')));
}
// ---------- Passkeys (M2, ADR-0003) ----------
// The key stays on the device; the server keeps only the public key. The browser shows its own dialog
// (fingerprint, face, PIN or a phone), we never see or store biometrics.
const passkeysSupported = () => typeof window.PublicKeyCredential === 'function' && Boolean(navigator.credentials?.create);
const fromB64 = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
const toB64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function passkeyError(error) {
  // The person closed the browser dialog or the time ran out: not an error of theirs.
  if (error?.name === 'NotAllowedError' || error?.name === 'AbortError') return t('passkeyCancelled');
  if (error?.name === 'InvalidStateError') return t('passkeyExists');
  if (error instanceof ApiError && error.status === 409) return t('passkeyExists');
  if (error instanceof ApiError && error.status === 429) return t('errRate');
  if (error instanceof ApiError && error.status === 403 && error.body?.reauth) return t('errReauth');
  if (error instanceof ApiError && (error.status === 400 || error.status === 401)) return t('passkeyFailed');
  return error instanceof ApiError ? errorText(error) : t('passkeyFailed');
}
function passkeyLoginBox() {
  if (!passkeysSupported()) return null;
  const message = h('div', { class: 'passkey-msg', role: 'alert' });
  const run = button(t('passkeyLogin'), { class: 'btn btn-secondary', onclick: async () => {
    if (run.disabled) return;
    run.disabled = true;
    message.replaceChildren();
    try {
      const options = await api('POST', '/v1/auth/passkey/options');
      const credential = await navigator.credentials.get({ publicKey: {
        challenge: fromB64(options.challenge), rpId: options.rpId, timeout: options.timeout,
        userVerification: options.userVerification, allowCredentials: [],
      } });
      const r = credential.response;
      await api('POST', '/v1/auth/passkey/session', {
        id: credential.id, rawId: toB64(credential.rawId), type: credential.type,
        response: { clientDataJSON: toB64(r.clientDataJSON), authenticatorData: toB64(r.authenticatorData), signature: toB64(r.signature),
          userHandle: r.userHandle ? toB64(r.userHandle) : null },
      });
      await loadSession();
      go(afterLogin ?? home());
    } catch (error) {
      message.replaceChildren(h('p', { class: 'notice notice-warn' }, passkeyError(error)));
      run.disabled = false;
    }
  } });
  run.replaceChildren(icon('lock'), t('passkeyLogin'));
  return h('div', { class: 'passkey-login' }, run, message);
}

const SESSION_METHODS = { password: 'methodPassword', passkey: 'methodPasskey', email_link: 'methodEmailLink', password_reset: 'methodReset' };
const SECURITY_EVENTS = {
  login_password: 'evLoginPassword', login_passkey: 'evLoginPasskey', passkey_added: 'evPasskeyAdded', passkey_removed: 'evPasskeyRemoved',
  passkey_clone_suspected: 'evPasskeyClone', session_revoked: 'evSessionRevoked', other_sessions_revoked: 'evOthersRevoked', password_reset: 'evPasswordReset',
};
async function securityPage() {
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
    h('h3', null, s.device || t('deviceUnknown'), s.current ? h('span', { class: 'badge badge-brand' }, t('sessionCurrent')) : null),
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
    deleteBox = h('div', { class: 'notice notice-warn' },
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
      passkeysSupported() ? addForm : h('p', { class: 'notice notice-warn' }, t('passkeyUnsupported'))),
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

function testLinkNode(path) {
  if (!path) return null;
  const hash = path.slice(path.indexOf('#'));
  return h('p', null, h('a', { href: hash }, t('testLink')));
}
/** The closed site (TAP-081): invented data only; the link stands where a letter would be spoken of. */
const trial = document.body.hasAttribute('data-trial');
const trialNote = () => (trial ? h('p', { class: 'notice' }, t('trialData')) : null);
const trialLink = (path, text, button_, missing) => (path
  ? [h('div', { class: 'notice notice-ok', role: 'status' }, t(text)), h('p', { class: 'actions' }, h('a', { class: 'btn', href: path.slice(path.indexOf('#')) }, t(button_)))]
  : [h('div', { class: 'notice notice-warn', role: 'status' }, t(missing)), h('p', { class: 'actions' }, h('a', { class: 'btn', href: '#/login' }, t('navLogin')), h('a', { class: 'btn btn-secondary', href: '#/signup' }, t('navSignup')))]);
const signupSteps = (at) => steps(t('suSteps'), [t('suAccount'), t('suEmail'), t('suCompany')], at);
async function signupPage() {
  const fresh = loadLegal();
  if (!strict()) await fresh;
  const fullName = strict() ? input('fullName', 'text', '', { autocomplete: 'name', required: true, maxlength: 200 }) : null;
  let agreements = fullName ? await signupConsents(fullName) : null;
  await fresh;
  const form = h('form', { novalidate: true },
    fullName ? field(t('lgFullName'), fullName, { hint: t('lgFullNameHint') }) : null,
    field(t('email'), input('email', 'email', '', { autocomplete: 'email', required: true })),
    withReveal(field(t('password'), input('password', 'password', '', { autocomplete: 'new-password', required: true, minlength: 12, maxlength: 128 }), { hint: t('passwordHint') })),
    agreements?.holder,
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('signupSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, [...(fullName ? ['fullName'] : []), 'email', 'password']);
    if (form.password.value && [...form.password.value].length < 12) errors.push({ name: 'password', message: t('passwordHint') });
    if (agreements) for (const name of ['acceptRules', 'acceptSignup']) if (!form.elements[name].checked) errors.push({ name, message: t('errAccept') });
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      let result;
      try {
        result = await api('POST', '/v1/auth/register', { email: form.email.value.trim(), password: form.password.value, locale: state.lang,
          ...(agreements ? { fullName: fullName.value.trim(), consents: agreements.given } : {}) });
      } catch (error) {
        // The texts changed meanwhile: they are shown again, with empty checkboxes.
        if (error instanceof ApiError && error.body.message === 'LEGAL_VERSION_CHANGED' && agreements) {
          const shown = agreements.holder;
          agreements = await signupConsents(fullName);
          shown.replaceWith(agreements.holder);
        }
        throw error;
      }
      if (trial) return entryPage(t('signupTitle'), signupSteps(1), trialLink(result?.testVerificationPath, 'trialSignup', 'trialConfirm', 'trialTaken'));
      entryPage(t('signupTitle'), signupSteps(1), h('div', { class: 'notice notice-ok', role: 'status' }, t('signupSent')), h('p', { class: 'hint' }, t('signupSpam')), testLinkNode(result?.testVerificationPath));
    });
  });
  entryPage(t('signupTitle'), signupSteps(0), h('p', { class: 'muted' }, t('signupLead')), trialNote(), pendingPlan ? h('p', { class: 'notice' }, t('planLater', { plan: planName(pendingPlan) })) : null, h('div', { class: 'panel login-card' }, form), h('p', { class: 'login-ready' }, `${t('haveAccount')} `, h('a', { href: '#/login' }, t('loginSubmit'))));
}
async function confirmPage(token) {
  page(t('confirmTitle'), h('p', null, t('loading')));
  try {
    await api('POST', '/v1/auth/confirm-email', { token });
  } catch {
    return page(t('confirmTitle'), h('div', { class: 'notice notice-warn' }, t('errLink')), h('p', null, h('a', { href: '#/login' }, t('loginSubmit'))));
  }
  history.replaceState(null, '', '#/');
  await loadSession();
  go(home());
}
function resetPage() {
  const form = h('form', { novalidate: true },
    field(t('email'), input('email', 'email', '', { autocomplete: 'email', required: true })),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('resetSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['email']);
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      const result = await api('POST', '/v1/auth/password-reset', { email: form.email.value.trim(), locale: state.lang });
      if (trial) return page(t('resetTitle'), trialLink(result?.testResetPath, 'trialReset', 'trialPassword', 'trialNobody'));
      page(t('resetTitle'), h('div', { class: 'notice notice-ok', role: 'status' }, t('resetSent')), testLinkNode(result?.testResetPath));
    });
  });
  page(t('resetTitle'), h('div', { class: 'panel' }, form));
}
function resetConfirmPage(token) {
  renderNav('/reset');
  const form = h('form', { novalidate: true },
    withReveal(field(t('newPassword'), input('password', 'password', '', { autocomplete: 'new-password', required: true, minlength: 12, maxlength: 128 }), { hint: t('passwordHint') })),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('setPassword'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if ([...form.password.value].length < 12) return showErrors(form, [{ name: 'password', message: t('passwordHint') }]);
    submitting(form, async () => {
      try {
        await api('POST', '/v1/auth/password-reset/confirm', { token, password: form.password.value });
      } catch (error) {
        if (error instanceof ApiError && error.status === 400 && error.body.field !== 'password') return showErrors(form, [{ message: t('errLink') }]);
        throw error;
      }
      history.replaceState(null, '', '#/');
      await loadSession();
      go(afterLogin ?? home());
    });
  });
  page(t('resetTitle'), h('div', { class: 'panel' }, form));
}

// ---------- Company ----------
async function companyNewPage() {
  const ref = await loadReference();
  const form = h('form', { novalidate: true },
    field(t('legalName'), input('legalName', 'text', '', { autocomplete: 'organization', required: true, maxlength: 200 }), { hint: t('legalNameHint') }),
    radios(t('businessType'), 'businessType', [['TOO', t('btTOO')], ['IP', t('btIP')]], 'TOO'),
    field(t('commercialName'), input('commercialName', 'text', '', { maxlength: 200 }), { optional: true }),
    cityPicker('cityCode', ref.cities[0]?.code, { hint: t('cityHint') }),
    connection({ isBuyer: true, isSupplier: Boolean(pendingPlan || pendingInvite) }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('createCompany'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = [...required(form, ['legalName']), ...connectionErrors(form)];
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      const body = { legalName: form.legalName.value.trim(), businessType: form.businessType.value, cityCode: form.cityCode.value,
        service: 'rfq', ...connectionBody(form) };
      if (form.commercialName.value.trim()) body.commercialName = form.commercialName.value.trim();
      const created = await api('POST', '/v1/companies', body);
      await loadCompanies();
      state.companyId = created.id;
      safeSet('klick-company', created.id);
      setFlash(t('companyCreated'));
      go(pendingPlan || pendingInvite ? home() : '#/home');
    });
  });
  page(t('companyNewTitle'), signupSteps(2), h('p', null, t('companyNewLead')), trialNote(), form);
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

async function companyPage() {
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
      contactForm.prepend(h('div', { class: 'notice notice-ok', role: 'status' }, t('saved')));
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
      seller ? h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('save'))) : h('p', { class: 'hint' }, t('profileRoles')));
    if (!seller) profileForm.querySelectorAll('input').forEach((x) => { x.disabled = true; });
    profileForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const categories = [...profileForm.querySelectorAll('input[name="categories"]:checked:not(:disabled)')].map((x) => x.value);
      if (!categories.length) return showErrors(profileForm, [{ name: 'categories', message: t('errRequired') }]);
      submitting(profileForm, async () => {
        await api('PUT', `${base()}/supplier-profile`, { categories, serviceArea: profileForm.serviceArea.value,
          delivery: profileForm.delivery.checked, description: profileForm.description.value.trim() });
        clearErrors(profileForm);
        announce(t('saved'));
        profileForm.prepend(h('div', { class: 'notice notice-ok', role: 'status' }, t('saved')));
      });
    });
  }

  page(t('companyTitle'),
    h('div', { class: 'panel' },
      h('dl', { class: 'facts' },
        h('dt', null, t('legalName')), h('dd', null, companyName(c)),
        c.commercialName ? [h('dt', null, t('commercialName')), h('dd', null, c.commercialName)] : null,
        h('dt', null, t('city')), h('dd', null, placeName(c.cityCode)),
        h('dt', null, t('roles')), h('dd', null, [c.isBuyer && t('roleBuyer'), c.isSupplier && t('roleSupplier')].filter(Boolean).join('; '))),
      owner ? cityChange(c) : null, owner && rfq ? sideAdd(c) : null),
    verification ? verificationPanel(verification, owner) : null,
    h('h2', null, t('contactTitle')), personal ?? h('div', { class: 'panel' }, contactForm),
    profileForm ?[h('h2', null, t('profileTitle')), h('div', { class: 'panel' }, profileForm)] : null,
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
    h('p', null, h('span', { class: `badge ${v.status === 'approved' ? 'badge-ok' : v.status === 'rejected' ? 'badge-warn' : 'badge-brand'}` }, t(`vs_${v.status}`)),
      v.decidedAt ? ` ${dateTimeText(v.decidedAt)}` : v.submittedAt ? ` ${dateTimeText(v.submittedAt)}` : null),
    v.status === 'rejected' && v.reason ? h('p', null, `${t('verifyReason')}: ${v.reason}`) : null,
    h('p', { class: 'hint' }, t(v.status === 'approved' ? 'verifyApprovedLead' : 'verifyLead')),
    h('p', { class: 'hint' }, t('lgVerifiedNote')),
    submit ? h('div', { class: 'actions' }, submit) : !owner && ['draft', 'rejected'].includes(v.status) ? h('p', { class: 'hint' }, t('ownerOnly')) : null);
}

// ---------- Buyer: requests ----------
// P1 (TAP-042): filters for the buyer's requests and the supplier's feed. At most 200 rows come at once, so the
// page filters them itself; the choice lives in the address, so Back and a reload keep it.
/** Search and order of a list. groups: [code, name, test] - shown above the search with their numbers, empty ones left out. */
function listFilters(path, items, { groups = [], plain = false, found = 'publicFound' } = {}) {
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const q = (params.get('q') ?? '').trim().toLocaleLowerCase();
  const category = params.get('category') ?? '';
  const group = groups.find(([code]) => code === params.get('status'));
  const sort = params.get('sort') === 'due' ? 'due' : 'new';
  const present = [...new Set(items.map((r) => r.categoryCode).filter(Boolean))]
    .map((code) => [code, categoryName(code)]).sort((a, b) => a[1].localeCompare(b[1]));
  const form = h('form', { class: 'panel', role: 'search', 'aria-label': t('filters') },
    field(t('listSearch'), h('input', { type: 'search', name: 'q', maxlength: '100', autocomplete: 'off', value: params.get('q') ?? '', placeholder: t('listSearchHint') }),
      { hint: t('listSearchHint') }),
    h('div', { class: 'grid2' },
      present.length > 1 || category ? field(t('category'), select('category', [['', t('allCategories')], ...present], category)) : null,
      plain ? null : field(t('sortBy'), select('sort', [['new', t('sortNew')], ['due', t('sortDue')]], sort))),
    groups.length ? h('input', { type: 'hidden', name: 'status', value: group?.[0] ?? '' }) : null,
    h('div', { class: 'actions' },
      h('button', { type: 'submit', class: 'btn' }, t('applyFilter')),
      params.size ? h('a', { class: 'btn btn-quiet', href: `#${path}` }, t('resetFilter')) : null));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = new URLSearchParams();
    if (form.q.value.trim()) query.set('q', form.q.value.trim());
    for (const name of ['category', 'status']) if (form.elements[name]?.value) query.set(name, form.elements[name].value);
    if (form.elements.sort?.value === 'due') query.set('sort', 'due');
    go(`#${path}${query.size ? `?${query}` : ''}`);
  });
  foldFilter(form, (category ? 1 : 0) + (sort === 'due' ? 1 : 0));
  const shown = items.filter((r) => (!q || r.title.toLocaleLowerCase().includes(q) || String(r.publicNo).toLocaleLowerCase().includes(q))
    && (!category || r.categoryCode === category) && (!group || group[2](r)));
  // What has no deadline, a preparation, stands after what has one.
  const due = (r) => new Date(r.offersDueAt ?? 8.64e15).getTime();
  if (sort === 'due') shown.sort((a, b) => due(a) - due(b));
  const tab = (code, name, n) => {
    const query = new URLSearchParams(params);
    if (code) query.set('status', code); else query.delete('status');
    return h('a', { class: 'btn btn-secondary', href: `#${path}${query.size ? `?${query}` : ''}`, 'aria-current': code === (group?.[0] ?? '') ? 'true' : null }, name, h('span', { class: 'tab-n' }, String(n)));
  };
  const used = groups.map(([code, name, test]) => [code, name, items.filter(test).length]).filter(([code, , n]) => n || code === group?.[0]);
  const tabs = used.length > 1 || group ? h('nav', { class: 'tabs', 'aria-label': t('statusLabel') }, tab('', t('tabAll'), items.length), used.map((x) => tab(...x))) : null;
  const count = h('p', { class: 'muted', role: 'status' }, shown.length ? t(found, { n: shown.length }) : t('filterNothing'));
  return { nodes: [tabs, form, count].filter(Boolean), items: shown };
}

/** The state of a request seen in a list lets its page ask for everything at once. */
const seen = (items) => { for (const r of items) lastStatus.set(r.id, r.status); };
/** An address of an earlier menu: the words of a search go along, the way back does not stop here. */
function moved(to) {
  const words = location.hash.split('?')[1];
  history.replaceState(null, '', `${to}${words ? `?${words}` : ''}`);
  return route();
}

// TAP-129: the questions stand under a line of a request that can still be changed freely.
let askLines = false;
function questions(specs, name) {
  return questionBox({ name, read: () => specs.value,
    add: (text) => {
      const next = [specs.value.trim().replace(/;$/, ''), text].filter(Boolean).join('; ');
      if (next.length > specs.maxLength) return false;
      specs.value = next;
      specs.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    } });
}
function itemBlock(item, index, units) {
  const specs = h('textarea', { name: 'specs', maxlength: 1000 }, item?.specs ?? '');
  const name = input('name', 'text', item?.name, { required: true, maxlength: 200 });
  const block = h('fieldset', { class: 'item-block', 'data-item': '' },
    h('legend', null, `${t('item')} ${index + 1}`),
    field(t('itemName'), name),
    h('div', { class: 'grid2' },
      field(t('qty'), input('qty', 'text', item?.qty, { inputmode: 'decimal', required: true, maxlength: 20 }), { hint: item?.qtyNote ? t('pasteWas', { text: item.qtyNote }) : null }),
      field(t('unit'), select('unit', units.map((u) => [u.code, named(u.name)]), item?.unit ?? units[0]?.code, { placeholder: item?.unit === '' ? t('pasteChooseUnit') : null }), { hint: item?.unitNote ? t('pasteWas', { text: item.unitNote }) : null })),
    h('details', { class: 'more-fields', open: Boolean(item?.brand || item?.model || item?.specs) }, h('summary', null, t('itemMore')),
      h('div', { class: 'grid2' },
        field(t('brand'), input('brand', 'text', item?.brand, { maxlength: 100 }), { optional: true }),
        field(t('model'), input('model', 'text', item?.model, { maxlength: 100 }), { optional: true })),
      field(t('specs'), specs, { optional: true, hint: state.deals ? t('eqSpecsHint') : null }), priorityFields(specs)),
    askLines ? questions(specs, name) : null,
    check(t('analogsAllowed'), h('input', { name: 'analogsAllowed', checked: item ? item.analogsAllowed : true })),
    button(t('removeItem'), { class: 'btn btn-quiet', 'data-remove': '' }));
  return block;
}
function renumber(list) {
  const blocks = [...list.querySelectorAll('[data-item]')];
  blocks.forEach((block, i) => {
    block.querySelector('legend').textContent = `${t('item')} ${i + 1}`;
    const remove = block.querySelector('[data-remove]');
    remove.hidden = blocks.length === 1;
    remove.setAttribute('aria-label', `${t('removeItem')} ${i + 1}`);
  });
}

// TAP-076: a list from Excel. The preview shows what was understood before anything enters the form; nothing is sent.
const MAX_ITEMS = 50;
const isBlankItem = (block) => ['name', 'qty', 'brand', 'model', 'specs'].every((name) => !block.querySelector(`[name="${name}"]`).value.trim());
function pastePanel(list, units) {
  const area = h('textarea', { name: 'pasted', rows: 6, spellcheck: 'false' });
  const status = h('p', { role: 'status' });
  const preview = h('div');
  const addAll = button(t('pasteAdd', { n: 0 }), { class: 'btn', 'data-paste-add': '', hidden: true });
  const panel = h('details', { class: 'panel paste' }, h('summary', null, t('pasteTitle')),
    field(t('pasteLabel'), area, { hint: t('pasteHint') }), status, preview, h('div', { class: 'actions' }, addAll));
  let ready = [];
  const show = () => {
    const parsed = parseItems(area.value, units);
    const room = MAX_ITEMS - [...list.children].filter((block) => !isBlankItem(block)).length;
    ready = parsed.items.slice(0, Math.max(0, room));
    const doubts = ready.filter((item) => item.qty === '' || item.unit === '' || item.cut).length;
    status.textContent = !area.value.trim() ? '' : ready.length ? t('pasteFound', { n: ready.length }) + (doubts ? ' ' + t('pasteDoubts', { n: doubts }) : '') : parsed.items.length ? '' : t('pasteNone');
    addAll.hidden = !ready.length;
    addAll.textContent = t('pasteAdd', { n: ready.length });
    const doubt = (text) => h('span', { class: 'badge badge-warn' }, text ? t('pasteCheckText', { text }) : t('pasteCheck'));
    preview.replaceChildren();
    append(preview, [
      parsed.items.length > ready.length ? h('p', { class: 'notice notice-warn' }, t('pasteLimit', { n: parsed.items.length - ready.length, max: MAX_ITEMS })) : null,
      parsed.noUnit && ready.length ? h('p', { class: 'hint' }, t('pasteNoUnit')) : null,
      parsed.ignored.length ? h('p', { class: 'hint' }, t('pasteIgnored') + ' ' + parsed.ignored.join(', ')) : null,
      parsed.skipped.length ? h('p', { class: 'hint' }, t('pasteSkipped') + ' ' + parsed.skipped.slice(0, 10).join('; ') + (parsed.skipped.length > 10 ? '...' : '')) : null,
      ready.length ? h('table', { class: 'stack' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, '№'), h('th', { scope: 'col' }, t('itemName')), h('th', { scope: 'col', class: 'num' }, t('qty')), h('th', { scope: 'col' }, t('unit')))),
        h('tbody', null, ready.map((item, i) => h('tr', null,
          h('td', { 'data-label': '№' }, i + 1),
          h('td', { 'data-label': t('itemName') }, [item.name, item.brand, item.model].filter(Boolean).join(', '), item.specs ? h('div', { class: 'hint' }, item.specs) : null, item.cut ? h('div', null, doubt(t('pasteCut'))) : null),
          h('td', { 'data-label': t('qty'), class: 'num' }, item.qty === '' ? doubt(item.qtyNote) : item.qty),
          h('td', { 'data-label': t('unit') }, item.unit === '' ? doubt(item.unitNote) : named(units.find((x) => x.code === item.unit)?.name)))))) : null]);
  };
  area.addEventListener('input', show);
  addAll.addEventListener('click', () => {
    for (const block of [...list.children].filter(isBlankItem)) block.remove();
    const start = list.children.length;
    list.append(...ready.map((item, i) => itemBlock(item, start + i, units)));
    renumber(list);
    const added = [...list.children].slice(start);
    const n = added.length;
    area.value = '';
    show();
    status.textContent = t('pasteDone', { n });
    // The first line that needs an answer, or the first one added.
    const empty = added.flatMap((block) => [...block.querySelectorAll('[name="qty"], [name="unit"]')]).find((control) => !control.value);
    (empty ?? added[0].querySelector('input')).focus();
  });
  // Cells pasted straight into the first name open the same preview instead of one long name.
  list.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (event.target.name !== 'name' || !/[\t\n]/.test(text.trim())) return;
    event.preventDefault();
    panel.open = true;
    area.value = text;
    show();
    area.focus();
  });
  /** A list that came with the person: straight into the lines; what was not taken is named above them. */
  panel.take = (text) => {
    area.value = text;
    show();
    const { skipped, items } = parseItems(text, units), left = items.length - ready.length, noUnit = !preview.hidden && preview.textContent.includes(t('pasteNoUnit'));
    if (!ready.length) { panel.open = true; return area.focus(); }
    addAll.click();
    list.before(h('div', { class: 'notice notice-ok', role: 'status', 'data-list': '' }, h('p', null, t('lbDone', { n: items.length - left })), noUnit ? h('p', null, t('pasteNoUnit')) : null,
      left ? h('p', null, t('pasteLimit', { n: left, max: MAX_ITEMS })) : null, skipped.length ? h('p', null, `${t('pasteSkipped')} ${skipped.slice(0, 10).join('; ')}`) : null));
  };
  return panel;
}

// P1 (TAP-042): "repeat" opens a new request form filled from an earlier one. Nothing is stored until the buyer
// saves; the dates start fresh because the old ones have passed.
// TAP-104: an approved commercial research opens the same form filled in. It lives in the page only, for one opening.
let prepared = null;
/** from: the approved version it was filled from; the saved request is joined to it (TAP-127). */
function startRequest(source, cut, from) { prepared = { source, cut, from }; go('#/requests/new'); }
async function requestFormPage(id, fromId = null) {
  const ready = id || fromId ? null : prepared;
  prepared = null;
  if (!company().isBuyer) return page(t('newRequest'), h('p', null, t('buyerOnly')));
  if (!can('buy')) return page(t('newRequest'), h('p', { class: 'panel' }, t('roleCannot')));
  const [ref, current] = await Promise.all([loadReference(), id ? api('GET', `${base()}/requests/${id}`) : null]);
  const revising = ['open', 'pending_moderation'].includes(current?.status);
  if (current && current.status !== 'draft' && !revising) return go(`#/requests/${id}`);
  const origin = current ?? (fromId ? await api('GET', `${base()}/requests/${fromId}`) : ready?.source ?? null);
  // TAP-109: what was typed here before and never saved comes back; a form opened filled in (from a research) starts with its own text.
  const place = unfinished(id ?? (fromId ? `repeat-${fromId}` : 'new'), current?.updatedAt ?? '');
  const kept = ready ? null : place.kept;
  const source = kept ? { ...origin, ...kept.form } : origin;
  const from = ready?.from ?? kept?.form.from ?? null;
  askLines = !revising;
  const keptDue = kept?.form.offersDueAt > aktobeLocal(new Date(Date.now() + 3600_000).toISOString()) ? kept.form.offersDueAt : null;
  const keptNeeded = kept?.form.neededBy >= aktobeToday(0) ? kept.form.neededBy : null;
  const groups = ref.categories.filter((x) => !x.parentCode);
  const category = h('select', { name: 'categoryCode', required: true, disabled: revising },
    h('option', { value: '' }, t('chooseCategory')),
    groups.map((g) => h('optgroup', { label: named(g.name) },
      ref.categories.filter((x) => x.parentCode === g.code).map((leaf) => h('option', { value: leaf.code, selected: leaf.code === source?.categoryCode }, named(leaf.name))))));
  const list = h('div', null, (source?.items?.length ? source.items : [null]).map((item, i) => itemBlock(item, i, ref.units)));
  const paste = pastePanel(list, ref.units);
  const add = button(t('addItem'), { class: 'btn btn-secondary' });
  const defaultDue = aktobeLocal(new Date(Date.now() + 3 * 86400_000).toISOString()).slice(0, 11) + '18:00';
  // TAP-107: one form for a quick request and a detailed one. In sight: the lines, the category, the city and the dates; the rest
  // is folded with a line that says what is chosen there, and is open when the form comes filled in.
  const chosen = h('span', { class: 'hint' });
  const terms = h('fieldset', null, h('legend', null, t('secTerms')),
    h('div', { class: 'grid2' },
      field(t('deliveryMode'), select('deliveryMode', [['to_buyer', t('dmToBuyer')], ['pickup', t('dmPickup')], ['any', t('dmAny')]], source?.deliveryMode ?? 'any')),
      field(t('paymentTerms'), select('paymentTerms', [['any', t('ptAny')], ['prepay', t('ptPrepay')], ['postpay', t('ptPostpay')], ['on_delivery', t('ptOnDelivery')]], source?.paymentTerms ?? 'any'))),
    check(t('vatRequired'), h('input', { name: 'vatRequired', checked: source?.vatRequired })),
    check(t('partialAllowed'), h('input', { name: 'partialAllowed', checked: source?.partialAllowed ?? true })));
  const say = () => { chosen.textContent = [...[...terms.querySelectorAll('select')].map((x) => `${x.closest('.field').querySelector('label').textContent}: ${x.selectedOptions[0].textContent}`),
    ...[...terms.querySelectorAll('input:checked')].map((x) => x.closest('.check').textContent)].join('; '); };
  terms.addEventListener('change', say);
  say();
  const finder = revising ? null : categoryFinder(ref.categories, category, () => [...list.querySelectorAll('[name="name"]')].slice(0, 10).map((x) => x.value).join(' '));
  const saved = h('p', { class: 'hint', 'data-kept': '' });
  const form = h('form', { novalidate: true },
    h('fieldset', { 'data-field': 'items' }, h('legend', null, t('secMain')), list, h('div', { class: 'actions' }, add), paste, finder?.node,
      field(t('category'), category, { hint: revising ? t('reviseCategory') : null })),
    h('fieldset', null, h('legend', null, t('secWhen')),
      revising ? h('p', null, `${t('city')}: ${cityName(source.cityCode)}`) : cityPicker('cityCode', source?.cityCode ?? company().cityCode, { hint: t('requestCityHint') }),
      h('div', { class: 'grid2' },
        field(t('neededBy'), input('neededBy', 'date', keptNeeded ?? current?.neededBy ?? (ready?.source.neededBy >= aktobeToday(0) ? ready.source.neededBy : aktobeToday(14)), { required: true, min: aktobeToday(0) })),
        field(t('offersDueAt'), input('offersDueAt', 'datetime-local', keptDue ?? (current ? aktobeLocal(current.offersDueAt) : defaultDue), { required: true }), { hint: t('offersDueHint') }))),
    h('details', { class: 'panel more-fields', open: Boolean(origin || source?.title || source?.description) }, h('summary', null, h('span', null, t('requestMore'), chosen)),
      field(t('title'), input('title', 'text', source?.title, { maxlength: 200 }), { hint: t('titleAuto'), optional: true }),
      field(t('requestDescription'), h('textarea', { name: 'description', maxlength: 4000 }, source?.description ?? ''), { optional: true }),
      terms),
    audience(source, revising),
    saved,
    h('div', { class: 'actions' },
      revising ? h('button', { type: 'submit', class: 'btn', value: 'revise' }, t('reviseSave'))
        : [h('button', { type: 'submit', class: 'btn', value: 'publish' }, t('saveAndPublish')), h('button', { type: 'submit', class: 'btn btn-secondary', value: 'draft' }, t('saveDraft'))],
      h('a', { class: 'btn btn-quiet', href: id ? `#/requests/${id}` : fromId ? `#/requests/${fromId}` : '#/purchases' }, t('cancel'))));
  renumber(list);
  const typedForm = () => {
    const get = (name) => form.elements.namedItem(name)?.value ?? undefined;
    return { items: [...list.querySelectorAll('[data-item]')].map((block) => ({ ...Object.fromEntries(['name', 'qty', 'unit', 'brand', 'model', 'specs'].map((name) => [name, block.querySelector(`[name="${name}"]`).value])),
      analogsAllowed: block.querySelector('[name="analogsAllowed"]').checked })), ...(revising ? {} : { categoryCode: get('categoryCode'), cityCode: get('cityCode') }),
    title: get('title'), description: get('description'), neededBy: get('neededBy'), offersDueAt: get('offersDueAt'), deliveryMode: get('deliveryMode'), paymentTerms: get('paymentTerms'),
    vatRequired: form.vatRequired.checked, partialAllowed: form.partialAllowed.checked, ...(form.visibility ? { visibility: form.visibility.value } : {}), ...(form.purpose ? { purpose: form.purpose.value } : {}), ...(from ? { from } : {}) };
  };
  const say2 = (at) => { saved.textContent = at ? t('kfSaved', { time: aktobeLocal(new Date(at).toISOString()).slice(11) }) : ''; };
  const keeping = autosave(form, list, () => {
    // An untouched or emptied new form is nothing to keep.
    if (!origin && [...list.children].every(isBlankItem) && !form.title.value.trim() && !form.description.value.trim()) { place.drop(); return say2(null); }
    say2(place.keep(typedForm()));
  });
  if (kept) say2(kept.at);
  list.addEventListener('input', () => finder?.refresh());
  add.addEventListener('click', () => {
    if (list.children.length >= MAX_ITEMS) return;
    const block = itemBlock(null, list.children.length, ref.units);
    list.append(block);
    renumber(list);
    block.querySelector('input').focus();
  });
  list.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove]');
    if (!remove) return;
    const block = remove.closest('[data-item]');
    const next = block.nextElementSibling ?? block.previousElementSibling;
    block.remove();
    renumber(list);
    next?.querySelector('input')?.focus();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const action = event.submitter?.value ?? 'draft';
    const errors = required(form, ['categoryCode', 'neededBy', 'offersDueAt']).map(({ name, message }) => ({ control: form.elements.namedItem(name), message, label: t(FIELD_LABELS[name] ?? name) }));
    const pasted = paste.querySelector('textarea');
    if (pasted.value.trim()) { paste.open = true; errors.push({ control: pasted, message: t('pasteLeft'), label: t('pasteTitle') }); }
    const items = [...list.querySelectorAll('[data-item]')].map((block) => {
      const get = (name) => block.querySelector(`[name="${name}"]`);
      for (const name of ['name', 'qty', 'unit']) {
        const control = get(name);
        if (!control.value.trim()) errors.push({ control, message: t('errRequired'), label: `${t('item')} ${[...list.children].indexOf(block) + 1}, ${t(name === 'name' ? 'itemName' : name)}` });
      }
      const item = { name: get('name').value.trim(), qty: get('qty').value.trim().replace(',', '.'), unit: get('unit').value, analogsAllowed: get('analogsAllowed').checked };
      for (const name of ['brand', 'model', 'specs']) if (get(name).value.trim()) item[name] = get(name).value.trim();
      return item;
    });
    // The list of mistakes goes in the order of the page.
    errors.sort((a, b) => (a.control.compareDocumentPosition(b.control) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    if (errors.length) return showItemErrors(form, errors);
    // Without a title of its own a request is called by its first line.
    const rest = items.length > 1 ? ` ${t('titleRest', { n: items.length - 1 })}` : '';
    const body = { title: form.title.value.trim() || items[0].name.slice(0, 200 - rest.length) + rest, ...(form.cityCode ? { cityCode: form.cityCode.value } : {}), categoryCode: form.categoryCode.value, neededBy: form.neededBy.value,
      offersDueAt: aktobeIso(form.offersDueAt.value), deliveryMode: form.deliveryMode.value, paymentTerms: form.paymentTerms.value,
      vatRequired: form.vatRequired.checked, partialAllowed: form.partialAllowed.checked, items, ...audienceBody(form, source, revising) };
    if (form.description.value.trim()) body.description = form.description.value.trim();
    // The form has no budget: one set earlier stays as it was.
    if (current?.budgetMinor) Object.assign(body, { budgetMinor: String(current.budgetMinor), budgetVisible: Boolean(current.budgetVisible) });
    submitting(form, async () => {
      if (revising) {
        const revised = await api('POST', `${base()}/requests/${id}/revisions`, body);
        keeping.stop();
        place.drop();
        setFlash(t(revised?.status === 'pending_moderation' ? 'revisedCheck' : 'revisedDone'));
        return go(`#/requests/${id}`);
      }
      const stored = id ? await api('PUT', `${base()}/requests/${id}`, body) : await api('POST', `${base()}/requests`, body);
      // The request is saved by now: without the link it is only shown apart from its preparation.
      const joined = !from || id || fromId ? true : await api('POST', `${base()}/research/links`, { requestId: stored.id, ...from }).then(() => true, () => false);
      keeping.stop();
      place.drop();
      if (action === 'publish') {
        // The draft is saved already: a failed publish leaves the user on the draft, not on a new form.
        try {
          const published = await api('POST', `${base()}/requests/${stored.id}/publish`);
          setFlash(published?.status === 'open' ? t(state.invites && isClosed(published) ? 'ivPublished' : 'published') : t('sentToModeration'));
        } catch (error) {
          setFlash(errorText(error), 'warn');
        }
      } else {
        setFlash(t('draftSaved'));
      }
      if (!joined) setFlash(t('wfNotJoined'), 'warn');
      go(`#/requests/${stored.id}`);
    });
  });
  page(id ? t('editRequest') : t('newRequest'),
    kept ? h('div', { class: 'notice notice-ok', 'data-restored': '' }, h('p', null, t('kfBack', { time: dateTimeText(new Date(kept.at).toISOString()) }), keptDue ? '' : ` ${t('kfDue')}`),
      h('div', { class: 'actions' }, button(t(id ? 'kfUndo' : 'kfFresh'), { class: 'btn btn-secondary', onclick: () => { keeping.stop(); place.drop(); route(); } }))) : null,
    fromId && !id ? h('p', { class: 'notice notice-ok' }, t('repeatLead', { no: source.publicNo })) : null,
    ready ? h('p', { class: 'notice notice-ok' }, t(ready.cut ? 'rsCarriedCut' : 'rsCarried')) : null,
    revising ? h('p', { class: 'notice notice-warn' }, t('reviseLead')) : null,
    form);
  const typed = id || fromId || ready ? null : takeList();
  if (typed) paste.take(typed);
}
/** Field errors for item lines: the control is known directly. */
function showItemErrors(form, errors) {
  const plain = errors.filter((e) => !e.control);
  showErrors(form, plain);
  if (!plain.length) form.querySelector('.error-summary')?.remove();
  let summary = form.querySelector('.error-summary');
  if (!summary) {
    summary = h('div', { class: 'error-summary', role: 'alert', tabindex: '-1' }, h('h2', null, t('errorsTitle')), h('ul'));
    form.prepend(summary);
  }
  for (const { control, message, label } of errors.filter((e) => e.control)) {
    const errorId = `${control.id}-err`;
    control.setAttribute('aria-invalid', 'true');
    control.setAttribute('aria-describedby', `${control.getAttribute('aria-describedby') ?? ''} ${errorId}`.trim());
    (control.closest('.field, .check')?.querySelector('label') ?? control).after(h('span', { class: 'error-text', id: errorId }, message));
    summary.querySelector('ul').append(h('li', null, h('a', { href: `#${control.id}`, onclick: (event) => { event.preventDefault(); control.focus(); } }, `${label}: ${message}`)));
  }
  unfold(form);
  summary.focus();
}

/** TAP-166: a part of a page asked for at once and shown later, in its place; a failure is met there. */
const soon = (part) => { part?.catch(() => {}); return part; };
const lastStatus = new Map(); // of the requests already seen: their page asks for all its parts at once
async function requestPage(id) {
  const parts = (status) => {
    const deciding = status === 'open' || status === 'expired', offered = deciding || status === 'closed';
    const part = (allowed, name) => (allowed ? api('GET', `${base()}/requests/${id}/${name}`).catch(() => null) : null);
    return Promise.all([part(offered, 'comparison'), part(deciding, 'offers'), part(offered, 'selection')?.then((x) => x?.selection ?? x) ?? null, part(offered, 'allocations'),
      strict() && deciding && can('buy') ? loadContact() : null, part(['draft', 'pending_moderation', 'open'].includes(status), 'reach'), part(state.deals && offered, 'declines'), part(offered, 'decision'), status === 'open' ? loadBetter(id).catch(() => null) : null, loadGuests(id)]);
  };
  const expected = lastStatus.get(id);
  const early = expected ? parts(expected) : null;
  early?.catch(() => {}); // read below, if the request itself has come
  // TAP-174: the panels below need only the number of the request, so for a request already seen they ask in the same breath.
  const at = `${base()}/requests/${id}`, before = Boolean(expected) && expected !== 'draft', ahead = (allowed, path) => (allowed ? soon(api('GET', path)) : undefined);
  const board = ahead(state.invites && expected === 'open', `${at}/invitations`), talks0 = ahead(before && strict(), `${at}/disclosures`), questions0 = ahead(before, `${at}/questions`)?.catch(() => ({ items: [] })), reviews0 = expected && strict() ? loadReviews(id) : null;
  const [ref, r, links] = await Promise.all([loadReference(), api('GET', `${base()}/requests/${id}`), loadLinks()]);
  lastStatus.set(id, r.status);
  const deciding = r.status === 'open' || r.status === 'expired';
  const asked = r.status === expected ? early : parts(r.status), buys = can('buy'), live = r.status !== 'draft';
  const audience = soon(audiencePanel(r, asked.then((x) => x.at(-1)), board)), talking = live && strict() ? soon(talksPanel(id, buys, talks0)) : null, questions = live ? soon(questionsPanel(id, 'buyer', false, questions0)) : null, reviews = strict() ? reviews0 ?? loadReviews(id) : null;
  const [comparison, offerList, selection, split, contact, reached, declines, decided, asks, guests] = await asked;
  // C9: lines given to suppliers one by one; while any is active, the whole-offer selection and cancelling are closed.
  const allocated = (split?.allocations ?? []).some((a) => a.status === 'active');
  const actions = h('div', { class: 'actions request-actions' });
  if (r.status === 'draft' && buys) {
    actions.append(h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/edit` }, t('edit')));
    actions.append(button(t('publish'), { onclick: (event) => act(event.target, async () => {
      const published = await api('POST', `${base()}/requests/${id}/publish`);
      setFlash(published?.status === 'open' ? t(state.invites && isClosed(published) ? 'ivPublished' : 'published') : t('sentToModeration'));
    }) }));
  }
  if (['open', 'pending_moderation'].includes(r.status) && !selection && !allocated && buys) {
    actions.append(h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/edit` }, t('edit')));
  }
  if (r.status !== 'draft' && company().isBuyer && buys) {
    actions.append(h('a', { class: 'btn btn-secondary', href: `#/requests/${id}/repeat` }, t('repeatRequest')));
  }
  if (['draft', 'pending_moderation', 'open'].includes(r.status) && !selection && !allocated && buys) {
    actions.append(button(t('cancelRequest'), { class: 'btn btn-danger', onclick: (event) => {
      if (!confirm(t('cancelConfirm'))) return;
      act(event.target, async () => { await api('POST', `${base()}/requests/${id}/cancel`); setFlash(t('cancelled')); });
    } }));
  }
  const decision = decided?.decision ?? null, answered = Boolean(comparison?.offers?.length || liveGuests(guests).length);
  const reach = isClosed(r) ? null : reached?.suppliers ?? null;
  const offers = h('div', null), staged = ['open', 'expired', 'closed'].includes(r.status);
  const work = h('div', { class: 'stage', 'data-stage': 'offers' }), need = h('div', { class: 'stage', 'data-stage': 'need' });
  const show = (name) => { if (!staged) return; for (const x of [work, need]) x.hidden = x.dataset.stage !== name; for (const x of document.querySelectorAll('#main .track [data-step]')) x.classList.toggle('is-open', x.dataset.step === (name === 'need' ? '0' : '2')); };
  page(r.title,
    h('ul', { class: 'badges' }, h('li', null, statusBadge(r.status)), r.status === 'open' ? h('li', null, dueBadge(r.offersDueAt)) : null, isClosed(r) ? h('li', null, closedBadge(r)) : null),
    requestTrack(r, (comparison?.offers?.length ?? 0) + liveGuests(guests).length, decision && deciding ? requestStep({ ...r, offerCount: comparison?.offers?.length ?? 0 }, decision).step : undefined, button(t('toOffers'), { class: 'btn btn-secondary', onclick: () => {
      show('offers');
      const title = document.getElementById('offers-h') ?? document.getElementById('guests-h');
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      title.scrollIntoView();
    } }), staged ? stageWays(id, { answered: deciding && answered, decided: Boolean(decision), from: linkOf(links, id) }) : undefined),
    r.moderationReason && r.status === 'draft' ? h('div', { class: 'notice notice-warn' }, h('strong', null, `${t('moderationReason')}: `), r.moderationReason) : null,
    buys ? actions : h('p', { class: 'hint' }, t('roleCannot')), work, need);
  append(need, [preparationOf(links, id),
    reach === null ? null : h('p', { class: 'panel' }, reach ? t('reachSome', { n: reach }) : t('reachNone'))]);
  append(work, [declinesNote(declines),
    h('div', { class: deciding && answered || decision ? 'work-grid' : null }, h('div', { class: 'work-main' }, offers, guestsPanel(r, guests)), deciding && answered || decision ? decisionAside(id, { decision, counts: deciding && answered, offers: (comparison?.offers ?? []).filter((o) => !comparison.lines.some((line) => line.offers.some((x) => x.supplierNo === o.supplierNo && leftOut(x, o)))) }) : null), await audience]);
  append(need, [h('h2', null, t('secConditions')),
    h('div', { class: 'panel' }, h('dl', { class: 'facts' },
      h('dt', null, t('requestNo')), h('dd', null, r.publicNo),
      h('dt', null, t('category')), h('dd', null, categoryName(r.categoryCode)),
      h('dt', null, t('city')), h('dd', null, cityName(r.cityCode)),
      state.invites && r.purpose ? [h('dt', null, t('ivPurpose')), h('dd', null, t(`ivPurpose_${r.purpose}`))] : null,
      h('dt', null, t('neededBy')), h('dd', null, dateText(r.neededBy)),
      h('dt', null, t('offersDueAt')), h('dd', null, dateTimeText(r.offersDueAt)),
      h('dt', null, t('deliveryMode')), h('dd', null, t({ to_buyer: 'dmToBuyer', pickup: 'dmPickup', any: 'dmAny' }[r.deliveryMode] ?? 'dmAny')),
      h('dt', null, t('paymentTerms')), h('dd', null, t({ prepay: 'ptPrepay', postpay: 'ptPostpay', on_delivery: 'ptOnDelivery', any: 'ptAny' }[r.paymentTerms] ?? 'ptAny')),
      h('dt', null, t('vatRequired')), h('dd', null, r.vatRequired ? t('yes') : t('no')),
      r.description ? [h('dt', null, t('requestDescription')), h('dd', null, r.description)] : null)),
    h('h2', null, t('secItems')),
    itemsTable(r.items)]);
  if (selection?.offerId) offers.append(selectionPanel(id, selection));
  else if (comparison && (comparison.offers?.length || !liveGuests(guests).length)) {
    // The comparison is anonymous (supplier numbers); the offer ids for the selection come from the offer list.
    const ids = new Map((offerList?.items ?? []).map((o) => [o.supplierNo, o]));
    const withIds = { ...comparison, offers: (comparison.offers ?? []).map((o) => ({ ...o, id: ids.get(o.supplierNo)?.id, rating: ids.get(o.supplierNo)?.supplierRating })) };
    offers.append(comparisonPanel(id, r, withIds, allocated, contact, asks));
    if (split && (!strict() || allocated) && (deciding ? withIds.offers.length > 0 : allocated)) offers.append(allocationPanel(id, withIds, split, deciding && buys));
  }
  if (buys && (r.status === 'open' || r.status === 'expired')) {
    if (allocated) work.append(finishPanel(id));
    else if (!selection?.offerId) work.append(closePanel(id));
  }
  if (r.status !== 'draft') {
    const talks = await talking;
    if (talks) work.append(talks);
    append(work, [await questions]);
  }
  if (selection?.offerId || allocated || (split?.allocations ?? []).length || strict()) await reviewsPanel(work, id, reviews ?? loadReviews(id));
  need.append(h('details', { class: 'panel' }, h('summary', null, t('history')),
    h('ul', null, (r.history ?? []).map((e) => h('li', null, `${dateTimeText(e.occurredAt)} - ${hasText(`ev_${e.action}`) ? t(`ev_${e.action}`) : e.action}${e.reason ? `: ${e.reason}` : ''}`)))));
  show(new URLSearchParams(location.hash.split('?')[1] ?? '').get('stage') === 'need' ? 'need' : 'offers');
  for (const link of document.querySelectorAll('#main .track [data-step="0"], #main .track [data-step="2"]')) link.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    history.replaceState(null, '', link.getAttribute('href'));
    show(link.dataset.step === '0' ? 'need' : 'offers');
    announce(link.textContent);
  });
}
async function act(control, work, { stay = false } = {}) {
  if (control.disabled) return;
  control.disabled = true;
  try {
    const at = location.hash;
    await work();
    // Work that went to another page has it drawn by the address change: twice would lose the message.
    if (location.hash === at && !stay) route();
  } catch (error) {
    control.disabled = false;
    if (!(error instanceof ApiError && error.status === 401)) {
      const notice = h('div', { class: 'notice notice-warn', role: 'alert' }, errorText(error),
        error instanceof ApiError && error.body.field === 'contact' ? [' ', h('a', { href: '#/company' }, t('contactTitle'))] : null);
      control.closest('.actions, form, .panel')?.before(notice);
    }
  }
}
function itemsTable(items) {
  if (items.length && items.every((x) => x.name === undefined)) {
    return h('table', { class: 'stack panel' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, '№'), h('th', { scope: 'col', class: 'num' }, t('qty')))),
      h('tbody', null, items.map((x) => h('tr', null, h('th', { scope: 'row', 'data-label': '№' }, x.lineNo), h('td', { 'data-label': t('qty'), class: 'num' }, `${x.qty} ${unitName(x.unit)}`)))));
  }
  return h('table', { class: 'stack panel items' },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }, '№'), h('th', { scope: 'col' }, t('itemName')), h('th', { scope: 'col', class: 'num' }, t('qty')), h('th', { scope: 'col' }, t('analogsAllowed')))),
    h('tbody', null, items.map((x) => h('tr', null,
      h('td', { 'data-label': '№' }, x.lineNo),
      h('td', { 'data-label': t('itemName') }, [x.name, x.brand, x.model].filter(Boolean).join(', '), x.specs ? h('div', { class: 'hint' }, x.specs) : null),
      // The public projection (D2) has no brand, model or specification: those stay with signed-in suppliers.
      h('td', { 'data-label': t('qty'), class: 'num' }, `${x.qty} ${unitName(x.unit)}`),
      h('td', { 'data-label': t('analogsAllowed') }, x.analogsAllowed ? t('yes') : t('no'))))));
}
function comparisonPanel(id, r, comparison, allocated, contact, asks) {
  const offers = comparison.offers ?? [];
  const top = h('div', { class: 'head head-wide' }, h('h2', { id: 'offers-h' }, `${t('offersTitle')} (${offers.length})`));
  const section = h('section', { 'aria-labelledby': 'offers-h' }, top);
  if (!offers.length) return append(section, [h('p', { class: 'panel' }, t('noOffers'))]);
  const needsUpdate = (o) => r.status === 'open' && o.outdated && o.status === 'active';
  const waiting = offers.filter(needsUpdate).length;
  if (waiting) section.append(h('p', { class: 'notice notice-warn', 'data-offers-awaiting': waiting }, t('offersAwaitingRevision', { n: waiting })));
  const lines = new Map((comparison.lines ?? []).map((line) => [line.lineNo, line]));
  top.append(button(t('exportComparison'), { class: 'btn btn-secondary', onclick: () => downloadComparison(r, offers, lines) }));
  const cards = new Map();
  const list = h('div', null), whole = h('details', { class: 'offers-whole', open: offers.length === 1 }, h('summary', null, `${t('offersFull')} (${offers.length})`), list);
  const toCard = (o) => { const title = document.getElementById(`sup-${o.supplierNo}`); whole.open = true; title.tabIndex = -1; title.focus({ preventScroll: true }); title.scrollIntoView(); };
  const byLine = offerLines(r, offers, lines, { toCard, exportRows: (rows) => downloadComparison(r, offers, lines, new Set(rows.map((x) => x.id))) });
  const analogs = analogSection(r, offers, lines);
  if (offers.length > 1) append(section, compareTables(offers, lines, needsUpdate, (order) => list.append(...order.map((o) => cards.get(o.supplierNo))), analogs, toCard, byLine));
  else append(section, [byLine, analogs]);
  section.append(whole);
  for (const o of offers) {
    const badges = [];
    if (o.supplierVerified) badges.push(h('span', { class: 'badge badge-ok' }, t('verified')));
    if (o.rating?.count) badges.push(h('span', { class: 'badge' }, ratingText(o.rating)));
    if (o.lowestTotal) badges.push(h('span', { class: 'badge badge-brand' }, t('lowestTotal')));
    if (o.fastest) badges.push(h('span', { class: 'badge badge-brand' }, t('fastest')));
    if (o.complete === false) badges.push(h('span', { class: 'badge badge-warn' }, t('incomplete')));
    if (o.outdated) badges.push(h('span', { class: 'badge badge-warn' }, t(needsUpdate(o) ? 'offerUpdateRequired' : 'outdated')));
    if (o.status === 'expired') badges.push(h('span', { class: 'badge' }, t('offerExpired')));
    const rows = [];
    for (const [lineNo, line] of lines) {
      const mine = (line.offers ?? []).find((x) => x.supplierNo === o.supplierNo);
      if (!mine) continue;
      rows.push(h('tr', null,
        h('th', { scope: 'row', 'data-label': t('itemName') }, `${lineNo}. ${line.name}`),
        h('td', { 'data-label': t('availability') }, h('div', null, t(`av_${mine.availability}`),
          mine.analog ? h('div', { class: 'hint' }, mine.analogNote ? `${t('analog')}: ${mine.analogNote}` : t('analog')) : null)),
        h('td', { 'data-label': t('qty'), class: 'num' }, mine.qty ? `${mine.qty} ${unitName(line.unit)}` : '-'),
        h('td', { 'data-label': t('unitPrice'), class: 'num' }, money(mine.unitPriceMinor)),
        h('td', { 'data-label': t('lineTotal'), class: 'num' }, money(mine.lineTotalMinor))));
    }
    const card = h('article', { class: 'panel', 'aria-labelledby': `sup-${o.supplierNo}` },
      h('h3', { id: `sup-${o.supplierNo}` }, t('supplierN', { n: o.supplierNo })),
      badges.length ? h('p', { class: 'badges' }, badges) : null,
      h('dl', { class: 'facts' },
        h('dt', null, t('total')), h('dd', null, h('strong', null, money(o.totalMinor)), o.vatIncluded ? ` (${t('vatIncluded')})` : ''),
        h('dt', null, t('itemsTotal')), h('dd', null, money(o.itemsTotalMinor)),
        h('dt', null, t('deliveryCost')), h('dd', null, o.deliveryMode === 'pickup' ? t('odPickup') : money(o.deliveryCostMinor)),
        h('dt', null, t('leadDays')), h('dd', null, t('leadDaysShort', { n: o.leadDays })),
        h('dt', null, t('validUntil')), h('dd', null, dateTimeText(o.validUntil)), termFacts(o, r),
        o.comment ? [h('dt', null, t('comment')), h('dd', null, o.comment)] : null),
      rows.length ? h('details', { class: 'offer-lines', open: !onPhone() }, h('summary', null, `${t('secItems')} (${rows.length})`), h('table', { class: 'stack' },
        h('thead', null, h('tr', null, ...[t('itemName'), t('availability'), t('qty'), t('unitPrice'), t('lineTotal')].map((x, i) => h('th', { scope: 'col', class: i > 1 ? 'num' : null }, x)))),
        h('tbody', null, rows))) : null);
    if (!allocated) append(card, [betterControl(r, o, [...lines.values()], asks)]);
    if (r.status === 'open' || r.status === 'expired') {
      if (o.status !== 'expired' && !o.outdated && o.id && !allocated && can('buy')) {
        card.append(strict() ? talksControl(r, o, [...lines.values()].filter((line) =>
          (line.offers ?? []).some((x) => x.supplierNo === o.supplierNo && x.availability !== 'unavailable')), contact) : selectForm(id, o));
      }
    }
    if (o.id && can('buy') && ['open', 'expired'].includes(r.status)) card.append(h('div', { class: 'actions' }, chatButton({ offerId: o.id }, 'msgToSupplier')));
    if (o.id && can('act')) card.append(reportForm({ offerId: o.id }), reportForm({ supplierOfferId: o.id }));
    cards.set(o.supplierNo, card);
    list.append(card);
  }
  return section;
}
/** All offers side by side: the terms, then the unit prices line by line. The buyer picks the order; nothing is advised. */
function compareTables(offers, lines, needsUpdate, reorder, analogs, show, byLine) {
  const live = (o) => o.status !== 'expired' && !o.outdated;
  const by = { no: () => 0, total: (x, y) => Number(BigInt(x.totalMinor) - BigInt(y.totalMinor)), lead: (x, y) => x.leadDays - y.leadDays };
  const toCard = (o) => button(t('supplierN', { n: o.supplierNo }), { class: 'link-btn', onclick: () => show(o) });
  const row = (o) => h('tr', null,
    h('th', { scope: 'row', 'data-label': t('supplierCol') }, h('div', null, toCard(o), live(o) ? null : h('div', { class: 'hint' }, t(needsUpdate(o) ? 'offerUpdateRequired' : o.outdated ? 'outdated' : 'offerExpired')))),
    h('td', { 'data-label': t('total'), class: 'num' }, h('div', { class: o.lowestTotal ? 'is-best' : null }, money(o.totalMinor), o.lowestTotal ? h('div', { class: 'hint' }, t('lowestTotal')) : null)),
    h('td', { 'data-label': t('leadDays'), class: 'num' }, h('div', { class: o.fastest ? 'is-best' : null }, t('leadDaysShort', { n: o.leadDays }), o.fastest ? h('div', { class: 'hint' }, t('fastest')) : null)),
    h('td', { 'data-label': t('deliveryCost'), class: 'num' }, o.deliveryMode === 'pickup' ? t('odPickup') : money(o.deliveryCostMinor)),
    h('td', { 'data-label': t('linesOffered'), class: 'num' }, o.offeredLines === null ? '-' : t('linesOf', { n: o.offeredLines, all: lines.size })),
    state.deals ? [h('td', { 'data-label': t('tmPayment') }, paymentText(o)), h('td', { 'data-label': t('tmWarranty') }, warrantyText(o))] : null,
    h('td', { 'data-label': t('validUntil') }, dateText(o.validUntil)));
  const terms = h('tbody'), rest = h('tbody');
  const prices = h('table', { class: 'price-grid' });
  const priceCell = (line, o) => {
    if (o.outdated) return h('td', { class: 'num muted' }, '-', h('span', { class: 'sr-only' }, t('outdated')));
    const mine = (line.offers ?? []).find((x) => x.supplierNo === o.supplierNo);
    if (!mine || mine.availability === 'unavailable') return h('td', { class: 'num muted' }, t('av_unavailable'));
    const notes = [t(`av_${mine.availability}`), mine.analog ? t('analog') : null, mine.short ? `${mine.qty} ${unitName(line.unit)}` : null].filter(Boolean).join(', ');
    return h('td', { class: 'num' }, h('div', { class: mine.best ? 'is-best' : null }, money(mine.unitPriceMinor), mine.best ? h('span', { class: 'sr-only' }, ` (${t('bestPrice')})`) : null),
      notes ? h('div', { class: 'hint' }, notes) : null);
  };
  const draw = (key) => {
    const order = [...offers].sort((x, y) => live(y) - live(x) || by[key](x, y) || x.supplierNo - y.supplierNo);
    terms.replaceChildren(...order.map(row));
    rest.replaceChildren(...order.map((o) => h('tr', null, h('th', { scope: 'row', 'data-label': t('supplierCol') }, toCard(o)), COMPLETENESS.map(([key, text]) => h('td', { 'data-label': t(key) }, text(o))))));
    prices.replaceChildren(h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('itemName')), order.map((o) => h('th', { scope: 'col', class: 'num' }, t('supplierN', { n: o.supplierNo }))))),
      h('tbody', null, [...lines.values()].map((line) => h('tr', null, h('th', { scope: 'row' }, `${line.lineNo}. ${line.name}`, h('div', { class: 'hint' }, `${line.qty} ${unitName(line.unit)}`)), order.map((o) => priceCell(line, o))))));
    if (order.length) reorder(order);
  };
  const sorts = [['no', 'orderReceived'], ['total', 'orderTotal'], ['lead', 'orderLead']].map(([key, text]) => button(t(text), { class: 'btn btn-secondary', 'aria-pressed': String(key === 'no'), onclick: (event) => {
    for (const x of event.currentTarget.parentElement.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === event.currentTarget));
    draw(key);
    announce(t(text));
  } }));
  reorder = ((move) => (order) => { if (terms.isConnected) move(order); })(reorder);
  draw('no');
  // Three views of the same offers; all are built at once, so a choice made in one is not lost in another.
  const views = [['sellers', 'cpBySeller'], ['lines', 'cpByLine'], ['prices', 'cpMatrix']].map(([key, text]) => button(t(text), { 'data-view': key, onclick: () => { look(key); safeSet('klick-view', key); announce(t(text)); } }));
  const parts = {};
  const look = (key) => { for (const x of views) x.setAttribute('aria-pressed', String(x.dataset.view === key)); for (const [name, node] of Object.entries(parts)) node.hidden = name !== key; };
  parts.sellers = append(h('div', { 'data-part': 'sellers' }), [h('div', { class: 'tabs comparison-sort', role: 'group', 'aria-label': t('sortBy') }, sorts),
    h('div', { class: 'panel scroll-x', role: 'region', tabindex: '0', 'aria-label': t('compareTerms') }, h('table', { class: 'stack', 'aria-label': t('compareTerms') },
      h('thead', null, h('tr', null, [['supplierCol'], ['total', 1], ['leadDays', 1], ['deliveryCost', 1], ['linesOffered', 1], ...(state.deals ? [['tmPayment'], ['tmWarranty']] : []), ['validUntil']].map(([key, num]) => h('th', { scope: 'col', class: num ? 'num' : null }, t(key))))), terms)),
    state.deals && offers.length ? [h('h3', null, t('tmMore')), offers.some(isComplete)
      ? [h('p', { class: 'hint' }, t('tmMoreNotice')), h('div', { class: 'panel scroll-x', role: 'region', tabindex: '0', 'aria-label': t('tmMore') }, h('table', { class: 'stack', 'data-completeness': '', 'aria-label': t('tmMore') },
        h('thead', null, h('tr', null, ['supplierCol', ...COMPLETENESS.map(([key]) => key)].map((key) => h('th', { scope: 'col' }, t(key))))), rest))]
      : h('p', { class: 'hint' }, t('tmMoreNone'))] : '']);
  parts.lines = h('div', null, byLine);
  parts.prices = h('div', null, h('h3', { id: 'prices-h' }, t('pricesByLine')),
    h('div', { class: 'panel scroll-x', role: 'region', 'aria-labelledby': 'prices-h', tabindex: '0' }, prices));
  look(parts[safeGet('klick-view')] ? safeGet('klick-view') : 'sellers');
  return [h('div', { class: 'views', role: 'group', 'aria-label': t('cpViews') }, views), Object.values(parts), analogs ?? ''];
}
// The comparison as a CSV file for a spreadsheet: one row per offer and line, as the buyer sees it (suppliers stay
// numbered, no names or contacts). Russian and Kazakh use ";" and a decimal comma, as their spreadsheets expect.
// A cell that could start a formula gets a leading apostrophe. Built in the browser: nothing is sent anywhere.
function downloadComparison(r, offers, lines, only) {
  const en = state.lang === 'en';
  const sep = en ? ',' : ';';
  const amount = (minor) => {
    if (minor === null || minor === undefined) return '';
    const value = BigInt(minor);
    const abs = value < 0n ? -value : value;
    return `${value < 0n ? '-' : ''}${abs / 100n}${en ? '.' : ','}${String(abs % 100n).padStart(2, '0')}`;
  };
  const cell = (value) => {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  const rows = [[t('supplierCol'), t('lineNoCol'), t('itemName'), t('availability'), t('analog'), t('analogNoteCol'), t('qty'), t('unit'),
    t('unitPrice'), t('lineTotal'), t('itemsTotal'), t('deliveryCost'), t('total'), t('vatIncluded'), t('leadDays'), t('validUntil'), ...(state.deals ? [t('tmPayment'), t('tmWarranty'), ...COMPLETENESS.map(([key]) => t(key)), t('eqTitle'), t('eqDocument')] : [])]];
  for (const o of offers) {
    const common = [amount(o.itemsTotalMinor), o.deliveryMode === 'pickup' ? t('odPickup') : amount(o.deliveryCostMinor),
      amount(o.totalMinor), o.vatIncluded ? t('yes') : t('no'), o.leadDays, dateTimeText(o.validUntil), ...(state.deals ? [paymentText(o), warrantyText(o), ...COMPLETENESS.map(([, text]) => text(o))] : [])];
    for (const [lineNo, line] of lines) {
      const mine = (line.offers ?? []).find((x) => x.supplierNo === o.supplierNo);
      if (!mine || (only && !only.has(`${lineNo}-${o.supplierNo}`))) continue;
      rows.push([t('supplierN', { n: o.supplierNo }), lineNo, line.name, t(`av_${mine.availability}`),
        mine.analog ? t('yes') : t('no'), mine.analog ? mine.analogNote ?? '' : '',
        mine.qty ? (en ? mine.qty : String(mine.qty).replace('.', ',')) : '', unitName(line.unit),
        amount(mine.unitPriceMinor), amount(mine.lineTotalMinor), ...common,
        ...(state.deals ? [mine.analog ? pointsText(r.items.find((x) => x.lineNo === lineNo)?.specs, mine.analogParams) : '', mine.analogDocument ?? ''] : [])]);
    }
  }
  const text = '﻿' + rows.map((row) => row.map(cell).join(sep)).join('\r\n') + '\r\n';
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = h('a', { href: url, download: `klick-${r.publicNo}-${t('comparisonFile')}.csv`, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce(t('exportDone'));
}
function selectForm(id, o) {
  const form = h('form', { novalidate: true, class: 'select-form' },
    h('details', null, h('summary', { class: 'btn btn-secondary' }, t('selectOffer')),
      h('p', null, t('selectLead')), h('p', { class: 'hint' }, t('saWhyBuyer')),
      check(t('consent'), h('input', { name: 'consent', required: true })),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('confirmSelect')))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!form.consent.checked) return showErrors(form, [{ name: 'consent', message: t('errConsent') }]);
    submitting(form, async () => {
      try {
        await api('POST', `${base()}/requests/${id}/selection`, { offerId: o.id, consent: true });
      } catch (error) {
        if (error instanceof ApiError && error.body.field === 'contact') {
          showErrors(form, [{ message: t('errContact') }]);
          form.querySelector('.error-summary ul').append(h('li', null, h('a', { href: '#/company' }, t('contactTitle'))));
          return;
        }
        throw error;
      }
      route();
    });
  });
  return form;
}
// The other side may have withdrawn its consent: then the card comes without the contact.
function contactText({ contact, contactWithdrawn }) {
  if (contactWithdrawn) return t('contactWithdrawn');
  return [contact?.personName, contact?.phone, contact?.email].filter(Boolean).join(', ') || '-';
}
function selectionPanel(id, s) {
  const supplier = s.supplier ?? {};
  const outcome = h('div', { class: 'actions' });
  const choices = outcomeChoices(s.purchaseOutcome, s.result);
  if (choices.length) {
    for (const value of choices) {
      outcome.append(button(outcomeText('buyer', value), { class: 'btn btn-secondary', onclick: (event) => act(event.target, async () => {
        await api('POST', `${base()}/requests/${id}/selection/outcome`, { outcome: value });
        setFlash(t('outcomeSaved'));
      }) }));
    }
  }
  return h('section', { class: 'panel', 'aria-labelledby': 'sel-h' },
    h('h2', { id: 'sel-h' }, t('selectionTitle')),
    h('dl', { class: 'facts' },
      h('dt', null, t('company')), h('dd', null, companyName(supplier),
        supplier.verified ? [' ', h('span', { class: 'badge badge-ok' }, t('verified'))] : null),
      h('dt', null, t('contactOf')), h('dd', null, contactText(supplier)),
      h('dt', null, t('total')), h('dd', null, money(s.totalMinor)),
      h('dt', null, t('selectedAt')), h('dd', null, dateTimeText(s.selectedAt)),
      s.purchaseOutcome ? [h('dt', null, t('outcomeTitle')), h('dd', null, outcomeText('buyer', s.purchaseOutcome), s.result ? h('div', { class: 'hint' }, resultText(s.result)) : null)] : null),
    !choices.length || !can('buy') ? null : [s.purchaseOutcome ? h('p', { class: 'hint' }, t('tmFix')) : h('h3', null, t('outcomeTitle')), outcome]);
}
// C9 in the interface: the buyer gives a line, or part of its quantity, to one supplier at the price of its offer.
// Allowed while the request is open; an allocation can be cancelled with a reason until the buyer finishes the
// selection (the request closes as supplier_selected and the split is final).
function allocationPanel(id, comparison, data, open) {
  const lines = data?.lines ?? [];
  const all = data?.allocations ?? [];
  const active = all.filter((a) => a.status === 'active');
  const names = new Map(lines.map((line) => [line.lineNo, line]));
  const section = h('section', { class: 'panel', 'aria-labelledby': 'alloc-h' },
    h('h2', { id: 'alloc-h' }, t('allocTitle')),
    open ? h('p', null, t('allocLead')) : null,
    h('table', { class: 'stack' },
      h('thead', null, h('tr', null, ...[t('itemName'), t('allocRequested'), t('allocAllocated'), t('allocRemaining')]
        .map((x, i) => h('th', { scope: 'col', class: i ? 'num' : null }, x)))),
      h('tbody', null, lines.map((line) => h('tr', null,
        h('th', { scope: 'row', 'data-label': t('itemName') }, `${line.lineNo}. ${line.name}`),
        h('td', { 'data-label': t('allocRequested'), class: 'num' }, `${line.requestedQty} ${unitName(line.unit)}`),
        h('td', { 'data-label': t('allocAllocated'), class: 'num' }, `${line.allocatedQty} ${unitName(line.unit)}`),
        h('td', { 'data-label': t('allocRemaining'), class: 'num' }, `${line.remainingQty} ${unitName(line.unit)}`))))));
  if (open) section.append(allocForm(id, comparison, data));
  section.append(h('h3', null, t('allocList')));
  if (!active.length) section.append(h('p', null, t('allocNone')));
  else {
    section.append(h('table', { class: 'stack' },
      h('thead', null, h('tr', null, ...[t('itemName'), t('allocSupplier'), t('qty'), t('unitPrice'), t('lineTotal')]
        .map((x, i) => h('th', { scope: 'col', class: i > 1 ? 'num' : null }, x)), open ? h('td') : null)),
      h('tbody', null, active.map((a) => {
        const line = names.get(a.lineNo);
        return h('tr', null,
          h('th', { scope: 'row', 'data-label': t('itemName') }, `${a.lineNo}. ${line?.name ?? ''}`),
          h('td', { 'data-label': t('allocSupplier') }, t('supplierN', { n: a.supplierNo })),
          h('td', { 'data-label': t('qty'), class: 'num' }, `${a.qty} ${unitName(line?.unit)}`),
          h('td', { 'data-label': t('unitPrice'), class: 'num' }, money(a.unitPriceMinor)),
          h('td', { 'data-label': t('lineTotal'), class: 'num' }, money(a.lineTotalMinor)),
          open ? h('td', null, allocCancelForm(id, a)) : null);
      }))),
    h('p', null, h('strong', null, `${t('total')}: ${money(data.totalMinor)}`)));
  }
  const suppliers = data?.suppliers ?? [];
  if (suppliers.length) {
    section.append(h('h3', null, t('allocSuppliers')), h('dl', { class: 'facts' }, suppliers.map(({ supplierNo, supplier = {} }) => {
      return [h('dt', null, t('supplierN', { n: supplierNo })),
        h('dd', null, companyName(supplier),
          supplier.verified ? [' ', h('span', { class: 'badge badge-ok' }, t('verified'))] : null,
          h('div', null, contactText(supplier)))];
    })));
  }
  return section;
}
function allocForm(id, comparison, data) {
  const lines = (data?.lines ?? []).filter((line) => Number(line.remainingQty) > 0);
  if (!lines.length) return h('p', { class: 'notice' }, t('allocAllDone'));
  const taken = new Map();
  for (const a of data.allocations ?? []) {
    if (a.status === 'active') taken.set(`${a.offerId}:${a.lineNo}`, (taken.get(`${a.offerId}:${a.lineNo}`) ?? 0) + Number(a.qty));
  }
  const byNo = new Map((comparison?.offers ?? []).map((o) => [o.supplierNo, o]));
  const rows = new Map((comparison?.lines ?? []).map((line) => [line.lineNo, line]));
  // Offers that can take the line: active, valid, answering the current revision and priced on that line.
  const choices = (lineNo) => (rows.get(lineNo)?.offers ?? []).flatMap((x) => {
    const o = byNo.get(x.supplierNo);
    if (!o?.id || o.status === 'expired' || o.outdated || x.unitPriceMinor == null) return [];
    const left = Number(x.qty ?? 0) - (taken.get(`${o.id}:${lineNo}`) ?? 0);
    return left > 0 ? [{ id: o.id, no: x.supplierNo, price: x.unitPriceMinor, left }] : [];
  });
  const lineSelect = select('lineNo', lines.map((line) => [String(line.lineNo), `${line.lineNo}. ${line.name}`]), String(lines[0].lineNo));
  const offerSelect = h('select', { name: 'offerId' });
  const qty = input('qty', 'text', '', { inputmode: 'decimal', autocomplete: 'off' });
  const note = h('p', { class: 'hint', 'aria-live': 'polite' });
  let key = null;
  const fill = () => {
    const line = lines.find((x) => String(x.lineNo) === lineSelect.value);
    const options = choices(line.lineNo);
    offerSelect.replaceChildren(...options.map((o) => h('option', { value: o.id },
      `${t('supplierN', { n: o.no })}, ${money(o.price)} / ${unitName(line.unit)}`)));
    offerSelect.disabled = !options.length;
    note.textContent = options.length ? '' : t('allocNoOffers');
    setQty();
  };
  const setQty = () => {
    const line = lines.find((x) => String(x.lineNo) === lineSelect.value);
    const chosen = choices(line.lineNo).find((o) => o.id === offerSelect.value);
    qty.value = chosen ? String(Math.min(Number(line.remainingQty), chosen.left)) : '';
  };
  const form = h('form', { novalidate: true, class: 'alloc-form' },
    h('h3', null, t('allocGive')),
    h('div', { class: 'grid2' }, field(t('allocLineLabel'), lineSelect), field(t('allocSupplier'), offerSelect)),
    note,
    field(t('qty'), qty),
    check(t('allocConsent'), h('input', { name: 'allocConsent', required: true })),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('allocSubmit'))));
  lineSelect.addEventListener('change', fill);
  offerSelect.addEventListener('change', setQty);
  form.addEventListener('input', () => { key = null; });
  form.addEventListener('change', () => { key = null; });
  fill();
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = [];
    if (!offerSelect.value) errors.push({ name: 'offerId', message: t('allocNoOffers') });
    if (!/^\d{1,12}([.,]\d{1,3})?$/.test(qty.value.trim()) || Number(qty.value.trim().replace(',', '.')) <= 0) errors.push({ name: 'qty', message: t('errField') });
    if (!form.allocConsent.checked) errors.push({ name: 'allocConsent', message: t('errConsent') });
    if (errors.length) return showErrors(form, errors);
    // One key per attempt: a retried click repeats the same allocation instead of adding a second one.
    key ??= (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
    submitting(form, async () => {
      await api('POST', `${base()}/requests/${id}/allocations`,
        { offerId: offerSelect.value, lineNo: Number(lineSelect.value), qty: qty.value.trim().replace(',', '.'), consent: true },
        { 'Idempotency-Key': key });
      setFlash(t('allocDone'));
      route();
    });
  });
  return form;
}
function allocCancelForm(id, a) {
  const form = h('form', { novalidate: true },
    field(t('allocCancelReason'), input('cancelReason', 'text', '', { maxlength: '300', autocomplete: 'off' })),
    h('button', { type: 'submit', class: 'btn btn-secondary' }, t('allocCancel')));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (form.cancelReason.value.trim().length < 3) return showErrors(form, [{ name: 'cancelReason', message: t('errReasonShort') }]);
    submitting(form, async () => {
      await api('POST', `${base()}/requests/${id}/allocations/${a.id}/cancel`, { reason: form.cancelReason.value.trim() });
      setFlash(t('allocCancelled'));
      route();
    });
  });
  return h('details', null, h('summary', null, t('allocCancel')), form);
}
function finishPanel(id) {
  const form = h('form', { novalidate: true },
    h('p', null, t('allocFinishLead')), h('p', { class: 'hint' }, t('saWhyBuyer')),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('allocFinishSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitting(form, async () => { await api('POST', `${base()}/requests/${id}/close`, { reason: 'supplier_selected' }); setFlash(t('closed')); route(); });
  });
  return h('section', { class: 'panel', 'aria-labelledby': 'finish-h' }, h('h2', { id: 'finish-h' }, t('allocFinishTitle')), form);
}
function closePanel(id) {
  const form = h('form', { novalidate: true },
    field(t('closeReason'), select('reason', [['not_needed', t('crNotNeeded')], ['no_suitable_offers', t('crNoSuitable')], ['other', t('crOther')]], 'not_needed')),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-danger' }, t('closeSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitting(form, async () => { await api('POST', `${base()}/requests/${id}/close`, { reason: form.reason.value }); setFlash(t('closed')); route(); });
  });
  return h('details', { class: 'panel' }, h('summary', null, t('closeTitle')), form);
}

// ---------- Supplier ----------
async function feedPage(scope) {
  if (!company().isSupplier) return page(t('feedTitle'), h('p', null, t('supplierOnly')));
  const buyers = scope === 'invited' ? soon(invitingPanel()) : null;
  const [{ items }] = await Promise.all([api('GET', `${base()}/feed?scope=${scope}`), loadReference()]);
  const tabs = feedTabs(scope === 'invited' ? '#/feed/invited' : '#/feed');
  const root = page(t('feedTitle'), tabs);
  const inviting = await buyers;
  if (!items.length) {
    root.append(h('div', { class: 'panel' }, h('p', null, t('feedEmpty')), scope === 'matching' ? h('p', null, h('a', { href: '#/company' }, t('feedNoProfile'))) : null));
    append(root, [inviting]);
    return;
  }
  const filtered = listFilters(scope === 'invited' ? '/feed/invited' : '/feed', items, { groups: [['new', t('tabNew'), (r) => !r.answered && !r.declined], ['answered', t('answered'), (r) => r.answered],
    ...(state.deals ? [['declined', t('tmDeclined'), (r) => r.declined]] : [])] });
  root.append(...filtered.nodes);
  root.append(h('ul', { class: 'cards rows' }, filtered.items.map((r) => feedCard(r))));
  append(root, [inviting]);
}

/** `draft`: line entries typed for an earlier revision that the server refused (TAP-089). */
async function feedItemPage(id, draft = null) {
  // Whoever left the page or switched the company while it loads must not get the draft on another page.
  const left = (node) => draft && (!node.isConnected || draft.companyId !== state.companyId);
  const asked = soon(api('GET', `${base()}/requests/${id}/questions`).catch(() => ({ items: [] })));
  const planned = can('sell') ? soon(loadPlan()) : null, own = can('sell') ? loadOwnPrices(id) : [];
  const [requestResult, offerResult, contact] = await Promise.all([
    api('GET', `${base()}/feed/${id}`).catch((error) => { if (error instanceof ApiError && error.status === 404) return null; throw error; }),
    api('GET', `${base()}/feed/${id}/offer`).catch((error) => { if (error instanceof ApiError && error.status === 404) return null; throw error; }),
    strict() && can('sell') ? loadContact() : null, loadReference(),
  ]);
  const r = requestResult?.item ?? requestResult;
  const offer = offerResult?.offer ?? offerResult;
  if (!r && !offer) throw new ApiError(404, {});
  // A closed request is no longer in the feed: its title comes from the supplier's offer list.
  const title = r?.title ?? (await api('GET', `${base()}/offers`).then((x) => x.items.find((o) => o.requestId === id)?.title).catch(() => null));
  if (left(draft?.form)) return;
  const toForm = () => { const title = document.getElementById('offer-form-h'); if (!title) return; title.tabIndex = -1; title.focus({ preventScroll: true }); title.scrollIntoView(); };
  const feedback = offer ? soon(feedbackPanel(id, toForm)) : null, talking = offer && strict() ? soon(talksPanel(id, can('sell'))) : null, reviews = offer ? loadReviews(id) : null;
  const questions = r ? soon(questionsPanel(id, 'supplier', r.status === undefined || r.status === 'open', asked)) : null;
  const root = page(title ?? t('requestNo'));
  const heading = root.querySelector('h1');
  if (r) {
    const jump = (key, target, main) => button(t(key), { class: main ? 'btn' : 'btn btn-secondary', onclick: () => {
      const title = document.getElementById(target);
      if (!title) return go('#/plan'); // no answers left this month
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      title.scrollIntoView();
    } });
    root.append(h('p', { class: 'badges' }, dueBadge(r.offersDueAt)), h('div', { class: 'request-top' },
      can('sell') ? [jump(offer ? 'toUpdate' : 'toAnswer', 'offer-form-h', !offer || offer.outdated), jump('toQuestion', 'questions-h')] : '', saveButton({ ...r, id }) ?? ''));
  }
  if (r) append(root, [purposeNote(r), r.declined ? declinePanel(id, r, offer) : null]);
  if (offer) {
    const [ask, why] = await feedback.catch(() => []);
    append(root, [ask, myOfferPanel(id, offer), why]);
  }
  if (offer?.outcome === 'selected') {
    const contacts = await api('GET', `${base()}/feed/${id}/offer/contacts`).catch(() => null);
    const buyer = contacts?.buyer ?? contacts?.selection?.buyer ?? null;
    if (buyer) {
      root.append(h('section', { class: 'panel', 'aria-labelledby': 'buyer-h' }, h('h2', { id: 'buyer-h' }, t('buyerContact')),
        h('dl', { class: 'facts' },
          h('dt', null, t('company')), h('dd', null, companyName(buyer)),
          h('dt', null, t('contactOf')), h('dd', null, contactText(buyer)))));
    }
    // C9: the buyer gave this supplier some lines only; it sees just its own lines.
    if (contacts?.partial) {
      const names = new Map([...(r?.items ?? []), ...(contacts.allocations ?? []).filter((a) => a.name)].map((x) => [x.lineNo, x]));
      root.append(h('section', { class: 'panel', 'aria-labelledby': 'mine-h' }, h('h2', { id: 'mine-h' }, t('allocMine')),
        h('table', { class: 'stack' },
          h('thead', null, h('tr', null, ...[t('itemName'), t('qty'), t('unitPrice'), t('lineTotal')].map((x, i) => h('th', { scope: 'col', class: i ? 'num' : null }, x)))),
          h('tbody', null, (contacts.allocations ?? []).map((a) => h('tr', null,
            h('th', { scope: 'row', 'data-label': t('itemName') }, `${a.lineNo}. ${names.get(a.lineNo)?.name ?? ''}`),
            h('td', { 'data-label': t('qty'), class: 'num' }, `${a.qty} ${names.get(a.lineNo)?.unit ? unitName(names.get(a.lineNo).unit) : ''}`.trim()),
            h('td', { 'data-label': t('unitPrice'), class: 'num' }, money(a.unitPriceMinor)),
            h('td', { 'data-label': t('lineTotal'), class: 'num' }, money(a.lineTotalMinor)))))),
        h('p', null, h('strong', null, `${t('total')}: ${money(contacts.totalMinor)}`))));
    }
  }
  if (offer?.outcome === 'selected' && !strict()) append(root, [await dealPanel(id)]);
  if (talking) append(root, [await talking]);
  if (offer) await reviewsPanel(root, id, reviews);
  if (!r) {
    root.append(h('p', { class: 'notice' }, t('requestUnavailable')));
    return;
  }
  root.append(
    h('div', { class: 'panel' }, h('dl', { class: 'facts' },
      h('dt', null, t('requestNo')), h('dd', null, r.publicNo),
      h('dt', null, t('category')), h('dd', null, categoryName(r.categoryCode)),
      h('dt', null, t('city')), h('dd', null, cityName(r.cityCode)),
      h('dt', null, t('neededBy')), h('dd', null, dateText(r.neededBy)),
      h('dt', null, t('offersDueAt')), h('dd', null, dateTimeText(r.offersDueAt)),
      h('dt', null, t('deliveryMode')), h('dd', null, t({ to_buyer: 'dmToBuyer', pickup: 'dmPickup', any: 'dmAny' }[r.deliveryMode] ?? 'dmAny')),
      h('dt', null, t('paymentTerms')), h('dd', null, t({ prepay: 'ptPrepay', postpay: 'ptPostpay', on_delivery: 'ptOnDelivery', any: 'ptAny' }[r.paymentTerms] ?? 'ptAny')),
      h('dt', null, t('vatRequired')), h('dd', null, r.vatRequired ? t('yes') : t('no')),
      r.budgetMinor ? [h('dt', null, t('budget')), h('dd', null, money(r.budgetMinor))] : null,
      r.description ? [h('dt', null, t('requestDescription')), h('dd', null, r.description)] : null)),
    h('h2', null, t('secItems')),
    itemsTable(r.items ?? []));
  const plan = offer ? null : await planned, before = await own;
  if (left(heading)) return;
  append(root, [planNotice(plan), planSpent(plan) ? null : can('sell') ? offerForm(id, r, offer, contact, draft, before) : h('p', { class: 'hint' }, t('roleCannot')), r.declined ? null : declinePanel(id, r, offer)]);
  append(root, [await questions]);
  if (can('act')) root.append(h('div', { class: 'panel' }, reportForm({ requestId: id })));
}
function myOfferPanel(id, offer) {
  const status = offer.outcome ? t(`oc_${offer.outcome}`) : t(`of_${offer.status}`);
  const actions = h('div', { class: 'actions' });
  if (offer.status === 'active' && can('sell')) actions.append(chatButton({ requestId: id }, 'msgToBuyer'));
  if (offer.status === 'active' && !offer.outcome && can('sell')) {
    actions.append(button(t('withdraw'), { class: 'btn btn-danger', onclick: (event) => {
      if (!confirm(t('withdrawConfirm'))) return;
      act(event.target, async () => { await api('POST', `${base()}/feed/${id}/offer/withdraw`); setFlash(t('withdrawn')); });
    } }));
  }
  return h('section', { class: 'panel', 'aria-labelledby': 'my-offer-h' },
    h('h2', { id: 'my-offer-h' }, t('offerFormTitle')),
    h('dl', { class: 'facts' },
      h('dt', null, t('myOfferStatus')), h('dd', null, h('span', { class: `badge ${offer.outcome === 'selected' ? 'badge-ok' : ''}` }, status)),
      h('dt', null, t('total')), h('dd', null, money(offer.totalMinor)),
      h('dt', null, t('leadDays')), h('dd', null, t('leadDaysShort', { n: offer.leadDays })),
      h('dt', null, t('validUntil')), h('dd', null, dateTimeText(offer.validUntil)),
      termFacts(offer)),
    offer.outdated && offer.status === 'active' && !offer.outcome ? h('p', { class: 'notice notice-warn' }, t('outdatedMine')) : null,
    actions);
}
/**
 * What changed between two revisions, and `same`: the new number of every untouched line with its old number. A line is
 * untouched when its description, unit and quantity are; a line that only moved to another number still is.
 */
function offerRevisionChanges(before, after) {
  const alike = (a, b) => ['name', 'unit', 'brand', 'model', 'specs', 'analogsAllowed'].every((key) => a[key] === b[key]);
  const old = new Map(before.map((item) => [item.lineNo, item]));
  const same = new Map();
  const keep = (item, prior) => {
    if (!prior || !alike(item, prior) || item.qty !== prior.qty) return;
    same.set(item.lineNo, prior.lineNo);
    old.delete(prior.lineNo);
  };
  for (const item of after) keep(item, old.get(item.lineNo));
  for (const item of after) if (!same.has(item.lineNo)) keep(item, [...old.values()].find((x) => alike(item, x) && item.qty === x.qty));
  const changes = [];
  for (const item of after) {
    if (same.has(item.lineNo)) continue;
    // The same name is the same goods, wherever the line stands now; other goods under the old number replace the line.
    const named = [...old.values()].filter((x) => x.name === item.name);
    const there = old.get(item.lineNo);
    const prior = named.find((x) => x.lineNo === item.lineNo) ?? named[0] ?? (there && after.some((x) => !same.has(x.lineNo) && x.name === there.name) ? undefined : there);
    old.delete(prior?.lineNo);
    if (!prior) changes.push({ ...item, kind: 'added' });
    else if (!alike(item, prior)) changes.push({ ...item, kind: 'changed' });
    else changes.push({ ...item, kind: 'quantity', beforeQty: prior.qty, afterQty: item.qty });
  }
  return { same, changes: changes.concat([...old.values()].map((item) => ({ ...item, kind: 'removed' }))) };
}
function offerForm(id, r, offer, contact, draft, before) {
  const { companyId } = state;
  const legal = strict() ? offerConsents(id, contact) : null;
  // Prices typed on the page of the link, before there was an account (TAP-133).
  const typedBefore = !offer && !draft ? answerFor(id, r.revision) : null;
  const prior = new Map((offer?.items ?? typedBefore?.items ?? []).map((x) => [x.lineNo, x]));
  const revision = offer?.outdated && r.changesSinceOffer?.revision === offer.requestRevision ? r.changesSinceOffer : null;
  const savedChanges = new Map((revision?.items ?? []).map((x) => [x.lineNo, x]));
  const reopened = draft && draft.request.revision < r.revision;
  const compared = reopened ? offerRevisionChanges(draft.request.items, r.items) : null;
  // By line number; a removed line may share its number with a new one, so it is kept apart.
  const changes = compared ? new Map(compared.changes.filter((x) => x.kind !== 'removed').map((x) => [x.lineNo, x])) : savedChanges;
  const typed = new Map((draft?.items ?? []).map((x) => [x.lineNo, x]));
  // Draft recovery only carries line entries. General terms start fresh on the revised request.
  const start = !reopened && offer ? { deliveryMode: offer.deliveryMode, deliveryCost: fromMinor(offer.deliveryCostMinor), leadDays: offer.leadDays,
    validUntil: aktobeLocal(offer.validUntil).slice(0, 10), vatIncluded: offer.vatIncluded, comment: offer.comment,
    paymentTerms: offer.paymentTerms, prepayPercent: offer.prepayPercent, paymentDays: offer.paymentDays, warrantyMonths: offer.warrantyMonths,
    kit: offer.kit, returnDays: offer.returnDays, documents: offer.documents } : null;
  // Fields that lose their value because the buyer changed what they were about: empty, marked and listed above the form.
  const refill = [];
  const again = (label, control, group) => {
    const node = field(label, control, { hint: t('refillField') });
    node.classList.add('refill');
    refill.push({ control, label, group, hint: node.querySelector('.hint') });
    return node;
  };
  const lines = (r.items ?? []).map((item) => {
    const change = changes.get(item.lineNo);
    const savedChange = savedChanges.get(item.lineNo);
    const kept = compared ? typed.get(compared.same.get(item.lineNo)) : null;
    const p = compared ? kept : savedChange?.kind === 'changed' || savedChange?.kind === 'added' || (offer?.outdated && !revision) ? null : prior.get(item.lineNo);
    const group = `${item.lineNo}. ${item.name}`;
    const put = (label, control) => (compared && !kept ? again(label, control, group) : field(label, control));
    // A revision without parts of the order had no such field: then the whole quantity was offered.
    const qty = compared ? kept && (kept.qty ?? item.qty) : savedChange?.kind === 'quantity' && p?.qty &&
      (Number(p.qty) === Number(savedChange.beforeQty) || Number(p.qty) > Number(item.qty)) ? item.qty : p?.qty ?? item.qty;
    const block = h('fieldset', { class: 'item-block', 'data-line': item.lineNo, 'data-revision-change': change?.kind },
      h('legend', null, `${item.lineNo}. ${item.name} - ${item.qty} ${unitName(item.unit)}`),
      change ? h('p', { class: 'hint' }, change.kind === 'quantity'
        ? t('revisionQuantity', { before: change.beforeQty, after: change.afterQty })
        : t(change.kind === 'added' ? 'revisionAdded' : 'revisionChanged')) : null,
      h('div', { class: 'grid2' },
        put(t('availability'), select('availability', [['in_stock', t('av_in_stock')], ['to_order', t('av_to_order')], ['unavailable', t('av_unavailable')]],
          p?.availability ?? (compared ? '' : 'in_stock'), { placeholder: compared && !kept ? t('refillChoose') : null })),
        put(`${t('priceTenge')} (${unitName(item.unit)})`, input('price', 'text', kept ? kept.price : fromMinor(p?.unitPriceMinor), { inputmode: 'decimal', maxlength: 16 }))),
      r.partialAllowed ? put(t('offeredQty'), input('qty', 'text', qty, { inputmode: 'decimal', maxlength: 20 })) : null,
      item.analogsAllowed ? [check(t('analog'), h('input', { name: 'analog', checked: p?.analog })),
        field(t('analogNote'), input('analogNote', 'text', p?.analogNote, { maxlength: 300 })), analogFields(item, p)] : null,
      h('p', { class: 'line-total', hidden: true }));
    return block;
  });
  // An offer has to live at least until the offers close, so the buyer can compare.
  const dueDay = aktobeLocal(r.offersDueAt).slice(0, 10);
  const validDefault = [aktobeToday(10), aktobeLocal(new Date(new Date(r.offersDueAt).getTime() + 5 * 86400_000).toISOString()).slice(0, 10)].sort().at(-1);
  // What the buyer fixed in the request is not offered as a choice: the server would refuse the other one.
  const ways = [['delivery', t('odDelivery')], ['pickup', t('odPickup')]].filter(([way]) => !(r.deliveryMode === 'to_buyer' && way === 'pickup') && !(r.deliveryMode === 'pickup' && way === 'delivery'));
  const way = ways.some(([x]) => x === start?.deliveryMode) ? start.deliveryMode : ways[0][0];
  const sum = h('dl', { class: 'facts' });
  const removed = compared ? compared.changes.filter((x) => x.kind === 'removed') : [...changes.values()].filter((x) => x.kind === 'removed');
  // After a refusal the supplier gives delivery and the lead time anew: our usual figures must not pass for theirs.
  const redo = (label, control) => (reopened ? again(label, Object.assign(control, { value: '' }), t('secTerms')) : field(label, control));
  const list = h('ul');
  const todo = h('div', { class: 'notice notice-warn', 'data-refill': '' }, h('strong', null, t('refillTitle')), list);
  const terms = termFields(r, start, reopened ? draft.terms : null, again);
  // One line is quicker to type than to download.
  const fromFile = lines.length > 1 ? offerFilePanel(r, lines, () => form.dispatchEvent(new Event('change'))) : null;
  const form = h('form', { novalidate: true },
    reopened ? h('p', { class: 'notice notice-ok', role: 'status' }, t('offerRevisionOpened')) : null,
    todo, answerNote(typedBefore),
    h('p', { class: 'hint' }, t(state.invites && r.invited ? 'ivOfferLead' : 'offerLead')),
    removed.length ? h('div', { class: 'notice notice-warn revision-removed' }, h('strong', null, t('revisionRemoved')),
      h('ul', null, removed.map((x) => h('li', null, `${x.lineNo}. ${x.name}`)))) : null,
    (revision || reopened) && !changes.size && !removed.length ? h('p', { class: 'notice' }, t('revisionTermsOnly')) : null,
    fromFile?.node,
    ownPrices(before, lines, () => form.dispatchEvent(new Event('change'))),
    lines,
    h('fieldset', null, h('legend', null, t('secTerms')),
      radios(t('offerDelivery'), 'deliveryMode', ways, way),
      h('div', { class: 'grid2' },
        redo(t('deliveryCostTenge'), input('deliveryCost', 'text', start?.deliveryCost ?? (typedBefore?.deliveryCost || '0'), { inputmode: 'decimal', maxlength: 16 })),
        redo(t('leadDays'),
          input('leadDays', 'number', start?.leadDays ?? (typedBefore?.leadDays || 3), { min: 0, max: 365, inputmode: 'numeric' }))),
      terms?.node,
      field(t('validUntil'), input('validUntil', 'date', start ? start.validUntil : validDefault, { min: dueDay, max: aktobeToday(90) })),
      check(t('vatIncluded'), h('input', { name: 'vatIncluded', checked: r.vatRequired || (start?.vatIncluded ?? true), disabled: r.vatRequired })),
      r.vatRequired ? h('p', { class: 'hint' }, t('vatMust')) : null,
      field(t('comment'), h('textarea', { name: 'comment', maxlength: 1000 }, start?.comment ?? ''), { optional: true, hint: t('descriptionHint') })),
    h('section', { class: 'offer-sum', 'aria-labelledby': 'offer-sum-h' }, h('h3', { id: 'offer-sum-h' }, t('offerSum')), sum),
    legal?.node,
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, offer && offer.status === 'active' ? t('updateOffer') : t('sendOffer'))));
  // The sum as the server will count it: price by quantity, rounded to a tiyn line by line.
  const count = () => {
    let goods = 0n;
    let priced = 0;
    for (const block of lines) {
      const get = (name) => block.querySelector(`[name="${name}"]`);
      const off = get('availability').value === 'unavailable';
      for (const name of ['price', 'qty', 'analog', 'analogNote']) {
        const holder = get(name)?.closest('.field, .check');
        if (holder) holder.hidden = off || (name === 'analogNote' && !get('analog').checked);
      }
      const points = block.querySelector('[data-analog]');
      if (points) points.hidden = off || !get('analog').checked;
      const item = r.items.find((x) => x.lineNo === Number(block.dataset.line));
      const price = toMinor(get('price').value);
      const [whole, part = ''] = String(get('qty')?.value ?? item.qty).trim().replace(',', '.').split('.');
      const ok = !off && price !== null && /^\d{1,12}$/.test(whole) && /^\d{0,3}$/.test(part);
      const total = ok ? (BigInt(price) * BigInt(whole + part.padEnd(3, '0')) + 500n) / 1000n : 0n;
      if (ok) { goods += total; priced += 1; }
      const out = block.querySelector('.line-total');
      out.hidden = !ok;
      out.textContent = ok ? `${t('lineTotal')}: ${money(total)}` : '';
    }
    const pickup = form.elements.deliveryMode.value === 'pickup';
    form.deliveryCost.closest('.field').hidden = pickup;
    const delivery = pickup ? '0' : toMinor(form.deliveryCost.value || '0') ?? '0';
    sum.replaceChildren(h('dt', null, t('linesPriced')), h('dd', null, t('linesOf', { n: priced, all: lines.length })),
      h('dt', null, t('itemsTotal')), h('dd', null, money(goods)),
      h('dt', null, t('deliveryCost')), h('dd', null, pickup ? t('odPickup') : money(delivery)),
      h('dt', null, t('total')), h('dd', null, h('strong', null, money(goods + BigInt(delivery)))));
  };
  if (!offer && !reopened) form.querySelector('[name=deliveryMode]').closest('fieldset').before(ownTerms(id, form, () => form.dispatchEvent(new Event('change'))));
  form.addEventListener('input', count);
  form.addEventListener('change', count);
  count();
  // The list shows what is still empty; a field not needed any more (no goods, pickup) leaves it too.
  const missing = () => refill.filter(({ control }) => !control.value.trim() && !control.closest('.field').hidden);
  const showMissing = () => {
    const left = missing();
    for (const { control, hint } of refill) {
      const empty = left.some((x) => x.control === control);
      control.closest('.field').classList.toggle('refill', empty);
      // Hidden without moving the fields below; a screen reader no longer hears it either.
      hint.style.visibility = empty ? '' : 'hidden';
      const others = (control.getAttribute('aria-describedby') ?? '').split(' ').filter((x) => x && x !== hint.id);
      control.setAttribute('aria-describedby', [...others, ...(empty ? [hint.id] : [])].join(' '));
    }
    const link = ({ control, label }, i) => [i ? ', ' : '', h('a', { href: `#${control.id}`, onclick: (event) => { event.preventDefault(); control.focus(); } }, label)];
    list.replaceChildren(...[...new Set(left.map((x) => x.group))].map((group) => h('li', null, `${group}: `, left.filter((x) => x.group === group).map(link))));
    todo.hidden = !left.length;
  };
  form.addEventListener('change', showMissing);
  showMissing();
  let stale = false;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (stale) return;
    const errors = [];
    const left = fromFile?.waiting();
    if (left) errors.push(left);
    const items = lines.map((block) => {
      const lineNo = Number(block.dataset.line);
      const get = (name) => block.querySelector(`[name="${name}"]`);
      const availability = get('availability').value;
      const item = { lineNo, availability };
      if (availability !== 'unavailable') {
        const price = toMinor(get('price').value);
        if (price === null) errors.push({ control: get('price'), message: t('errField'), label: `${lineNo}, ${t('priceTenge')}` });
        item.unitPriceMinor = price;
        if (get('qty')) item.qty = get('qty').value.trim().replace(',', '.');
        if (get('analog')?.checked) {
          item.analog = true;
          item.analogNote = get('analogNote').value.trim();
          if (!item.analogNote) errors.push({ control: get('analogNote'), message: t('errRequired'), label: `${lineNo}, ${t('analogNote')}` });
          Object.assign(item, readAnalog(block, errors, lineNo));
        }
      }
      return item;
    });
    const deliveryCost = form.deliveryMode.value === 'pickup' ? '0' : toMinor(form.deliveryCost.value || '0');
    if (deliveryCost === null) errors.push({ control: form.deliveryCost, message: t('errField'), label: t('deliveryCostTenge') });
    if (!form.validUntil.value) errors.push({ control: form.validUntil, message: t('errRequired'), label: t('validUntil') });
    // An empty lead time would be sent as 0 days and an empty delivery cost as free delivery.
    for (const { control, label, group } of missing()) if (!errors.some((x) => x.control === control)) errors.push({ control, message: t('errRequired'), label: `${group}, ${label}` });
    const named = terms?.body(errors);
    if (legal) errors.push(...legal.errors(form));
    if (errors.length) return showItemErrors(form, errors);
    const body = { ...legal?.body(), ...named, requestRevision: r.revision, deliveryMode: form.deliveryMode.value, deliveryCostMinor: deliveryCost, leadDays: Number(form.leadDays.value),
      vatIncluded: form.vatIncluded.checked, validUntil: `${form.validUntil.value}T23:59:00+05:00`, items };
    if (form.comment.value.trim()) body.comment = form.comment.value.trim();
    const send = () => api('PUT', `${base()}/feed/${id}/offer`, body);
    submitting(form, async () => {
      try {
        await (legal ? legal.send(send) : send());
      } catch (error) {
        if (!(error instanceof ApiError) || error.body.message !== 'REQUEST_REVISION_CHANGED') throw error;
        stale = true;
        form.querySelector('button[type=submit]').remove();
        const reload = button(t('offerRevisionReload'), { onclick: async () => {
          reload.disabled = true;
          reload.parentElement.parentElement.querySelector('.error-text')?.remove();
          const typedNow = lines.map((block) => {
            const at = (name) => block.querySelector(`[name="${name}"]`);
            return { lineNo: Number(block.dataset.line), availability: at('availability').value, price: at('price').value, qty: at('qty')?.value,
              analog: at('analog')?.checked, analogNote: at('analogNote')?.value, ...readAnalog(block) };
          });
          try {
            await feedItemPage(id, { request: r, items: typedNow, terms: terms?.typed(), form, companyId });
            const title = document.getElementById('offer-form-h');
            if (title) {
              title.tabIndex = -1;
              title.focus();
            }
          } catch (error) {
            notice.append(h('p', { class: 'error-text', role: 'alert' }, errorText(error)));
            reload.disabled = false;
          }
        } });
        const notice = h('div', { class: 'notice notice-warn', 'data-offer-revision-conflict': '' },
          h('p', { role: 'alert' }, t('offerRevisionConflict')), h('div', { class: 'actions' }, reload));
        form.prepend(notice);
        reload.focus();
        return;
      }
      if (typedBefore) dropAnswer();
      setFlash(t('offerSent'));
      route();
    });
  });
  return h('section', { 'aria-labelledby': 'offer-form-h' }, h('h2', { id: 'offer-form-h' }, offer ? t('updateOffer') : t('sendOffer')), h('div', { class: 'panel' }, form));
}

async function myOffersPage() {
  if (!company().isSupplier) return page(t('offersListTitle'), h('p', null, t('supplierOnly')));
  const { items } = await api('GET', `${base()}/offers`);
  const root = page(t('offersListTitle'));
  if (!items.length) return root.append(h('p', { class: 'panel' }, t('noMyOffers')));
  const live = (o) => o.status === 'active' && !o.outcome;
  const filtered = listFilters('/offers', items, { plain: true, groups: [['update', t('tabUpdate'), (o) => live(o) && o.outdated], ['wait', t('tabWait'), (o) => live(o) && !o.outdated],
    ['selected', t('oc_selected'), (o) => o.outcome === 'selected'], ['done', t('tabDone'), (o) => !live(o) && o.outcome !== 'selected']] });
  root.append(...filtered.nodes);
  root.append(h('ul', { class: 'cards rows' }, filtered.items.map((o) => h('li', { class: 'card' },
    h('h2', null, h('a', { class: 'stretch', href: `#/feed/${o.requestId}` }, o.title)),
    h('p', { class: 'badges' }, h('span', { class: `badge ${o.outcome === 'selected' ? 'badge-ok' : ''}` }, o.outcome ? t(`oc_${o.outcome}`) : t(`of_${o.status}`)),
      live(o) && o.outdated ? h('span', { class: 'badge badge-warn' }, t('nk_revised')) : null),
    h('p', { class: 'meta' },
      h('span', null, `${t('requestNo')} ${o.publicNo}`),
      h('span', null, `${t('total')}: ${money(o.totalMinor)}`),
      h('span', null, `${t('leadDays')}: ${o.leadDays}`),
      h('span', null, `${t('validUntil')}: ${dateTimeText(o.validUntil)}`)),
    live(o) && o.outdated && can('sell') ? h('div', { class: 'actions card-actions' }, h('a', { class: 'btn btn-secondary', href: `#/feed/${o.requestId}` }, t('td_outdatedGo'), h('span', { class: 'sr-only' }, `: ${o.publicNo}`))) : null))));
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
  better_asked: 'nk_better_asked', better_answered: 'nk_better_answered', decision_asked: 'nk_decision_asked', decision_approved: 'nk_decision_approved', decision_returned: 'nk_decision_returned', guest_answered: 'nk_guest_answered',
};
function noticeTarget(n) {
  if (n.service) return n.kind === 'service_connected' && can('members') ? '#/team' : '#/company';
  if (n.approval) return versionHref(n.approval);
  if (n.kind === 'report_resolved') return '#/reports';
  if (n.kind === 'contact_confirm') return '#/privacy';
  if (n.kind.startsWith('decision_')) return reportHref(n.requestId);
  return ['offer_received', 'request_rejected', 'question_asked', 'better_answered', 'guest_answered'].includes(n.kind) ? `#/requests/${n.requestId}` : `#/feed/${n.requestId}`;
}
async function notificationsPage() {
  const box = '/v1/rfq/notifications';
  const [data, settings] = await Promise.all([api('GET', box), api('GET', `${box}/settings`)]);
  refreshUnread(data.unread);
  const list = h('ul', { class: 'cards' });
  const more = button(t('showMore'), { class: 'btn btn-secondary' });
  function item(n) {
    const link = h('a', { class: 'stretch', href: noticeTarget(n) }, [n.service ? t('sv_rfq') : n.publicNo, n.title].filter(Boolean).join('. ') || t('modReportsTitle'));
    link.addEventListener('click', async (event) => {
      event.preventDefault();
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
    });
    return h('li', { class: `card${n.readAt ? '' : ' unread'}` },
      h('p', { class: 'meta' },
        n.readAt ? null : h('span', { class: 'badge badge-brand' }, t('unread')),
        h('span', null, t(noticeKinds[n.kind] ?? 'nk_matched')),
        h('span', null, dateTimeText(n.createdAt))),
      h('h2', null, link),
      n.service ? h('p', { class: 'hint' }, t(n.kind === 'service_connected' ? 'nk_service_onWhy' : 'nk_service_offWhy')) : null);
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
      check(t('emailSelection'), input('emailSelection', 'checkbox', '', { checked: settings.emailSelection }))),
    field(t('emailLanguage'), select('locale', [['ru', 'Русский'], ['kk', 'Қазақша'], ['en', 'English']], settings.locale)),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('save'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitting(form, async () => {
      await api('PUT', `${box}/settings`, {
        locale: form.locale.value, emailNewRequests: form.emailNewRequests.checked,
        emailOffers: form.emailOffers.checked, emailSelection: form.emailSelection.checked,
      });
      announce(t('saved'));
    });
  });

  page(t('noticesTitle'),
    data.items.length ? h('div', { class: 'actions' }, readAll) : h('p', { class: 'panel' }, t('noNotices')),
    list, h('div', { class: 'actions' }, more), form);
  add(data.items);
}

// ---------- Public feed (D2) ----------
// Open to visitors without an account. The API returns a minimal projection: no buyer, contact or budget.
// TAP-084: the first page of a supplier. Requests come newest first, 100 at a time; the page itself counts and filters
// them by section, city and time, and the choice lives in the address.
const FEED_SOON = 3 * 86400_000;
const FEED_VIEWS = {
  new: (r) => Date.now() - new Date(r.publishedAt) < FEED_SOON,
  soon: (r) => new Date(r.offersDueAt) - Date.now() < FEED_SOON,
};
const GROUP_ICONS = {
  electrical: 'bolt', automation: 'bolt', fasteners: 'pin', metal: 'layers', building: 'layers', auto: 'truck', svc_logistics: 'truck', safety: 'shield', security: 'shield',
  svc_security: 'shield', it: 'screen', svc_it: 'screen', office: 'printer', printing: 'printer', cleaning: 'drop', chemicals: 'drop', paint: 'drop', plumbing: 'drop', fuel: 'drop', oilgas: 'drop',
};
const groupOf = (code) => state.ref.categories.find((c) => c.code === code)?.parentCode ?? code;
const groupIcon = (code) => icon(GROUP_ICONS[code] ?? (code.startsWith('svc_') ? 'briefcase' : 'tag'));
function publicCard(r) {
  const fact = (name, value) => h('div', null, h('dt', null, name), h('dd', null, value));
  const seller = company()?.isSupplier && can('sell');
  return h('li', { class: 'card slip' },
    h('div', { class: 'slip-head' }, h('span', { class: 'slip-icon', 'aria-hidden': 'true' }, groupIcon(groupOf(r.categoryCode))),
      h('div', null, h('h2', null, h('a', { class: 'stretch', href: `#/public/${r.publicNo}` }, r.title ?? categoryName(r.categoryCode))),
        h('p', { class: 'muted' }, categoryName(r.title ? r.categoryCode : groupOf(r.categoryCode))))),
    h('p', { class: 'badges' }, dueBadge(r.offersDueAt), FEED_VIEWS.new(r) ? h('span', { class: 'badge badge-brand' }, t('pfFresh')) : null),
    h('dl', { class: 'slip-facts' }, fact(t('city'), cityName(r.cityCode)), fact(t('items'), String(r.itemCount)), fact(t('neededBy'), dateText(r.neededBy)), fact(t('dueShort'), dateTimeText(r.offersDueAt))),
    h('div', { class: 'slip-foot' }, h('span', { class: 'muted' }, r.publicNo),
      seller ? h('div', { class: 'actions card-actions' }, h('a', { class: 'btn btn-secondary', href: `#/feed/${r.id}` }, t('td_invitedGo'), h('span', { class: 'sr-only' }, `: ${r.publicNo}`)))
        : h('span', { class: 'slip-more', 'aria-hidden': 'true' }, t('pfMore'), icon('go'))));
}
async function publicFeedPage() {
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const ref = await loadReference();
  // Words typed in the search of the front page (TAP-072).
  if (params.get('find')) return location.replace(findHash(params.get('find').trim().slice(0, 100)));
  const q = strict() ? '' : (params.get('q') ?? '').trim();
  const category = params.get('category') ?? '';
  const city = params.get('city') ?? '';
  const view = Object.hasOwn(FEED_VIEWS, params.get('show') ?? '') ? params.get('show') : '';
  const sort = params.get('sort') === 'due' ? 'due' : 'new';
  const groups = ref.categories.filter((x) => !x.parentCode);
  const address = (changes) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ q, category, city, show: view, sort: sort === 'due' ? sort : '', ...changes })) if (value) next.set(key, value);
    return `#/public${next.size ? `?${next}` : ''}`;
  };
  const load = async (before) => {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (before) query.set('before', before);
    const { items } = await api('GET', `/v1/public/requests${query.size ? `?${query}` : ''}`);
    return items;
  };
  const items = await load();
  let last = items.length;

  const filter = h('form', { class: 'panel', role: 'search', 'aria-label': t('filters') },
    strict() ? null : field(t('publicSearch'), h('input', { type: 'search', name: 'q', maxlength: '100', autocomplete: 'off', value: q, placeholder: t('catalogSearchHint') }),
      { hint: t('publicSearchHint') }),
    h('div', { class: 'grid2' },
      field(t('category'), h('select', { name: 'category' },
        h('option', { value: '' }, t('allCategories')),
        groups.map((g) => h('optgroup', { label: named(g.name) },
          h('option', { value: g.code, selected: category === g.code }, `${named(g.name)}: ${t('allCategories').toLowerCase()}`),
          ref.categories.filter((x) => x.parentCode === g.code)
            .map((leaf) => h('option', { value: leaf.code, selected: category === leaf.code }, named(leaf.name))))))),
      cityPicker('city', city, { any: true }),
      field(t('sortBy'), select('sort', [['new', t('sortNew')], ['due', t('sortDue')]], sort))),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('applyFilter')),
      address({}) === '#/public' ? null : h('a', { class: 'btn btn-quiet', href: '#/public' }, t('resetFilter'))));
  filter.addEventListener('submit', (event) => {
    event.preventDefault();
    go(address({ q: filter.elements.q?.value.trim() ?? '', category: filter.elements.category.value, city: filter.elements.city.value, sort: filter.elements.sort.value === 'due' ? 'due' : '' }));
  });
  foldFilter(filter, [category, city, sort === 'due'].filter(Boolean).length);

  const figures = h('ul', { class: 'tiles feed-tiles' });
  const sections = h('nav', { class: 'tabs', 'aria-label': t('pfSections') });
  const count = h('p', { class: 'muted', role: 'status' });
  const list = h('ul', { class: 'cards slips' });
  const more = button(t('showMore'), { class: 'btn btn-secondary' });
  const draw = () => {
    const inCategory = (r) => !category || r.categoryCode === category || groupOf(r.categoryCode) === category;
    const inCity = (r) => !city || r.cityCode === city || regionOf(r.cityCode) === city;
    const inView = (r) => !view || FEED_VIEWS[view](r);
    const near = items.filter((r) => inCategory(r) && inCity(r));
    figures.replaceChildren(...[['', 'pfAll'], ['new', 'pfNew'], ['soon', 'pfSoon']].map(([code, key]) => h('li', null,
      h('a', { class: 'tile', href: address({ show: code }), 'aria-current': code === view ? 'true' : null }, h('b', null, String(code ? near.filter(FEED_VIEWS[code]).length : near.length)), h('span', null, t(key))))));
    const open = items.filter((r) => inCity(r) && inView(r));
    const chosen = category ? groupOf(category) : '';
    const present = groups.map((g) => [g, open.filter((r) => groupOf(r.categoryCode) === g.code).length]).filter(([g, n]) => n || g.code === chosen);
    const tab = (code, mark, name, n) => h('a', { class: 'btn btn-secondary', href: address({ category: code }), 'aria-current': code === chosen ? 'true' : null }, mark, name, h('span', { class: 'tab-n' }, String(n)));
    sections.hidden = present.length < 2 && !chosen;
    sections.replaceChildren(tab('', null, t('tabAll'), open.length), ...present.map(([g, n]) => tab(g.code, groupIcon(g.code), named(g.name), n)));
    const shown = near.filter(inView);
    if (sort === 'due') shown.sort((a, b) => new Date(a.offersDueAt) - new Date(b.offersDueAt));
    list.replaceChildren(...shown.map(publicCard));
    count.textContent = shown.length ? t('publicFound', { n: shown.length }) : t('publicEmpty');
    more.hidden = last < 100;
  };
  more.addEventListener('click', async () => {
    const seen = new Set([...list.querySelectorAll('a.stretch')].map((a) => a.hash));
    more.disabled = true;
    try {
      const next = await load(items.at(-1).publishedAt);
      last = next.length;
      items.push(...next);
      draw();
    } finally { more.disabled = false; }
    [...list.querySelectorAll('a.stretch')].find((a) => !seen.has(a.hash))?.focus();
  });
  draw();
  const c = company();
  const invite = !state.me
    ? h('section', { class: 'feed-invite', 'aria-labelledby': 'feed-invite-h' }, h('div', null, h('h2', { id: 'feed-invite-h' }, t('pfGuestTitle')), h('p', null, t('pfGuest'))),
      h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/signup' }, t('toSignup')), h('a', { class: 'btn btn-secondary', href: '#/login' }, t('loginSubmit'))))
    : c?.isSupplier ? h('p', null, h('a', { href: '#/feed' }, t('pfMine'))) : null;
  page(t('publicTitle'), h('p', { class: 'feed-lead' }, t('publicLead')), !state.me && state.legal?.hold ? h('p', { class: 'notice notice-warn' }, t('lgHold')) : null, invite, figures, sections, filter, count, list, h('div', { class: 'actions' }, more),
    strict() ? h('p', { class: 'hint' }, t('lgFeedNote'), ' ', t('lgFeedMore')) : null);
}
async function publicRequestPage(publicNo) {
  let r;
  try {
    [r] = await Promise.all([api('GET', `/v1/public/requests/${publicNo}`), loadReference()]);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
    return page(t('notFoundTitle'), h('p', null, t('publicNotFound')), h('p', null, h('a', { href: '#/public' }, t('toPublic'))));
  }
  const c = company();
  const answer = h('section', { class: 'panel', 'aria-labelledby': 'answer-h' }, h('h2', { id: 'answer-h' }, t('answerTitle')));
  if (!state.me) {
    answer.append(h('p', null, t('answerGuest')), h('div', { class: 'actions' },
      h('a', { class: 'btn', href: '#/signup' }, t('toSignup')), h('a', { class: 'btn btn-secondary', href: '#/login' }, t('loginSubmit'))));
  } else if (c?.isSupplier) {
    answer.append(h('div', { class: 'actions' }, h('a', { class: 'btn', href: `#/feed/${r.id}` }, t('answerSupplier'))));
  } else {
    answer.append(h('p', null, t('answerNotSupplier')), h('p', null, h('a', { href: '#/company' }, t('navCompany'))));
  }
  page(r.title ?? categoryName(r.categoryCode),
    h('p', null, h('a', { href: '#/public' }, t('toPublic'))),
    h('p', { class: 'badges' }, dueBadge(r.offersDueAt)),
    h('p', { class: 'notice' }, t('lgFeedNote')),
    h('div', { class: 'panel' }, h('dl', { class: 'facts' },
      h('dt', null, t('requestNo')), h('dd', null, r.publicNo),
      h('dt', null, t('category')), h('dd', null, categoryName(r.categoryCode)),
      h('dt', null, t('city')), h('dd', null, cityName(r.cityCode)),
      h('dt', null, t('neededBy')), h('dd', null, dateText(r.neededBy)),
      h('dt', null, t('offersDueAt')), h('dd', null, dateTimeText(r.offersDueAt)),
      r.deliveryMode ? [h('dt', null, t('deliveryMode')), h('dd', null, t({ to_buyer: 'dmToBuyer', pickup: 'dmPickup', any: 'dmAny' }[r.deliveryMode] ?? 'dmAny'))] : null,
      r.vatRequired === undefined ? null : [h('dt', null, t('vatRequired')), h('dd', null, r.vatRequired ? t('yes') : t('no'))],
      h('dt', null, t('publishedAt')), h('dd', null, dateTimeText(r.publishedAt)))),
    h('h2', null, t('secItems')),
    itemsTable(r.items ?? []),
    answer);
}

// ---------- Moderation ----------
async function moderationPage() {
  let items;
  try {
    ({ items } = await api('GET', '/v1/moderation/requests'));
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return page(t('modTitle'), h('div', { class: 'notice notice-warn' }, t('modNeedFactor')), h('p', null, h('a', { class: 'btn btn-secondary', href: '#/moderator-factor' }, t('factorOpen'))));
    }
    throw error;
  }
  await loadReference();
  const root = page(t('modTitle'), modTabs('requests'));
  if (!items.length) return root.append(h('p', { class: 'panel' }, t('modEmpty')));
  for (const r of items) {
    const reject = h('form', { novalidate: true },
      field(t('rejectReason'), h('textarea', { name: 'reason', maxlength: 500, required: true }), { hint: t('rejectHint') }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-danger' }, t('reject'))));
    reject.addEventListener('submit', (event) => {
      event.preventDefault();
      if ([...reject.reason.value.trim()].length < 3) return showErrors(reject, [{ name: 'reason', message: t('rejectHint') }]);
      submitting(reject, async () => {
        await api('POST', `/v1/moderation/requests/${r.id}/decision`, { decision: 'reject', reason: reject.reason.value.trim() });
        setFlash(t('rejected'));
        route();
      });
    });
    root.append(h('article', { class: 'panel', 'aria-labelledby': `mod-${r.id}` },
      h('h2', { id: `mod-${r.id}` }, r.title),
      h('p', { class: 'meta' }, h('span', null, r.publicNo), h('span', null, r.company), h('span', null, categoryName(r.categoryCode)), h('span', null, cityName(r.cityCode))),
      r.description ? h('p', null, r.description) : null,
      itemsTable((r.items ?? []).map((x) => ({ ...x, qty: String(x.qty).replace(/\.?0+$/, '') }))),
      h('div', { class: 'actions' }, button(t('approve'), { onclick: (event) => act(event.target, async () => {
        await api('POST', `/v1/moderation/requests/${r.id}/decision`, { decision: 'approve' });
        setFlash(t('approved'));
      }) })),
      h('details', null, h('summary', { class: 'btn btn-quiet' }, t('reject')), reject)));
  }
}

// ---------- Team, invitations, BIN, block and appeal (M4-M6, ADR-0003) ----------
const TEAM_ROLES = ['admin', 'member', 'procurement', 'sales', 'viewer'];
const roleName = (role) => t(`role_${role}`);
async function teamPage() {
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
      h('td', { 'data-label': t('email') }, m.email, m.me ? [' ', h('span', { class: 'badge badge-brand' }, t('teamYou'))] : null),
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
      out.replaceChildren(h('div', { class: 'notice notice-ok', role: 'status' },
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
      identityForm.prepend(h('div', { class: 'notice notice-ok', role: 'status' }, t('saved')));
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
      h('dl', { class: 'facts' }, ['owner', ...TEAM_ROLES].map((role) => [h('dt', null, roleName(role)), h('dd', null, t(`roleHint_${role}`))]))));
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
    block.blocked ? h('p', null, h('span', { class: 'badge badge-warn' }, t('companyBlocked')), ` ${dateTimeText(block.blockedAt)}`) : null,
    block.blocked ? h('p', null, `${t('blockReasonShown')}: ${block.reason}`) : null,
    last ? h('p', null, `${t('appealStatus')}: ${t(`ap_${last.status}`)}${last.decisionReason ? `. ${last.decisionReason}` : ''}`) : null,
    form ?? (block.blocked && !last ? h('p', { class: 'hint' }, t('appealOwnerAdmin')) : null));
}
async function invitePage(token) {
  if (!state.me) {
    keepInvite(`#/invite/${token}`);
    return page(t('inviteAcceptTitle'), h('p', { class: 'panel' }, t('inviteSignIn')),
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
// M6: risk signals are only a reason to look; the moderator decides with a reason and may block the company.
async function riskQueuePage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/risk'), t('modRiskTitle'));
  if (!data) return;
  const root = page(t('modRiskTitle'), modTabs('risk'), h('p', null, t('modRiskLead')));
  if (!data.items.length) return root.append(h('p', { class: 'panel' }, t('modRiskEmpty')));
  for (const s of data.items) {
    const form = h('form', { novalidate: true, class: 'decision' },
      radios(t('reportDecision'), 'decision', [['dismiss', t('riskDismiss')], ['confirm', t('riskConfirm')]], 'dismiss'),
      check(t('decisionBlock'), h('input', { name: 'blockCompany' })),
      field(t('decisionReason'), h('textarea', { name: 'decisionReason', maxlength: 500, rows: 2 }), { hint: t('decisionReasonHint') }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('decisionSubmit'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const decision = form.querySelector('input[name="decision"]:checked')?.value ?? 'dismiss';
      const blockCompany = form.blockCompany.checked;
      const errors = [];
      if ([...form.decisionReason.value.trim()].length < 3) errors.push({ name: 'decisionReason', message: t('decisionReasonHint') });
      if (decision === 'dismiss' && blockCompany) errors.push({ name: 'decision', message: t('decisionDismissPlain') });
      if (errors.length) return showErrors(form, errors);
      if (blockCompany && !confirm(t('blockConfirm'))) return;
      submitting(form, async () => {
        await api('POST', `/v1/moderation/risk/${s.id}/decision`, { decision, reason: form.decisionReason.value.trim(), blockCompany });
        setFlash(t('decisionSaved'));
        route();
      });
    });
    root.append(h('article', { class: 'panel', 'aria-labelledby': `risk-${s.id}` },
      h('h2', { id: `risk-${s.id}` }, t(`risk_${s.rule}`)),
      h('dl', { class: 'facts' },
        h('dt', null, t('reportAbout')), h('dd', null, s.company.legalName,
          s.company.verified ? [' ', h('span', { class: 'badge badge-ok' }, t('verified'))] : null,
          s.company.blocked ? [' ', h('span', { class: 'badge badge-warn' }, t('companyBlocked'))] : null),
        h('dt', null, t('riskScore')), h('dd', null, t('riskScoreText', { n: s.score, total: s.company.totalScore })),
        h('dt', null, t('riskEvidence')), h('dd', null, Object.entries(s.evidence ?? {}).map(([k, v]) => `${t(`ev_${k}`)}: ${v}`).join(', ') || '-'),
        h('dt', null, t('reportFiledAt')), h('dd', null, dateTimeText(s.createdAt))),
      form));
  }
}
async function appealQueuePage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/appeals'), t('modAppealsTitle'));
  if (!data) return;
  const root = page(t('modAppealsTitle'), modTabs('appeals'));
  if (!data.items.length) return root.append(h('p', { class: 'panel' }, t('modAppealsEmpty')));
  for (const a of data.items) {
    const form = h('form', { novalidate: true, class: 'decision' },
      radios(t('reportDecision'), 'decision', [['lift', t('appealLift')], ['keep', t('appealKeep')]], 'keep'),
      field(t('decisionReason'), h('textarea', { name: 'decisionReason', maxlength: 500, rows: 2 }), { hint: t('decisionReasonHint') }),
      h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('decisionSubmit'))));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if ([...form.decisionReason.value.trim()].length < 3) return showErrors(form, [{ name: 'decisionReason', message: t('decisionReasonHint') }]);
      submitting(form, async () => {
        await api('POST', `/v1/moderation/appeals/${a.id}/decision`, {
          decision: form.querySelector('input[name="decision"]:checked')?.value ?? 'keep', reason: form.decisionReason.value.trim() });
        setFlash(t('decisionSaved'));
        route();
      });
    });
    root.append(h('article', { class: 'panel', 'aria-labelledby': `appeal-${a.id}` },
      h('h2', { id: `appeal-${a.id}` }, a.company.legalName),
      h('dl', { class: 'facts' },
        h('dt', null, t('blockReasonShown')), h('dd', null, a.block.reason),
        h('dt', null, t('blockedAt')), h('dd', null, dateTimeText(a.block.blockedAt)),
        h('dt', null, t('appealText')), h('dd', null, a.text),
        h('dt', null, t('reportFiledAt')), h('dd', null, dateTimeText(a.createdAt))),
      form));
  }
}

// ---------- Reports and trust (C7) ----------
const REPORT_CATEGORIES = ['restricted', 'fake', 'personal_data', 'spam', 'fraud', 'contacts', 'rules', 'other'];
const REPORT_TARGETS = { offerId: 'offer', requestId: 'request', supplierOfferId: 'supplier', questionId: 'question', reviewId: 'review' };
// A company reports an offer on its own request (buyer) or a request it can see or answered (supplier). The company
// itself cannot be named: the moderator sees who is behind the target. One open report per target.
function reportForm(target) {
  const kind = REPORT_TARGETS[Object.keys(target)[0]];
  const form = h('form', { novalidate: true },
    h('p', { class: 'hint' }, t('reportLead')),
    field(t('reportCategory'), select('category', REPORT_CATEGORIES.map((code) => [code, t(`rc_${code}`)]), '', { required: true, placeholder: t('reportChoose') })),
    field(t('reportDetails'), h('textarea', { name: 'details', maxlength: 1000, rows: 3 }), { hint: t('reportDetailsHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('reportSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['category']);
    if ([...form.details.value.trim()].length < 10) errors.push({ name: 'details', message: t('reportDetailsHint') });
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      const result = await api('POST', `${base()}/reports`, { ...target, category: form.category.value, details: form.details.value.trim() });
      setFlash(result?.created === false ? t('reportAlready') : t('reportFiled'));
      route();
    });
  });
  return h('details', { class: 'report' }, h('summary', null, t(`lgReport_${kind}`)), form);
}
async function companyReportsPage() {
  const { items } = await api('GET', `${base()}/reports`);
  const root = page(t('reportsTitle'), h('p', null, t('reportsLead')));
  if (!items.length) return root.append(h('p', { class: 'panel' }, t('reportsEmpty')));
  root.append(h('table', { class: 'stack panel' },
    h('thead', null, h('tr', null, ...[t('requestNo'), t('reportTarget'), t('reportCategory'), t('reportStatus'), t('reportFiledAt')].map((x) => h('th', { scope: 'col' }, x)))),
    h('tbody', null, items.map((r) => h('tr', null,
      h('td', { 'data-label': t('requestNo') }, r.publicNo ?? '-'),
      h('td', { 'data-label': t('reportTarget') }, [t(`lgTarget_${r.target}`), r.name].filter(Boolean).join(': ')),
      h('td', { 'data-label': t('reportCategory') }, t(`rc_${r.category}`)),
      h('td', { 'data-label': t('reportStatus') }, h('span', { class: `badge ${r.status === 'open' ? 'badge-warn' : ''}` }, t(`rs_${r.status}`))),
      h('td', { 'data-label': t('reportFiledAt') }, dateTimeText(r.createdAt)))))));
}

// Moderator pages need a session with a confirmed second factor; without it the API answers 403.
function modTabs(current) {
  return h('nav', { class: 'tabs', 'aria-label': t('modTabs') },
    [['requests', '#/moderation', 'modTabRequests'], ['matching', '#/moderation/matching', 'modTabMatching'], ['reviews', '#/moderation/reviews', 'modTabReviews'], ['companies', '#/moderation/companies', 'modTabCompanies'], ['reports', '#/moderation/reports', 'modTabReports'], ['risk', '#/moderation/risk', 'modTabRisk'],
      ['appeals', '#/moderation/appeals', 'modTabAppeals'], ['review-appeals', '#/moderation/review-appeals', 'lgModReviewAppeals'], ['privacy', '#/moderation/privacy', 'lgModPrivacy'], ['plans', '#/moderation/plans', 'modTabPlans'], ['metrics', '#/moderation/metrics', 'modTabMetrics']]
      .map(([key, href, label]) => h('a', { href, class: 'btn btn-secondary', 'aria-current': key === current ? 'page' : null }, t(label))));
}
async function moderatorOnly(load, title) {
  try {
    return await load();
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      page(title, h('div', { class: 'notice notice-warn' }, t('modNeedFactor')), h('p', null, h('a', { class: 'btn btn-secondary', href: '#/moderator-factor' }, t('factorOpen'))));
      return null;
    }
    throw error;
  }
}
// P1 (069): open requests and the suppliers that suit each, scored by rules with every part shown. The operator
// decides and invites; nothing is sent automatically.
const MATCH_PARTS = ['category', 'location', 'keywords', 'responses', 'speed', 'verification', 'contacts'];
async function matchingPage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/requests?status=open'), t('matchTitle'));
  if (!data) return;
  await loadReference();
  const root = page(t('matchTitle'), modTabs('matching'), h('p', null, t('matchLead')));
  if (!data.items.length) return root.append(h('p', { class: 'panel' }, t('matchEmpty')));
  for (const r of data.items) {
    const holder = h('div');
    const load = button(t('matchShow'), { class: 'btn btn-secondary', 'aria-controls': `match-${r.id}` });
    holder.id = `match-${r.id}`;
    load.addEventListener('click', async () => {
      load.disabled = true;
      try {
        const { items } = await api('GET', `/v1/moderation/requests/${r.id}/suppliers`);
        holder.replaceChildren(items.length ? h('ol', { class: 'cards' }, items.map((s) => matchCard(r, s))) : h('p', { class: 'panel' }, t('matchNone')));
        load.hidden = true;
        announce(t('matchFound', { n: items.length }));
      } catch (error) {
        load.disabled = false;
        holder.replaceChildren(h('div', { class: 'notice notice-warn', role: 'alert' }, errorText(error)));
      }
    });
    root.append(h('article', { class: 'panel', 'aria-labelledby': `mr-${r.id}` },
      h('h2', { id: `mr-${r.id}` }, r.title),
      h('p', { class: 'meta' }, h('span', null, r.publicNo), h('span', null, r.company), h('span', null, categoryName(r.categoryCode)),
        h('span', null, cityName(r.cityCode)), h('span', null, `${t('dueShort')}: ${dateTimeText(r.offersDueAt)}`),
        h('span', null, `${t('matchInvitations')}: ${r.invitations}`)),
      state.invites && isClosed(r) ? h('p', { class: 'hint' }, t('ivOperator')) : [h('div', { class: 'actions' }, load), holder]));
  }
}
function matchCard(r, s) {
  const invite = button(s.invited ? t('matchInvited') : t('matchInvite'), { class: 'btn', disabled: s.invited });
  invite.addEventListener('click', async () => {
    invite.disabled = true;
    try {
      await api('POST', `/v1/moderation/requests/${r.id}/invitations`, { supplierCompanyId: s.companyId });
      invite.textContent = t('matchInvited');
      announce(t('matchInviteDone', { name: s.legalName }));
    } catch (error) {
      invite.disabled = false;
      invite.closest('li').append(h('div', { class: 'notice notice-warn', role: 'alert' }, errorText(error)));
    }
  });
  return h('li', { class: 'card' },
    h('h3', null, s.legalName),
    h('p', { class: 'meta' }, h('strong', null, t('matchScore', { n: s.score })), h('span', null, t(`vs_${s.verification}`)),
      h('span', null, t({ region: 'matchRegion', country: 'matchCountry' }[s.serviceArea] ?? 'matchCity')), s.delivery ? h('span', null, t('matchDelivery')) : null,
      s.rating?.count ? h('span', null, ratingText(s.rating)) : null),
    h('details', null, h('summary', null, t('matchWhy')),
      h('dl', { class: 'facts' }, MATCH_PARTS.map((part) => [h('dt', null, t(`matchPart_${part}`)), h('dd', null, `${Math.round(Number(s.parts[part]) * 100)}%`)]))),
    h('div', { class: 'actions' }, invite));
}

// ---------- Reviews of confirmed participants (P1, migration 070) ----------
// Only the sides of a selection or a line allocation write: the buyer about the supplier, the supplier about the
// buyer. One review per request and side; a correction keeps the earlier version. Under three reviews there is no figure.
function ratingText(rating) {
  return rating.average === null || rating.average === undefined
    ? t('lgRatingFew')
    : t('ratingAverage', { avg: Number(rating.average).toFixed(1).replace('.', state.lang === 'en' ? '.' : ','), n: rating.count });
}
const loadReviews = (id) => api('GET', `${base()}/reviews/requests/${id}`).catch(() => null);
async function reviewsPanel(root, id, loaded) {
  const data = await loaded;
  if (!data?.items?.length) return;
  const section = h('section', { class: 'panel', 'aria-labelledby': 'rev-h' }, h('h2', { id: 'rev-h' }, t('reviewTitle')), h('p', { class: 'hint' }, t('reviewLead')));
  for (const item of data.items) {
    const name = item.subjectName;
    const block = h('div', { class: 'review' }, h('h3', null, name));
    if (item.review) {
      append(block, [h('p', null, h('strong', null, t('reviewYours', { n: item.review.rating }))),
        item.review.body ? h('p', null, item.review.body) : null,
        item.review.hidden ? h('p', { class: 'notice notice-warn' }, t('reviewHidden')) : null,
        ownReview(item, can(item.side === 'buyer' ? 'buy' : 'sell'), reviewFields)]);
    } else if (can(item.side === 'buyer' ? 'buy' : 'sell')) {
      block.append(reviewForm(id, item));
    }
    section.append(block);
  }
  root.append(section);
}
const reviewFields = (v) => [
  field(t('reviewRating'), select('rating', [5, 4, 3, 2, 1].map((n) => [String(n), t(`rate_${n}`)]), v ? String(v.rating) : '', { required: true, placeholder: t('reviewChoose') })),
  field(t('reviewBody'), h('textarea', { name: 'body', maxlength: 1000, rows: 3 }, v?.body ?? ''), { hint: t('reviewBodyHint'), optional: true })];
function reviewForm(id, item) {
  const form = h('form', { novalidate: true },
    reviewFields(null),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('reviewSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['rating']);
    const body = form.body.value.trim();
    if (body && [...body].length < 3) errors.push({ name: 'body', message: t('reviewBodyHint') });
    if (errors.length) return showErrors(form, errors);
    submitting(form, async () => {
      await api('POST', `${base()}/reviews/requests/${id}`, { subjectCompanyId: item.subjectCompanyId, rating: Number(form.rating.value), body: body || null });
      setFlash(t('reviewSaved'));
      route();
    });
  });
  return form;
}
async function companyReviewsPage() {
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
async function reviewQueuePage() {
  const data = await moderatorOnly(() => api('GET', '/v1/moderation/reviews'), t('modReviewsTitle'));
  if (!data) return;
  const root = page(t('modReviewsTitle'), modTabs('reviews'), h('p', null, t('modReviewsLead')));
  if (!data.items.length) return root.append(h('p', { class: 'panel' }, t('modReviewsEmpty')));
  for (const v of data.items) {
    const card = h('article', { class: 'panel', 'aria-labelledby': `rv-${v.id}` },
      h('h2', { id: `rv-${v.id}` }, `${v.author} - ${v.subject}`),
      h('p', { class: 'meta' }, h('strong', null, t('reviewStars', { n: v.rating })), h('span', null, v.requestNo),
        h('span', null, t(v.side === 'buyer' ? 'reviewFromBuyer' : 'reviewFromSupplier')), h('span', null, dateTimeText(v.createdAt))),
      v.body ? h('p', null, v.body) : null);
    if (v.hiddenAt) card.append(h('p', { class: 'notice notice-warn' }, `${t('reviewHiddenAt', { date: dateTimeText(v.hiddenAt) })}: ${v.hiddenReason}`));
    else {
      const form = h('form', { novalidate: true },
        field(t('reviewHideReason'), h('textarea', { name: 'reason', maxlength: 500, rows: 2, required: true }), { hint: t('reviewHideHint') }),
        h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-danger' }, t('reviewHide'))));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if ([...form.reason.value.trim()].length < 3) return showErrors(form, [{ name: 'reason', message: t('reviewHideHint') }]);
        submitting(form, async () => {
          await api('POST', `/v1/moderation/reviews/${v.id}/hide`, { reason: form.reason.value.trim() });
          setFlash(t('reviewHiddenDone'));
          route();
        });
      });
      card.append(h('details', null, h('summary', null, t('reviewHide')), form));
    }
    root.append(card);
  }
}

// Company checks: a moderator approves a company (its requests then open without moderation) or returns it with a reason.
async function companyQueuePage() {
  const status = new URLSearchParams(location.hash.split('?')[1] ?? '').get('status');
  const state_ = ['pending', 'approved', 'rejected'].includes(status) ? status : 'pending';
  const data = await moderatorOnly(() => api('GET', `/v1/moderation/company-verifications?status=${state_}`), t('modCompaniesTitle'));
  if (!data) return;
  const root = page(t('modCompaniesTitle'), modTabs('companies'),
    h('p', { class: 'actions' }, ['pending', 'approved', 'rejected'].map((s) =>
      h('a', { class: 'btn btn-quiet', href: `#/moderation/companies?status=${s}`, 'aria-current': s === state_ ? 'true' : null }, t(`vs_${s}`)))));
  if (!data.items.length) return root.append(h('p', { class: 'panel' }, t('modCompaniesEmpty')));
  for (const c of data.items) {
    const card = h('article', { class: 'panel', 'aria-labelledby': `vc-${c.companyId}` },
      h('h2', { id: `vc-${c.companyId}` }, companyName(c)),
      h('dl', { class: 'facts' },
        c.commercialName ? [h('dt', null, t('commercialName')), h('dd', null, c.commercialName)] : null,
        h('dt', null, t('verifySubmittedAt')), h('dd', null, c.submittedAt ? dateTimeText(c.submittedAt) : '-'),
        c.decidedAt ? [h('dt', null, t('reportDecision')), h('dd', null, `${t(`vs_${c.status}`)}, ${dateTimeText(c.decidedAt)}${c.reason ? `: ${c.reason}` : ''}`)] : null));
    if (c.status === 'pending') {
      const reject = h('form', { novalidate: true },
        field(t('verifyRejectReason'), h('textarea', { name: 'verifyReason', maxlength: 1000, required: true }), { hint: t('verifyRejectHint') }),
        h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-danger' }, t('reject'))));
      reject.addEventListener('submit', (event) => {
        event.preventDefault();
        if ([...reject.verifyReason.value.trim()].length < 3) return showErrors(reject, [{ name: 'verifyReason', message: t('verifyRejectHint') }]);
        submitting(reject, async () => {
          await api('PATCH', `/v1/moderation/company-verifications/${c.companyId}`, { decision: 'rejected', reason: reject.verifyReason.value.trim() });
          setFlash(t('verifyRejected'));
          route();
        });
      });
      card.append(h('div', { class: 'actions' }, button(t('approve'), { onclick: (event) => act(event.target, async () => {
        await api('PATCH', `/v1/moderation/company-verifications/${c.companyId}`, { decision: 'approved' });
        setFlash(t('verifyApproved'));
      }) })), h('details', null, h('summary', { class: 'btn btn-quiet' }, t('reject')), reject));
    }
    root.append(card);
  }
}
async function reportQueuePage() {
  const status = new URLSearchParams(location.hash.split('?')[1] ?? '').get('status');
  const state_ = ['open', 'resolved', 'dismissed'].includes(status) ? status : 'open';
  const data = await moderatorOnly(() => api('GET', `/v1/moderation/reports?status=${state_}`), t('modReportsTitle'));
  if (!data) return;
  const root = page(t('modReportsTitle'), modTabs('reports'),
    h('p', { class: 'actions' }, ['open', 'resolved', 'dismissed'].map((s) =>
      h('a', { class: 'btn btn-quiet', href: `#/moderation/reports?status=${s}`, 'aria-current': s === state_ ? 'true' : null }, t(`rs_${s}`)))));
  if (!data.items.length) return root.append(h('p', { class: 'panel' }, t('modReportsEmpty')));
  for (const r of data.items) {
    const subject = r.subject ?? {};
    const card = h('article', { class: 'panel', 'aria-labelledby': `rep-${r.id}` },
      h('h2', { id: `rep-${r.id}` }, `${t(`rc_${r.category}`)}: ${t(`lgTarget_${r.target}`)}`),
      h('dl', { class: 'facts' },
        h('dt', null, t('requestNo')), h('dd', null, [r.publicNo, r.requestTitle].filter(Boolean).join(' - ')),
        h('dt', null, t('reportFrom')), h('dd', null, r.reporter?.legalName ?? '-'),
        h('dt', null, t('reportAbout')), h('dd', null, subject.legalName ?? '-',
          subject.verified ? [' ', h('span', { class: 'badge badge-ok' }, t('verified'))] : null,
          subject.blocked ? [' ', h('span', { class: 'badge badge-warn' }, t('companyBlocked'))] : null,
          h('div', { class: 'hint' }, t('openReportsN', { n: subject.openReports ?? 0 }))),
        r.content ? [h('dt', null, t('lgReported')), h('dd', null, r.content)] : null,
        h('dt', null, t('reportDetails')), h('dd', null, r.details),
        h('dt', null, t('reportFiledAt')), h('dd', null, dateTimeText(r.createdAt)),
        r.dueAt ? [h('dt', null, t('lgDue')), h('dd', null, dateTimeText(r.dueAt), r.overdue ? [' ', h('span', { class: 'badge badge-warn' }, t('lgOverdue'))] : null)] : null,
        r.decidedAt ? [h('dt', null, t('reportDecision')), h('dd', null, `${t(`rs_${r.status}`)}, ${dateTimeText(r.decidedAt)}: ${r.decisionReason ?? ''}`)] : null));
    if (r.status === 'open') {
      if (r.target === 'offer' && r.offerId) card.append(offerAccessForm(r));
      card.append(decisionForm(r));
    }
    if (subject.companyId) card.append(blockForm(subject));
    root.append(card);
  }
}
// The offer is read only for an open report about it, with a reason of 10+ characters; every read is logged.
function offerAccessForm(r) {
  const out = h('div', { 'aria-live': 'polite' });
  const form = h('form', { novalidate: true },
    field(t('offerAccessReason'), input('accessReason', 'text', '', { maxlength: '500', autocomplete: 'off' }), { hint: t('offerAccessHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('offerAccessSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if ([...form.accessReason.value.trim()].length < 10) return showErrors(form, [{ name: 'accessReason', message: t('offerAccessHint') }]);
    submitting(form, async () => {
      const o = await api('POST', `/v1/moderation/offers/${r.offerId}/access`, { reportId: r.id, reason: form.accessReason.value.trim() });
      out.replaceChildren(h('dl', { class: 'facts' },
        h('dt', null, t('myOfferStatus')), h('dd', null, t(`of_${o.status}`)),
        h('dt', null, t('total')), h('dd', null, money(o.totalMinor)),
        h('dt', null, t('leadDays')), h('dd', null, t('leadDaysShort', { n: o.leadDays })), termFacts(o),
        o.comment ? [h('dt', null, t('comment')), h('dd', null, o.comment)] : null),
      h('table', { class: 'stack' },
        h('thead', null, h('tr', null, ...[t('itemName'), t('availability'), t('qty'), t('unitPrice'), t('lineTotal')].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', null, (o.items ?? []).map((x) => h('tr', null,
          h('td', { 'data-label': t('itemName') }, String(x.lineNo), x.analog ? ` (${t('analog')}${x.analogNote ? `: ${x.analogNote}` : ''})` : ''),
          h('td', { 'data-label': t('availability') }, t(`av_${x.availability}`)),
          h('td', { 'data-label': t('qty') }, x.qty || '-'),
          h('td', { 'data-label': t('unitPrice') }, money(x.unitPriceMinor)),
          h('td', { 'data-label': t('lineTotal') }, money(x.lineTotalMinor)))))));
      form.closest('details').open = true;
    });
  });
  return h('details', null, h('summary', null, t('offerAccessOpen')), form, out);
}
function decisionForm(r) {
  const form = h('form', { novalidate: true, class: 'decision' },
    radios(t('reportDecision'), 'decision', [['resolve', t('decisionResolve')], ['dismiss', t('decisionDismiss')]], 'resolve'),
    ['offer', 'question', 'review'].includes(r.target) ? check(t(r.target === 'offer' ? 'decisionHideOffer' : 'lgHideContent'), h('input', { name: 'hideOffer' })) : null,
    check(t('decisionBlock'), h('input', { name: 'blockCompany' })),
    field(t('decisionReason'), h('textarea', { name: 'decisionReason', maxlength: 500, rows: 2 }), { hint: t('decisionReasonHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('decisionSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const decision = form.querySelector('input[name="decision"]:checked')?.value ?? 'resolve';
    const hideOffer = Boolean(form.hideOffer?.checked);
    const blockCompany = form.blockCompany.checked;
    const errors = [];
    if ([...form.decisionReason.value.trim()].length < 3) errors.push({ name: 'decisionReason', message: t('decisionReasonHint') });
    if (decision === 'dismiss' && (hideOffer || blockCompany)) errors.push({ name: 'decision', message: t('decisionDismissPlain') });
    if (errors.length) return showErrors(form, errors);
    if (blockCompany && !confirm(t('blockConfirm'))) return;
    submitting(form, async () => {
      await api('POST', `/v1/moderation/reports/${r.id}/decision`, { decision, reason: form.decisionReason.value.trim(), hideOffer, blockCompany });
      setFlash(t('decisionSaved'));
      route();
    });
  });
  return form;
}
// A moderator blocks or unblocks a company directly too; both need a reason, the history stays.
function blockForm(subject) {
  const lift = Boolean(subject.blocked);
  const form = h('form', { novalidate: true },
    field(t('blockReason'), input('blockReason', 'text', '', { maxlength: '500', autocomplete: 'off' }), { hint: t('decisionReasonHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: lift ? 'btn btn-secondary' : 'btn btn-danger' }, t(lift ? 'unblockSubmit' : 'blockSubmit'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if ([...form.blockReason.value.trim()].length < 3) return showErrors(form, [{ name: 'blockReason', message: t('decisionReasonHint') }]);
    if (!lift && !confirm(t('blockConfirm'))) return;
    submitting(form, async () => {
      await api('POST', `/v1/moderation/companies/${subject.companyId}/${lift ? 'unblock' : 'block'}`, { reason: form.blockReason.value.trim() });
      setFlash(t(lift ? 'unblocked' : 'blocked'));
      route();
    });
  });
  return h('details', null, h('summary', null, t(lift ? 'unblockOpen' : 'blockOpen')), form);
}
async function metricsPage() {
  const m = await moderatorOnly(() => api('GET', '/v1/moderation/metrics'), t('modMetricsTitle'));
  if (!m) return;
  await loadReference();
  const share = (x) => (x === null || x === undefined ? '-' : `${Math.round(Number(x) * 100)}%`);
  // Decimals with a comma in ru and kk, as in money().
  const num = (x) => (x === null || x === undefined ? '-' : state.lang === 'en' ? String(x) : String(x).replace('.', ','));
  const group = (title, rows) => h('section', { class: 'panel' }, h('h2', null, title),
    h('dl', { class: 'facts' }, rows.map(([key, value]) => [h('dt', null, t(key)), h('dd', null, value)])));
  const root = page(t('modMetricsTitle'), modTabs('metrics'), h('p', { class: 'hint' }, `${t('metricsAt')}: ${dateTimeText(m.generatedAt)}`));
  root.append(
    group(t('metricsRequests'), [['mPublished', num(m.requests?.published)], ['mLast7', num(m.requests?.last7Days)], ['mLast30', num(m.requests?.last30Days)],
      ['mOpen', num(m.requests?.open)], ['mPending', num(m.requests?.pendingModeration)]]),
    group(t('metricsOffers'), [['mWithOffer', num(m.offers?.requestsWithOffer)], ['mWith3', num(m.offers?.requestsWith3Offers)], ['mShare', share(m.offers?.shareWithOffer)],
      ['mAverage', num(m.offers?.averagePerRequest)], ['mMedianHours', num(m.offers?.medianHoursToFirstOffer)]]),
    group(t('metricsOutcomes'), [['mSelected', num(m.outcomes?.selected)], ['mPurchased', num(m.outcomes?.purchased)], ['mNotPurchased', num(m.outcomes?.notPurchased)],
      ...(state.deals ? [['mConfirmed', num(m.outcomes?.confirmed)], ['mDiffers', num(m.outcomes?.differs)]] : []),
      ['mClosedNoSelection', num(m.outcomes?.closedWithoutSelection)]]),
    group(t('metricsCompanies'), [['mBuyers', num(m.companies?.buyers)], ['mSuppliers', num(m.companies?.suppliers)], ['mActiveSuppliers', num(m.companies?.suppliersActive30Days)],
      ['mBlocked', num(m.companies?.blocked)], ['mOpenReports', num(m.reports?.open)]]));
  const pilot = await safeGet('/v1/moderation/pilot');
  if (pilot) {
    const took = (x) => (x.hours === null ? t('plFew', { n: x.n }) : t('plHours', { hours: num(x.hours), n: x.n }));
    root.append(pilot.companies ? group(t('plTitle'), [['plCompanies', num(pilot.companies)], ['plActive', num(pilot.active30Days)], ['plBack', num(pilot.cameBack)],
      ['plRequests', num(pilot.requests)], ['plOffers', num(pilot.offers)], ['mWith3', num(pilot.requestsWith3Offers)], ['plToDecision', took(pilot.requestToDecision)],
      ['plResearches', `${num(pilot.researchesFixed)} / ${num(pilot.researches)}`], ['plToReport', took(pilot.researchToReport)],
      ['plDocuments', `${num(pilot.documentsConfirmed)} / ${num(pilot.documentsUploaded)}`], ['plPaid', `${num(pilot.suppliersPaid)} / ${num(pilot.suppliers)}`], ['plCalls', num(pilot.paidCalls)]])
      : h('section', { class: 'panel' }, h('h2', null, t('plTitle')), h('p', null, t('plNone'))));
    root.append(h('section', { class: 'panel' }, h('h2', null, t('plPlans')), h('p', { class: 'hint' }, t('plPlansHint')),
      h('table', { class: 'stack' }, h('thead', null, h('tr', null, ...['plPlan', 'plPrice', 'plLimits'].map((x) => h('th', { scope: 'col' }, t(x))))),
        h('tbody', null, pilot.plans.map((x) => h('tr', null, h('td', { 'data-label': t('plPlan') }, t(`plan_${x.code}`)),
          h('td', { 'data-label': t('plPrice') }, x.priceMinor === null ? t('plTalk') : money(x.priceMinor), x.approved ? null : h('div', { class: 'hint' }, t('plGuess'))),
          h('td', { 'data-label': t('plLimits') }, Object.entries(x.limits).map(([key, n]) => `${t(`plLimit_${key}`)}: ${n ?? t('plNoLimit')}`).join(', '))))))));
  }
  const top = m.categories30Days ?? [];
  if (top.length) {
    root.append(h('section', { class: 'panel' }, h('h2', null, t('metricsCategories')),
      h('table', { class: 'stack' },
        h('thead', null, h('tr', null, ...[t('category'), t('mRequests'), t('mWithOffer')].map((x, i) => h('th', { scope: 'col', class: i ? 'num' : null }, x)))),
        h('tbody', null, top.map((c) => h('tr', null,
          h('td', { 'data-label': t('category') }, categoryName(c.code)),
          h('td', { 'data-label': t('mRequests'), class: 'num' }, num(c.requests)),
          h('td', { 'data-label': t('mWithOffer'), class: 'num' }, num(c.withOffer))))))));
  }
}

// ---------- Pilot transfer (C10) ----------
// The operator gives the person a one-time code by the person's own channel. The person pastes it here (the code is
// never put in a link), sees what the pilot kept, and confirms for a company they own. Nothing moves without that.
async function transferPage() {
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
  const facts = h('dl', { class: 'facts' },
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

// ---------- Moderator second factor ----------
// The same API as the operator cabinet: a one-time connection (or recovery) code from the administrator gives a key
// for an authenticator app; a 6-digit code from the app confirms it and starts a moderator session. Recovery codes
// are shown once, right after the first confirmation.
async function loadAccess(asked) {
  state.access = state.me ? await (asked ?? api('GET', '/v1/moderation/access')).catch(() => null) : null;
}
async function factorPage() {
  await loadAccess();
  const access = state.access;
  if (!access?.mfa) return page(t('factorTitle'), h('p', { class: 'panel' }, t('factorNotModerator')));
  if (access.mfa === 'verified') {
    return page(t('factorTitle'), h('div', { class: 'notice notice-ok' }, t('factorVerified')),
      h('p', null, h('a', { class: 'btn', href: '#/moderation' }, t('modTitle'))));
  }
  const root = page(t('factorTitle'), h('p', null, t('factorLead')));
  if (access.mfa === 'verify') return root.append(h('div', { class: 'panel' }, factorVerifyForm(false)));
  const keyBox = h('div', { 'aria-live': 'polite' });
  const showKey = (secret) => {
    keyBox.replaceChildren(h('section', { class: 'panel', 'aria-labelledby': 'factor-key-h' },
      h('h2', { id: 'factor-key-h', tabindex: '-1' }, t('factorKeyTitle')),
      h('p', null, t('factorKeyLead')),
      h('p', null, h('code', { class: 'factor-key' }, secret.replace(/(.{4})/g, '$1 ').trim())),
      factorVerifyForm(true)));
    keyBox.querySelector('h2').focus();
  };
  if (access.mfa === 'confirm') {
    // The key was issued in this session: the API gives it again without a code.
    const { secret } = await api('POST', '/v1/auth/moderator-factor/setup', { code: '' });
    root.append(keyBox);
    return showKey(secret);
  }
  const codeInput = input('connectCode', 'text', '', { autocomplete: 'off', spellcheck: 'false', maxlength: '80' });
  const form = h('form', { novalidate: true },
    field(t('factorConnectCode'), codeInput, { hint: t('factorConnectHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('factorConnect'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!codeInput.value.trim()) return showErrors(form, [{ name: 'connectCode', message: t('errRequired') }]);
    submitting(form, async () => {
      try {
        const { secret } = await api('POST', '/v1/auth/moderator-factor/setup', { code: codeInput.value.trim() });
        form.closest('.panel').hidden = true;
        showKey(secret);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return showErrors(form, [{ name: 'connectCode', message: t('factorBadCode') }]);
        throw error;
      }
    });
  });
  root.append(h('div', { class: 'panel' }, form), keyBox);
}
function factorVerifyForm(first) {
  const code = input('factorCode', 'text', '', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', pattern: '[0-9]{6}' });
  const form = h('form', { novalidate: true },
    field(t('factorCode'), code, { hint: t('factorCodeHint') }),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t(first ? 'factorConfirm' : 'factorSignIn'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code.value.trim())) return showErrors(form, [{ name: 'factorCode', message: t('factorCodeHint') }]);
    submitting(form, async () => {
      try {
        const result = await api('POST', '/v1/auth/moderator-factor/verify', { code: code.value.trim() });
        await loadAccess();
        renderNav(location.hash.slice(1).split('?')[0]);
        if (result?.recoveryCodes?.length) return showRecovery(result.recoveryCodes);
        setFlash(t('factorVerified'));
        go('#/moderation');
      } catch (error) {
        if (error instanceof ApiError && error.status === 401 && state.me) return showErrors(form, [{ name: 'factorCode', message: t('factorBadCode') }]);
        throw error;
      }
    });
  });
  return form;
}
// Shown once: the API keeps only their hashes.
function showRecovery(codes) {
  page(t('factorRecoveryTitle'),
    h('div', { class: 'notice notice-warn' }, t('factorRecoveryLead')),
    h('ol', { class: 'panel factor-codes' }, codes.map((x) => h('li', null, h('code', null, x)))),
    h('p', null, h('a', { class: 'btn', href: '#/moderation' }, t('factorRecoverySaved'))));
}

// ---------- Start ----------
function applyLang() {
  document.documentElement.lang = state.lang;
  for (const node of document.querySelectorAll('[data-t]')) node.textContent = t(node.dataset.t);
  for (const node of document.querySelectorAll('[data-label]')) node.setAttribute('aria-label', t(node.dataset.label));
  for (const a of document.querySelectorAll('.top .logo, .top-links a[href^="/"], .foot-pages a[href^="/"]')) {
    const [path, part] = a.getAttribute('href').split('#');
    a.setAttribute('href', path.split('?')[0] + (state.lang === 'ru' ? '' : `?lang=${state.lang}`) + (part ? `#${part}` : ''));
  }
  document.getElementById('top-find-q').placeholder = t('catalogSearchHint');
  loadTexts();
}
async function start() {
  state.lang = pickLang();
  try { (await loadLanguage(state.lang))(); } catch {
    main().replaceChildren(h('p', null, 'Страница не загрузилась. Проверьте связь и обновите её. / Бет жүктелмеді. Байланысты тексеріп, бетті жаңартыңыз.'));
    return;
  }
  applyLang();
  setupAccount();
  setupSide();
  setupDock();
  setupInstall();
  renderAccount();
  renderLangPicker();
  let ready = false; // a link pressed before the session is known waits for it
  document.addEventListener('keydown', (event) => { if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.code === 'KeyK' && state.me) { event.preventDefault(); openQuick(); } });
window.addEventListener('hashchange', () => { accOpen = false; if (langOpen) setLangOpen(false); syncFind(); if (ready) route(); });
  setupCatalog();
  setupFind();
  syncFind();
  // The skip link moves focus without changing the route (WCAG 2.4.1).
  document.querySelector('.skip').addEventListener('click', (event) => { event.preventDefault(); main().focus(); });
  try {
    const inside = document.body.dataset.in !== undefined; // said by the server when the browser has a session
    const me = api('GET', '/v1/auth/me'), companies = inside ? api('GET', '/v1/companies') : null;
    for (const early of [me, companies, loadReference()]) early?.catch(() => {}); // read below, after the legal settings
    await loadLegal();
    renderFooter();
    await loadSession(me, inside, companies);
  } catch (error) {
    page(t('errServer'), h('p', null, errorText(error)));
    return;
  }
  ready = started = true;
  route();
}
start();
