// TAP-106: warranty and payment terms of an offer, a supplier's refusal with a reason, the outcome from both sides.
// Payment terms are only words to compare: Klick takes no money between the sides.
import { act, api, base, can, route, setFlash, state, submitting } from './app.js';
import { badge, button, check, field, h, input, noteBox, select, showErrors, t } from './ui.js';

const REASONS = ['no_goods', 'quantity', 'deadline', 'place', 'payment', 'other'];
const PAYMENTS = ['prepay', 'partial', 'on_delivery', 'postpay'];
const MONTHS = [0, 1, 3, 6, 12, 18, 24, 36, 60];
const RETURNS = [0, 7, 14, 30];
const DOCUMENTS = ['certificate', 'passport', 'manual', 'test_report', 'warranty_card'];
const NONE = 'none'; // "not stated" is an answer of its own: it is shown, never guessed

// ---------- Terms of an offer ----------
export const warrantyText = (o) => (o.warrantyMonths == null ? t('tmUnknown') : o.warrantyMonths ? t('tmMonths', { n: o.warrantyMonths }) : t('tmNoWarranty'));
export const paymentText = (o) => (!o.paymentTerms ? t('tmUnknown') : t(`tmPay_${o.paymentTerms}`)
  + (o.prepayPercent ? ` ${o.prepayPercent}%` : o.paymentDays ? ` ${t('leadDaysShort', { n: o.paymentDays })}` : ''));
// TAP-114: what comes with the goods. Not named is said so; the documents are the supplier's words, nobody has checked them.
export const kitText = (o) => o.kit ?? t('tmUnknown');
export const returnText = (o) => (o.returnDays == null ? t('tmUnknown') : o.returnDays ? t('leadDaysShort', { n: o.returnDays }) : t('tmNoReturn'));
export const documentsText = (o) => (o.documents?.length ? o.documents.map((x) => t(`tmDoc_${x}`)).join(', ') : t('tmUnknown'));
export const COMPLETENESS = [['tmKit', kitText], ['tmReturn', returnText], ['tmDocuments', documentsText]];
export const isComplete = (o) => o.kit != null || o.returnDays != null || Boolean(o.documents?.length);
const asked = (code) => t({ prepay: 'ptPrepay', postpay: 'ptPostpay', on_delivery: 'ptOnDelivery' }[code]);
/** Facts for a card. With the request: the buyer named one way and the offer another - said plainly, nothing is advised. */
export function termFacts(o, r) {
  if (!state.deals) return null;
  const differs = r?.paymentTerms && r.paymentTerms !== 'any' && o.paymentTerms && o.paymentTerms !== r.paymentTerms;
  return [h('dt', null, t('tmPayment')), h('dd', null, paymentText(o), differs ? h('div', { class: 'hint' }, t('tmAsked', { way: asked(r.paymentTerms) })) : null),
    h('dt', null, t('tmWarranty')), h('dd', null, warrantyText(o)),
    COMPLETENESS.map(([key, text]) => [h('dt', null, t(key)), h('dd', null, text(o))])];
}
/**
 * The two choices of the offer form with what depends on them. `typed`: chosen for a revision that has changed since -
 * such a choice is not carried over but asked for again (`again`), so that it is not lost without a word.
 */
export function termFields(r, start, typed, again) {
  if (!state.deals) return null;
  const pick = (label, name, options, value, was, hint) => {
    const redo = was && was !== NONE;
    const control = select(name, [[NONE, t('tmUnknown')], ...options], redo ? '' : value, { placeholder: redo ? t('refillChoose') : null });
    return redo ? again(label, control, t('secTerms')) : field(label, control, { hint });
  };
  const months = [...new Set([...MONTHS, start?.warrantyMonths ?? 0])].sort((a, b) => a - b);
  const payment = pick(t('tmPayment'), 'paymentTerms', PAYMENTS.map((x) => [x, t(`tmPay_${x}`)]), start?.paymentTerms ?? NONE, typed?.paymentTerms,
    r.paymentTerms && r.paymentTerms !== 'any' ? t('tmBuyerAsks', { way: asked(r.paymentTerms) }) : null);
  const warranty = pick(t('tmWarranty'), 'warrantyMonths', months.map((n) => [String(n), warrantyText({ warrantyMonths: n })]), String(start?.warrantyMonths ?? NONE), typed?.warrantyMonths);
  const percent = field(t('tmPercent'), input('prepayPercent', 'number', start?.prepayPercent ?? '', { min: 1, max: 99, inputmode: 'numeric' }));
  const days = field(t('tmDays'), input('paymentDays', 'number', start?.paymentDays ?? '', { min: 1, max: 180, inputmode: 'numeric' }), { optional: true });
  // Contents and documents may be left out, so after a change they are not asked for again but shown as they were.
  const before = (text) => (text ? t('tmBefore', { text }) : null);
  const backDays = [...new Set([...RETURNS, start?.returnDays ?? 0])].sort((a, b) => a - b);
  const back = pick(t('tmReturn'), 'returnDays', backDays.map((n) => [String(n), returnText({ returnDays: n })]), String(start?.returnDays ?? NONE), typed?.returnDays, t('tmReturnHint'));
  const kit = field(t('tmKit'), input('kit', 'text', start?.kit, { maxlength: 300 }), { optional: true, hint: before(typed?.kit) ?? t('tmKitHint') });
  const papers = h('fieldset', null, h('legend', null, t('tmDocuments')), typed?.documents?.length ? h('p', { class: 'hint' }, before(documentsText(typed))) : null,
    DOCUMENTS.map((x) => check(t(`tmDoc_${x}`), h('input', { name: 'documents', value: x, checked: Boolean(start?.documents?.includes(x)) }))));
  const more = h('details', { class: 'more-fields', open: isComplete(start ?? {}) || Boolean(typed && (typed.kit || typed.documents.length || typed.returnDays !== NONE)) },
    h('summary', null, h('span', null, t('tmMore'), h('span', { class: 'hint' }, t('tmMoreHint')))), kit, back, papers);
  const backTo = back.querySelector('select'), kitNow = () => kit.querySelector('input').value.trim(), papersNow = () => [...papers.querySelectorAll('input:checked')].map((x) => x.value);
  const way = payment.querySelector('select'), months12 = warranty.querySelector('select');
  const sync = () => { percent.hidden = way.value !== 'partial'; days.hidden = way.value !== 'postpay'; };
  way.addEventListener('change', sync);
  sync();
  const number = (holder, label, high, needed, errors) => {
    const control = holder.querySelector('input'), value = control.value.trim();
    if (holder.hidden || (!value && !needed && !control.validity.badInput)) return null;
    if (/^\d{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= high) return Number(value);
    errors.push({ control, message: t('errField'), label });
    return null;
  };
  return {
    node: [h('div', { class: 'grid2' }, payment, warranty, percent, days), more],
    typed: () => ({ paymentTerms: way.value, warrantyMonths: months12.value, returnDays: backTo.value, kit: kitNow(), documents: papersNow() }),
    /** What goes to the server; mistakes are added to `errors`. */
    body(errors) {
      const prepayPercent = number(percent, t('tmPercent'), 99, true, errors), paymentDays = number(days, t('tmDays'), 180, false, errors);
      return { ...(way.value && way.value !== NONE ? { paymentTerms: way.value } : {}), ...(prepayPercent ? { prepayPercent } : {}), ...(paymentDays ? { paymentDays } : {}),
        ...(months12.value && months12.value !== NONE ? { warrantyMonths: Number(months12.value) } : {}),
        ...(kitNow() ? { kit: kitNow() } : {}), ...(backTo.value && backTo.value !== NONE ? { returnDays: Number(backTo.value) } : {}), ...(papersNow().length ? { documents: papersNow() } : {}) };
    },
  };
}

// ---------- A refusal ----------
export const declinedBadge = (r) => (state.deals && r.declined ? badge('', t('tmDeclined')) : null);
/** Instead of silence: one choice and nothing to write. It costs no answer of the free plan. */
export function declinePanel(id, r, offer) {
  if (!state.deals || offer?.status === 'active') return null;
  if (r.declined) {
    return noteBox({ kind: '', 'data-declined': r.declined }, h('p', null, `${t('tmDeclined')}: ${t(`tmWhy_${r.declined}`)}. ${t('tmDeclinedHint')}`),
      can('sell') ? h('div', { class: 'actions' }, button(t('tmUndo'), { class: 'btn btn-secondary', onclick: (event) => act(event.target, async () => {
        await api('DELETE', `${base()}/feed/${id}/decline`);
        setFlash(t('tmUndone'));
      }) })) : null);
  }
  if (!can('sell')) return null;
  const form = h('form', { novalidate: true }, h('p', { class: 'hint' }, t(state.invites && r.invited ? 'tmDeclineInvited' : 'tmDeclineLead')),
    field(t('tmWhy'), select('reason', REASONS.map((x) => [x, t(`tmWhy_${x}`)]), '', { placeholder: t('refillChoose') })),
    h('div', { class: 'actions' }, h('button', { type: 'submit', class: 'btn btn-secondary' }, t('tmDecline'))));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!form.reason.value) return showErrors(form, [{ name: 'reason', message: t('errRequired') }]);
    submitting(form, async () => {
      await api('PUT', `${base()}/feed/${id}/decline`, { reason: form.reason.value });
      setFlash(t('tmDeclineDone'));
      route();
    });
  });
  return h('details', { class: 'panel' }, h('summary', null, t('tmCannot')), form);
}
/** For the buyer: how many refused and why. Who it was is shown only in the list of own suppliers. */
export const declinesNote = (d) => (d?.total ? h('div', { class: 'panel', 'data-declines': d.total }, h('p', null, h('strong', null, t('tmRefusals', { n: d.total }))),
  h('ul', null, d.reasons.map((x) => h('li', null, `${t(`tmWhy_${x.reason}`)}: ${x.count}`)))) : null);

// ---------- The outcome ----------
const WORDS = { buyer: { purchased: 'outcomePurchased', not_purchased: 'outcomeNotPurchased' }, supplier: { purchased: 'tmSold', not_purchased: 'tmNotSold' } };
export const outcomeText = (side, value) => t(WORDS[side][value]);
export const resultText = (result) => (state.deals && result ? t(`tmResult_${result}`) : null);
/** What can be answered now: both answers at first; the other one while the sides do not agree. */
export const outcomeChoices = (mine, result) => (!mine ? ['purchased', 'not_purchased'] : state.deals && result === 'differs' ? [mine === 'purchased' ? 'not_purchased' : 'purchased'] : []);
/** The supplier's side after it was chosen; under a legal release the same is told on the card of the opened contacts. */
export async function dealPanel(id) {
  if (!state.deals) return null;
  const { deal } = await api('GET', `${base()}/feed/${id}/deal`);
  if (!deal) return null;
  const choices = can('sell') ? outcomeChoices(deal.mine, deal.result) : [];
  return h('section', { class: 'panel', 'aria-labelledby': 'deal-h' }, h('h2', { id: 'deal-h' }, t('outcomeTitle')),
    deal.mine ? h('p', null, `${t('tmYouSaid')}: ${outcomeText('supplier', deal.mine)}. ${resultText(deal.result)}`) : h('p', { class: 'hint' }, t('tmOutcomeLead')),
    deal.mine && choices.length ? h('p', { class: 'hint' }, t('tmFix')) : null,
    choices.length ? h('div', { class: 'actions' }, choices.map((outcome) => button(outcomeText('supplier', outcome), { class: 'btn btn-secondary', onclick: (event) => act(event.target, async () => {
      await api('POST', `${base()}/feed/${id}/deal`, { outcome });
      setFlash(t('outcomeSaved'));
    }) }))) : null);
}
