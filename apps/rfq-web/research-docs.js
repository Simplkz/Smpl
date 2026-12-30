// TAP-118: documents of a research - added, read by the rules of the server, and checked by a person field by field. Nothing read
// from a file is in the research before "Confirm". A doubtful value is marked and says why; every value shows its place.
import { act, api, ApiError, can, company, dateText, errorText, go, loadReference, money, named, page, setFlash, state, submitting, unitName } from './app.js';
import { badge, button, check, field, h, input, noteBox, required, select, t, icon } from './ui.js';
import { likeNeed } from './need.js';
import { closed, hasResearch, path, today } from './preparation.js';
import { readMinor, readQty } from './prices.js';
import { fromMinor, showItemErrors } from './shared.js';


const MAX_FILE = 4 * 1024 * 1024;
const ACCEPT = '.pdf,.xlsx,.csv,.docx,.jpg,.jpeg,.png,.webp,.heic,.heif';
const CURRENCIES = ['KZT', 'USD', 'EUR', 'RUB', 'CNY'];
const LABEL = { currency: 'rdCurrency', supplier: 'rdSupplier', date: 'rdDate', offerVat: 'rsVat', offerDelivery: 'rsDelivery', deliveryCost: 'rdDeliveryCost' };
/** Every error stands at its field and in the list above the form. */
const complain = (form, errors) => showItemErrors(form, errors.map((x) => (x.name ? { control: form[x.name], label: t(LABEL[x.name]), message: x.message } : x)));
const comma = (value) => (state.lang === 'en' ? value ?? '' : String(value ?? '').replace('.', ','));

export function documentError(error) {
  if (!(error instanceof ApiError)) return errorText(error);
  if (error.status === 422) return t(`rdBad_${error.body?.problem ?? 'broken'}`);
  if (error.status === 413) return t('rdBad_big');
  const known = { 'Document already added': 'rdTwice', 'Too many documents': 'rdMany', 'No room for documents': 'rdRoom', 'Document already confirmed': 'rdDone' }[error.body?.message];
  if (known) return t(known);
  return errorText(error);
}
/** The open demo stands outside Kazakhstan: only invented documents may go there. */
export const trialFiles = () => (document.body.hasAttribute('data-trial') ? noteBox('warn', t('rdTrial')) : null);
/** A photo of an iPhone: only a browser that shows such pictures can turn it into a usual one; others are told what to do. */
async function usual(file) {
  if (!/\.hei[cf]$/i.test(file.name)) return file;
  try {
    const picture = await createImageBitmap(file), canvas = h('canvas', { width: picture.width, height: picture.height });
    canvas.getContext('2d').drawImage(picture, 0, 0);
    const bytes = await new Promise((done) => { canvas.toBlob(done, 'image/jpeg', 0.9); });
    return new File([bytes], file.name.replace(/\.hei[cf]$/i, '.jpg'), { type: 'image/jpeg' });
  } catch { throw new ApiError(422, { problem: 'heic' }); }
}
/** Sends the files one after another; returns the names that did not go, each with its reason. */
export async function sendDocuments(id, files, kind, tell = () => {}) {
  const failed = [];
  for (const [i, file] of files.entries()) {
    tell(t('rdSending', { n: i + 1, all: files.length }));
    try {
      const ready = await usual(file);
      if (ready.size > MAX_FILE) throw new ApiError(413, {});
      const form = new FormData();
      form.append('file', ready, ready.name);
      await api('POST', `${path(id)}/documents?kind=${kind}`, form);
    } catch (error) { failed.push(`${file.name}: ${documentError(error)}`); }
  }
  return failed;
}
export const fileField = (name, label, hint) => field(t(label), h('input', { type: 'file', name, accept: ACCEPT, multiple: true }), { hint: hint && t(hint), optional: true });
const placeText = (at) => [at?.page && t('rdPage', { n: at.page }), at?.sheet && t('rdSheet', { n: at.sheet }), at?.row && t('rdRow', { n: at.row })].filter(Boolean).join(', ');
export const docText = (doc) => (doc ? [doc.name, placeText(doc)].filter(Boolean).join(', ') : null);

/** `group`: a list of positions. Its offers serve several positions; a data sheet belongs to the position it is about. */
export function documentsPanel(id, documents, may, group = false) {
  const list = h('ul', { class: 'rs-lines' }), status = h('p', { role: 'status' }), offers = fileField('offerFiles', 'rdOffers'), technical = fileField('technicalFiles', 'rdTechnical');
  const box = h('section', { class: 'panel', 'aria-labelledby': 'rs-docs' }, h('h2', { id: 'rs-docs' }, t('rdTitle')), list,
    may ? [trialFiles(), group ? offers : h('div', { class: 'grid2 rd-files' }, offers, technical), h('p', { class: 'hint' }, [group ? t('rgOffersHint') : '', t('rdFormats')].join(' ').trim())] : null, status);
  const show = (items) => {
    list.replaceChildren(...items.map((x) => h('li', null, h('a', { href: `#/research/${group || x.group ? `groups/${x.group ?? id}` : id}/doc/${x.id}` }, x.name), ' ', badge(x.confirmedAt ? 'ok' : 'warn', t(x.confirmedAt ? 'rdConfirmed' : 'rdToCheck')), ' ',
      h('span', { class: 'hint' }, [t(`rdKind_${x.kind}`), x.items ? t('rdItems', { n: x.items }) : x.lines ? t('rdLines', { n: x.lines }) : null, dateText(x.createdAt)].filter(Boolean).join(' · ')))));
    if (!items.length) list.replaceChildren(h('li', null, t('rdNone')));
  };
  show(documents);
  for (const [node, kind] of [[offers, 'offer'], [technical, 'technical']]) {
    const control = node.querySelector('input');
    control.addEventListener('change', async () => {
      const files = [...control.files];
      if (!files.length) return;
      control.disabled = true;
      const failed = await sendDocuments(id, files, kind, (text) => { status.textContent = text; });
      control.value = '';
      control.disabled = false;
      // Only this list is drawn again: what is typed in the form below stays.
      try { show((await api('GET', path(group ? `groups/${id}` : id))).documents); } catch (error) { failed.push(documentError(error)); }
      status.className = failed.length ? 'notice notice-warn' : '';
      status.textContent = failed.length ? failed.join('\n') : t('rdSent', { n: files.length });
    });
  }
  return box;
}

/** A control with what the rules say about it: where it was read, the words of the document, and why to look closer. */
function known(label, control, fact, more = {}) {
  const node = field(t(label), control, more);
  if (!fact) return node;
  if (!fact.sure) node.classList.add('is-unsure');
  const id = `${control.id}-from`;
  node.append(h('span', { class: 'hint read-from', id }, fact.sure ? null : h('b', null, `${t(`rdWhy_${fact.why ?? 'no_label'}`)} `), [placeText(fact.at), fact.quote && `«${fact.quote}»`].filter(Boolean).join(': ')));
  control.setAttribute('aria-describedby', [control.getAttribute('aria-describedby'), id].filter(Boolean).join(' '));
  return node;
}
const choose = [['', 'rdChoose'], ['included', 'rsSide_included'], ['excluded', 'rsSide_excluded'], ['unknown', 'rsSide_unknown']];

/** `positions`: in a list the person says which position the line is for; "not needed" is the empty choice. */
function itemBlock(x, units, take, positions) {
  // A line with only a sum: the sum is for the whole quantity.
  const whole = x && !x.priceMinor && x.sumMinor && x.qty;
  const tick = positions ? select('position', [['', t('rgSkipLine')], ...positions.map((p) => [p.id, `№ ${p.no} ${p.title}`])], take || '') : h('input', { name: 'take', checked: take });
  const block = h('fieldset', { class: `item-block${x && !x.sure ? ' is-unsure' : ''}`, 'data-item': '' }, h('legend', null, x ? t('rdItem', { n: placeText(x.at) }) : t('rdOwnItem')),
    x ? h('p', null, h('b', null, x.name), [x.model, x.article, x.maker].filter(Boolean).length ? ` (${[x.model, x.article, x.maker].filter(Boolean).join(', ')})` : '') : field(t('rdItemName'), input('itemName', 'text', '', { maxlength: 300 })),
    x && !x.sure ? h('p', { class: 'read-from' }, h('b', null, t(`rdWhy_${x.why ?? 'no_label'}`))) : null,
    positions ? field(t('rgForPosition'), tick) : check(t('rdTake'), tick),
    h('div', { 'data-values': '' },
      h('div', { class: 'grid2' }, field(t('rdMatch'), select('match', [['', t('rdChoose')], ['same', t('rsMatch_same')], ['analog', t('rsMatch_analog')], ['unknown', t('rsMatch_unknown')]], '')), field(t('unit'), select('unit', [['', t('rdChoose')], ...units.map((u) => [u.code, named(u.name)])], x?.unit ?? ''), { hint: x?.unitText && !x.unit ? t('rdUnitWas', { x: x.unitText }) : null })),
      h('div', { class: 'grid2' }, field(t('rdPrice'), input('price', 'text', comma(fromMinor(x?.priceMinor ?? (whole ? x.sumMinor : undefined))), { inputmode: 'decimal', maxlength: 20 })), field(t('rsPer'), input('per', 'text', comma(whole ? x.qty : '1'), { inputmode: 'decimal', maxlength: 20 }))),
      field(t('rdOffered'), input('offered', 'text', comma(x?.qty), { inputmode: 'decimal', maxlength: 20 }), { optional: true })));
  block.taken = () => (positions ? tick.value : tick.checked);
  const values = block.querySelector('[data-values]'), sync = () => { values.hidden = !block.taken(); };
  tick.addEventListener('change', sync);
  sync();
  block.found = x;
  return block;
}

/** The position a line most looks like; only a proposal, and none when two look alike or nothing does. */
function likeliest(name, positions) {
  const fits = positions.map((p) => likeNeed(p.title, name)), top = Math.max(0, ...fits);
  return top >= 0.5 && fits.filter((x) => x === top).length === 1 ? positions[fits.indexOf(top)].id : '';
}
function offerForm(id, doc, research, ref, positions) {
  const { facts, items } = doc.found, value = (name) => facts[name]?.value ?? '';
  const fits = items.map((x) => likeNeed(research.title, x.name)), top = Math.max(0, ...fits);
  const rows = h('div', null, (items.length ? items : [null]).map((x, i) => (positions ? itemBlock(x, ref.units, x ? likeliest(x.name, positions) : '', positions) : itemBlock(x, ref.units, items.length < 2 || (top >= 0.5 && fits[i] === top)))));
  const side = (name) => select(name, choose.map(([code, key]) => [code, t(key)]), value(name === 'offerVat' ? 'vat' : 'delivery'));
  const add = button(t('rdAddItem'), { class: 'btn btn-secondary' });
  add.addEventListener('click', () => { rows.append(itemBlock(null, ref.units, !positions, positions)); rows.lastElementChild.querySelector('input').focus(); });
  // Many lines, one answer: it fills only what is still empty.
  const all = positions ? select('matchAll', [['', t('rdChoose')], ['same', t('rsMatch_same')], ['analog', t('rsMatch_analog')], ['unknown', t('rsMatch_unknown')]], '') : null;
  all?.addEventListener('change', () => { for (const x of rows.querySelectorAll('[name="match"]')) if (!x.value && x.closest('[data-item]').taken()) x.value = all.value; });
  const form = h('form', { novalidate: true },
    h('fieldset', null, h('legend', null, t('rdWho')),
      h('div', { class: 'grid2' }, known('rdSupplier', input('supplier', 'text', value('supplier'), { required: true, maxlength: 200 }), facts.supplier), known('rdNumber', input('number', 'text', value('number'), { maxlength: 60 }), facts.number, { optional: true })),
      facts.bin ? h('p', { class: facts.bin.sure ? 'hint' : 'read-from' }, facts.bin.value ? `${t('rdBin')}: ${facts.bin.value}. ` : '', facts.bin.sure ? placeText(facts.bin.at) : h('b', null, t(`rdWhy_${facts.bin.why}`))) : null,
      h('div', { class: 'grid2' }, known('rdDate', input('date', 'date', value('date') <= today() ? value('date') : '', { required: true, max: today() }), facts.date), known('rdValid', input('validUntil', 'date', value('validUntil')), facts.validUntil, { optional: true }))),
    h('fieldset', null, h('legend', null, t('rdTerms')),
      h('div', { class: 'grid2' }, known('rdCurrency', select('currency', [...(value('currency') ? [] : [['', t('rdChoose')]]), ...CURRENCIES.map((x) => [x, x])], value('currency')), facts.currency ?? { sure: false, why: 'absent' }, { hint: t('rdCurrencyHint') }), field(t('rdRegion'), input('region', 'text', positions ? positions[0]?.place : research.body.need.place, { maxlength: 100 }), { optional: true, hint: t('rdRegionHint') })),
      h('div', { class: 'grid2' }, known('rsVat', side('offerVat'), facts.vat ?? { sure: false, why: 'absent' }), known('rsDelivery', side('offerDelivery'), facts.delivery ?? { sure: false, why: 'absent' })),
      known('rdDeliveryCost', input('deliveryCost', 'text', comma(fromMinor(facts.deliveryCost?.value)), { inputmode: 'decimal', maxlength: 20 }), facts.deliveryCost, { optional: true }),
      [['payment', 'rdPayment'], ['leadTime', 'eqLeadTime'], ['warranty', 'rsWarranty']].map(([name, label]) => known(label, input(name, 'text', value(name), { maxlength: 150 }), facts[name], { optional: true }))),
    h('fieldset', null, h('legend', null, t('rdGoods')), h('p', { class: 'hint' }, t(positions ? (items.length ? 'rgGoodsHint' : 'rgGoodsNone') : items.length ? 'rdGoodsHint' : 'rdGoodsNone', { title: research.title })), all && items.length > 1 ? field(t('rgMatchAll'), all, { hint: t('rgMatchAllHint') }) : null, rows, h('div', { class: 'actions' }, add)),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('rdConfirm')), h('a', { class: 'btn btn-quiet', href: `#/research/${positions ? 'groups/' : ''}${id}` }, t('cancel'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = required(form, ['supplier', 'date', 'currency', 'offerVat', 'offerDelivery']), chosen = [...rows.children].filter((x) => x.taken());
    const cost = form.deliveryCost.value.trim(), deliveryMinor = cost ? readMinor(cost) : undefined;
    if (cost && !deliveryMinor) errors.push({ name: 'deliveryCost', message: t('errField') });
    if (form.date.value > today()) errors.push({ name: 'date', message: t('errField') });
    if (!chosen.length) errors.push({ message: t('rdNoneChosen') });
    const text = (name) => form[name].value.trim(), terms = [['rdPayment', 'payment'], ['eqLeadTime', 'leadTime'], ['rsWarranty', 'warranty']].filter(([, name]) => text(name)).map(([label, name]) => `${t(label)}: ${text(name)}`);
    const prices = chosen.map((block) => {
      const of = (name) => block.querySelector(`[name="${name}"]`), x = block.found, name = x?.name ?? of('itemName').value.trim(), at = name || t('rdOwnItem');
      const priceMinor = readMinor(of('price').value.trim()), qty = readQty(of('per').value), offered = of('offered').value.trim();
      const need = (control, ok, message = 'errRequired') => { if (!ok) errors.push({ control, label: at, message: t(message) }); };
      if (!x) need(of('itemName'), name);
      need(of('match'), of('match').value); need(of('unit'), of('unit').value); need(of('price'), priceMinor); need(of('per'), qty); need(of('offered'), !offered || readQty(offered), 'errField');
      return { kind: 'offer', source: [text('supplier'), text('number') && `№ ${text('number')}`].filter(Boolean).join(', '), date: text('date'), priceMinor, qty, unit: of('unit').value, vat: form.offerVat.value, delivery: form.offerDelivery.value, match: of('match').value,
        note: [name, ...terms].join('; ').slice(0, 500), ...(form.currency.value === 'KZT' ? {} : { currency: form.currency.value }), ...(text('validUntil') ? { validUntil: text('validUntil') } : {}), ...(text('region') ? { region: text('region') } : {}),
        ...(offered ? { offered: readQty(offered) } : {}), ...(deliveryMinor ? { deliveryMinor } : {}), doc: { id: doc.id, name: doc.name, ...(x?.at ?? {}) } };
    });
    if (errors.length) return complain(form, errors);
    if (!positions) return confirm(form, id, doc, research, { prices, lines: [] });
    const spread = new Map();
    chosen.forEach((block, i) => { const p = block.taken(); spread.set(p, [...(spread.get(p) ?? []), prices[i]]); });
    confirm(form, id, doc, research, { positions: positions.filter((p) => spread.has(p.id)).map((p) => ({ id: p.id, revision: p.revision, prices: spread.get(p.id) })) });
  });
  return form;
}

function technicalForm(id, doc, research) {
  const rows = h('div', null, doc.found.lines.map((x) => {
    const block = h('fieldset', { class: `item-block${x.sure ? '' : ' is-unsure'}`, 'data-item': '' }, h('legend', null, t('rdItem', { n: placeText(x.at) })), x.sure ? null : h('p', { class: 'read-from' }, h('b', null, t(`rdWhy_${x.why ?? 'no_label'}`))),
      check(t('rdTake'), h('input', { name: 'take', checked: x.sure })),
      h('div', { class: 'grid2' }, field(t('rsLineName'), input('lineName', 'text', x.name, { maxlength: 200 })), field(t('rsLineValue'), input('lineValue', 'text', x.value, { maxlength: 500 }))),
      h('div', { class: 'grid2' }, field(t('unit'), input('lineUnit', 'text', x.unit, { maxlength: 30 }), { optional: true }), check(t('rsMust'), h('input', { name: 'lineMust' }))));
    block.found = x;
    return block;
  }));
  const form = h('form', { novalidate: true }, h('fieldset', null, h('legend', null, t('rdPoints')), h('p', { class: 'hint' }, t(rows.children.length ? 'rdPointsHint' : 'rdPointsNone')), rows),
    h('div', { class: 'actions' }, rows.children.length ? h('button', { type: 'submit', class: 'btn' }, t('rdConfirm')) : null, h('a', { class: 'btn btn-quiet', href: `#/research/${id}` }, t('rsBack'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = [], lines = [...rows.children].filter((x) => x.querySelector('[name="take"]').checked).map((block) => {
      const of = (name) => block.querySelector(`[name="${name}"]`), name = of('lineName').value.trim(), value = of('lineValue').value.trim(), unit = of('lineUnit').value.trim();
      if (!name) errors.push({ control: of('lineName'), message: t('errRequired') });
      if (!value) errors.push({ control: of('lineValue'), label: name, message: t('errRequired') });
      return { name, value, ...(unit ? { unit } : {}), must: of('lineMust').checked, origin: 'source', source: doc.name, checkedOn: today(), doc: { id: doc.id, name: doc.name, ...block.found.at } };
    });
    if (!lines.length) errors.push({ message: t('rdNoneChosen') });
    if (errors.length) return complain(form, errors);
    confirm(form, id, doc, research, { prices: [], lines });
  });
  return form;
}
const confirm = (form, id, doc, research, body) => submitting(form, async () => {
  const group = Boolean(body.positions);
  try { await api('POST', `${path(group ? `groups/${id}` : id)}/documents/${doc.id}/confirm`, group ? body : { revision: research.revision, ...body }); } catch (error) {
    if (error instanceof ApiError && error.status === 409) return complain(form, [{ message: documentError(error) }]);
    throw error;
  }
  setFlash(group ? t('rgAccepted', { n: body.positions.reduce((n, p) => n + p.prices.length, 0), all: body.positions.length }) : t('rdAccepted', { n: body.prices.length + body.lines.length }));
  go(`#/research/${group ? 'groups/' : ''}${id}`);
});

/** The document itself beside what was read from it, and the button that reads a picture. */
function documentPictures(id, doc, may, group) {
  const url = `${path(id)}/documents/${doc.id}`, notes = doc.found.notes ?? [];
  const pictures = doc.type === 'image' ? [`${url}/file`] : Array.from({ length: doc.found.pages ?? 0 }, (_, i) => `${url}/pages/${i + 1}`);
  if (!pictures.length) return null;
  const status = h('p', { role: 'status' }), read = may && !doc.confirmedAt ? button(t(notes.includes('recognized') ? 'rdReadAgain' : 'rdReadPicture'), { class: 'btn', 'data-recognize': '' }) : null;
  read?.addEventListener('click', async () => {
    read.disabled = true;
    status.className = '';
    status.textContent = t('rdLoadingReader');
    try {
      const { recognize } = await import('./ocr.js');
      const words = await recognize(pictures, (page, all, done) => { status.textContent = t('rdReading', { n: page, all, done }); });
      const form = new FormData();
      form.append('words', new Blob([JSON.stringify(words)], { type: 'application/json' }), 'words.json');
      await api('POST', `${url}/text`, form);
      setFlash(t(words.length ? 'rdReadDone' : 'rdNothing'));
      await researchDocumentPage(id, doc.id, group);
    } catch (error) { read.disabled = false; status.className = 'notice notice-warn'; status.textContent = error instanceof ApiError ? documentError(error) : t('rdReadFailed'); }
  });
  return h('div', { class: 'doc-view' }, pictures.map((src, i) => h('img', { class: 'doc-image', src, loading: i ? 'lazy' : null, alt: `${t('rdImage', { name: doc.name })}${pictures.length > 1 ? `, ${t('rdPage', { n: i + 1 })}` : ''}` })), read ? [h('div', { class: 'actions' }, read), h('p', { class: 'hint' }, t('rdReadHint')), status] : null);
}

export async function researchDocumentPage(id, docId, group = false) {
  if (!hasResearch(company())) return closed();
  const [ref, research, doc] = await Promise.all([loadReference(), api('GET', path(group ? `groups/${id}` : id)), api('GET', `${path(id)}/documents/${docId}`)]), back = `#/research/${group ? 'groups/' : ''}${id}`;
  const url = `${path(id)}/documents/${docId}/file`, may = can('buy') && !research.archived, notes = doc.found.notes ?? [];
  const remove = may ? button(t('rdRemove'), { class: 'btn btn-quiet' }) : null;
  remove?.addEventListener('click', () => act(remove, async () => { await api('DELETE', `${path(id)}/documents/${docId}`); setFlash(t('rdRemoved')); go(back); }));
  const read = [...Object.entries(doc.found.facts).filter(([, x]) => x.value).map(([name, x]) => [t(`rdFact_${name}`), ['total', 'deliveryCost'].includes(name) ? comma(fromMinor(x.value)) : ['vat', 'delivery'].includes(name) ? t(`rsSide_${x.value}`) : name === 'discount' ? `${comma(x.value)}%` : /^\d{4}-\d{2}-\d{2}$/.test(x.value) ? dateText(x.value) : x.value]),
    ...doc.found.items.map((x) => [x.name, [x.qty && `${comma(x.qty)} ${x.unit ? unitName(x.unit) : x.unitText ?? ''}`, x.priceMinor && comma(fromMinor(x.priceMinor))].filter(Boolean).join(' · ')]), ...doc.found.lines.map((x) => [x.name, `${x.value}${x.unit ? ` ${x.unit}` : ''}`])];
  page(t('rdCheckTitle'),
    h('p', { class: 'muted' }, h('b', null, doc.name), ' ', h('span', { class: 'hint' }, `${t(`rdKind_${doc.kind}`)} · ${group ? `${t('rgPurchase')}: ${research.title}` : `${t('rsTitle')}: ${research.title}, ${comma(research.body.need.qty)} ${unitName(research.body.need.unit)}`}`)),
    h('div', { class: 'actions' }, h('a', { class: 'btn btn-secondary', href: back }, icon('back'), t(group ? 'rgBack' : 'rsBack')), h('a', { class: 'btn btn-secondary', href: url, download: '' }, t('rdOpen')), remove),
    doc.confirmedAt ? noteBox('ok', t('rdIsConfirmed', { date: dateText(doc.confirmedAt) })) : noteBox('', t('rdLead')),
    doc.found.check && !doc.found.check.same ? noteBox({ kind: 'warn', 'data-sums': '' }, t('rdSums', { lines: money(doc.found.check.linesMinor), total: money(doc.found.check.totalMinor) })) : null,
    doc.found.facts.discount ? noteBox('warn', t('rdDiscountNote', { n: comma(doc.found.facts.discount.value) })) : null,
    ['scan', 'recognized', 'unreadable', 'cut', 'commands'].filter((x) => notes.includes(x)).map((x) => noteBox('warn', t(`rdNote_${x === 'scan' && doc.type === 'pdf' && !doc.found.pages ? 'fax' : x}`))),
    h('div', { class: 'doc-check' }, documentPictures(id, doc, may, group), doc.confirmedAt || !may ? h('section', { class: 'panel' }, h('h2', null, t('rdWasRead')), read.length ? h('dl', { class: 'rs-facts' }, read.map(([a, b]) => [h('dt', null, a), h('dd', null, b || '-')])) : h('p', null, t('rdNothing')), h('a', { href: back }, t(group ? 'rgBack' : 'rsBack')))
      : doc.kind === 'offer' ? offerForm(id, doc, research, ref, group ? research.positions : null) : technicalForm(id, doc, research)));
}
