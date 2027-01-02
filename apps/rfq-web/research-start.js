import { intentPanel } from './intent.js';
// TAP-118: the quick start of a research. One phrase, a file or an earlier research fills the fields; the person corrects them.
// The phrase is read by rules in the browser (need.js); what it does not say is named as missing, never filled in.
import { api, ApiError, can, cityName, company, go, loadReference, named, page, setFlash, state, submitting } from './app.js';
import { button, field, h, input, noteBox, select, t } from './ui.js';
import { categoryIndex } from './categories.js';
import { takeList } from './early.js';
import { needOfRow, parseNeed } from './need.js';
import { readQty } from './paste.js';
import { categorySelect, closed, contextOptions, hasResearch, path } from './preparation.js';
import { fileField, sendDocuments, trialFiles } from './research-docs.js';
import { rowsOfFile, startList } from './research-groups.js';
import { showItemErrors } from './shared.js';
import { categoryFinder } from './unfinished.js';


const comma = (value) => (state.lang === 'en' ? value : String(value ?? '').replace('.', ','));
const bare = ({ doc, ...x }) => x; // a place in a document stays with the research that holds the document

export async function researchStartPage() {
  if (!hasResearch(company()) || !can('buy')) return closed();
  const [ref, about, { items: before }] = await Promise.all([loadReference(), api('GET', path('about')), api('GET', path())]);
  const index = categoryIndex(ref.categories), touched = new Set();
  const what = h('textarea', { name: 'needText', rows: 2, maxlength: 1000, placeholder: t('rqExample') }, takeList().split('\n')[0]);
  const title = input('title', 'text', '', { maxlength: 200 }), qty = input('qty', 'text', '', { inputmode: 'decimal', maxlength: 20 });
  const unit = select('unit', [['', t('rdChoose')], ...ref.units.map((u) => [u.code, named(u.name)])], ''), place = input('place', 'text', '', { maxlength: 200 });
  const category = categorySelect(ref), finder = categoryFinder(ref.categories, category, () => title.value);
  const read = h('div', { role: 'status', class: 'rq-read' });
  let found = { points: [], missing: [] }, copied = null;
  const lineName = (x) => { const row = Object.values(about.templates).flat().find((y) => y.ru === x.name); return row ? named(row) : x.name; };
  const put = (control, value) => { if (!touched.has(control.name)) control.value = value; };
  const show = () => {
    const lines = copied ? copied.body.spec.lines.filter((x) => x.value) : found.points;
    read.replaceChildren(...[
      lines.length ? h('p', null, h('b', null, t('rqKnown')), ' ', lines.map((x) => `${lineName(x)}: ${x.value}${x.unit ? ` ${x.unit}` : ''}`).join('; ')) : null,
      !copied && found.missing.length ? h('p', null, h('b', null, t('rqMissing')), ' ', found.missing.map(named).join('; ')) : null,
      found.unsureUnit ? h('p', null, t(found.unsureSize ? 'rqSize' : 'rqUnit')) : null,
    ].filter(Boolean));
  };
  const take = (next) => {
    found = next;
    put(title, next.title);
    put(qty, comma(next.qty));
    put(unit, next.unit);
    put(place, next.cityCode ? cityName(next.cityCode) : '');
    if (!touched.has('categoryCode') && category.value !== next.category) { category.value = next.category; category.dispatchEvent(new Event('change', { bubbles: true })); }
    finder.refresh();
    show();
  };
  what.addEventListener('input', () => take(parseNeed(what.value, { units: ref.units, cities: ref.cities, index, templates: about.templates })));
  title.addEventListener('input', finder.refresh);

  // A list of goods from Excel: all of it as a purchase of many positions, or one line of it here.
  const list = h('input', { type: 'file', name: 'listFile', accept: '.xlsx,.csv' }), picked = h('div', { role: 'status' });
  list.addEventListener('change', async () => {
    const [file] = list.files;
    picked.replaceChildren();
    if (!file) return;
    const items = await rowsOfFile(file, ref.units);
    if (!items.length) { picked.textContent = t('rqListNone'); return; }
    const row = select('listRow', [['', t('rdChoose')], ...items.map((x, i) => [String(i), `${x.name}${x.qty ? `, ${comma(x.qty)}` : ''}`])], '');
    row.addEventListener('change', () => {
      const x = items[Number(row.value)];
      if (!row.value || !x) return;
      for (const name of ['title', 'qty', 'unit', 'categoryCode']) touched.delete(name);
      what.value = '';
      take(needOfRow(x, { units: ref.units, index, templates: about.templates }));
    });
    if (items.length > 1) picked.append(h('div', { class: 'actions' }, button(t('rgAllRows', { n: items.length }), { class: 'btn btn-secondary', onclick: () => startList(items) })));
    picked.append(field(t('rqListRow', { n: items.length }), row));
  });

  const old = select('fromResearch', [['', t('rqNoCopy')], ...before.map((x) => [x.id, x.title])], '');
  old.addEventListener('change', async () => {
    copied = null;
    if (old.value) {
      try { copied = await api('GET', path(old.value)); } catch { old.value = ''; }
    }
    if (copied) {
      const { need } = copied.body;
      for (const [control, value] of [[title, copied.title], [qty, comma(need.qty)], [unit, need.unit], [place, need.place ?? ''], [category, copied.categoryCode]]) { control.value = value; touched.add(control.name); }
      finder.refresh();
    }
    show();
  });
  const offers = fileField('offerFiles', 'rdOffers'), technical = fileField('technicalFiles', 'rdTechnical');
  const status = h('p', { role: 'status' });
  const form = h('form', { novalidate: true, class: 'rs-form' },
    h('fieldset', null, h('legend', null, t('rqWhat')), field(t('rqWhatLabel'), what, { hint: t('rqWhatHint') }),
      intentPanel(ref, (items, city, terms, selected) => {
        if (copied) return false;
        const x = items[selected];
        take({title:x.name, qty:x.qty, unit:x.unit, category:x.category, cityCode:city, points:x.points, missing:[]});
        return true;
      }, what), read, field(t('rqTitle'), title), finder.node, field(t('category'), category)),
    h('fieldset', null, h('legend', null, t('rqHowMany')), h('div', { class: 'grid2' }, field(t('qty'), qty), field(t('unit'), unit)), h('div', { class: 'grid2' }, field(t('rqWhere'), place, { optional: true }), field(t('rsContext'), select('context', contextOptions(null), 'commercial'), { hint: t('rsContextHint') }))),
    h('fieldset', null, h('legend', null, t('rqHave')), h('p', { class: 'hint' }, t('rqHaveHint')), trialFiles(), h('div', { class: 'grid2' }, offers, technical), h('p', { class: 'hint' }, t('rdFormats')),
      h('details', null, h('summary', null, t('rqMore')), field(t('rqList'), list, { optional: true, hint: t('rqListHint') }), picked, before.length ? field(t('rqCopy'), old, { optional: true, hint: t('rqCopyHint') }) : null)),
    status, h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('rqStart')), h('a', { class: 'btn btn-quiet', href: '#/purchases' }, t('cancel'))));
  for (const event of ['input', 'change']) form.addEventListener(event, (e) => { if (e.isTrusted && ['title', 'qty', 'unit', 'place', 'categoryCode'].includes(e.target.name)) touched.add(e.target.name); });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const amount = readQty(qty.value), errors = [];
    const need = (control, label, ok, message = 'errRequired') => { if (!ok) errors.push({ control, label: t(label), message: t(message) }); };
    need(title, 'rqTitle', title.value.trim().length > 2);
    need(category, 'category', category.value);
    need(qty, 'qty', amount, qty.value.trim() ? 'errField' : 'errRequired');
    need(unit, 'unit', unit.value);
    if (errors.length) return showItemErrors(form, errors);
    const from = copied?.body;
    const body = { title: title.value.trim(), categoryCode: category.value, context: form.context.value, prices: [],
      need: { ...from?.need, qty: amount, unit: unit.value, place: place.value.trim() || undefined, neededBy: undefined },
      spec: from ? { ...from.spec, lines: from.spec.lines.map(bare) } : { lines: found.points.map((x) => ({ name: lineName(x).slice(0, 200), value: x.value, ...(x.unit ? { unit: x.unit } : {}), must: x.must ?? true, origin: 'need' })) },
      basis: from?.basis ?? { vat: 'included', delivery: 'excluded', maxAgeDays: 180 }, ...(from?.equivalents ? { equivalents: from.equivalents } : {}) };
    submitting(form, async () => {
      const { id } = await api('POST', path(), body);
      // The research is there from here on: a file that did not go never loses it.
      const files = [['offer', [...form.offerFiles.files]], ['technical', [...form.technicalFiles.files]]], failed = [];
      for (const [kind, chosen] of files) failed.push(...await sendDocuments(id, chosen, kind, (text) => { status.textContent = text; }));
      const sent = files[0][1].length + files[1][1].length;
      if (failed.length) setFlash(`${t('rqCreated')} ${t('rqNotSent')} ${failed.join(' ')}`, 'warn'); else setFlash(t(sent ? 'rqCreatedDocs' : 'rqCreated'));
      let next = `#/research/${id}`;
      if (sent === 1 && !failed.length) {
        try { next += `/doc/${(await api('GET', path(id))).documents[0].id}`; } catch (error) { if (!(error instanceof ApiError)) throw error; }
      }
      go(next);
    });
  });
  page(t('rsNew'), noteBox('', t('rsPrivate')), form);
  if (what.value) what.dispatchEvent(new Event('input'));
}
