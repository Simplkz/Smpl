// TAP-176: every offered line in one table - sorted, searched, filtered, with columns to choose and to widen, lines to mark and to unfold.
// It shows only what the offers say. Three things are never mixed: whether the goods fit, where the price comes from, whether it still holds.
import { base, dateText, dateTimeText, money, unitName } from './app.js';
import { button, dataTable, emptyBox, fitMark, h, sourceView, t } from './ui.js';
import { paymentText, warrantyText } from './deals.js';
import { fileList } from './requirements.js';
import { answerTo, pointState, specPoints } from './specs.js';


export const FITS = { fits: 'ok', ask: 'ask', differs: 'no', asked: 'none', unknown: 'none', absent: 'none' };
/**
 * Whether the offered goods fit, by the answers of the supplier. Only an equivalent with every mandatory point answered "matches"
 * fits; the goods "as asked" are the supplier's word, nobody confirmed it, so they get no green mark.
 */
export function fitOf(mine, item) {
  if (!mine || mine.availability === 'unavailable') return 'absent';
  if (!mine.analog) return mine.deviation ? 'ask' : 'asked'; // a difference the supplier named itself is a question, not a match
  const all = specPoints(item?.specs), of = (list) => list.map((x) => pointState(x.asked, answerTo(mine.analogParams, x.asked))), must = of(all.filter((x) => !x.wish && !x.ask)), open = of(all.filter((x) => x.ask)).some((x) => x !== 'meets');
  if (!must.length) return open ? 'ask' : 'unknown';
  return must.includes('differs') ? 'differs' : must.every((x) => x === 'meets') && !open ? 'fits' : 'ask';
}
/** What exactly is offered, in the supplier's words. */
export const offeredGoods = (x) => [x.goods?.maker, x.goods?.model, x.goods?.article].filter(Boolean).join(', ');
export const offeredNotes = (x) => [offeredGoods(x) ? h('div', { class: 'hint' }, `${t('dkOffered')}: ${offeredGoods(x)}`) : null, x.deviation ? h('div', { class: 'hint' }, `${t('dkDeviation')}: ${x.deviation}`) : null];
/** Whether the price can be relied on today. */
export const priceState = (o) => (o.outdated ? 'old' : o.status === 'expired' || new Date(o.validUntil) <= new Date() ? 'over' : 'valid');
/** Why the calculation does not take this price; null when it does. The server has the same rule (rfq/decide.ts): an equivalent waits for the buyer. */
export const leftOut = (mine, o, item) => (mine.availability === 'unavailable' ? 'absent' : mine.short ? 'short' : mine.unitPriceMinor === null ? 'absent' : priceState(o) !== 'valid' ? priceState(o) : item && fitOf(mine, item) === 'differs' ? 'unfit' : mine.analog ? 'analog' : null);
const HOLDS = { old: 'ask', over: 'no', valid: 'ok' };

/** The offered lines of a request. toCard(o): opens the whole offer; exportRows(rows): the marked lines as a file. */
export function offerLines(r, offers, lines, { toCard, exportRows }) {
  const rows = [];
  for (const [lineNo, line] of lines) for (const o of offers) {
    const mine = (line.offers ?? []).find((x) => x.supplierNo === o.supplierNo);
    if (!mine) continue;
    const item = r.items?.find((x) => x.lineNo === lineNo) ?? line, out = leftOut(mine, o, item);
    rows.push({ id: `${lineNo}-${o.supplierNo}`, lineNo, line, o, mine, item, out, fit: fitOf(mine, item), holds: priceState(o), name: `${t('supplierN', { n: o.supplierNo })}, ${lineNo}. ${line.name}` });
  }
  const minor = (value) => (value === null || value === undefined ? null : BigInt(value)), plain = (text) => ({ node: text, text, sort: text });
  const fit = (x) => t(`cpFit_${x.fit}`), vat = (x) => t(x.o.vatIncluded ? 'cpVat' : 'cpNoVat'), way = (x) => (x.o.deliveryMode === 'pickup' ? t('odPickup') : money(x.o.deliveryCostMinor));
  const holds = (x) => t(`av_${x.mine.availability}`), term = (x) => (x.o.warrantyMonths === null || x.o.warrantyMonths === undefined ? t('eq_unknown') : warrantyText(x.o));
  /** What can go wrong with this price: what the offer says and what it does not. Unknown is only a question. */
  const risks = (x) => [!x.o.supplierVerified && 'unverified', x.mine.availability === 'to_order' && 'to_order', !x.o.vatIncluded && 'no_vat', x.o.deliveryMode === 'pickup' && 'pickup', x.o.paymentTerms === 'prepay' || Number(x.o.prepayPercent) > 0 ? 'prepay' : !x.o.paymentTerms && 'payment_unknown', (x.o.warrantyMonths === null || x.o.warrantyMonths === undefined) && 'warranty_unknown'].filter(Boolean);
  // The supplier's own word first; the goods "as asked" carry the name from the request, an equivalent without a name has none.
  const named = (x, own, asked) => x.mine.goods?.[own] ?? (x.mine.analog ? '-' : x.item[asked] ?? '-');
  const maker = rows.some((x) => x.item.brand || x.mine.goods?.maker), model = rows.some((x) => x.item.model || x.mine.goods?.model);
  const columns = [
    { key: 'supplier', title: t('supplierCol'), width: 150, fixed: true, ...plain((x) => t('supplierN', { n: x.o.supplierNo })), sort: (x) => x.o.supplierNo },
    { key: 'item', title: t('itemName'), width: 230, node: (x) => [`${x.lineNo}. ${x.line.name}`, x.mine.analog ? h('div', { class: 'hint' }, x.mine.analogNote ? `${t('analog')}: ${x.mine.analogNote}` : t('analog')) : null, offeredNotes(x.mine)], text: (x) => `${x.line.name} ${x.mine.analogNote ?? ''} ${offeredGoods(x.mine)}`, sort: (x) => x.lineNo },
    maker && { key: 'brand', title: t('cpBrand'), width: 130, ...plain((x) => named(x, 'maker', 'brand')) }, model && { key: 'model', title: t('cpModel'), width: 130, ...plain((x) => named(x, 'model', 'model')) },
    { key: 'price', title: t('unitPrice'), width: 130, num: true, node: (x) => h('span', { class: x.mine.best && x.holds === 'valid' ? 'is-best' : null }, money(x.mine.unitPriceMinor), x.mine.best && x.holds === 'valid' ? h('span', { class: 'sr-only' }, ` (${t('bestPrice')})`) : null), text: (x) => money(x.mine.unitPriceMinor), sort: (x) => minor(x.mine.unitPriceMinor) },
    { key: 'qty', title: t('qty'), width: 110, num: true, ...plain((x) => (x.mine.qty ? `${x.mine.qty} ${unitName(x.line.unit)}` : '-')), sort: (x) => (x.mine.qty ? Number(x.mine.qty) : null) },
    { key: 'sum', title: t('lineTotal'), width: 130, num: true, ...plain((x) => money(x.mine.lineTotalMinor)), sort: (x) => minor(x.mine.lineTotalMinor) },
    { key: 'fit', title: t('cpFit'), width: 180, node: (x) => fitMark(FITS[x.fit], fit(x)), text: fit, sort: (x) => Object.keys(FITS).indexOf(x.fit) },
    { key: 'lead', title: t('leadDays'), width: 120, num: true, ...plain((x) => t('leadDaysShort', { n: x.o.leadDays })), sort: (x) => x.o.leadDays },
    { key: 'stock', title: t('availability'), width: 130, ...plain(holds) },
    { key: 'delivery', title: t('cpDelivery'), width: 140, num: true, ...plain(way), sort: (x) => (x.o.deliveryMode === 'pickup' ? -1n : minor(x.o.deliveryCostMinor)) },
    { key: 'vat', title: t('cpVatCol'), width: 110, ...plain(vat) },
    { key: 'pay', title: t('tmPayment'), width: 160, ...plain((x) => paymentText(x.o)) },
    { key: 'warranty', title: t('dcWarranty'), width: 130, ...plain(term), sort: (x) => x.o.warrantyMonths ?? null },
    { key: 'risks', title: t('dcRisks'), width: 230, ...plain((x) => risks(x).map((code) => t(`dcNote_${code}`)).join(', ') || '-'), sort: (x) => risks(x).length },
    { key: 'source', title: t('cpSource'), width: 170, ...plain(() => t('cpSourceOffer')) },
    { key: 'date', title: t('cpHolds'), width: 200, node: (x) => [fitMark(HOLDS[x.holds], t(`cpHolds_${x.holds}`)), h('div', { class: 'hint' }, `${t('cpGiven')}: ${dateText(x.o.submittedAt)}`)], text: (x) => `${t(`cpHolds_${x.holds}`)} ${dateText(x.o.submittedAt)}`, sort: (x) => new Date(x.o.submittedAt).getTime() },
  ].filter(Boolean).map((x) => ({ off: ['source'].includes(x.key), ...x }));
  const more = (x) => {
    const points = specPoints(x.item.specs), rowOf = (p) => { const answer = answerTo(x.mine.analogParams, p.asked), is = pointState(p.asked, answer); return h('tr', null, h('th', { scope: 'row', 'data-label': t('cpAsked') }, p.name), h('td', { 'data-label': t('cpGot') }, x.mine.analog ? answer?.value ?? t(is === 'meets' ? 'eq_meets' : 'eq_unknown') : t('cpAsAsked')),
      h('td', { 'data-label': t('cpFit') }, h('div', null, x.mine.analog ? fitMark({ meets: 'ok', differs: 'no', check: 'ask', unknown: p.wish ? 'none' : 'ask' }[is], t(is === 'unknown' && !p.wish ? 'eq_unconfirmed' : `eq_${is}`)) : fitMark('none', t('cpFit_asked'))))); };
    return h('div', { class: 'dt-detail' },
      points.length ? h('table', { class: 'stack' }, h('thead', null, h('tr', null, ['cpAsked', 'cpGot', 'cpFit'].map((key) => h('th', { scope: 'col' }, t(key))))), h('tbody', null, points.map(rowOf))) : emptyBox(t('cpNoPoints')),
      sourceView({ note: t('cpWord'), rows: [[t('cpSource'), `${t('cpSourceOffer')}, ${t('cpVersion', { n: x.o.version })}`], [t('cpGiven'), dateTimeText(x.o.submittedAt)], [t('validUntil'), dateTimeText(x.o.validUntil)],
        [t('eqDocument'), x.mine.analogDocument ?? t('eq_unknown')], [t('dkOffered'), offeredGoods(x.mine) || t('eq_unknown')], [t('dkDeviation'), x.mine.deviation ?? t('dkNoDeviation')], x.o.files?.length ? [t('gaFiles'), fileList(x.o.files, `${base()}/requests/${r.id}/offer-files`)] : null, [t('supplierCol'), t(x.o.supplierVerified ? 'verified' : 'dcNotVerified')], x.out && [t('cpOut'), t(`cpOut_${x.out}`)]] },
      button(t('cpWhole'), { class: 'btn btn-secondary', onclick: () => toCard(x.o) })));
  };
  return dataTable(columns, rows, { name: t('cpLines'), memory: 'klick-columns', group: (x) => [x.lineNo, `${x.lineNo}. ${x.line.name}`], filterName: t('cpShow'), more, exportRows, filters: [...Object.keys(FITS).filter((key) => rows.some((x) => x.fit === key)).map((key) => [key, t(`cpFit_${key}`), (x) => x.fit === key]), ['count', t('cpCounted'), (x) => !x.out], ...(rows.some((x) => x.out) ? [['out', t('cpNotCounted'), (x) => Boolean(x.out)]] : [])] });
}
