// TAP-157: the page of the check of a list. The file is read in the browser and sent nowhere; nothing is saved on the server.
import { button, can, company, field, h, input, loadReference, page, state, t, unitName } from './app.js';
import { checkList, MAX_LIST, RULES } from './nomenclature.js';
import { splitTable } from './prices.js';
import { closed, hasResearch } from './preparation.js';
import { MAX_POSITIONS, startList } from './research-groups.js';
import { MAX_FILE, readSheet, SheetError, writeSheet } from './sheet.js';

const SHOWN = 50;
const comma = (value) => (state.lang === 'en' ? value : String(value).replace('.', ','));
const reason = (x) => (x.why ? t(`nlWhy_${x.why}`, { n: x.of ?? '', x: x.why === 'unit' ? x.unitText : x.why === 'qty' ? x.qtyText : '' }) : '');

export async function nomenclaturePage() {
  if (!hasResearch(company()) || !can('buy')) return closed();
  const ref = await loadReference();
  const file = h('input', { type: 'file', name: 'goodsFile', accept: '.xlsx,.csv' }), area = h('textarea', { name: 'goodsText', rows: 4, spellcheck: 'false' });
  const status = h('div', { role: 'status' }), result = h('div');
  const say = (text, warn) => h('p', { class: warn ? 'notice notice-warn' : '' }, text);
  const save = (rows) => {
    const columns = [['nlRow', 10], ['nlName', 50], ['nlWas', 50], ['qty', 12], ['unit', 12], ['nlMaker', 24], ['nlModel', 24], ['nlState', 18], ['nlReason', 50], ['nlRules', 16]].map(([title, width]) => ({ title: t(title), width }));
    const bytes = writeSheet(t('nlSheet'), columns, rows.map((x) => [String(x.n), x.name, x.source, comma(x.qty || x.qtyText), x.unit ? unitName(x.unit) : x.unitText, x.brand, x.model, t(`nlState_${x.state}`), reason(x), RULES]));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    h('a', { href: url, download: 'klick-list-check.xlsx' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const show = (tables) => {
    const { rows, missing, left } = checkList(tables, ref.units);
    result.replaceChildren();
    if (missing || !rows.length) { status.replaceChildren(say(t(missing ? 'nlMissing' : 'nlEmpty'), true)); return; }
    status.replaceChildren(...[say(t('nlRead', { n: rows.length })), left ? say(t('nlLeft', { n: left, max: MAX_LIST }), true) : null].filter(Boolean));
    const count = (x) => rows.filter((y) => y.state === x).length, asks = rows.filter((x) => x.state !== 'ok'), take = rows.filter((x) => x.state !== 'repeat' && x.name);
    const cell = (label, value) => h('td', { 'data-label': t(label) }, h('div', null, value));
    const down = button(t('nlDownload'), { class: 'btn', onclick: () => save(rows) });
    const go = take.length && take.length <= MAX_POSITIONS ? button(t('nlTake', { n: take.length }), { class: 'btn btn-secondary', onclick: () => startList(take.map((x) => ({ name: x.name.slice(0, 200), qty: x.qty, unit: x.unit, analogsAllowed: true,
      ...(x.brand ? { brand: x.brand.slice(0, 100) } : {}), ...(x.model ? { model: x.model.slice(0, 100) } : {}), ...(x.qtyText && !x.qty ? { qtyNote: x.qtyText } : {}), ...(x.unitText && !x.unit ? { unitNote: x.unitText } : {}) }))) }) : null;
    result.replaceChildren(...[
      h('ul', { class: 'tiles figures' }, ['ok', 'repeat', 'alike', 'check'].map((x) => h('li', { class: 'tile', 'data-count': x }, h('span', null, t(`nlState_${x}`)), h('b', null, String(count(x)))))),
      h('div', { class: 'actions' }, down, go),
      h('p', { class: 'hint' }, t(go ? 'nlTakeHint' : 'nlTooMany', { max: MAX_POSITIONS })),
      asks.length ? h('section', { class: 'panel', 'aria-labelledby': 'nl-asks' }, h('h2', { id: 'nl-asks' }, t('nlAsks')), h('table', { class: 'stack rh-table' },
        h('thead', null, h('tr', null, ['nlRow', 'nlName', 'nlState', 'nlReason'].map((x) => h('th', { scope: 'col' }, t(x))))),
        h('tbody', null, asks.slice(0, SHOWN).map((x) => h('tr', { 'data-state': x.state }, cell('nlRow', String(x.n)), cell('nlName', x.name || '-'), cell('nlState', h('span', { class: x.state === 'check' ? 'badge badge-warn' : 'badge' }, t(`nlState_${x.state}`))), cell('nlReason', reason(x)))))),
      asks.length > SHOWN ? h('p', { class: 'hint' }, t('nlMore', { n: asks.length - SHOWN })) : null) : null,
    ].filter(Boolean));
  };
  file.addEventListener('change', async () => {
    const [chosen] = file.files;
    if (!chosen) return;
    try {
      if (chosen.size > MAX_FILE) throw new SheetError('big');
      const tables = await readSheet(await chosen.arrayBuffer());
      area.value = '';
      show(tables);
    } catch (error) { result.replaceChildren(); status.replaceChildren(say(t(error instanceof SheetError ? `ofFile_${error.message}` : 'ofFile_broken'), true)); }
    file.value = '';
  });
  const read = button(t('nlCheck'), { class: 'btn btn-secondary', onclick: () => { if (area.value.trim()) show([splitTable(area.value)]); else area.focus(); } });
  page(t('nlTitle'), h('p', { class: 'muted' }, t('nlLead')), h('section', { class: 'panel' }, field(t('nlFile'), file, { hint: t('nlFileHint') }),
    h('details', null, h('summary', null, t('rgPaste')), field(t('rgPasteLabel'), area), h('div', { class: 'actions' }, read)), status), result);
}
