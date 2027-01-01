// TAP-099 / TAP-195: one movable messages button and the assistant in the cabinet menu. Both stay open while the
// person walks through the cabinet, so they read with their own quiet requests: a failure never moves the page.
// The assistant is a set of rules in this file: what is typed goes nowhere, and no outside service is used.
import { api, ask, base, can, company, dateTimeText, errorText, state } from './app.js';
import { announce, field, h, icon, safeGet, safeSet, select, t } from './ui.js';
import { setSideOpen, showTodo, side, TODO, URGENT } from './cabinet.js';
import { opened } from './service.js';
import { REPORT_CATEGORIES } from './shared.js';


const box = () => document.getElementById('dock');
const now = { key: '', route: '', view: null, offer: null, threads: null, failed: false, todo: null, wanted: null, listAt: 0, todoAt: 0 };
const drafts = new Map(); // what was typed and not sent, by offer
let chat = null; // the open conversation: { id, seen, last, open, log, form }

async function read(path) {
  try {
    const answer = await ask('GET', path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    return answer.ok ? JSON.parse(answer.text) : null;
  } catch { return null; }
}
const heading = (text) => h('h2', { id: 'dock-title', tabindex: '-1' }, text);
const closeButton = () => h('button', { type: 'button', class: 'dock-x', 'aria-label': t('dockClose'), onclick: () => show(null, true) }, icon('close'));
const panel = () => document.getElementById('dock-panel');
const trigger = (view) => view === 'help' ? document.querySelector('#nav [data-view="help"]') : box().querySelector('[data-view="chat"]');
function syncTriggers() {
  for (const view of ['help', 'chat']) trigger(view)?.setAttribute('aria-expanded', String(now.view === view));
}
function focusTrigger(view) {
  const button = trigger(view);
  if (view === 'help' && button && !button.getClientRects().length) setSideOpen(true);
  button?.focus();
}

// The position is a fraction of the space available on this screen, not a fixed pixel coordinate.
// The same preference therefore survives reloads, resizing and moving between desktop and phone.
const POSITION_KEY = 'klick-messages-position';
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
function savedPosition() {
  try {
    const value = JSON.parse(safeGet(POSITION_KEY) ?? 'null');
    if (Number.isFinite(value?.x) && Number.isFinite(value?.y)) return { x: clamp(value.x, 0, 1), y: clamp(value.y, 0, 1) };
  } catch { /* an older or invalid preference is ignored */ }
  return { x: 1, y: 1 };
}
let position = savedPosition();
function bounds(button) {
  const pad = 12, width = document.documentElement.clientWidth, height = window.innerHeight;
  const bar = document.getElementById('tabbar')?.getBoundingClientRect();
  const bottom = matchMedia('(max-width: 767px)').matches && bar?.height ? bar.top : height;
  return { left: pad, top: pad, right: Math.max(pad, width - button.offsetWidth - pad), bottom: Math.max(pad, bottom - button.offsetHeight - pad) };
}
function layoutPanel() {
  if (now.view !== 'chat' || !matchMedia('(min-width: 768px)').matches || panel()?.hidden) return;
  const b = trigger('chat')?.getBoundingClientRect(), p = panel().getBoundingClientRect();
  if (!b?.width || !p.width) return;
  const gap = 12, width = document.documentElement.clientWidth, height = window.innerHeight;
  const beside = b.left >= p.width + 2 * gap ? b.left - p.width - gap : b.right + gap;
  panel().style.setProperty('--dock-panel-x', `${clamp(beside, gap, Math.max(gap, width - p.width - gap))}px`);
  panel().style.setProperty('--dock-panel-y', `${clamp(b.bottom - p.height, gap, Math.max(gap, height - p.height - gap))}px`);
}
function placeButton() {
  const button = trigger('chat');
  if (!button?.offsetWidth || !button.offsetHeight) return;
  const b = bounds(button);
  box().style.right = 'auto';
  box().style.bottom = 'auto';
  box().style.left = `${b.left + position.x * (b.right - b.left)}px`;
  box().style.top = `${b.top + position.y * (b.bottom - b.top)}px`;
  layoutPanel();
}
function moveButton(button, left, top) {
  const b = bounds(button);
  position = {
    x: b.right > b.left ? clamp((left - b.left) / (b.right - b.left), 0, 1) : position.x,
    y: b.bottom > b.top ? clamp((top - b.top) / (b.bottom - b.top), 0, 1) : position.y,
  };
  placeButton();
}
const rememberPosition = () => safeSet(POSITION_KEY, JSON.stringify(position));
function makeMovable(button) {
  let drag = null, suppressClick = false;
  button.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    suppressClick = false;
    const b = button.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: b.left, top: b.top, moved: false };
    button.setPointerCapture(event.pointerId);
  });
  button.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    button.classList.add('is-dragging');
    moveButton(button, drag.left + dx, drag.top + dy);
  });
  const finish = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    suppressClick = drag.moved;
    if (drag.moved) rememberPosition();
    drag = null;
    button.classList.remove('is-dragging');
  };
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(name, finish);
  button.addEventListener('click', (event) => {
    if (suppressClick && event.detail !== 0) { suppressClick = false; event.preventDefault(); return; }
    suppressClick = false;
    show(now.view === 'chat' ? null : 'chat', true);
  });
  button.addEventListener('keydown', (event) => {
    const moves = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (event.key === 'Home') {
      event.preventDefault();
      position = { x: 1, y: 1 };
      placeButton();
    } else if (moves[event.key]) {
      event.preventDefault();
      const [x, y] = moves[event.key], b = button.getBoundingClientRect(), step = event.shiftKey ? 8 : 32;
      moveButton(button, b.left + x * step, b.top + y * step);
    } else return;
    rememberPosition();
  });
}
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
    document.body.classList.remove('dock-open');
    if (key) build();
  }
  if (!key) return;
  syncTriggers();
  mark('help', (now.todo ?? []).filter((x) => URGENT.includes(x.kind)).length, 'asCount');
  placeButton();
  if (now.view === 'help') drawHelp();
  if (now.wanted) openChat(now.wanted); else refresh();
}
function build() {
  const button = h('button', { type: 'button', class: 'dock-btn dock-chat', 'aria-expanded': 'false', 'aria-controls': 'dock-panel',
    'aria-haspopup': 'dialog', 'data-view': 'chat', title: t('msgTitle'), 'aria-describedby': 'dock-move-hint' },
  icon('chat'), h('span', { class: 'sr-only' }, t('msgTitle')));
  box().setAttribute('aria-label', t('dockLabel'));
  box().append(h('section', { id: 'dock-panel', class: 'dock-panel', role: 'dialog', 'aria-labelledby': 'dock-title', hidden: true }),
    button, h('span', { id: 'dock-move-hint', class: 'sr-only' }, t('dockMoveHint')));
  makeMovable(button);
  placeButton();
}
export function toggleHelp() {
  if (now.key && panel()) show(now.view === 'help' ? null : 'help', true);
}
function show(view, focus) {
  const was = now.view;
  now.view = view;
  if (view !== 'chat') chat = null;
  panel().dataset.panelMode = view ?? '';
  panel().hidden = !view;
  document.body.classList.toggle('dock-open', Boolean(view));
  syncTriggers();
  if (!view) {
    panel().replaceChildren();
    placeButton();
    if (focus) focusTrigger(was);
    return;
  }
  if (view === 'help') drawHelp(); else { now.offer = null; drawThreads(); refresh(true); }
  layoutPanel();
  if (focus) document.getElementById('dock-title')?.focus();
}
function mark(view, n, key) {
  const button = trigger(view);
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
/** What a message asks about: then the other side sees that an answer is waited for. */
const TOPICS = ['technical', 'quantity', 'delivery', 'documents', 'terms', 'new_offer'];
function bubble(m) {
  const item = h('div', { class: `dock-msg${m.mine ? ' is-mine' : ''}` }, m.topic ? h('span', { class: 'dock-topic' }, t(`tpc_${m.topic}`)) : null, h('p', null, h('span', { class: 'sr-only' }, `${m.mine ? t('msgYou') : t(side() === 'buyer' ? 'msgSupplier' : 'msgBuyer')}: `), m.body),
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
  const topic = select('topic', [['', t('tpc_none')], ...TOPICS.map((x) => [x, t(`tpc_${x}`)])], '');
  topic.setAttribute('aria-label', t('tpcLabel'));
  const form = h('form', { novalidate: true }, topic, h('label', { class: 'sr-only', for: 'dock-text' }, t('msgWrite')), h('div', { class: 'dock-write' }, text, send), status,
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
      await api('POST', `${base()}/messages/${id}`, { body, ...(topic.value ? { topic: topic.value } : {}) });
      topic.value = '';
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
/** What it can answer: the side it is for, the beginnings of words in three languages, where to go. A word that tells
    the topic by itself is plain, "~" marks one that many questions share, "a+b" needs both, "-" speaks against. */
const ANSWERS = {
  create: ['buyer', '~созда ~размест ~опубликов созда+заявк размест+заявк нов+заявк нужн+начать как+опубликов ~заявк ~запрос ~жаса ~жария жаса+өтінім орналастыр жаңа+өтінім керек+баста ~өтінім create new+request post+request need+start publish+how ~request', '#/requests/new'],
  excel: ['buyer', 'ворд строк+встав строк+таблиц ~строк гугл google+sheet ~файл ~file rows excel эксел таблиц спецификац встав+спис ~спис ~скопир вруч кесте тізім+қою ~тізім ~көшір paste spreadsheet table ~list ~copy', '#/requests/new'],
  compare: ['buyer', 'отлич разниц лучше+предложен айырма жақсы+ұсыныс better difference сравн выгод дешев кто+дешев лучш+предложен выбрать+поставщ ~предложен салыстыр тиімді арзан ~ұсыныс compar cheap best+offer which+offer ~offer', '#/requests'],
  few: ['buyer', 'мало никто откликн только+ответ нет+ответ нет+предложен не+отвеча ешкім жауап+аз ұсыныс+аз жауап+жоқ ұсыныс+жоқ жауап+ақ few nobody no+answer no+offers no+replies only+replied only+answered', '#/requests'],
  change: ['buyer', 'дописа добав+позиц добав+заявк забыл+указ жөнде қате+сан correct add+item forgot+add измен помен исправ редактир продл перенес отмен+заявк закры+заявк ~срок ~количеств өзгерт түзет ұзарт жабу+өтінім ~мерзім ~сан change edit extend fix cancel+request close+request wrong+date ~deadline ~quantity', '#/requests'],
  repeat: ['buyer', 'тағы+өтінім өткен+өтінім last+time same+last повтор опять ещё+раз снова прошл+заявк похож+заявк прежн+заявк скопир+заявк кажд+месяц қайтала ұқсас+өтінім бұрынғы+өтінім repeat again same+every previous+request copy+request duplicate', '#/requests'],
  draft: ['buyer', 'чернов сохран+заявк позже+заполн потом+заполн заполн+завтра жоба аяқтам кейін+толтыр сақта+өтінім draft unfinished finish+later finish+filling save+request', '#/requests'],
  check: ['buyer', 'верну+модер sent+back request+back модерат модерац провер+заявк верну+заявк отклон+заявк модерация тексер+өтінім қайтар+өтінім moderat request+checked request+returned request+rejected', '#/requests'],
  answer: ['supplier', 'похож+предлож замен+предлож ұқсас+ұсын similar+offer similar+instead ответить+заявк отвеч+заявк предлож+цен част+позиц аналог ~ответ ~предлож ~цен жауап+бер баға+ұсын баға+бер позиция+ғана балама ~жауап ~ұсыныс answer+request send+offer some+items part+items half+items equivalent ~answer ~offer ~price', '#/feed'],
  empty: ['supplier', 'не+приход+заявк өтінім+келме not+getting+requests no+new+requests пуст нет+заявок не+вижу+заявк подход+заявк категори раздел өтінім+жоқ өтінім+көрін бос санат no+requests see+requests+not empty category', '#/company'],
  update: ['supplier', 'обнов измен помен отозв сниз продл+предложен ошиб+цен ошиб+предложен убрать+предложен ~предложен ~отправлен жаңарт өзгерт қайтар ұзарт+ұсыныс төмендет қате+баға қате+ұсыныс ~ұсыныс ~жібер update change withdraw lower extend+offer correct+offer wrong+price take+back ~offer', '#/offers'],
  plan: ['supplier', 'тариф подписк лимит стоит сколько+стоит сколько+плат бесплатн бесплатн+ответ списа помесяч потрач спис+карт выгод+год жазылым шектеу тегін тегін+жауап тұрады қанша+тұр қанша+төле таусыл plan+free subscription limit cost how+much free free+answers trial charge monthly yearly', '#/plan'],
  rivals: ['supplier', 'конкурент чуж+цен чуж+предложен друг+поставщик друг+цен бәсекелес басқа+жеткізуші басқа+баға competitor rival other+supplier others+offer', null],
  chat: [null, 'message+company переписк чат написа+поставщ написа+покупат сообщен хат+алмас жазу+жеткізуш жазу+сатып чат chat write+supplier write+buyer message хабарлама', '#/requests'],
  contacts: [null, 'созвон связат хабарлас reach+supplier reach+buyer контакт телефон позвон связа+поставщ связа+покупат почт+поставщ почт+покупат номер+поставщ номер+покупат скры+имя скры+назван байланыс нөмір contact phone phone+number call+supplier call+buyer name+hidden email+supplier email+buyer', null],
  money: [null, 'кто+доставл кто+вез кім+жеткізе тасымал who+deliver комисс процент оплат заплат расчет расчёт договор счет счёт бесплатн стоит доставк отслед комиссия пайыз төле ақша шарт шот тегін commission percent pay payment money contract invoice cost free delivery+track deliver+who shipment -налог -салық -ққс -tax', null],
  oblige: [null, 'должен+куп должен+плат+выб обязан обязат+куп передум+выб выбор+обяз отказ+выбор міндет+алу міндет+алам айны+таңда oblig binding have+buy must+buy changed+mind', null],
  who: [null, 'частн+лиц private+person person+use жеке+тұлға кто+участв зарегистр ип физлиц физическ личн+покуп бытов домой жк жеке тіркел тұрмыс register individual personal household resident foreign', null],
  goods: [null, 'запрещ разреш+прода продукт+питан еда мясо овощ лекарств табак сигарет алкогол оруж ~категори тыйым азық ет көкөніс дәрі темекі арақ қару ~санат prohibited allowed+sell food medicine tobacco cigarette alcohol weapon ~category', null],
  team: [null, 'менеджер+добав добав+человек менеджер+қос адам+қос add+person add+manager staff сотрудник коллег команд роль наблюдат доступ приглаш уволи қызметкер әріптес рөл рұқсат шақыр бақылаушы team colleague employee role invit access', '#/team'],
  notices: [null, 'уведомл письм рассылк хабарлан хат+кел хат+көп notification email letters', '#/notifications'],
  figures: [null, 'сколько+выигра сколько+сделок won+deals won+offers қанша+жең аналитик график статистик показател отчет отчёт талдау статистика көрсеткіш есеп analytic chart statistic report+month figures', '#/analytics'],
  reviews: [null, 'отзыв рейтинг оценк+компан средн+оценк репутац пікір рейтинг орташа+баға review rating reputation', '#/reviews'],
  report: [null, 'жалоб пожалов мошен спам обман оскорб шағым алаяқ алда қорла report+message fraud scam spam complain insult insult+message', '#/reports'],
  safety: [null, 'парол код вход+защит безопас взлом passkey құпия код кіру+қорға қауіпсіз бұзып password code secur hack sign+without', '#/security'],
  leave: [null, 'тіркелгі+жой удал+регистрац удал+аккаунт удал+учет удал+учёт удал+профил аккаунт+жой delete+account remove+account close+account', '#/security'],
  support: [null, 'поддержк не+работа не+груз не+откры не+нажим не+жм завис сломал сбой ~помо ~ошиб ~кнопк қолдау істемей ашылмай ашылмайды ~көмек ~қате support not+work nothing+work not+load nothing+load broken stuck ~help ~error ~button', null],
};
const topics = () => Object.keys(ANSWERS).filter((x) => (!ANSWERS[x][0] || ANSWERS[x][0] === side()) && (x !== 'plan' || state.plans));
/** Other words for the same thing, brought to one before the topics are weighed. */
const SAME = { продавец: 'поставщик', продавц: 'поставщик', клиент: 'покупатель', заказчик: 'покупатель', сатушы: 'жеткізуші', тапсырыс: 'өтінім', тендер: 'заявка', лот: 'заявка',
  seller: 'supplier', vendor: 'supplier', customer: 'buyer', client: 'buyer', quot: 'offer', bid: 'offer', tender: 'request', order: 'request' };
/** Topics by the words of the question, the surest first. Words that many questions share are not enough by themselves:
    "I do not know" is better than the wrong answer. */
export function match(text, among, least = 3) {
  const words = (text.toLowerCase().match(/[\p{L}\d]{2,}/gu) ?? []).map((word) => SAME[Object.keys(SAME).find((x) => word.startsWith(x))] ?? word);
  const has = (stem) => words.some((word) => stem.length < 3 ? word === stem : word.startsWith(stem));
  const score = (topic) => ANSWERS[topic][1].split(' ').reduce((sum, x) => {
    const parts = x.replace(/^[~-]/, '').split('+');
    return parts.every(has) ? sum + (x[0] === '-' ? -5 : x[0] === '~' ? 1 : parts.length > 1 ? 4 : 3) : sum;
  }, 0);
  return among.map((topic) => [topic, score(topic)]).filter(([, n]) => n >= least).sort((a, b) => b[1] - a[1]).map(([topic]) => topic);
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
    get('title') && [...get('title')].length < 10 && t('asF_title'), !get('categoryCode') && t('asF_category'), !get('description') && t('asF_description'),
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
  const tell = (found, near = []) => {
    const [topic, ...more] = found;
    const href = topic && ANSWERS[topic][2];
    reply.replaceChildren(...(topic ? [h('h3', null, t(`asQ_${topic}`)), h('p', null, t(`asA_${topic}`, { price: '9 900', year: '99 000' })), href ? h('p', null, h('a', { class: 'btn btn-secondary', href }, t('asOpen'))) : null, more.length ? chips(more.slice(0, 2)) : null]
      : [h('p', null, t(near.length ? 'asNear' : 'asUnknown')), near.length ? chips(near.slice(0, 3)) : null]).filter(Boolean));
    reply.scrollIntoView({ block: 'nearest' });
  };
  form.addEventListener('submit', (event) => { event.preventDefault(); if (ask.value.trim()) tell(match(ask.value, topics()), match(ask.value, topics(), 1)); });
  fill(t('asTitle'), null, h('div', { class: 'dock-body' }, h('p', { class: 'hint' }, t('asLead')),
    h('section', null, h('h3', null, t('asNow')), jobs.length ? h('ul', { class: 'dock-jobs' }, jobs) : h('p', null, t(now.todo ? 'asCalm' : 'loading'))),
    tip ? about : null, h('section', null, form, reply, chips(topics().slice(0, 5)))));
}

// ---------- Keeping up ----------
export function setupDock() {
  window.addEventListener('resize', placeButton);
  window.visualViewport?.addEventListener('resize', placeButton);
  document.addEventListener('focusout', () => requestAnimationFrame(placeButton));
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