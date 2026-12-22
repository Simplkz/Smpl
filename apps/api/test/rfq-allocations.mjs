// C9 / TAP-027: partial selection by lines and quantities (allocations), acceptance test 2.
// Synthetic data only; local database only. Starts the built API itself.
// Needs MIGRATION_DATABASE_URL (owner role), DATABASE_URL (smpl_app) and MODERATOR_MFA_KEY.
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
const port = Number(process.env.SMPL_RFQ_ALLOCATIONS_TEST_PORT ?? 3023);
const origin = `http://127.0.0.1:${port}`;
// Letters only: a run id of digits (12345678) reads as a phone number and the contact filter refuses the text.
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

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`rfq-alloc-${label}-${runId}@example.test`],
  );
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
    [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}

async function call(who, method, path, body, headers = {}) {
  if (body === undefined && method !== 'GET') body = {};
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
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

async function approve(companyId) {
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [companyId]);
  await owner.query('COMMIT');
}

const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const requestForm = (changes = {}) => ({
  title: 'Кабель и автоматы для цеха',
  categoryCode: 'cables',
  neededBy: aktobeDate(14),
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
  items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '10', unit: 'm' }, { name: 'Автомат 16А', qty: '4', unit: 'pcs' }],
  ...changes,
});
const offerForm = (cable, breaker, cableQty = '10') => ({
  deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true,
  validUntil: new Date(Date.now() + 10 * day).toISOString(),
  items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: String(cable), qty: cableQty },
    { lineNo: 2, availability: 'in_stock', unitPriceMinor: String(breaker) }],
});
const contact = (n) => ({ personName: 'Тестовый менеджер', phone: `+7 700 000 00 1${n}`, email: `alloc-${n}@example.test` });

await owner.connect();
await app.connect();
const api = await startApi();
try {
  const buyer = await user('buyer');
  const buyerCompany = await company(buyer, 'Цех покупатель');
  await approve(buyerCompany);
  assert.equal((await call(buyer, 'PUT', `/v1/companies/${buyerCompany}/contact`, contact(0))).status, 200);
  const suppliers = {};
  for (const [n, name] of ['a', 'b', 'c'].entries()) {
    const who = await user(`supplier-${name}`);
    const id = await company(who, `Поставщик ${name.toUpperCase()}`, { isBuyer: false, isSupplier: true });
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/supplier-profile`, { categories: ['cables'] })).status, 200);
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/contact`, contact(n + 1))).status, 200);
    suppliers[name] = { who, id };
  }
  const { a, b, c } = suppliers;
  const requests = `/v1/companies/${buyerCompany}/requests`;
  const made = await call(buyer, 'POST', requests, requestForm());
  const request = (await call(buyer, 'POST', `${requests}/${made.body.id}/publish`)).body.id;
  const offer = async (s, form) => {
    const response = await call(s.who, 'PUT', `/v1/companies/${s.id}/feed/${request}/offer`, form);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.id;
  };
  const offerA = await offer(a, offerForm(1000, 50000));
  const offerB = await offer(b, offerForm(900, 52000));
  const offerC = await offer(c, offerForm(950, 49000, '6'));
  const base = `${requests}/${request}/allocations`;
  const allocate = (form, key = randomUUID()) => call(buyer, 'POST', base, { consent: true, ...form }, { 'Idempotency-Key': key });
  const contacts = (s) => call(s.who, 'GET', `/v1/companies/${s.id}/feed/${request}/offer/contacts`);
  const outcome = async (s) => (await call(s.who, 'GET', `/v1/companies/${s.id}/feed/${request}/offer`)).body.outcome;
  const active = async () => (await owner.query(
    'SELECT count(*)::int AS n FROM request_allocations WHERE request_id = $1 AND cancelled_at IS NULL', [request])).rows[0].n;
  let firstA;

  await check('an allocation needs a key, consent, a priced line and a quantity in the unit scale', async () => {
    assert.equal((await call(buyer, 'POST', base, { offerId: offerA, lineNo: 1, qty: '1', consent: true })).body.field, 'idempotencyKey');
    assert.equal((await allocate({ offerId: offerA, lineNo: 1, qty: '1' }, 'short')).body.field, 'idempotencyKey');
    assert.equal((await allocate({ offerId: offerA, lineNo: 1, qty: '1', consent: false })).body.field, 'consent');
    assert.equal((await allocate({ offerId: offerA, lineNo: 3, qty: '1' })).body.field, 'lineNo');
    assert.equal((await allocate({ offerId: offerA, lineNo: 2, qty: '1.5' })).body.field, 'qty', 'pieces are whole');
    assert.equal((await allocate({ offerId: offerA, lineNo: 1, qty: '0' })).body.field, 'qty');
    assert.equal((await allocate({ offerId: offerA, lineNo: 1, qty: '1', price: '1' })).body.field, 'price');
    assert.equal((await allocate({ offerId: randomUUID(), lineNo: 1, qty: '1' })).status, 404);
    assert.equal((await allocate({ offerId: offerC, lineNo: 1, qty: '7' })).status, 409, 'more than the supplier offered');
    assert.equal(await active(), 0);
    // Nothing allocated yet reads as 0, not as an empty text (migration 061).
    assert.deepEqual((await call(buyer, 'GET', base)).body.lines.map((l) => [l.allocatedQty, l.remainingQty]), [['0', '10'], ['0', '4']]);
  });

  await check('acceptance test 2: two simultaneous allocations of 7 of 10 give one conflict', async () => {
    const results = await Promise.all([
      allocate({ offerId: offerA, lineNo: 1, qty: '7' }),
      allocate({ offerId: offerB, lineNo: 1, qty: '7' }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409], JSON.stringify(results.map((r) => r.body)));
    const won = results.find((r) => r.status === 200).body;
    assert.equal(results.find((r) => r.status === 409).body.message, 'The quantity exceeds what is left on the line');
    assert.deepEqual([won.qty, won.status, won.lineNo], ['7', 'active', 1]);
    firstA = won.offerId === offerA ? won : (await allocate({ offerId: offerA, lineNo: 2, qty: '4' })).body;
    assert.equal(await active(), firstA === won ? 1 : 2);
  });

  await check('the same key returns the same allocation; the same key with other values is refused', async () => {
    const key = `repeat-${runId}`;
    const left = (await call(buyer, 'GET', base)).body.lines.find((l) => l.lineNo === 1).remainingQty;
    assert.equal(left, '3');
    const first = await allocate({ offerId: offerC, lineNo: 1, qty: '3' }, key);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const again = await allocate({ offerId: offerC, lineNo: 1, qty: '3' }, key);
    assert.deepEqual(again.body, first.body, 'a repeat changes nothing, even with no quantity left');
    assert.equal((await allocate({ offerId: offerC, lineNo: 1, qty: '2' }, key)).status, 409);
    assert.equal((await allocate({ offerId: offerA, lineNo: 1, qty: '1' })).status, 409, 'the line is fully taken');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM request_allocations WHERE idempotency_key = $1', [key])).rows[0].n, 1);
    assert.equal(first.body.lineTotalMinor, '2850');
  });

  await check('the request stays open; the buyer sees the split and the cards of the selected suppliers only', async () => {
    if (!(await call(buyer, 'GET', base)).body.allocations.some((x) => x.offerId === offerB && x.status === 'active')) {
      assert.equal((await allocate({ offerId: offerB, lineNo: 2, qty: '2' })).status, 200);
    }
    const split = (await call(buyer, 'GET', base)).body;
    assert.equal(split.status, 'open');
    assert.deepEqual(split.lines.map((l) => [l.lineNo, l.requestedQty]), [[1, '10'], [2, '4']]);
    const named = split.suppliers.map((s) => s.supplier.contact.email).sort();
    assert.ok(!named.includes('alloc-3@example.test') || split.allocations.some((x) => x.offerId === offerC && x.status === 'active'));
    assert.ok(split.suppliers.every((s) => s.supplier.contact && s.supplierNo >= 1));
    const { rows } = await owner.query('SELECT DISTINCT disclosed_company_id AS id FROM contact_disclosures WHERE request_id = $1 AND viewer_company_id = $2',
      [request, buyerCompany]);
    assert.deepEqual(rows.map((r) => r.id).sort(), split.suppliers.map((s) => s.offerId === offerA ? a.id : s.offerId === offerB ? b.id : c.id).sort());
  });

  await check('each selected supplier reads the buyer contact and only its own lines; the others see nothing yet', async () => {
    for (const s of [a, b, c]) {
      const read = await contacts(s);
      assert.equal(read.status, 200, JSON.stringify(read.body));
      assert.equal(read.body.partial, true);
      assert.equal(read.body.buyer.contact.email, 'alloc-0@example.test');
      // Each own line carries its name and unit, for the screen after the request leaves the feed (migration 061).
      const names = { 1: ['Кабель ВВГнг 3x1,5', 'm'], 2: ['Автомат 16А', 'pcs'] };
      for (const line of read.body.allocations) assert.deepEqual([line.name, line.unit], names[line.lineNo]);
      const text = JSON.stringify(read.body);
      for (const other of [a, b, c].filter((x) => x !== s)) assert.ok(!text.includes(other.id));
      assert.equal(await outcome(s), 'selected');
    }
    const late = await user('supplier-d');
    const lateId = await company(late, 'Поставщик D', { isBuyer: false, isSupplier: true });
    await call(late, 'PUT', `/v1/companies/${lateId}/supplier-profile`, { categories: ['cables'] });
    await call(late, 'PUT', `/v1/companies/${lateId}/contact`, contact(4));
    await offer({ who: late, id: lateId }, offerForm(800, 40000));
    assert.equal((await contacts({ who: late, id: lateId })).status, 404);
    assert.equal(await outcome({ who: late, id: lateId }), null, 'neutral while the request is open');
    assert.notEqual((await call(a.who, 'GET', `/v1/companies/${a.id}/requests/${request}/allocations`)).status, 200);
    assert.notEqual((await call(a.who, 'GET', base)).status, 200);
  });

  await check('while suppliers are selected the request, its revision and the selected offers stay as they are', async () => {
    assert.equal((await call(a.who, 'POST', `/v1/companies/${a.id}/feed/${request}/offer/withdraw`)).status, 409);
    assert.equal((await call(buyer, 'POST', `${requests}/${request}/selection`, { offerId: offerA, consent: true })).status, 409);
    assert.equal((await call(buyer, 'POST', `${requests}/${request}/cancel`)).status, 409);
    assert.equal((await call(buyer, 'POST', `${requests}/${request}/close`, { reason: 'not_needed' })).status, 409);
    assert.equal((await call(buyer, 'POST', `${requests}/${request}/revisions`, requestForm({ title: 'Кабель и автоматы, новая версия' }))).status, 409);
  });

  await check('a cancelled allocation frees its quantity and the supplier loses the buyer contact', async () => {
    const split = (await call(buyer, 'GET', base)).body;
    const target = split.allocations.find((x) => x.offerId === offerC && x.status === 'active');
    const cancel = (id, reason) => call(buyer, 'POST', `${base}/${id}/cancel`, { reason });
    assert.equal((await cancel(target.id, 'x')).body.field, 'reason');
    assert.equal((await cancel(randomUUID(), 'Ошибка выбора')).status, 404);
    const done = await cancel(target.id, 'Ошибка выбора');
    assert.deepEqual([done.status, done.body.status, done.body.cancelReason], [200, 'cancelled', 'Ошибка выбора']);
    assert.equal((await cancel(target.id, 'Ещё раз')).status, 409);
    assert.equal((await contacts(c)).status, 404);
    assert.equal(await outcome(c), null);
    assert.equal((await call(buyer, 'GET', base)).body.lines.find((l) => l.lineNo === 1).remainingQty, '3');
    assert.equal((await allocate({ offerId: offerB, lineNo: 1, qty: '3' })).status, 200);
    await assert.rejects(owner.query('DELETE FROM request_allocations WHERE id = $1', [target.id]), (e) => e.code === 'SM147');
  });

  await check('S2: a decision repeated after a restore is not stopped by chosen suppliers: the choice stays, the rest ends', async () => {
    const { rows: [{ buyer_company_id: buyerCompany }] } = await owner.query('SELECT buyer_company_id FROM purchase_requests WHERE id = $1', [request]);
    const now = async () => (await owner.query(`SELECT (SELECT status || ' ' || coalesce(close_reason, '-') FROM purchase_requests WHERE id = $1) AS request, (SELECT status FROM offers WHERE id = $2) AS offer,
      (SELECT count(*)::int FROM request_allocations WHERE request_id = $1 AND cancelled_at IS NULL) AS chosen`, [request, offerA])).rows[0];
    const was = await now();
    for (const [kind, subject, state] of [['rfq_off', buyerCompany, 'closed supplier_selected'], ['company', buyerCompany, 'closed supplier_selected'], ['rfq_off', a.id, 'open -'], ['company', a.id, 'open -']]) {
      await owner.query('BEGIN');
      try {
        assert.equal((await owner.query('SELECT tombstone_replay($1, $2) AS again', [kind, subject])).rows[0].again, true, kind);
        assert.deepEqual(await now(), { ...was, request: state, offer: 'active' }, kind);
      } finally {
        await owner.query('ROLLBACK');
      }
    }
    assert.deepEqual(await now(), was);
  });

  await check('closing as supplier_selected makes the split final; the others get the neutral outcome', async () => {
    const closed = await call(buyer, 'POST', `${requests}/${request}/close`, { reason: 'supplier_selected' });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(await outcome(a), 'selected');
    assert.equal(await outcome(b), 'selected');
    assert.equal(await outcome(c), 'other_selected');
    assert.equal((await allocate({ offerId: offerA, lineNo: 2, qty: '1' })).status, 409);
    const any = (await call(buyer, 'GET', base)).body.allocations.find((x) => x.status === 'active');
    assert.equal((await call(buyer, 'POST', `${base}/${any.id}/cancel`, { reason: 'Поздно отменять' })).status, 409);
    await app.query('BEGIN');
    try {
      await app.query('SAVEPOINT probe');
      await assert.rejects(app.query('SELECT * FROM request_allocations'), /permission denied/);
      await app.query('ROLLBACK TO SAVEPOINT probe');
    } finally {
      await app.query('ROLLBACK');
    }
  });

  console.log(`RFQ allocation checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
