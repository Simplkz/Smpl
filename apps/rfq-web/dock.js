// TAP-099: the corner of the cabinet - messages with the other side of an offer, and the assistant. Both stay open while the
// person walks through the cabinet, so they read with their own quiet requests: a failure never moves the page.
// The assistant is a set of rules in this file: what is typed goes nowhere, and no outside service is used.
import { announce, api, base, can, company, dateTimeText, errorText, field, h, icon, REPORT_CATEGORIES, select, state, t } from './app.js';
import { showTodo, side, TODO, URGENT } from './cabinet.js';
import { opened } from './service.js';

const box = () => document.getElementById('dock');
const now = { key: '', route: '', view: null, offer: null, threads: null, failed: false, todo: null, wanted: null, listAt: 0, todoAt: 0 };
const drafts = new Map(); // what was typed and not sent, by offer
let chat = null; // the open conversation: { id, seen, last, open, log, form }

async function read(path) {
  try {
    const response = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    return response.ok ? await response.json() : null;
  } catch { return null; }
}
const heading = (text) => h('h2', { id: 'dock-title', tabindex: '-1' }, text);
const closeButton = () => h('button', { type: 'button', class: 'dock-x', 'aria-label': t('dockClose'), onclick: () => show(null, true) }, icon('close'));
const panel = () => document.getElementById('dock-panel');
function fill(title, back, ...content) {
  panel().replaceChildren(h('div', { class: 'dock-head' }, back, heading(title), closeButton()), ...content.filter(Boolean));
}

// ---------- The corner ----------
/** Called with every page: draws the corner for a member of a company that works with requests. */
export function renderDock(c, route) {
  const key = c && opened(c) && side(c) ? [state.me?.id, c.id, side(c), state.lang].join() : '';
  box().hidden = !key;
  now.route = route;
  if (key !== now.key) {
    Object.assign(now, { key, view: null, offer: null, threads: null, failed: false, todo: null, listAt: 0, todoAt: Date.now() });
    chat = null;
    drafts.clear();
    box().replaceChildren();
    if (key) build();
  }
  if (!key) return;
  if (now.view === 'help') drawHelp();
  if (now.wanted) openChat(now.wanted); else refresh();
}
function build() {
  const round = (view, picture, key) => h('button', { type: 'button', class: `dock-btn dock-${view}`, 'aria-expanded': 'false', 'aria-controls': 'dock-panel', 'data-view': view,
    onclick: () => show(now.view === view ? null : view, true) }, icon(picture), h('span', { class: 'sr-only' }, t(key)));
  box().setAttribute('aria-label', t('dockLabel'));
  box().append(h('section', { id: 'dock-panel', class: 'dock-panel', role: 'dialog', 'aria-labelledby': 'dock-title', hidden: true }),
    h('div', { class: 'dock-btns' }, round('help', 'spark', 'asTitle'), round('chat', 'chat', 'msgTitle')));
}
function show(view, focus) {
  const was = now.view;
  now.view = view;
  if (view !== 'chat') chat = null;
  panel().hidden = !view;
  document.body.classList.toggle('dock-open', Boolean(view));
  for (const x of box().querySelectorAll('[data-view]')) x.setAttribute('aria-expanded', String(x.dataset.view === view));
  if (!view) { panel().replaceChildren(); if (focus) box().querySelector(`[data-view="${was}"]`)?.focus(); return; }
  if (view === 'help') drawHelp(); else { now.offer = null; drawThreads(); refresh(true); }
  if (focus) document.getElementById('dock-title')?.focus();
}
function mark(view, n, key) {
  const button = box().querySelector(`[data-view="${view}"]`);
  button?.querySelectorAll('.count, .dock-n').forEach((x) => x.remove());
  if (n && button) button.append(h('span', { class: 'count', 'aria-hidden': 'true' }, n > 99 ? '99+' : String(n)), h('span', { class: 'sr-only dock-n' }, ` (${t(key, { n })})`));
}
/** What waits for the company comes with the numbers of the side menu. */
export function dockTodo(data) {
  now.todo = data.todo ?? [];
  now.todoAt = Date.now();
  mark('help', now.todo.filter((x) => URGENT.includes(x.kind)).length, 'asCount');
  if (now.view === 'help' && !panel().contains(document.activeElement)) drawHelp();
}
async function refresh(force) {
  if (!now.key || (!force && Date.now() - now.listAt < 10_000)) return;
  now.listAt = Date.now();
  const { key } = now;
  const data = await read(`${base()}/messages?side=${side()}`);
  if (key !== now.key) return;
  now.failed = !data;
  if (data) now.threads = data.items;
  mark('chat', (now.threads ?? []).reduce((sum, x) => sum + x.unread, 0), 'msgCount');
  if (now.view === 'chat' && !now.offer) {
    const held = document.activeElement?.dataset?.offer;
    drawThreads();
    if (held) panel().querySelector(`[data-offer="${held}"]`)?.focus();
  }
}

// ---------- Messages ----------
const other = (x) => (side() === 'buyer' ? t('supplierN', { n: x.supplierNo }) : t('msgBuyer'));
function drawThreads() {
  const items = now.threads;
  const row = (x) => h('li', null, h('button', { type: 'button', class: 'dock-thread', 'data-offer': x.offerId, onclick: () => openThread(x.offerId, true) },
    h('span', { class: 'dock-thread-top' }, h('b', null, other(x)), x.unread ? h('span', { class: 'count', 'aria-hidden': 'true' }, String(x.unread)) : null),
    x.unread ? h('span', { class: 'sr-only' }, t('msgCount', { n: x.unread })) : null,
    h('span', { class: 'hint' }, `${x.publicNo ?? ''} ${x.title}`.trim()),
    h('span', { class: 'dock-last' }, x.last ? `${x.lastMine ? `${t('msgYou')}: ` : ''}${x.last}` : t('msgNone'))));
  fill(t('msgTitle'), null, h('div', { class: 'dock-body' },
    items?.length ? h('ul', { class: 'dock-threads' }, items.map(row))
      : h('p', { class: 'dock-empty' }, items ? t(side() === 'buyer' ? 'msgEmptyBuyer' : 'msgEmptySupplier') : now.failed ? t('errNetwork') : t('loading'))));
}
/** From a page or a notice: the conversation of an offer, or the first unread one of a request. */
export async function openChat(wanted) {
  now.wanted = null;
  if (!now.key) return;
  if (now.view !== 'chat') show('chat', false);
  await refresh(true);
  const fits = (now.threads ?? []).filter((x) => (wanted.offerId ? x.offerId === wanted.offerId : x.requestId === wanted.requestId));
  const found = fits.find((x) => x.unread) ?? fits[0];
  if (found) await openThread(found.offerId, true); else document.getElementById('dock-title')?.focus();
}
/** The page that opens next brings the conversation with it. */
export const askChat = (wanted) => { now.wanted = wanted; };
export const chatButton = (wanted, key) => h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => openChat(wanted) }, icon('chat'), t(key));

async function openThread(id, focus) {
  now.offer = id;
  const { key } = now;
  const back = h('button', { type: 'button', class: 'dock-x', 'aria-label': t('msgBack'), onclick: () => { now.offer = null; chat = null; drawThreads(); document.getElementById('dock-title').focus(); refresh(true); } }, icon('back'));
  fill(t('msgTitle'), back, h('p', { class: 'dock-empty' }, t('loading')));
  const data = await read(`${base()}/messages/${id}`);
  if (key !== now.key || now.offer !== id || now.view !== 'chat') return;
  if (!data) {
    panel().querySelector('.dock-empty').replaceChildren(t('errNetwork'), ' ', h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => openThread(id, true) }, t('msgAgain')));
    return;
  }
  const log = h('div', { class: 'dock-log', role: 'log', tabindex: '0', 'aria-label': t('msgTitle') });
  const foot = h('div', { class: 'dock-foot' });
  chat = { id, seen: new Set(), last: 0, open: null, log, foot };
  const about = data.side === 'buyer' ? `#/requests/${data.requestId}` : `#/feed/${data.requestId}`;
  fill(other(data), back, h('p', { class: 'dock-about' }, h('a', { href: about }, `${data.publicNo ?? ''} ${data.title}`.trim())), log, foot);
  if (!data.items.length) log.append(h('p', { class: 'dock-empty' }, t('msgStart')));
  take(data);
  log.scrollTop = log.scrollHeight;
  if (focus) (foot.querySelector('textarea') ?? document.getElementById('dock-title')).focus();
  refresh(true);
}
function take(data) {
  const { log, seen } = chat;
  const low = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  for (const m of data.items) {
    if (seen.has(m.id)) continue;
    if (!seen.size) log.replaceChildren();
    seen.add(m.id);
    chat.last = Math.max(chat.last, m.id);
    log.append(bubble(m));
  }
  if (low) log.scrollTop = log.scrollHeight;
  if (chat.open !== data.open) { chat.open = data.open; drawForm(); }
}
function bubble(m) {
  const item = h('div', { class: `dock-msg${m.mine ? ' is-mine' : ''}` }, h('p', null, h('span', { class: 'sr-only' }, `${m.mine ? t('msgYou') : t(side() === 'buyer' ? 'msgSupplier' : 'msgBuyer')}: `), m.body),
    h('span', { class: 'hint' }, dateTimeText(m.at)));
  if (!m.mine && writes()) item.append(h('button', { type: 'button', class: 'dock-link', onclick: (event) => { event.currentTarget.hidden = true; item.append(complaint(m, event.currentTarget)); item.querySelector('select').focus(); } }, t('msgReport')));
  return item;
}
const writes = () => can(side() === 'buyer' ? 'buy' : 'sell');
function complaint(m, opener) {
  const status = h('p', { class: 'dock-err', role: 'alert' });
  const form = h('form', { class: 'dock-report', novalidate: true },
    field(t('reportCategory'), select('category', REPORT_CATEGORIES.map((code) => [code, t(`rc_${code}`)]), '', { placeholder: t('reportChoose') })),
    field(t('msgReportWhy'), h('textarea', { name: 'details', maxlength: 400, rows: 2 })), status,
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('reportSubmit')),
      h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { form.remove(); opener.hidden = false; opener.focus(); } }, t('cancel'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const details = form.details.value.trim();
    if (!form.category.value || [...details].length < 10) { status.textContent = t('msgReportNeed'); return; }
    const button = form.querySelector('[type=submit]');
    if (button.disabled) return;
    button.disabled = true;
    try {
      const result = await api('POST', `${base()}/message-reports/${m.id}`, { category: form.category.value, details });
      const done = h('p', { class: 'hint', tabindex: '-1' }, t(result?.created === false ? 'reportAlready' : 'reportFiled'));
      form.replaceWith(done);
      done.focus();
    } catch (error) { status.textContent = errorText(error); button.disabled = false; }
  });
  return form;
}
function drawForm() {
  const { foot, id } = chat;
  if (!chat.open || !writes()) { foot.replaceChildren(h('p', { class: 'hint' }, t(chat.open ? 'roleCannot' : 'msgClosed'))); return; }
  const status = h('p', { class: 'dock-err', role: 'alert' });
  const text = h('textarea', { name: 'body', id: 'dock-text', maxlength: 1000, rows: 2, 'aria-describedby': 'dock-hint', placeholder: t('msgWrite') }, drafts.get(id) ?? '');
  const send = h('button', { type: 'submit', class: 'btn dock-send' }, icon('send'), h('span', { class: 'sr-only' }, t('msgSend')));
  const form = h('form', { novalidate: true }, h('label', { class: 'sr-only', for: 'dock-text' }, t('msgWrite')), h('div', { class: 'dock-write' }, text, send), status,
    h('p', { class: 'hint', id: 'dock-hint' }, t('msgHint')));
  text.addEventListener('input', () => { drafts.set(id, text.value); status.textContent = ''; });
  // Enter sends where there is a keyboard; on a phone it starts a new line.
  text.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && matchMedia('(pointer: fine)').matches) { event.preventDefault(); form.requestSubmit(); } });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = text.value.trim();
    if (!body || send.disabled) return;
    send.disabled = true;
    try {
      await api('POST', `${base()}/messages/${id}`, { body });
      drafts.delete(id);
      if (text.value.trim() === body) text.value = '';
      announce(t('msgSent'));
      await pull();
      if (chat?.id === id) chat.log.scrollTop = chat.log.scrollHeight;
    } catch (error) {
      status.textContent = error.status === 409 ? t('msgClosed') : errorText(error);
      if (error.status === 409) pull();
    } finally { send.disabled = false; }
  });
  foot.replaceChildren(form);
}
/** What came after the last message known here. */
async function pull() {
  if (!chat) return;
  const { id, last } = chat;
  const data = await read(`${base()}/messages/${id}${last ? `?after=${last}` : ''}`);
  if (data && chat?.id === id) take(data);
}

// ---------- The assistant ----------
/** What it can answer: the side it is for, the beginnings of words in three languages, where to go. */
const ANSWERS = {
  create: ['buyer', 'созда размест нов заявк запрос жаса орналастыр өтінім create new request post', '#/requests/new'],
  excel: ['buyer', 'excel эксел таблиц список вставить спецификац кесте тізім paste list table', '#/requests/new'],
  compare: ['buyer', 'сравн выгод дешев предложен салыстыр тиімді ұсыныс compare best cheap offers', '#/requests'],
  few: ['buyer', 'мало никто нет предложен отвеча поставщик аз ешкім жауап few nobody no answers', '#/requests'],
  change: ['buyer', 'измен исправ срок продл отмен закры өзгерт мерзім ұзарт жабу change edit extend deadline cancel close', '#/requests'],
  answer: ['supplier', 'ответ предлож отправ цен заявк жауап ұсыныс жібер answer offer send price reply', '#/feed'],
  empty: ['supplier', 'нет заявок пуст подход категори раздел өтінім жоқ бос санат no requests empty category', '#/company'],
  update: ['supplier', 'обнов измен отозв сниз продл предложен жаңарт қайтар ұзарт төмендет update withdraw extend lower', '#/offers'],
  plan: ['supplier', 'тариф подписк лимит стоит плат тегін жазылым шектеу қанша plan subscription limit price free pay', '#/plan'],
  contacts: [null, 'контакт телефон почт связа позвон имя байланыс нөмір пошта contact phone email call name', null],
  money: [null, 'комисс оплат деньг расчет расчёт договор счет счёт төлем ақша шарт commission payment money contract invoice', null],
  check: [null, 'модерац провер верну отклон долго тексер қайтар модерация moderation check returned rejected', '#/requests'],
  team: [null, 'сотрудник коллег команд роль доступ пригла қызметкер әріптес рөл шақыр team colleague role invite access', '#/team'],
  notices: [null, 'уведомл письм хабарлан хат notification letters', '#/notifications'],
  figures: [null, 'аналитик график статистик показател отчет отчёт талдау статистика көрсеткіш analytics chart statistics report', '#/analytics'],
  report: [null, 'жалоб мошен спам обман наруш шағым алаяқ алдау report fraud spam complain', '#/reports'],
  safety: [null, 'парол вход безопас взлом құпия кіру қауіпсіз password sign security passkey', '#/security'],
  support: [null, 'поддержк помощ ошиб не работа связаться администрац қолдау көмек қате support help error broken', null],
};
const topics = () => Object.keys(ANSWERS).filter((x) => (!ANSWERS[x][0] || ANSWERS[x][0] === side()) && (x !== 'plan' || state.plans) && (x !== 'check' || side() === 'buyer'));
/** Topics by how many of their words begin the words of the question. */
export function match(text, among) {
  const words = text.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [];
  const score = (topic) => { const stems = ANSWERS[topic][1].split(' ').filter((x) => x.length > 2); return words.filter((word) => stems.some((stem) => word.startsWith(stem))).length; };
  return among.map((topic) => [topic, score(topic)]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]).map(([topic]) => topic);
}
const TIPS = [[/^\/home$/, 'Home'], [/^\/requests\/(new|[^/]+\/(edit|repeat))$/, 'Form'], [/^\/requests\/./, 'Request'], [/^\/requests$/, 'Requests'], [/^\/feed\/[0-9a-f-]{36}$/, 'Item'], [/^\/(feed|saved)/, 'Feed'],
  [/^\/offers$/, 'Offers'], [/^\/company$/, 'Company'], [/^\/team$/, 'Team'], [/^\/plan$/, 'Plan'], [/^\/analytics$/, 'Figures'], [/^\/notifications$/, 'Notices']];
/** The form of a request read as a careful colleague would: what is missing or too short. */
function formAdvice() {
  const form = document.querySelector('#main form:has([data-item])');
  if (!form) return null;
  const get = (name) => form.elements[name]?.value.trim() ?? '';
  const items = [...form.querySelectorAll('[data-item]')];
  const empty = (name) => items.filter((x) => x.querySelector('[name="name"]').value.trim() && !x.querySelector(`[name="${name}"]`).value.trim()).length;
  const due = new Date(`${get('offersDueAt')}:00+05:00`), need = new Date(`${get('neededBy')}T23:59:00+05:00`);
  return [
    [...get('title')].length < 10 && t('asF_title'), !get('categoryCode') && t('asF_category'), !get('description') && t('asF_description'),
    due - Date.now() < 2 * 86400_000 && t('asF_due'), need < due && t('asF_dates'),
    !items.some((x) => x.querySelector('[name="name"]').value.trim()) && t('asF_items'), empty('qty') > 0 && t('asF_qty', { n: empty('qty') }), empty('specs') > 0 && t('asF_specs', { n: empty('specs') }),
  ].filter(Boolean);
}
function drawHelp() {
  const asked = panel().querySelector('#dock-ask')?.value ?? '';
  const reply = panel().querySelector('.dock-reply') ?? h('div', { class: 'dock-reply', role: 'status' });
  const todo = (now.todo ?? []).slice().sort((a, b) => URGENT.includes(b.kind) - URGENT.includes(a.kind));
  const unread = (now.threads ?? []).reduce((sum, x) => sum + x.unread, 0);
  const jobs = [unread ? h('li', null, h('button', { type: 'button', class: 'dock-job', onclick: () => show('chat', true) }, h('b', null, t('msgCount', { n: unread })), h('span', { class: 'hint' }, t('asRead')))) : null,
    ...todo.slice(0, 5).map((x) => {
      const [where, text] = TODO[x.kind];
      return h('li', null, h('a', { class: 'dock-job', href: x.kind === 'returned' ? `#/requests/${x.requestId}/edit` : `#/${where}/${x.requestId}` },
        h('b', null, t(text, { n: x.n ?? 0 })), h('span', { class: 'hint' }, `${x.publicNo ?? ''} ${x.title}`.trim(), x.at ? `, ${dateTimeText(x.at)}` : '')));
    })].filter(Boolean);
  const tip = TIPS.find(([path]) => path.test(now.route))?.[1];
  const advice = tip === 'Form' ? formAdvice() : null;
  const about = h('section', { class: 'dock-advice' }, h('h3', null, t(advice ? 'asForm' : 'asHere')),
    advice?.length ? h('ul', null, advice.map((x) => h('li', null, x))) : h('p', null, t(advice ? 'asFormOk' : `asT_${tip}`)));
  const ask = h('input', { id: 'dock-ask', type: 'text', maxlength: 200, autocomplete: 'off', value: asked, placeholder: t('asExample') });
  const form = h('form', { class: 'dock-ask', novalidate: true }, h('label', { for: 'dock-ask' }, t('asAsk')), h('div', { class: 'dock-write' }, ask, h('button', { type: 'submit', class: 'btn dock-send' }, icon('go'), h('span', { class: 'sr-only' }, t('asGo')))));
  const chips = (list) => h('p', { class: 'dock-chips' }, list.map((x) => h('button', { type: 'button', class: 'dock-chip', onclick: () => tell([x]) }, t(`asQ_${x}`))));
  const tell = (found) => {
    const [topic, ...more] = found;
    const href = topic && ANSWERS[topic][2];
    reply.replaceChildren(...(topic ? [h('h3', null, t(`asQ_${topic}`)), h('p', null, t(`asA_${topic}`, { price: '9 900' })), href ? h('p', null, h('a', { class: 'btn btn-secondary', href }, t('asOpen'))) : null, more.length ? chips(more.slice(0, 2)) : null]
      : [h('p', null, t('asUnknown'))]).filter(Boolean));
    reply.scrollIntoView({ block: 'nearest' });
  };
  form.addEventListener('submit', (event) => { event.preventDefault(); if (ask.value.trim()) tell(match(ask.value, topics())); });
  fill(t('asTitle'), null, h('div', { class: 'dock-body' }, h('p', { class: 'hint' }, t('asLead')),
    h('section', null, h('h3', null, t('asNow')), jobs.length ? h('ul', { class: 'dock-jobs' }, jobs) : h('p', null, t(now.todo ? 'asCalm' : 'loading'))),
    tip ? about : null, h('section', null, form, reply, chips(topics().slice(0, 5)))));
}

// ---------- Keeping up ----------
export function setupDock() {
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && now.view && panel().contains(event.target)) show(null, true); });
  // On a phone the window covers the page, so a link in it closes it.
  document.addEventListener('click', (event) => { if (now.view && event.target.closest?.('#dock-panel a') && matchMedia('(max-width: 767px)').matches) show(null); });
  // The advice follows the form while it is filled in.
  document.getElementById('main').addEventListener('input', () => { if (now.view === 'help' && /^\/requests\/(new|.+\/(edit|repeat))$/.test(now.route)) drawHelp(); });
  const awake = () => now.key && document.visibilityState === 'visible';
  setInterval(() => { if (awake()) pull(); }, 8_000);
  setInterval(() => {
    if (!awake()) return;
    refresh();
    if (Date.now() - now.todoAt > 240_000) { now.todoAt = Date.now(); showTodo(company()); }
  }, 45_000);
  document.addEventListener('visibilitychange', () => { if (awake()) { refresh(); pull(); } });
}