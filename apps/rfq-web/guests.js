// TAP-149: an answer to a request by its one-time link, without an account. The browser makes a key at the first sending: only with it the
// link opens the answer again, to change it, to add a file or to take it back. The buyer sees such answers apart from the offers of companies.
import { act, api, ApiError, base, can, company, companyName, dateText, dateTimeText, go, keepInvite, money, page, route, setFlash, state, submitting, unitName } from './app.js';
import { announce, badge, button, check, factList, field, h, input, noteBox, radios, select, showErrors, t } from './ui.js';
import { linkFacts } from './answers.js';
import { paymentText } from './deals.js';
import { fromMinor, showItemErrors, toMinor } from './shared.js';


const PUBLIC = '/v1/public/guest-answers';
export const GUEST_FROM = 1000;
export const isGuest = (supplierNo) => supplierNo > GUEST_FROM;
export const guestName = (supplierNo) => t('gaNumber', { n: supplierNo - GUEST_FROM });

// ---------- The key of this browser ----------
const KEYS = 'klick-guest';
function keys() {
  try {
    const all = JSON.parse(localStorage.getItem(KEYS)) ?? {};
    return Object.fromEntries(Object.entries(all).filter(([, x]) => new Date(x?.until) > new Date() && /^[A-Za-z0-9_-]{43}$/.test(x.key)));
  } catch { return {}; }
}
const store = (all) => { try { localStorage.setItem(KEYS, JSON.stringify(all)); return true; } catch { return false; } };
const keyOf = (token) => keys()[token]?.key;
const forget = (token) => { const all = keys(); delete all[token]; store(all); };
function newKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export function guestLook(token) {
  const key = keyOf(token);
  return api('POST', `${PUBLIC}/look`, { token, ...(key ? { key } : {}) });
}

// ---------- The page of the supplier ----------
const STATES = ['price', 'on_request', 'none', 'not_supplied'];
const DECLINES = ['no_stock', 'not_ours', 'terms', 'time', 'other'];
const KINDS = ['maker', 'official', 'seller', 'service'];
const PAY = ['prepay', 'partial', 'on_delivery', 'postpay'];
const described = (x) => [x.name, x.brand, x.model].filter(Boolean).join(', ');
const sameLine = (a, b) => a && b && ['name', 'brand', 'model', 'specs', 'unit', 'qty', 'analogsAllowed'].every((k) => (a[k] ?? null) === (b[k] ?? null));
/** What the server has kept, as the fields of the form. Prices given to an earlier revision are not carried over: nobody knows if they still hold. */
function typedFrom(x) {
  const b = x.answer?.body;
  if (!b) return { lines: new Map(), contact: {}, answers: new Map() };
  const late = x.answer.revision < x.revision;
  return { ...b, late, contact: x.answer.contact ?? {}, answers: new Map((b.answers ?? []).map((a) => [a.id, a.value])), deliveryCost: fromMinor(b.deliveryCostMinor),
    lines: new Map(late ? [] : b.items.map((i) => [i.lineNo, { state: i.state === 'unfilled' ? 'price' : i.state, price: fromMinor(i.unitPriceMinor), analog: i.analog ?? '' }])) };
}

export function guestPage(token, x, typed = typedFrom(x), notice = null) {
  keepInvite(`#/request-invite/${token}`);
  const done = x.answer && !notice, trial = document.body.dataset.trial !== undefined;
  const form = answerForm(token, x, typed);
  page(x.title, h('p', { class: 'muted' }, t('saLead')), trial ? noteBox('warn', t('gaTrial')) : null,
    x.purpose && x.purpose !== 'purchase' ? noteBox('warn', t(`ivPurposeNote_${x.purpose}`)) : null, notice,
    done ? [bindPanel(token, x), sentPanel(token, x)] : null, h('div', { class: 'panel' }, linkFacts(x)),
    done && !typed.late ? h('details', { class: 'ga-change' }, h('summary', { class: 'btn btn-secondary' }, t('gaChange')), form) : form,
    state.me ? null : h('p', { class: 'hint' }, t('gaHaveAccount'), ' ', h('a', { href: '#/login' }, t('navLogin')), ' · ', h('a', { href: '#/signup' }, t('navSignup'))));
}
/**
 * TAP-190: whoever answered by the link and has a company here takes the answer over. The server lets only a checked company do it; the
 * answer becomes a draft of an offer, and nothing is sent until the person has looked it through and pressed "Send".
 */
function bindPanel(token, x) {
  const c = company();
  if (!c?.isSupplier || !can('sell') || x.answer.body.decline || !keyOf(token)) return null;
  const status = h('p', { role: 'alert' }), press = button(t('gbTake'), { onclick: () => act(press, async () => {
    status.textContent = '';
    try {
      const { requestId, revision, answer, files } = await api('POST', `${base()}/request-links/bind`, { token, key: keyOf(token) }), b = answer.body;
      const items = b.items.map((i) => ({ lineNo: i.lineNo, availability: ['none', 'not_supplied'].includes(i.state) ? 'unavailable' : 'in_stock', price: fromMinor(i.unitPriceMinor), analog: Boolean(i.analog), analogNote: i.analog ?? '' }));
      const text = (value) => (value === null || value === undefined ? '' : String(value));
      const terms = { deliveryMode: b.deliveryMode, deliveryCost: fromMinor(b.deliveryCostMinor), leadDays: text(b.leadDays), validUntil: text(b.validUntil), paymentTerms: text(b.paymentTerms), prepayPercent: text(b.prepayPercent), paymentDays: text(b.paymentDays), warrantyMonths: text(b.warrantyMonths), comment: text(b.comment), ...(b.vat ? { vatIncluded: b.vat === 'included' } : {}) };
      // Prices given to an earlier revision are not carried over: nobody knows if they still hold.
      if (answer.revision === revision) await api('PUT', `${base()}/feed/${requestId}/draft`, { revision, body: { items, terms: Object.fromEntries(Object.entries(terms).filter(([, v]) => v !== '' && v !== undefined)), files } });
      forget(token);
      setFlash(t(answer.revision === revision ? 'gbDone' : 'gbDoneOld'));
      go(`#/feed/${requestId}`);
    } catch (error) {
      if (!(error instanceof ApiError) || error.body.message !== 'COMPANY_NOT_CHECKED') throw error;
      status.replaceChildren(t('gbCheck'), ' ', h('a', { href: '#/company' }, t('verifyTitle')));
    }
  }, { stay: true }) });
  return h('section', { class: 'panel', 'data-bind': '' }, h('h2', null, t('gbTitle')), h('p', null, t('gbText', { name: companyName(c) })), status, h('div', { class: 'actions' }, press));
}
function sentPanel(token, x) {
  const a = x.answer, late = a.revision < x.revision;
  const files = h('div', null);
  const draw = (items) => files.replaceChildren(items.length ? h('ul', { class: 'sa-list' }, items.map((f) => h('li', null, h('span', null, f.name), button(t('gaFileDrop'), { class: 'btn btn-secondary', 'aria-label': `${t('gaFileDrop')}: ${f.name}`, onclick: (event) => act(event.currentTarget, async () => {
    await api('POST', `${PUBLIC}/files/drop`, { token, key: keyOf(token), file: f.id });
    draw(items.filter((y) => y.id !== f.id));
    announce(t('gaFileGone'));
  }, { stay: true }) })))) : '');
  draw(a.files);
  const more = fileInput(), add = h('form', { novalidate: true }, field(t('gaFileMore'), more, { hint: t('gaFileHint') }), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('gaFileSend'))));
  add.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!more.files.length) return showErrors(add, [{ name: 'files', message: t('errRequired') }]);
    submitting(add, async () => { const lost = await sendFiles(token, [...more.files]); setFlash(lost.length ? lost.join(' ') : t('gaFileKept'), lost.length ? 'warn' : 'ok'); route(); });
  });
  return h('section', { class: 'panel', 'data-sent': String(a.version) }, h('h2', null, t(a.body.decline ? 'gaDeclined' : 'gaSent')),
    late ? noteBox('warn', t('gaLate')) : null,
    h('p', null, t('gaSentText', { n: a.no, v: a.version, date: dateTimeText(a.sentAt), until: dateTimeText(x.offersDueAt) })), h('p', { class: 'hint' }, t('gaKeyHint')),
    a.body.decline ? null : [files, a.files.length < 5 ? add : null],
    h('div', { class: 'actions' }, button(t('gaWithdraw'), { class: 'btn btn-danger', onclick: (event) => {
      if (!confirm(t('gaWithdrawConfirm'))) return;
      act(event.currentTarget, async () => {
        await api('POST', `${PUBLIC}/withdraw`, { token, key: keyOf(token) });
        forget(token);
        page(t('gaGoneTitle'), h('div', { class: 'panel' }, h('p', null, t('gaGoneText'))));
      }, { stay: true });
    } })),
    state.me ? null : h('p', { class: 'hint' }, t('gaOffer')));
}
const fileInput = () => h('input', { type: 'file', name: 'files', multiple: true, accept: '.pdf,.xlsx,.csv,.docx,.jpg,.jpeg,.png,.webp' });
/** One after another; a file that was not taken is named with the reason, and the answer stays sent. */
async function sendFiles(token, files) {
  const lost = [];
  for (const file of files) {
    const body = new FormData();
    body.append('file', file);
    try {
      if (file.size > 4 * 1024 * 1024) throw new ApiError(422, { problem: 'big' });
      await api('POST', `${PUBLIC}/files`, body, { 'X-Klick-Link': token, 'X-Klick-Key': keyOf(token) });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const known = ['type', 'old', 'locked', 'broken', 'big', 'slow'].includes(error.body.problem) ? error.body.problem : null;
      lost.push(t('gaFileLost', { name: file.name, why: known ? t(`rdBad_${known}`) : error.status === 409 ? t('gaFileMany') : t('errServer') }));
    }
  }
  return lost;
}

function questionField(q, was) {
  const name = `answers.${q.id}`, label = q.must ? q.label : `${q.label} (${t('optional')})`;
  if (q.kind === 'yes_no') return { q, node: radios(label, name, [['yes', t('yes')], ['no', t('no')]], was), read: (form) => form.elements[name].value };
  if (q.kind === 'choice') return { q, node: field(label, select(name, q.options.map((o) => [o, o]), was, { placeholder: t('rdChoose') })), read: (form) => form.elements[name].value };
  if (q.kind === 'many') {
    const boxes = q.options.map((o) => h('input', { name, value: o, checked: (was ?? []).includes(o) }));
    return { q, node: h('fieldset', { 'data-field': name }, h('legend', null, label), boxes.map((b, i) => check(q.options[i], b))), read: () => boxes.filter((b) => b.checked).map((b) => b.value) };
  }
  const control = q.kind === 'text' ? h('textarea', { name, maxlength: 1000, rows: 2 }, was ?? '') : input(name, q.kind === 'date' ? 'date' : 'text', was ?? '', q.kind === 'number' ? { inputmode: 'decimal', maxlength: 16 } : {});
  return { q, node: field(label, control), read: (form) => { const v = form.elements[name].value.trim(); return q.kind === 'number' ? v.replace(/\s/g, '').replace(',', '.') : v; } };
}

function answerForm(token, x, typed) {
  const rows = x.items.map((i) => {
    const label = `${i.lineNo}. ${described(i)}`, was = typed.lines.get(i.lineNo) ?? {};
    const how = select('state', STATES.map((s) => [s, t(`gaState_${s}`)]), was.state ?? 'price');
    how.setAttribute('aria-label', `${t('gaState')}: ${label}`);
    const price = input('price', 'text', was.price ?? '', { inputmode: 'decimal', maxlength: 16, autocomplete: 'off', 'aria-label': `${t('priceTenge')} (${unitName(i.unit)}): ${label}`, placeholder: `₸ / ${unitName(i.unit)}` });
    const analog = i.analogsAllowed ? input('analog', 'text', was.analog ?? '', { maxlength: 500, 'aria-label': `${t('analogNote')}: ${label}` }) : null;
    const other = analog ? h('details', { class: 'ga-analog more-fields', open: Boolean(was.analog) }, h('summary', null, t('gaAnalog')), analog, h('p', { class: 'hint' }, t('gaAnalogHint'))) : null, out = h('span', { class: 'hint' });
    return { i, label, how, price, analog, other, out, node: h('li', { 'data-line': i.lineNo }, h('div', null, h('strong', null, label), h('span', { class: 'hint' }, `${i.qty} ${unitName(i.unit)}${i.specs ? ` · ${i.specs}` : ''}`)), h('div', { class: 'sa-price' }, price, out), how, other) };
  });
  const way = select('deliveryMode', [['delivery', t('odDelivery')], ['pickup', t('odPickup')]], typed.deliveryMode, { placeholder: t('gaUnknown') });
  const cost = input('deliveryCostMinor', 'text', typed.deliveryCost ?? '', { inputmode: 'decimal', maxlength: 16 }), costField = field(t('deliveryCostTenge'), cost, { hint: t('gaCostHint') });
  const pay = select('paymentTerms', PAY.map((p) => [p, t(`tmPay_${p}`)]), typed.paymentTerms, { placeholder: t('tmUnknown') });
  const percent = input('prepayPercent', 'number', typed.prepayPercent ?? '', { min: 1, max: 99, inputmode: 'numeric' }), later = input('paymentDays', 'number', typed.paymentDays ?? '', { min: 1, max: 365, inputmode: 'numeric' });
  const percentField = field(t('tmPercent'), percent), laterField = field(t('tmDays'), later);
  const today = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
  const questions = (x.questions?.items ?? []).map((q) => questionField(q, typed.answers.get(q.id)));
  const c = typed.contact, files = fileInput(), firstTime = !x.answer, sum = h('p', { class: 'sa-sum', role: 'status' });
  const consent = h('input', { name: 'consent', required: true });
  const form = h('form', { novalidate: true, class: 'panel sa-form', 'data-guest': '' }, h('h2', null, t('gaTitle')), h('p', { class: 'hint' }, t('gaLead')), h('ul', { class: 'sa-rows ga-rows' }, rows.map((r) => r.node)), sum,
    h('h3', null, t('gaTerms')), h('p', { class: 'hint' }, t('gaTermsHint')),
    h('div', { class: 'grid2' }, field(t('deliveryMode'), way), costField, field(t('vatIncluded'), select('vat', [['included', t('yes')], ['excluded', t('no')]], typed.vat, { placeholder: t('tmUnknown') }), x.vatRequired ? { hint: t('vatMust') } : {}),
      field(t('leadDays'), input('leadDays', 'number', typed.leadDays ?? '', { min: 0, max: 365, inputmode: 'numeric' })), field(t('validUntil'), input('validUntil', 'date', typed.validUntil ?? '', { min: today })), field(t('tmPayment'), pay), percentField, laterField,
      field(`${t('tmWarranty')}, ${t('gaMonths')}`, input('warrantyMonths', 'number', typed.warrantyMonths ?? '', { min: 0, max: 240, inputmode: 'numeric' }))),
    field(t('comment'), h('textarea', { name: 'comment', maxlength: 1000, rows: 2 }, typed.comment ?? ''), { optional: true }),
    questions.length ? [h('h3', null, t('gaQuestions')), questions.map((q) => q.node)] : null,
    firstTime ? field(t('gaFiles'), files, { hint: t('gaFileHint'), optional: true }) : null,
    h('h3', null, t('gaWho')), h('p', { class: 'hint' }, t('gaWhoHint')),
    h('div', { class: 'grid2' }, field(t('gaCompany'), input('company', 'text', c.company, { maxlength: 200, required: true, autocomplete: 'organization' })), field(t('gaKind'), select('kind', KINDS.map((k) => [k, t(`gaKind_${k}`)]), c.kind, { placeholder: t('tmUnknown') })),
      field(t('personName'), input('person', 'text', c.person, { maxlength: 100, required: true, autocomplete: 'name' })), field(t('bin'), input('bin', 'text', c.bin, { maxlength: 12, inputmode: 'numeric' }), { optional: true }),
      field(t('phone'), input('phone', 'tel', c.phone, { maxlength: 30, autocomplete: 'tel' }), { hint: t('gaOneOf') }), field(t('email'), input('email', 'email', c.email, { maxlength: 200, autocomplete: 'email' }))),
    check(t('gaConsent'), consent), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t(firstTime ? 'gaSend' : 'gaSendAgain'))));

  const count = () => {
    let total = 0n, n = 0;
    for (const { i, how, price, other, out } of rows) {
      const priced = how.value === 'price';
      price.hidden = !priced;
      if (other) other.hidden = !['price', 'on_request'].includes(how.value);
      const minor = priced ? toMinor(price.value) : null, [whole, part = ''] = i.qty.split('.');
      const line = minor === null ? null : (BigInt(minor) * BigInt(whole + part.padEnd(3, '0')) + 500n) / 1000n;
      out.textContent = line === null ? '' : money(line.toString());
      if (line !== null) { total += line; n += 1; }
    }
    costField.hidden = way.value !== 'delivery';
    percentField.hidden = pay.value !== 'partial';
    laterField.hidden = pay.value !== 'postpay';
    const delivery = way.value === 'delivery' ? toMinor(cost.value) : null;
    sum.textContent = `${t('total')}: ${money((total + BigInt(delivery ?? '0')).toString())}, ${t('linesOf', { n, all: rows.length })}`;
  };
  form.addEventListener('input', count);
  form.addEventListener('change', count);
  count();

  /** The form as it stands, to be drawn again after the request has changed. */
  const typedNow = () => ({ lines: new Map(rows.map((r) => [r.i.lineNo, { state: r.how.value, price: r.price.value, analog: r.analog?.value ?? '' }])), deliveryMode: way.value, deliveryCost: cost.value, vat: form.vat.value, leadDays: form.leadDays.value, validUntil: form.validUntil.value, paymentTerms: pay.value,
    prepayPercent: percent.value, paymentDays: later.value, warrantyMonths: form.warrantyMonths.value, comment: form.comment.value, contact: Object.fromEntries(['company', 'kind', 'person', 'bin', 'phone', 'email'].map((k) => [k, form[k].value])), answers: new Map(questions.map((q) => [q.q.id, q.read(form)])) });
  let attempt = { body: null, id: null };
  const deliver = async (target, answer, contact, chosen = []) => {
    const all = keys(), key = all[token]?.key ?? newKey();
    // Without the key the answer could not be opened again, so it is kept before the sending.
    store({ ...all, [token]: { key, until: x.offersDueAt } });
    const content = JSON.stringify([answer, contact]);
    if (attempt.body !== content) attempt = { body: content, id: crypto.randomUUID() }; // the same words after a lost connection are the same answer
    try {
      await api('POST', `${PUBLIC}/send`, { token, key, submission: attempt.id, revision: x.revision, questions: x.questions?.version ?? 0, answer, ...(contact ? { contact, consent: true } : {}) });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.status === 409 && error.body.message === 'REQUEST_REVISION_CHANGED') return changed(token, x, typedNow());
      if (error.status === 404) { setFlash(t('gaClosed'), 'warn'); return route(); }
      if (error.status !== 400) throw error;
      return refused(target, rows, error.body);
    }
    const lost = await sendFiles(token, chosen);
    setFlash([t('gaDone'), ...lost].join(' '), lost.length ? 'warn' : 'ok');
    route();
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = [], items = [];
    for (const { i, label, how, price, analog } of rows) {
      const minor = how.value === 'price' ? toMinor(price.value) : null, note = analog?.value.trim();
      if (how.value === 'price' && price.value.trim() && (minor === null || /^0+$/.test(minor))) { errors.push({ control: price, message: t('errField'), label }); continue; }
      if (how.value === 'price' && minor === null) {
        if (note) errors.push({ control: price, message: t('gaAnalogPrice'), label });
        continue;
      }
      items.push({ lineNo: i.lineNo, state: how.value, ...(minor ? { unitPriceMinor: minor } : {}), ...(note && ['price', 'on_request'].includes(how.value) ? { analog: note } : {}) });
    }
    if (!errors.length && !items.some((l) => l.state === 'price' || l.state === 'on_request')) errors.push({ message: t('gaNothing') });
    const whole = (name, least, most) => { const node = form[name], raw = node.value.trim(); if (!raw || node.closest('.field').hidden) return null; if (/^\d{1,3}$/.test(raw) && Number(raw) >= least && Number(raw) <= most) return Number(raw); errors.push({ name, message: t('errField') }); return null; };
    const must = (name) => { if (!form[name].value.trim()) errors.push({ name, message: t('errRequired') }); };
    const deliveryCostMinor = way.value === 'delivery' && cost.value.trim() ? toMinor(cost.value) : null;
    if (way.value === 'delivery' && cost.value.trim() && deliveryCostMinor === null) errors.push({ name: 'deliveryCostMinor', message: t('errField') });
    const answer = { items, ...(way.value ? { deliveryMode: way.value } : {}), ...(deliveryCostMinor !== null ? { deliveryCostMinor } : {}), ...(form.vat.value ? { vat: form.vat.value } : {}), leadDays: whole('leadDays', 0, 365), ...(form.validUntil.value ? { validUntil: form.validUntil.value } : {}),
      ...(pay.value ? { paymentTerms: pay.value } : {}), prepayPercent: whole('prepayPercent', 1, 99), paymentDays: whole('paymentDays', 1, 365), warrantyMonths: whole('warrantyMonths', 0, 240), comment: form.comment.value.trim(),
      answers: questions.map((q) => ({ id: q.q.id, value: q.read(form) })).filter((a) => a.value.length) };
    if (pay.value === 'partial' && !percent.value.trim()) must('prepayPercent');
    if (pay.value === 'postpay' && !later.value.trim()) must('paymentDays');
    for (const { q } of questions) if (q.must && !answer.answers.some((a) => a.id === q.id)) errors.push({ name: `answers.${q.id}`, message: t('errRequired') });
    must('company'); must('person');
    if (!form.phone.value.trim() && !form.email.value.trim()) errors.push({ name: 'phone', message: t('gaOneOf') });
    if (!consent.checked) errors.push({ name: 'consent', message: t('errConsent') });
    if (errors.length) return showItemErrors(form, errors);
    const contact = Object.fromEntries(['company', 'kind', 'person', 'bin', 'phone', 'email'].map((k) => [k, form[k].value.trim()]).filter(([, v]) => v));
    submitting(form, () => deliver(form, answer, contact, firstTime ? [...files.files] : []));
  });

  const refuse = h('form', { novalidate: true }, radios(t('gaWhy'), 'whyNot', DECLINES.map((d) => [d, t(`gaWhy_${d}`)])), field(t('comment'), input('refusalNote', 'text', '', { maxlength: 500 }), { optional: true }), h('p', { class: 'hint' }, t('gaWhyHint')), h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('gaDecline'))));
  refuse.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!refuse.whyNot.value) return showErrors(refuse, [{ name: 'whyNot', message: t('errRequired') }]);
    submitting(refuse, () => deliver(refuse, { decline: { reason: refuse.whyNot.value, note: refuse.refusalNote.value.trim() } }, null));
  });
  return h('div', null, form, h('details', { class: 'panel', 'data-refuse': '' }, h('summary', null, t('tmCannot')), refuse));
}
/** What the server did not take, beside its field. */
function refused(form, rows, body) {
  const about = String(body.field ?? ''), line = /^items\.(\d+)/.exec(about), message = t(body.reason === 'contacts' ? 'gaNoContacts' : about === 'bin' ? 'binInvalid' : 'errField');
  // Lines are numbered as they were sent, without the empty ones, so the summary speaks of the lines as a whole.
  if (line) return showErrors(form, [{ name: null, message: `${t('secItems')}: ${message}` }]);
  const name = { 'decline.note': 'refusalNote', 'decline.reason': 'whyNot' }[about] ?? about;
  showErrors(form, [{ name: form.querySelector(`[data-field="${CSS.escape(name)}"]`) ? name : null, message }]);
}
/** The buyer has changed the request while the form was being filled in: what is typed stays for the lines that are the same. */
async function changed(token, before, typed) {
  const x = await guestLook(token), again = [];
  for (const i of x.items) {
    const was = before.items.find((o) => o.lineNo === i.lineNo);
    if (sameLine(was, i)) continue;
    typed.lines.delete(i.lineNo);
    again.push(`${i.lineNo}. ${described(i)}`);
  }
  if ((x.questions?.version ?? 0) !== (before.questions?.version ?? 0)) typed.answers = new Map();
  guestPage(token, x, typed, noteBox({ kind: 'warn', role: 'alert', 'data-changed': '' }, h('h2', null, t('gaChanged')), h('p', null, t(again.length ? 'gaChangedLines' : 'gaChangedOther')), again.length ? h('ul', { class: 'dc-list' }, again.map((line) => h('li', null, line))) : null));
}

// ---------- The buyer ----------
export const loadGuests = (id) => (state.invites ? api('GET', `${base()}/requests/${id}/guest-answers`).catch(() => null) : null);
export const liveGuests = (guests) => (guests?.items ?? []).filter((g) => g.body && !g.body.decline);
/** Who it was and how to reach them: said by themselves, checked by nobody. */
export function guestContact(g) {
  const c = g.contact;
  return h('div', { class: 'ga-contact' }, h('p', null, h('strong', null, c.company), ' ', badge('warn', t('dcNotVerified'))),
    h('p', { class: 'meta' }, c.kind ? h('span', null, t(`gaKind_${c.kind}`)) : null, c.bin ? h('span', null, `${t('bin')} ${c.bin}`) : null, c.person ? h('span', null, c.person) : null,
      c.phone ? h('a', { href: `tel:${c.phone.replace(/[^\d+]/g, '')}` }, c.phone) : null, c.email ? h('a', { href: `mailto:${c.email}` }, c.email) : null));
}
export function guestsPanel(r, guests) {
  if (!guests?.enabled) return null;
  const items = guests.items, names = new Map(r.items.map((i) => [i.lineNo, i])), asked = new Map((guests.questions?.items ?? []).map((q) => [q.id, q]));
  const fact = (label, value) => [h('dt', null, label), h('dd', null, value ?? h('span', { class: 'muted' }, t('tmUnknown')))];
  const said = (a) => { const q = asked.get(a.id); return q?.kind === 'yes_no' ? t(a.value) : q?.kind === 'date' ? dateText(a.value) : [a.value].flat().join(', '); };
  const card = (g) => {
    const b = g.body, late = b && g.revision < r.revision, name = guestName(GUEST_FROM + g.no);
    if (!b) return h('li', { class: 'card', 'data-guest-answer': g.no }, h('h3', null, name), h('p', { class: 'hint' }, t('gaTakenBack')));
    if (b.decline) return h('li', { class: 'card', 'data-guest-answer': g.no }, h('h3', null, name), h('p', null, `${t('gaDeclinedBuyer')}: ${t(`gaWhy_${b.decline.reason}`)}${b.decline.note ? `. ${b.decline.note}` : ''}`));
    return h('li', { class: 'card', 'data-guest-answer': g.no }, h('h3', null, name),
      h('p', { class: 'badges' }, late ? badge('warn', t('outdated')) : null, g.lacks.length ? badge({ kind: 'warn', 'data-incomplete': '' }, t('gaIncomplete')) : badge('ok', t('gaFull')), badge('', t('gaVersion', { v: g.version, date: dateTimeText(g.sentAt) }))),
      guestContact(g), g.lacks.length ? h('p', { class: 'hint' }, `${t('gaLacks')}: ${g.lacks.map((l) => t(`gaLack_${l}`)).join(', ')}. ${g.lacks.some((l) => l !== 'lines') ? t('gaLacksHint') : ''}`) : null,
      h('ul', { class: 'sa-list' }, b.items.map((l) => h('li', null, h('span', null, `${l.lineNo}. ${late ? '' : names.get(l.lineNo)?.name ?? ''}`, l.analog ? h('span', { class: 'hint' }, `${t('analog')}: ${l.analog}`) : null), l.state === 'price' ? h('strong', null, money(l.unitPriceMinor)) : badge('', t(`gaState_${l.state}`))))),
      h('details', null, h('summary', null, t('gaTerms')), factList(fact(t('deliveryMode'), b.deliveryMode ? t(b.deliveryMode === 'pickup' ? 'odPickup' : 'odDelivery') : null), b.deliveryMode === 'pickup' ? null : fact(t('deliveryCost'), b.deliveryCostMinor === null ? null : money(b.deliveryCostMinor)),
        fact(t('vatIncluded'), b.vat ? t(b.vat === 'included' ? 'yes' : 'no') : null), fact(t('leadDays'), b.leadDays === null ? null : String(b.leadDays)), fact(t('validUntil'), b.validUntil ? dateText(b.validUntil) : null), fact(t('tmPayment'), b.paymentTerms ? paymentText(b) : null),
        fact(t('tmWarranty'), b.warrantyMonths === null ? null : b.warrantyMonths ? t('tmMonths', { n: b.warrantyMonths }) : t('tmNoWarranty')), b.comment ? fact(t('comment'), b.comment) : null, b.answers.map((a) => (asked.has(a.id) ? fact(asked.get(a.id).label, said(a)) : null)))),
      g.files.length ? h('ul', { class: 'sa-list' }, g.files.map((f) => h('li', null, h('a', { href: `${base()}/requests/${r.id}/guest-answers/files/${f.id}`, download: '' }, f.name)))) : null);
  };
  const live = ['draft', 'open'].includes(r.status) && can('buy');
  if (!items.length && !live) return null;
  return h('section', { 'aria-labelledby': 'guests-h', 'data-guests': '' }, h('h2', { id: 'guests-h' }, t('gaTitleBuyer')), h('p', { class: 'hint' }, t(items.length ? 'gaBuyerHint' : 'gaBuyerNone')), items.length ? h('ul', { class: 'cards' }, items.map(card)) : null, live ? questionsForm(r, guests) : null);
}

/** Up to ten questions of the buyer. A change after somebody has answered asks them to look again. */
function questionsForm(r, guests) {
  const rows = h('div', null), had = guests.questions?.items ?? [];
  const add = button(t('gaAskMore'), { class: 'btn btn-secondary', onclick: () => { rows.append(row()); limit(); rows.lastElementChild.querySelector('input').focus(); } }), limit = () => { add.hidden = rows.children.length >= 10; };
  const row = (q) => {
    const kind = select('qKind', ['yes_no', 'text', 'number', 'choice', 'many', 'date'].map((k) => [k, t(`gaAsk_${k}`)]), q?.kind ?? 'yes_no'), options = field(t('gaAskOptions'), input('qOptions', 'text', q?.options?.join('; ') ?? '', { maxlength: 1000 }), { hint: t('gaAskOptionsHint') });
    const show = () => { options.hidden = !['choice', 'many'].includes(kind.value); };
    kind.addEventListener('change', show);
    show();
    const node = h('div', { class: 'ga-ask' }, field(t('gaAskText'), input('qLabel', 'text', q?.label ?? '', { maxlength: 200 })), field(t('gaAskKind'), kind), options, check(t('gaAskMust'), h('input', { name: 'qMust', checked: q?.must ?? false })), button(t('gaAskDrop'), { class: 'btn btn-secondary', onclick: () => { node.remove(); limit(); add.focus(); } }));
    return node;
  };
  rows.append(...(had.length ? had : [null]).map((q) => row(q)));
  limit();
  const form = h('form', { novalidate: true }, h('p', { class: 'hint' }, t('gaAskHint')), rows, h('div', { class: 'actions' }, add, h('button', { type: 'submit', class: 'btn' }, t('save'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const items = [], errors = [];
    for (const node of rows.children) {
      const get = (name) => node.querySelector(`[name="${name}"]`), label = get('qLabel').value.trim(), kind = get('qKind').value, listed = ['choice', 'many'].includes(kind), options = [...new Set(get('qOptions').value.split(';').map((o) => o.trim()).filter(Boolean))];
      if (!label && rows.children.length === 1) continue; // one empty row: no questions
      if (label.length < 2) errors.push({ control: get('qLabel'), message: t('errRequired'), label: t('gaAskText') });
      if (listed && (options.length < 2 || options.length > 10)) errors.push({ control: get('qOptions'), message: t('gaAskOptionsHint'), label: t('gaAskOptions') });
      items.push({ kind, label, must: get('qMust').checked, ...(listed ? { options } : {}) });
    }
    if (errors.length) return showItemErrors(form, errors);
    submitting(form, async () => {
      try { await api('PUT', `${base()}/requests/${r.id}/questions`, { items }); } catch (error) {
        if (!(error instanceof ApiError && error.status === 400)) throw error;
        return showErrors(form, [{ name: null, message: t(error.body.reason === 'contacts' ? 'gaNoContacts' : 'errField') }]);
      }
      setFlash(t('gaAskSaved'));
      route();
    });
  });
  return h('details', { class: 'panel', 'data-ask': '' }, h('summary', null, had.length ? t('gaAskHave', { n: had.length }) : t('gaAsk')), form);
}
/** In an approved purchase: the chosen ones without an account are written to by the buyer. */
export function guestNext(suppliers, guests) {
  const chosen = suppliers.filter((s) => isGuest(s.supplierNo));
  if (!chosen.length) return null;
  const by = new Map((guests?.items ?? []).map((g) => [GUEST_FROM + g.no, g]));
  return h('section', { class: 'panel', 'data-guest-next': '' }, h('h2', null, t('gaNext')), h('p', null, t('gaNextText')), chosen.map((s) => h('div', { class: 'dc-next' }, h('p', null, h('strong', null, guestName(s.supplierNo)), `: ${s.lines.map((l) => `${l.lineNo}. ${l.name}`).join('; ')}`), by.get(s.supplierNo)?.contact ? guestContact(by.get(s.supplierNo)) : h('p', { class: 'hint' }, t('gaTakenBack')))));
}
