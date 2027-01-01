// Klick 3.2, phase 1 (TAP-184): the parts every page is built of. One part - one place: a page never writes the markup of a badge, a notice
// or a table by itself. This file knows nothing about companies, requests or the API: it takes texts and nodes and gives a node back.
// How each part is used: docs/klick-redesign/DESIGN_SYSTEM.md. Colours, sizes and spaces are the tokens of app.css.
import { FIELD_LABELS, textOf } from './language.js';

// ---------- Ground ----------
function safeGet(key) { try { return localStorage.getItem(key); } catch { return null; } }
function safeSet(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } }
function t(key, vars) {
  let text = textOf(key);
  for (const [name, value] of Object.entries(vars ?? {})) text = text.replace(`{${name}}`, () => String(value));
  return text;
}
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
function announce(text) {
  const status = document.getElementById('status');
  status.textContent = '';
  setTimeout(() => { status.textContent = text; }, 50);
}
let uid = 0;
const nextId = () => `f${++uid}`;

// ---------- Pictures ----------
const ICONS = {
  moon: 'M20.5 14.7A8.6 8.6 0 0 1 9.3 3.5 9 9 0 1 0 20.5 14.7Z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-14v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19m0-14-1.5 1.5m-11 11L5 19',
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

// ---------- Button, Input, Select, Search ----------
function button(label, attrs = {}) {
  return h('button', { type: 'button', class: 'btn', ...attrs }, label);
}
function input(name, type = 'text', value = '', extra = {}) {
  return h('input', { name, type, value: value ?? '', ...extra });
}
function select(name, options, value, { required, placeholder } = {}) {
  return h('select', { name, required },
    placeholder ? h('option', { value: '' }, placeholder) : null,
    options.map(([code, label]) => h('option', { value: code, selected: code === value }, label)));
}
/** A search field with its name above it. */
function searchField(label, name, value = '', { hint, ...attrs } = {}) {
  return field(label, h('input', { type: 'search', name, maxlength: '100', autocomplete: 'off', value, ...attrs }), hint ? { hint } : {});
}
function field(label, input, { hint, optional } = {}) {
  const id = input.id || nextId();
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
  input.id = input.id || nextId();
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
function required(form, names) {
  const errors = [];
  for (const name of names) {
    const control = form.elements.namedItem(name);
    if (control && !String(control.value).trim()) errors.push({ name, message: t('errRequired') });
  }
  return errors;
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
export function unfold(form) {
  for (const part of form.querySelectorAll('details.more-fields')) if (part.querySelector('[aria-invalid="true"]')) part.open = true;
}

// ---------- StatusBadge ----------
/** kind: '' | ok | warn | err | brand, with a class beside it if needed ('warn nowrap'); or { kind, ...attributes }. */
const KINDS = ['ok', 'warn', 'err', 'brand'];
const dress = (base, kind) => { const { kind: name = '', ...attrs } = typeof kind === 'object' && kind ? kind : { kind: kind ?? '' }; return { class: [base, ...name.split(' ').filter(Boolean).map((x) => (KINDS.includes(x) ? `${base}-${x}` : x))].join(' '), ...attrs }; };
const badge = (kind, ...words) => h('span', dress('badge', kind), words);
/** Whether something fits: green, yellow, red or grey, always with a sign and words. */
const MARK = { ok: ['ok', '\u2713'], ask: ['warn', '?'], no: ['err', '\u00d7'], none: ['', '-'] };
const fitMark = (state, words) => badge(`mark ${MARK[state][0]}`, h('i', { 'aria-hidden': 'true' }, MARK[state][1]), words);

// ---------- Notification, EmptyState, ErrorState, Skeleton ----------
/** Said on the page: kind as in a badge. { kind: 'ok', role: 'status' } is read aloud when it appears. */
const noteBox = (kind, ...content) => h('div', dress('notice', kind), content);
/** Nothing to show yet: says so and, where there is one, gives the next step. */
const emptyBox = (text, ...actions) => h('div', { class: 'panel empty' }, h('span', { class: 'slip-icon', 'aria-hidden': 'true' }, icon('list')), h('p', null, text), actions.filter(Boolean).length ? h('div', { class: 'actions' }, actions) : null);
/** Something did not come: what happened in words, and the way to try again or to go on. */
const failedBox = (text, again, ...ways) => h('div', { class: 'panel failed', role: 'alert' }, h('p', null, text), again || ways.length ? h('div', { class: 'actions' }, again ? button(t('uiAgain'), { onclick: again }) : null, ways) : null);
/** The place of what is being loaded: grey lines for the eye, words for a screen reader. */
const skeleton = (lines = 3) => h('div', { class: 'skeleton', 'aria-busy': 'true' }, h('span', { class: 'sr-only' }, t('loading')), Array.from({ length: lines }, () => h('i', { 'aria-hidden': 'true' })));

// ---------- MetricCard ----------
/** A figure with its name and why it is so. href: the whole card is a link. */
const metric = (name, value, why, { href, plain, ...attrs } = {}) => {
  const inside = [h('span', null, name), h('b', null, value), why ? (why instanceof Node ? why : h('span', { class: 'hint' }, why)) : null];
  return h('li', { class: plain ? null : 'tile', ...attrs }, href ? h('a', { href }, inside) : plain ? h('div', null, inside) : inside);
};
const metrics = (...cards) => h('ul', { class: 'tiles figures' }, cards);
/** Parts of the approved prototype (TAP-188): a sheet with its own head, two columns, a line that asks for an action, bars by size. */
const box = (title, { right, sub, id = nextId(), kind = '', level = 'h2', ...attrs } = {}, ...content) => h('section', { class: ['box', kind].filter(Boolean).join(' '), 'aria-labelledby': id, ...attrs },
  h('div', { class: 'box-h' }, h('div', null, h(level, { id }, title), sub ? h('p', { class: 'hint' }, sub) : null), right), content);
const split = (left, right) => h('div', { class: 'split' }, h('div', { class: 'split-main' }, left), h('div', { class: 'split-side' }, right));
const task = (sign, title, text, action, attrs = {}) => h('li', { class: 'task', ...attrs }, h('span', { class: 'task-icon', 'aria-hidden': 'true' }, icon(sign)), h('div', null, h('h3', null, title), text ? h('p', null, text) : null), action);
/** rows: [name, value in words, size]. The bar repeats the value for the eye. */
function barList(rows) {
  const top = Math.max(...rows.map((r) => r[2]), 1);
  return h('ul', { class: 'bars' }, rows.map(([name, value, size]) => {
    const line = h('i', { 'aria-hidden': 'true' }, h('b'));
    line.firstChild.style.width = `${Math.max(size ? 2 : 0, Math.round((size / top) * 100))}%`;
    return h('li', null, h('span', null, name), h('strong', null, value), line);
  }));
}
/** A list with the look of a table: the name, the values under the heads, one action. rows: [title node, words under it, values, action]. */
function rowList(heads, rows, foot) {
  const sized = (node) => { node.style.setProperty('--cols', heads.length - 1); return node; };
  return h('div', { class: 'box row-list' }, sized(h('div', { class: 'row-head', 'aria-hidden': 'true' }, heads.map((x) => h('span', null, x)), h('span'))),
    h('ul', { class: 'cards rows' }, rows.map(([title, under, values, action]) => sized(h('li', { class: 'card row' }, h('div', { class: 'row-name' }, h('h2', null, title), under ? h('p', { class: 'hint' }, under) : null),
      values.map((v, i) => h('div', { class: 'row-cell' }, h('span', { class: 'row-label' }, heads[i + 1]), h('div', null, v))), h('div', { class: 'row-act' }, action))))), foot ? h('p', { class: 'box-foot' }, foot) : null);
}
const metricStrip = (label, cards, even = false) => h('section', { 'aria-label': label }, h('ul', { class: even ? 'kpi even' : 'kpi' }, cards));

// ---------- Tabs, Breadcrumbs, FilterBar ----------
/** items: { href, text, current, n }. current: 'page' where a tab is an address of its own, 'true' where it is a view of one list. */
const tabBar = (label, items) => h('nav', { class: 'tabs', 'aria-label': label }, items.filter(Boolean).map((x) => h('a', { class: 'btn btn-secondary', href: x.href, 'aria-current': x.current || null }, x.text, x.n === undefined ? null : h('span', { class: 'tab-n' }, String(x.n)))));
/** Where the page is: { name, href } of the section and the name of the page inside it. */
const breadcrumbs = (section, title) => (!section?.href ? [h('span', null, section?.name ?? title)] : [h('a', { href: section.href }, section.name), h('span', { 'aria-hidden': 'true' }, ' / '), h('span', { class: 'crumb-page' }, title)]);
/** On a phone a filter shows its search field; the rest opens under a button that counts what is chosen. */
function foldFilter(form, chosen) {
  const more = h('button', { type: 'button', class: 'btn btn-secondary filter-more', 'aria-expanded': 'false', onclick: () => {
    more.setAttribute('aria-expanded', String(form.classList.toggle('is-open')));
  } }, icon('sliders'), h('span', null, t('filters')), chosen ? h('span', { class: 'count' }, String(chosen)) : null);
  form.classList.add('fold');
  form.querySelector('.grid2').before(more);
  return form;
}

// ---------- Modal, Drawer, Tooltip ----------
/**
 * A window over the page. side: a sheet from the right (on a phone both come from below). The browser keeps the focus inside, Escape closes,
 * and the focus goes back to where it was. head: its title; label: only for a screen reader.
 */
function modal({ head, label, side = false, name = 'dialog', onclose }, ...content) {
  const id = nextId();
  const node = h('dialog', { class: side ? `${name} drawer` : name, 'aria-labelledby': head ? id : null, 'aria-label': head ? null : label }, head ? h('h2', { id }, head) : null, content);
  if (onclose) node.addEventListener('close', onclose);
  node.addEventListener('click', (event) => { if (side && event.target === node) node.close(); });
  return node;
}
/** The way into a window that stands on the page beside its button. */
const opener = (label, node, attrs = {}) => { const { onopen, ...rest } = attrs; return button(label, { 'aria-haspopup': 'dialog', ...rest, onclick: () => { node.showModal(); onopen?.(); } }); };
/** A short explanation behind a question mark: by a press or a key, not only by a mouse. */
function tip(about, words) {
  const id = nextId(), text = h('span', { class: 'tip-text', id, role: 'status' });
  const sign = h('button', { type: 'button', class: 'tip-sign', 'aria-expanded': 'false', 'aria-controls': id, 'aria-label': t('uiTip', { name: about }) }, '?');
  const show = (on) => { sign.setAttribute('aria-expanded', String(on)); text.textContent = on ? words : ''; };
  sign.addEventListener('click', () => show(!text.textContent));
  sign.addEventListener('keydown', (event) => { if (event.key === 'Escape' && text.textContent) { event.stopPropagation(); show(false); } });
  return h('span', { class: 'tip' }, sign, text);
}

// ---------- Facts, SourceViewer ----------
/** Names and values. A row is [name, value] or ready nodes; an empty row is left out. */
const factList = (...rows) => h('dl', { class: 'facts' }, rows.filter(Boolean).map((r) => (Array.isArray(r) && r.length === 2 && !Array.isArray(r[0]) && !(r[0] instanceof Node) ? [h('dt', null, r[0]), h('dd', null, r[1])] : r)));
/** Where a price or a characteristic comes from: the source and its dates as facts, the way to the original, and what it does not prove. */
const sourceView = ({ rows, href, open, note }, ...actions) => h('div', { class: 'source-view' }, factList(...rows), note ? h('p', { class: 'hint' }, note) : null,
  href || actions.length ? h('div', { class: 'actions' }, href ? h('a', { class: 'btn btn-secondary', href, target: '_blank', rel: 'noopener noreferrer' }, open) : null, actions) : null);

// ---------- DecisionPanel ----------
/** The dark panel beside a table: folded to its sum on a narrow screen. The numbers come from the page: the panel counts nothing. */
const decisionPanel = ({ head, total, open, status = 'none' }, ...content) => h('details', { class: 'panel aside', 'data-decision': status, open }, h('summary', null, h('span', null, head), total), content);

// ---------- DataTable ----------
const compare = (a, b) => (a === null || a === undefined ? 1 : b === null || b === undefined ? -1 : typeof a === 'string' ? a.localeCompare(b) : a < b ? -1 : a > b ? 1 : 0);
/**
 * columns: { key, title, width, num, fixed, off, node(row), sort(row), text(row) }; rows are plain objects with an id.
 * group(row): what the row is about, as [key, words]; it gives the switches "by line" and "differences" (TAP-189).
 * tools: { filters: [[value, words, (row) => boolean]], more(row), exportRows(rows), name }.
 */
export function dataTable(columns, rows, { filters = [], filterName, more, exportRows, name, memory, group }) {
  const kept = (() => { try { return JSON.parse(safeGet(memory) || 'null'); } catch { return null; } })();
  const off = new Set(Array.isArray(kept) ? kept : columns.filter((x) => x.off).map((x) => x.key));
  const picked = new Set(), widths = new Map(columns.map((x) => [x.key, x.width]));
  let order = null, down = false, words = '', kind = '', grouped = false, differ = false, apart = new Map();
  const shown = () => columns.filter((x) => x.fixed || !off.has(x.key));
  const table = h('table', { class: 'stack dt' }), cols = h('colgroup'), head = h('tr'), body = h('tbody'), found = h('p', { class: 'hint', role: 'status' });
  table.append(cols, h('thead', null, head), body);
  const PICK = exportRows ? 44 : 0;
  const size = () => {
    const list = shown();
    cols.replaceChildren(...[...(PICK ? [PICK] : []), ...list.map((x) => widths.get(x.key))].map((w) => { const col = h('col'); col.style.width = `${w}px`; return col; }));
    table.style.width = `max(100%, ${PICK + list.reduce((sum, x) => sum + widths.get(x.key), 0)}px)`;
  };
  const visible = () => {
    const pass = filters.find(([value]) => value === kind)?.[2], parts = words.toLowerCase().split(/\s+/).filter(Boolean);
    const list = rows.filter((row) => (!pass || pass(row)) && parts.every((part) => columns.some((x) => String(x.text(row)).toLowerCase().includes(part))));
    const by = columns.find((x) => x.key === order);
    return by ? list.sort((a, b) => compare(by.sort(a), by.sort(b)) * (down ? -1 : 1)) : list;
  };
  const send = exportRows ? button('', { class: 'btn btn-secondary', onclick: () => { const list = visible(); exportRows(picked.size ? list.filter((x) => picked.has(x.id)) : list); } }) : null;
  const count = () => { if (send) send.textContent = picked.size ? t('cpExportN', { n: [...visible()].filter((x) => picked.has(x.id)).length }) : t('cpExport'); };
  const sortBy = select('dtSort', [['', t('cpAsReceived')], ...columns.map((x) => [x.key, x.title])], '');
  sortBy.addEventListener('change', () => { order = sortBy.value || null; down = false; draw(); });
  function heading(x) {
    const cell = h('th', { scope: 'col', class: `${x.num ? 'num' : ''} ${x.fixed ? 'dt-fixed' : ''}`.trim() || null, 'aria-sort': order === x.key ? (down ? 'descending' : 'ascending') : null },
      button(x.title, { class: 'dt-sort', 'data-sort': x.key, onclick: () => { down = order === x.key ? !down : false; order = x.key; sortBy.value = x.key; draw(); head.querySelector(`[data-sort="${x.key}"]`)?.focus(); announce(`${x.title}: ${t(down ? 'cpDown' : 'cpUp')}`); } }));
    const grip = h('span', { class: 'dt-grip', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': t('cpWidth', { name: x.title }), 'aria-valuemin': '80', 'aria-valuemax': '520', 'aria-valuenow': String(widths.get(x.key)) });
    const set = (value) => { const w = Math.min(520, Math.max(80, Math.round(value))); widths.set(x.key, w); grip.setAttribute('aria-valuenow', String(w)); size(); };
    grip.addEventListener('keydown', (event) => { const step = { ArrowLeft: -20, ArrowRight: 20 }[event.key]; if (!step) return; event.preventDefault(); set(widths.get(x.key) + step); });
    grip.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      const from = event.clientX, was = widths.get(x.key);
      grip.setPointerCapture(event.pointerId);
      const move = (e) => set(was + e.clientX - from);
      grip.addEventListener('pointermove', move);
      grip.addEventListener('lostpointercapture', () => grip.removeEventListener('pointermove', move), { once: true });
    });
    cell.append(grip);
    return cell;
  }
  const open = new Set();
  /** The columns of a group in which its rows do not say the same. */
  const differences = (list) => { const by = new Map(); for (const row of list) { const [key] = group(row); by.set(key, [...(by.get(key) ?? []), row]); } return new Map([...by].map(([key, own]) => [key, new Set(columns.filter((x) => !x.fixed && new Set(own.map((row) => String(x.text(row)))).size > 1).map((x) => x.key))])); };
  function line(row) {
    const other = differ ? apart.get(group(row)[0]) : null;
    const list = shown(), tick = exportRows ? h('input', { type: 'checkbox', checked: picked.has(row.id), 'aria-label': `${t('cpPick')}: ${row.name}` }) : null;
    tick?.addEventListener('change', () => { if (tick.checked) picked.add(row.id); else picked.delete(row.id); count(); });
    const rest = h('tr', { class: 'dt-more', hidden: !open.has(row.id) }), fill = () => { if (!rest.firstChild) rest.append(h('td', { colspan: String(list.length + (PICK ? 1 : 0)) }, more(row))); };
    if (open.has(row.id)) fill();
    const unfold = button(t('cpMore'), { class: 'link-btn', 'aria-expanded': String(open.has(row.id)), 'aria-label': `${t('cpMore')}: ${row.name}`, onclick: () => {
      const now = !open.has(row.id);
      if (now) open.add(row.id); else open.delete(row.id);
      fill();
      rest.hidden = !now;
      unfold.setAttribute('aria-expanded', String(now));
    } });
    return [h('tr', { 'data-row': row.id }, tick ? h('td', { class: 'dt-pick', 'data-label': t('cpPick') }, tick) : null,
      list.map((x, i) => h(x.fixed ? 'th' : 'td', { scope: x.fixed ? 'row' : null, 'data-label': x.title, class: `${x.num ? 'num' : ''} ${x.fixed ? 'dt-fixed' : ''} ${other?.has(x.key) ? 'is-apart' : ''}`.trim() || null }, h('div', null, x.node(row), other?.has(x.key) ? h('span', { class: 'sr-only' }, ` (${t('cpApart')})`) : null, i === 0 ? h('div', null, unfold) : null)))), rest];
  }
  function draw() {
    const list = visible();
    size();
    const all = exportRows ? h('input', { type: 'checkbox', 'aria-label': t('cpPickAll'), checked: list.length > 0 && list.every((x) => picked.has(x.id)) }) : null;
    all?.addEventListener('change', () => { for (const x of list) if (all.checked) picked.add(x.id); else picked.delete(x.id); draw(); });
    head.replaceChildren(...(all ? [h('th', { class: 'dt-pick' }, all)] : []), ...shown().map(heading));
    if (differ) apart = differences(list);
    if (grouped) {
      const heads = new Map();
      for (const row of list) { const [key, title] = group(row); if (!heads.has(key)) heads.set(key, { title, rows: [] }); heads.get(key).rows.push(row); }
      body.replaceChildren(...[...heads].sort((a, b) => compare(a[0], b[0])).flatMap(([, x]) => [h('tr', { class: 'dt-group' }, h('th', { colspan: String(shown().length + (PICK ? 1 : 0)), scope: 'rowgroup' }, h('span', null, x.title))), ...x.rows.flatMap(line)]));
    } else body.replaceChildren(...list.flatMap(line));
    found.textContent = list.length ? t('cpFound', { n: list.length, all: rows.length }) : t('cpNothing');
    count();
  }
  const finder = searchField(t('cpFind'), 'dtFind'), find = finder.querySelector('input');
  find.addEventListener('input', () => { words = find.value; draw(); });
  const chips = filters.length ? [['', t('cpAny'), () => true], ...filters].map(([value, text, test]) => button([text, ' ', h('span', { class: 'chip-n' }, String(rows.filter(test).length))], { class: 'chip', 'data-kind': value, 'aria-pressed': String(value === kind), onclick: () => {
    kind = value;
    for (const x of chips) x.setAttribute('aria-pressed', String(x.dataset.kind === kind));
    draw();
  } })) : null;
  const flip = (key, get, set) => { const node = button(t(key), { class: 'chip', 'data-flip': key, 'aria-pressed': 'false', onclick: () => { set(!get()); node.setAttribute('aria-pressed', String(get())); draw(); } }); return node; };
  const flips = group ? h('div', { class: 'chips dt-flips', role: 'group', 'aria-label': t('cpLook') }, flip('cpGroup', () => grouped, (v) => { grouped = v; }), flip('cpDiffer', () => differ, (v) => { differ = v; })) : null;
  const choose = h('details', { class: 'dt-cols' }, h('summary', { class: 'btn btn-secondary' }, t('cpColumns')), h('div', { class: 'dt-list' }, columns.filter((x) => !x.fixed).map((x) => {
    const box = h('input', { type: 'checkbox', name: 'dtColumn', value: x.key, checked: !off.has(x.key) });
    box.addEventListener('change', () => { if (box.checked) off.delete(x.key); else off.add(x.key); safeSet(memory, JSON.stringify([...off])); draw(); });
    return check(x.title, box);
  })));
  choose.addEventListener('keydown', (event) => { if (event.key === 'Escape' && choose.open) { choose.open = false; choose.querySelector('summary').focus(); } });
  choose.addEventListener('focusout', (event) => { if (event.relatedTarget && !choose.contains(event.relatedTarget)) choose.open = false; });
  draw();
  return h('div', { class: 'dt-box' }, h('div', { class: 'dt-tools' }, finder, h('div', { class: 'dt-by' }, field(t('cpSort'), sortBy)), choose, send), chips ? h('div', { class: 'chips', role: 'group', 'aria-label': filterName }, chips) : null, flips, found,
    h('div', { class: 'dt-scroll', role: 'region', tabindex: '0', 'aria-label': name }, table));
}

export {
  announce, append, badge, barList, box, breadcrumbs, button, check, clearErrors, decisionPanel, emptyBox, factList, failedBox, field, fitMark, foldFilter, h, icon, input, metric, metrics, metricStrip, modal, rowList, nextId, noteBox, opener, radios, required,
  safeGet, safeSet, searchField, select, showErrors, skeleton, split, task, sourceView, t, tabBar, tip,
};
