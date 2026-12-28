// TAP-130: the counting of a purchase decision on its own - no database, no server. The control figures are the ones of
// docs/klick-v1/KLICK_2.md, section 8; the best way is compared with a plain search over every assignment.
import assert from 'node:assert/strict';

const { decide, lineTotal } = await import(process.env.SMPL_DECIDE ?? '../dist/rfq/decide.js');
let passed = 0;
const check = (name, body) => { body(); passed += 1; console.log('PASS ' + name); };
const LINES = [['Кабель', 500, 'm'], ['Автомат', 40, 'pcs'], ['Светильник', 24, 'pcs'], ['Кабель-канал', 100, 'm'], ['Коробка', 60, 'pcs'], ['Гофра', 300, 'm']];
const SUPPLIERS = [[[438, 1390, 9700, 590, 360, 118], 0, 3, 'postpay', true], [[452, 1280, 8900, null, 395, 125], 8000, 2, 'prepay', true], [[429, null, 9950, 540, 310, 98], 12000, 5, 'on_delivery', true], [[470, 1420, 9400, 620, 370, 115], 5000, 1, 'prepay', false]];
function table(lines, suppliers, request = {}) {
  return { request: { id: 'x', publicNo: 'OM-2026-000001', title: 'Пример', status: 'open', revision: 1, vatRequired: false, deliveryMode: 'any', partialAllowed: true, ...request },
    lines: lines.map(([name, qty, unit], i) => ({ lineNo: i + 1, name, brand: null, model: null, unit, qty: String(qty), offers: suppliers.map(([prices, , , , , more = {}], s) => ({ supplierNo: s + 1, availability: prices[i] === null ? 'unavailable' : 'in_stock', unitPriceMinor: prices[i] === null ? null : String(prices[i] * 100), qty: String(qty), analog: false, analogNote: null, short: false, expired: false, ...more.cells?.[i] })) })),
    offers: suppliers.map(([prices, delivery, leadDays, paymentTerms, supplierVerified, more = {}], s) => ({ supplierNo: s + 1, supplierVerified, version: 1, comparable: true, outdated: false, status: 'active', offeredLines: prices.filter((p) => p !== null).length, deliveryMode: 'delivery', deliveryCostMinor: String(delivery * 100), vatIncluded: true, leadDays, validUntil: '2030-01-01T00:00:00Z', paymentTerms, prepayPercent: null, paymentDays: null, ...more.offer })) };
}
const RULES = { verified: false, noPrepay: false, pickup: false, maxDays: 5, analogs: [] };
const sums = (x) => ['cheapest', 'single', 'fastest'].map((k) => x.options[k] && Number(x.options[k].totalMinor) / 100);

check('the control figures: the best way, one supplier, the fastest; without a prepayment; a day is not enough for everybody', () => {
  const x = decide(table(LINES, SUPPLIERS), RULES);
  assert.deepEqual(sums(x), [601300, 623400, 641100]);
  assert.deepEqual(x.options.cheapest.suppliers.map((s) => [s.supplierNo, s.lines.map((y) => y.lineNo), s.totalMinor]), [[2, [2, 3], '27280000'], [3, [1, 4, 5, 6], '32850000']]);
  assert.deepEqual([x.options.cheapest.leadDays, x.options.cheapest.deliveryMinor, x.options.cheapest.risks], [5, '2000000', ['prepay', 'many', 'part']]);
  assert.deepEqual(sums(decide(table(LINES, SUPPLIERS), { ...RULES, noPrepay: true })), [616900, 623400, 623400]);
  const strict = decide(table(LINES, SUPPLIERS), { ...RULES, noPrepay: true, maxDays: 1 });
  assert.deepEqual([sums(strict), strict.missing, strict.relax], [[null, null, null], [1, 2, 3, 4, 5, 6], ['noPrepay', 'maxDays']]);
});
check('what cannot be compared does not count: a short quantity, an expired or outdated answer, terms not named, a pickup', () => {
  const one = (more, rules = {}) => decide(table([['Кабель', 10, 'm']], [[[100], 0, 1, 'postpay', true, more], [[200], 0, 1, 'postpay', true]]), { ...RULES, ...rules });
  assert.deepEqual(sums(one({}))[0], 1000);
  assert.deepEqual(sums(one({ cells: [{ short: true }] }))[0], 2000);
  for (const [offer, reason, rules] of [[{ comparable: false, outdated: true }, 'outdated'], [{ comparable: false }, 'expired'], [{ paymentTerms: null }, 'payment_unknown', { noPrepay: true }], [{ deliveryMode: 'pickup' }, 'pickup'], [{ leadDays: 6 }, 'late'], [{ supplierVerified: false }, 'unverified', { verified: true }]]) {
    const x = one({ offer }, rules);
    assert.deepEqual([sums(x)[0], x.excluded], [2000, [{ supplierNo: 1, reason }]], reason);
  }
  assert.equal(sums(one({ offer: { deliveryMode: 'pickup' } }, { pickup: true }))[0], 1000);
});
check('an equivalent counts only after it is accepted; a request for one supplier is never split', () => {
  const x = table([['Кабель', 10, 'm']], [[[100], 0, 1, 'postpay', true, { cells: [{ analog: true, analogNote: 'Другой' }] }], [[200], 0, 1, 'postpay', true]]);
  const before = decide(x, RULES), after = decide(x, { ...RULES, analogs: ['1:1'] });
  assert.deepEqual([sums(before)[0], before.analogs[0].accepted, sums(after)[0], after.options.cheapest.risks], [2000, false, 1000, ['analog']]);
  assert.deepEqual(decide(table([['Кабель', 10, 'm']], [[[100], 0, 1, 'postpay', true, { cells: [{ analog: true }] }]]), RULES).relax, ['analogs']);
  assert.deepEqual(sums(decide(table(LINES, SUPPLIERS, { partialAllowed: false }), RULES)), [623400, 623400, 641100]);
});
check('rounding is the one of the database; many answers are counted in time and the limit is named', () => {
  assert.deepEqual([lineTotal('12345', '1.5'), lineTotal('1', '0.5'), lineTotal('1', '0.499'), lineTotal('999999999999', '1000')], [18518n, 1n, 0n, 999999999999000n]);
  const many = Array.from({ length: 20 }, (_, s) => [Array.from({ length: 50 }, (_, i) => 100 + ((s * 7 + i * 13) % 50)), s * 10, 1 + (s % 5), 'postpay', true]);
  const at = Date.now(), x = decide(table(Array.from({ length: 50 }, (_, i) => ['Позиция ' + i, 3, 'pcs']), many), RULES);
  assert.deepEqual([x.considered, x.limited, x.options.cheapest !== null], [12, 8, true]);
  assert.ok(Date.now() - at < 3000, `${Date.now() - at} ms`);
});
check('no other way is cheaper: 300 invented purchases against a search over every assignment', () => {
  let seed = 7;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let k = 0; k < 300; k += 1) {
    const lines = Array.from({ length: 1 + random(4) }, (_, i) => ['Л' + i, 1 + random(20), 'pcs']), who = Array.from({ length: 1 + random(4) }, () => [lines.map(() => (random(5) ? 10 + random(200) : null)), random(2) * random(900), 1 + random(9), 'postpay', true]);
    let low = null, fast = null;
    const walk = (i, used, sum) => {
      if (i === lines.length) { const total = sum + [...used].reduce((a, s) => a + who[s][1], 0), days = Math.max(...[...used].map((s) => who[s][2])); if (low === null || total < low) low = total; if (fast === null || days < fast) fast = days; return; }
      who.forEach(([prices], s) => { if (prices[i] !== null) walk(i + 1, new Set([...used, s]), sum + prices[i] * lines[i][1]); });
    };
    walk(0, new Set(), 0);
    const x = decide(table(lines, who), { ...RULES, maxDays: null });
    assert.deepEqual([sums(x)[0], x.options.fastest?.leadDays ?? null], [low, fast], `purchase ${k}`);
  }
});
check('TAP-143 the fewest suppliers and the best payment terms; terms nobody has named are taken for a full prepayment', () => {
  const x = decide(table(LINES, SUPPLIERS), RULES);
  assert.deepEqual([x.options.fewest.suppliers.length, x.options.fewest.totalMinor, x.options.single.totalMinor], [1, '62340000', '62340000']);
  assert.deepEqual([x.options.terms.upfrontMinor, x.options.terms.suppliers.map((s) => s.supplierNo), x.options.terms.totalMinor], ['0', [1, 3], '61690000'], 'nothing before the goods, and of such ways the cheapest');
  const pay = (paymentTerms, more = {}) => [[100], 0, 1, paymentTerms, true, { offer: { paymentTerms, ...more } }];
  const best = (...who) => decide(table([['Кабель', 10, 'm']], who), RULES).options.terms;
  assert.equal(best(pay('partial', { prepayPercent: 30 }), pay('prepay')).upfrontMinor, '30000');
  assert.equal(best(pay(null), pay('partial', { prepayPercent: 90 })).suppliers[0].supplierNo, 2);
  assert.equal(best(pay('postpay', { paymentDays: 10 }), pay('postpay', { paymentDays: 45 })).suppliers[0].supplierNo, 2, 'the longer deferral');
});
check('TAP-143 warranty and documents: what is not stated is not fulfilled; the rule in the way is named', () => {
  const x = table([['Кабель', 10, 'm']], [[[100], 0, 1, 'postpay', true, { offer: { warrantyMonths: null, documents: null } }], [[200], 0, 1, 'postpay', true, { offer: { warrantyMonths: 12, documents: 'паспорт' } }]]);
  const w = decide(x, { ...RULES, minWarranty: 12 }), d = decide(x, { ...RULES, documents: true });
  assert.deepEqual([sums(w)[0], w.excluded, sums(d)[0], d.excluded], [2000, [{ supplierNo: 1, reason: 'warranty' }], 2000, [{ supplierNo: 1, reason: 'documents' }]]);
  const none = decide(x, { ...RULES, minWarranty: 24 });
  assert.deepEqual([none.options.cheapest, none.relax], [null, ['minWarranty']]);
});
check('TAP-143 the cost of taking in deliveries, the least sum and a discount change the way; then it is called approximate', () => {
  const x = table(LINES, SUPPLIERS), plain = decide(x, RULES), taking = decide(x, { ...RULES, receivingMinor: '3000000' });
  assert.deepEqual([plain.approx, plain.options.cheapest.suppliers.length, taking.options.cheapest.suppliers.length], [false, 2, 1], 'two deliveries are not worth it any more');
  assert.deepEqual([taking.options.cheapest.totalMinor, taking.options.cheapest.receivingMinor], ['65340000', '3000000']);
  const least = decide(x, { ...RULES, extras: [{ supplierNo: 2, minMinor: '100000000', fromMinor: null, percent: null }] });
  assert.ok(!least.options.cheapest.suppliers.some((s) => s.supplierNo === 2) && least.approx);
  const cut = decide(x, { ...RULES, extras: [{ supplierNo: 1, minMinor: null, fromMinor: '60000000', percent: 10 }] }).options;
  assert.deepEqual([cut.cheapest.totalMinor, cut.cheapest.discountMinor, cut.cheapest.suppliers[0].totalMinor], ['56106000', '6234000', '56106000']);
  const tooMuch = decide(table([['Кабель', 10, 'm']], [[[100], 0, 1, 'postpay', true]]), { ...RULES, extras: [{ supplierNo: 1, minMinor: '100001', fromMinor: null, percent: null }] });
  assert.deepEqual([tooMuch.options.cheapest, tooMuch.relax], [null, ['extras']]);
});
check('TAP-150 the weighed way: only when weights are set, the same as a plain count by hand, equal weights of one thing give its best way', () => {
  const x = table(LINES, SUPPLIERS), W = (price, time, payment, suppliers) => decide(x, { ...RULES, weights: { price, time, payment, suppliers } }).options;
  assert.equal(decide(x, RULES).options.balanced, null);
  assert.equal(W(1, 0, 0, 0).balanced.totalMinor, W(1, 0, 0, 0).cheapest.totalMinor);
  assert.equal(W(0, 1, 0, 0).balanced.totalMinor, W(0, 1, 0, 0).fastest.totalMinor);
  assert.equal(W(0, 0, 0, 2).balanced.suppliers.length, 1);
  assert.equal(W(0, 0, 3, 0).balanced.upfrontMinor, W(0, 0, 3, 0).terms.upfrontMinor);
  const all = W(1, 1, 1, 1), p = all.balanced.points;
  assert.deepEqual(JSON.stringify(all), JSON.stringify(W(1, 1, 1, 1)), 'the same input gives the same answer');
  for (const kind of ['cheapest', 'single', 'fastest', 'fewest', 'terms']) {
    const shown = ['cheapest', 'single', 'fastest', 'fewest', 'terms'].map((k) => all[k]), of = [(o) => Number(o.totalMinor), (o) => o.leadDays, (o) => Number(o.upfrontMinor), (o) => o.suppliers.length];
    const far = (o) => of.reduce((a, f) => { const v = shown.map(f), low = Math.min(...v), high = Math.max(...v); return a + (high === low ? (f(o) > low ? 1 : 0) : (f(o) - low) / (high - low)); }, 0);
    assert.ok(far(all.balanced) <= far(all[kind]) + 1e-5, kind);
  }
  assert.ok(Object.values(p).every((n) => Number.isInteger(n) && n >= 0));
  assert.deepEqual([all.cheapest.pros, all.single.pros], [['low', 'checked'], ['one', 'after', 'checked']]);
});
console.log(`purchase-decide: ${passed} checks passed`);
