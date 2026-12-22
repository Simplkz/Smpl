// P1 (TAP-042, migration 070): reviews of confirmed participants. Synthetic data only; local database only.
// Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_RFQ_REVIEWS_TEST_PORT ?? 3029);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
let passed = 0;

async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}

async function startApi() {
  const output = [];
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) assert.fail('API exited: ' + Buffer.concat(output).toString());
    if (await fetch(origin + '/health/ready').then((r) => r.ok, () => false)) return child;
    await delay(200);
  }
  child.kill();
  assert.fail('API did not become ready');
}

async function user(label, moderator = false) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`rfq-reviews-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  if (moderator) {
    await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [id]);
    await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [id]);
    await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [hash, id]);
  }
  return { id, cookie: `smpl_session=${token}` };
}

async function call(who, method, path, body) {
  if (body === undefined && method !== 'GET') body = {};
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

async function company(who, name, extra = {}) {
  const response = await call(who, 'POST', '/v1/companies', { legalName: `${name} ${runId}`, businessType: 'TOO', ...extra });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.id;
}

const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const contact = (n) => ({ personName: `Менеджер ${n}`, phone: `+7 700 000 00 ${String(n).padStart(2, '0')}`, email: `manager${n}-${runId}@example.test` });

await owner.connect();
await app.connect();
const api = await startApi();
try {
  const buyer = await user('buyer');
  const op = await moderator();
  async function moderator() { return user('operator', true); }
  const buyerCompany = await company(buyer, 'Завод покупатель');
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [buyerCompany]);
  await owner.query('COMMIT');
  assert.equal((await call(buyer, 'PUT', `/v1/companies/${buyerCompany}/contact`, contact(1))).status, 200);
  const suppliers = {};
  for (const [index, name] of ['a', 'b', 'c'].entries()) {
    const who = await user(`supplier-${name}`);
    const id = await company(who, `Поставщик ${name.toUpperCase()}`, { isBuyer: false, isSupplier: true });
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/supplier-profile`, { categories: ['cables'] })).status, 200);
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/contact`, contact(index + 2))).status, 200);
    suppliers[name] = { who, id };
  }
  const { a, b, c } = suppliers;
  const requests = `/v1/companies/${buyerCompany}/requests`;
  async function openRequest(title) {
    const made = await call(buyer, 'POST', requests, { title, categoryCode: 'cables', neededBy: aktobeDate(14),
      offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Кабель ВВГнг-LS 3x2,5', qty: '100', unit: 'm' }] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal((await call(buyer, 'POST', `${requests}/${made.body.id}/publish`)).body.status, 'open');
    return made.body.id;
  }
  async function offer(s, request) {
    const response = await call(s.who, 'PUT', `/v1/companies/${s.id}/feed/${request}/offer`, { deliveryMode: 'pickup', leadDays: 2, vatIncluded: true,
      validUntil: new Date(Date.now() + 10 * day).toISOString(), items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '50000' }] });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.id ?? response.body.offer?.id;
  }
  const request = await openRequest('Кабель для цеха');
  const offerA = await offer(a, request);
  await offer(b, request);
  const reviewsOf = (who, companyId, id = request) => call(who, 'GET', `/v1/companies/${companyId}/reviews/requests/${id}`);
  const leave = (who, companyId, body, id = request) => call(who, 'POST', `/v1/companies/${companyId}/reviews/requests/${id}`, body);

  await check('before a selection nobody can review', async () => {
    assert.deepEqual((await reviewsOf(buyer, buyerCompany)).body.items, []);
    assert.deepEqual((await reviewsOf(a.who, a.id)).body.items, []);
    assert.equal((await leave(buyer, buyerCompany, { subjectCompanyId: a.id, rating: 5 })).status, 404);
    assert.equal((await leave(a.who, a.id, { subjectCompanyId: buyerCompany, rating: 5 })).status, 404);
  });

  await check('after the selection the buyer and the selected supplier review each other, once, without contacts', async () => {
    const selected = await call(buyer, 'POST', `${requests}/${request}/selection`, { offerId: offerA, consent: true });
    assert.equal(selected.status, 200, JSON.stringify(selected.body));
    const mine = (await reviewsOf(buyer, buyerCompany)).body.items;
    assert.deepEqual(mine.map((x) => [x.subjectCompanyId, x.side, x.review]), [[a.id, 'buyer', null]]);
    assert.deepEqual((await reviewsOf(a.who, a.id)).body.items.map((x) => [x.subjectCompanyId, x.side]), [[buyerCompany, 'supplier']]);
    assert.deepEqual((await reviewsOf(b.who, b.id)).body.items, [], 'a supplier that was not selected');
    assert.equal((await leave(b.who, b.id, { subjectCompanyId: buyerCompany, rating: 1 })).status, 404);
    assert.equal((await leave(buyer, buyerCompany, { subjectCompanyId: b.id, rating: 1 })).status, 404, 'only the selected supplier');
    const bad = [[{ subjectCompanyId: a.id, rating: 6 }, 'rating'], [{ subjectCompanyId: a.id, rating: 0 }, 'rating'], [{ subjectCompanyId: a.id, rating: 4.5 }, 'rating'],
      [{ subjectCompanyId: a.id, rating: 5, body: 'ок' }, 'body'], [{ subjectCompanyId: a.id, rating: 5, body: 'Звоните +7 701 123 45 67' }, 'body'],
      [{ subjectCompanyId: a.id, rating: 5, extra: 1 }, 'extra'], [{ subjectCompanyId: 'x', rating: 5 }, 'subjectCompanyId']];
    for (const [body, field] of bad) {
      const response = await leave(buyer, buyerCompany, body);
      assert.deepEqual([response.status, response.body.field], [400, field], JSON.stringify(body));
    }
    const left = await leave(buyer, buyerCompany, { subjectCompanyId: a.id, rating: 5, body: '  Всё привезли в срок, документы в порядке  ' });
    assert.equal(left.status, 201, JSON.stringify(left.body));
    assert.equal(left.body.items[0].review.rating, 5);
    assert.equal(left.body.items[0].review.body, 'Всё привезли в срок, документы в порядке', 'trimmed');
    assert.equal((await leave(buyer, buyerCompany, { subjectCompanyId: a.id, rating: 1 })).status, 409, 'one review, not edited');
    assert.equal((await leave(a.who, a.id, { subjectCompanyId: buyerCompany, rating: 4 })).status, 201, 'the text is optional');
    assert.equal((await leave(a.who, buyerCompany, { subjectCompanyId: buyerCompany, rating: 4 })).status, 404, 'only members act for a company');
  });

  await check('a line allocation also makes the supplier a confirmed participant', async () => {
    const second = await openRequest('Кабель по позициям');
    const offerC = await offer(c, second);
    await owner.query(
      `INSERT INTO request_allocations (request_id, revision_no, line_no, offer_id, offer_version, supplier_company_id, qty, unit_price_minor,
         line_total_minor, idempotency_key, created_by, buyer_consent_at) VALUES ($1, 1, 1, $2, 1, $3, 100, 50000, 5000000, $4, $5, now())`,
      [second, offerC, c.id, `review-${runId}`, buyer.id]);
    assert.deepEqual((await reviewsOf(buyer, buyerCompany, second)).body.items.map((x) => x.subjectCompanyId), [c.id]);
    assert.equal((await leave(c.who, c.id, { subjectCompanyId: buyerCompany, rating: 3 }, second)).status, 201);
    await owner.query('UPDATE request_allocations SET cancelled_at = now(), cancelled_by = $2, cancel_reason = $3 WHERE request_id = $1', [second, buyer.id, 'тест отмены']);
    assert.deepEqual((await reviewsOf(buyer, buyerCompany, second)).body.items, [], 'a cancelled allocation is not a deal');
  });

  await check('the company reads reviews about itself; the average shows only from three reviews', async () => {
    let about = (await call(a.who, 'GET', `/v1/companies/${a.id}/reviews`)).body;
    assert.deepEqual([about.count, about.average], [1, null]);
    assert.equal(about.items[0].requestNo.startsWith('OM-'), true);
    assert.equal(about.items[0].side, 'buyer');
    const text = JSON.stringify(about);
    assert.ok(!text.includes(buyer.id) && !text.includes('@example.test'), 'no author person');
    // Two more deals, written straight into the database: the API path is covered above.
    for (const rating of [4, 3]) {
      const other = await openRequest(`Кабель ${rating}`);
      await owner.query(`INSERT INTO company_reviews (request_id, author_company_id, subject_company_id, author_user_id, side, rating)
        VALUES ($1, $2, $3, $4, 'buyer', $5)`, [other, buyerCompany, a.id, buyer.id, rating]);
    }
    about = (await call(a.who, 'GET', `/v1/companies/${a.id}/reviews`)).body;
    assert.deepEqual([about.count, about.average], [3, 4]);
    const fresh = await openRequest('Кабель с рейтингом');
    await offer(a, fresh);
    await offer(b, fresh);
    const offers = (await call(buyer, 'GET', `${requests}/${fresh}/offers`)).body.items;
    assert.deepEqual(offers.map((o) => o.supplierRating), [{ count: 3, average: 4 }, { count: 0, average: null }], 'next to each anonymous offer');
    assert.ok(!JSON.stringify(offers).includes(a.id), 'still no supplier id');
    const candidates = (await call(op, 'GET', `/v1/moderation/requests/${fresh}/suppliers`)).body.items;
    assert.deepEqual(candidates.find((x) => x.companyId === a.id).rating, { count: 3, average: 4 });
  });

  await check('a moderator lists reviews and hides one with a reason; the hidden one leaves the rating', async () => {
    assert.equal((await call(buyer, 'GET', '/v1/moderation/reviews')).status, 403);
    const queue = await call(op, 'GET', '/v1/moderation/reviews');
    assert.equal(queue.status, 200);
    const target = queue.body.items.find((x) => x.body === 'Всё привезли в срок, документы в порядке');
    assert.equal(target.author, `Завод покупатель ${runId}`);
    assert.equal((await call(buyer, 'POST', `/v1/moderation/reviews/${target.id}/hide`, { reason: 'Оскорбление' })).status, 403);
    assert.equal((await call(op, 'POST', `/v1/moderation/reviews/${target.id}/hide`, { reason: 'x' })).body.field, 'reason');
    assert.equal((await call(op, 'POST', `/v1/moderation/reviews/${randomUUID()}/hide`, { reason: 'Нет такого' })).status, 404);
    assert.equal((await call(op, 'POST', `/v1/moderation/reviews/${target.id}/hide`, { reason: 'Личные данные в тексте' })).body.result, 'hidden');
    assert.equal((await call(op, 'POST', `/v1/moderation/reviews/${target.id}/hide`, { reason: 'Повтор' })).body.result, 'already');
    const about = (await call(a.who, 'GET', `/v1/companies/${a.id}/reviews`)).body;
    assert.deepEqual([about.count, about.average], [2, null], 'two left: no average');
    assert.ok(!about.items.some((x) => x.id === target.id));
    assert.equal((await reviewsOf(buyer, buyerCompany)).body.items[0].review.hidden, true, 'the author sees that it is hidden');
    const { rows } = await owner.query("SELECT action, outcome FROM moderator_audit WHERE actor_user_id = $1 AND action LIKE 'review_%' ORDER BY id", [op.id]);
    assert.deepEqual(rows.map((r) => `${r.action}:${r.outcome}`), ['review_queue:succeeded', 'review_decision:succeeded', 'review_decision:unchanged']);
  });

  await check('the application role cannot read or write reviews directly', async () => {
    for (const sql of ['SELECT * FROM company_reviews', "UPDATE company_reviews SET rating = 1", 'SELECT public.rfq_company_rating(gen_random_uuid())']) {
      await assert.rejects(app.query(sql), /permission denied/);
    }
  });
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
console.log(`RFQ review checks passed: ${passed}.`);
