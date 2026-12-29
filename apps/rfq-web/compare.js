// TAP-176: every offered line in one table - sorted, searched, filtered, with columns to choose and to widen, lines to mark and to unfold.
// It shows only what the offers say. Three things are never mixed: whether the goods fit, where the price comes from, whether it still holds.
import { announce, button, check, dateText, dateTimeText, field, h, money, safeGet, safeSet, select, t, unitName } from './app.js';
import { paymentText } from './deals.js';
import { answerTo, pointState, specPoints } from './specs.js';

const MARK = { ok: ['badge-ok', '\u2713'], ask: ['badge-warn', '?'], no: ['badge-err', '\u00d7'], none: ['', '-'] };
const badge = (kind, words) => h('span', { class: `badge mark ${MARK[kind][0]}`.trim() }, h('i', { 'aria-hidden': 'true' }, MARK[kind][1]), words);
export const FITS = { fits: 'ok', ask: 'ask', differs: 'no', asked: 'none', unknown: 'none', absent: 'none' };
/**
 * Whether the offered goods fit, by the answers of the supplier. Only an equivalent with every mandatory point answered "matches"
 * fits; the goods "as asked" are the supplier's word, nobody confirmed it, so they get no green mark.
 */
export function fitOf(mine, item) {
  if (!mine || mine.availability === 'unavailable') return 'absent';
  if (!mine.analog) return 'asked';
  const must = specPoints(item?.specs).filter((x) => !x.wish).map((x) => pointState(x.asked, answerTo(mine.analogParams, x.asked)));
  if (!must.length) return 'unknown';
  return must.includes('differs') ? 'differs' : must.every((x) => x === 'meets') ? 'fits' : 'ask';
}
/** Whether the price can be relied on today. */
export const priceState = (o) => (o.outdated ? 'old' : o.status === 'expired' || new Date(o.validUntil) <= new Date() ? 'over' : 'valid');
/** Why the calculation does not take this price; null when it does. The server has the same rule (rfq/decide.ts): an equivalent waits for the buyer. */
export const leftOut = (mine, o) => (mine.availability === 'unavailable' ? 'absent' : mine.short ? 'short' : mine.unitPriceMinor === null ? 'absent' : priceState(o) !== 'valid' ? priceState(o) : mine.analog ? 'analog' : null);
const HOLDS = { old: 'ask', over: 'no', valid: 'ok' };

const compare = (a, b) => (a === null || a === undefined ? 1 : b === null || b === undefined ? -1 : typeof a === 'string' ? a.localeCompare(b) : a < b ? -1 : a > b ? 1 : 0);
/**
 * columns: { key, title, width, num, fixed, off, node(row), sort(row), text(row) }; rows are plain objects with an id.
 * tools: { filters: [[value, words, (row) => boolean]], more(row), exportRows(rows), name }.
 */
export function dataTable(columns, rows, { filters = [], filterName, more, exportRows, name, memory }) {
  const kept = (() => { try { return JSON.parse(safeGet(memory) || 'null'); } catch { return null; } })();
  const off = new Set(Array.isArray(kept) ? kept : columns.filter((x) => x.off).map((x) => x.key));
  const picked = new Set(), widths = new Map(columns.map((x) => [x.key, x.width]));
  let order = null, down = false, words = '', kind = '';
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
  function line(row) {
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
      list.map((x, i) => h(x.fixed ? 'th' : 'td', { scope: x.fixed ? 'row' : null, 'data-label': x.title, class: `${x.num ? 'num' : ''} ${x.fixed ? 'dt-fixed' : ''}`.trim() || null }, h('div', null, x.node(row), i === 0 ? h('div', null, unfold) : null)))), rest];
  }
  function draw() {
    const list = visible();
    size();
    const all = exportRows ? h('input', { type: 'checkbox', 'aria-label': t('cpPickAll'), checked: list.length > 0 && list.every((x) => picked.has(x.id)) }) : null;
    all?.addEventListener('change', () => { for (const x of list) if (all.checked) picked.add(x.id); else picked.delete(x.id); draw(); });
    head.replaceChildren(...(all ? [h('th', { class: 'dt-pick' }, all)] : []), ...shown().map(heading));
    body.replaceChildren(...list.flatMap(line));
    found.textContent = list.length ? t('cpFound', { n: list.length, all: rows.length }) : t('cpNothing');
    count();
  }
  const find = h('input', { type: 'search', name: 'dtFind', maxlength: '100', autocomplete: 'off' });
  find.addEventListener('input', () => { words = find.value; draw(); });
  const chips = filters.length ? [['', t('cpAny'), () => true], ...filters].map(([value, text, test]) => button([text, ' ', h('span', { class: 'chip-n' }, String(rows.filter(test).length))], { class: 'chip', 'data-kind': value, 'aria-pressed': String(value === kind), onclick: () => {
    kind = value;
    for (const x of chips) x.setAttribute('aria-pressed', String(x.dataset.kind === kind));
    draw();
  } })) : null;
  const choose = h('details', { class: 'dt-cols' }, h('summary', { class: 'btn btn-secondary' }, t('cpColumns')), h('div', { class: 'dt-list' }, columns.filter((x) => !x.fixed).map((x) => {
    const box = h('input', { type: 'checkbox', name: 'dtColumn', value: x.key, checked: !off.has(x.key) });
    box.addEventListener('change', () => { if (box.checked) off.delete(x.key); else off.add(x.key); safeSet(memory, JSON.stringify([...off])); draw(); });
    return check(x.title, box);
  })));
  choose.addEventListener('keydown', (event) => { if (event.key === 'Escape' && choose.open) { choose.open = false; choose.querySelector('summary').focus(); } });
  choose.addEventListener('focusout', (event) => { if (event.relatedTarget && !choose.contains(event.relatedTarget)) choose.open = false; });
  draw();
  return h('div', { class: 'dt-box' }, h('div', { class: 'dt-tools' }, field(t('cpFind'), find), h('div', { class: 'dt-by' }, field(t('cpSort'), sortBy)), choose, send), chips ? h('div', { class: 'chips', role: 'group', 'aria-label': filterName }, chips) : null, found,
    h('div', { class: 'dt-scroll', role: 'region', tabindex: '0', 'aria-label': name }, table));
}

/** The offered lines of a request. toCard(o): opens the whole offer; exportRows(rows): the marked lines as a file. */
export function offerLines(r, offers, lines, { toCard, exportRows }) {
  const rows = [];
  for (const [lineNo, line] of lines) for (const o of offers) {
    const mine = (line.offers ?? []).find((x) => x.supplierNo === o.supplierNo);
    if (!mine) continue;
    const item = r.items?.find((x) => x.lineNo === lineNo) ?? line, out = leftOut(mine, o);
    rows.push({ id: `${lineNo}-${o.supplierNo}`, lineNo, line, o, mine, item, out, fit: fitOf(mine, item), holds: priceState(o), name: `${t('supplierN', { n: o.supplierNo })}, ${lineNo}. ${line.name}` });
  }
  const minor = (value) => (value === null || value === undefined ? null : BigInt(value)), plain = (text) => ({ node: text, text, sort: text });
  const fit = (x) => t(`cpFit_${x.fit}`), vat = (x) => t(x.o.vatIncluded ? 'cpVat' : 'cpNoVat'), way = (x) => (x.o.deliveryMode === 'pickup' ? t('odPickup') : money(x.o.deliveryCostMinor));
  const maker = rows.some((x) => x.item.brand), model = rows.some((x) => x.item.model);
  const columns = [
    { key: 'supplier', title: t('supplierCol'), width: 150, fixed: true, ...plain((x) => t('supplierN', { n: x.o.supplierNo })), sort: (x) => x.o.supplierNo },
    { key: 'item', title: t('itemName'), width: 230, node: (x) => [`${x.lineNo}. ${x.line.name}`, x.mine.analog ? h('div', { class: 'hint' }, x.mine.analogNote ? `${t('analog')}: ${x.mine.analogNote}` : t('analog')) : null], text: (x) => `${x.line.name} ${x.mine.analogNote ?? ''}`, sort: (x) => x.lineNo },
    maker && { key: 'brand', title: t('cpBrand'), width: 130, ...plain((x) => x.item.brand ?? '-') }, model && { key: 'model', title: t('cpModel'), width: 130, ...plain((x) => x.item.model ?? '-') },
    { key: 'price', title: t('unitPrice'), width: 130, num: true, node: (x) => h('span', { class: x.mine.best && x.holds === 'valid' ? 'is-best' : null }, money(x.mine.unitPriceMinor), x.mine.best && x.holds === 'valid' ? h('span', { class: 'sr-only' }, ` (${t('bestPrice')})`) : null), text: (x) => money(x.mine.unitPriceMinor), sort: (x) => minor(x.mine.unitPriceMinor) },
    { key: 'qty', title: t('qty'), width: 110, num: true, ...plain((x) => (x.mine.qty ? `${x.mine.qty} ${unitName(x.line.unit)}` : '-')), sort: (x) => (x.mine.qty ? Number(x.mine.qty) : null) },
    { key: 'sum', title: t('lineTotal'), width: 130, num: true, ...plain((x) => money(x.mine.lineTotalMinor)), sort: (x) => minor(x.mine.lineTotalMinor) },
    { key: 'fit', title: t('cpFit'), width: 180, node: (x) => badge(FITS[x.fit], fit(x)), text: fit, sort: (x) => Object.keys(FITS).indexOf(x.fit) },
    { key: 'lead', title: t('leadDays'), width: 120, num: true, ...plain((x) => t('leadDaysShort', { n: x.o.leadDays })), sort: (x) => x.o.leadDays },
    { key: 'delivery', title: t('cpDelivery'), width: 140, num: true, ...plain(way), sort: (x) => (x.o.deliveryMode === 'pickup' ? -1n : minor(x.o.deliveryCostMinor)) },
    { key: 'vat', title: t('cpVatCol'), width: 110, ...plain(vat) },
    { key: 'pay', title: t('tmPayment'), width: 160, ...plain((x) => paymentText(x.o)) },
    { key: 'source', title: t('cpSource'), width: 170, ...plain(() => t('cpSourceOffer')) },
    { key: 'date', title: t('cpHolds'), width: 200, node: (x) => [badge(HOLDS[x.holds], t(`cpHolds_${x.holds}`)), h('div', { class: 'hint' }, `${t('cpGiven')}: ${dateText(x.o.submittedAt)}`)], text: (x) => `${t(`cpHolds_${x.holds}`)} ${dateText(x.o.submittedAt)}`, sort: (x) => new Date(x.o.submittedAt).getTime() },
  ].filter(Boolean).map((x) => ({ off: ['source'].includes(x.key), ...x }));
  const more = (x) => {
    const points = specPoints(x.item.specs), rowOf = (p) => { const answer = answerTo(x.mine.analogParams, p.asked), is = pointState(p.asked, answer); return h('tr', null, h('th', { scope: 'row', 'data-label': t('cpAsked') }, p.name), h('td', { 'data-label': t('cpGot') }, x.mine.analog ? answer?.value ?? t(is === 'meets' ? 'eq_meets' : 'eq_unknown') : t('cpAsAsked')),
      h('td', { 'data-label': t('cpFit') }, h('div', null, x.mine.analog ? badge({ meets: 'ok', differs: 'no', check: 'ask', unknown: p.wish ? 'none' : 'ask' }[is], t(is === 'unknown' && !p.wish ? 'eq_unconfirmed' : `eq_${is}`)) : badge('none', t('cpFit_asked'))))); };
    return h('div', { class: 'dt-detail' },
      points.length ? h('table', { class: 'stack' }, h('thead', null, h('tr', null, ['cpAsked', 'cpGot', 'cpFit'].map((key) => h('th', { scope: 'col' }, t(key))))), h('tbody', null, points.map(rowOf))) : h('p', null, t('cpNoPoints')),
      h('dl', { class: 'facts' }, h('dt', null, t('cpSource')), h('dd', null, `${t('cpSourceOffer')}, ${t('cpVersion', { n: x.o.version })}`), h('dt', null, t('cpGiven')), h('dd', null, dateTimeText(x.o.submittedAt)), h('dt', null, t('validUntil')), h('dd', null, dateTimeText(x.o.validUntil)),
        h('dt', null, t('eqDocument')), h('dd', null, x.mine.analogDocument ?? t('eq_unknown')), h('dt', null, t('supplierCol')), h('dd', null, t(x.o.supplierVerified ? 'verified' : 'dcNotVerified')),
        x.out ? [h('dt', null, t('cpOut')), h('dd', null, t(`cpOut_${x.out}`))] : null),
      h('p', { class: 'hint' }, t('cpWord')), h('div', { class: 'actions' }, button(t('cpWhole'), { class: 'btn btn-secondary', onclick: () => toCard(x.o) })));
  };
  return dataTable(columns, rows, { name: t('cpLines'), memory: 'klick-columns', filterName: t('cpShow'), more, exportRows, filters: [...Object.keys(FITS).filter((key) => rows.some((x) => x.fit === key)).map((key) => [key, t(`cpFit_${key}`), (x) => x.fit === key]), ['count', t('cpCounted'), (x) => !x.out], ...(rows.some((x) => x.out) ? [['out', t('cpNotCounted'), (x) => Boolean(x.out)]] : [])] });
}
