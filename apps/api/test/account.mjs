// M7 (ADR-0003): handing a company over, deleting an account with de-identification, the recent sign-in rule and
// pruning on fixed periods. Synthetic data only; local database only. Starts the built API itself.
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
const port = Number(process.env.SMPL_ACCOUNT_TEST_PORT ?? 3027);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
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

async function session(id, age = '0 minutes') {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  await owner.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ($1, $2, now() + interval '1 hour', now() - $3::interval)`,
    [hash, id, age]);
  return { hash, cookie: `smpl_session=${token}` };
}

async function user(label) {
  const email = `account-${label}-${runId}@example.test`;
  const { rows: [{ id }] } = await owner.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [email]);
  return { id, email, ...(await session(id)) };
}

async function call(who, method, path, body) {
  if (body === undefined && method !== 'GET' && method !== 'DELETE') body = {};
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined, cookie: response.headers.get('set-cookie') };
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

async function join(boss, companyId, who, role) {
  const made = await call(boss, 'POST', `/v1/companies/${companyId}/invitations`, { email: who.email, role });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await call(who, 'POST', '/v1/invitations/accept', { token: made.body.token })).status, 200);
}

const day = 86400_000;
const requestForm = () => ({
  title: 'Кабель для склада', categoryCode: 'cables',
  neededBy: new Date(Date.now() + 5 * 3600_000 + 14 * day).toISOString().slice(0, 10),
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '100', unit: 'm' }],
});
const contact = { personName: 'Тестовый менеджер', phone: '+7 700 000 00 03', email: 'manager@example.test' };

await owner.connect();
const api = await startApi();
try {
  await owner.query('DELETE FROM auth_rate_limits');
  const boss = await user('owner');
  const colleague = await user('colleague');
  const team = await company(boss, 'Команда');
  await approve(team);
  await join(boss, team, colleague, 'admin');
  let laterInvite;

  await check('dangerous actions need a sign-in from the last 15 minutes', async () => {
    const stale = await session(boss.id, '20 minutes');
    const who = { ...boss, cookie: stale.cookie };
    for (const [method, path, body] of [
      ['POST', '/v1/auth/passkeys/options', {}], ['DELETE', `/v1/auth/passkeys/${randomUUID()}`, undefined],
      ['POST', `/v1/companies/${team}/owner`, { userId: colleague.id }], ['POST', '/v1/auth/account/delete', { confirmEmail: boss.email }],
    ]) {
      const response = await call(who, method, path, body);
      assert.equal(response.status, 403, `${method} ${path}: ${JSON.stringify(response.body)}`);
      assert.equal(response.body.reauth, true);
    }
    assert.equal((await call(who, 'GET', '/v1/auth/account/deletion')).status, 200, 'reading is fine');
  });

  await check('an owner with colleagues cannot delete the account until the company is handed over', async () => {
    const blockers = await call(boss, 'GET', '/v1/auth/account/deletion');
    assert.equal(blockers.status, 200);
    assert.deepEqual(blockers.body.ownerWithMembers.map((c) => c.companyId), [team]);
    assert.equal((await call(boss, 'POST', '/v1/auth/account/delete', { confirmEmail: 'other@example.test' })).status, 400);
    const refused = await call(boss, 'POST', '/v1/auth/account/delete', { confirmEmail: boss.email.toUpperCase() });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.reason, 'ownerWithMembers');
  });

  await check('the owner hands the company over; only the owner can, and only to a member', async () => {
    assert.equal((await call(colleague, 'POST', `/v1/companies/${team}/owner`, { userId: colleague.id })).status, 403);
    assert.equal((await call(boss, 'POST', `/v1/companies/${team}/owner`, { userId: randomUUID() })).status, 404);
    assert.equal((await call(boss, 'POST', `/v1/companies/${team}/owner`, { userId: boss.id })).status, 404);
    const moved = await call(boss, 'POST', `/v1/companies/${team}/owner`, { userId: colleague.id });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.myRole, 'admin');
    assert.equal(moved.body.members.find((m) => m.userId === colleague.id).role, 'owner');
  });

  await check('a person alone in a company with a live request is asked to finish it first', async () => {
    const alone = await company(colleague, 'Одиночка');
    await approve(alone);
    assert.equal((await call(colleague, 'PUT', `/v1/companies/${alone}/contact`, contact)).status, 200);
    const made = await call(colleague, 'POST', `/v1/companies/${alone}/requests`, requestForm());
    assert.equal((await call(colleague, 'POST', `/v1/companies/${alone}/requests/${made.body.id}/publish`)).status, 200);
    // colleague owns 'team' with boss inside too: both blockers show.
    const blockers = (await call(colleague, 'GET', '/v1/auth/account/deletion')).body;
    assert.deepEqual(blockers.liveWork.map((c) => c.companyId), [alone]);
    assert.deepEqual(blockers.ownerWithMembers.map((c) => c.companyId), [team]);
    assert.equal((await call(colleague, 'POST', `/v1/companies/${alone}/requests/${made.body.id}/cancel`)).status, 200);
    assert.deepEqual((await call(colleague, 'GET', '/v1/auth/account/deletion')).body.liveWork, []);
  });

  await check('deleting de-identifies the person, ends every session and leaves the business records', async () => {
    const second = await session(boss.id);
    await owner.query("INSERT INTO security_events (user_id, kind, device) VALUES ($1, 'login_password', 'Chrome, Windows')", [boss.id]);
    const invited = await call(colleague, 'POST', `/v1/companies/${team}/invitations`, { email: boss.email.replace('owner', 'later'), role: 'viewer' });
    assert.equal(invited.status, 201);
    laterInvite = invited.body.id;
    const made = await call(boss, 'POST', `/v1/companies/${team}/requests`, requestForm());
    assert.equal(made.status, 201);
    const deleted = await call(boss, 'POST', '/v1/auth/account/delete', { confirmEmail: boss.email });
    assert.equal(deleted.status, 204, JSON.stringify(deleted.body));
    assert.match(deleted.cookie ?? '', /smpl_session=;/);
    assert.equal((await call(boss, 'GET', '/v1/auth/me')).status, 401);
    assert.equal((await call({ cookie: second.cookie }, 'GET', '/v1/auth/me')).status, 401, 'other devices are signed out');
    const { rows: [row] } = await owner.query('SELECT email, password_hash, deleted_at FROM users WHERE id = $1', [boss.id]);
    assert.equal(row.email, `deleted-${boss.id}@deleted.invalid`);
    assert.equal(row.password_hash, 'deleted');
    assert.ok(row.deleted_at);
    for (const [table, column] of [['sessions', 'user_id'], ['company_members', 'user_id'], ['security_events', 'user_id'],
      ['passkey_credentials', 'user_id'], ['notification_settings', 'user_id']]) {
      const { rows: [{ n }] } = await owner.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [boss.id]);
      assert.equal(n, 0, table);
    }
    const { rows: [{ n }] } = await owner.query('SELECT count(*)::int AS n FROM purchase_requests WHERE id = $1 AND created_by = $2', [made.body.id, boss.id]);
    assert.equal(n, 1, 'the company keeps its request');
    const team_ = await call(colleague, 'GET', `/v1/companies/${team}/members`);
    assert.equal(team_.body.members.length, 1);
    assert.equal((await call(boss, 'POST', '/v1/auth/account/delete', { confirmEmail: boss.email })).status, 401);
  });

  await check('staff accounts are removed by the operator, not from the page', async () => {
    const mod = await user('moderator');
    await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [mod.id]);
    assert.equal((await call(mod, 'GET', '/v1/auth/account/deletion')).body.staff, true);
    const refused = await call(mod, 'POST', '/v1/auth/account/delete', { confirmEmail: mod.email });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.reason, 'staff');
  });

  await check('personal data is pruned on fixed periods', async () => {
    const { rows: [{ id: oldInvite }] } = await owner.query(
      `INSERT INTO company_invitations (company_id, email, role, token_hash, invited_by, created_at, expires_at)
       VALUES ($1, $2, 'viewer', $3, $4, now() - interval '60 days', now() - interval '53 days') RETURNING id`,
      [team, `old-${runId}@example.test`, randomBytes(32), colleague.id]);
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      const { rows: [{ pruned }] } = await app.query('SELECT public.prune_personal_data() AS pruned');
      assert.ok(pruned >= 1);
    } finally {
      await app.end();
    }
    const { rows } = await owner.query('SELECT 1 FROM company_invitations WHERE id = $1', [oldInvite]);
    assert.equal(rows.length, 0);
    const { rows: fresh } = await owner.query('SELECT 1 FROM company_invitations WHERE id = $1', [laterInvite]);
    assert.equal(fresh.length, 1, 'a fresh invitation stays');
  });

  console.log(`Account checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
}
