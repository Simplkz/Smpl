// C7 / TAP-027: reports, company blocks, offer access by report, liquidity counters, audit.
// Synthetic data only; local database only. Starts the built API itself.
// Needs MIGRATION_DATABASE_URL (owner role), DATABASE_URL (smpl_app) and MODERATOR_MFA_KEY.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_RFQ_TRUST_TEST_PORT ?? 3019);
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
    [`rfq-trust-${label}-${runId}@example.test`],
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
  const buyerCompany = await company(buyer, 'Склад покупатель');
  await approve(buyerCompany);
  assert.equal((await call(buyer, 'PUT', `/v1/companies/${buyerCompany}/contact`, contact)).status, 200);
  const suppliers = {};
  for (const name of ['a', 'b', 'c']) {
    const who = await user(`supplier-${name}`);
    const id = await company(who, `Поставщик ${name.toUpperCase()}`, { isBuyer: false, isSupplier: true });
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/supplier-profile`, { categories: [name === 'c' ? 'tools' : 'cables'] })).status, 200);
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/contact`, contact)).status, 200);
    suppliers[name] = { who, id };
  }
  const { a, b, c } = suppliers;
  const requests = `/v1/companies/${buyerCompany}/requests`;
  const made = await call(buyer, 'POST', requests, requestForm());
  const request = (await call(buyer, 'POST', `${requests}/${made.body.id}/publish`)).body.id;
  const offerA = (await call(a.who, 'PUT', `/v1/companies/${a.id}/feed/${request}/offer`, offerForm(1000))).body.id;
  const offerB = (await call(b.who, 'PUT', `/v1/companies/${b.id}/feed/${request}/offer`, offerForm(900))).body.id;
  assert.ok(offerA && offerB);
  const report = (who, companyId, body) => call(who, 'POST', `/v1/companies/${companyId}/reports`, body);
  let reportOnA;
  let reportOnRequest;

  await check('TAP-145 the pilot counts only the companies put into it, from that day, without names; plans are one list and charge nobody', async () => {
    assert.equal((await call(buyer, 'GET', '/v1/moderation/pilot')).status, 403);
    const before = (await call(op, 'GET', '/v1/moderation/pilot')).body;
    assert.deepEqual([before.companies, before.requests, before.offers, before.active30Days, before.since], [0, 0, 0, 0, null], 'what tests and a demo have made is not a pilot');
    assert.deepEqual(before.plans.map((x) => [x.code, x.priceMinor, x.approved]), [['rfq_basic', '0', true], ['supplier_pro', '990000', true], ['intelligence_basic', '0', false],
      ['intelligence_pro', '2990000', false], ['intelligence_business', '4990000', false], ['enterprise', null, false]]);
    await assert.rejects(app.query('SELECT * FROM pilot_companies'), /permission denied/);
    await owner.query('INSERT INTO pilot_companies (company_id) VALUES ($1)', [buyerCompany]);
    assert.equal((await call(op, 'GET', '/v1/moderation/pilot')).body.requests, 0, 'nothing from before the day of joining');
    await owner.query("UPDATE pilot_companies SET joined_at = now() - interval '1 day'");
    const x = (await call(op, 'GET', '/v1/moderation/pilot')).body;
    assert.ok(x.companies === 1 && x.requests >= 1 && x.offers === 2 && x.active30Days === 1 && x.cameBack === 0 && x.paidCalls === 0, JSON.stringify({ ...x, plans: undefined }));
    assert.deepEqual(x.requestToDecision, { n: 0, hours: null }, 'no median without cases');
    assert.ok(!JSON.stringify(x).includes(runId) && !JSON.stringify(x).includes(buyerCompany), 'no names or ids');
    await owner.query('BEGIN');
    try {
      await owner.query(readFileSync('migrations/rollback/112_pilot.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/112_pilot.sql', 'utf8'));
    } finally { await owner.query('ROLLBACK'); }
    await owner.query('DELETE FROM pilot_companies');
  });

  await check('companies report only what they can see, never naming a company themselves', async () => {
    const filed = await report(buyer, buyerCompany, { offerId: offerA, category: 'contacts', details: 'В пояснении к аналогу оставлен телефон' });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    assert.equal(filed.body.created, true);
    reportOnA = filed.body.id;
    assert.deepEqual((await report(buyer, buyerCompany, { offerId: offerA, category: 'spam', details: 'Повторная жалоба на то же' })).body,
      { id: reportOnA, status: 'open', created: false }, 'one open report per target');
    const fromA = await report(a.who, a.id, { requestId: request, category: 'fake', details: 'Похоже, заявка выдуманная' });
    assert.equal(fromA.status, 201);
    reportOnRequest = fromA.body.id;
    assert.equal((await report(a.who, a.id, { offerId: offerB, category: 'spam', details: 'Чужое предложение не видно' })).status, 404);
    assert.equal((await report(c.who, c.id, { requestId: request, category: 'spam', details: 'Заявка не моей категории' })).status, 404);
    assert.equal((await report(buyer, buyerCompany, { requestId: request, category: 'spam', details: 'Жалоба на свою заявку' })).status, 404);
    assert.equal((await report(buyer, buyerCompany, { offerId: offerB, category: 'bogus', details: 'Неверная категория жалобы' })).body.field, 'category');
    assert.equal((await report(buyer, buyerCompany, { offerId: offerB, category: 'spam', details: 'коротко' })).body.field, 'details');
    assert.equal((await report(buyer, buyerCompany, { offerId: offerB, requestId: request, category: 'spam', details: 'Две цели сразу' })).body.field, 'target');
    assert.equal((await report(buyer, buyerCompany, { companyId: b.id, category: 'spam', details: 'Компания напрямую' })).body.field, 'companyId');
    const mine = (await call(a.who, 'GET', `/v1/companies/${a.id}/reports`)).body.items;
    assert.deepEqual(mine.map((r) => [r.id, r.status, r.category]), [[reportOnRequest, 'open', 'fake']]);
    assert.ok(!JSON.stringify(mine).includes('Склад покупатель') && !JSON.stringify(mine).includes(buyerCompany));
    // At most 10 reports a day per company.
    for (let i = 0; i < 9; i += 1) {
      await owner.query(`INSERT INTO abuse_reports (reporter_company_id, reporter_user_id, subject_company_id, request_id, category, details,
        status, decision_reason, decided_by, decided_at) VALUES ($1, $2, $3, $4, 'spam', 'Синтетическая жалоба', 'dismissed', 'тест', $2, now())`,
        [buyerCompany, buyer.id, b.id, request]);
    }
    const limited = await report(buyer, buyerCompany, { offerId: offerB, category: 'spam', details: 'Одиннадцатая жалоба за день' });
    assert.equal(limited.status, 409);
  });

  await check('moderators see the report queue, not the offer content', async () => {
    assert.equal((await call(buyer, 'GET', '/v1/moderation/reports')).status, 403);
    assert.equal((await call(op, 'GET', '/v1/moderation/reports?status=whatever')).status, 400);
    const queue = await call(op, 'GET', '/v1/moderation/reports');
    assert.equal(queue.status, 200);
    const entry = queue.body.items.find((r) => r.id === reportOnA);
    assert.deepEqual([entry.target, entry.offerId, entry.subject.companyId, entry.reporter.companyId, entry.subject.blocked],
      ['offer', offerA, a.id, buyerCompany, false]);
    const text = JSON.stringify(queue.body.items);
    assert.ok(!text.includes('unitPriceMinor') && !text.includes('totalMinor') && !text.includes('"items"'), 'no offer content in the queue');
  });

  await check('an offer is read only for an open report about it, with a reason, and every read is logged', async () => {
    const access = (offer, body) => call(op, 'POST', `/v1/moderation/offers/${offer}/access`, body);
    const reason = 'Проверяю жалобу на контакты в предложении';
    assert.equal((await access(offerA, { reason })).body.field, 'reportId');
    assert.equal((await access(offerA, { reportId: reportOnRequest, reason })).status, 404, 'a report about the request is not a task for the offer');
    assert.equal((await access(offerB, { reportId: reportOnA, reason })).status, 404, 'another offer');
    assert.equal((await access(offerA, { reportId: reportOnA, reason: 'надо' })).body.field, 'reason');
    assert.equal((await call(buyer, 'POST', `/v1/moderation/offers/${offerA}/access`, { reportId: reportOnA, reason })).status, 403);
    const read = await access(offerA, { reportId: reportOnA, reason });
    assert.equal(read.status, 200);
    assert.equal(read.body.id, offerA);
    assert.equal(read.body.items[0].unitPriceMinor, '1000');
    const { rows } = await owner.query('SELECT moderator_user_id, report_id, reason FROM offer_access_log WHERE offer_id = $1', [offerA]);
    assert.deepEqual(rows, [{ moderator_user_id: op.id, report_id: reportOnA, reason }]);
  });

  await check('a resolved report can hide the offer; it leaves the buyer views and cannot come back', async () => {
    const decide = (id, body) => call(op, 'POST', `/v1/moderation/reports/${id}/decision`, body);
    assert.equal((await decide(reportOnA, { decision: 'dismiss', reason: 'Нет нарушения', hideOffer: true })).body.field, 'decision');
    assert.equal((await decide(reportOnA, { decision: 'resolve', reason: 'x' })).body.field, 'reason');
    const decided = await decide(reportOnA, { decision: 'resolve', reason: 'Контакты в тексте предложения', hideOffer: true });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.deepEqual([decided.body.status, decided.body.offerHidden, decided.body.companyBlocked], ['resolved', true, null]);
    assert.equal((await decide(reportOnA, { decision: 'dismiss', reason: 'Повторно' })).status, 409);
    const own = (await call(a.who, 'GET', `/v1/companies/${a.id}/feed/${request}/offer`)).body;
    assert.deepEqual([own.status, own.moderationReason], ['hidden', 'Контакты в тексте предложения']);
    assert.equal((await call(a.who, 'PUT', `/v1/companies/${a.id}/feed/${request}/offer`, offerForm(990))).status, 409, 'no way back by a new version');
    assert.deepEqual((await call(buyer, 'GET', `${requests}/${request}/offers`)).body.items.map((o) => o.id), [offerB]);
    assert.deepEqual((await call(buyer, 'GET', `${requests}/${request}/comparison`)).body.offers.map((o) => o.supplierNo), [2]);
    assert.equal((await call(buyer, 'POST', `${requests}/${request}/selection`, { offerId: offerA, consent: true })).status, 404);
    assert.deepEqual((await call(buyer, 'GET', `/v1/companies/${buyerCompany}/reports`)).body.items.find((r) => r.id === reportOnA).status, 'resolved');
  });

  await check('a blocked company cannot act; its requests leave the feed and its offers are hidden', async () => {
    assert.equal((await call(op, 'POST', `/v1/moderation/companies/${b.id}/block`, {})).body.field, 'reason');
    const blocked = await call(op, 'POST', `/v1/moderation/companies/${b.id}/block`, { reason: 'Массовые фиктивные предложения' });
    assert.deepEqual(blocked.body, { companyId: b.id, result: 'blocked' });
    assert.equal((await call(op, 'POST', `/v1/moderation/companies/${b.id}/block`, { reason: 'Ещё раз' })).body.result, 'already');
    assert.equal((await call(b.who, 'GET', `/v1/companies/${b.id}/feed`)).status, 403);
    const { rows: [hiddenB] } = await owner.query('SELECT status, hidden_reason FROM offers WHERE id = $1', [offerB]);
    assert.deepEqual(hiddenB, { status: 'hidden', hidden_reason: 'company_blocked' });
    assert.deepEqual((await call(buyer, 'GET', `${requests}/${request}/offers`)).body.items, []);
    // The buyer blocked through a report decision: its request leaves the feed, it cannot act, until unblocked.
    const decided = await call(op, 'POST', `/v1/moderation/reports/${reportOnRequest}/decision`,
      { decision: 'resolve', reason: 'Заявка не настоящая', blockCompany: true });
    assert.deepEqual([decided.body.companyBlocked, decided.body.subjectCompanyId], ['blocked', buyerCompany]);
    assert.ok(!(await call(a.who, 'GET', `/v1/companies/${a.id}/feed`)).body.items.some((r) => r.id === request));
    assert.equal((await call(a.who, 'GET', `/v1/companies/${a.id}/feed/${request}`)).status, 404);
    assert.equal((await call(buyer, 'POST', requests, requestForm())).status, 403);
    assert.equal((await call(op, 'POST', `/v1/moderation/companies/${buyerCompany}/unblock`, {})).body.field, 'reason');
    const lifted = await call(op, 'POST', `/v1/moderation/companies/${buyerCompany}/unblock`, { reason: 'Проверили документы' });
    assert.equal(lifted.body.result, 'unblocked');
    assert.equal((await call(op, 'POST', `/v1/moderation/companies/${buyerCompany}/unblock`, { reason: 'Повторно' })).body.result, 'already');
    assert.ok((await call(a.who, 'GET', `/v1/companies/${a.id}/feed`)).body.items.some((r) => r.id === request));
    assert.equal((await call(buyer, 'POST', requests, requestForm())).status, 201);
    const { rows: history } = await owner.query('SELECT reason, lift_reason FROM company_blocks WHERE company_id = $1', [buyerCompany]);
    assert.deepEqual(history, [{ reason: 'Заявка не настоящая', lift_reason: 'Проверили документы' }], 'the history stays');
  });

  await check('liquidity counters are aggregates for moderators only', async () => {
    assert.equal((await call(buyer, 'GET', '/v1/moderation/metrics')).status, 403);
    const metrics = await call(op, 'GET', '/v1/moderation/metrics');
    assert.equal(metrics.status, 200);
    const m = metrics.body;
    assert.ok(m.requests.published >= 1 && m.requests.last7Days >= 1 && m.requests.open >= 1, JSON.stringify(m.requests));
    assert.ok(m.offers.requestsWithOffer <= m.requests.published);
    assert.ok(m.companies.blocked >= 1 && m.companies.suppliers >= 3);
    assert.ok(Array.isArray(m.categories30Days) && m.categories30Days.some((x) => x.code === 'cables'));
    const text = JSON.stringify(m);
    assert.ok(!text.includes(runId) && !text.includes(buyerCompany), 'no company names or ids');
  });

  await check('TAP-145 an offer hidden by a moderator is no longer counted for the pilot', async () => {
    await owner.query("INSERT INTO pilot_companies (company_id, joined_at) VALUES ($1, now() - interval '1 day')", [buyerCompany]);
    assert.equal((await call(op, 'GET', '/v1/moderation/pilot')).body.offers, 0);
    await owner.query('DELETE FROM pilot_companies');
  });

  await check('every moderator action is in the audit log; the new tables are closed to the application role', async () => {
    const { rows } = await owner.query("SELECT action, outcome, target_id FROM moderator_audit WHERE actor_user_id = $1 ORDER BY id", [op.id]);
    const actions = rows.map((r) => `${r.action}:${r.outcome}`);
    for (const expected of ['report_queue:succeeded', 'offer_view:succeeded', 'report_decision:succeeded', 'company_block:succeeded',
      'company_block:unchanged', 'company_unblock:succeeded', 'company_unblock:unchanged', 'metrics_view:succeeded']) {
      assert.ok(actions.includes(expected), expected);
    }
    assert.ok(rows.some((r) => r.action === 'offer_view' && r.target_id === offerA));
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [buyer.id, buyerCompany]);
      for (const table of ['abuse_reports', 'company_blocks', 'offer_access_log']) {
        await app.query('SAVEPOINT probe');
        await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/);
        await app.query('ROLLBACK TO SAVEPOINT probe');
      }
      await app.query('SAVEPOINT probe');
      await assert.rejects(app.query('SELECT public.rfq_block_company($1, $2)', [b.id, 'Попытка без модератора']), (e) => e.code === 'SM144');
      await app.query('ROLLBACK TO SAVEPOINT probe');
    } finally {
      await app.query('ROLLBACK');
    }
    await assert.rejects(owner.query('DELETE FROM offer_access_log'), (e) => e.code === 'SM147');
  });

  console.log(`RFQ trust checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
