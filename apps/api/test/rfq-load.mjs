// D5 / TAP-034: load reference for the request critical path, p95 <= 1 s with 20 users at once (ROADMAP D5).
// 10 buyers and 10 suppliers work in parallel: buyers read their requests, offers and comparison and now and then
// publish a request; suppliers read the feed and a request, answer with offers; everybody reads notifications and
// the public feed. Synthetic data only; local database only. Starts the built API itself (email worker off).
// Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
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
const number = (name, fallback) => {
  const value = Number(process.env[name] ?? fallback);
  assert.ok(Number.isFinite(value) && value > 0, `${name} must be a positive number`);
  return value;
};
const port = number('SMPL_RFQ_LOAD_TEST_PORT', 3022);
const durationMs = number('RFQ_LOAD_DURATION_SECONDS', 20) * 1000;
const pairs = number('RFQ_LOAD_PAIRS', 10);
const p95Limit = number('RFQ_LOAD_P95_MS', 1000);
const maxErrorRate = number('RFQ_LOAD_MAX_ERROR_RATE', 0.01);
const origin = `http://127.0.0.1:${port}`;
// Letters only: a run id of digits (12345678) reads as a phone number and the contact filter refuses the text.
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const day = 86400_000;

async function startApi() {
  const output = [];
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off' },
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

const samples = new Map();
let errors = 0;
async function call(who, method, path, body, group) {
  if (body === undefined && method !== 'GET') body = {};
  const started = performance.now();
  let status = 0;
  let parsed;
  try {
    const response = await fetch(origin + path, {
      method,
      headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    status = response.status;
    const text = await response.text();
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    status = 0;
  }
  if (group) {
    const took = performance.now() - started;
    if (!samples.has(group)) samples.set(group, []);
    samples.get(group).push(took);
    if (status === 0 || status >= 500) errors += 1;
  }
  return { status, body: parsed };
}

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`rfq-load-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  return { id, cookie: `smpl_session=${token}` };
}
async function company(who, name, extra = {}) {
  const response = await call(who, 'POST', '/v1/companies', { legalName: `${name} ${runId}`, businessType: 'TOO', ...extra });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const id = response.body.id;
  assert.equal((await call(who, 'PUT', `/v1/companies/${id}/contact`,
    { personName: 'Синтетический контакт', phone: '+77010000000', email: `load-${runId}@example.test` })).status, 200);
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]);
  await owner.query('COMMIT');
  return id;
}
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const requestForm = (n) => ({
  title: `Нагрузка ${runId} ${n}`, categoryCode: 'cables', description: 'Синтетическая заявка для замера',
  neededBy: aktobeDate(14), offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
  items: [{ name: 'Кабель ВВГнг 3x2,5', qty: '100', unit: 'm' }, { name: 'Автомат 16 А', qty: '10', unit: 'pcs' }],
});
const offerForm = () => ({
  deliveryMode: 'delivery', deliveryCostMinor: '500000', leadDays: 3, vatIncluded: true,
  validUntil: new Date(Date.now() + 10 * day).toISOString(),
  items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: String(40000 + Math.floor(Math.random() * 5000)) },
    { lineNo: 2, availability: 'to_order', unitPriceMinor: '250000' }],
});
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

await owner.connect();
const api = await startApi();
try {
  const buyers = [];
  const suppliers = [];
  for (let i = 0; i < pairs; i += 1) {
    const b = await user(`buyer-${i}`);
    b.company = await company(b, `Покупатель ${i}`);
    b.requests = [];
    for (let n = 0; n < 2; n += 1) {
      const made = (await call(b, 'POST', `/v1/companies/${b.company}/requests`, requestForm(`${i}-${n}`))).body;
      assert.equal((await call(b, 'POST', `/v1/companies/${b.company}/requests/${made.id}/publish`)).body.status, 'open');
      b.requests.push(made.id);
    }
    buyers.push(b);
    const s = await user(`supplier-${i}`);
    s.company = await company(s, `Поставщик ${i}`, { isBuyer: false, isSupplier: true });
    assert.equal((await call(s, 'PUT', `/v1/companies/${s.company}/supplier-profile`, { categories: ['cables'], serviceArea: 'region' })).status, 200);
    s.answered = new Set();
    suppliers.push(s);
  }

  const stopAt = Date.now() + durationMs;
  let published = 0;
  let offered = 0;
  async function buyerLoop(b, i) {
    let round = 0;
    while (Date.now() < stopAt) {
      const base = `/v1/companies/${b.company}/requests`;
      const id = b.requests[round % b.requests.length];
      await call(b, 'GET', base, undefined, 'buyer: list requests');
      await call(b, 'GET', `${base}/${id}`, undefined, 'buyer: request');
      await call(b, 'GET', `${base}/${id}/comparison`, undefined, 'buyer: comparison');
      await call(b, 'GET', `${base}/${id}/offers`, undefined, 'buyer: offers');
      await call(b, 'GET', '/v1/rfq/notifications', undefined, 'notifications');
      if (round % 8 === 7) {
        const made = await call(b, 'POST', base, requestForm(`${i}-r${round}`), 'buyer: create request');
        if (made.body?.id) {
          const done = await call(b, 'POST', `${base}/${made.body.id}/publish`, undefined, 'buyer: publish');
          if (done.body?.status === 'open') { b.requests.push(made.body.id); published += 1; }
        }
      }
      round += 1;
    }
  }
  async function supplierLoop(s) {
    while (Date.now() < stopAt) {
      const base = `/v1/companies/${s.company}/feed`;
      const feed = await call(s, 'GET', base, undefined, 'supplier: feed');
      const mine = (feed.body?.items ?? []).filter((item) => item.title?.includes(runId));
      const target = mine.find((item) => !s.answered.has(item.id)) ?? mine[0];
      if (target) {
        await call(s, 'GET', `${base}/${target.id}`, undefined, 'supplier: request');
        if (!s.answered.has(target.id)) {
          const sent = await call(s, 'PUT', `${base}/${target.id}/offer`, offerForm(), 'supplier: send offer');
          if (sent.status === 200) { s.answered.add(target.id); offered += 1; }
        }
      }
      await call(s, 'GET', '/v1/rfq/notifications', undefined, 'notifications');
      await call(null, 'GET', '/v1/public/requests', undefined, 'public feed');
    }
  }
  await Promise.all([...buyers.map(buyerLoop), ...suppliers.map(supplierLoop)]);

  const all = [...samples.values()].flat();
  const rows = [...samples.entries()].map(([group, values]) => ({
    group, count: values.length, p50: Math.round(percentile(values, 50)), p95: Math.round(percentile(values, 95)),
  })).sort((a, b) => b.p95 - a.p95);
  console.table(rows);
  const p95 = Math.round(percentile(all, 95));
  const errorRate = errors / all.length;
  console.log(`users ${pairs * 2}, ${Math.round(durationMs / 1000)} s, requests ${all.length}, p95 ${p95} ms, `
    + `errors ${errors} (${(errorRate * 100).toFixed(2)} %), new requests published ${published}, offers sent ${offered}`);
  assert.ok(offered > 0, 'suppliers answered during the run');
  assert.ok(p95 <= p95Limit, `p95 ${p95} ms is above ${p95Limit} ms`);
  for (const row of rows) assert.ok(row.p95 <= p95Limit * 2, `${row.group}: p95 ${row.p95} ms`);
  assert.ok(errorRate <= maxErrorRate, `error rate ${errorRate}`);
  console.log(`RFQ load passed: p95 ${p95} ms <= ${p95Limit} ms with ${pairs * 2} users (D5).`);
} finally {
  api.kill();
  await owner.end();
}
