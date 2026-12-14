// End-to-end checks for M1: shipping deadlines, cancellation reasons, verified reviews,
// review moderation and the seller reputation formula (ADR-002 v1). Runs against a local API.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const api = new URL(process.env.SMPL_TEST_API_URL ?? 'http://127.0.0.1:3001');
const origin = process.env.SMPL_TEST_ORIGIN ?? api.origin;
const mailDirectory = process.env.AUTH_MAIL_DIRECTORY;
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname), 'Expected a local test API');
assert.ok(mailDirectory && isAbsolute(mailDirectory), 'AUTH_MAIL_DIRECTORY must be absolute');
assert.ok(process.env.DATABASE_URL && process.env.MIGRATION_DATABASE_URL, 'Database URLs are required');

async function request(method, path, expectedStatus, { body, cookie } = {}) {
  const headers = { Origin: origin };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(new URL(path, api), {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000),
  });
  const payload = await response.text();
  assert.equal(response.status, expectedStatus, method + ' ' + path + ' status: ' + payload.slice(0, 300));
  const isJson = response.headers.get('content-type')?.includes('json');
  return { headers: response.headers, body: payload.length && isJson ? JSON.parse(payload) : payload };
}

async function verificationToken(email) {
  const deadline = Date.now() + 5000;
  do {
    for (const file of await readdir(mailDirectory).catch(() => [])) {
      if (!file.endsWith('.json')) continue;
      const path = join(mailDirectory, file);
      const content = await readFile(path, 'utf8').catch(() => '');
      if (!content) continue;
      const delivery = JSON.parse(content);
      if (delivery.email === email) {
        await unlink(path);
        return delivery.token;
      }
    }
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail('Verification message was not delivered');
}

async function createAccount(label) {
  const email = label + '-' + randomUUID() + '@example.com';
  const password = randomUUID() + '-Aa!';
  await request('POST', '/v1/auth/register', 202, { body: { email } });
  await request('POST', '/v1/auth/verify-email', 204, { body: { token: await verificationToken(email), password } });
  const session = await request('POST', '/v1/auth/sessions', 201, { body: { email, password } });
  const cookie = session.headers.getSetCookie().find((value) => value.startsWith('smpl_session=')).split(';', 1)[0];
  return { cookie, userId: session.body.user.id, email, password };
}

function authenticatorCode(secret) {
  const binary = [...secret].map((character) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(character)
    .toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(binary.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(counter).digest();
  return String((hash.readUInt32BE(hash.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function enableModerator(fixture, moderator) {
  const enrollment = randomBytes(32).toString('base64url');
  await fixture.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [moderator.userId]);
  await fixture.query(`INSERT INTO moderator_factors (user_id, enrollment_hash, enrollment_until)
    VALUES ($1, $2, now() + interval '30 minutes')`, [moderator.userId, createHash('sha256').update(enrollment).digest()]);
  const { body: { secret } } = await request('POST', '/v1/auth/moderator-factor/setup', 200,
    { cookie: moderator.cookie, body: { code: enrollment } });
  const verified = await request('POST', '/v1/auth/moderator-factor/verify', 200,
    { cookie: moderator.cookie, body: { code: authenticatorCode(secret) } });
  moderator.cookie = verified.headers.getSetCookie()[0].split(';', 1)[0];
}

function testIban(bban) {
  const digits = [...(bban + 'KZ00')].map((char) => /[0-9]/.test(char) ? char : String(char.charCodeAt(0) - 55)).join('');
  return 'KZ' + String(98n - BigInt(digits) % 97n).padStart(2, '0') + bban;
}

const fixture = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const runtime = new pg.Client({ connectionString: process.env.DATABASE_URL });
await fixture.connect();
await runtime.connect();

try {
  // Formula (pure SQL function, executable by the runtime role) ---------------------------------
  const score = async (...args) => (await runtime.query(
    'SELECT public.seller_reputation_score($1, $2, $3, $4, $5, $6, $7, $8, $9) AS data', args)).rows[0].data;
  assert.equal((await score(0, 0, 0, 0, 0, 0, 0, 0, 0)).level, null, 'no sales means no level');
  assert.equal((await score(9, 0, 9, 0, 9, 0, 0, 9, 9)).level, null, 'fewer than 10 sales means no level');
  assert.equal((await score(10, 0, 10, 0, 10, 0, 0, 10, 10)).level, 4, 'smoothing keeps 10 perfect sales below level 5');
  assert.equal((await score(20, 0, 20, 0, 20, 0, 0, 20, 20)).level, 5, 'level 5 is reachable while claims are not measured');
  assert.equal((await score(20, 0, 20, 0, 20, 2, 20, 20, 20)).level, 4, 'measured claims above 2% block level 5');
  assert.equal((await score(40, 8, 40, 10, 30, 0, 0, 20, 30)).level, 2);
  assert.equal((await score(40, 30, 40, 30, 30, 0, 0, 0, 30)).level, 1);
  assert.deepEqual(await score(20, 1, 20, 1, 20, 0, 0, 19, 20), await score(20, 1, 20, 1, 20, 0, 0, 19, 20), 'deterministic');
  await assert.rejects(runtime.query('SELECT * FROM product_reviews'), { code: '42501' });
  await assert.rejects(runtime.query('SELECT * FROM order_cancellations'), { code: '42501' });
  await assert.rejects(runtime.query("SELECT public.compute_seller_reputation(gen_random_uuid(), now())"), { code: '42501' });

  // Seller with a published storefront ------------------------------------------------------------
  const [seller, buyer, other, moderator] = await Promise.all(
    ['rep-seller', 'rep-buyer', 'rep-other', 'rep-moderator'].map(createAccount));
  const sellerOptions = { cookie: seller.cookie };
  const { body: company } = await request('POST', '/v1/companies', 201, {
    ...sellerOptions, body: { legalName: 'Reputation Test ' + randomUUID(), businessType: 'TOO' },
  });
  const companyPath = '/v1/companies/' + company.id;
  await request('POST', companyPath + '/verification', 201, { ...sellerOptions, body: {} });
  await enableModerator(fixture, moderator);
  const moderatorOptions = { cookie: moderator.cookie };
  await request('PATCH', '/v1/moderation/company-verifications/' + company.id, 200, {
    ...moderatorOptions, body: { decision: 'approved' },
  });
  await request('POST', companyPath + '/storefront/publish', 201, { ...sellerOptions, body: {} });
  await request('PUT', companyPath + '/bank-details', 200, {
    ...sellerOptions, body: { bankName: 'Тестовый банк', iban: testIban('9990000000000002'), bic: 'TSTAKZ22' },
  });
  const { rows: [{ storefront_slug: slug }] } = await fixture.query('SELECT storefront_slug FROM companies WHERE id = $1', [company.id]);
  const products = [];
  for (const sku of ['REP-ONE', 'REP-TWO']) {
    const { body: product } = await request('POST', companyPath + '/products', 201, {
      ...sellerOptions, body: { sku, name: 'Товар ' + sku, priceMinor: '150000', stock: 100 },
    });
    const { rows: [{ public_ref: ref }] } = await fixture.query('SELECT public_ref FROM products WHERE id = $1', [product.id]);
    products.push(ref);
  }

  // Shipping policy -------------------------------------------------------------------------------
  await request('PUT', companyPath + '/shipping-policy', 400, { ...sellerOptions, body: { handlingDays: 11 } });
  await request('PUT', companyPath + '/shipping-policy', 404, { cookie: buyer.cookie, body: { handlingDays: 3 } });
  assert.deepEqual((await request('PUT', companyPath + '/shipping-policy', 200, { ...sellerOptions, body: { handlingDays: 3 } })).body,
    { handlingDays: 3 });

  async function placeOrder(account, ref = products[0]) {
    await request('POST', '/v1/cart/items', 201, { cookie: account.cookie, body: { productRef: ref, quantity: 1 } });
    const { body: cart } = await request('GET', '/v1/cart', 200, { cookie: account.cookie });
    const items = cart.groups.flatMap(({ items }) => items.map(({ id, quantity, priceMinor }) => ({ id, quantity, priceMinor })));
    const response = await fetch(new URL('/v1/cart/checkout', api), {
      method: 'POST', body: JSON.stringify({ items }),
      headers: { Origin: origin, Cookie: account.cookie, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    });
    assert.equal(response.status, 200);
    const checkout = await response.json();
    return { checkoutId: checkout.id, id: checkout.orders[0].id, path: companyPath + '/orders/' + checkout.orders[0].id };
  }
  const patchOrder = (order, body, expected = 200) => request('PATCH', order.path, expected, { ...sellerOptions, body });
  async function payOrder(order) {
    await patchOrder(order, { status: 'confirmed' });
    await request('POST', order.path + '/invoice', 200, { ...sellerOptions, body: {} });
    const { body: detail } = await request('GET', order.path, 200, sellerOptions);
    await request('POST', order.path + '/payment', 200, {
      ...sellerOptions, body: {
        reference: 'REP-' + randomUUID().slice(0, 8).toUpperCase(), amountMinor: detail.totalMinor,
        receivedOn: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Oral' }),
      },
    });
  }

  // Completed order: deadline, shipping, receipt --------------------------------------------------
  const completed = await placeOrder(buyer);
  await payOrder(completed);
  const { body: paid } = await request('GET', completed.path, 200, sellerOptions);
  const { rows: [{ expected }] } = await fixture.query(
    'SELECT shipping_deadline(updated_at, 3) AS expected FROM buyer_orders WHERE id = $1', [completed.id]);
  assert.equal(Date.parse(paid.shipBy), expected.getTime(), 'deadline uses the handling time at payment');
  assert.ok(Date.parse(paid.shipBy) > Date.now());
  assert.equal((await request('GET', '/v1/buyer/orders/' + completed.id, 200, { cookie: buyer.cookie })).body.shipBy, paid.shipBy);
  const reviewPath = '/v1/buyer/orders/' + completed.id + '/reviews';
  const review = (body, expected, account = buyer) => request('POST', reviewPath, expected, { cookie: account.cookie, body });
  await review({ productRef: products[0], rating: 5 }, 409);
  await patchOrder(completed, { status: 'shipped', deliveryMethod: 'Курьер' });
  await request('POST', '/v1/cart/checkouts/' + completed.checkoutId + '/orders/' + completed.id + '/receipt', 200,
    { cookie: buyer.cookie, body: {} });

  // Reviews: eligibility, validation, contacts ---------------------------------------------------
  await request('POST', reviewPath, 401, { body: { productRef: products[0], rating: 5 } });
  await review({ productRef: products[0], rating: 5 }, 404, other);
  await review({ productRef: products[1], rating: 5 }, 400);
  await review({ productRef: products[0], rating: 6 }, 400);
  await review({ productRef: products[0], rating: 4.5 }, 400);
  for (const text of ['Звоните +7 701 123 45 67', 'Пишите на shop@example.kz', 'Подробнее на www.example.kz',
    'Есть в Telegram', 'Напишите в ватсап', 'Смотрите shop-site.kz']) {
    assert.match((await review({ productRef: products[0], rating: 5, text }, 400)).body.message, /телефоны/);
  }
  await fixture.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')", [company.id, buyer.userId]);
  await review({ productRef: products[0], rating: 5 }, 403);
  const { body: memberView } = await request('GET', reviewPath, 200, { cookie: buyer.cookie });
  assert.equal(memberView.openUntil, null, 'members are not invited to review their own company');
  await fixture.query('DELETE FROM company_members WHERE company_id = $1 AND user_id = $2', [company.id, buyer.userId]);

  const reviewText = 'Товар пришёл целым, всё соответствует описанию. Размер 2,5 м.';
  const { body: created } = await review({ productRef: products[0], rating: 5, text: '  ' + reviewText + '  ' }, 201);
  const ownReview = created.items.find((item) => item.productRef === products[0]).review;
  assert.equal(ownReview.text, reviewText);
  assert.equal(ownReview.rating, 5);
  assert.ok(created.openUntil);
  assert.equal(created.items.find((item) => item.productRef === products[0]).review.hidden, false);
  await review({ productRef: products[0], rating: 4 }, 409);

  const publicReviews = async () => (await request('GET', '/v1/products/' + products[0] + '/reviews', 200)).body;
  let reviews = await publicReviews();
  assert.equal(reviews.summary.count, 1);
  assert.equal(reviews.summary.average, '5.0');
  assert.equal(reviews.summary.distribution['5'], 1);
  assert.deepEqual(Object.keys(reviews.items[0]).sort(), ['createdAt', 'edited', 'id', 'rating', 'reply', 'text']);
  assert.equal(JSON.stringify(reviews).includes(buyer.userId), false, 'public reviews do not expose the buyer');
  await request('GET', '/v1/products/' + randomUUID() + '/reviews', 404);
  assert.equal((await request('GET', '/v1/products/' + products[1] + '/reviews', 200)).body.summary.count, 0);

  // Editing ---------------------------------------------------------------------------------------
  const editPath = '/v1/buyer/reviews/' + ownReview.id;
  await request('PATCH', editPath, 404, { cookie: other.cookie, body: { rating: 1 } });
  await request('PATCH', editPath, 200, { cookie: buyer.cookie, body: { rating: 4, text: reviewText } });
  reviews = await publicReviews();
  assert.equal(reviews.summary.average, '4.0');
  assert.equal(reviews.items[0].edited, true);
  const { rows: versions } = await fixture.query('SELECT rating FROM product_review_versions WHERE review_id = $1 ORDER BY id', [ownReview.id]);
  assert.deepEqual(versions.map(({ rating }) => rating), [5, 4]);
  await fixture.query("UPDATE product_reviews SET created_at = created_at - interval '31 days' WHERE id = $1", [ownReview.id]);
  await request('PATCH', editPath, 409, { cookie: buyer.cookie, body: { rating: 3 } });
  await fixture.query("UPDATE product_reviews SET created_at = created_at + interval '31 days' WHERE id = $1", [ownReview.id]);

  // Seller reply ----------------------------------------------------------------------------------
  const replyPath = companyPath + '/reviews/' + ownReview.id + '/reply';
  await request('PUT', replyPath, 404, { cookie: buyer.cookie, body: { text: 'Спасибо!' } });
  await request('PUT', replyPath, 400, { ...sellerOptions, body: { text: 'Звоните 8 (701) 123-45-67' } });
  await request('PUT', replyPath, 400, { ...sellerOptions, body: { text: '   ' } });
  await request('PUT', replyPath, 200, { ...sellerOptions, body: { text: 'Спасибо за отзыв!' } });
  assert.equal((await publicReviews()).items[0].reply.text, 'Спасибо за отзыв!');
  const { body: sellerReviews } = await request('GET', companyPath + '/reviews', 200, sellerOptions);
  assert.equal(sellerReviews.items[0].product.sku, 'REP-ONE');
  await request('GET', companyPath + '/reviews', 404, { cookie: other.cookie });

  // Public pages ----------------------------------------------------------------------------------
  const productPage = (await request('GET', '/products/' + products[0], 200)).body;
  for (const fragment of ['Отзывы покупателей', 'Покупка подтверждена', 'Ответ продавца', 'Спасибо за отзыв!',
    'Недостаточно данных для уровня', 'Подписка и реклама на него не влияют', '/assets/review-actions.js']) {
    assert.ok(productPage.includes(fragment), 'product page shows ' + fragment);
  }
  assert.ok(productPage.includes(reviewText.replace(',', ',')));
  const storePage = (await request('GET', '/stores/' + slug, 200)).body;
  assert.ok(storePage.includes('Репутация продавца'));
  const script = await request('GET', '/assets/review-actions.js', 200);
  assert.match(script.headers.get('content-type'), /javascript/);
  await request('GET', '/assets/seller-reputation.js', 200);

  // Reports and moderation ------------------------------------------------------------------------
  const reportPath = '/v1/reviews/' + ownReview.id + '/report';
  await request('POST', reportPath, 401, { body: { reason: 'spam' } });
  await request('POST', reportPath, 409, { cookie: buyer.cookie, body: { reason: 'spam' } });
  await request('POST', reportPath, 400, { cookie: other.cookie, body: { reason: 'boring' } });
  await request('POST', reportPath, 200, { cookie: other.cookie, body: { reason: 'spam' } });
  await request('POST', reportPath, 200, { cookie: other.cookie, body: { reason: 'fake' } });
  await request('GET', '/v1/moderation/reviews', 403, { cookie: other.cookie });
  const { body: queue } = await request('GET', '/v1/moderation/reviews', 200, moderatorOptions);
  const queued = queue.items.find(({ id }) => id === ownReview.id);
  assert.deepEqual(queued.reports, { fake: 1 }, 'a repeated report replaces the earlier reason');
  assert.equal(queued.product.ref, products[0]);
  const decide = (body, expected, options = moderatorOptions) =>
    request('PATCH', '/v1/moderation/reviews/' + ownReview.id, expected, { ...options, body });
  await decide({ decision: 'hide' }, 400);
  await decide({ decision: 'delete', reason: 'x' }, 400);
  await decide({ decision: 'hide', reason: 'Спам' }, 403, { cookie: other.cookie });
  await decide({ decision: 'restore', reason: 'Проверка' }, 409);
  assert.equal((await decide({ decision: 'hide', reason: 'Подтверждена жалоба' }, 200)).body.hidden, true);
  reviews = await publicReviews();
  assert.equal(reviews.summary.count, 0);
  assert.deepEqual(reviews.items, []);
  assert.equal((await request('GET', reviewPath, 200, { cookie: buyer.cookie })).body.items[0].review.hidden, true);
  await request('PATCH', editPath, 409, { cookie: buyer.cookie, body: { rating: 5 } });
  await request('POST', reportPath, 404, { cookie: other.cookie, body: { reason: 'spam' } });
  assert.equal((await request('GET', '/v1/moderation/reviews', 200, moderatorOptions)).body.items
    .some(({ id }) => id === ownReview.id), false);
  await decide({ decision: 'restore', reason: 'Решение пересмотрено' }, 200);
  assert.equal((await publicReviews()).summary.count, 1);
  const { rows: audit } = await fixture.query(
    "SELECT action, outcome FROM moderator_audit WHERE actor_user_id = $1 AND action LIKE 'review_%' ORDER BY id", [moderator.userId]);
  assert.ok(audit.some(({ action, outcome }) => action === 'review_queue' && outcome === 'succeeded'));
  assert.equal(audit.filter(({ action, outcome }) => action === 'review_decision' && outcome === 'succeeded').length, 2);
  assert.ok(audit.some(({ action, outcome }) => action === 'review_decision' && outcome === 'denied'));
  await fixture.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')", [company.id, moderator.userId]);
  await decide({ decision: 'hide', reason: 'Конфликт интересов' }, 403);
  await fixture.query('DELETE FROM company_members WHERE company_id = $1 AND user_id = $2', [company.id, moderator.userId]);

  // Cancellation reasons --------------------------------------------------------------------------
  const requested = await placeOrder(buyer);
  await patchOrder(requested, { status: 'cancelled', cancelReason: 'whatever' }, 400);
  await patchOrder(requested, { status: 'confirmed', cancelReason: 'other' }, 400);
  const { body: requestedView } = await patchOrder(requested, { status: 'cancelled', cancelReason: 'buyer_request' });
  assert.equal(requestedView.cancellation.reason, 'buyer_request');
  assert.equal(requestedView.cancellation.buyerConfirmedAt, null);
  const confirmPath = '/v1/buyer/orders/' + requested.id + '/cancellation/confirm';
  await request('POST', confirmPath, 409, { cookie: other.cookie, body: {} });
  const { body: confirmedTerms } = await request('POST', confirmPath, 200, { cookie: buyer.cookie, body: {} });
  assert.ok(confirmedTerms.cancellation.buyerConfirmedAt);
  assert.deepEqual((await request('POST', confirmPath, 200, { cookie: buyer.cookie, body: {} })).body, confirmedTerms);

  const unpaid = await placeOrder(buyer);
  await patchOrder(unpaid, { status: 'cancelled', cancelReason: 'no_payment' }, 409);
  await patchOrder(unpaid, { status: 'confirmed' });
  await request('POST', unpaid.path + '/invoice', 200, { ...sellerOptions, body: {} });
  await patchOrder(unpaid, { status: 'cancelled', cancelReason: 'no_payment' }, 409);
  await fixture.query("UPDATE order_invoices SET issued_at = issued_at - interval '4 days' WHERE order_id = $1", [unpaid.id]);
  await patchOrder(unpaid, { status: 'cancelled', cancelReason: 'no_payment' });
  await request('POST', '/v1/buyer/orders/' + unpaid.id + '/cancellation/confirm', 409, { cookie: buyer.cookie, body: {} });

  const outOfStock = await placeOrder(other);
  await patchOrder(outOfStock, { status: 'cancelled', cancelReason: 'out_of_stock' });
  const legacy = await placeOrder(other);
  const { body: legacyView } = await patchOrder(legacy, { status: 'cancelled' });
  assert.equal(legacyView.cancellation, undefined, 'cancellations without a reason count against the seller');
  const unconfirmed = await placeOrder(other);
  await patchOrder(unconfirmed, { status: 'cancelled', cancelReason: 'buyer_request' });

  // Late shipment: a paid order whose deadline has passed without shipment.
  const overdue = await placeOrder(other);
  await payOrder(overdue);
  await fixture.query("UPDATE buyer_orders SET ship_by = now() - interval '1 hour' WHERE id = $1", [overdue.id]);

  // Reputation ------------------------------------------------------------------------------------
  const reputation = async () => (await request('GET', companyPath + '/reputation', 200, sellerOptions)).body;
  let summary = await reputation();
  // Sales: completed, out_of_stock, legacy, unconfirmed buyer request, overdue. Neutral: confirmed request, no_payment.
  assert.equal(summary.sales, 5);
  assert.deepEqual(summary.metrics.cancellations, { count: 3, total: 5 });
  assert.deepEqual(summary.metrics.lateShipments, { count: 1, total: 2 });
  assert.deepEqual(summary.metrics.completion, { count: 0, total: 0 });
  assert.equal(summary.metrics.claims.measured, false);
  assert.equal(summary.status, 'insufficient');
  assert.equal(summary.level, null);
  assert.equal(summary.handlingDays, 3);
  assert.equal(summary.ratings.count, 1);
  assert.equal(summary.formulaVersion, 1);
  assert.match(summary.index, /^\d+\.\d$/);
  await request('POST', '/v1/buyer/orders/' + unconfirmed.id + '/cancellation/confirm', 200, { cookie: other.cookie, body: {} });
  summary = await reputation();
  assert.equal(summary.sales, 4, 'a confirmed buyer request no longer counts against the seller');
  assert.deepEqual(summary.metrics.cancellations, { count: 2, total: 4 });
  await request('GET', companyPath + '/reputation', 404, { cookie: other.cookie });

  const { body: publicReputation } = await request('GET', '/v1/storefronts/' + slug + '/reputation', 200);
  assert.equal(publicReputation.index, undefined, 'the internal index stays in the seller cabinet');
  assert.equal(publicReputation.smoothed, undefined);
  assert.equal(publicReputation.sales, 4);
  await request('GET', '/v1/storefronts/shop-' + '0'.repeat(32) + '/reputation', 404);
  await request('GET', '/v1/storefronts/not-a-slug/reputation', 404);

  // A paid plan or later handling-time change does not alter recorded deadlines or the level inputs.
  await request('PUT', companyPath + '/shipping-policy', 200, { ...sellerOptions, body: { handlingDays: 10 } });
  assert.equal((await request('GET', completed.path, 200, sellerOptions)).body.shipBy, paid.shipBy);
  const after = await reputation();
  assert.deepEqual(after.metrics, summary.metrics);

  console.log('Reputation checks passed: deadlines, cancellation reasons, reviews, moderation and formula');
} finally {
  await fixture.end();
  await runtime.end();
}
