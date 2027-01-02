// Klick D1 (TAP-031): the critical path of a request on the real API, in Russian, Kazakh and English.
// Plain ES module, no build step, served by the API at /app (same origin, session cookie, strict CSP).
// The DOM is built with h(), never from HTML strings, so text from the API cannot become markup.
import { announce, append, badge, box, button, check, emptyBox, factList, failedBox, field, foldFilter, h, icon, input, nextId, noteBox, radios, required, safeGet, safeSet, select, showErrors, t, tabBar } from './ui.js';
import { companyTabs, drawCrumbs, dueBadge, homePage, openQuick, renderSide, setupSide, showUnread, side, steps, withReveal } from './cabinet.js';
import { dropAllUnfinished, dropAnswer, keepList, keptInvite } from './early.js';
import { installed, installPage, setupInstall } from './install.js';
import { FIELD_LABELS, LANGS, loadLanguage, withTexts } from './language.js';
import { legalError, legalHelp, legalText, loadLegal, loadPerson, renderFooter, signupConsents, strict } from './legal.js';
import { loadPlans, pickedPlan, planName } from './plans.js';
import { hasResearch } from './preparation.js';
import { connection, connectionBody, connectionErrors, connectPage, inCabinet, opened, serviceError } from './service.js';

export {
  act, api, ApiError, ask, base, can, categoryName, cityName, cityPicker, company, companyLetter, companyName, companySwitch, dateText, dateTimeText,
  errorText, fromB64, go, home, itemsTable, keepInvite, lastStatus, loadAccess, loadCompanies, loadReference, main, money, named, page, passkeyError,
  passkeysSupported, placeName, refreshUnread, renderNav, route, seen, setFlash, signOut, soon, state, submitting, toB64, unitName,
};

const state = { lang: 'ru', me: null, companies: [], companyId: null, ref: null };

// TAP-197: the same preference is used on the front page and in both cabinets.
// A failed storage read or write must never prevent using the site.
let theme = safeGet('klick-theme') === 'dark' ? 'dark' : 'light';
document.documentElement.dataset.theme = theme;
function syncThemeControls() {
  for (const node of document.querySelectorAll('[data-theme-toggle]')) {
    node.setAttribute('aria-pressed', String(theme === 'dark'));
    node.setAttribute('aria-label', t('themeDark'));
    node.title = t('themeDark');
  }
}
function applyTheme(next, save = false) {
  theme = next === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  if (save) safeSet('klick-theme', theme);
  syncThemeControls();
}
function toggleTheme() { applyTheme(theme === 'dark' ? 'light' : 'dark', true); }
function setupTheme() {
  for (const node of document.querySelectorAll('[data-theme-toggle]')) node.addEventListener('click', toggleTheme);
  window.addEventListener('storage', (event) => {
    if (event.key === 'klick-theme' || event.key === null) applyTheme(safeGet('klick-theme'));
  });
}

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
const named = (value) => (value && typeof value === 'object' ? value[state.lang] ?? value.ru ?? '' : value ?? '');

// ---------- DOM ----------
const main = () => document.getElementById('main');
let flash = null;
function setFlash(text, kind = 'ok') { flash = { text, kind }; }

/** The catalogue and the search belong to the open requests (TAP-188): that page takes them in, and they go back before the next one is drawn. */
let searchRow = null;
function backToHeader() {
  searchRow ??= [document.querySelector('.top-search'), document.getElementById('catalog')];
  if (searchRow[0].parentElement !== document.querySelector('.top')) document.querySelector('.top').append(...searchRow);
}

/** Renders a page: title, content, focus on the heading (WCAG 2.4.3) and the document title (2.4.2). */
function page(title, ...content) {
  backToHeader();
  const heading = h('h1', { tabindex: '-1' }, title);
  const root = main();
  document.body.classList.remove('is-login', 'has-acc', 'is-starting');
  waiting(false);
  root.replaceChildren();
  if (flash) {
    root.append(noteBox({ kind: flash.kind, role: 'status' }, flash.text));
    flash = null;
  }
  // The head of a page (TAP-188): a line above the title, the title, a line under it; the main actions beside them.
  const over = [], under = [], beside = [];
  content = content.filter((c) => c !== null && c !== undefined && c !== false && c !== '');
  while (content[0] instanceof HTMLElement && content[0].matches('.over, p.muted, p.meta, .actions:not(form *)')) {
    const x = content.shift();
    if (x.matches('.over')) over.push(x); else if (!x.matches('.actions')) under.push(x); else if (x.childElementCount) beside.push(x);
  }
  append(root, [h('div', { class: 'head' }, h('div', { class: 'head-text' }, over, heading, under), beside), companyTabs(), ...content]);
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
/** TAP-186: what the first page is known to need is asked together with the settings of the site, and read once. */
const ahead = new Map();
async function ask(method, path, options) {
  const early = method === 'GET' ? ahead.get(path) : null;
  if (early) {
    ahead.delete(path);
    const answer = await early.catch(() => null);
    if (answer?.ok) return answer;
  }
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
/**
 * Where (TAP-087): a field that opens a list. Aktobe Region first, then the cities of republican significance, then the
 * other regions; a region unfolds to its cities. The choice is a radio of the form, so form.<name>.value works as usual.
 * With `any` the whole country and a whole region can be chosen too (a filter).
 */
function cityPicker(name, value, { any = false, hint } = {}) {
  const { regions, cities } = state.ref;
  const id = nextId();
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

function apiErrors(form, error) {
  const name = error instanceof ApiError && error.status === 400 ? error.body.field : null;
  showErrors(form, [{ name: name !== 'contact' && FIELD_LABELS[name] ? name : null, message: errorText(error) }]);
  const help = legalHelp(error);
  if (help) form.querySelector('.error-summary ul').append(h('li', null, help));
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
let textsComing = null;
const loadTexts = () => (textsComing = readTexts());
async function readTexts() {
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
    doc.current ? null : noteBox('', t('docOld')),
    state.lang === 'en' && doc.lang !== 'en' ? h('p', { class: 'hint' }, t('lgOnlyRu')) : null,
    h('div', { class: 'panel doc narrow', lang: doc.lang }, legalText(doc.body)));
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
const wideCatalog = () => matchMedia('(min-width: 768px)').matches;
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
// and sign-out for a member. The language has its own drop-down beside it (TAP-040); the display preference is independent (TAP-197).
// Escape, a click outside or moving focus out of a drop-down closes it.
let accOpen = false;
let langOpen = false;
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
  if (!state.me) {
    accOpen = false;
    return accountBox().replaceChildren(h('a', { class: 'btn btn-ghost', id: 'top-login', href: '#/login' }, t('navLogin')), h('a', { class: 'btn', id: 'top-signup', href: '#/signup' }, t('topBegin')));
  }
  const c = state.me ? company() : null;
  const name = c ? c.commercialName || c.legalName : '';
  const letter = companyLetter(name || state.me?.email || '?');
  const toggle = h('button', {
    type: 'button', id: 'acc-toggle', class: 'acc-toggle is-user', 'aria-expanded': String(accOpen),
    'aria-controls': 'acc-panel', 'aria-label': t('accMenu'), onclick: () => { if (langOpen) setLangOpen(false); setAccOpen(!accOpen); },
  }, h('span', { class: 'acc-avatar', 'aria-hidden': 'true' }, letter));

  const top = h('div', { class: 'acc-top acc-who' },
    h('span', { class: 'acc-avatar acc-avatar-lg', 'aria-hidden': 'true' }, letter),
    h('span', { class: 'acc-who-text' }, h('b', null, name || state.me.email), name ? h('span', null, state.me.email) : null));
  const item = (href, iconName, text) => h('li', null, h('a', { href }, icon(iconName), text));
  const mod = state.access?.mfa;
  const links = c || mod ? h('ul', { class: 'acc-list' },
    c?.isBuyer && can('buy', c) ? item('#/new', 'plus', t('topCreate')) : null,
    c ? item('#/company', 'briefcase', t('navCompany')) : null,
    c ? item('#/team', 'users', t('navTeam')) : null,
    mod ? item(state.access.mfa === 'verified' ? '#/moderation' : '#/moderator-factor', 'shield', t('navModeration')) : null) : null;
  const phone = installed() ? null : item('#/install', 'phone', t('inMenu'));
  const themeItem = h('li', { class: 'theme-account-item' }, h('button', {
    type: 'button', class: 'theme-toggle theme-menu', 'data-theme-toggle': '', 'aria-pressed': String(theme === 'dark'), 'aria-label': t('themeDark'), title: t('themeDark'), onclick: toggleTheme,
  }, icon('moon', 'theme-moon'), icon('sun', 'theme-sun'), t('themeDark')));
  const out = h('ul', { class: 'acc-list' }, themeItem, item('#/privacy', 'user', t('lgTitle')), item('#/security', 'lock', t('navSecurity')), phone, h('li', null,
    h('button', { type: 'button', onclick: () => signOut() }, icon('exit'), t('logout'))));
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
async function findHash(words) {
  // Guests do not see titles (TAP-051), so words cannot search them: a number opens its request, words their section and city.
  if (strict() && words) {
    const number = /^om-\d{4}-\d{6}$/i.exec(words);
    if (number || !state.ref) return number ? `#/public/${words.toUpperCase()}` : '#/public';
    const { placeAndGoods } = await import('./categories.js');
    const next = new URLSearchParams(Object.entries(placeAndGoods(state.ref, words)).filter(([, value]) => value));
    return `#/public${next.size ? `?${next}` : ''}`;
  }
  return words ? `#/public?q=${encodeURIComponent(words)}` : '#/public';
}
function setupFind() {
  const form = document.getElementById('top-find');
  const input = document.getElementById('top-find-q');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const words = input.value.trim();
    closeCatalog();
    go(await findHash(words).catch(() => '#/public'));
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
async function signOut() {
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
  const menu = document.getElementById('top-menu'), links = document.getElementById('top-links');
  const showLinks = (open, back) => { links.classList.toggle('is-open', open); menu.setAttribute('aria-expanded', String(open)); if (back) menu.focus(); };
  menu.addEventListener('click', () => showLinks(menu.getAttribute('aria-expanded') !== 'true'));
  links.addEventListener('click', (event) => { if (event.target.closest('a')) showLinks(false); });
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && links.classList.contains('is-open')) showLinks(false, true); });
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
// TAP-160, TAP-186: the first load carries the open requests, the sign-in and the overview. Every other page comes with its file when it is opened.
const lateFiles = {
  requests: () => import('./requests.js'),
  offers: () => import('./offers.js'),
  feed: () => import('./feed.js'),
  mygoods: () => import('./mygoods.js'),
  settings: () => import('./settings.js'),
  moderation: () => import('./moderation.js'),
  founder: () => import('./founder.js'),
  benefit: () => import('./benefit.js'),
  agreements: () => import('./agreements.js'),
  invites: () => import('./invites.js'),
  workflow: () => import('./workflow.js'),
  decision: () => import('./decision.js'),
  approvals: () => import('./approvals.js'),
  analytics: () => import('./analytics.js'),
  research: () => import('./research.js'),
  'research-docs': () => import('./research-docs.js'),
  'research-start': () => import('./research-start.js'),
  search: () => import('./search.js'),
  'research-groups': () => import('./research-groups.js'),
  goodscheck: () => import('./goodscheck.js'),
  goods: () => import('./goods.js'),
  'research-history': () => import('./research-history.js'),
};
const bring = (file) => withTexts(() => { askWith(file); return lateFiles[file](); });
const late = (file, name, ...more) => Object.assign(async (m) => {
  const mine = turn, loaded = await bring(file).catch(newer);
  if (mine === turn) await loaded[name](...m.slice(1), ...more); // the person may have gone elsewhere meanwhile
}, { file });
/** The site was updated while this tab stood open: the new file does not fit the old ones. The tab loads the site again, once. */
function newer(error) {
  const again = 'klick-newer';
  let was = true;
  try { was = Boolean(sessionStorage.getItem(again)); sessionStorage.setItem(again, '1'); } catch { /* private mode: the page says it did not open */ }
  if (!(error instanceof SyntaxError) || was) throw error;
  location.reload();
  return never;
}
/** Files a late file reads itself: asked for together with it, not one after another. The test compares the list with the imports. */
const WITH = {
  requests: ['agreements', 'deals', 'shared', 'analogs', 'specs', 'answers', 'requirements', 'ask', 'compare', 'decision', 'guests', 'workflow', 'dock', 'invites', 'paste', 'reqcheck', 'nomenclature', 'unfinished', 'categories', 'evidence', 'copilot', 'intent'],
  feed: ['invites', 'shared', 'answers', 'guests', 'agreements', 'requirements', 'deals', 'intent'],
  mygoods: ['paste', 'shared', 'sheet', 'agreements', 'prices', 'deals'],
  offers: ['agreements', 'deals', 'shared', 'analogs', 'specs', 'answers', 'requirements', 'dock', 'invites', 'guests', 'offerfile', 'sheet', 'paste', 'prices', 'desk', 'feed', 'intent'],
  settings: ['agreements', 'deals', 'shared', 'dock', 'papers', 'requirements'],
  moderation: ['deals', 'shared', 'agreements', 'requirements'],
  agreements: ['deals', 'shared'],
  invites: ['answers', 'shared', 'agreements', 'deals', 'requirements', 'guests'],
  workflow: ['agreements', 'deals', 'shared', 'decision', 'guests', 'answers', 'requirements', 'evidence', 'copilot', 'specs'],
  decision: ['agreements', 'deals', 'shared', 'guests', 'answers', 'requirements', 'workflow', 'evidence', 'copilot', 'specs'],
  approvals: ['shared', 'agreements', 'deals'],
  research: ['analogs', 'specs', 'approvals', 'shared', 'agreements', 'deals', 'describe', 'ask', 'prices', 'requests', 'answers', 'requirements', 'compare', 'decision', 'guests', 'workflow', 'dock', 'invites', 'paste', 'reqcheck', 'nomenclature', 'unfinished', 'categories', 'research-docs', 'need', 'speccheck', 'statistics', 'evidence', 'copilot', 'intent'],
  'research-docs': ['need', 'categories', 'paste', 'prices', 'shared', 'agreements', 'deals'],
  'research-start': ['categories', 'need', 'paste', 'research-docs', 'prices', 'shared', 'agreements', 'deals', 'research-groups', 'approvals', 'requests', 'analogs', 'specs', 'answers', 'requirements', 'ask', 'compare', 'decision', 'guests', 'workflow', 'dock', 'invites', 'reqcheck', 'nomenclature', 'unfinished', 'sheet', 'evidence', 'copilot', 'intent'],
  search: ['categories', 'need', 'paste', 'requests', 'agreements', 'deals', 'shared', 'analogs', 'specs', 'answers', 'requirements', 'ask', 'compare', 'decision', 'guests', 'workflow', 'dock', 'invites', 'reqcheck', 'nomenclature', 'unfinished', 'statistics', 'evidence', 'copilot', 'intent'],
  'research-groups': ['approvals', 'shared', 'agreements', 'deals', 'categories', 'need', 'paste', 'requests', 'analogs', 'specs', 'answers', 'requirements', 'ask', 'compare', 'decision', 'guests', 'workflow', 'dock', 'invites', 'reqcheck', 'nomenclature', 'unfinished', 'research-docs', 'prices', 'sheet', 'evidence', 'copilot', 'intent'],
  goods: ['nomenclature', 'paste', 'requests', 'agreements', 'deals', 'shared', 'analogs', 'specs', 'answers', 'requirements', 'ask', 'compare', 'decision', 'guests', 'workflow', 'dock', 'invites', 'reqcheck', 'unfinished', 'categories', 'evidence', 'copilot', 'intent'],
  goodscheck: ['nomenclature', 'paste', 'prices', 'research-groups', 'approvals', 'shared', 'agreements', 'deals', 'categories', 'need', 'requests', 'analogs', 'specs', 'answers', 'requirements', 'ask', 'compare', 'decision', 'guests', 'workflow', 'dock', 'invites', 'reqcheck', 'unfinished', 'research-docs', 'sheet', 'evidence', 'copilot', 'intent'],
  'research-history': ['price-lists', 'prices', 'purchases', 'paste', 'shared', 'agreements', 'deals', 'sheet'],
  analytics: ['shared', 'agreements', 'deals'],
  founder: ['moderation', 'shared', 'deals', 'requirements', 'agreements'],
};
const asked = new Set();
function askWith(file) {
  for (const name of WITH[file] ?? []) {
    if (asked.has(name)) continue;
    asked.add(name);
    document.head.append(h('link', { rel: 'modulepreload', href: new URL(`./${name}.js`, import.meta.url).href }));
  }
}
let fetched = false;
/** They come in the background to those who may need them, so the first press does not wait. */
function fetchLate() {
  const c = company();
  if (fetched || !c || !opened(c) || navigator.connection?.saveData) return;
  fetched = true;
  const mine = ['settings', ...(c.isSupplier ? ['offers'] : []), ...(c.isBuyer ? ['workflow', 'requests', 'decision', 'approvals', 'invites', 'goods'] : []),
    ...(hasResearch(c) ? ['analytics', 'research', 'research-docs', 'research-start', 'search', 'research-groups', 'goodscheck', 'research-history'] : [])];
  setTimeout(() => { for (const file of mine) bring(file).catch(() => { fetched = false; }); }, 1000);
}
const routes = [
  [/^\/login$/, () => loginPage(), { guest: true }],
  [/^\/signup$/, () => signupPage(), { guest: true }],
  [/^\/reset$/, () => resetPage(), { guest: true }],
  [/^\/company\/new$/, () => companyNewPage(), { noCompany: true }],
  [/^\/home$/, () => homePage()],
  [/^\/saved$/, late('feed', 'feedPage', 'saved')],
  [/^\/my-goods$/, late('mygoods', 'myGoodsPage')],
  [/^\/analytics$/, late('analytics', 'analyticsPage')],
  [/^\/company$/, late('settings', 'companyPage')],
  [/^\/research$/, () => moved('#/purchases')],
  [/^\/research\/new$/, late('research-start', 'researchStartPage')],
  [/^\/research\/search(?:\/([0-9a-f-]{36}))?$/, late('search', 'searchPage')],
  [/^\/research\/approvals$/, late('approvals', 'approvalsPage')],
  [/^\/research\/smart$/, late('research-history', 'priceListsPage', true)],
  [/^\/research\/smart\/demo$/, late('research-history', 'smartDemoPage')],
  [/^\/research\/history$/, late('research-history', 'historyPage')],
  [/^\/research\/history\/summary$/, late('research-history', 'historySummaryPage')],
  [/^\/research\/history\/prices$/, late('research-history', 'priceListsPage')],
  [/^\/research\/history\/add$/, late('research-history', 'historyLoadPage')],
  [/^\/research\/history\/([0-9a-f]{32})$/, late('research-history', 'historyGoodsPage')],
  [/^\/goods$/, late('goods', 'goodsPage')],
  [/^\/research\/list$/, late('goodscheck', 'nomenclaturePage')],
  [/^\/research\/groups\/new$/, late('research-groups', 'groupFormPage')],
  [/^\/research\/groups\/([0-9a-f-]{36})$/, late('research-groups', 'groupPage')],
  [/^\/research\/groups\/([0-9a-f-]{36})\/add$/, late('research-groups', 'groupFormPage')],
  [/^\/research\/groups\/([0-9a-f-]{36})\/v\/(\d{1,3})$/, late('research-groups', 'groupVersionPage')],
  [/^\/research\/groups\/([0-9a-f-]{36})\/doc\/([0-9a-f-]{36})$/, late('research-docs', 'researchDocumentPage', true)],
  [/^\/research\/([0-9a-f-]{36})\/doc\/([0-9a-f-]{36})$/, late('research-docs', 'researchDocumentPage')],
  [/^\/research\/([0-9a-f-]{36})$/, late('research', 'researchPage')],
  [/^\/research\/([0-9a-f-]{36})\/v\/(\d{1,3})$/, late('research', 'researchVersionPage')],
  [/^\/purchases$/, late('workflow', 'purchasesPage')],
  [/^\/requests$/, () => moved('#/purchases')],
  [/^\/suppliers$/, late('invites', 'suppliersPage')],
  [/^\/suppliers\/([0-9a-f-]{36})$/, late('invites', 'supplierPage')],
  [/^\/request-invite\/([A-Za-z0-9_-]{43})$/, late('invites', 'requestInvitePage'), { open: true }],
  [/^\/new$/, late('workflow', 'newPurchasePage')],
  [/^\/requests\/new$/, late('requests', 'requestFormPage', null)],
  [/^\/requests\/([0-9a-f-]{36})\/edit$/, late('requests', 'requestFormPage')],
  [/^\/requests\/([0-9a-f-]{36})\/repeat$/, late('requests', 'repeatPage')],
  [/^\/requests\/([0-9a-f-]{36})\/decision$/, late('decision', 'decisionPage')],
  [/^\/requests\/([0-9a-f-]{36})\/report$/, late('decision', 'reportPage')],
  [/^\/requests\/([0-9a-f-]{36})$/, late('requests', 'requestPage')],
  [/^\/feed$/, late('feed', 'feedPage', 'matching')],
  ...['all', 'invited', 'answered', 'finished'].map((scope) => [new RegExp(`^/feed/${scope}$`), late('feed', 'feedPage', scope)]),
  [/^\/feed\/([0-9a-f-]{36})$/, late('offers', 'feedItemPage')],
  [/^\/offers$/, late('offers', 'myOffersPage')],
  [/^\/plan$/, late('settings', 'planPage')],
  [/^\/moderation\/plans$/, late('moderation', 'planQueuePage'), { anyUser: true }],
  [/^\/moderation$/, late('moderation', 'moderationPage'), { anyUser: true }],
  [/^\/moderation\/companies$/, late('moderation', 'companyQueuePage'), { anyUser: true }],
  [/^\/moderation\/matching$/, late('moderation', 'matchingPage'), { anyUser: true }],
  [/^\/moderation\/reports$/, late('moderation', 'reportQueuePage'), { anyUser: true }],
  [/^\/moderation\/founder$/, late('founder', 'founderPage'), { anyUser: true }],
  [/^\/moderation\/metrics$/, late('moderation', 'metricsPage'), { anyUser: true }],
  [/^\/reports$/, late('settings', 'companyReportsPage')],
  [/^\/reviews$/, late('settings', 'companyReviewsPage')],
  [/^\/moderation\/reviews$/, late('moderation', 'reviewQueuePage'), { anyUser: true }],
  [/^\/transfer$/, late('settings', 'transferPage')],
  [/^\/moderator-factor$/, late('moderation', 'factorPage'), { anyUser: true }],
  [/^\/notifications$/, late('settings', 'notificationsPage'), { anyUser: true }],
  [/^\/security$/, late('settings', 'securityPage'), { anyUser: true }],
  [/^\/privacy$/, late('agreements', 'privacyPage'), { anyUser: true }],
  [/^\/privacy-request$/, late('agreements', 'privacyRequestPage'), { open: true }],
  [/^\/moderation\/privacy$/, late('moderation', 'privacyQueuePage'), { anyUser: true }],
  [/^\/moderation\/review-appeals$/, late('moderation', 'reviewAppealsPage'), { anyUser: true }],
  [/^\/team$/, late('settings', 'teamPage')],
  [/^\/invite\/([A-Za-z0-9_-]{43})$/, late('settings', 'invitePage'), { open: true }],
  [/^\/moderation\/risk$/, late('moderation', 'riskQueuePage'), { anyUser: true }],
  [/^\/moderation\/appeals$/, late('moderation', 'appealQueuePage'), { anyUser: true }],
  [/^\/public$/, () => publicFeedPage(), { open: true }],
  [/^\/install$/, () => installPage(), { open: true }],
  [/^\/help$/, () => helpPage(), { open: true }],
  [/^\/benefit$/, late('benefit', 'benefitPage'), { open: true }],
  [/^\/docs$/, () => docsPage(), { open: true }],
  [/^\/docs\/([a-z_]+)(?:\/([a-z0-9.-]{1,40}))?$/, (m) => docPage(m[1], m[2]), { open: true }],
  [/^\/public\/(OM-\d{4}-\d{6})$/, (m) => publicRequestPage(m[1]), { open: true }],
];
const ENTRY = ['/login', '/signup', '/reset', '/company/new'];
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
  if (!ENTRY.includes(path)) afterLogin = null;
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
      if (!options.guest && !options.noCompany && !options.anyUser && !company()) { afterLogin = `#${hash}`; return go('#/company/new'); }
    }
    try {
      // The cabinet does not open while the requests are not connected, or where the person has no role.
      if (inCabinet(path) && company() && !opened()) connectPage(); else await render(match);
      showCurrentTab();
      fetchLate();
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) { if (!(error instanceof ApiError)) console.error(error); // a mistake of the page itself is not hidden behind "server error"
        const lost = error instanceof ApiError && [403, 404].includes(error.status); page(t(lost ? 'notFoundTitle' : 'uiFailed'), failedBox(errorText(error), lost ? null : route, h('a', { class: 'btn btn-secondary', href: '#/' }, t('toHome')))); }
    }
    if (mine === turn) waiting(false);
    return;
  }
  page(t('notFoundTitle'), h('p', null, t('notFoundText')), h('p', null, h('a', { href: '#/' }, t('toHome'))));
}
function showCurrentTab() {
  for (const tab of document.querySelectorAll('#main .tabs [aria-current]')) tab.parentElement.scrollLeft = tab.offsetLeft - tab.parentElement.offsetLeft - 16;
}

/** Help (Klick 3.2): what really exists - the guides, the answers, one address for letters and the form about personal data. */
function helpPage() {
  const site = (part) => `/${part.replace('?', state.lang === 'ru' ? '' : `?lang=${state.lang}`)}`;
  const row = (href, text, why) => h('li', { class: 'card' }, h('h3', null, h('a', { class: 'stretch', href }, text)), why ? h('p', { class: 'hint' }, why) : null);
  const guide = (n) => row(site(`guides?#g${n}`), t(`hpG${n}`), t(`hpG${n}Why`));
  const part = (key, ...rows) => h('section', { class: 'help-part', 'aria-labelledby': key }, h('h2', { id: key }, t(key)), h('ul', { class: 'cards help-cards' }, rows));
  page(t('hpTitle'), h('p', { class: 'muted' }, t('hpLead')), h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: site('guides?') }, t('topGuides'))),
    h('div', { class: 'help-two' }, h('div', { class: 'panel' }, h('h2', null, t('hpTopics')),
      part('hpBuyers', guide(0), guide(1), row('#/new', t('hpStart'), t('hpStartWhy')), row('#/benefit', t('bnTitle'), t('hpBenefitWhy'))),
      part('hpSuppliers', guide(2), row('#/public', t('publicTitle'), t('hpFeedWhy')), row(site('pricing?'), t('hpPrices'), t('hpPricesHint'))),
      part('hpCommon', row(site('guides?#faq'), t('hpFaq'), t('hpFaqHint')), installed() ? null : row('#/install', t('hpInstall'), t('hpInstallHint')), row('#/docs', t('hpRules'), t('dxLead')))),
    h('div', null, h('section', { class: 'panel' }, h('h2', null, t('hpWrite')), h('p', null, t('hpWriteText'), ' ', h('a', { href: 'mailto:simplkz@yahoo.com' }, 'simplkz@yahoo.com')), h('p', { class: 'hint' }, t('hpWriteHint'))),
      h('section', { class: 'panel' }, h('h2', null, t('hpData')), h('p', null, t('hpDataText')), h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: '#/privacy-request' }, t('hpDataGo')))))));
}
/** The rules of the service in one list: the approved texts themselves open by the button (TAP-188). */
async function docsPage() {
  await textsComing;
  const texts = (state.texts ?? []).filter((x) => ['rules', 'privacy', 'restricted', 'reviews'].includes(x.kind));
  const row = (title, under, href) => h('li', { class: 'file-row' }, h('span', { class: 'file-icon', 'aria-hidden': 'true' }, 'DOC'), h('div', null, h('b', null, title), h('p', { class: 'hint' }, under)), h('a', { class: 'btn btn-secondary btn-sm', href }, t('dxOpen'), h('span', { class: 'sr-only' }, `: ${title}`)));
  page(t('dxTitle'), h('p', { class: 'muted' }, t('dxLead')), h('div', { class: 'panel narrow' }, h('ul', { class: 'file-rows' }, texts.map((x) => row(x.kind === 'restricted' ? t('lgRestricted') : x.title, t('dxCurrent'), `#/docs/${x.kind}`)), row(t('lgAppeals'), t('hpDataText'), '#/privacy-request'))));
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
    passkeyLoginBox()), h('p', { class: 'login-other' }, h('span', null, t('noAccount')), h('a', { href: '#/signup' }, t('navSignup'))),
  trial ? h('p', { class: 'login-ready' }, h('a', { href: `/demo?lang=${state.lang}` }, t('trialReady'))) : null);
}
/** Sign-in and sign-up (TAP-082): the content on the right, the panel about the site on the left of a wide window. */
function entryPage(title, ...content) {
  const root = page(title, ...content);
  document.body.classList.add('is-login');
  root.replaceChildren(h('div', { class: 'login-side' }, h('div', { class: 'login-box' }, ...root.childNodes)), loginPromo());
  root.querySelector('h1').focus({ preventScroll: true });
}
/** The panel of the prototype: what the site does, in one sentence (TAP-188). */
function loginPromo() {
  const [mark, word] = [...document.querySelector('.top .logo').children].map((x) => x.cloneNode(true));
  return h('section', { class: 'login-promo', 'aria-label': t('loginAbout') }, h('span', { class: 'logo is-light' }, mark, word),
    h('h2', null, t('loginPromo1'), ' ', h('span', null, t('loginPromo2'))), h('p', null, t('loginPromoText')));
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
      message.replaceChildren(noteBox('warn', passkeyError(error)));
      run.disabled = false;
    }
  } });
  run.replaceChildren(icon('lock'), t('passkeyLogin'));
  return h('div', { class: 'passkey-login' }, run, message);
}

function testLinkNode(path) {
  if (!path) return null;
  const hash = path.slice(path.indexOf('#'));
  return h('p', null, h('a', { href: hash }, t('testLink')));
}
/** The closed site (TAP-081): invented data only; the link stands where a letter would be spoken of. */
const trial = document.body.hasAttribute('data-trial');
const trialNote = () => (trial ? noteBox('', t('trialData')) : null);
const trialLink = (path, text, button_, missing) => (path
  ? [noteBox({ kind: 'ok', role: 'status' }, t(text)), h('p', { class: 'actions' }, h('a', { class: 'btn', href: path.slice(path.indexOf('#')) }, t(button_)))]
  : [noteBox({ kind: 'warn', role: 'status' }, t(missing)), h('p', { class: 'actions' }, h('a', { class: 'btn', href: '#/login' }, t('navLogin')), h('a', { class: 'btn btn-secondary', href: '#/signup' }, t('navSignup')))]);
const signupSteps = (at) => steps(t('suSteps'), [t('suAccount'), t('suEmail'), t('suCompany')], at);
let begun = false;
async function signupPage() {
  // TAP-192: one number for the day, once for an opened tab. The page does not wait for it.
  if (!begun) { begun = true; api('POST', '/v1/public/steps', { step: 'signup_started' }).catch(() => {}); }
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
      entryPage(t('signupTitle'), signupSteps(1), noteBox({ kind: 'ok', role: 'status' }, t('signupSent')), h('p', { class: 'hint' }, t('signupSpam')), testLinkNode(result?.testVerificationPath));
    });
  });
  entryPage(t('signupTitle'), signupSteps(0), h('p', { class: 'muted' }, t('signupLead')), trialNote(), pendingPlan ? noteBox('', t('planLater', { plan: planName(pendingPlan) })) : null, h('div', { class: 'panel login-card' }, form), h('p', { class: 'login-other' }, h('span', null, t('haveAccount')), h('a', { href: '#/login' }, t('loginSubmit'))));
}
async function confirmPage(token) {
  entryPage(t('confirmTitle'), h('p', { role: 'status' }, t('loading')));
  try {
    await api('POST', '/v1/auth/confirm-email', { token });
  } catch {
    return entryPage(t('confirmTitle'), noteBox('warn', t('errLink')), h('div', { class: 'actions' }, h('a', { class: 'btn', href: '#/login' }, t('loginSubmit'))));
  }
  history.replaceState(null, '', '#/');
  await loadSession();
  go(company() ? afterLogin ?? home() : '#/company/new');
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
      if (trial) return entryPage(t('resetTitle'), trialLink(result?.testResetPath, 'trialReset', 'trialPassword', 'trialNobody'));
      entryPage(t('resetTitle'), noteBox({ kind: 'ok', role: 'status' }, t('resetSent')), h('p', { class: 'hint' }, t('signupSpam')), testLinkNode(result?.testResetPath));
    });
  });
  entryPage(t('resetTitle'), h('p', { class: 'muted' }, t('resetLead')), h('div', { class: 'panel login-card' }, form), h('p', { class: 'login-ready' }, h('a', { href: '#/login' }, t('backToLogin'))));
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
  entryPage(t('resetTitle'), h('div', { class: 'panel login-card' }, form));
}

// ---------- Company ----------
async function companyNewPage() {
  const ref = await loadReference(), next = afterLogin, answers = Boolean(next?.startsWith('#/feed'));
  const form = h('form', { novalidate: true },
    field(t('legalName'), input('legalName', 'text', '', { autocomplete: 'organization', required: true, maxlength: 200 }), { hint: t('legalNameHint') }),
    radios(t('businessType'), 'businessType', [['TOO', t('btTOO')], ['IP', t('btIP')]], 'TOO'),
    field(t('commercialName'), input('commercialName', 'text', '', { maxlength: 200 }), { optional: true }),
    cityPicker('cityCode', ref.cities[0]?.code, { hint: t('cityHint') }),
    connection({ isBuyer: !answers, isSupplier: Boolean(pendingPlan || pendingInvite || answers) }),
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
      go(pendingPlan || pendingInvite ? home() : next && (!answers || body.isSupplier) ? next : '#/home');
    });
  });
  const content = [signupSteps(2), h('p', { class: 'muted' }, t('companyNewLead')), trialNote()];
  if (company()) return page(t('companyNewTitle'), ...content, form);
  entryPage(t('companyNewTitle'), ...content, h('div', { class: 'panel login-card' }, form));
  document.body.classList.add('has-acc'); // the person has signed in and can leave
}

/** The state of a request seen in a list lets its page ask for everything at once. */
const seen = (items) => { for (const r of items) lastStatus.set(r.id, r.status); };
/** An address of an earlier menu: the words of a search go along, the way back does not stop here. */
function moved(to) {
  const words = location.hash.split('?')[1];
  history.replaceState(null, '', `${to}${words ? `?${words}` : ''}`);
  return route();
}

/** TAP-166: a part of a page asked for at once and shown later, in its place; a failure is met there. */
const soon = (part) => { part?.catch(() => {}); return part; };
const lastStatus = new Map();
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
      const notice = noteBox({ kind: 'warn', role: 'alert' }, errorText(error),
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
      h('div', null, h('p', { class: 'hint' }, `${r.publicNo} · ${categoryName(r.title ? r.categoryCode : groupOf(r.categoryCode))}`), h('h2', null, h('a', { class: 'stretch', href: `#/public/${r.publicNo}` }, r.title ?? categoryName(r.categoryCode)))),
      h('p', { class: 'badges' }, FEED_VIEWS.new(r) ? badge('ok', t('pfFresh')) : null, dueBadge(r.offersDueAt))),
    h('dl', { class: 'slip-facts' }, fact(t('pfPlace'), cityName(r.cityCode)), fact(t('items'), String(r.itemCount)), fact(t('neededBy'), dateText(r.neededBy))),
    h('div', { class: 'slip-foot' }, h('p', null, h('span', { class: 'hint' }, t('pfUntil')), h('b', null, dateTimeText(r.offersDueAt))),
      h('div', { class: 'actions card-actions' }, h('a', { class: 'btn', href: seller ? `#/feed/${r.id}` : `#/public/${r.publicNo}` }, t(seller ? 'td_invitedGo' : 'pfOpen'), h('span', { class: 'sr-only' }, `: ${r.publicNo}`), icon('go')))));
}
async function publicFeedPage() {
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const ref = await loadReference();
  // Words typed in the search of the front page (TAP-072).
  if (params.get('find')) return location.replace(await findHash(params.get('find').trim().slice(0, 100)).catch(() => '#/public'));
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
  const sections = tabBar(t('pfSections'), []);
  const count = h('p', { class: 'feed-count', role: 'status' });
  const list = h('ul', { class: 'cards slips' }), nothing = h('div', { class: 'feed-none' });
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
    nothing.replaceChildren(...(shown.length ? [] : [emptyBox(t(items.length ? 'pfNothing' : 'pfNone'), items.length ? h('a', { class: 'btn', href: '#/public' }, t('pfShowAll')) : h('a', { class: 'btn', href: '#/requests/new' }, t('pfAsk')))]));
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
  const lost = (params.get('lost') ?? '').slice(0, 60);
  const find = h('div', { class: 'feed-search' });
  page(t('publicTitle'), h('p', { class: 'over' }, badge('brand', 'RFQ')), h('p', { class: 'muted' }, t('publicLead')), find, !state.me && state.legal?.hold ? noteBox('warn', t('lgHold')) : null, lost ? noteBox({ kind: 'warn', role: 'status' }, t('pfLost', { words: lost })) : null,
    sections, h('div', { class: 'feed-bar' }, count, figures), filter, list, nothing, h('div', { class: 'actions' }, more), invite,
    strict() ? h('p', { class: 'hint' }, t('lgFeedNote'), ' ', t('lgFeedMore')) : null);
  find.append(...searchRow);
}
async function publicRequestPage(publicNo) {
  let r;
  try {
    [r] = await Promise.all([api('GET', `/v1/public/requests/${publicNo}`), loadReference()]);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
    return page(t('notFoundTitle'), h('p', null, t('publicNotFound')), h('p', null, h('a', { href: '#/public' }, t('toPublic'))));
  }
  const c = company(), hidden = (r.items ?? []).some((i) => i.name === undefined);
  const row = (name, value) => [h('dt', null, name), h('dd', null, value)];
  const answer = h('section', { class: 'panel pr-answer', 'aria-labelledby': 'answer-h' }, h('h2', { id: 'answer-h' }, t('answerTitle')),
    h('p', { class: 'pr-due' }, h('span', null, t('offersDueAt')), h('b', null, dateTimeText(r.offersDueAt)), dueBadge(r.offersDueAt)));
  // The answer leads to the request itself: a guest signs in or signs up first and comes back to it.
  const go = (key) => h('a', { class: 'btn', href: `#/feed/${r.id}` }, t(key));
  if (!state.me) append(answer, [h('div', { class: 'actions' }, go('answerGo'), h('a', { class: 'btn btn-secondary', href: '#/signup' }, t('toSignup'))), h('p', { class: 'hint' }, t('answerGuest'))]);
  else if (c?.isSupplier) append(answer, [h('div', { class: 'actions' }, go('answerSupplier'))]);
  else append(answer, [h('p', null, t('answerNotSupplier')), h('p', null, h('a', { href: '#/company' }, t('navCompany')))]);
  answer.append(h('p', { class: 'hint' }, t('answerPrivate')));
  page(r.title ?? categoryName(r.categoryCode),
    h('p', { class: 'over' }, badge('ok', t('st_open')), FEED_VIEWS.new(r) ? badge('brand', t('pfFresh')) : null),
    h('p', { class: 'muted' }, [r.publicNo, cityName(r.cityCode), categoryName(r.title ? r.categoryCode : groupOf(r.categoryCode))].join(' · ')),
    h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: '#/public' }, icon('back'), t('toPublic'))),
    h('div', { class: 'pr' },
      h('div', { class: 'pr-main' },
        box(t('pfNeed'), { id: 'items-h', sub: t('pfNeedText') }, itemsTable(r.items ?? [])),
        box(t('pfTerms'), { id: 'terms-h' }, h('div', { class: 'box-b lines' }, factList(
          row(t('city'), cityName(r.cityCode)), row(t('neededBy'), dateText(r.neededBy)), row(t('offersDueAt'), dateTimeText(r.offersDueAt)),
          r.deliveryMode ? row(t('deliveryMode'), t({ to_buyer: 'dmToBuyer', pickup: 'dmPickup', any: 'dmAny' }[r.deliveryMode] ?? 'dmAny')) : null,
          r.vatRequired === undefined ? null : row(t('vatRequired'), r.vatRequired ? t('yes') : t('no')),
          row(t('publishedAt'), dateTimeText(r.publishedAt))), hidden ? h('p', { class: 'hint' }, t('pfHidden')) : null)),
        h('p', { class: 'hint' }, t('lgFeedNote'))),
      answer));
}

// ---------- Moderator second factor ----------
// The same API as the operator cabinet: a one-time connection (or recovery) code from the administrator gives a key
// for an authenticator app; a 6-digit code from the app confirms it and starts a moderator session. Recovery codes
// are shown once, right after the first confirmation.
async function loadAccess(asked) {
  state.access = state.me ? await (asked ?? api('GET', '/v1/moderation/access')).catch(() => null) : null;
}

// ---------- Start ----------
function applyLang() {
  document.documentElement.lang = state.lang;
  for (const node of document.querySelectorAll('[data-t]')) node.textContent = t(node.dataset.t);
  for (const node of document.querySelectorAll('[data-label]')) node.setAttribute('aria-label', t(node.dataset.label));
  for (const a of document.querySelectorAll('a.logo, .top-links a[href^="/"], .foot a[href^="/"]')) {
    const [path, part] = a.getAttribute('href').split('#');
    a.setAttribute('href', path.split('?')[0] + (state.lang === 'ru' ? '' : `?lang=${state.lang}`) + (part ? `#${part}` : ''));
  }
  document.getElementById('top-find-q').placeholder = t(strict() ? 'findHint' : 'catalogSearchHint');
  syncThemeControls();
  loadTexts();
}
async function start() {
  state.lang = pickLang();
  const [path] = location.hash.slice(1).split('?'), first = routes.find(([pattern]) => pattern.test(path));
  if (first?.[1].file && (first[2]?.open || document.body.dataset.in !== undefined)) bring(first[1].file).catch(() => {}); // asked for again when it is opened
  try { (await loadLanguage(state.lang))(); } catch {
    main().replaceChildren(h('p', null, 'Страница не загрузилась. Проверьте связь и обновите её. / Бет жүктелмеді. Байланысты тексеріп, бетті жаңартыңыз.'));
    return;
  }
  applyLang();
  setupTheme();
  setupAccount();
  setupSide();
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
    const number = /^#\/public\/(OM-\d{4}-\d{6})$/.exec(location.hash)?.[1], open = number ? `/v1/public/requests/${number}` : /^(#\/?|#\/public(\?.*)?)?$/.test(location.hash) && !inside ? '/v1/public/requests' : null;
    if (open) ahead.set(open, soon(ask('GET', open, { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' } })));
    await loadLegal();
    document.getElementById('top-find-q').placeholder = t(strict() ? 'findHint' : 'catalogSearchHint');
    renderFooter();
    await loadSession(me, inside, companies);
  } catch (error) {
    document.body.classList.remove('with-side');
    page(t('errServer'), h('p', null, errorText(error)));
    return;
  }
  ready = started = true;
  route();
}
start();
