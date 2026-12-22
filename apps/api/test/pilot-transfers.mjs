// C10 / TAP-027: pilot leads move into the platform only with the person's consent; reconciliation of the records.
// Synthetic data only; local database only. Starts the built API itself and runs the operator command `pilot`.
// Needs MIGRATION_DATABASE_URL (owner role), DATABASE_URL (smpl_app) and MODERATOR_MFA_KEY.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_PILOT_TRANSFERS_TEST_PORT ?? 3024);
const origin = `http://127.0.0.1:${port}`;
// Letters only: a run id of digits (12345678) reads as a phone number and the contact filter refuses the text.
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
const run = promisify(execFile);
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

async function pilot(...args) {
  try {
    const { stdout } = await run(process.execPath, ['dist/pilot.js', ...args], { env: process.env });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`pilot-move-${label}-${runId}@example.test`],
  );
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
    [createHash('sha256').update(token).digest(), id]);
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

async function approve(companyId) {
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [companyId]);
  await owner.query('COMMIT');
}

// Leads as the pilot form would have stored them, with a (retired) consent text of this run.
const consentVersion = `c10-${runId}`;
async function lead(kind, status = 'accepted') {
  const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
  const fields = kind === 'buyer'
    ? { need: 'Кабель ВВГнг 3x1,5 для склада, нужен до конца месяца', category: 'electrical', qty: '100', unit: 'm', need_by: day(20) }
    : { categories: ['electrical', 'tools'], stock: 'local' };
  const columns = ['kind', 'lang', 'status', 'company', 'contact_name', 'contact_channel', ...Object.keys(fields)];
  const values = [kind, 'ru', status, `Пилотная компания ${runId}`, 'Пилотный контакт', `pilot-${runId}@example.test`, ...Object.values(fields)];
  const { rows: [{ id, no }] } = await owner.query(
    `INSERT INTO pilot_leads (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id, no`, values);
  await owner.query('INSERT INTO pilot_consents (lead_id, consent_version) VALUES ($1, $2)', [id, consentVersion]);
  return { id, ref: 'P-' + String(no).padStart(6, '0') };
}
async function invite(ref) {
  const result = await pilot('transfer-invite', ref);
  assert.equal(result.code, 0, result.stderr);
  return /Token \(shown once\): ([A-Za-z0-9_-]+)/.exec(result.stdout)[1];
}
const fromPilot = async () => Number((await owner.query('SELECT count(*) FROM purchase_requests WHERE pilot_transfer_id IS NOT NULL')).rows[0].count);
const transferOf = async (leadId) => (await owner.query(
  'SELECT status, revoke_reason FROM pilot_transfers WHERE lead_id = $1 ORDER BY invited_at DESC LIMIT 1', [leadId])).rows[0];

await owner.connect();
await app.connect();
await owner.query("INSERT INTO pilot_consent_texts (version, kind, lang, body_sha256, retired_at) VALUES ($1, 'buyer', 'ru', $2, now())",
  [consentVersion, createHash('sha256').update(consentVersion).digest()]);
const api = await startApi();
try {
  const buyer = await user('buyer');
  const buyerCompany = await company(buyer, 'Склад из пилота');
  await approve(buyerCompany);
  const colleague = await user('member');
  await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')", [buyerCompany, colleague.id]);
    await owner.query("INSERT INTO service_roles (company_id, user_id, service, role) VALUES ($1, $2, 'rfq', 'member')", [buyerCompany, colleague.id]);
  const buyerLead = await lead('buyer');
  const before = await fromPilot();
  let buyerToken;

  await check('only an accepted lead with its consent is invited, and an invitation alone moves nothing', async () => {
    const rejected = await lead('buyer', 'new');
    assert.notEqual((await pilot('transfer-invite', rejected.ref)).code, 0, 'a lead that is not accepted');
    assert.notEqual((await pilot('transfer-invite', 'P-999999999')).code, 0);
    buyerToken = await invite(buyerLead.ref);
    assert.equal(buyerToken.length, 43);
    const { rows: [stored] } = await owner.query('SELECT token_hash FROM pilot_transfers WHERE lead_id = $1', [buyerLead.id]);
    assert.ok(!stored.token_hash.toString('utf8').includes(buyerToken) && stored.token_hash.length === 32, 'only the hash is kept');
    assert.equal(await fromPilot(), before);
    assert.equal((await transferOf(buyerLead.id)).status, 'invited');
  });

  await check('the person sees what would move, without the contact channel; a wrong token reveals nothing', async () => {
    assert.equal((await call(undefined, 'POST', '/v1/pilot-transfers/preview', { token: buyerToken })).status, 401);
    assert.equal((await call(buyer, 'POST', '/v1/pilot-transfers/preview', { token: 'x' })).body.field, 'token');
    const wrong = await call(buyer, 'POST', '/v1/pilot-transfers/preview', { token: randomBytes(32).toString('base64url') });
    assert.deepEqual([wrong.status, wrong.body.message], [404, 'Transfer not found']);
    const preview = await call(buyer, 'POST', '/v1/pilot-transfers/preview', { token: buyerToken });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.deepEqual([preview.body.kind, preview.body.qty, preview.body.unit, preview.body.categoryGroup], ['buyer', '100', 'm', 'electrical']);
    assert.ok(preview.body.categoryChoices.includes('cables'));
    assert.ok(!JSON.stringify(preview.body).includes(`pilot-${runId}@example.test`), 'no contact channel');
    assert.equal((await transferOf(buyerLead.id)).status, 'invited', 'a preview is not a consent');
  });

  await check('nothing moves without explicit consent by the company owner and a valid category', async () => {
    const claim = (who, companyId, body) => call(who, 'POST', `/v1/companies/${companyId}/pilot-transfers/claim`, { token: buyerToken, ...body });
    assert.equal((await claim(buyer, buyerCompany, { categoryCode: 'cables' })).body.field, 'consent');
    assert.equal((await claim(buyer, buyerCompany, { consent: true })).body.field, 'categoryCode');
    assert.equal((await claim(buyer, buyerCompany, { consent: true, categoryCode: 'electrical' })).body.field, 'categoryCode', 'a group is not a category');
    assert.equal((await claim(buyer, buyerCompany, { consent: true, categoryCode: 'cables', budget: '1' })).body.field, 'budget');
    assert.equal((await claim(colleague, buyerCompany, { consent: true, categoryCode: 'cables' })).status, 403);
    const supplierOnly = await user('supplier-only');
    const supplierOnlyCompany = await company(supplierOnly, 'Только поставщик', { isBuyer: false, isSupplier: true });
    assert.equal((await claim(supplierOnly, supplierOnlyCompany, { consent: true, categoryCode: 'cables' })).status, 409);
    assert.equal((await transferOf(buyerLead.id)).status, 'invited');
    assert.equal(await fromPilot(), before);
  });

  let draftId;
  await check('with consent a buyer lead becomes a draft request of the company; the token works once', async () => {
    const claimed = await call(buyer, 'POST', `/v1/companies/${buyerCompany}/pilot-transfers/claim`,
      { token: buyerToken, consent: true, categoryCode: 'cables' });
    assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
    assert.deepEqual([claimed.body.kind, claimed.body.status], ['buyer', 'draft']);
    draftId = claimed.body.requestId;
    const draft = (await call(buyer, 'GET', `/v1/companies/${buyerCompany}/requests/${draftId}`)).body;
    assert.deepEqual([draft.status, draft.categoryCode, draft.title], ['draft', 'cables', 'Кабель ВВГнг 3x1,5 для склада, нужен до конца месяца']);
    assert.deepEqual(draft.items.map((i) => [i.qty, i.unit]), [['100', 'm']]);
    assert.equal(await fromPilot(), before + 1);
    assert.equal((await transferOf(buyerLead.id)).status, 'claimed');
    assert.equal((await call(buyer, 'POST', `/v1/companies/${buyerCompany}/pilot-transfers/claim`,
      { token: buyerToken, consent: true, categoryCode: 'cables' })).status, 404, 'used once');
    assert.notEqual((await pilot('transfer-invite', buyerLead.ref)).code, 0, 'a transferred lead is not invited again');
  });

  await check('a supplier lead adds its category groups to the profile and then sees requests inside them', async () => {
    const supplierLead = await lead('supplier');
    const token = await invite(supplierLead.ref);
    const supplier = await user('supplier');
    const supplierCompany = await company(supplier, 'Поставщик из пилота', { isBuyer: false, isSupplier: true });
    const claim = () => call(supplier, 'POST', `/v1/companies/${supplierCompany}/pilot-transfers/claim`, { token, consent: true });
    assert.equal((await call(supplier, 'POST', '/v1/pilot-transfers/preview', { token })).body.stock, 'local');
    const noProfile = await claim();
    assert.deepEqual([noProfile.status, noProfile.body.field, noProfile.body.reason], [400, 'supplierProfile', 'profile_missing']);
    assert.equal((await call(supplier, 'PUT', `/v1/companies/${supplierCompany}/supplier-profile`, { categories: ['metal'] })).status, 200);
    assert.equal((await call(supplier, 'POST', `/v1/companies/${supplierCompany}/pilot-transfers/claim`,
      { token, consent: true, categoryCode: 'cables' })).body.field, 'categoryCode', 'a supplier confirms only');
    const claimed = await claim();
    assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
    assert.deepEqual([claimed.body.categoriesAdded, claimed.body.categories], [2, ['electrical', 'metal', 'tools']]);
    const published = await call(buyer, 'POST', `/v1/companies/${buyerCompany}/requests/${draftId}/publish`);
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.ok((await call(supplier, 'GET', `/v1/companies/${supplierCompany}/feed`)).body.items.some((r) => r.id === draftId),
      'the group electrical covers the category cables');
  });

  await check('withdrawn consent, anonymization, expiry, revocation and a new invitation close the old token', async () => {
    const preview = (token) => call(buyer, 'POST', '/v1/pilot-transfers/preview', { token });
    const withdrawing = await lead('buyer');
    const t1 = await invite(withdrawing.ref);
    assert.equal((await pilot('withdraw', withdrawing.ref)).code, 0);
    assert.equal((await preview(t1)).status, 404);
    // `pilot withdraw` clears the personal data and marks the consent withdrawn in one step; either closes the invitation.
    const closed = await transferOf(withdrawing.id);
    assert.ok(closed.status === 'revoked' && ['anonymized', 'consent_withdrawn'].includes(closed.revoke_reason), JSON.stringify(closed));
    const expiring = await lead('buyer');
    const t2 = await invite(expiring.ref);
    await owner.query("UPDATE pilot_transfers SET invited_at = now() - interval '20 days', expires_at = now() - interval '1 day' WHERE lead_id = $1", [expiring.id]);
    assert.equal((await preview(t2)).status, 404);
    const revoking = await lead('buyer');
    const t3 = await invite(revoking.ref);
    assert.match((await pilot('transfer-revoke', revoking.ref)).stdout, /invitation revoked/);
    assert.equal((await preview(t3)).status, 404);
    const reinvited = await lead('buyer');
    const t4 = await invite(reinvited.ref);
    const t5 = await invite(reinvited.ref);
    assert.equal((await preview(t4)).status, 404);
    assert.equal((await preview(t5)).status, 200);
    await owner.query('UPDATE pilot_leads SET anonymized_at = now(), company = NULL, contact_name = NULL, contact_channel = NULL, need = NULL WHERE id = $1', [reinvited.id]);
    assert.equal((await preview(t5)).status, 404);
    assert.deepEqual(await transferOf(reinvited.id), { status: 'revoked', revoke_reason: 'anonymized' });
    await assert.rejects(owner.query("UPDATE pilot_transfers SET status = 'invited' WHERE lead_id = $1", [withdrawing.id]), (e) => e.code === 'SM147');
  });

  await check('the reconciliation counts every record, finds no mismatch and shows no personal data', async () => {
    const result = await pilot('transfers');
    assert.equal(result.code, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.mismatches, []);
    assert.equal(report.requestsFromPilot, report.claimedBuyers);
    assert.ok(report.claimed >= 2 && report.revoked >= 4 && report.expired >= 1);
    assert.ok(!result.stdout.includes(runId), 'no company names or contacts');
    // A request pointing to a transfer that was never claimed is reported.
    const orphan = await lead('buyer');
    await invite(orphan.ref);
    const { rows: [{ id }] } = await owner.query('SELECT id FROM pilot_transfers WHERE lead_id = $1', [orphan.id]);
    const plain = await call(buyer, 'POST', `/v1/companies/${buyerCompany}/requests`, {
      title: 'Обычная заявка без пилота', categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10),
      offersDueAt: new Date(Date.now() + 3 * 86400_000).toISOString(), items: [{ name: 'Кабель ВВГнг 3x2,5', qty: '5', unit: 'm' }],
    });
    assert.equal(plain.status, 201, JSON.stringify(plain.body));
    await owner.query('BEGIN');
    try {
      await owner.query('UPDATE purchase_requests SET pilot_transfer_id = $1 WHERE id = $2', [id, plain.body.id]);
      const { rows: [{ report: broken }] } = await owner.query('SELECT public.pilot_transfer_reconciliation() AS report');
      assert.equal(broken.mismatches.length, 1, JSON.stringify(broken.mismatches));
      assert.match(broken.mismatches[0], /made from a transfer that is not claimed/);
    } finally {
      await owner.query('ROLLBACK');
    }
    await app.query('BEGIN');
    try {
      await app.query('SAVEPOINT probe');
      await assert.rejects(app.query('SELECT * FROM pilot_transfers'), /permission denied/);
      await app.query('ROLLBACK TO SAVEPOINT probe');
      await assert.rejects(app.query('SELECT public.pilot_transfer_reconciliation()'), /permission denied/);
    } finally {
      await app.query('ROLLBACK');
    }
  });

  console.log(`Pilot transfer checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
