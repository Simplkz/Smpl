// TAP-190: the desk of one offer - own goods for a line, what exactly is offered and how it differs, files, a draft kept on the server,
// the check before sending and the earlier versions. The check only compares what the supplier typed with the request: it fills in
// nothing, promises nothing and forbids nothing. The supplier answers for the goods.
import { act, api, ApiError, base, dateText, dateTimeText, errorText, money, state, unitName } from './app.js';
import { announce, box, button, check, field, fitMark, h, input, noteBox, select, t } from './ui.js';
import { readAnalog } from './analogs.js';
import { documentsText, paymentText, warrantyText } from './deals.js';
import { fileTrouble } from './requirements.js';
import { aktobeToday, fromMinor, toMinor } from './shared.js';
import { answerTo, pointState, specPoints } from './specs.js';
import { whyText } from './feed.js';

const GOODS = ['maker', 'model', 'article'];
const at = (block, name) => block.querySelector(`[name="${name}"]`);
export const loadDesk = (id) => api('GET', `${base()}/feed/${id}/desk`).catch(() => null);
export const whyBox = (why) => (why?.length ? box(t('fwWhy'), { sub: t('fwWhySub') }, h('ul', { class: 'box-b why-list' }, why.map((x) => h('li', null, whyText(x))))) : null);

// ---------- One line ----------
/** What exactly is offered and how it differs, in the supplier's own words. */
export function goodsFields(item, p) {
  const name = `${item.lineNo}. ${item.name}`;
  return h('details', { class: 'more-fields', 'data-goods': '', open: Boolean(p?.goods || p?.deviation) }, h('summary', null, t('dkExact')),
    h('div', { class: 'grid2' }, GOODS.map((key) => field(t(`dk_${key}`), input(key, 'text', p?.goods?.[key], { maxlength: 120, 'aria-label': `${t(`dk_${key}`)}: ${name}` })))),
    field(t('dkDeviation'), h('textarea', { name: 'deviation', maxlength: 500, rows: 2 }, p?.deviation ?? ''), { optional: true, hint: t('dkDeviationHint') }));
}
export function readGoodsFields(block) {
  const goods = Object.fromEntries(GOODS.map((key) => [key, at(block, key)?.value.trim()]).filter(([, value]) => value)), deviation = at(block, 'deviation')?.value.trim();
  return { ...(Object.keys(goods).length ? { goods } : {}), ...(deviation ? { deviation } : {}) };
}
/** Own goods that may be what is asked for. Nothing goes into the form without a press; the age of a price and of a stock is always said. */
export function ownGoods(item, block, found, changed) {
  const rows = (found ?? []).map((g) => {
    const stock = g.stock === null || g.stock === undefined ? null : t(g.stockOld ? 'dkStockOld' : 'dkStock', { n: `${g.stock} ${unitName(g.unit)}`, date: dateText(g.stockAt) });
    const price = g.priceMinor ? t('dkPrice', { price: money(g.priceMinor), vat: g.vatIncluded === null || g.vatIncluded === undefined ? t('dkVatUnknown') : t(g.vatIncluded ? 'opVat' : 'opNoVat'), date: dateText(g.priceAt) }) : t('dkNoPrice');
    const put = () => {
      if (g.priceMinor) at(block, 'price').value = fromMinor(g.priceMinor);
      for (const key of GOODS) if (g[key]) at(block, key).value = g[key];
      if (g.stock && !g.stockOld && Number(g.stock) >= Number(item.qty)) at(block, 'availability').value = 'in_stock';
      block.querySelector('[data-goods]').open = GOODS.some((key) => g[key]);
      changed();
      announce(t('dkPutDone', { name: g.name }));
      at(block, 'price').focus();
    };
    return h('li', null, h('div', null, h('b', null, [g.name, g.maker, g.model, g.article].filter(Boolean).join(', ')), h('span', { class: 'hint' }, [t(`dkHow_${g.how}`), price, g.priceOld ? t('dkPriceOld') : null, stock].filter(Boolean).join(' · '))),
      button(t('dkPut'), { class: 'btn btn-secondary btn-sm', 'aria-label': `${t('dkPut')}: ${g.name}, ${item.lineNo}`, onclick: put }));
  });
  return rows.length ? h('div', { class: 'own-goods', 'data-own-goods': item.lineNo }, h('p', { class: 'hint' }, t('dkFound')), h('ul', { class: 'plain' }, rows)) : null;
}
/** Everything typed in the lines, right or wrong: for a draft and for a move to a new revision. */
export const typedLines = (lines) => lines.map((block) => ({ lineNo: Number(block.dataset.line), availability: at(block, 'availability').value, price: at(block, 'price').value, qty: at(block, 'qty')?.value ?? null,
  analog: Boolean(at(block, 'analog')?.checked), analogNote: at(block, 'analogNote')?.value ?? null, ...readAnalog(block), ...readGoodsFields(block) }));
export function putLine(block, x) {
  const set = (name, value) => { const control = at(block, name); if (!control || value === undefined || value === null) return; if (control.type === 'checkbox') control.checked = Boolean(value); else control.value = value; };
  for (const name of ['availability', 'price', 'qty', 'analog', 'analogNote', 'analogDocument', 'deviation']) set(name, x[name]);
  for (const name of GOODS) set(name, x.goods?.[name]);
  if (x.goods || x.deviation) block.querySelector('[data-goods]').open = true;
  for (const p of Array.isArray(x.analogParams) ? x.analogParams : []) {
    const row = [...block.querySelectorAll('[data-param]')].find((y) => y.asked === p.asked), answer = row?.querySelector('[name="paramAnswer"]');
    if (!answer) continue;
    answer.value = p.meets ? 'meets' : 'differs';
    row.querySelector('[name="paramValue"]').value = p.value ?? '';
    answer.dispatchEvent(new Event('change'));
  }
}

// ---------- Files ----------
/** Files go up at once and belong to this request; the ticked ones go with the offer. chosen: ids, or null for all of them. */
export function filesPanel(id, desk, chosen, changed) {
  let files = desk?.files ?? [], busy = 0;
  const ticked = new Set(chosen ?? files.map((x) => x.id)), path = `${base()}/feed/${id}/files`, list = h('div'), status = h('p', { class: 'hint', role: 'status' });
  const pick = h('input', { type: 'file', name: 'attach', multiple: true, accept: '.pdf,.xlsx,.csv,.docx,.jpg,.jpeg,.png,.webp' });
  const draw = () => list.replaceChildren(files.length ? h('ul', { class: 'plain files' }, files.map((f) => {
    const tick = h('input', { name: 'withFile', value: f.id, checked: ticked.has(f.id), onchange: () => { if (tick.checked) ticked.add(f.id); else ticked.delete(f.id); } });
    return h('li', null, check(f.name, tick), h('a', { href: `${base()}/requests/${id}/offer-files/${f.id}`, download: '' }, t('dkFileOpen'), h('span', { class: 'sr-only' }, `: ${f.name}`)),
      button(t('gaFileDrop'), { class: 'btn btn-quiet', 'aria-label': `${t('gaFileDrop')}: ${f.name}`, onclick: (event) => act(event.currentTarget, async () => {
        await api('DELETE', `${path}/${f.id}`);
        files = files.filter((x) => x.id !== f.id);
        ticked.delete(f.id);
        draw();
        changed();
        pick.focus();
      }, { stay: true }) }));
  })) : '');
  const take = (items) => { const known = new Set(files.map((x) => x.id)); for (const x of items) if (!known.has(x.id)) ticked.add(x.id); files = items; draw(); changed(); };
  pick.addEventListener('change', async () => {
    const lost = [], all = [...pick.files];
    busy += 1;
    pick.disabled = true;
    status.textContent = t('dkFileSending');
    for (const file of all) {
      const body = new FormData();
      body.append('file', file);
      try {
        if (file.size > 4 * 1024 * 1024) throw new ApiError(422, { problem: 'big' });
        take((await api('POST', path, body)).items);
      } catch (error) { lost.push(fileTrouble(file.name, error)); }
    }
    busy -= 1;
    pick.disabled = false;
    pick.value = '';
    status.textContent = lost.length ? lost.join(' ') : t('dkFileKept', { n: all.length });
  });
  const papers = desk?.papers ?? [], paper = papers.length ? select('paper', papers.map((x) => [x.id, [x.title, x.brand].filter(Boolean).join(', ')]), '', { placeholder: t('dkPaperPick') }) : null;
  if (paper) paper.addEventListener('change', async () => {
    if (!paper.value) return;
    const value = paper.value;
    try { take((await api('POST', `${path}/paper`, { paper: value })).items); status.textContent = t('dkFileKept', { n: 1 }); } catch (error) { status.textContent = error.status === 409 ? t('gaFileMany') : errorText(error); }
    paper.value = '';
  });
  draw();
  return {
    node: h('fieldset', { 'data-offer-files': '' }, h('legend', null, t('gaFiles')), list, h('div', { class: 'grid2' }, field(t('gaFileMore'), pick, { optional: true, hint: t('dkFilesHint') }), paper ? field(t('dkPaper'), paper, { optional: true, hint: t('dkPaperHint') }) : null), status),
    ids: () => files.filter((x) => ticked.has(x.id)).map((x) => x.id),
    names: () => files.filter((x) => ticked.has(x.id)).map((x) => x.name),
    waiting: () => (busy ? { control: pick, message: t('dkFileSending'), label: t('gaFiles') } : null),
  };
}

// ---------- The draft ----------
const TERMS = ['deliveryCost', 'leadDays', 'validUntil', 'comment', 'prepayPercent', 'paymentDays'];
export const typedTerms = (form, terms) => ({ deliveryMode: form.elements.deliveryMode.value, vatIncluded: form.vatIncluded.checked, ...Object.fromEntries(TERMS.map((name) => [name, form.elements[name]?.value ?? ''])), ...terms?.typed() });
export function putTerms(form, x) {
  const set = (name, value) => {
    const control = form.elements[name];
    if (!control || value === undefined || value === null) return;
    if (control.tagName === 'SELECT' && ![...control.options].some((o) => o.value === String(value))) return;
    control.value = value;
    control.dispatchEvent(new Event('change'));
  };
  const way = [...form.querySelectorAll('[name=deliveryMode]')].find((y) => y.value === x.deliveryMode);
  if (way) way.checked = true;
  for (const name of ['paymentTerms', 'warrantyMonths', 'returnDays', 'kit', ...TERMS]) set(name, x[name]);
  if (!form.vatIncluded.disabled && typeof x.vatIncluded === 'boolean') form.vatIncluded.checked = x.vatIncluded;
  if (Array.isArray(x.documents)) for (const box of form.querySelectorAll('[name=documents]')) box.checked = x.documents.includes(box.value);
}
/** Keeps what is typed for the whole company, a moment after the last change. Nothing of it reaches the buyer. */
export function keepDraft(id, revision, read) {
  const path = `${base()}/feed/${id}/draft`, said = h('p', { class: 'hint', role: 'status', 'data-draft': '' }, t('dfLead'));
  let timer = null, over = false, last = null, going = Promise.resolve();
  const save = async () => {
    const body = read(), text = JSON.stringify(body);
    if (over || !state.me || text === last) return;
    try {
      const { savedAt } = await api('PUT', path, { revision, body });
      last = text;
      said.textContent = t('dfSaved', { at: dateTimeText(savedAt) });
    } catch (error) {
      const moved = error instanceof ApiError && error.body.message === 'REQUEST_REVISION_CHANGED';
      if (moved) over = true;
      said.textContent = t(moved ? 'dfMoved' : 'dfNot');
    }
  };
  return {
    said,
    soon() { if (over) return; clearTimeout(timer); timer = setTimeout(() => { timer = null; going = going.then(save); }, 1200); },
    /** Before the offer is sent: nothing is saved after it. */
    async stop() { over = true; clearTimeout(timer); await going; },
    again() { over = false; },
  };
}
export const draftNote = (id, draft, items) => {
  const changed = items.filter((x) => draft.changed.includes(x.lineNo));
  return noteBox({ kind: changed.length ? 'warn' : 'ok', 'data-draft-open': '' }, h('p', null, t('dfOpened', { at: dateTimeText(draft.savedAt) })),
    changed.length ? [h('p', null, t('dfChanged')), h('ul', null, changed.map((x) => h('li', null, `${x.lineNo}. ${x.name}`)))] : null,
    h('div', { class: 'actions' }, button(t('dfDrop'), { class: 'btn btn-secondary', onclick: (event) => { if (confirm(t('dfDropSure'))) act(event.currentTarget, async () => { await api('DELETE', `${base()}/feed/${id}/draft`); }); } })));
};

// ---------- The check before sending ----------
const flat = (text) => String(text ?? '').toLocaleLowerCase('ru').replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, '');
/** Findings of three kinds: ok - agrees, ask - not said or to be clarified, no - differs. */
function findings(r, lines, form, files) {
  const out = [], questions = [], say = (state_, key, vars) => out.push([state_, t(key, vars)]);
  let same = 0;
  for (const block of lines) {
    const item = r.items.find((x) => x.lineNo === Number(block.dataset.line)), line = `${item.lineNo}. ${item.name}`, points = specPoints(item.specs), { goods, deviation } = readGoodsFields(block), before = out.length;
    const open = points.filter((x) => x.ask).map((x) => x.name);
    if (open.length) questions.push(t('ckQuestion', { name: item.name, points: open.join(', ') }));
    else if (!item.specs && !item.brand && !item.model) questions.push(t('ckQuestionAll', { name: item.name }));
    if (at(block, 'availability').value === 'unavailable') { say('ask', 'ckAbsent', { line }); continue; }
    if (toMinor(at(block, 'price').value) === null) say('ask', 'ckNoPrice', { line });
    const qty = Number(String(at(block, 'qty')?.value ?? item.qty).replace(',', '.'));
    if (qty > 0 && qty < Number(item.qty)) say('ask', 'ckPart', { line, n: `${qty} ${unitName(item.unit)}`, all: `${item.qty} ${unitName(item.unit)}` });
    if (at(block, 'analog')?.checked) {
      const { analogParams } = readAnalog(block), of = (test) => points.filter((x) => test(pointState(x.asked, answerTo(analogParams, x.asked)), x)).map((x) => x.name);
      const differs = of((is, x) => is === 'differs' && !x.wish), wishes = of((is, x) => is === 'differs' && x.wish), missing = of((is, x) => is === 'unknown' && !x.wish), unsure = of((is) => is === 'check');
      if (differs.length) say('no', 'ckDiffers', { line, names: differs.join(', ') });
      if (missing.length) say('ask', 'ckMissing', { line, names: missing.join(', ') });
      if (unsure.length) say('ask', 'ckUnsure', { line, names: unsure.join(', ') });
      if (wishes.length) say('ask', 'ckWish', { line, names: wishes.join(', ') });
      if (!points.length) say('ask', 'ckNoSpecs', { line });
    } else for (const [key, asked] of [['maker', item.brand], ['model', item.model]]) if (asked && goods?.[key] && flat(asked) !== flat(goods[key])) say('no', 'ckOther', { line, what: t(`dk_${key}`), asked, got: goods[key] });
    if (deviation) say('ask', 'ckDeviation', { line, text: deviation });
    if (out.length === before) same += 1;
  }
  const named = [...form.querySelectorAll('[name=documents]:checked')].map((x) => x.value), lacking = (r.documents ?? []).filter((x) => !named.includes(x)), attached = files?.names().length ?? 0;
  if (lacking.length) say('ask', 'ckDocs', { names: documentsText({ documents: lacking }) });
  if (named.length && !attached) say('ask', 'ckNoFiles');
  const months = form.elements.warrantyMonths?.value, pay = form.elements.paymentTerms?.value;
  if (r.warrantyMonths && months !== undefined) {
    if (!/^\d+$/.test(months)) say('ask', 'ckWarranty', { asked: warrantyText(r) }); else if (Number(months) < r.warrantyMonths) say('no', 'ckWarrantyLess', { asked: warrantyText(r), got: warrantyText({ warrantyMonths: Number(months) }) });
  }
  if (r.paymentTerms && r.paymentTerms !== 'any' && pay !== undefined && pay !== r.paymentTerms) say('ask', 'ckPay', { asked: paymentText({ paymentTerms: r.paymentTerms }) });
  if (form.leadDays.value !== '' && r.neededBy && aktobeToday(Number(form.leadDays.value)) > r.neededBy) say('no', 'ckLate', { date: dateText(r.neededBy) });
  if (r.supplierNeeds) say('ask', 'ckNeeds');
  return { out: out.sort((a, b) => ['no', 'ask'].indexOf(a[0]) - ['no', 'ask'].indexOf(b[0])), same, questions };
}
export function checkPanel(r, lines, form, files) {
  const sum = h('p', { role: 'status' }), list = h('ul', { class: 'plain check-list' }), ask = h('div');
  const draw = () => {
    const { out, same, questions } = findings(r, lines, form, files), n = (kind) => out.filter(([x]) => x === kind).length;
    const text = t('ckSum', { ok: same, ask: n('ask'), no: n('no') });
    if (sum.textContent !== text) sum.textContent = text;
    list.replaceChildren(...out.slice(0, 40).map(([kind, words]) => h('li', null, fitMark(kind, words))));
    ask.replaceChildren(questions.length ? button(t('ckAsk'), { class: 'btn btn-secondary', onclick: () => {
      const to = document.querySelector('#main textarea[name="question"]');
      if (!to) return;
      to.value = questions.join('\n').slice(0, 1000);
      to.focus();
      to.scrollIntoView({ block: 'center' });
    } }) : '');
  };
  return { node: h('section', { class: 'offer-check', 'aria-labelledby': 'offer-check-h', 'data-check': '' }, h('h3', { id: 'offer-check-h' }, t('ckTitle')), sum, list, ask, h('p', { class: 'hint' }, t('ckHint'))), draw };
}

// ---------- Versions ----------
function changesOf(now, was) {
  if (!was) return [t('vhFirst')];
  const out = [], row = (name, a, b) => { if (a !== b) out.push(`${name}: ${a} → ${b}`); }, day = (n) => t('leadDaysShort', { n });
  row(t('total'), money(was.totalMinor), money(now.totalMinor));
  row(t('leadDays'), day(was.leadDays), day(now.leadDays));
  row(t('deliveryCost'), money(was.deliveryCostMinor), money(now.deliveryCostMinor));
  row(t('validUntil'), dateText(was.validUntil), dateText(now.validUntil));
  row(t('vatIncluded'), t(was.vatIncluded ? 'yes' : 'no'), t(now.vatIncluded ? 'yes' : 'no'));
  row(t('tmPayment'), paymentText(was), paymentText(now));
  row(t('tmWarranty'), warrantyText(was), warrantyText(now));
  row(t('tmDocuments'), documentsText(was), documentsText(now));
  row(t('gaFiles'), String(was.files?.length ?? 0), String(now.files?.length ?? 0));
  row(t('comment'), was.comment || '-', now.comment || '-');
  const old = new Map(was.items.map((x) => [x.lineNo, x])), said = (x) => (!x || x.availability === 'unavailable' ? t('av_unavailable') : [`${money(x.unitPriceMinor)} × ${x.qty}`, x.analog ? t('analog') : null, ...Object.values(x.goods ?? {}), x.deviation].filter(Boolean).join(', '));
  for (const x of now.items) row(`${t('lineNoCol')} ${x.lineNo}`, said(old.get(x.lineNo)), said(x));
  return out.length ? out : [t('vhSame')];
}
/** Every version stays as it was sent; what differs from the one before is said in words. */
export function versionsPanel(id, offer) {
  const inside = h('div'), node = h('details', { class: 'versions', 'data-versions': '' }, h('summary', null, t('vhTitle', { n: offer.version })), inside);
  let asked = false;
  node.addEventListener('toggle', async () => {
    if (asked || !node.open) return;
    asked = true;
    try {
      const { items } = await api('GET', `${base()}/feed/${id}/offer/versions`);
      inside.replaceChildren(h('ol', { class: 'plain' }, items.map((x, i) => h('li', null, h('p', null, h('b', null, t('vhNo', { n: x.version })), h('span', { class: 'hint' }, ` ${dateTimeText(x.submittedAt)} · ${t('vhRevision', { n: x.requestRevision })}`)), h('ul', null, changesOf(x, items[i + 1]).map((text) => h('li', null, text)))))));
    } catch (error) { asked = false; inside.replaceChildren(h('p', { class: 'error-text', role: 'alert' }, errorText(error)), button(t('uiAgain'), { class: 'btn btn-secondary', onclick: () => { node.open = false; node.open = true; } })); }
  });
  return node;
}
