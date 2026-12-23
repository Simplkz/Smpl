// TAP-077: the free, monthly and yearly plans of suppliers. Synthetic data only; local database only. Starts the built API itself.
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
const port = Number(process.env.SMPL_PLANS_TEST_PORT ?? 3037);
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
  const hash = createHash('sha256').update(token).digest();
  const { rows: [{ id }] } = await owner.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`plans-${label}-${runId}@example.test`],
  );
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  return { id, hash, cookie: `smpl_session=${token}` };
}

async function moderator(label) {
  const who = await user(label);
  await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [who.id]);
  await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [who.id]);
  await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [who.hash, who.id]);
  return who;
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

async function approve(companyId) {
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [companyId]);
  await owner.query('COMMIT');
}

const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const requestForm = (changes = {}) => ({
  title: 'Кабель для склада',
  categoryCode: 'cables',
  neededBy: aktobeDate(14),
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
  items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '100', unit: 'm' }],
  ...changes,
});
const offerForm = (price) => ({
  deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true,
  validUntil: new Date(Date.now() + 10 * day).toISOString(),
  items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: String(price) }],
});
const contact = { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' };

await owner.connect();
await app.connect();
const api = await startApi();
try {
  const op = await moderator('operator');
  const buyer = await user('buyer');
  const buyerCompany = await company(buyer, 'Тариф покупатель');
  await approve(buyerCompany);
  await call(buyer, 'PUT', `/v1/companies/${buyerCompany}/contact`, contact);
  const make = async (label) => {
    const who = await user(label);
    const id = await company(who, `Тариф ${label}`, { isBuyer: false, isSupplier: true });
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/supplier-profile`, { categories: ['cables'] })).status, 200);
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/contact`, contact)).status, 200);
    return { who, id, plan: async () => (await call(who, 'GET', `/v1/companies/${id}/plan`)).body, choose: (period) => call(who, 'PUT', `/v1/companies/${id}/plan`, { period }),
      answer: (request, price = 1000) => call(who, 'PUT', `/v1/companies/${id}/feed/${request}/offer`, offerForm(price)) };
  };
  const a = await make('a');
  const b = await make('b');
  const requests = [];
  for (let i = 0; i < 9; i += 1) {
    const { body } = await call(buyer, 'POST', `/v1/companies/${buyerCompany}/requests`, requestForm({ title: `Кабель для склада ${'абвгдежзи'[i]}` }));
    requests.push((await call(buyer, 'POST', `/v1/companies/${buyerCompany}/requests/${body.id}/publish`)).body.id);
  }
  assert.ok(requests.every(Boolean));
  const monthsFromNow = (at) => Math.round((new Date(at) - Date.now()) / (day * 30.4));

  await check('readiness requires the supplier plans migration', async () => {
    const version = '090_supplier_plans.sql';
    const { rows: [migration] } = await owner.query(
      'DELETE FROM smpl_schema_migrations WHERE version = $1 RETURNING applied_at', [version],
    );
    assert.ok(migration, 'expected the plans migration');
    try {
      assert.equal((await fetch(origin + '/health/ready')).status, 503);
    } finally {
      await owner.query('INSERT INTO smpl_schema_migrations (version, applied_at) VALUES ($1, $2)', [version, migration.applied_at]);
    }
    assert.equal((await fetch(origin + '/health/ready')).status, 200);
  });

  await check('switched off: nothing is limited, nothing is shown, no plan can be chosen', async () => {
    assert.deepEqual(await a.plan(), { enabled: false });
    assert.equal((await a.choose('month')).status, 404);
    for (const request of requests.slice(0, 6)) assert.equal((await b.answer(request)).status, 200);
  });
  await owner.query('UPDATE plan_settings SET enabled = true');

  await check('the free plan: five new answers a month, a change of an offer is not one; a buyer has no plan and no limit', async () => {
    const first = await a.plan();
    assert.deepEqual([first.enabled, first.active, first.period, first.used, first.limit, first.month, first.year],
      [true, false, null, 0, 5, { priceMinor: '990000', freeMonths: 1 }, { priceMinor: '9900000', freeMonths: 3 }]);
    for (const request of requests.slice(0, 4)) assert.equal((await a.answer(request)).status, 200);
    // Two at once for the last place: one of them passes.
    const both = await Promise.all([a.answer(requests[4]), a.answer(requests[5])]);
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 429]);
    const refused = both.find((x) => x.status === 429);
    assert.equal(refused.body.quota, 'plan');
    assert.equal((await a.answer(requests[0], 900)).status, 200, 'an offer already sent can be changed');
    assert.equal((await a.plan()).used, 5);
    // A withdrawn offer keeps its place: otherwise the limit means nothing.
    assert.equal((await call(a.who, 'POST', `/v1/companies/${a.id}/feed/${requests[1]}/offer/withdraw`)).status, 200);
    assert.equal((await a.answer(requests[6])).status, 429);
    // Last month does not count.
    await owner.query("UPDATE offers SET created_at = created_at - interval '32 days' WHERE supplier_company_id = $1", [a.id]);
    assert.equal((await a.plan()).used, 0);
    await owner.query("UPDATE offers SET created_at = created_at + interval '32 days' WHERE supplier_company_id = $1", [a.id]);
    assert.deepEqual((await call(buyer, 'GET', `/v1/companies/${buyerCompany}/plan`)).body, { enabled: false });
    assert.equal((await call(buyer, 'PUT', `/v1/companies/${buyerCompany}/plan`, { period: 'month' })).status, 409);
  });

  await check('a month is free with the monthly plan, three with the yearly one, once for a company; only the owner or an administrator chooses', async () => {
    assert.equal((await a.choose('week')).body.field, 'period');
    assert.equal((await call(b.who, 'PUT', `/v1/companies/${a.id}/plan`, { period: 'year' })).status, 404, 'a stranger');
    const colleague = await user('colleague');
    await owner.query('BEGIN'); await owner.query("SET LOCAL session_replication_role = replica");
    await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')", [a.id, colleague.id]);
    await owner.query("INSERT INTO service_roles (company_id, user_id, service, role) VALUES ($1, $2, 'rfq', 'sales')", [a.id, colleague.id]);
    await owner.query('COMMIT');
    assert.equal((await call(colleague, 'GET', `/v1/companies/${a.id}/plan`)).status, 200);
    assert.equal((await call(colleague, 'PUT', `/v1/companies/${a.id}/plan`, { period: 'year' })).status, 403, 'a salesperson only looks');
    const month = (await a.choose('month')).body;
    assert.deepEqual([month.active, month.paid, month.period, monthsFromNow(month.until)], [true, false, 'month', 1]);
    assert.equal((await a.answer(requests[6])).status, 200, 'no limit in the free period');
    const year = (await a.choose('year')).body;
    assert.deepEqual([year.period, monthsFromNow(year.until)], ['year', 3]);
    assert.equal((await a.choose('year')).body.until, year.until, 'choosing again adds nothing');
    // Four months later: the free period is over, a new choice does not start another one.
    await owner.query("UPDATE company_plans SET trial_from = trial_from - interval '4 months', trial_until = trial_until - interval '4 months' WHERE company_id = $1", [a.id]);
    for (const period of ['month', 'year']) assert.equal((await a.choose(period)).body.active, false, period);
  });

  await check('after a plan ends the company is on the free one again, with its five answers', async () => {
    await owner.query("UPDATE company_plans SET trial_from = now() - interval '3 months 1 minute', trial_until = now() - interval '1 minute' WHERE company_id = $1", [a.id]);
    await owner.query("UPDATE offers SET created_at = created_at - interval '2 minutes' WHERE supplier_company_id = $1", [a.id]);
    const state = await a.plan();
    assert.deepEqual([state.active, state.used, state.limit], [false, 0, 5]);
    assert.equal((await a.answer(requests[7])).status, 200);
    assert.equal((await a.plan()).used, 1);
  });

  await check('the operator records a payment once; paid time follows what is left', async () => {
    const record = (who, id, body) => call(who, 'POST', `/v1/moderation/plans/${id}`, body);
    assert.equal((await call(a.who, 'GET', '/v1/moderation/plans')).status, 403);
    assert.equal((await record(a.who, a.id, { period: 'month', reference: 'ПП 1' })).status, 403);
    assert.equal((await record(op, b.id, { period: 'month', reference: 'ПП 1' })).status, 404, 'the company has chosen nothing');
    assert.equal((await record(op, a.id, { period: 'month', reference: 'х' })).body.field, 'reference');
    assert.equal((await record(op, a.id, { period: 'day', reference: 'ПП 1' })).body.field, 'period');
    const paid = await record(op, a.id, { period: 'month', reference: `ПП 1 ${runId}` });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.equal(monthsFromNow(paid.body.until), 1);
    assert.equal((await record(op, a.id, { period: 'month', reference: `ПП 1 ${runId}` })).status, 409, 'the same document twice');
    assert.equal(monthsFromNow((await record(op, a.id, { period: 'year', reference: `ПП 2 ${runId}` })).body.until), 13);
    const state = await a.plan();
    assert.deepEqual([state.active, state.paid, state.period], [true, true, 'year']);
    assert.equal((await a.choose('month')).body.until, state.until, 'a later choice does not touch what is paid');
    const listed = (await call(op, 'GET', '/v1/moderation/plans')).body;
    assert.deepEqual(listed.items.filter((x) => x.companyId === a.id).map((x) => [x.active, x.paid, x.lastReference]), [[true, true, `ПП 2 ${runId}`]]);
    const { rows } = await owner.query('SELECT amount_minor::text AS amount FROM plan_payments WHERE company_id = $1 ORDER BY recorded_at', [a.id]);
    assert.deepEqual(rows.map((x) => x.amount), ['990000', '9900000']);
    const { rows: [audit] } = await owner.query("SELECT count(*)::int AS n FROM moderator_audit WHERE actor_user_id = $1 AND action = 'subscription_payment' AND outcome = 'succeeded'", [op.id]);
    assert.equal(audit.n, 2);
  });

  await check('the tables are closed to the application', async () => {
    for (const table of ['plan_settings', 'company_plans', 'plan_payments']) await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/);
    for (const call of ["plan_used('" + a.id + "')", "plan_until('" + a.id + "')"]) await assert.rejects(app.query(`SELECT ${call}`), /permission denied/);
  });
  console.log(`Supplier plan checks passed: ${passed}.`);
} finally {
  // Other suites on the same database work without plans.
  await owner.query('UPDATE plan_settings SET enabled = false');
  api.kill();
  await owner.end();
  await app.end();
}
