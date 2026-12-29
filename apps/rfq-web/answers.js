// TAP-133, TAP-134, TAP-135: the supplier's side of a price request - prices typed on the page of a link before there is an account, one
// request for a better price, and why an offer was not chosen. The server says nothing about the prices or the names of others.
import { api, base, button, can, categoryName, check, cityName, dateText, dateTimeText, errorText, field, fromMinor, h, input, money, showErrors, showItemErrors, state, submitting, t, toMinor, unitName, route, select, setFlash } from './app.js';

// ---------- Prices typed before an account ----------
// In this browser only and until the offers close: the letter that confirms an address opens another tab, so a tab alone would lose them.
const KEY = 'klick-answer';
function kept() {
  try {
    const x = JSON.parse(localStorage.getItem(KEY));
    if (x && new Date(x.until) > new Date() && Array.isArray(x.items) && /^[A-Za-z0-9_-]{43}$/.test(x.token)) return x;
    localStorage.removeItem(KEY);
  } catch { /* nothing is kept */ }
  return null;
}
const keep = (x) => { try { localStorage.setItem(KEY, JSON.stringify(x)); return true; } catch { return false; } };
export const dropAnswer = () => { try { localStorage.removeItem(KEY); } catch { /* nothing was kept */ } };
export const hasAnswer = (token) => kept()?.token === token;
/** The page to go on from after signing in, until the invitation is accepted. */
export const keptInvite = () => { const x = kept(); return x && !x.requestId ? `#/request-invite/${x.token}` : null; };
/** The invitation is accepted: the prices now belong to this request and this company. */
export function bindAnswer(token, requestId) { const x = kept(); if (x?.token === token) keep({ ...x, requestId, companyId: state.companyId }); }
/** For the form of an offer: only for the revision the prices were typed for. */
export function answerFor(requestId, revision) {
  const x = kept();
  if (!x || x.requestId !== requestId || x.companyId !== state.companyId) return null;
  if (x.revision !== revision) { dropAnswer(); return { late: true, items: [] }; }
  return x;
}

const described = (x) => [x.name, x.brand, x.model].filter(Boolean).join(', ');
/** What is asked for: the same words as on the page of a request. */
export function linkFacts(x) {
  return h('dl', { class: 'facts' }, h('dt', null, t('requestNo')), h('dd', null, x.publicNo), h('dt', null, t('category')), h('dd', null, categoryName(x.categoryCode)),
    x.items ? [h('dt', null, t('city')), h('dd', null, cityName(x.cityCode)), h('dt', null, t('neededBy')), h('dd', null, dateText(x.neededBy))] : null,
    h('dt', null, t('offersDueAt')), h('dd', null, dateTimeText(x.offersDueAt)),
    x.items ? [h('dt', null, t('deliveryMode')), h('dd', null, t({ to_buyer: 'dmToBuyer', pickup: 'dmPickup' }[x.deliveryMode] ?? 'dmAny')),
      h('dt', null, t('paymentTerms')), h('dd', null, t({ prepay: 'ptPrepay', postpay: 'ptPostpay', on_delivery: 'ptOnDelivery' }[x.paymentTerms] ?? 'ptAny')),
      h('dt', null, t('vatRequired')), h('dd', null, t(x.vatRequired ? 'yes' : 'no')), x.description ? [h('dt', null, t('requestDescription')), h('dd', null, x.description)] : null] : null);
}
export const linkLines = (x) => (x.items ? h('ul', { class: 'panel sa-list' }, x.items.map((i) => h('li', null, h('span', null, `${i.lineNo}. ${described(i)}`, i.specs ? h('span', { class: 'hint' }, i.specs) : null), h('strong', null, `${i.qty} ${unitName(i.unit)}`)))) : null);
/** Prices before an account: nothing is sent, nothing is promised. `next` leads to the sign-in or the sign-up. */
export function linkPrices(token, x, next) {
  const before = kept(), old = before?.token === token && before.revision === x.revision ? before : null, was = new Map((old?.items ?? []).map((i) => [i.lineNo, i]));
  const rows = x.items.map((i) => {
    const label = `${i.lineNo}. ${described(i)}`, p = was.get(i.lineNo);
    const price = input('price', 'text', fromMinor(p?.unitPriceMinor), { inputmode: 'decimal', maxlength: 16, autocomplete: 'off', 'aria-label': `${t('priceTenge')} (${unitName(i.unit)}): ${label}`, placeholder: `₸ / ${unitName(i.unit)}` });
    const none = h('input', { name: 'none', checked: p?.availability === 'unavailable' }), out = h('span', { class: 'hint' });
    return { i, label, price, none, out, node: h('li', { 'data-line': i.lineNo }, h('div', null, h('strong', null, label), h('span', { class: 'hint' }, `${i.qty} ${unitName(i.unit)}${i.specs ? ` · ${i.specs}` : ''}`)), h('div', { class: 'sa-price' }, price, out), x.partialAllowed ? check(t('saNone'), none) : null) };
  });
  const delivery = x.deliveryMode === 'pickup' ? null : input('deliveryCost', 'text', old?.deliveryCost ?? '', { inputmode: 'decimal', maxlength: 16 });
  const lead = input('leadDays', 'number', old?.leadDays ?? '', { min: 0, max: 365, inputmode: 'numeric' });
  const sum = h('p', { class: 'sa-sum', role: 'status' });
  const count = () => {
    let total = 0n, n = 0;
    for (const { i, price, none, out } of rows) {
      price.disabled = none.checked;
      const minor = none.checked ? null : toMinor(price.value), [whole, part = ''] = i.qty.split('.');
      const line = minor === null ? null : (BigInt(minor) * BigInt(whole + part.padEnd(3, '0')) + 500n) / 1000n;
      out.textContent = line === null ? '' : money(line.toString());
      if (line !== null) { total += line; n += 1; }
    }
    const cost = delivery ? toMinor(delivery.value || '0') ?? '0' : '0';
    sum.textContent = `${t('total')}: ${money((total + BigInt(cost)).toString())}, ${t('linesOf', { n, all: rows.length })}`;
  };
  const form = h('form', { novalidate: true, class: 'panel sa-form' }, h('h2', null, t('saYourPrices')), h('p', { class: 'hint' }, t('saYourPricesHint')), h('ul', { class: 'sa-rows' }, rows.map((r) => r.node)),
    h('div', { class: 'grid2' }, delivery ? field(t('deliveryCostTenge'), delivery, { hint: t('saDeliveryHint') }) : null, field(t('leadDays'), lead)), sum,
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn', value: 'signup' }, t('saGoSignup')), h('button', { type: 'submit', class: 'btn btn-secondary', value: 'login' }, t('saGoLogin'))), h('p', { class: 'hint' }, t('saKept')));
  form.addEventListener('input', count);
  form.addEventListener('change', count);
  count();
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const errors = [], items = [];
    for (const { i, label, price, none } of rows) {
      if (none.checked) { items.push({ lineNo: i.lineNo, availability: 'unavailable' }); continue; }
      const minor = toMinor(price.value);
      if (price.value.trim() && (minor === null || minor === '0')) errors.push({ control: price, message: t('errField'), label });
      if (minor && minor !== '0') items.push({ lineNo: i.lineNo, availability: 'in_stock', unitPriceMinor: minor });
    }
    if (delivery?.value.trim() && toMinor(delivery.value) === null) errors.push({ control: delivery, message: t('errField'), label: t('deliveryCostTenge') });
    if (lead.value.trim() && !(/^\d{1,3}$/.test(lead.value.trim()) && Number(lead.value) <= 365)) errors.push({ control: lead, message: t('errField'), label: t('leadDays') });
    if (errors.length) return showItemErrors(form, errors);
    if (items.length || lead.value || delivery?.value) keep({ token, until: x.offersDueAt, revision: x.revision, items, deliveryCost: delivery?.value.trim() ?? '', leadDays: lead.value.trim() });
    next(event.submitter?.value ?? 'signup');
  });
  return form;
}

// ---------- A better price: the buyer ----------
export const loadBetter = (id) => api('GET', `${base()}/requests/${id}/better`).then((x) => new Map(x.items.map((a) => [a.supplierNo, a])));
/** On the card of an offer: ask once, or what came of it. Lines where this offer is not the cheapest are ticked beforehand. */
export function betterControl(r, o, lines, asks) {
  const asked = asks?.get(o.supplierNo);
  if (asked) {
    const about = asked.lines.join(', '), d = BigInt(asked.beforeMinor) - BigInt(asked.nowMinor);
    return h('p', { class: 'notice', 'data-better': asked.answered ? 'answered' : 'asked' }, asked.answered ? [t('saAnswered', { was: money(asked.beforeMinor), now: money(asked.nowMinor) }), ' ', d > 0n ? h('strong', null, t('dcLess', { sum: money(d.toString()) })) : null] : t('saAsked', { date: dateText(asked.askedAt), lines: about }));
  }
  if (!asks || r.status !== 'open' || o.status !== 'active' || o.outdated || !o.id || !can('buy') || new Date(r.offersDueAt) <= new Date()) return null;
  const priced = lines.map((line) => ({ line, cell: line.offers?.find((x) => x.supplierNo === o.supplierNo) })).filter((x) => x.cell?.unitPriceMinor != null);
  if (!priced.length) return null;
  const costly = priced.some((x) => !x.cell.best);
  const boxes = priced.map(({ line, cell }) => ({ line, box: h('input', { name: 'betterLine', value: line.lineNo, checked: !costly || !cell.best }) }));
  const form = h('form', { novalidate: true }, h('p', null, t('saAskLead')), h('fieldset', { 'data-field': 'betterLine' }, h('legend', null, t('saAskLines')), boxes.map(({ line, box }) => check(`${line.lineNo}. ${line.name}`, box))),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn' }, t('saAskSend'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const chosen = boxes.filter((x) => x.box.checked).map((x) => x.line.lineNo);
    if (!chosen.length) return showErrors(form, [{ name: 'betterLine', message: t('errRequired') }]);
    submitting(form, async () => { await api('POST', `${base()}/requests/${r.id}/better`, { offerId: o.id, lines: chosen }); setFlash(t('saAskDone')); route(); });
  });
  return h('details', { class: 'sa-ask' }, h('summary', { class: 'btn btn-secondary' }, t('saAsk')), form);
}

// ---------- The supplier: what is asked, and why not ----------
const WHY = { chosen: 'badge badge-ok', little: 'badge badge-warn', more: 'badge badge-warn', not_named: 'badge', terms: 'badge' };
export async function feedbackPanel(id, toForm) {
  const { better, why } = await api('GET', `${base()}/feed/${id}/feedback`);
  const ask = better && !better.answered ? h('section', { class: 'notice notice-warn', 'data-better': '' }, h('h2', null, t('saBuyerAsks')), h('p', null, t('saBuyerAsksText')), h('ul', { class: 'dc-list' }, better.lines.map((x) => h('li', null, `${x.lineNo}. ${x.name}`))),
    toForm && can('sell') ? h('div', { class: 'actions' }, button(t('saChange'), { onclick: toForm })) : null) : better ? h('p', { class: 'notice' }, t('saYouAnswered')) : null;
  const reasons = why ? h('section', { class: 'panel', 'data-why': '' }, h('h2', null, t('saWhy')), why.outdated ? h('p', null, t('saWhyOld')) : [h('ul', { class: 'sa-list' }, why.lines.map((x) => h('li', null, h('span', null, `${x.lineNo}. ${x.name}`), h('span', { class: WHY[x.state] }, t(`saWhy_${x.state}`))))), h('p', { class: 'hint' }, t('saWhyHint'))]) : null;
  return [ask, reasons];
}

// ---------- What this company asked for the same goods before (TAP-172) ----------
/**
 * TAP-176: the terms of an own earlier offer as a template. Only by a press, and only into this form: prices, the date and the
 * consents stay as they are. Past offers are the templates, so there is nothing more to keep up to date.
 */
export function ownTerms(id, form, changed) {
  const said = h('p', { class: 'hint', role: 'status' }), box = h('div', { class: 'own-terms', 'data-own-terms': '' });
  const put = (o) => {
    const set = (name, value) => { const x = form.elements[name]; if (!x || value === undefined || x.disabled) return; if (x.tagName === 'SELECT' && ![...x.options].some((y) => y.value === String(value))) x.append(h('option', { value }, String(value))); x.value = value; x.dispatchEvent(new Event('change', { bubbles: true })); };
    const way = [...form.querySelectorAll('[name=deliveryMode]')].find((x) => x.value === o.deliveryMode);
    if (way) way.checked = true;
    set('deliveryCost', fromMinor(o.deliveryCostMinor ?? '0')); set('leadDays', o.leadDays);
    for (const name of ['paymentTerms', 'warrantyMonths', 'returnDays']) set(name, o[name] ?? 'none');
    set('prepayPercent', o.prepayPercent ?? ''); set('paymentDays', o.paymentDays ?? ''); set('kit', o.kit ?? '');
    if (!form.vatIncluded.disabled) form.vatIncluded.checked = Boolean(o.vatIncluded);
    for (const x of form.querySelectorAll('[name=documents]')) x.checked = Boolean(o.documents?.includes(x.value));
    changed();
  };
  const press = button(t('otTake'), { class: 'btn btn-secondary', onclick: async () => {
    press.disabled = true;
    try {
      const { items } = await api('GET', `${base()}/offers`), past = items.filter((x) => x.requestId !== id).slice(0, 10);
      if (!past.length) { said.textContent = t('otNone'); return press.remove(); }
      const pick = select('ownTerms', past.map((x) => [x.requestId, `${x.publicNo}: ${x.title}`]), past[0].requestId);
      const take = async () => {
        const from = pick.value, x = await api('GET', `${base()}/feed/${from}/offer`);
        if (from !== pick.value) return;
        put(x.offer ?? x);
        said.textContent = t('otDone', { no: past.find((y) => y.requestId === from).publicNo });
      };
      pick.addEventListener('change', () => take().catch((error) => { said.textContent = errorText(error); }));
      await take();
      press.replaceWith(field(t('otFrom'), pick));
      pick.focus();
    } catch (error) { said.textContent = errorText(error); press.disabled = false; }
  } });
  box.append(press, said);
  return box;
}
export const loadOwnPrices = (id) => api('GET', `${base()}/feed/${id}/earlier-answers`).then((x) => x.items).catch(() => []);
/** The last own price stands under the field of each line. It goes into the form only by a press; the date and the VAT are always named. */
export function ownPrices(found, lines, changed) {
  const rows = (found ?? []).flatMap((x) => {
    const block = lines.find((b) => Number(b.dataset.line) === x.lineNo);
    if (!block) return [];
    const price = block.querySelector('[name="price"]');
    const put = () => { price.value = fromMinor(x.unitPriceMinor); draw(); changed(); };
    const press = button(t('opPut'), { class: 'btn btn-quiet', 'aria-label': `${t('opPut')}: ${x.lineNo}`, onclick: () => { put(); price.focus(); } });
    const node = h('p', { class: 'hint own-price', 'data-own-price': x.lineNo }, h('span', null, t('opLast', { price: money(x.unitPriceMinor), vat: t(x.vatIncluded ? 'opVat' : 'opNoVat'), date: dateText(x.at), no: x.publicNo }), x.old ? ` ${t('opOld')}` : ''), press);
    price.closest('.grid2').after(node);
    const draw = () => { const off = block.querySelector('[name="availability"]').value === 'unavailable'; node.hidden = off; press.hidden = !off && toMinor(price.value) === x.unitPriceMinor; };
    for (const kind of ['input', 'change']) block.addEventListener(kind, draw);
    draw();
    return [{ price, put }];
  });
  if (rows.length < 2) return null;
  const said = h('span', { role: 'status', class: 'hint' });
  return h('div', { class: 'actions', 'data-own-prices': '' }, button(t('opPutAll', { n: rows.length }), { class: 'btn btn-secondary', onclick: () => {
    const empty = rows.filter(({ price }) => !price.value.trim() && price.closest('.item-block').querySelector('[name="availability"]').value !== 'unavailable');
    for (const x of empty) x.put();
    said.textContent = t('opPutDone', { n: empty.length });
  } }), said);
}
export const answerNote = (x) => (x ? h('p', { class: `notice ${x.late ? 'notice-warn' : 'notice-ok'}`, role: 'status', 'data-kept': '' }, t(x.late ? 'saLate' : 'saFilled')) : null);
