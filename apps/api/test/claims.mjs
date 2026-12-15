// End-to-end checks for M3: buyer claims, seller answers, escalation, moderator decisions, photos,
// reminders, the return remedy and the claim rate in the seller's reputation.
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { api, connect, createAccount, enableModerator, origin, orderSteps, publishedSeller, request, testIban } from './helpers.mjs';

const { fixture, runtime } = await connect();

try {
  await assert.rejects(runtime.query('SELECT * FROM order_claims'), { code: '42501' });
  await assert.rejects(runtime.query('SELECT * FROM order_claim_photos'), { code: '42501' });

  const accounts = [];
  for (const label of ['c-seller', 'c-staff', 'c-buyer', 'c-other', 'c-moderator']) accounts.push(await createAccount(label));
  const [seller, staff, buyer, other, moderator] = accounts;
  await enableModerator(fixture, moderator);
  const { company, path: companyPath, products: [product] } = await publishedSeller(fixture, seller, moderator, ['CLAIM-ONE']);
  await fixture.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')", [company.id, staff.userId]);
  await request('PUT', companyPath + '/bank-details', 200, {
    cookie: seller.cookie, body: { bankName: 'Тестовый банк', iban: testIban('9990000000000003'), bic: 'TSTAKZ22' },
  });
  const { placeOrder, patchOrder, payOrder } = orderSteps(companyPath, seller);
  const ship = (order) => patchOrder(order, { status: 'shipped', deliveryMethod: 'Курьер', trackingNumber: 'TRK-' + order.id.slice(0, 8) });
  const claimPath = (order) => '/v1/buyer/orders/' + order.id + '/claim';
  const readClaim = async (order, account = buyer) => (await request('GET', claimPath(order), 200, { cookie: account.cookie })).body;
  const open = (order, body, expected = 201, account = buyer) => request('POST', claimPath(order), expected, { cookie: account.cookie, body });
  const sellerClaims = async (account = seller, state = 'active') =>
    (await request('GET', companyPath + '/claims?state=' + state, 200, { cookie: account.cookie })).body;
  const respond = (claim, body, expected = 200, account = seller) =>
    request('PUT', companyPath + '/claims/' + claim.id + '/response', expected, { cookie: account.cookie, body });
  const decide = (claim, body, expected = 200, account = moderator) =>
    request('PATCH', '/v1/moderation/claims/' + claim.id, expected, { cookie: account.cookie, body });
  const queue = async (state = 'escalated') =>
    (await request('GET', '/v1/moderation/claims?state=' + state, 200, { cookie: moderator.cookie })).body.items;
  const notices = async (account, claim) => (await request('GET', '/v1/notifications', 200, { cookie: account.cookie })).body.items
    .filter((item) => item.claimId === claim.id).map((item) => item.kind).sort();
  const stock = async () => (await fixture.query('SELECT stock, reserved_stock FROM products WHERE id = $1', [product.id])).rows[0];
  const text = 'Пришёл товар другого цвета, чем на фотографии в карточке.';

  // Eligibility: only shipped orders (30 days) or paid orders past their shipping deadline ----------
  const first = await placeOrder(buyer, product.ref);
  assert.equal((await readClaim(first)).available, null);
  await open(first, { reason: 'not_received', text }, 409);
  const total = await payOrder(first);
  assert.equal((await readClaim(first)).available, null, 'the seller still has time to ship');
  await ship(first);
  const available = (await readClaim(first)).available;
  assert.deepEqual(available.reasons, ['not_received', 'not_as_described', 'damaged', 'incomplete']);
  assert.ok(Date.parse(available.until) > Date.now() + 29 * 86400_000);

  await request('POST', claimPath(first), 401, { body: { reason: 'damaged', text } });
  await open(first, { reason: 'damaged', text }, 404, other);
  await open(first, { reason: 'broken', text }, 400);
  await open(first, { reason: 'damaged', text: 'Сломан' }, 400);
  await open(first, { reason: 'damaged', text: 'я'.repeat(2001) }, 400);
  assert.match((await open(first, { reason: 'damaged', text: 'Позвоните мне: +7 701 123 45 67' }, 400)).body.message, /телефоны/);

  const { body: claim } = await open(first, { reason: 'not_as_described', text: '  ' + text + '  ' });
  assert.equal(claim.status, 'open');
  assert.equal(claim.text, text);
  assert.equal(claim.canEscalate, false);
  const { rows: [{ expected }] } = await fixture.query(
    'SELECT shipping_deadline(created_at, 2) AS expected FROM order_claims WHERE id = $1', [claim.id]);
  assert.equal(Date.parse(claim.respondBy), expected.getTime(), 'two working days to respond');
  await open(first, { reason: 'damaged', text }, 409);
  assert.equal((await readClaim(first)).available, null);
  assert.deepEqual(await notices(seller, claim), ['claim_opened']);
  assert.deepEqual(await notices(staff, claim), [], 'claims go to owners, who answer them');
  assert.deepEqual(await notices(buyer, claim), []);

  // Photos: up to three, re-encoded without metadata, visible to the parties only -------------------
  const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#a03020' } })
    .jpeg().withExif({ IFD0: { Copyright: 'buyer-home-location' } }).toBuffer();
  assert.ok(photo.includes('buyer-home-location'), 'the fixture carries metadata');
  const upload = async (bytes, expectedStatus, account = buyer, type = 'image/jpeg') => {
    const form = new FormData();
    form.append('photo', new Blob([bytes], { type }), 'photo.jpg');
    const response = await fetch(new URL(claimPath(first) + '/photos', api), {
      method: 'POST', body: form, headers: { Origin: origin, Cookie: account.cookie },
    });
    const payload = await response.json().catch(() => null);
    assert.equal(response.status, expectedStatus, JSON.stringify(payload));
    return payload;
  };
  await upload(Buffer.from('not an image'), 400);
  await upload(photo, 404, other);
  for (let index = 0; index < 3; index++) await upload(photo, 201);
  await upload(photo, 409);
  const { photos } = (await readClaim(first)).claim;
  assert.equal(photos.length, 3);
  const photoPath = '/v1/claims/' + claim.id + '/photos/' + photos[0];
  for (const account of [buyer, seller, staff]) {
    const response = await fetch(new URL(photoPath, api), { headers: { Cookie: account.cookie } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.includes('buyer-home-location'), false, 'metadata is removed');
  }
  assert.equal((await fetch(new URL(photoPath, api), { headers: { Cookie: other.cookie } })).status, 404);
  assert.equal((await fetch(new URL('/v1/moderation/claims/' + claim.id + '/photos/' + photos[0], api),
    { headers: { Cookie: moderator.cookie } })).status, 200);

  // Seller answer: owners decide, members see; a decline must be explained ---------------------------
  await request('POST', claimPath(first) + '/escalate', 409, { cookie: buyer.cookie, body: {} });
  const listed = await sellerClaims(staff);
  assert.equal(listed.awaitingResponse, 1);
  assert.equal(listed.items[0].order.items[0].sku, 'CLAIM-ONE');
  await request('GET', companyPath + '/claims?state=bogus', 400, { cookie: seller.cookie });
  await request('GET', companyPath + '/claims', 404, { cookie: other.cookie });
  await respond(claim, { offer: 'decline', text: 'Цвет совпадает' }, 403, staff);
  await respond(claim, { offer: 'refuse', text: 'Нет' }, 400);
  await respond(claim, { offer: 'decline' }, 400);
  await respond(claim, { offer: 'decline', text: 'Напишите в WhatsApp' }, 400);
  const { body: declined } = await respond(claim, { offer: 'decline', text: 'Цвет совпадает с описанием, фото сделано при другом свете.' });
  assert.equal(declined.status, 'responded');
  assert.equal(declined.canEscalate, true);
  await respond(claim, { offer: 'decline', text: 'Повторно' }, 409);
  assert.deepEqual(await notices(buyer, claim), ['claim_response']);

  // Escalation and the moderator's decision -------------------------------------------------------
  await request('POST', claimPath(first) + '/escalate', 400, { cookie: buyer.cookie, body: { note: 'я'.repeat(1001) } });
  const { body: escalated } = await request('POST', claimPath(first) + '/escalate', 200,
    { cookie: buyer.cookie, body: { note: 'Прошу сравнить с фото в карточке.' } });
  assert.equal(escalated.status, 'escalated');
  assert.equal(escalated.escalation.note, 'Прошу сравнить с фото в карточке.');
  await request('POST', claimPath(first) + '/escalate', 409, { cookie: buyer.cookie, body: {} });
  assert.deepEqual(await notices(seller, claim), ['claim_escalated', 'claim_opened']);

  await request('GET', '/v1/moderation/claims', 403, { cookie: other.cookie });
  await request('GET', '/v1/moderation/claims?state=bogus', 400, { cookie: moderator.cookie });
  const queued = (await queue()).find(({ id }) => id === claim.id);
  assert.equal(queued.order.trackingNumber, 'TRK-' + first.id.slice(0, 8));
  assert.equal(queued.seller.name.startsWith('Test Seller'), true);
  assert.equal(queued.photos.length, 3);
  await decide(claim, { decision: 'refund', reason: 'Проверка' }, 400);
  await decide(claim, { decision: 'buyer' }, 400);
  await decide(claim, { decision: 'buyer', reason: 'Проверка' }, 403, other);
  await fixture.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')", [company.id, moderator.userId]);
  await decide(claim, { decision: 'buyer', reason: 'Конфликт интересов' }, 403);
  await fixture.query('DELETE FROM company_members WHERE company_id = $1 AND user_id = $2', [company.id, moderator.userId]);
  const { body: decided } = await decide(claim, { decision: 'buyer', reason: 'Цвет на фото покупателя отличается от карточки.' });
  assert.equal(decided.outcome, 'buyer_favour');
  assert.equal(decided.decision.reason, 'Цвет на фото покупателя отличается от карточки.');
  assert.deepEqual(decided.remedy, { requiresGoods: true, goodsLost: false, status: 'requested', refundedAt: null });
  await decide(claim, { decision: 'seller', reason: 'Повторно' }, 409);
  await upload(photo, 409);
  await request('POST', claimPath(first) + '/withdraw', 409, { cookie: buyer.cookie, body: {} });
  assert.deepEqual(await notices(buyer, claim), ['claim_closed', 'claim_response']);
  assert.ok((await notices(seller, claim)).includes('claim_closed'));
  const { rows: audit } = await fixture.query(
    "SELECT action, outcome FROM moderator_audit WHERE actor_user_id = $1 AND action LIKE 'claim_%'", [moderator.userId]);
  assert.ok(audit.some(({ action, outcome }) => action === 'claim_queue' && outcome === 'succeeded'));
  assert.equal(audit.filter(({ action, outcome }) => action === 'claim_decision' && outcome === 'succeeded').length, 1);
  assert.ok(audit.some(({ action, outcome }) => action === 'claim_decision' && outcome === 'denied'));

  // The remedy runs through the return process: goods back, then the refund is recorded.
  await request('POST', first.path + '/return/receive', 200, { cookie: seller.cookie, body: {} });
  await request('POST', first.path + '/return/refund', 200, { cookie: seller.cookie, body: {
    reference: 'REFUND-' + first.id.slice(0, 6).toUpperCase(), amountMinor: total,
    receivedOn: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Oral' }),
  } });
  assert.equal((await readClaim(first)).claim.remedy.status, 'refunded');

  // A paid order past its deadline: only "not received"; the seller accepts and the reservation is released.
  const late = await placeOrder(buyer, product.ref);
  const lateTotal = await payOrder(late);
  await fixture.query("UPDATE buyer_orders SET ship_by = now() - interval '1 hour' WHERE id = $1", [late.id]);
  assert.deepEqual((await readClaim(late)).available, { until: null, reasons: ['not_received'] });
  await open(late, { reason: 'damaged', text }, 409);
  const { body: lateClaim } = await open(late, { reason: 'not_received', text: 'Заказ так и не отправили.' });
  await respond(lateClaim, { offer: 'return' }, 403, staff);
  const { body: accepted } = await respond(lateClaim, { offer: 'return' });
  assert.equal(accepted.outcome, 'seller_accepted');
  assert.deepEqual(accepted.remedy, { requiresGoods: false, goodsLost: false, status: 'requested', refundedAt: null });
  assert.deepEqual(await notices(buyer, lateClaim), ['claim_closed']);
  assert.deepEqual(await notices(seller, lateClaim), ['claim_opened'], 'the seller is not notified about its own decision');
  const reservedBefore = await stock();
  await request('POST', late.path + '/return/refund', 200, { cookie: seller.cookie, body: {
    reference: 'REFUND-' + late.id.slice(0, 6).toUpperCase(), amountMinor: lateTotal,
    receivedOn: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Oral' }),
  } });
  const reservedAfter = await stock();
  assert.equal(reservedAfter.stock, reservedBefore.stock);
  assert.equal(reservedAfter.reserved_stock, reservedBefore.reserved_stock - 1, 'the unshipped reservation is released');

  // A lost parcel: escalation after the response time, the seller still accepts; nothing is restocked.
  const lost = await placeOrder(buyer, product.ref);
  const lostTotal = await payOrder(lost);
  await ship(lost);
  const { body: lostClaim } = await open(lost, { reason: 'not_received', text: 'Посылка не пришла, трек не обновляется.' });
  await fixture.query("UPDATE order_claims SET respond_by = now() - interval '1 minute' WHERE id = $1", [lostClaim.id]);
  assert.equal((await readClaim(lost)).claim.canEscalate, true);
  await request('POST', claimPath(lost) + '/escalate', 200, { cookie: buyer.cookie, body: {} });
  await respond(lostClaim, { offer: 'decline', text: 'Поздно отклонять' }, 409);
  const { body: lostAccepted } = await respond(lostClaim, { offer: 'return', text: 'Возвращаем деньги, посылка потерялась.' });
  assert.equal(lostAccepted.outcome, 'seller_accepted');
  assert.deepEqual(lostAccepted.remedy, { requiresGoods: false, goodsLost: true, status: 'requested', refundedAt: null });
  await decide(lostClaim, { decision: 'buyer', reason: 'Поздно' }, 409);
  await request('POST', lost.path + '/return/receive', 409, { cookie: seller.cookie, body: {} });
  const lostBefore = await stock();
  await request('POST', lost.path + '/return/refund', 200, { cookie: seller.cookie, body: {
    reference: 'REFUND-' + lost.id.slice(0, 6).toUpperCase(), amountMinor: lostTotal,
    receivedOn: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Oral' }),
  } });
  assert.deepEqual(await stock(), lostBefore, 'lost goods are neither restocked nor released');

  // Withdrawal is final; the claim window closes 30 days after shipment ------------------------------
  const withdrawn = await placeOrder(buyer, product.ref);
  await payOrder(withdrawn);
  await ship(withdrawn);
  const { body: withdrawnClaim } = await open(withdrawn, { reason: 'incomplete', text: 'Не хватает кабеля в коробке.' });
  assert.equal((await request('POST', claimPath(withdrawn) + '/withdraw', 200, { cookie: buyer.cookie, body: {} })).body.outcome, 'withdrawn');
  await request('POST', claimPath(withdrawn) + '/withdraw', 409, { cookie: buyer.cookie, body: {} });
  await open(withdrawn, { reason: 'incomplete', text: 'Кабеля всё-таки нет в коробке.' }, 409);
  assert.deepEqual(await notices(seller, withdrawnClaim), ['claim_closed', 'claim_opened']);
  assert.deepEqual(await notices(buyer, withdrawnClaim), []);

  const old = await placeOrder(buyer, product.ref);
  await payOrder(old);
  await ship(old);
  await fixture.query("UPDATE seller_order_events SET occurred_at = now() - interval '31 days' WHERE order_id = $1 AND to_status = 'shipped'", [old.id]);
  assert.equal((await readClaim(old)).available, null);
  await open(old, { reason: 'damaged', text }, 409);

  // A decision for the seller creates no return; an agreed refund not recorded after 5 days is flagged.
  const rejected = await placeOrder(other, product.ref);
  await payOrder(rejected);
  await ship(rejected);
  const { body: rejectedClaim } = await open(rejected, { reason: 'damaged', text: 'Коробка помята, товар целый.' }, 201, other);
  await respond(rejectedClaim, { offer: 'decline', text: 'Товар не повреждён, упаковка не входит в комплект.' });
  await request('POST', claimPath(rejected) + '/escalate', 200, { cookie: other.cookie, body: {} });
  const { body: sellerWins } = await decide(rejectedClaim, { decision: 'seller', reason: 'Товар не повреждён.' });
  assert.equal(sellerWins.outcome, 'seller_favour');
  assert.equal(sellerWins.remedy, null);

  const unpaidRefund = await placeOrder(other, product.ref);
  await payOrder(unpaidRefund);
  await ship(unpaidRefund);
  const { body: pendingClaim } = await open(unpaidRefund, { reason: 'damaged', text: 'Экран разбит при доставке.' }, 201, other);
  await respond(pendingClaim, { offer: 'decline', text: 'Повреждение при доставке не наша ответственность.' });
  await request('POST', claimPath(unpaidRefund) + '/escalate', 200, { cookie: other.cookie, body: {} });
  await decide(pendingClaim, { decision: 'buyer', reason: 'Продавец отвечает за доставку до покупателя.' });
  assert.equal((await queue('awaiting_refund')).some(({ id }) => id === pendingClaim.id), false, 'five days to record the refund');
  await fixture.query("UPDATE order_claims SET closed_at = now() - interval '6 days' WHERE id = $1", [pendingClaim.id]);
  const overdueRefunds = await queue('awaiting_refund');
  assert.equal(overdueRefunds.some(({ id }) => id === pendingClaim.id), true);
  assert.equal(overdueRefunds.some(({ id }) => id === claim.id), false, 'recorded refunds leave the queue');

  // Reminders a day before the shipping and response deadlines, once per order or claim -----------
  const soon = await placeOrder(buyer, product.ref);
  await payOrder(soon);
  await fixture.query("UPDATE buyer_orders SET ship_by = now() + interval '12 hours' WHERE id = $1", [soon.id]);
  const due = await placeOrder(buyer, product.ref);
  await payOrder(due);
  await ship(due);
  const { body: dueClaim } = await open(due, { reason: 'incomplete', text: 'В комплекте нет инструкции.' });
  await fixture.query("UPDATE order_claims SET respond_by = now() + interval '12 hours' WHERE id = $1", [dueClaim.id]);
  await runtime.query('SELECT generate_order_reminders()');
  await runtime.query('SELECT generate_order_reminders()');
  const ownerFeed = (await request('GET', '/v1/notifications', 200, { cookie: seller.cookie })).body.items;
  assert.equal(ownerFeed.filter((item) => item.kind === 'ship_due' && item.orderId === soon.id).length, 1);
  assert.equal(ownerFeed.filter((item) => item.kind === 'claim_due' && item.claimId === dueClaim.id).length, 1);
  const staffFeed = (await request('GET', '/v1/notifications', 200, { cookie: staff.cookie })).body.items;
  assert.equal(staffFeed.some((item) => item.kind === 'ship_due'), false);

  // Reputation: claims decided for the buyer over shipped orders -------------------------------------
  const { body: reputation } = await request('GET', companyPath + '/reputation', 200, { cookie: seller.cookie });
  // Shipped: first, lost, withdrawn, old, rejected, unpaidRefund, due. Decided for the buyer: first, unpaidRefund.
  assert.deepEqual(reputation.metrics.claims, { count: 2, total: 7, measured: true });

  // Pages load the claim scripts -------------------------------------------------------------------
  assert.ok((await request('GET', '/orders/' + first.id, 200)).body.includes('/assets/order-claims.js'));
  assert.ok((await request('GET', '/', 200)).body.includes('/assets/seller-claims.js'));

  console.log('Claim checks passed: eligibility, photos, answers, escalation, decisions, remedies, reminders and reputation');
} finally {
  await fixture.end();
  await runtime.end();
}
