// M8 security review (ADR-0003, docs/security/AUTH_REVIEW_M8.md): the team journal (threat T4), the invitation letter,
// masked emails for viewers (068), the journal cannot
// be read or changed past its function, a deleted account cannot sign in and leaves no contact person behind, and
// the server output never carries a password, a session token or an invitation token.
// Synthetic data only; local database only. Starts the built API itself and reads everything it prints.
// Needs MIGRATION_DATABASE_URL (owner role), DATABASE_URL (smpl_app) and MODERATOR_MFA_KEY.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_AUTH_REVIEW_TEST_PORT ?? 3028);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const mailDirectory = await mkdtemp(join(tmpdir(), 'smpl-auth-review-'));
const owner = new pg.Client({ connectionString: ownerUrl });
const output = [];
const secrets = [];
let passed = 0;

async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}

async function startApi() {
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, AUTH_MAIL_DIRECTORY: mailDirectory },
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

async function call(who, method, path, body) {
  if (body === undefined && method !== 'GET' && method !== 'DELETE') body = {};
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined, cookies: response.headers.getSetCookie() };
}

async function mailToken(email, purpose) {
  const deadline = Date.now() + 5000;
  do {
    for (const file of await readdir(mailDirectory).catch(() => [])) {
      if (!file.endsWith('.json')) continue;
      const path = join(mailDirectory, file);
      const content = await readFile(path, 'utf8').catch(() => '');
      if (!content) continue;
      const delivery = JSON.parse(content);
      if (delivery.email === email && delivery.purpose === purpose) {
        await unlink(path);
        return delivery.token;
      }
    }
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail('No message for ' + email);
}

// A real account through the public sign-up: register, confirm, sign in with a password.
async function person(label) {
  const email = `review-${label}-${runId}@example.test`;
  const password = `pw-${randomUUID()}`;
  secrets.push(password);
  assert.equal((await call(null, 'POST', '/v1/auth/register', { email })).status, 202);
  const token = await mailToken(email);
  secrets.push(token);
  assert.equal((await call(null, 'POST', '/v1/auth/verify-email', { token, password })).status, 204);
  const session = await call(null, 'POST', '/v1/auth/sessions', { email, password });
  assert.equal(session.status, 201, JSON.stringify(session.body));
  const cookie = session.cookies.find((value) => value.startsWith('smpl_session=')).split(';', 1)[0];
  secrets.push(cookie.slice('smpl_session='.length));
  const me = await call({ cookie }, 'GET', '/v1/auth/me');
  return { email, password, cookie, id: me.body.user.id };
}

async function invite(boss, companyId, who, role) {
  const made = await call(boss, 'POST', `/v1/companies/${companyId}/invitations`, { email: who.email, role });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  secrets.push(made.body.token);
  return made.body;
}

await owner.connect();
const api = await startApi();
try {
  await owner.query('DELETE FROM auth_rate_limits');
  const boss = await person('owner');
  const deputy = await person('deputy');
  const clerk = await person('clerk');
  const outsider = await person('outsider');
  const created = await call(boss, 'POST', '/v1/companies', { legalName: `Журнал ${runId}`, businessType: 'TOO' });
  assert.equal(created.status, 201);
  const company = created.body.id;
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [company]);
  await owner.query('COMMIT');
  assert.equal((await call(boss, 'PUT', `/v1/companies/${company}/contact`,
    { personName: 'Тестовый контакт', phone: '+7 700 000 00 04', email: 'contact@example.test' })).status, 200);
  const journal = async (who) => call(who, 'GET', `/v1/companies/${company}/team-events`);
  const line = (e) => [e.action, e.actor, e.target, e.oldRole, e.newRole].join(' ');

  await check('the team journal records every change with who did it', async () => {
    const forDeputy = await invite(boss, company, deputy, 'procurement');
    assert.equal((await call(deputy, 'POST', '/v1/invitations/accept', { token: forDeputy.token })).status, 200);
    const firstClerk = await invite(boss, company, clerk, 'viewer');
    assert.equal((await call(boss, 'POST', `/v1/companies/${company}/invitations/${firstClerk.id}/revoke`)).status, 204);
    const forClerk = await invite(boss, company, clerk, 'viewer');
    assert.equal((await call(clerk, 'POST', '/v1/invitations/accept', { token: forClerk.token })).status, 200);
    assert.equal((await call(boss, 'PUT', `/v1/companies/${company}/members/${deputy.id}`, { role: 'admin' })).status, 200);
    assert.equal((await call(boss, 'POST', `/v1/companies/${company}/owner`, { userId: deputy.id })).status, 200);
    const read = await journal(deputy);
    assert.equal(read.status, 200);
    assert.deepEqual(read.body.events.map(line).reverse(), [
      `joined ${boss.email} ${boss.email}  owner`,
      // CR-003: a company made the old way works in RFQ; a change of the role applies there too.
      `service_connected ${boss.email} ${boss.email}  admin`,
      `invited ${boss.email}   procurement`,
      `joined ${deputy.email} ${deputy.email}  procurement`,
      `invited ${boss.email}   viewer`,
      `invitation_revoked ${boss.email}  viewer `,
      `invited ${boss.email}   viewer`,
      `joined ${clerk.email} ${clerk.email}  viewer`,
      `role_changed ${boss.email} ${deputy.email} procurement admin`,
      `service_role ${boss.email} ${deputy.email} procurement admin`,
      `role_changed ${boss.email} ${boss.email} owner admin`,
      `role_changed ${boss.email} ${deputy.email} admin owner`,
    ]);
  });

  await check('the invited person gets a letter with the same one-time link the inviter sees', async () => {
    const later = await person('letter');
    const made = await call(boss, 'POST', `/v1/companies/${company}/invitations`, { email: later.email, role: 'sales', locale: 'kk' });
    assert.equal(made.status, 201);
    secrets.push(made.body.token);
    assert.equal(made.body.emailed, true);
    assert.equal(await mailToken(later.email, 'invite'), made.body.token);
    assert.equal((await call(boss, 'POST', `/v1/companies/${company}/invitations`, { email: later.email, role: 'sales', locale: 'xx' })).status, 201,
      'an unknown language falls back to Russian');
    await mailToken(later.email, 'invite');
    assert.equal((await call(boss, 'POST', `/v1/companies/${company}/invitations`, { email: later.email, role: 'sales', extra: 1 })).status, 400);
  });

  await check('a viewer sees colleagues by masked email; others see them in full', async () => {
    const asViewer = (await call(clerk, 'GET', `/v1/companies/${company}/members`)).body.members;
    const own = asViewer.find((m) => m.me);
    assert.equal(own.email, clerk.email, 'the viewer sees their own email');
    const bossRow = asViewer.find((m) => m.userId === boss.id);
    assert.equal(bossRow.email, `r***@${boss.email.split('@')[1]}`);
    assert.ok(!JSON.stringify(asViewer).includes(boss.email) && !JSON.stringify(asViewer).includes(deputy.email));
    const asOwner = (await call(deputy, 'GET', `/v1/companies/${company}/members`)).body.members;
    assert.ok(asOwner.some((m) => m.email === clerk.email) && asOwner.some((m) => m.email === boss.email));
  });

  await check('only the owner and admins read the journal; others get 403 or 404', async () => {
    assert.equal((await journal(boss)).status, 200, 'an admin reads it');
    assert.equal((await journal(clerk)).status, 403, 'a viewer does not');
    assert.equal((await journal(outsider)).status, 404, 'another company does not see it exists');
    assert.equal((await journal(null)).status, 401);
  });

  await check('the journal is reached only through its function: the app role cannot read, change or forge it', async () => {
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      for (const sql of ['SELECT * FROM company_team_events', 'UPDATE company_team_events SET actor_id = NULL',
        'DELETE FROM company_team_events', `INSERT INTO company_team_events (company_id, action) VALUES ('${company}', 'left')`]) {
        await assert.rejects(app.query(sql), (error) => error.code === '42501', sql);
      }
      // Turning the flag on from outside does not help: the policy is for the owner role, not for the app.
      await app.query('BEGIN');
      await app.query("SELECT set_config('smpl.team_journal', 'on', true)");
      await assert.rejects(app.query('SELECT * FROM company_team_events'), (error) => error.code === '42501');
      await app.query('ROLLBACK');
    } finally {
      await app.end();
    }
    const { rows: [{ forced }] } = await owner.query(
      "SELECT relforcerowsecurity AS forced FROM pg_class WHERE oid = 'company_team_events'::regclass");
    assert.equal(forced, true, 'RLS is forced for the owner role too (the local test owner is a superuser, so it is checked by flag)');
  });

  await check('a deleted account shows as deleted in the journal and cannot sign in any more', async () => {
    assert.equal((await call(clerk, 'POST', '/v1/auth/account/delete', { confirmEmail: clerk.email })).status, 204);
    const [last] = (await journal(deputy)).body.events;
    assert.equal(last.action, 'left');
    assert.equal(last.target, null);
    assert.equal(last.targetDeleted, true);
    assert.equal(last.actorDeleted, true);
    const again = await call(null, 'POST', '/v1/auth/sessions', { email: clerk.email, password: clerk.password });
    assert.equal(again.status, 401, 'the old password no longer works');
    const shaped = await call(null, 'POST', '/v1/auth/sessions', { email: `deleted-${clerk.id}@deleted.invalid`, password: 'deleted-account-password' });
    assert.equal(shaped.status, 401, 'nor does the de-identified address');
  });

  await check('a company left without people keeps no contact person; a company with people keeps it', async () => {
    assert.equal((await call(deputy, 'DELETE', `/v1/companies/${company}/members/${boss.id}`)).status, 204);
    const second = await call(outsider, 'POST', '/v1/companies', { legalName: `Другая ${runId}`, businessType: 'TOO' });
    await invite(outsider, second.body.id, deputy, 'sales');
    const contacts = async (id) => (await owner.query('SELECT count(*)::int AS n FROM company_rfq_contacts WHERE company_id = $1', [id])).rows[0].n;
    assert.equal(await contacts(company), 1);
    assert.equal((await call(deputy, 'POST', '/v1/auth/account/delete', { confirmEmail: deputy.email })).status, 204);
    assert.equal(await contacts(company), 0, 'the contact person of the empty company is gone');
    const { rows: [{ n }] } = await owner.query(
      "SELECT count(*)::int AS n FROM company_invitations WHERE company_id = $1 AND revoked_at IS NOT NULL", [second.body.id]);
    assert.equal(n, 1, 'the open invitation to the deleted address is revoked');
    await owner.query('BEGIN');
    await owner.query("SELECT set_config('smpl.team_journal', 'on', true)");
    const { rows: events } = await owner.query(
      'SELECT action FROM company_team_events WHERE company_id = $1 ORDER BY id DESC LIMIT 2', [company]);
    await owner.query('COMMIT');
    assert.deepEqual(events.map((e) => e.action), ['left', 'removed']);
  });

  await check('the server output carries no password, session token or one-time token', async () => {
    await delay(200);
    const printed = Buffer.concat(output).toString();
    assert.ok(printed.length > 0, 'the API printed its start-up lines');
    assert.ok(secrets.length >= 10);
    for (const secret of secrets) assert.ok(!printed.includes(secret), 'a secret is in the server output');
  });

  console.log(`Auth review checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
  await rm(mailDirectory, { recursive: true, force: true });
}
