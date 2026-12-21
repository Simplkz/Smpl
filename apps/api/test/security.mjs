// D5 / TAP-034: security invariants of the request critical path, kept as a test so that the review does not decay.
// Database: roles, row-level security, SECURITY DEFINER hygiene, trigger functions. HTTP: cross-site writes, headers,
// session cookie, answers without a session, error bodies. Quotas on RFQ writes (migration 059).
// Synthetic data only; local database only. Starts the built API itself.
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
const port = Number(process.env.SMPL_SECURITY_TEST_PORT ?? 3023);
const origin = `http://127.0.0.1:${port}`;
// Letters only: a run id of digits (12345678) reads as a phone number and the contact filter refuses the text.
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}
async function call(who, method, path, body, headers = {}) {
  if (body === undefined && method !== 'GET') body = {};
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
  return { status: response.status, headers: response.headers, text, body: parsed };
}
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`security-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  return { id, cookie: `smpl_session=${token}` };
}

await owner.connect();

await check('database: the application role is plain, owns nothing, and reaches tables only through forced row-level security', async () => {
  const { rows: [role] } = await owner.query(
    "SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname = 'smpl_app'");
  assert.deepEqual(Object.values(role), [false, false, false, false, false]);
  const { rows: owned } = await owner.query(
    "SELECT c.relname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'smpl_app'");
  assert.deepEqual(owned, []);
  // Tables the API reaches without row-level security, each for a reviewed reason: sign-in and its limits, moderator
  // factors (secrets are encrypted with MODERATOR_MFA_KEY), passkey challenges (hashes, one use, five minutes), the migration list (read only), legacy categories.
  const reviewed = ['auth_rate_limits', 'email_verifications', 'moderator_factors', 'moderator_recovery_codes', 'moderator_sessions',
    'passkey_challenges', 'password_resets', 'product_categories', 'sessions', 'smpl_schema_migrations', 'users'];
  const { rows } = await owner.query(`
    SELECT c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
      AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity)
      AND has_table_privilege('smpl_app', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
    ORDER BY 1`);
  assert.deepEqual(rows.map((r) => r.relname), reviewed);
});

await check('database: every SECURITY DEFINER function pins its search_path; no trigger function is executable directly', async () => {
  const { rows: unpinned } = await owner.query(`
    SELECT p.proname FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
      AND NOT coalesce(array_to_string(p.proconfig, ',') LIKE '%search_path=pg_catalog, pg_temp%', false)`);
  assert.deepEqual(unpinned, []);
  const { rows: callable } = await owner.query(`
    SELECT p.proname FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prorettype = 'trigger'::regtype
      AND (has_function_privilege('public', p.oid, 'EXECUTE') OR has_function_privilege('smpl_app', p.oid, 'EXECUTE'))`);
  assert.deepEqual(callable, []);
  const { rows: definerForPublic } = await owner.query(`
    SELECT p.proname FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND has_function_privilege('public', p.oid, 'EXECUTE')`);
  assert.deepEqual(definerForPublic, [], 'definer functions are granted to smpl_app by name, never to PUBLIC');
});

await check('database: quotas guard publications, new requests, new offers and reports', async () => {
  const { rows } = await owner.query(`
    SELECT tgrelid::regclass::text AS t FROM pg_trigger
    WHERE tgname IN ('request_events_quota', 'purchase_requests_quota', 'offers_quota', 'abuse_reports_quota') ORDER BY 1`);
  assert.deepEqual(rows.map((r) => r.t), ['abuse_reports', 'offers', 'purchase_requests', 'request_events']);
});

const sessionCookie = (await import('../dist/auth/auth-tokens.js')).sessionCookie;
await check('the session cookie is HttpOnly, SameSite=Strict, and Secure in production', async () => {
  const local = sessionCookie('x'.repeat(43));
  assert.match(local, /; HttpOnly; SameSite=Strict; Path=\//);
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.match(sessionCookie('x'.repeat(43)), /; Secure$/);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;
  }
});

const output = [];
const api = spawn(process.execPath, ['dist/main.js'], {
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
api.stdout.on('data', (chunk) => output.push(chunk));
api.stderr.on('data', (chunk) => output.push(chunk));
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(origin + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
  const buyer = await user('buyer');
  const created = await call(buyer, 'POST', '/v1/companies', { legalName: `Покупатель безопасность ${runId}`, businessType: 'TOO' });
  assert.equal(created.status, 201);
  const companyId = created.body.id;
  const requests = `/v1/companies/${companyId}/requests`;

  await check('http: writes from another site, without JSON or without a session are refused', async () => {
    const form = { title: 'Кабель', categoryCode: 'cables' };
    assert.equal((await call(buyer, 'POST', requests, form, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await call(buyer, 'POST', requests, 'title=x', { 'Content-Type': 'application/x-www-form-urlencoded' })).status, 400);
    assert.equal((await call(buyer, 'POST', requests, form, { Origin: '', 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    for (const path of [requests, `/v1/companies/${companyId}/feed`, `/v1/companies/${companyId}/offers`, '/v1/rfq/notifications',
      '/v1/moderation/requests', '/v1/companies']) {
      assert.equal((await call(null, 'GET', path)).status, 401, path);
    }
    // Somebody else's company answers as if it did not exist.
    const stranger = await user('stranger');
    assert.equal((await call(stranger, 'GET', requests)).status, 404);
  });

  await check('http: no framework banner; the interface keeps its strict policy; errors carry no SQL or stack', async () => {
    for (const path of ['/health/live', '/app', '/v1/public/requests']) {
      assert.equal((await call(null, 'GET', path)).headers.get('x-powered-by'), null, path);
    }
    const page = await call(null, 'GET', '/app');
    assert.match(page.headers.get('content-security-policy'), /^default-src 'none'/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    const bad = await call(buyer, 'POST', requests, { title: 'x'.repeat(5000), categoryCode: "cables'; DROP TABLE users; --" });
    assert.equal(bad.status, 400);
    assert.doesNotMatch(bad.text, /SELECT|INSERT|pg_|at \w+ \(|\.ts:\d+|SM1\d\d/);
    const missing = await call(buyer, 'GET', `${requests}/${randomUUID()}`);
    assert.equal(missing.status, 404);
    assert.doesNotMatch(missing.text, /SELECT|stack/);
  });

  await check('quota: the 31st publication of a company within 24 hours is refused with 429 and changes nothing', async () => {
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [companyId]);
    await owner.query('COMMIT');
    const day = 86400_000;
    const form = (n) => ({
      title: `Квота ${runId} ${n}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10),
      offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Кабель ВВГнг 3x2,5', qty: '10', unit: 'm' }],
    });
    for (let n = 0; n < 30; n += 1) {
      const made = (await call(buyer, 'POST', requests, form(n))).body;
      assert.equal((await call(buyer, 'POST', `${requests}/${made.id}/publish`)).body.status, 'open', `publication ${n + 1}`);
    }
    const last = (await call(buyer, 'POST', requests, form(30))).body;
    const refused = await call(buyer, 'POST', `${requests}/${last.id}/publish`);
    assert.equal(refused.status, 429);
    assert.deepEqual(refused.body, { message: 'Daily limit reached', quota: 'publications', statusCode: 429 });
    assert.equal((await call(buyer, 'GET', `${requests}/${last.id}`)).body.status, 'draft', 'the draft stays a draft');
    const { rows: [{ n }] } = await owner.query(
      "SELECT count(*)::int AS n FROM rfq_notifications WHERE request_id = $1", [last.id]);
    assert.equal(n, 0, 'no notification went out for the refused publication');
  });
} finally {
  api.kill();
  await owner.end();
}
console.log(`Security checks passed: ${passed} (D5).`);
