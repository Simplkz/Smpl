// T-004 (B1): pilot intake of landing requests. Synthetic data only; local database only.
// Starts the built API itself: once with the intake off, once with PILOT_INTAKE=on.
// Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app) on a migrated database.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';

const run = promisify(execFile);
const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_PILOT_TEST_PORT ?? 3012);
const origin = `http://127.0.0.1:${port}`;
// Letters only: a run id of digits (12345678) reads as a phone number and the contact filter refuses the text.
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
const results = [];

async function check(name, body) {
  await resetRateLimit();
  await body();
  results.push(name);
  console.log('PASS ' + name);
}

async function startApi(env) {
  const output = [];
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) assert.fail('API exited: ' + Buffer.concat(output).toString());
    const ready = await fetch(origin + '/health/ready').then((r) => r.ok, () => false);
    if (ready) return { child, log: () => Buffer.concat(output).toString() };
    await delay(200);
  }
  child.kill();
  assert.fail('API did not become ready');
}

async function stopApi(api) {
  api.child.kill();
  await new Promise((resolve) => (api.child.exitCode !== null || api.child.signalCode !== null ? resolve() : api.child.once('exit', resolve)));
}

async function post(body, headers = {}) {
  const response = await fetch(origin + '/v1/pilot/leads', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

async function pilot(...args) {
  const { stdout } = await run(process.execPath, ['dist/pilot.js', ...args], { env: process.env });
  return stdout;
}

function aktobeDate(offsetDays) {
  return new Date(Date.now() + 5 * 3600_000 + offsetDays * 86400_000).toISOString().slice(0, 10);
}

async function resetRateLimit(addresses = []) {
  const hashes = ['127.0.0.1', ...addresses].map((ip) => createHash('sha256').update('pilot-lead:ip:' + ip).digest('hex'));
  await owner.query('DELETE FROM auth_rate_limits WHERE identity_hash = ANY($1)', [hashes]);
}

async function leads() {
  const { rows } = await owner.query(
    `SELECT l.*, c.consent_version, c.withdrawn_at FROM pilot_leads l JOIN pilot_consents c ON c.lead_id = l.id
     WHERE l.company LIKE $1 OR l.id IN (SELECT lead_id FROM pilot_consents WHERE consent_version LIKE $2) ORDER BY l.no`,
    ['%' + runId + '%', '%' + runId]);
  return rows;
}

await owner.connect();
await app.connect();
const folder = await mkdtemp(join(tmpdir(), 'smpl-pilot-'));
const versions = { buyerRu: 'buyer-ru-' + runId, supplierKk: 'supplier-kk-' + runId };
let api;
try {
  await check('intake routes do not exist while PILOT_INTAKE is off', async () => {
    api = await startApi({ PILOT_INTAKE: '' });
    assert.equal((await post({ kind: 'buyer' })).status, 404);
    assert.equal((await fetch(origin + '/v1/pilot/consents')).status, 404);
    await stopApi(api);
  });

  api = await startApi({ PILOT_INTAKE: 'on' });
  const buyer = {
    kind: 'buyer', lang: 'ru', consentVersion: versions.buyerRu, company: `ТОО «Тест ${runId}»`,
    contact: 'Тестовый контакт', channel: 'test@example.invalid', need: 'Кабель ВВГнг-LS 3×2,5, ГОСТ, допускается аналог',
    category: 'electrical', qty: 500, unit: 'm', needBy: aktobeDate(7), elapsedMs: 15000, website: '',
  };
  const supplier = {
    kind: 'supplier', lang: 'kk', consentVersion: versions.supplierKk, company: `ЖШС «Тест қойма ${runId}»`,
    contact: 'Тест менеджер', channel: 'Telegram @test_supplier', categories: ['tools', 'electrical', 'tools'],
    stock: 'local', elapsedMs: 9000,
  };
  await resetRateLimit();

  await check('nothing is accepted before a consent text is registered', async () => {
    await owner.query("UPDATE pilot_consent_texts SET retired_at = now() WHERE retired_at IS NULL");
    const response = await post(buyer);
    assert.equal(response.status, 503);
    assert.equal(response.body.message, 'Pilot intake is closed');
  });

  await check('operator registers versioned consent texts', async () => {
    const file = join(folder, 'consent.txt');
    await writeFile(file, 'Синтетический текст согласия для теста ' + runId);
    assert.match(await pilot('register-consent', 'buyer', 'ru', versions.buyerRu, file), /is current for the buyer form in ru/);
    await writeFile(file, 'Тесттік келісім мәтіні ' + runId);
    await pilot('register-consent', 'supplier', 'kk', versions.supplierKk, file);
    const current = await (await fetch(origin + '/v1/pilot/consents')).json();
    assert.equal(current.versions['buyer:ru'], versions.buyerRu);
    assert.equal(current.versions['supplier:kk'], versions.supplierKk);
    assert.equal(current.versions['buyer:kk'], undefined);
  });

  await check('a valid buyer request is stored with its consent version', async () => {
    const response = await post(buyer);
    assert.equal(response.status, 202);
    assert.deepEqual(response.body, { status: 'received' });
    const [row] = await leads();
    assert.equal(row.kind, 'buyer');
    assert.equal(row.status, 'new');
    assert.equal(row.qty, '500.000');
    assert.equal(row.consent_version, versions.buyerRu);
    assert.equal(row.withdrawn_at, null);
  });

  await check('a valid supplier lead is stored with sorted unique categories', async () => {
    assert.equal((await post(supplier)).status, 202);
    const row = (await leads()).find((lead) => lead.kind === 'supplier');
    assert.deepEqual(row.categories, ['electrical', 'tools']);
    assert.equal(row.need, null);
    assert.equal(row.lang, 'kk');
  });

  await check('the English form opens only with its own consent text', async () => {
    const english = { ...buyer, lang: 'en', consentVersion: 'buyer-en-' + runId, company: `Test LLP ${runId}` };
    assert.equal((await post(english)).status, 503);
    const file = join(folder, 'consent-en.txt');
    await writeFile(file, 'Synthetic consent text for a test ' + runId);
    assert.match(await pilot('register-consent', 'buyer', 'en', english.consentVersion, file), /buyer form in en/);
    assert.equal((await post(english)).status, 202);
    const row = (await leads()).find((lead) => lead.lang === 'en');
    assert.equal(row.consent_version, english.consentVersion);
    // Keep the later checks' counts: this lead was only needed to prove the language is stored.
    await owner.query('DELETE FROM pilot_consents WHERE lead_id = $1', [row.id]);
    await owner.query('DELETE FROM pilot_leads WHERE id = $1', [row.id]);
  });

  await check('invalid fields are rejected with the field name', async () => {
    const cases = [
      [{ consentVersion: 'old-version' }, 'consent'],
      [{ lang: 'de' }, 'form'],
      [{ need: 'Кабель, звоните +7 701 123 45 67' }, 'need'],
      [{ need: 'Кабель, пишите test@example.invalid' }, 'need'],
      [{ need: 'Смотрите www.example.invalid/spec' }, 'need'],
      [{ need: 'БИН 123456789012, кабель' }, 'need'],
      [{ company: 'Компания +7 701 123 45 67' }, 'company'],
      [{ qty: 0 }, 'qty'],
      [{ qty: '1e3' }, 'qty'],
      [{ needBy: aktobeDate(-2) }, 'needBy'],
      [{ needBy: '2026-02-30' }, 'needBy'],
      [{ category: 'cement' }, 'category'],
      [{ unit: 'liter' }, 'unit'],
      [{ contact: '' }, 'contact'],
      [{ channel: 42 }, 'channel'],
    ];
    for (const [change, field] of cases) {
      await resetRateLimit();
      const response = await post({ ...buyer, ...change });
      assert.equal(response.status, 400, JSON.stringify(change));
      assert.equal(response.body.field, field, JSON.stringify(change));
    }
    // A form and language without its own approved consent text stays closed.
    assert.equal((await post({ ...buyer, lang: 'kk' })).status, 503);
    const wrongCategories = await post({ ...supplier, categories: ['electrical', 'other'] });
    assert.equal(wrongCategories.body.field, 'categories');
    const noStock = await post({ ...supplier, stock: undefined });
    assert.equal(noStock.body.field, 'stock');
    assert.equal((await leads()).length, 2);
  });

  await check('honeypot and too-fast forms look accepted but store nothing', async () => {
    assert.equal((await post({ ...buyer, website: 'http://spam.invalid' })).status, 202);
    assert.equal((await post({ ...buyer, elapsedMs: 500 })).status, 202);
    assert.equal((await post({ ...buyer, elapsedMs: undefined })).status, 202);
    assert.equal((await leads()).length, 2);
  });

  await check('cross-site posts are refused', async () => {
    assert.equal((await post(buyer, { Origin: 'https://evil.invalid' })).status, 403);
  });

  await check('the API role can only submit, not read or anonymize', async () => {
    for (const sql of ['SELECT * FROM pilot_leads', 'SELECT * FROM pilot_consents', 'SELECT * FROM pilot_consent_texts',
      "SELECT anonymize_pilot_lead(gen_random_uuid(), true)", "DELETE FROM pilot_leads"]) {
      await assert.rejects(app.query(sql), (error) => error.code === '42501', sql);
    }
  });

  await check('operator list, status and aggregates', async () => {
    const [row] = await leads();
    const ref = 'P-' + String(row.no).padStart(6, '0');
    const list = JSON.parse(await pilot('list', 'new'));
    assert.ok(list.some((lead) => lead.ref === ref && lead.channel === 'test@example.invalid'));
    assert.match(await pilot('set-status', ref, 'accepted'), /accepted/);
    const stats = await pilot('stats');
    assert.ok(!stats.includes('example.invalid') && !stats.includes(runId), 'stats must hold aggregates only');
    assert.ok(JSON.parse(stats).accepted >= 1);
  });

  await check('withdrawn consent clears personal data and keeps the consent record', async () => {
    const supplierRow = (await leads()).find((lead) => lead.kind === 'supplier');
    const ref = 'P-' + String(supplierRow.no).padStart(6, '0');
    assert.match(await pilot('withdraw', ref), /personal data cleared/);
    const after = (await owner.query(
      `SELECT l.company, l.contact_name, l.contact_channel, l.categories, l.anonymized_at, c.withdrawn_at, c.consent_version
       FROM pilot_leads l JOIN pilot_consents c ON c.lead_id = l.id WHERE l.id = $1`, [supplierRow.id])).rows[0];
    assert.equal(after.company, null);
    assert.equal(after.contact_name, null);
    assert.equal(after.contact_channel, null);
    assert.deepEqual(after.categories, ['electrical', 'tools']);
    assert.ok(after.anonymized_at && after.withdrawn_at);
    assert.equal(after.consent_version, versions.supplierKk);
    assert.match(await pilot('withdraw', ref), /already anonymized/);
  });

  await check('retention clears personal data of old leads only', async () => {
    const buyerRow = (await leads()).find((lead) => lead.kind === 'buyer');
    await owner.query("UPDATE pilot_leads SET created_at = now() - interval '13 months' WHERE id = $1", [buyerRow.id]);
    assert.match(await pilot('anonymize-expired', '12'), /Anonymized [1-9]\d* lead/);
    const after = (await owner.query('SELECT need, qty, category, anonymized_at FROM pilot_leads WHERE id = $1', [buyerRow.id])).rows[0];
    assert.equal(after.need, null);
    assert.equal(after.qty, '500.000');
    assert.equal(after.category, 'electrical');
    assert.ok(after.anonymized_at);
    const fresh = await post(buyer);
    assert.equal(fresh.status, 202);
    assert.match(await pilot('anonymize-expired', '12'), /Anonymized 0 lead/);
  });

  await check('submissions are rate limited per IP', async () => {
    await resetRateLimit();
    for (let i = 0; i < 10; i += 1) assert.equal((await post({ ...buyer, website: 'bot' })).status, 202);
    assert.equal((await post(buyer)).status, 429);
    await resetRateLimit();
  });

  await check('without TRUST_PROXY a forged X-Forwarded-For does not bypass the limit', async () => {
    for (let i = 0; i < 10; i += 1) {
      assert.equal((await post({ ...buyer, website: 'bot' }, { 'X-Forwarded-For': `198.51.100.${i + 1}` })).status, 202);
    }
    assert.equal((await post(buyer, { 'X-Forwarded-For': '198.51.100.99' })).status, 429);
    await resetRateLimit();
  });

  await check('with TRUST_PROXY=1 each visitor behind the proxy has its own limit', async () => {
    const visitors = ['203.0.113.7', '203.0.113.8'];
    await resetRateLimit(visitors);
    await stopApi(api);
    api = await startApi({ PILOT_INTAKE: 'on', TRUST_PROXY: '1' });
    try {
      const from = (ip) => ({ 'X-Forwarded-For': ip });
      for (let i = 0; i < 10; i += 1) assert.equal((await post({ ...buyer, website: 'bot' }, from(visitors[0]))).status, 202);
      assert.equal((await post(buyer, from(visitors[0]))).status, 429);
      assert.equal((await post({ ...buyer, website: 'bot' }, from(visitors[1]))).status, 202);
      // The proxy's own address was not counted.
      assert.equal((await post({ ...buyer, website: 'bot' })).status, 202);
    } finally {
      await resetRateLimit(visitors);
    }
  });

  await check('an invalid TRUST_PROXY value stops the API at startup', async () => {
    await stopApi(api);
    const child = spawn(process.execPath, ['dist/main.js'], {
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, PILOT_INTAKE: 'on', TRUST_PROXY: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    const code = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(code, 1);
    assert.match(output, /TRUST_PROXY must be the number of proxy hops/);
    api = await startApi({ PILOT_INTAKE: 'on' });
  });

  await check('API logs hold no submitted personal data', async () => {
    const log = api.log();
    for (const value of ['test@example.invalid', 'Тестовый контакт', 'Telegram @test_supplier', runId]) {
      assert.ok(!log.includes(value), 'log contains ' + value);
    }
  });
} finally {
  if (api) await stopApi(api).catch(() => undefined);
  // Synthetic rows of this run only.
  await owner.query('DELETE FROM pilot_consents WHERE consent_version LIKE $1', ['%' + runId]).catch(() => undefined);
  await owner.query(`DELETE FROM pilot_leads WHERE id NOT IN (SELECT lead_id FROM pilot_consents)`).catch(() => undefined);
  await owner.query('DELETE FROM pilot_consent_texts WHERE version LIKE $1', ['%' + runId]).catch(() => undefined);
  await owner.end();
  await app.end();
  await rm(folder, { recursive: true, force: true });
}
console.log(`pilot intake: ${results.length} checks passed`);
