// TAP-191: purchases of 10 and 50 lines with ten offers each: how long the buyer waits for the comparison, the count of the ways to buy and the
// decision. 100 and 500 lines are more than one request takes: a clear refusal and not a mistake. Synthetic data, a local database, own API.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
for (const url of [ownerUrl, appUrl]) assert.ok(url && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_LINES_TEST_PORT ?? 3096), origin = `http://127.0.0.1:${port}`, day = 86400_000, SELLERS = 10, LIMIT_MS = 1500;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
async function call(who, method, path, body) {
  const at = performance.now();
  const response = await fetch(origin + path, { method, signal: AbortSignal.timeout(20000), headers: { Origin: origin, Cookie: who.cookie, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  const text = await response.text();
  return { status: response.status, text, body: text && response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : undefined, ms: Math.round(performance.now() - at) };
}
const fine = (x) => { assert.ok(x.status >= 200 && x.status < 300, `${x.status} ${x.text.slice(0, 400)}`); return x; };
async function company(label, sides) {
  const token = randomBytes(32).toString('base64url'), who = { cookie: `smpl_session=${token}` };
  const { rows: [{ id: userId }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`lines-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), userId]);
  const { id } = fine(await call(who, 'POST', '/v1/companies', { legalName: `ТЕСТ ${label} ${runId}`, businessType: 'TOO', ...sides })).body;
  const own = (method, path, body) => call(who, method, `/v1/companies/${id}/${path}`, body);
  fine(await own('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' }));
  await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]); await owner.query('COMMIT');
  if (sides.isSupplier) fine(await own('PUT', 'supplier-profile', { categories: ['cables'], delivery: true }));
  return own;
}

await owner.connect();
const output = [];
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', OFFICIAL_RATES: 'off', OFFICIAL_PRICES: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (chunk) => output.push(chunk)); api.stderr.on('data', (chunk) => output.push(chunk));
try {
  for (let i = 0; !(await fetch(origin + '/health/ready').then((r) => r.ok, () => false)); i += 1) { assert.ok(i < 100 && api.exitCode === null, 'the API started'); await delay(200); }
  await owner.query('UPDATE deal_settings SET enabled = true; UPDATE research_settings SET enabled = true');
  const buyer = await company('buyer', { isBuyer: true, isSupplier: false }), sellers = [];
  for (let i = 0; i < SELLERS; i += 1) sellers.push(await company(`seller${i}`, { isBuyer: false, isSupplier: true }));
  const form = (n) => ({ title: `Закупка ${n} ${runId}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 5 * day).toISOString(), partialAllowed: true,
    items: Array.from({ length: n }, (_, i) => ({ name: `Кабель ${i + 1}`, qty: String(10 + i), unit: 'm' })) });
  for (const n of [10, 50]) {
    const saved = fine(await buyer('POST', 'requests', form(n))), { id } = saved.body;
    const seen = { save: saved.ms, publish: fine(await buyer('POST', `requests/${id}/publish`)).ms };
    const sent = [];
    for (const [s, seller] of sellers.entries()) sent.push(fine(await seller('PUT', `feed/${id}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: String(s * 100000), leadDays: 1 + s, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), requestRevision: 1,
      items: Array.from({ length: n }, (_, i) => ({ lineNo: i + 1, availability: 'in_stock', unitPriceMinor: String(10000 + ((s * 37 + i * 101) % 900)) })) })).ms);
    seen.offer = Math.max(...sent);
    const rules = { verified: false, noPrepay: false, pickup: false, maxDays: null, analogs: [] };
    seen.offers = fine(await buyer('GET', `requests/${id}/offers`)).ms;
    seen.comparison = fine(await buyer('GET', `requests/${id}/comparison`)).ms;
    const counted = fine(await buyer('POST', `requests/${id}/decision/options`, { rules })), { totalMinor } = counted.body.options.cheapest;
    seen.options = counted.ms;
    // The cheapest way, by a plain count over the same prices: each line from whoever is cheaper, with each used supplier's delivery. It can only be as good or better.
    const single = Math.min(...sellers.map((_, s) => s * 100000 + Array.from({ length: n }, (_x, i) => (10000 + ((s * 37 + i * 101) % 900)) * (10 + i)).reduce((a, b) => a + b, 0)));
    assert.ok(Number(totalMinor) <= single, 'never dearer than the best single supplier');
    const again = fine(await buyer('POST', `requests/${id}/decision/options`, { rules }));
    assert.deepEqual(again.body.options, counted.body.options, 'the same data gives the same answer');
    const decision = fine(await buyer('POST', `requests/${id}/decision`, { kind: 'cheapest', rules, totalMinor }));
    seen.decision = decision.ms;
    seen.pdf = fine(await buyer('GET', `requests/${id}/decision/${decision.body.decision.no}/report.pdf?lang=ru`)).ms;
    console.log(`${n} lines, ${SELLERS} offers, ms: ${JSON.stringify(seen)}`);
    for (const [what, ms] of Object.entries(seen)) assert.ok(ms < LIMIT_MS * (what === 'pdf' ? 3 : 1), `${what} of ${n} lines took ${ms} ms`);
  }
  for (const n of [51, 100, 500]) {
    const x = await buyer('POST', 'requests', form(n));
    assert.deepEqual([x.status, x.body.field], [400, 'items'], `${n} lines: ${x.text.slice(0, 200)}`);
  }
  console.log('PASS 51, 100 and 500 lines are refused by name of the field');
} catch (error) {
  console.error('FAIL', error);
  console.error(Buffer.concat(output).toString().split('\n').filter((x) => !/Mapped|RouterExplorer|RoutesResolver|InstanceLoader/.test(x)).join('\n').slice(-3000));
  process.exitCode = 1;
} finally {
  await owner.query('ROLLBACK').catch(() => {});
  await owner.query('UPDATE deal_settings SET enabled = false; UPDATE research_settings SET enabled = false').catch(() => {}); // the next suite may share the database
  api.kill(); await owner.end();
}
