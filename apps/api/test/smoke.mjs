import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import sharp from 'sharp';
import { productWorkbook } from './xlsx-fixture.mjs';

const api = new URL(process.env.SMPL_TEST_API_URL ?? 'http://127.0.0.1:3001');
const origin = process.env.SMPL_TEST_ORIGIN ?? api.origin;
const mailDirectory = process.env.AUTH_MAIL_DIRECTORY;
const databaseUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.MIGRATION_DATABASE_URL;

assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname), 'Expected a local test API');
assert.ok(mailDirectory && isAbsolute(mailDirectory), 'AUTH_MAIL_DIRECTORY must be absolute');
assert.ok(databaseUrl, 'DATABASE_URL must point to the API runtime connection');
assert.ok(migrationUrl, 'MIGRATION_DATABASE_URL is required for test fixtures');

async function request(method, path, expectedStatus, { body, cookie, requestOrigin = origin, extraHeaders = {} } = {}) {
  const headers = { Origin: requestOrigin, ...extraHeaders };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (cookie) {
    headers.Cookie = cookie;
  }

  const response = await fetch(new URL(path, api), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(response.status, expectedStatus, method + ' ' + path + ' status');

  const payload = await response.text();
  return {
    headers: response.headers,
    body: payload.length ? JSON.parse(payload) : undefined,
  };
}

async function verificationToken(email) {
  const deadline = Date.now() + 5000;

  do {
    const files = await readdir(mailDirectory).catch((error) => {
      if (error.code === 'ENOENT') {
        return [];
      }
      throw error;
    });
    for (const file of files) {
      if (!file.endsWith('.json')) {
        continue;
      }
      const path = join(mailDirectory, file);
      const content = await readFile(path, 'utf8').catch((error) => {
        if (error.code === 'ENOENT') {
          return '';
        }
        throw error;
      });
      if (content.length === 0) {
        continue;
      }
      const delivery = JSON.parse(content);
      if (delivery.email === email) {
        await unlink(path);
        assert.equal(typeof delivery.token, 'string', 'Expected token in development delivery');
        return delivery.token;
      }
    }
    await delay(100);
  } while (Date.now() < deadline);

  assert.fail('Verification message was not delivered to the local mail directory');
}

// All test accounts come from one address, so the per-address sign-in limit (30 in 15 minutes)
// would count every scenario together. Each new account starts with a clean limit window;
// the scenarios that check 429 do so within one account's steps.
async function resetAuthLimits() {
  const fixture = new pg.Client({ connectionString: migrationUrl });
  await fixture.connect();
  try {
    await fixture.query('DELETE FROM auth_rate_limits');
  } finally {
    await fixture.end();
  }
}

async function createAccount(label) {
  await resetAuthLimits();
  const email = label + '-' + randomUUID() + '@example.com';
  const password = randomUUID() + '-Aa!';
  const registration = await request('POST', '/v1/auth/register', 202, { body: { email } });
  assert.equal(registration.body?.token, undefined, 'Registration should not expose a token');

  await request('POST', '/v1/auth/sessions', 401, { body: { email, password } });

  const token = await verificationToken(email);
  await request('POST', '/v1/auth/verify-email', 204, { body: { token, password } });
  await request('POST', '/v1/auth/verify-email', 400, { body: { token, password } });
  await request('POST', '/v1/auth/sessions', 401, {
    body: { email, password: password + '-wrong' },
  });
  const session = await request('POST', '/v1/auth/sessions', 201, {
    body: { email, password },
  });
  const setCookie = session.headers.getSetCookie().find((value) => value.startsWith('smpl_session='));
  assert.ok(setCookie, 'Expected a session cookie');
  assert.ok(/;\s*HttpOnly(?:;|$)/i.test(setCookie), 'Session cookie must be HttpOnly');
  assert.ok(/;\s*SameSite=Strict(?:;|$)/i.test(setCookie), 'Session cookie must be SameSite=Strict');

  const cookie = setCookie.split(';', 1)[0];
  const profile = await request('GET', '/v1/auth/me', 200, { cookie });
  assert.deepEqual(profile.body, session.body);
  assert.equal(profile.body.user.email, email);

  return { cookie, userId: profile.body.user.id, email, password };
}

// Standard sign-up: the password is chosen in the form, the emailed link confirms and signs in.
async function checkStandardSignup() {
  const email = 'signup-' + randomUUID() + '@example.com';
  const password = randomUUID() + '-Aa!';
  await request('POST', '/v1/auth/register', 400, { body: { email, password: 'short' } });
  const registration = await request('POST', '/v1/auth/register', 202, { body: { email, password } });
  const token = await verificationToken(email);
  // The local mail directory mode shows the link in the interface; real SMTP never returns it.
  assert.equal(registration.body.testVerificationPath, '/#' + new URLSearchParams({ token }));

  await request('POST', '/v1/auth/sessions', 401, { body: { email, password } });
  await request('POST', '/v1/auth/verify-email', 400, { body: { token, password: password + '-other' } });
  await request('POST', '/v1/auth/confirm-email', 400, { body: { token: 'not-a-token' } });
  await request('POST', '/v1/auth/confirm-email', 403, { body: { token }, requestOrigin: 'https://evil.example' });
  const confirmed = await request('POST', '/v1/auth/confirm-email', 200, { body: { token } });
  assert.equal(confirmed.body.user.email, email);
  const cookie = cookieFrom(confirmed);
  assert.equal((await request('GET', '/v1/auth/me', 200, { cookie })).body.user.email, email);
  await request('POST', '/v1/auth/confirm-email', 400, { body: { token } });
  await request('POST', '/v1/auth/sessions', 201, { body: { email, password } });

  const fixture = new pg.Client({ connectionString: migrationUrl });
  await fixture.connect();
  let stored;
  try {
    ({ rows: [stored] } = await fixture.query('SELECT password_hash FROM users WHERE email = $1', [email]));
  } finally {
    await fixture.end();
  }
  assert.ok(stored.password_hash.startsWith('argon2id-') && !stored.password_hash.includes(password));

  // A registered address gets neither a new verification nor a link: the answer does not reveal it.
  const again = await request('POST', '/v1/auth/register', 202, { body: { email, password } });
  assert.equal(again.body?.testVerificationPath, undefined);

  // The earlier flow (password set after opening the link) cannot be completed without a password.
  const legacyEmail = 'legacy-' + randomUUID() + '@example.com';
  const legacy = await request('POST', '/v1/auth/register', 202, { body: { email: legacyEmail } });
  assert.equal(legacy.body?.testVerificationPath, undefined);
  const legacyToken = await verificationToken(legacyEmail);
  await request('POST', '/v1/auth/confirm-email', 400, { body: { token: legacyToken } });
  await request('POST', '/v1/auth/verify-email', 204, { body: { token: legacyToken, password } });
}

const factorApi = '/v1/auth/moderator-factor';
const hashToken = (token) => createHash('sha256').update(token).digest();
const hashCookie = (cookie) => hashToken(cookie.slice(cookie.indexOf('=') + 1));

async function checkPasswordReset() {
  const account = await createAccount('reset');
  const other = await createAccount('reset-other');
  const password = randomUUID() + '-New!';
  const path = '/v1/auth/password-reset';
  const start = (email, expected = 202) => request('POST', path, expected, { body: { email, locale: 'kk' } });
  const confirm = (token, expected = 200, options = {}) =>
    request('POST', path + '/confirm', expected, { ...options, body: { token, password } });
  const unknown = 'missing-' + randomUUID() + '@example.com';
  assert.deepEqual((await start(unknown)).body, {});
  for (const name of (await readdir(mailDirectory)).filter((entry) => entry.endsWith('.json'))) {
    assert.notEqual(JSON.parse(await readFile(join(mailDirectory, name), 'utf8')).email, unknown);
  }
  await request('POST', path, 403, { body: { email: account.email }, requestOrigin: 'https://other-origin.example' });
  const localToken = async () => {
    const { body } = await start(account.email);
    const token = await verificationToken(account.email);
    assert.equal(body.testResetPath, '/#' + new URLSearchParams({ reset: token }));
    return token;
  };
  const expired = await localToken();
  const sibling = await localToken();
  const token = await localToken();
  await start(account.email, 429);
  const fixture = new pg.Client({ connectionString: migrationUrl });
  await fixture.connect();
  try {
    const { rows: [stored] } = await fixture.query(
      'SELECT *, expires_at BETWEEN now() + interval \'29 minutes\' AND now() + interval \'30 minutes\' AS ttl_ok FROM password_resets WHERE token_hash = $1',
      [hashToken(token)],
    );
    assert.equal(stored.ttl_ok, true);
    assert.equal(stored.user_id, account.userId);
    assert.deepEqual(stored.token_hash, hashToken(token));
    assert.ok(!JSON.stringify(stored).includes(token));
    await fixture.query("UPDATE password_resets SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [hashToken(expired)]);
  } finally {
    await fixture.end();
  }
  await confirm(expired, 400);
  await confirm(token, 400, other);
  await confirm(token, 403, { requestOrigin: 'https://other-origin.example' });
  const otherSession = cookieFrom(await request('POST', '/v1/auth/sessions', 201,
    { body: { email: account.email, password: account.password } }));
  const updated = await confirm(token);
  assert.deepEqual(updated.body.user, { id: account.userId, email: account.email });
  await request('GET', '/v1/auth/me', 401, account);
  await request('GET', '/v1/auth/me', 401, { cookie: otherSession });
  await request('GET', '/v1/auth/me', 200, { cookie: cookieFrom(updated) });
  await confirm(token, 400);
  await confirm(sibling, 400);
  await request('POST', '/v1/auth/sessions', 401, { body: { email: account.email, password: account.password } });
  await request('POST', '/v1/auth/sessions', 201, { body: { email: account.email, password } });
}
const cookieFrom = (response) => response.headers.getSetCookie()[0].split(';', 1)[0];

function authenticatorCode(secret, offset = 0) {
  const binary = [...secret].map((character) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(character)
    .toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(binary.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const hash = createHmac('sha1', key).update(counter).digest();
  return String((hash.readUInt32BE(hash.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function enableModerator(fixture, moderator, companyId, exerciseRecovery = false) {
  const access = '/v1/moderation/access';
  const queue = '/v1/moderation/company-verifications';
  const setup = (cookie, code, expected = 200) => request('POST', factorApi + '/setup', expected, { cookie, body: { code } });
  const verify = (cookie, code, expected = 200) => request('POST', factorApi + '/verify', expected, { cookie, body: { code } });
  const login = async () => cookieFrom(await request('POST', '/v1/auth/sessions', 201,
    { body: { email: moderator.email, password: moderator.password } }));
  let passwordCookie = moderator.cookie;
  if (exerciseRecovery) {
    for (let index = 0; index < 2; index++) {
      execFileSync(process.execPath, ['dist/moderator.js', 'grant', moderator.email]);
    }
  } else {
    await fixture.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [moderator.userId]);
  }
  assert.deepEqual((await request('GET', access, 200, { cookie: passwordCookie })).body, { canModerate: false, mfa: 'setup' });
  await request('GET', queue, 403, { cookie: passwordCookie });
  await request('PATCH', queue + '/' + companyId, 403, { cookie: passwordCookie, body: { decision: 'approved' } });
  await request('POST', '/v1/moderation/companies/' + companyId + '/subscription-payments', 403, {
    cookie: passwordCookie, body: { reference: 'MFA-BLOCKED', amountMinor: '690000', receivedOn: '2020-01-01' },
  });
  let enrollment;
  if (exerciseRecovery) {
    enrollment = execFileSync(process.execPath, ['dist/moderator.js', 'enroll', moderator.email], { encoding: 'utf8' }).trim();
    await request('GET', '/v1/auth/me', 401, { cookie: passwordCookie });
    passwordCookie = await login();
    await setup(passwordCookie, randomBytes(32).toString('base64url'), 401);
  } else {
    enrollment = randomBytes(32).toString('base64url');
    await fixture.query(`INSERT INTO moderator_factors (user_id, enrollment_hash, enrollment_until)
      VALUES ($1, $2, now() + interval '30 minutes')`, [moderator.userId, hashToken(enrollment)]);
  }
  const { body: { secret } } = await setup(passwordCookie, enrollment);
  assert.deepEqual((await setup(passwordCookie, undefined)).body, { secret });
  await request('GET', queue, 403, { cookie: passwordCookie });
  const code = authenticatorCode(secret);
  const verified = await verify(passwordCookie, code);
  const recoveryCodes = verified.body.recoveryCodes;
  assert.equal(recoveryCodes.length, 8);
  assert.equal(new Set(recoveryCodes).size, 8);
  moderator.cookie = cookieFrom(verified);
  await request('GET', '/v1/auth/me', 401, { cookie: passwordCookie });
  assert.deepEqual((await request('GET', access, 200, moderator)).body, { canModerate: true, mfa: 'verified' });
  await request('GET', queue, 200, moderator);
  await request('GET', '/v1/audit/events', 403, moderator);
  if (!exerciseRecovery) return;

  const secondSession = await login();
  assert.deepEqual((await request('GET', access, 200, { cookie: secondSession })).body, { canModerate: false, mfa: 'verify' });
  await request('GET', queue, 403, { cookie: secondSession });
  const runtime = new pg.Client({ connectionString: databaseUrl });
  await runtime.connect();
  try {
    await assert.rejects(runtime.query('SELECT * FROM moderator_audit'), { code: '42501' });
    await assert.rejects(runtime.query("UPDATE moderator_audit SET outcome = 'failed'"), { code: '42501' });
    await assert.rejects(runtime.query('DELETE FROM moderator_audit'), { code: '42501' });
    await assert.rejects(runtime.query(
      "INSERT INTO moderator_audit(actor_db_role, action, outcome) VALUES (session_user, 'role_grant', 'succeeded')",
    ), { code: '42501' });
    await runtime.query('BEGIN');
    await runtime.query(`SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true),
      set_config('smpl.moderation', 'on', true), set_config('smpl.moderator_session', $3, true)`,
    [moderator.userId, companyId, hashCookie(secondSession).toString('hex')]);
    assert.equal((await runtime.query('SELECT id FROM companies WHERE id = $1', [companyId])).rowCount, 0);
    await assert.rejects(runtime.query("SELECT verify_company_subscription_payment('MFA-DIRECT', 690000, '2020-01-01')"),
      { code: 'SM087' });
  } finally {
    await runtime.query('ROLLBACK');
    await runtime.end();
  }
  await verify(secondSession, code, 401);
  const signedIn = cookieFrom(await verify(secondSession, authenticatorCode(secret, 1)));
  await request('GET', queue, 200, { cookie: signedIn });
  await fixture.query("UPDATE moderator_sessions SET verified_at = now() - interval '8 hours' WHERE token_hash = $1",
    [hashCookie(signedIn)]);
  await request('GET', queue, 403, { cookie: signedIn });
  const recoverySession = await login();
  const { body: { secret: replacement } } = await setup(recoverySession, recoveryCodes[0]);
  assert.notEqual(replacement, secret);
  await request('GET', '/v1/auth/me', 401, moderator);
  await request('GET', '/v1/auth/me', 401, { cookie: signedIn });
  await request('GET', queue, 403, { cookie: recoverySession });
  const recovered = await verify(recoverySession, authenticatorCode(replacement));
  assert.equal(recovered.body.recoveryCodes.length, 8);
  moderator.cookie = cookieFrom(recovered);
  await request('GET', queue, 200, moderator);
  await setup(await login(), recoveryCodes[0], 401);
  const { rows: events } = await fixture.query(
    'SELECT * FROM moderator_audit WHERE actor_user_id = $1 OR target_id = $1 ORDER BY id', [moderator.userId],
  );
  const outcomes = (action) => events.filter((event) => event.action === action).map((event) => event.outcome);
  assert.deepEqual(outcomes('role_grant'), ['succeeded', 'unchanged']);
  assert.deepEqual(outcomes('mfa_invite'), ['succeeded']);
  assert.deepEqual(outcomes('mfa_enrollment_started'), ['succeeded']);
  assert.deepEqual(outcomes('mfa_enrollment_completed'), ['succeeded']);
  assert.deepEqual(outcomes('mfa_recovery_started'), ['succeeded']);
  assert.deepEqual(outcomes('mfa_recovery_completed'), ['succeeded']);
  assert.deepEqual(outcomes('mfa_verify'), ['denied', 'succeeded']);
  assert.deepEqual(Object.keys(events[0]).sort(),
    ['action', 'actor_db_role', 'actor_user_id', 'id', 'occurred_at', 'outcome', 'target_id']);
  const { rows: [{ principal }] } = await fixture.query('SELECT session_user AS principal');
  assert.ok(events.every((event) => Number.isFinite(Date.parse(event.occurred_at))));
  assert.ok(events.filter(({ actor_db_role }) => actor_db_role).every((event) => event.actor_db_role === principal));
  assert.ok(events.filter(({ actor_user_id }) => actor_user_id).every((event) => event.actor_user_id === moderator.userId));
  const auditJson = JSON.stringify(events);
  for (const value of [enrollment, secret, replacement, moderator.password, moderator.cookie.split('=')[1],
    ...recoveryCodes, ...recovered.body.recoveryCodes]) assert.ok(!auditJson.includes(value));
  assert.ok(!events.some((event) => Object.values(event).includes(code)));

  const resetPath = '/v1/auth/password-reset';
  await request('POST', resetPath, 202, { body: { email: moderator.email } });
  const reset = await request('POST', resetPath + '/confirm', 200, {
    body: { token: await verificationToken(moderator.email), password: randomUUID() + '-New!' },
  });
  await request('GET', queue, 401, moderator);
  const resetCookie = cookieFrom(reset);
  assert.deepEqual((await request('GET', access, 200, { cookie: resetCookie })).body,
    { canModerate: false, mfa: 'verify' });
  await request('GET', queue, 403, { cookie: resetCookie });
  moderator.cookie = cookieFrom(await verify(resetCookie, authenticatorCode(replacement, 1)));
}

async function verifyAuditViewer(seller, buyer) {
  const auditor = await createAccount('auditor');
  const accountCommand = (operation) => execFileSync(process.execPath, ['dist/moderator.js', operation, auditor.email],
    { encoding: 'utf8' }).trim();
  const path = '/v1/audit/events';
  const read = (actor, expected, filters = {}) => request('GET', path + '?' + new URLSearchParams(filters), expected, actor);
  const page = (actor = {}) => fetch(new URL('/audit', api), {
    headers: actor.cookie ? { Cookie: actor.cookie } : {}, signal: AbortSignal.timeout(8000),
  });
  await read({}, 401);
  const deniedPage = async (actor, status, text) => {
    const response = await page(actor);
    assert.equal(response.status, status);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const html = await response.text();
    assert.match(html, text);
    assert.doesNotMatch(html, /id="audit-filters"/);
  };
  await deniedPage(undefined, 401, /Войдите в кабинет/);
  for (const actor of [seller, buyer]) {
    await read(actor, 403);
    await deniedPage(actor, 403, /только аудитору/);
  }
  accountCommand('grant-auditor');
  await read(auditor, 403);
  const enrollment = accountCommand('enroll');
  auditor.cookie = cookieFrom(await request('POST', '/v1/auth/sessions', 201,
    { body: { email: auditor.email, password: auditor.password } }));
  assert.deepEqual((await request('GET', '/v1/moderation/access', 200, auditor)).body,
    { canModerate: false, canAudit: false, mfa: 'setup' });
  const { body: { secret } } = await request('POST', factorApi + '/setup', 200, { ...auditor, body: { code: enrollment } });
  auditor.cookie = cookieFrom(await request('POST', factorApi + '/verify', 200,
    { ...auditor, body: { code: authenticatorCode(secret) } }));
  assert.deepEqual((await request('GET', '/v1/moderation/access', 200, auditor)).body,
    { canModerate: false, canAudit: true, mfa: 'verified' });
  await request('GET', '/v1/moderation/company-verifications', 403, auditor);
  const screen = await page(auditor);
  assert.equal(screen.status, 200);
  assert.match(screen.headers.get('cache-control'), /no-store/);
  assert.match(await screen.text(), /id="audit-filters"/);
  await request('POST', path, 404, { ...auditor, body: {} });
  await request('PATCH', path, 404, { ...auditor, body: {} });
  await request('DELETE', path, 404, auditor);

  const fixture = new pg.Client({ connectionString: migrationUrl });
  const runtime = new pg.Client({ connectionString: databaseUrl });
  await fixture.connect();
  await runtime.connect();
  try {
    const { rows: [{ role }] } = await fixture.query('SELECT session_user::text AS role');
    const { rows: markers } = await fixture.query(`
      INSERT INTO moderator_audit (occurred_at, actor_user_id, action, target_id, outcome)
      SELECT local_time AT TIME ZONE 'Asia/Oral', $1, 'company_approve', $2, 'succeeded'
      FROM unnest(ARRAY[
        TIMESTAMP '2024-07-14 23:59:59.999', TIMESTAMP '2024-07-15 00:00:00',
        TIMESTAMP '2024-07-15 23:59:59.999', TIMESTAMP '2024-07-16 00:00:00'
      ]) AS boundaries(local_time)
      RETURNING id::text AS id`, [seller.userId, buyer.userId]);
    await fixture.query(`
      INSERT INTO moderator_audit (occurred_at, actor_user_id, action, target_id, outcome)
      SELECT TIMESTAMP '2024-07-15 12:00:00' AT TIME ZONE 'Asia/Oral', $1, 'company_approve', $2, 'denied'
      FROM generate_series(1, 51)`, [seller.userId, buyer.userId]);
    await fixture.query(`INSERT INTO moderator_audit (occurred_at, actor_db_role, action, target_id, outcome)
      VALUES (TIMESTAMP '2024-07-15 12:00:00' AT TIME ZONE 'Asia/Oral', session_user, 'auditor_grant', $1, 'unchanged')`,
    [auditor.userId]);
    const day = { from: '2024-07-15', to: '2024-07-15' };
    const filters = { ...day, actor: seller.userId, action: 'company_approve' };
    const approved = (await read(auditor, 200, { ...filters, outcome: 'succeeded' })).body;
    assert.deepEqual(approved.items.map(({ id }) => id), [markers[2].id, markers[1].id]);
    assert.deepEqual(Object.keys(approved.items[0]).sort(),
      ['action', 'actorDbRole', 'actorUserId', 'id', 'occurredAt', 'outcome', 'targetId']);
    const grants = (await read(auditor, 200, { ...day, actor: role, action: 'auditor_grant', outcome: 'unchanged' })).body;
    assert.equal(grants.items.length, 1);
    assert.equal(grants.items[0].actorDbRole, role);
    assert.equal(grants.items[0].targetId, auditor.userId);
    const denied = { ...filters, outcome: 'denied' };
    const first = (await read(auditor, 200, denied)).body;
    const second = (await read(auditor, 200, { ...denied, before: first.nextCursor })).body;
    assert.equal(first.items.length, 50);
    assert.equal(second.items.length, 1);
    assert.equal(second.nextCursor, null);
    assert.equal(new Set([...first.items, ...second.items].map(({ id }) => id)).size, 51);
    await read(auditor, 400, { from: '2024-02-30' });
    await read(auditor, 400, { ...day, from: '2024-07-16' });
    await read(auditor, 400, { before: '9223372036854775808' });
    await read(auditor, 400, { action: 'unknown' });
    await read(auditor, 400, { outcome: 'unknown' });

    await runtime.query(`SELECT set_config('smpl.user_id', $1, false),
      set_config('smpl.moderator_session', $2, false)`, [auditor.userId, hashCookie(auditor.cookie).toString('hex')]);
    assert.equal((await runtime.query('SELECT auditor_mfa_active() AS allowed')).rows[0].allowed, true);
    await assert.rejects(runtime.query("UPDATE moderator_audit SET outcome = 'failed'"), { code: '42501' });
    await assert.rejects(runtime.query('DELETE FROM moderator_audit'), { code: '42501' });
    await assert.rejects(runtime.query('SELECT id FROM moderator_audit'), { code: '42501' });
    await assert.rejects(runtime.query(
      "INSERT INTO moderator_audit(actor_db_role, action, outcome) VALUES (session_user, 'auditor_grant', 'succeeded')",
    ), { code: '42501' });
    await assert.rejects(runtime.query("INSERT INTO platform_auditors (user_id) VALUES ($1)", [buyer.userId]), { code: '42501' });
    await assert.rejects(runtime.query("SELECT verify_company_subscription_payment('AUDITOR', 690000, '2024-07-15')"),
      { code: 'SM087' });
    accountCommand('revoke-auditor');
    await read(auditor, 403);
    await deniedPage(auditor, 403, /только аудитору/);
    await assert.rejects(runtime.query('SELECT read_moderator_audit(NULL,NULL,NULL,NULL,NULL,NULL,NULL)'), { code: 'SM088' });
    accountCommand('grant-auditor');
    await read(auditor, 403);
  } finally {
    await runtime.end();
    await fixture.end();
    accountCommand('revoke-auditor');
  }
}

async function assertDatabaseIsolation(owner, stranger, companyId) {
  const client = new pg.Client({ connectionString: databaseUrl, statement_timeout: 5000 });
  await client.connect();
  let inTransaction = false;

  try {
    const role = await client.query(`
      SELECT rolsuper, rolbypassrls
      FROM pg_roles
      WHERE rolname = current_user
    `);
    assert.deepEqual(role.rows, [{ rolsuper: false, rolbypassrls: false }], 'Expected an unprivileged runtime role');
    const privileges = await client.query(`
      SELECT has_table_privilege('company_members', 'INSERT') AS can_grant_membership
    `);
    assert.equal(privileges.rows[0].can_grant_membership, false, 'Membership creation should be restricted');
    await client.query('BEGIN');
    inTransaction = true;

    const lookupCompany = () => client.query('SELECT id FROM companies WHERE id = $1', [companyId]);
    assert.equal((await lookupCompany()).rowCount, 0, 'No request context should expose company rows');

    await client.query(
      "SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)",
      [stranger.userId, companyId],
    );
    assert.equal((await lookupCompany()).rowCount, 0, 'A company ID alone should not provide row access');
    const crossTenantWrite = await client.query(
      'UPDATE companies SET legal_name = $1 WHERE id = $2',
      ['Forbidden RLS edit', companyId],
    );
    assert.equal(crossTenantWrite.rowCount, 0, 'A non-member should not be able to mutate a company');

    await client.query("SELECT set_config('smpl.user_id', $1, true)", [owner.userId]);
    assert.equal((await lookupCompany()).rowCount, 1, 'The company owner should see the row');
    await assert.rejects(
      client.query('UPDATE companies SET published_at = now() WHERE id = $1', [companyId]),
      { code: 'SM002' },
    );
    await client.query('ROLLBACK');
    inTransaction = false;
    assert.equal((await lookupCompany()).rowCount, 0, 'Request context should not survive the transaction');
  } finally {
    try {
      if (inTransaction) {
        await client.query('ROLLBACK');
      }
    } finally {
      await client.end();
    }
  }
}

async function uploadPhoto(path, cookie, content, expectedStatus, requestOrigin = origin) {
  const body = new FormData();
  body.set('photo', new Blob([content], { type: 'image/png' }), 'photo.png');
  const response = await fetch(new URL(path, api), {
    method: 'PUT', headers: { Origin: requestOrigin, Cookie: cookie }, body,
  });
  assert.equal(response.status, expectedStatus, 'Upload ' + path);
  return response.json();
}

async function readPhoto(path, expectedStatus, cookie) {
  const response = await fetch(new URL(path, api), { headers: cookie ? { Cookie: cookie } : {} });
  assert.equal(response.status, expectedStatus, 'Read ' + path);
  if (expectedStatus !== 200) return;
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  assert.match(response.headers.get('cache-control'), /no-store/);
  return Buffer.from(await response.arrayBuffer());
}

async function readProductPage(path, expectedStatus) {
  const response = await fetch(new URL(path, api));
  assert.equal(response.status, expectedStatus, path);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.text();
}

async function assertHomeCategoryCount(slug, expectedCount) {
  const response = await fetch(new URL('/catalog', api));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const html = await response.text();
  assert.match(html, /id="category-navigation-title">Категории<\/h2>/);
  const link = new RegExp('href="/catalog\\?category=' + slug + '&amp;availability=in-stock">([\\s\\S]*?)</a>').exec(html);
  const count = link?.[1].match(/<span>([\d\s]+) в наличии<\/span>/);
  assert.ok(count, 'Expected a category link and count for ' + slug);
  assert.equal(Number(count[1].replace(/\s/g, '')), expectedCount, 'Home count for ' + slug);
}

async function verifyPublication(owner, stranger, companyId) {
  const moderator = await createAccount('moderator');
  const fixture = new pg.Client({ connectionString: migrationUrl });
  await fixture.connect();
  try {
    await enableModerator(fixture, moderator, companyId, true);
    const ownerOptions = { cookie: owner.cookie };
    const strangerOptions = { cookie: stranger.cookie };
    const moderatorOptions = { cookie: moderator.cookie };
    const companyPath = '/v1/companies/' + companyId;
    const verificationPath = companyPath + '/verification';
    const draft = (await request('GET', verificationPath, 200, ownerOptions)).body;
    const publicPath = '/v1/storefronts/' + draft.storefrontSlug;
    const pagePath = '/stores/' + draft.storefrontSlug;
    const createProduct = (path, options, sku, name, stock = 1, categorySlug) => request('POST', path + '/products', 201, {
      ...options, body: { sku, name, priceMinor: '1499901', stock, categorySlug },
    });
    const categories = (await request('GET', '/v1/categories', 200)).body;
    const electronics = { slug: 'electronics', name: 'Электроника' };
    assert.deepEqual(categories.find(({ slug }) => slug === electronics.slug), electronics);
    const categoryItems = async (slug) => (await request('GET', '/v1/catalog?category=' + slug, 200)).body.items;
    // Keep the same imported SKU through publication, checkout, shipment, receipt, and report export.
    const file = productWorkbook([['PUBLIC-A', 'Опубликованный товар <Smpl>', '14999,01', 1]],
      ['Артикул', 'Атауы', 'Бағасы', 'Қалдық', 'Сипаттамасы']);
    const { body: preview } = await request('POST', companyPath + '/products/import/preview', 200, {
      ...ownerOptions, body: { file },
    });
    assert.equal(preview.rows[0].action, 'create');
    assert.equal(preview.rows[0].product.priceMinor, '1499901');
    const importOptions = { ...ownerOptions, body: { file, digest: preview.digest } };
    assert.deepEqual((await request('POST', companyPath + '/products/import/commit', 200, importOptions)).body,
      { created: 1, skipped: 0 });
    assert.deepEqual((await request('POST', companyPath + '/products/import/commit', 200, importOptions)).body,
      { created: 0, skipped: 1 });
    const { body: imported } = await request('GET', companyPath + '/products', 200, ownerOptions);
    assert.equal(imported.items.length, 1);
    assert.equal(imported.items[0].sku, 'PUBLIC-A');
    const ownProduct = await request('PATCH', companyPath + '/products/' + imported.items[0].id, 200, {
      ...ownerOptions, body: { categorySlug: electronics.slug },
    });
    const hiddenProduct = await createProduct(companyPath, ownerOptions, 'ARCHIVE-A', 'Архивная позиция', 1, electronics.slug);
    assert.equal(ownProduct.body.categorySlug, electronics.slug);
    const firstProductPath = companyPath + '/products/' + ownProduct.body.id;
    const favoritesPath = '/v1/buyer/favorites';
    const favoriteRefs = async (options) => (await request('GET', favoritesPath, 200, options)).body.items.map(({ ref }) => ref);
    await request('PATCH', firstProductPath, 404, { ...strangerOptions, body: { categorySlug: 'home' } });
    await request('PATCH', firstProductPath, 400, { ...ownerOptions, body: { categorySlug: 'unknown-category' } });
    await request('GET', '/v1/catalog?category=unknown-category', 400);
    assert.equal((await request('GET', firstProductPath, 200, ownerOptions)).body.categorySlug, electronics.slug);
    const photoPath = firstProductPath + '/photo';
    const image = (background) => sharp({ create: { width: 24, height: 24, channels: 3, background } }).png().toBuffer();
    const original = await image('#23684f');
    const replacement = await image('#ffcf53');
    await uploadPhoto(photoPath, owner.cookie, Buffer.from('<svg/>'), 400);
    await uploadPhoto(photoPath, owner.cookie, original, 403, 'https://example.com');
    await uploadPhoto(photoPath, stranger.cookie, original, 404);
    await uploadPhoto(photoPath, owner.cookie, Buffer.alloc(5 * 1024 * 1024 + 2), 413);
    assert.equal((await uploadPhoto(photoPath, owner.cookie, original, 200)).hasPhoto, true);
    const sellerPhoto = await readPhoto(photoPath, 200, owner.cookie);
    assert.equal((await sharp(sellerPhoto).metadata()).format, 'jpeg');
    await readPhoto(photoPath, 404, stranger.cookie);
    await readPhoto(photoPath, 401);
    await fixture.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')",
      [companyId, stranger.userId]);
    try {
      await readPhoto(photoPath, 200, stranger.cookie);
      await uploadPhoto(photoPath, stranger.cookie, replacement, 403);
      await request('DELETE', photoPath, 403, strangerOptions);
    } finally {
      await fixture.query('DELETE FROM company_members WHERE company_id = $1 AND user_id = $2',
        [companyId, stranger.userId]);
    }
    const { rows: [{ photo_id, public_ref }] } = await fixture.query(
      'SELECT photo_id, public_ref FROM products WHERE id = $1', [ownProduct.body.id],
    );
    const initialPhotoUrl = '/v1/catalog/photos/' + photo_id;
    const publicProductPath = '/products/' + public_ref;
    const favoritePath = favoritesPath + '/' + public_ref;
    const favoriteStatusPath = favoritesPath + '/status?refs=' + public_ref;
    await request('GET', favoritesPath, 401);
    await request('PUT', favoritePath, 401, { body: {} });
    await request('PUT', favoritePath, 404, { ...ownerOptions, body: {} });
    await readPhoto(initialPhotoUrl, 404);
    assert.match(await readProductPage(publicProductPath, 404), /Товар недоступен/);
    await readProductPage('/products/invalid', 404);
    await request('PATCH', companyPath + '/products/' + hiddenProduct.body.id, 200, {
      ...ownerOptions, body: { status: 'archived' },
    });
    await request('GET', publicPath, 404);
    assert.deepEqual((await request('GET', '/v1/catalog?q=PUBLIC-A', 200)).body.items, []);
    assert.deepEqual(await categoryItems(electronics.slug), []);
    await assertHomeCategoryCount(electronics.slug, 0);
    assert.equal((await fetch(new URL(pagePath, api))).status, 404);
    const publicationPath = companyPath + '/storefront/publish';
    const queuePath = '/v1/moderation/company-verifications';
    const decisionPath = queuePath + '/' + companyId;
    const submit = () => request('POST', verificationPath, 201, { ...ownerOptions, body: {} });
    const decide = (decision, expectedStatus, reason) => request('PATCH', decisionPath, expectedStatus, {
      ...moderatorOptions, body: { decision, reason },
    });

    assert.equal((await request('GET', '/v1/moderation/access', 200, ownerOptions)).body.canModerate, false);
    assert.equal((await request('GET', '/v1/moderation/access', 200, moderatorOptions)).body.canModerate, true);
    await request('GET', queuePath, 403, strangerOptions);
    await request('GET', verificationPath, 404, strangerOptions);
    await request('POST', verificationPath, 404, { ...strangerOptions, body: {} });
    assert.equal((await request('GET', verificationPath, 200, ownerOptions)).body.status, 'draft');
    await request('POST', publicationPath, 409, { ...ownerOptions, body: {} });

    assert.equal((await submit()).body.status, 'pending');
    await request('GET', publicPath, 404);
    assert.deepEqual((await request('GET', '/v1/catalog?q=PUBLIC-A', 200)).body.items, []);
    await request('POST', verificationPath, 409, { ...ownerOptions, body: {} });
    await request('POST', publicationPath, 409, { ...ownerOptions, body: {} });
    await request('PATCH', companyPath, 409, { ...ownerOptions, body: { legalName: 'Unreviewed change' } });
    await request('PATCH', decisionPath, 403, { ...ownerOptions, body: { decision: 'approved' } });
    assert.ok((await request('GET', queuePath, 200, moderatorOptions)).body.items.some((item) => item.companyId === companyId));

    await decide('rejected', 400);
    await decide('rejected', 200, 'Уточните сведения о компании');
    const rejected = (await request('GET', verificationPath, 200, ownerOptions)).body;
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.reason, 'Уточните сведения о компании');
    await request('GET', publicPath, 404);
    await request('POST', publicationPath, 409, { ...ownerOptions, body: {} });
    await request('PATCH', companyPath, 200, { ...ownerOptions, body: { legalName: 'Updated Smpl Test Company' } });
    assert.equal((await submit()).body.status, 'pending');

    await fixture.query("ALTER TABLE moderator_audit ADD CONSTRAINT smpl_test_audit_failure CHECK (action <> 'company_approve') NOT VALID");
    try {
      await decide('approved', 500);
      assert.equal((await request('GET', verificationPath, 200, ownerOptions)).body.status, 'pending');
    } finally {
      await fixture.query('ALTER TABLE moderator_audit DROP CONSTRAINT smpl_test_audit_failure');
    }
    await decide('approved', 200);
    await decide('approved', 409);
    const approved = (await request('GET', verificationPath, 200, ownerOptions)).body;
    assert.equal(approved.status, 'approved');
    assert.equal(approved.reason, null);
    const { rows: decisions } = await fixture.query(`
      SELECT action, outcome FROM moderator_audit
      WHERE actor_user_id = $1 AND target_id = $2 AND action LIKE 'company_%' ORDER BY id`,
    [moderator.userId, companyId]);
    assert.deepEqual(decisions, [
      { action: 'company_decision', outcome: 'denied' },
      { action: 'company_decision', outcome: 'denied' },
      { action: 'company_reject', outcome: 'succeeded' },
      { action: 'company_decision', outcome: 'failed' },
      { action: 'company_approve', outcome: 'succeeded' },
      { action: 'company_decision', outcome: 'denied' },
    ]);
    assert.equal((await fixture.query(
      'SELECT count(*)::int AS count FROM moderator_audit a WHERE position($1 in to_jsonb(a)::text) > 0',
      ['Уточните сведения о компании'],
    )).rows[0].count, 0);
    await request('GET', publicPath, 404);
    assert.deepEqual(await categoryItems(electronics.slug), []);
    await assertHomeCategoryCount(electronics.slug, 0);
    assert.deepEqual((await request('GET', '/v1/catalog?q=PUBLIC-A', 200)).body.items, []);
    await request('POST', publicationPath, 404, { ...strangerOptions, body: {} });
    await readPhoto(initialPhotoUrl, 404);
    await readProductPage(publicProductPath, 404);
    // An existing save must stay hidden while the approved storefront is unpublished.
    await fixture.query('INSERT INTO buyer_favorites (user_id, product_ref) VALUES ($1, $2)', [owner.userId, public_ref]);
    assert.deepEqual(await favoriteRefs(ownerOptions), []);
    assert.deepEqual((await request('GET', favoriteStatusPath, 200, ownerOptions)).body.refs, []);
    await request('PUT', favoritePath, 404, { ...ownerOptions, body: {} });
    assert.equal((await request('POST', publicationPath, 201, { ...ownerOptions, body: {} })).body.status, 'published');
    assert.deepEqual(await favoriteRefs(ownerOptions), [public_ref]);
    await request('DELETE', favoritePath, 204, ownerOptions);
    await request('PUT', favoritePath, 403, { ...ownerOptions, requestOrigin: 'https://example.com', body: {} });
    await Promise.all([
      request('PUT', favoritePath, 204, { ...ownerOptions, body: {} }),
      request('PUT', favoritePath, 204, { ...ownerOptions, body: {} }),
    ]);
    assert.deepEqual(await favoriteRefs(ownerOptions), [public_ref]);
    assert.deepEqual((await request('GET', favoriteStatusPath, 200, ownerOptions)).body.refs, [public_ref]);
    assert.deepEqual((await request('GET', favoriteStatusPath, 200, strangerOptions)).body.refs, []);
    await request('DELETE', favoritePath, 204, strangerOptions);
    assert.deepEqual(await favoriteRefs(ownerOptions), [public_ref]);
    for (const options of [ownerOptions, strangerOptions, {}]) {
      const page = await fetch(new URL('/favorites', api), { headers: options.cookie ? { Cookie: options.cookie } : {} });
      assert.equal(page.status, 200);
      assert.equal(page.headers.get('cache-control'), 'no-store, private');
      const favorites = await page.text();
      assert.match(favorites, /<h1>Избранное<\/h1>/);
      assert.equal(favorites.includes('data-favorite-ref="' + public_ref + '" data-favorite-saved="true"'),
        options === ownerOptions);
      if (!options.cookie) assert.match(favorites, /href="\/\?next=%2Ffavorites"/);
    }
    assert.deepEqual((await categoryItems(electronics.slug)).map(({ sku, category }) => ({ sku, category })),
      [{ sku: 'PUBLIC-A', category: electronics }]);
    assert.deepEqual(await categoryItems('home'), []);
    await assertHomeCategoryCount('home', 0);
    await assertHomeCategoryCount(electronics.slug, 1);
    const inStockPage = await fetch(new URL('/catalog?category=electronics&availability=in-stock', api));
    const inStockHtml = await inStockPage.text();
    assert.equal(inStockPage.status, 200);
    assert.match(inStockHtml, /<option value="electronics" selected>/);
    assert.match(inStockHtml, /<option value="in-stock" selected>/);
    assert.doesNotMatch(inStockHtml, /id="category-navigation-title"/);
    await request('PATCH', firstProductPath, 200, { ...ownerOptions, body: { stock: 0 } });
    await assertHomeCategoryCount(electronics.slug, 0);
    await request('PATCH', firstProductPath, 200, { ...ownerOptions, body: { stock: 3 } });
    await assertHomeCategoryCount(electronics.slug, 1);
    await fixture.query('UPDATE products SET reserved_stock = stock WHERE id = $1', [ownProduct.body.id]);
    try {
      await assertHomeCategoryCount(electronics.slug, 0);
      assert.deepEqual((await request('GET', '/v1/catalog?category=electronics&availability=in-stock', 200)).body.items, []);
    } finally {
      await fixture.query('UPDATE products SET reserved_stock = 0 WHERE id = $1', [ownProduct.body.id]);
      await request('PATCH', firstProductPath, 200, { ...ownerOptions, body: { stock: 1 } });
    }
    await assertHomeCategoryCount(electronics.slug, 1);
    assert.deepEqual(await readPhoto(initialPhotoUrl, 200), sellerPhoto);
    assert.equal((await request('GET', publicPath, 200)).body.items[0].photoUrl, initialPhotoUrl);
    assert.equal((await request('GET', '/v1/catalog?q=PUBLIC-A', 200)).body.items[0].photoUrl, initialPhotoUrl);
    for (const path of [pagePath, '/catalog?q=PUBLIC-A']) {
      const page = await fetch(new URL(path, api));
      assert.match(page.headers.get('content-security-policy'), /img-src 'self'/);
      const html = await page.text();
      assert.ok(html.includes('src="' + initialPhotoUrl + '"'));
      assert.ok(html.includes('href="' + publicProductPath + '"'));
      assert.ok(html.includes('data-favorite-ref="' + public_ref + '" data-favorite-saved="false"'));
    }
    await request('PATCH', firstProductPath, 200, { ...ownerOptions, body: { description: 'Описание <опубликованного> товара' } });
    const details = await readProductPage(publicProductPath, 200);
    assert.match(details, /<h1 translate="no">Опубликованный товар &lt;Smpl&gt;<\/h1>/);
    assert.match(details, /Описание &lt;опубликованного&gt; товара/);
    assert.match(details, /14\s999,01\s₸/);
    assert.match(details, /В наличии/);
    assert.match(details, /href="\/catalog\?category=electronics">Электроника<\/a>/);
    assert.ok(details.includes('src="' + initialPhotoUrl + '"'));
    assert.ok(details.includes('href="' + pagePath + '"'));
    assert.ok(details.includes('data-cart-add="' + public_ref + '">В корзину</button><span class="cart-feedback"'));
    assert.ok(details.includes('src="/assets/buyer-favorites.js"'));
    assert.ok(details.includes('data-favorite-ref="' + public_ref + '" data-favorite-saved="false"'));
    assert.ok(!details.includes('Private Publication Seller') && !details.includes(ownProduct.body.id));
    await readProductPage('/products/' + ownProduct.body.id, 404);
    await request('PATCH', firstProductPath, 200, { ...ownerOptions, body: { description: '' } });
    await uploadPhoto(photoPath, owner.cookie, replacement, 200);
    const currentPhoto = (await request('GET', publicPath, 200)).body.items[0].photoUrl;
    assert.notEqual(currentPhoto, initialPhotoUrl);
    await readPhoto(initialPhotoUrl, 404);
    assert.notDeepEqual(await readPhoto(currentPhoto, 200), sellerPhoto);
    await request('PATCH', firstProductPath, 200, { ...ownerOptions, body: { status: 'archived' } });
    assert.deepEqual(await favoriteRefs(ownerOptions), []);
    assert.deepEqual((await request('GET', favoriteStatusPath, 200, ownerOptions)).body.refs, []);
    await request('PUT', favoritePath, 404, { ...ownerOptions, body: {} });
    assert.equal((await fixture.query('SELECT 1 FROM buyer_favorites WHERE user_id = $1 AND product_ref = $2',
      [owner.userId, public_ref])).rowCount, 1);
    assert.deepEqual(await categoryItems(electronics.slug), []);
    await assertHomeCategoryCount(electronics.slug, 0);
    await readPhoto(currentPhoto, 404);
    assert.doesNotMatch(await readProductPage(publicProductPath, 404), /Опубликованный товар|data-cart-add=/);
    assert.deepEqual((await request('GET', publicPath, 200)).body.items, []);
    await readPhoto(photoPath, 200, owner.cookie);
    await request('PATCH', firstProductPath, 200, { ...ownerOptions, body: { status: 'active' } });
    assert.deepEqual(await favoriteRefs(ownerOptions), [public_ref]);
    await readPhoto(currentPhoto, 200);
    await assertHomeCategoryCount(electronics.slug, 1);
    assert.ok((await readProductPage(publicProductPath, 200)).includes('src="' + currentPhoto + '"'));
    assert.equal((await categoryItems(electronics.slug))[0].ref, public_ref);
    assert.equal((await request('PATCH', firstProductPath, 200, { ...ownerOptions, body: { categorySlug: 'home' } })).body.categorySlug, 'home');
    assert.deepEqual(await categoryItems(electronics.slug), []);
    assert.equal((await categoryItems('home'))[0].ref, public_ref);
    assert.equal((await request('PATCH', firstProductPath, 200, { ...ownerOptions, body: { categorySlug: null } })).body.categorySlug, null);
    assert.deepEqual(await categoryItems('home'), []);
    await request('DELETE', photoPath, 404, strangerOptions);
    assert.equal((await request('DELETE', photoPath, 200, ownerOptions)).body.hasPhoto, false);
    await readPhoto(currentPhoto, 404);
    await request('POST', publicationPath, 201, { ...ownerOptions, body: {} });
    await request('PATCH', companyPath, 409, { ...ownerOptions, body: { businessType: 'IP' } });
    assert.equal((await request('GET', verificationPath, 200, ownerOptions)).body.storefrontStatus, 'published');

    const { body: secondCompany } = await request('POST', '/v1/companies', 201, {
      ...strangerOptions, body: { legalName: 'Private Second Seller', businessType: 'IP' },
    });
    const secondPath = '/v1/companies/' + secondCompany.id;
    await createProduct(secondPath, strangerOptions, 'PUBLIC-B', 'Товар второй компании', 0);
    const { body: secondDraft } = await request('POST', secondPath + '/verification', 201, { ...strangerOptions, body: {} });
    await request('PATCH', queuePath + '/' + secondCompany.id, 200, { ...moderatorOptions, body: { decision: 'approved' } });
    await request('POST', secondPath + '/storefront/publish', 201, { ...strangerOptions, body: {} });
    assert.notEqual(draft.storefrontSlug, secondDraft.storefrontSlug);
    const { body: secondPublic } = await request('GET', '/v1/storefronts/' + secondDraft.storefrontSlug, 200);
    assert.equal(secondPublic.storefront.name, 'Магазин Smpl');
    assert.equal(secondPublic.items[0].inStock, false);
    assert.equal(secondPublic.items[0].sku, 'PUBLIC-B');
    assert.ok(!JSON.stringify(secondPublic).includes('Private Second Seller'));
    const soldOut = await readProductPage('/products/' + secondPublic.items[0].ref, 200);
    assert.match(soldOut, /Нет в наличии/);
    assert.doesNotMatch(soldOut, /data-cart-add=|class="product-detail-photo"/);
    const secondRef = secondPublic.items[0].ref;
    await request('PUT', favoritesPath + '/' + secondRef, 204, { ...strangerOptions, body: {} });
    assert.deepEqual(await favoriteRefs(strangerOptions), [secondRef]);
    assert.deepEqual(await favoriteRefs(ownerOptions), [public_ref]);
    assert.deepEqual((await request('GET', favoritesPath + '?before=' + public_ref, 200, strangerOptions)).body.items, []);

    const { body: storefront } = await request('GET', publicPath, 200);
    const publicRef = storefront.items[0].ref;
    assert.match(publicRef, /^[a-f0-9-]{36}$/);
    assert.notEqual(publicRef, ownProduct.body.id);
    assert.deepEqual(storefront, {
      storefront: { slug: draft.storefrontSlug, name: 'Витрина Smpl Тест' },
      items: [{ ref: publicRef, sku: 'PUBLIC-A', name: 'Опубликованный товар <Smpl>', description: '', priceMinor: '1499901', inStock: true }],
      nextCursor: null,
    });
    await verifyPublicCatalog(fixture, companyId, secondCompany.id, draft.storefrontSlug, secondDraft.storefrontSlug, publicRef, owner);
    const secondProductPath = secondPath + '/products/' + (await request('GET', secondPath + '/products', 200, strangerOptions)).body.items[0].id;
    await verifyBuyerCart(ownerOptions, strangerOptions, firstProductPath, secondProductPath, publicRef, secondPublic.items[0].ref);
    await verifyCheckout(fixture, ownerOptions, strangerOptions, firstProductPath, secondProductPath, publicRef, secondPublic.items[0].ref);
    const response = await fetch(new URL(pagePath, api));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const html = await response.text();
    assert.match(html, /Опубликованный товар &lt;Smpl&gt;/);
    assert.ok(!html.includes('Товар второй компании') && !html.includes('Архивная позиция'));
    await request('GET', companyPath + '/products/' + ownProduct.body.id, 404, strangerOptions);
    const runtime = new pg.Client({ connectionString: databaseUrl });
    await runtime.connect();
    try {
      await runtime.query('BEGIN');
      await runtime.query(
        "SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)",
        [stranger.userId, companyId],
      );
      assert.equal((await runtime.query('SELECT legal_name FROM companies WHERE id = $1', [companyId])).rowCount, 0);
      assert.equal((await runtime.query('SELECT stock FROM products WHERE id = $1', [ownProduct.body.id])).rowCount, 0);
      assert.equal((await runtime.query('SELECT product_ref FROM buyer_favorites WHERE user_id = $1', [owner.userId])).rowCount, 0);
      await assert.rejects(
        runtime.query('INSERT INTO buyer_favorites (user_id, product_ref) VALUES ($1, $2)', [owner.userId, secondRef]),
        { code: '42501' },
      );
    } finally {
      await runtime.query('ROLLBACK');
      await runtime.end();
    }
    await request('PATCH', companyPath + '/products/' + ownProduct.body.id, 200, {
      ...ownerOptions, body: { status: 'archived' },
    });
    assert.deepEqual((await request('GET', publicPath, 200)).body.items, []);
    assert.deepEqual((await request('GET', '/v1/catalog?q=PUBLIC-A', 200)).body.items, []);

    const { rows } = await fixture.query(
      'SELECT action, actor_id FROM company_verification_events WHERE company_id = $1 ORDER BY id', [companyId],
    );
    assert.deepEqual(rows.map((item) => item.action), ['pending', 'rejected', 'pending', 'approved', 'published']);
    assert.equal(rows[3].actor_id, moderator.userId);
    await request('DELETE', '/v1/auth/sessions/current', 204, moderatorOptions);
  } finally {
    try {
      execFileSync(process.execPath, ['dist/moderator.js', 'revoke', moderator.email]);
      const { rows: [revoke] } = await fixture.query(
        "SELECT action, outcome, actor_db_role = session_user AS is_operator FROM moderator_audit WHERE action = 'role_revoke' AND target_id = $1",
        [moderator.userId],
      );
      assert.deepEqual(revoke, { action: 'role_revoke', outcome: 'succeeded', is_operator: true });
    } finally {
      await fixture.end();
    }
  }
}

async function verifyPublicCatalog(fixture, firstId, secondId, firstSlug, secondSlug, publicRef, owner) {
  const search = async (params, code = 200) => (await request(
    'GET', '/v1/catalog?' + new URLSearchParams(params), code,
  )).body;
  const firstProduct = {
    ref: publicRef, sku: 'PUBLIC-A', name: 'Опубликованный товар <Smpl>', description: '', priceMinor: '1499901', inStock: true,
    seller: { name: 'Витрина Smpl Тест', slug: firstSlug },
  };
  assert.deepEqual((await search({ q: 'ОПУБЛИКОВАННЫЙ' })).items, [firstProduct]);
  assert.deepEqual((await search({ q: 'ARCHIVE-A' })).items, []);
  assert.deepEqual((await search({ q: 'PUBLIC-%' })).items, []);
  assert.deepEqual((await search({ q: 'public-', minPrice: '14999,01', maxPrice: '14999.01',
    availability: 'in-stock' })).items, [firstProduct]);
  const out = (await search({ q: 'public-', availability: 'out-of-stock' })).items;
  assert.equal(out.length, 1);
  assert.equal(out[0].seller.slug, secondSlug);
  assert.equal(out[0].inStock, false);
  assert.deepEqual((await search({ q: 'public-', maxPrice: '14999.00' })).items, []);
  await search({ minPrice: '2.00', maxPrice: '1.99' }, 400);
  await search({ minPrice: '1.001' }, 400);

  const fromA = Array.from({ length: 50 }, (_, index) => [
    firstId, 'PAGE-' + String(index + 1).padStart(3, '0'), 'Позиция первой витрины',
  ]);
  const fromB = ['PAGE-050', 'PAGE-051', 'PAGE-052', 'AA-PUBLIC-A'].map((sku) => [
    secondId, sku, 'Позиция второй витрины',
  ]);
  const { rows: [{ active_product_limit: originalLimit }] } = await fixture.query(
    "SELECT active_product_limit FROM subscription_plans WHERE code = 'FREE'",
  );
  try {
    // The pagination fixtures require more than one full page of products in a published store.
    await fixture.query("UPDATE subscription_plans SET active_product_limit = 100 WHERE code = 'FREE'");
    const fixtures = [...fromA, ...fromB].map(([company_id, sku, name]) => ({ company_id, sku, name }));
    await fixture.query(
      `INSERT INTO products (company_id, sku, name, price_minor, stock, category_slug)
       SELECT company_id, sku, name, 100, 1, 'home' FROM jsonb_to_recordset($1::jsonb)
       AS items(company_id uuid, sku text, name text)`, [JSON.stringify(fixtures)],
    );
    assert.deepEqual((await search({ q: 'public-a' })).items.map(({ sku }) => sku), ['PUBLIC-A', 'AA-PUBLIC-A']);
    const params = { q: 'page-', minPrice: '1.00', availability: 'in-stock', category: 'home' };
    const page1 = await search(params);
    assert.equal(page1.items.length, 50);
    assert.ok(page1.nextCursor);
    const page2 = await search({ ...params, cursor: page1.nextCursor });
    assert.equal(page2.items.length, 3);
    assert.equal(page2.nextCursor, null);
    assert.equal(page1.items.at(-1).sku, 'PAGE-050');
    assert.equal(page2.items[0].sku, 'PAGE-050');
    assert.notEqual(page1.items.at(-1).seller.slug, page2.items[0].seller.slug);
    assert.equal(new Set([...page1.items, ...page2.items].map((item) => item.sku + '/' + item.seller.slug)).size, 53);
    await search({ ...params, availability: 'out-of-stock', cursor: page1.nextCursor }, 400);
    await search({ ...params, category: 'electronics', cursor: page1.nextCursor }, 400);
    assert.ok([...page1.items, ...page2.items].every(({ category }) => category.slug === 'home'));
    await assertHomeCategoryCount('home', fixtures.length);

    const htmlResponse = await fetch(new URL('/catalog?' + new URLSearchParams(params), api));
    assert.equal(htmlResponse.status, 200);
    const html = await htmlResponse.text();
    assert.match(html, /href="\/stores\/shop-[a-f0-9]{32}"/);
    assert.match(html, /href="\/catalog\?q=page-&amp;minPrice=1.00&amp;availability=in-stock&amp;category=home&amp;cursor=/);
    assert.match(html, /<option value="home" selected>Дом и сад<\/option>/);
    assert.match(html, /Следующая страница/);
    const invalid = await fetch(new URL('/catalog?minPrice=5&maxPrice=2', api));
    assert.equal(invalid.status, 400);
    assert.match(await invalid.text(), /Минимальная цена не может превышать максимальную/);

    await fixture.query(
      `UPDATE products SET
         price_minor = CASE sku WHEN 'PAGE-001' THEN 101 WHEN 'PAGE-052' THEN 103 ELSE 102 END,
         created_at = CASE sku
           WHEN 'PAGE-001' THEN '2025-04-04T12:00:00.000001Z'::timestamptz
           WHEN 'PAGE-052' THEN '2025-04-04T12:00:00.000003Z'::timestamptz
           ELSE '2025-04-04T12:00:00.000002Z'::timestamptz
         END
       WHERE company_id = ANY($1::uuid[]) AND sku LIKE 'PAGE-%'`, [[firstId, secondId]],
    );
    const relevance = [...page1.items, ...page2.items];
    const lowest = relevance.find(({ sku }) => sku === 'PAGE-001');
    const highest = relevance.find(({ sku }) => sku === 'PAGE-052');
    const tied = relevance.filter(({ sku }) => sku !== 'PAGE-001' && sku !== 'PAGE-052');
    const ascending = [lowest, ...tied, highest].map(({ ref }) => ref);
    const descending = [highest, ...tied, lowest].map(({ ref }) => ref);
    await search({ ...params, sort: 'invalid' }, 400);
    for (const [sort, expected] of [
      ['price-asc', ascending], ['price-desc', descending], ['newest', descending],
    ]) {
      const sortedParams = { ...params, maxPrice: '1.03', sort };
      const first = await search(sortedParams);
      assert.equal(first.items.length, 50);
      assert.ok(first.nextCursor);
      const second = await search({ ...sortedParams, cursor: first.nextCursor });
      assert.equal(second.nextCursor, null);
      const actual = [...first.items, ...second.items].map(({ ref }) => ref);
      assert.equal(new Set(actual).size, expected.length);
      assert.deepEqual(actual, expected, 'Page order with ties for ' + sort);
      await search({ ...sortedParams, sort: 'relevance', cursor: first.nextCursor }, 400);
      const mismatch = sort === 'price-asc' ? 'price-desc' : 'price-asc';
      await search({ ...sortedParams, sort: mismatch, cursor: first.nextCursor }, 400);
      const sortedHtml = await fetch(new URL('/catalog?' + new URLSearchParams(sortedParams), api));
      assert.equal(sortedHtml.status, 200);
      const sortedMarkup = await sortedHtml.text();
      assert.ok(sortedMarkup.includes('<option value="' + sort + '" selected>'));
      const next = sortedMarkup.match(/href="([^"]+)">Следующая страница<\/a>/);
      assert.ok(next);
      const nextParams = new URL(next[1].replaceAll('&amp;', '&'), api).searchParams;
      for (const [key, value] of Object.entries(sortedParams)) assert.equal(nextParams.get(key), value);
      assert.equal(nextParams.get('cursor'), first.nextCursor);
    }
    // The cursor issued before switching order stays valid in the original relevance view.
    assert.deepEqual((await search({ ...params, cursor: page1.nextCursor })).items.map(({ ref }) => ref),
      page2.items.map(({ ref }) => ref));

    await fixture.query(
      `INSERT INTO buyer_favorites (user_id, product_ref)
       SELECT $1, public_ref FROM products WHERE company_id = ANY($2::uuid[]) AND sku LIKE 'PAGE-%'`,
      [owner.userId, [firstId, secondId]],
    );
    const favoritesPath = '/v1/buyer/favorites';
    const favoritesPage = (await request('GET', favoritesPath, 200, { cookie: owner.cookie })).body;
    assert.equal(favoritesPage.items.length, 50);
    assert.ok(favoritesPage.nextCursor);
    const remaining = (await request('GET', favoritesPath + '?before=' + favoritesPage.nextCursor, 200,
      { cookie: owner.cookie })).body;
    assert.equal(remaining.nextCursor, null);
    assert.deepEqual(new Set([...favoritesPage.items, ...remaining.items].map(({ ref }) => ref)),
      new Set([publicRef, ...relevance.map(({ ref }) => ref)]));
  } finally {
    try {
      await fixture.query(
        `DELETE FROM products WHERE company_id = ANY($1::uuid[]) AND (sku LIKE 'PAGE-%' OR sku = 'AA-PUBLIC-A')`,
        [[firstId, secondId]],
      );
    } finally {
      await fixture.query("UPDATE subscription_plans SET active_product_limit = $1 WHERE code = 'FREE'", [originalLimit]);
    }
  }
}

async function verifyBuyerCart(owner, stranger, firstProduct, secondProduct, firstRef, secondRef) {
  const path = '/v1/cart';
  const items = path + '/items';
  const add = (buyer, ref, quantity, code) => request('POST', items, code, { ...buyer, body: { productRef: ref, quantity } });
  const editProduct = (seller, productPath, body) => request('PATCH', productPath, 200, { ...seller, body });
  const read = async (buyer) => (await request('GET', path, 200, buyer)).body;
  const getLine = (cart, lineId) => cart.groups.flatMap((group) => group.items).find((item) => item.id === lineId);
  await request('GET', path, 401);
  await add(owner, firstRef, 0, 400);
  await add(owner, secondRef, 1, 409);
  await editProduct(owner, firstProduct, { stock: 5 });
  await editProduct(stranger, secondProduct, { stock: 4 });

  const { body: first } = await add(owner, firstRef, 2, 201);
  const { body: second } = await add(owner, secondRef, 1, 201);
  const { body: otherBuyer } = await add(stranger, firstRef, 1, 201);
  const current = await read(owner);
  assert.equal(current.groups.length, 2);
  assert.equal(current.currency, 'KZT');
  assert.equal(current.totalMinor, '4499703');
  assert.equal(current.groups[0].subtotalMinor, '2999802');
  assert.equal(getLine(current, otherBuyer.id), undefined);
  assert.equal(getLine(await read(stranger), first.id), undefined);
  await request('PATCH', items + '/' + first.id, 404, { ...stranger, body: { quantity: 1 } });
  await request('DELETE', items + '/' + first.id, 404, stranger);
  const runtime = new pg.Client({ connectionString: databaseUrl });
  await runtime.connect();
  try {
    await runtime.query('BEGIN');
    const actor = await request('GET', '/v1/auth/me', 200, stranger);
    await runtime.query("SELECT set_config('smpl.user_id', $1, true)", [actor.body.user.id]);
    assert.equal((await runtime.query('SELECT id FROM cart_items WHERE id = $1', [first.id])).rowCount, 0);
    assert.equal((await runtime.query('UPDATE cart_items SET quantity = 1 WHERE id = $1', [first.id])).rowCount, 0);
  } finally {
    await runtime.query('ROLLBACK');
    await runtime.end();
  }

  const simultaneous = await Promise.all(Array.from({ length: 2 }, () => fetch(new URL(items, api), {
    method: 'POST', headers: { Cookie: owner.cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ productRef: firstRef, quantity: 2 }),
  })));
  assert.deepEqual(simultaneous.map((response) => response.status).sort(), [201, 409]);
  assert.equal(getLine(await read(owner), first.id).quantity, 4);
  await request('PATCH', items + '/' + first.id, 200, { ...owner, body: { quantity: 2 } });

  await editProduct(owner, firstProduct, { priceMinor: '1590000' });
  const repriced = await read(owner);
  assert.equal(repriced.totalMinor, '4679901');
  assert.equal(getLine(repriced, first.id).priceChanged, true);
  assert.equal(getLine(repriced, first.id).addedPriceMinor, '1499901');
  await editProduct(owner, firstProduct, { stock: 1 });
  const shortage = await read(owner);
  assert.equal(getLine(shortage, first.id).status, 'insufficient_stock');
  assert.equal(shortage.totalMinor, '1499901');
  assert.equal(shortage.blockedItems, 1);
  await request('PATCH', items + '/' + first.id, 409, { ...owner, body: { quantity: 2 } });
  await request('PATCH', items + '/' + first.id, 200, { ...owner, body: { quantity: 1 } });
  assert.equal((await read(owner)).totalMinor, '3089901');

  await editProduct(owner, firstProduct, { status: 'archived' });
  const archived = await read(owner);
  assert.equal(getLine(archived, first.id).status, 'unavailable');
  assert.equal(getLine(archived, first.id).priceMinor, null);
  assert.equal(archived.totalMinor, '1499901');
  await add(owner, firstRef, 1, 409);
  await request('DELETE', items + '/' + first.id, 204, owner);
  await request('DELETE', items + '/' + second.id, 204, owner);
  await request('DELETE', items + '/' + otherBuyer.id, 204, stranger);
  assert.deepEqual((await read(owner)).groups, []);
  await editProduct(owner, firstProduct, { status: 'active', priceMinor: '1499901' });
  await editProduct(stranger, secondProduct, { stock: 0 });

  const page = await fetch(new URL('/cart', api));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id="buyer-cart"/);
  const asset = await fetch(new URL('/assets/cart-actions.js', api));
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /javascript/);
}

async function verifyCheckout(fixture, owner, stranger, firstProduct, secondProduct, firstRef, secondRef) {
  const path = '/v1/cart';
  const checkout = path + '/checkout';
  const add = (buyer, ref, code = 201) => request('POST', path + '/items', code,
    { ...buyer, body: { productRef: ref, quantity: 1 } });
  const editProduct = (seller, productPath, body) => request('PATCH', productPath, 200, { ...seller, body });
  const cart = async (buyer) => (await request('GET', path, 200, buyer)).body;
  const quote = (data) => data.groups.flatMap((group) => group.items.map(({ id, quantity, priceMinor }) => ({ id, quantity, priceMinor })));
  const place = (buyer, key, items, code = 200) => request('POST', checkout, code, {
    ...buyer, body: { items }, extraHeaders: { 'Idempotency-Key': key },
  });
  const inventory = async () => (await fixture.query(
    'SELECT public_ref, stock, reserved_stock FROM products WHERE public_ref = ANY($1::uuid[])',
    [[firstRef, secondRef]],
  )).rows.sort((a, b) => a.public_ref.localeCompare(b.public_ref));
  const checkoutCount = async () => (await fixture.query('SELECT count(*)::int AS value FROM cart_checkouts')).rows[0].value;
  const orderCount = async () => (await fixture.query('SELECT count(*)::int AS value FROM buyer_orders')).rows[0].value;
  const notificationCount = async () => (await fixture.query('SELECT count(*)::int AS value FROM order_notifications')).rows[0].value;
  const initialCheckouts = await checkoutCount();
  const initialOrders = await orderCount();
  const initialNotifications = await notificationCount();
  const companyId = firstProduct.split('/products/')[0].split('/').at(-1);
  const member = await createAccount('orders-member');
  await fixture.query('INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, $3)',
    [companyId, member.userId, 'member']);

  await editProduct(owner, firstProduct, { stock: 2 });
  await editProduct(stranger, secondProduct, { stock: 1 });
  const before = await inventory();
  await add(owner, firstRef);
  await add(owner, secondRef);
  const priceQuote = quote(await cart(owner));
  await request('POST', checkout, 400, { ...owner, body: { items: priceQuote } });
  await place({}, randomUUID(), priceQuote, 401);

  await editProduct(owner, firstProduct, { status: 'archived' });
  await place(owner, randomUUID(), priceQuote, 409);
  assert.deepEqual(await inventory(), before);
  await editProduct(owner, firstProduct, { status: 'active', priceMinor: '1600000' });
  const stale = await place(owner, randomUUID(), priceQuote, 409);
  assert.match(stale.body.message, /Цена или состав/);
  assert.equal((await cart(owner)).groups.length, 2);

  const fresh = quote(await cart(owner));
  const key = randomUUID();
  await fixture.query(`
    CREATE FUNCTION smpl_test_abort_cart_delete() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Injected failure after reservations and orders';
    END;
    $$;
    CREATE TRIGGER smpl_test_abort_cart_after_reserve BEFORE DELETE ON cart_items
      FOR EACH ROW EXECUTE FUNCTION smpl_test_abort_cart_delete();
  `);
  try {
    await place(owner, key, fresh, 500);
    assert.deepEqual(await inventory(), before);
    assert.deepEqual(quote(await cart(owner)), fresh);
    assert.equal(await checkoutCount(), initialCheckouts);
    assert.equal(await orderCount(), initialOrders);
    assert.equal(await notificationCount(), initialNotifications);
  } finally {
    await fixture.query('DROP TRIGGER smpl_test_abort_cart_after_reserve ON cart_items; DROP FUNCTION smpl_test_abort_cart_delete()');
  }

  const { body: receipt } = await place(owner, key, fresh);
  assert.equal(receipt.currency, 'KZT');
  assert.equal(receipt.totalMinor, '3099901');
  assert.equal(receipt.orders.length, 2);
  assert.ok(receipt.orders.every((order) => order.status === 'reserved' && order.items.length === 1));
  assert.deepEqual(await cart(owner), { currency: 'KZT', groups: [], totalMinor: '0', blockedItems: 0 });
  assert.deepEqual((await place(owner, key, [...fresh].reverse())).body, receipt);
  await place(owner, key, [{ ...fresh[0], quantity: 2 }, fresh[1]], 409);
  assert.deepEqual((await request('GET', path + '/checkouts/' + receipt.id, 200, owner)).body, receipt);
  await request('GET', path + '/checkouts/' + receipt.id, 404, stranger);
  assert.equal(await checkoutCount(), initialCheckouts + 1);
  assert.equal(await orderCount(), initialOrders + 2);
  assert.ok((await inventory()).every((row) => row.reserved_stock === 1));

  // Both buyers see the same last available unit before either request starts.
  await Promise.all([add(owner, firstRef), add(stranger, firstRef)]);
  const candidates = await Promise.all([owner, stranger].map(async (buyer) => ({
    buyer, items: quote(await cart(buyer)), key: randomUUID(),
  })));
  const race = await Promise.all(candidates.map(async (candidate) => {
    const response = await fetch(new URL(checkout, api), {
      method: 'POST',
      headers: { Cookie: candidate.buyer.cookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': candidate.key },
      body: JSON.stringify({ items: candidate.items }),
      signal: AbortSignal.timeout(8000),
    });
    return { candidate, status: response.status, payload: await response.json() };
  }));
  assert.deepEqual(race.map((result) => result.status).sort(), [200, 409]);
  const winner = race.find((result) => result.status === 200);
  const loser = race.find((result) => result.status === 409);
  assert.match(loser.payload.message, /свободного остатка/);
  assert.deepEqual((await place(winner.candidate.buyer, winner.candidate.key, winner.candidate.items)).body, winner.payload);
  const remaining = await cart(loser.candidate.buyer);
  assert.equal(remaining.groups[0].items[0].status, 'insufficient_stock');
  assert.equal(remaining.groups[0].items[0].quantity, 1);
  assert.deepEqual((await inventory()).find((row) => row.public_ref === firstRef),
    { public_ref: firstRef, stock: 2, reserved_stock: 2 });
  assert.equal(await checkoutCount(), initialCheckouts + 2);
  assert.equal(await orderCount(), initialOrders + 3);
  await request('PATCH', firstProduct, 409, { ...owner, body: { stock: 1 } });
  await request('DELETE', path + '/items/' + remaining.groups[0].items[0].id, 204, loser.candidate.buyer);
  await verifySellerOrders(fixture, owner, stranger, firstProduct, secondProduct, firstRef, secondRef,
    receipt, winner.payload, winner.candidate.buyer, member);
}

async function verifySellerOrders(fixture, owner, stranger, firstProduct, secondProduct, firstRef, secondRef, receipt, later, laterBuyer, member) {
  const firstCompany = firstProduct.split('/products/')[0];
  const secondCompany = secondProduct.split('/products/')[0];
  const firstList = firstCompany + '/orders';
  const secondList = secondCompany + '/orders';
  const first = receipt.orders.find((order) => order.items[0].productRef === firstRef);
  const second = receipt.orders.find((order) => order.items[0].productRef === secondRef);
  const firstOrder = firstList + '/' + first.id;
  const secondOrder = secondList + '/' + second.id;
  const laterOrder = firstList + '/' + later.orders[0].id;
  const invoicePath = firstOrder + '/invoice';
  const invoiceBuyerPath = '/v1/buyer/orders/' + first.id + '/invoice';
  const firstBankPath = firstCompany + '/bank-details';
  const secondBankPath = secondCompany + '/bank-details';
  const change = (buyer, path, status, code = 200) => request('PATCH', path, code, {
    ...buyer, body: { status },
  });
  const inventory = async (ref) => (await fixture.query(
    'SELECT stock, reserved_stock FROM products WHERE public_ref = $1', [ref],
  )).rows[0];
  const detail = async () => (await request('GET', firstOrder, 200, owner)).body;

  await request('GET', firstList, 401);
  assert.deepEqual((await request('GET', firstList + '?status=reserved', 200, owner)).body.items.map(({ id }) => id),
    [later.orders[0].id, first.id]);
  assert.deepEqual((await request('GET', secondList, 200, stranger)).body.items.map(({ id }) => id), [second.id]);
  await request('GET', firstList, 404, stranger);
  await request('GET', firstList + '/' + second.id, 404, owner);
  await request('GET', secondOrder, 404, owner);
  await change(owner, firstList + '/' + second.id, 'cancelled', 404);
  await change(owner, secondOrder, 'confirmed', 404);
  await change(stranger, firstOrder, 'cancelled', 404);
  await request('POST', invoicePath, 409, { ...owner, body: {} });
  await request('GET', invoiceBuyerPath, 404, owner);
  await request('GET', invoiceBuyerPath, 401);

  const reserved = await detail();
  assert.deepEqual(reserved.history.map(({ from, to, actor }) => [from, to, actor]), [[null, 'reserved', 'buyer']]);
  assert.equal(reserved.items[0].priceMinor, '1600000');
  assert.equal(reserved.items[0].quantity, 1);
  assert.equal(reserved.createdAt, receipt.createdAt);
  assert.ok(!Object.hasOwn(reserved, 'buyerId'));
  await request('GET', firstOrder, 200, { cookie: member.cookie });
  await change({ cookie: member.cookie }, firstOrder, 'confirmed', 403);
  await request('POST', invoicePath, 403, { cookie: member.cookie, body: {} });

  const initialBank = { bankName: 'Тестовый Банк А', iban: testIban('9990000000000001'), bic: 'TSTAKZ22' };
  const updatedBank = { bankName: 'Тестовый Банк Б', iban: testIban('9980000000000002'), bic: 'TSTBKZ22XXX' };
  assert.equal((await request('GET', firstBankPath, 200, owner)).body.bankDetails, null);
  await request('GET', firstBankPath, 401);
  await request('GET', firstBankPath, 403, { cookie: member.cookie });
  await request('PUT', firstBankPath, 403, { cookie: member.cookie, body: initialBank });
  await request('GET', firstBankPath, 404, stranger);
  await request('PUT', firstBankPath, 404, { ...stranger, body: updatedBank });
  await request('PUT', firstBankPath, 400, { ...owner, body: { ...initialBank, iban: 'KZ00' + initialBank.iban.slice(4) } });
  await request('PUT', firstBankPath, 400, { ...owner, body: { ...initialBank, bic: 'TSTAUS22' } });
  const saved = await request('PUT', firstBankPath, 200, { ...owner, body: {
    ...initialBank, iban: initialBank.iban.toLowerCase().match(/.{1,4}/g).join(' '), bic: initialBank.bic.toLowerCase(),
  } });
  assert.deepEqual(saved.body.bankDetails, initialBank);
  assert.deepEqual((await request('GET', firstBankPath, 200, owner)).body.bankDetails, initialBank);
  const shop = await request('GET', '/v1/storefronts/' + first.seller.slug, 200);
  assert.ok(!JSON.stringify(shop.body).includes(initialBank.iban) && !JSON.stringify(shop.body).includes(initialBank.bankName));
  const companyProfile = await request('GET', firstCompany, 200, owner);
  assert.equal(Object.hasOwn(companyProfile.body, 'bankDetails'), false);

  await change(owner, firstOrder, 'confirmed');
  const confirmed = (await change(owner, firstOrder, 'confirmed')).body;
  assert.equal(confirmed.status, 'confirmed');
  assert.deepEqual(confirmed.history.map(({ to }) => to), ['reserved', 'confirmed']);
  assert.deepEqual(await inventory(firstRef), { stock: 2, reserved_stock: 2 });

  // The price in the invoice must come from the order, even after editing the live product.
  await request('PATCH', firstProduct, 200, { ...owner, body: { priceMinor: '2000000', name: 'Новое имя товара' } });
  const issued = await Promise.all([
    request('POST', invoicePath, 200, { ...owner, body: {} }),
    request('POST', invoicePath, 200, { ...owner, body: {} }),
  ]);
  assert.deepEqual(issued[0].body, issued[1].body);
  assert.equal(issued[0].body.number, 'INV-000001');
  const { rows: [frozen] } = await fixture.query('SELECT snapshot FROM order_invoices WHERE order_id = $1', [first.id]);
  assert.deepEqual(frozen.snapshot.items, [{ sku: 'PUBLIC-A', name: 'Опубликованный товар <Smpl>', quantity: 1, priceMinor: '1600000' }]);
  assert.equal(frozen.snapshot.totalMinor, '1600000');
  assert.deepEqual(frozen.snapshot.bankDetails, initialBank);
  assert.equal((await detail()).invoiceNumber, 'INV-000001');
  await request('POST', firstList + '/' + second.id + '/invoice', 404, { ...owner, body: {} });
  await request('GET', invoicePath, 404, stranger);
  await request('GET', invoiceBuyerPath, 404, stranger);
  await downloadOrderPdf(invoicePath, owner, 'INV-000001');
  const originalPdf = await downloadOrderPdf(invoiceBuyerPath, owner, 'INV-000001');
  await downloadOrderPdf(invoicePath, { cookie: member.cookie }, 'INV-000001');
  assert.deepEqual((await request('PUT', firstBankPath, 200, { ...owner, body: updatedBank })).body.bankDetails, updatedBank);
  const { rows: [afterBankChange] } = await fixture.query('SELECT snapshot FROM order_invoices WHERE order_id = $1', [first.id]);
  assert.deepEqual(afterBankChange.snapshot, frozen.snapshot);
  assert.ok(originalPdf.equals(await downloadOrderPdf(invoiceBuyerPath, owner, 'INV-000001')));
  const confirmedWithInvoice = await detail();

  await fixture.query(`
    CREATE FUNCTION smpl_test_abort_order_event() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Injected failure after order cancellation and release';
    END;
    $$;
    CREATE TRIGGER smpl_test_abort_order_event BEFORE INSERT ON seller_order_events
      FOR EACH ROW EXECUTE FUNCTION smpl_test_abort_order_event();
  `);
  try {
    await change(owner, firstOrder, 'cancelled', 500);
    assert.deepEqual(await detail(), confirmedWithInvoice);
    assert.deepEqual(await inventory(firstRef), { stock: 2, reserved_stock: 2 });
  } finally {
    await fixture.query('DROP TRIGGER smpl_test_abort_order_event ON seller_order_events; DROP FUNCTION smpl_test_abort_order_event()');
  }

  await request('PATCH', firstProduct, 200, { ...owner, body: { status: 'archived' } });
  const cancellations = await Promise.all([
    change(owner, firstOrder, 'cancelled'), change(owner, firstOrder, 'cancelled'),
  ]);
  const cancelled = cancellations[0].body;
  assert.deepEqual(cancellations[1].body, cancelled);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.history.map(({ from, to, actor }) => [from, to, actor]), [
    [null, 'reserved', 'buyer'], ['reserved', 'confirmed', 'seller'], ['confirmed', 'cancelled', 'seller'],
  ]);
  assert.deepEqual(await inventory(firstRef), { stock: 2, reserved_stock: 1 });
  assert.deepEqual(await inventory(secondRef), { stock: 1, reserved_stock: 1 });
  assert.equal((await request('GET', laterOrder, 200, owner)).body.status, 'reserved');
  assert.equal((await request('GET', secondOrder, 200, stranger)).body.status, 'reserved');
  await change(owner, firstOrder, 'confirmed', 409);
  assert.deepEqual((await request('GET', firstList + '?status=cancelled', 200, owner)).body.items.map(({ id }) => id), [first.id]);
  const buyer = await request('GET', '/v1/cart/checkouts/' + receipt.id, 200, owner);
  assert.equal(buyer.body.orders.find(({ id }) => id === first.id).status, 'cancelled');
  assert.equal(buyer.body.orders.find(({ id }) => id === first.id).invoiceNumber, 'INV-000001');
  await downloadOrderPdf(invoiceBuyerPath, owner, 'INV-000001');
  assert.deepEqual((await request('POST', invoicePath, 200, { ...owner, body: {} })).body, issued[0].body);

  await change(owner, laterOrder, 'confirmed');
  assert.equal((await request('POST', laterOrder + '/invoice', 200, { ...owner, body: {} })).body.number, 'INV-000002');
  const { rows: [secondSnapshot] } = await fixture.query('SELECT snapshot FROM order_invoices WHERE order_id = $1', [later.orders[0].id]);
  assert.deepEqual(secondSnapshot.snapshot.bankDetails, updatedBank);
  await change(stranger, secondOrder, 'confirmed');
  assert.equal((await request('POST', secondOrder + '/invoice', 200, { ...stranger, body: {} })).body.number, 'INV-000001');
  const noBankPDF = await downloadOrderPdf('/v1/buyer/orders/' + second.id + '/invoice', owner, 'INV-000001');
  await request('PUT', secondBankPath, 200, { ...stranger, body: initialBank });
  assert.ok(noBankPDF.equals(await downloadOrderPdf('/v1/buyer/orders/' + second.id + '/invoice', owner, 'INV-000001')));
  assertPdfLanguage(noBankPDF, 'ru');
  const kazakhInvoice = await downloadOrderPdf('/v1/buyer/orders/' + second.id + '/invoice?lang=kk', owner, 'INV-000001');
  assertPdfLanguage(kazakhInvoice, 'kk');
  assert.ok(noBankPDF.equals(await downloadOrderPdf('/v1/buyer/orders/' + second.id + '/invoice?lang=ru', owner, 'INV-000001')));
  await request('GET', '/v1/buyer/orders/' + second.id + '/invoice?lang=en', 400, owner);
  assert.deepEqual((await request('GET', firstBankPath, 200, owner)).body.bankDetails, updatedBank);
  await request('GET', secondOrder + '/invoice', 404, owner);
  assert.equal((await fixture.query(
    'SELECT count(*)::int AS invoices FROM order_invoices WHERE order_id = ANY($1::uuid[])',
    [[first.id, second.id, later.orders[0].id]],
  )).rows[0].invoices, 3);
  await request('PATCH', firstProduct, 200, { ...owner, body: {
    status: 'active', name: 'Опубликованный товар <Smpl>', priceMinor: '1600000',
  } });
  await verifyPaymentRecording(fixture, owner, stranger, { cookie: member.cookie }, firstList, laterOrder,
    secondOrder, later.orders[0], second, receipt.id, firstRef, later.id, laterBuyer);
  await verifyBuyerHistory(fixture, owner, stranger, receipt.id, first, second, later.orders[0], laterBuyer, firstCompany);
  await verifyOrderNotifications(owner, stranger, member, first, second, later.orders[0], laterBuyer,
    firstCompany.split('/').at(-1), secondCompany.split('/').at(-1));
  await request('DELETE', '/v1/auth/sessions/current', 204, { cookie: member.cookie });
}

async function verifyOrderNotifications(owner, stranger, member, first, second, completed, completedBuyer, firstCompany, secondCompany) {
  const path = '/v1/notifications';
  const read = async (actor) => (await request('GET', path, 200, actor)).body;
  const unread = async (actor) => (await request('GET', path + '/unread-count', 200, actor)).body.unreadCount;
  const markRead = (actor, id, expected = 204) => request('PUT', path + '/' + id + '/read', expected, { ...actor, body: {} });
  const memberOptions = { cookie: member.cookie };

  await request('GET', path, 401);
  await request('GET', path + '/unread-count', 401);
  const [ownerFeed, strangerFeed, memberFeed] = await Promise.all([read(owner), read(stranger), read(memberOptions)]);
  for (const [actor, feed] of [[owner, ownerFeed], [stranger, strangerFeed], [memberOptions, memberFeed]]) {
    assert.equal(feed.nextCursor, null);
    assert.equal(feed.items.filter(({ readAt }) => readAt === null).length, feed.unreadCount);
    assert.equal(await unread(actor), feed.unreadCount);
  }

  const notices = (feed, orderId, kind) => feed.items.filter((item) => item.orderId === orderId && item.kind === kind);
  function assertNewOrder(feed, orderId, companyId) {
    const rows = notices(feed, orderId, 'new_order');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].companyId, companyId);
    assert.equal(rows[0].orderStatus, null);
    assert.equal(rows[0].readAt, null);
    assert.ok(Number.isFinite(Date.parse(rows[0].createdAt)));
    return rows[0];
  }
  const ownerNotice = assertNewOrder(ownerFeed, first.id, firstCompany);
  const memberNotice = assertNewOrder(memberFeed, first.id, firstCompany);
  assert.notEqual(ownerNotice.id, memberNotice.id);
  assertNewOrder(ownerFeed, completed.id, firstCompany);
  assertNewOrder(memberFeed, completed.id, firstCompany);
  assertNewOrder(strangerFeed, second.id, secondCompany);
  assert.deepEqual(notices(ownerFeed, second.id, 'new_order'), []);
  assert.deepEqual(notices(memberFeed, second.id, 'new_order'), []);
  assert.deepEqual(notices(strangerFeed, first.id, 'new_order'), []);
  assert.deepEqual(notices(strangerFeed, completed.id, 'new_order'), []);

  function assertChanges(feed, orderId, expected) {
    const rows = notices(feed, orderId, 'order_status');
    assert.deepEqual(rows.map(({ orderStatus }) => orderStatus).sort(), [...expected].sort());
    assert.ok(rows.every(({ companyId, readAt }) => companyId === null && readAt === null));
  }
  assertChanges(ownerFeed, first.id, ['confirmed', 'cancelled']);
  assertChanges(ownerFeed, second.id, ['confirmed', 'paid']);
  const completedByOwner = completedBuyer.cookie === owner.cookie;
  const completedFeed = completedByOwner ? ownerFeed : strangerFeed;
  assertChanges(completedFeed, completed.id, ['confirmed', 'paid', 'shipped', 'completed']);
  assertChanges(completedByOwner ? strangerFeed : ownerFeed, completed.id, []);
  assert.ok(memberFeed.items.every(({ kind }) => kind === 'new_order'));
  assertChanges(strangerFeed, first.id, []);
  assertChanges(strangerFeed, second.id, []);

  const returnNotices = (feed, orderId) => feed.items
    .filter(({ kind, orderId: id }) => id === orderId && kind.startsWith('return_'));
  const buyerReturnNotices = returnNotices(completedFeed, completed.id);
  const sellerReturnNotices = returnNotices(ownerFeed, completed.id);
  assert.deepEqual(buyerReturnNotices.filter(({ companyId }) => companyId === null)
    .map(({ kind }) => kind).sort(), ['return_received', 'return_refunded']);
  assert.deepEqual(sellerReturnNotices.filter(({ companyId }) => companyId === firstCompany)
    .map(({ kind }) => kind), ['return_requested']);
  assert.equal(ownerFeed.items.filter(({ orderId, kind }) => orderId === completed.id && kind.startsWith('return_')).length,
    completedByOwner ? 3 : 1);
  assert.deepEqual(returnNotices(strangerFeed, completed.id).map(({ kind }) => kind).sort(),
    completedByOwner ? [] : ['return_received', 'return_refunded']);
  assert.deepEqual(returnNotices(memberFeed, completed.id), []);
  assert.deepEqual(returnNotices(ownerFeed, second.id).map(({ kind }) => kind), ['return_refunded']);
  assert.deepEqual(returnNotices(strangerFeed, second.id).map(({ kind, companyId }) => ({ kind, companyId })),
    [{ kind: 'return_requested', companyId: secondCompany }]);
  assert.deepEqual(returnNotices(memberFeed, second.id), []);
  const secondRefundNotice = returnNotices(ownerFeed, second.id)[0];
  const secondRequestNotice = returnNotices(strangerFeed, second.id)[0];
  await markRead(stranger, secondRefundNotice.id, 404);
  await markRead(memberOptions, secondRefundNotice.id, 404);
  await markRead(owner, secondRequestNotice.id, 404);
  await markRead(memberOptions, secondRequestNotice.id, 404);

  await markRead({}, memberNotice.id, 401);
  await markRead(stranger, memberNotice.id, 404);
  await markRead(owner, memberNotice.id, 404);
  assert.equal(await unread(memberOptions), memberFeed.unreadCount);
  await Promise.all([markRead(memberOptions, memberNotice.id), markRead(memberOptions, memberNotice.id)]);
  const afterRead = await read(memberOptions);
  const readAt = afterRead.items.find(({ id }) => id === memberNotice.id).readAt;
  assert.ok(Number.isFinite(Date.parse(readAt)));
  assert.equal(afterRead.unreadCount, memberFeed.unreadCount - 1);
  assert.equal(await unread(memberOptions), afterRead.unreadCount);
  await markRead(memberOptions, memberNotice.id);
  assert.equal((await read(memberOptions)).items.find(({ id }) => id === memberNotice.id).readAt, readAt);
  assert.equal((await read(owner)).items.find(({ id }) => id === ownerNotice.id).readAt, null);
  assert.equal(await unread(owner), ownerFeed.unreadCount);
  await markRead(owner, secondRefundNotice.id);
  await markRead(owner, secondRefundNotice.id);
  assert.equal(await unread(owner), ownerFeed.unreadCount - 1);
  assert.equal(await unread(stranger), strangerFeed.unreadCount);

  const runtime = new pg.Client({ connectionString: databaseUrl });
  await runtime.connect();
  try {
    await runtime.query('BEGIN');
    await runtime.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', '', true)", [member.userId]);
    const { rows } = await runtime.query('SELECT id, recipient_id FROM order_notifications WHERE id = ANY($1::uuid[])',
      [[memberNotice.id, ownerNotice.id]]);
    assert.deepEqual(rows, [{ id: memberNotice.id, recipient_id: member.userId }]);
    assert.equal((await runtime.query('UPDATE order_notifications SET read_at = now() WHERE id = $1', [ownerNotice.id])).rowCount, 0);
  } finally {
    await runtime.query('ROLLBACK');
    await runtime.end();
  }
}

async function verifyBuyerHistory(fixture, owner, stranger, checkoutId, first, second, completed, completedBuyer, companyPath) {
  const path = '/v1/buyer/orders';
  const list = async (actor, query = {}, code = 200) => (
    await request('GET', path + '?' + new URLSearchParams(query), code, actor)
  ).body;
  await request('GET', path, 401);
  await request('GET', path + '/' + second.id, 401);
  const ownerOrders = await list(owner);
  assert.ok(ownerOrders.items.some((order) => order.id === first.id && order.status === 'cancelled'));
  assert.ok(ownerOrders.items.some((order) => order.id === second.id && order.status === 'paid'));
  assert.equal(ownerOrders.items.some((order) => order.id === completed.id), owner.cookie === completedBuyer.cookie);
  const strangerOrders = await list(stranger);
  assert.ok(strangerOrders.items.every((order) => order.id !== first.id && order.id !== second.id));
  assert.deepEqual(strangerOrders.items.map((order) => order.id), stranger.cookie === completedBuyer.cookie ? [completed.id] : []);
  await request('GET', path + '/' + first.id, 404, stranger);
  await request('GET', path + '/' + second.id, 404, stranger);
  assert.deepEqual((await list(stranger, { before: second.id })).items, []);

  const detail = (await request('GET', path + '/' + second.id, 200, owner)).body;
  assert.equal(detail.checkoutId, checkoutId);
  assert.equal(detail.seller.slug, second.seller.slug);
  assert.equal(detail.status, 'paid');
  assert.equal(detail.invoiceNumber, 'INV-000001');
  assert.equal(detail.totalMinor, second.totalMinor);
  assert.deepEqual(detail.history.map((event) => event.to), ['reserved', 'confirmed', 'paid']);
  assert.deepEqual(detail.items, [{ name: second.items[0].name, sku: second.items[0].sku, priceMinor: second.items[0].priceMinor, quantity: 1 }]);
  assert.ok(!Object.hasOwn(detail, 'buyerId') && !Object.hasOwn(detail, 'payment'));
  const received = (await request('GET', path + '/' + completed.id, 200, completedBuyer)).body;
  assert.equal(received.history.at(-1).to, 'completed');
  assert.equal(received.history.at(-1).actor, 'buyer');
  await downloadOrderPdf(path + '/' + second.id + '/invoice', owner, 'INV-000001');
  await request('GET', path + '/' + second.id + '/invoice', 404, stranger);
  const date = new Date(detail.createdAt).toLocaleDateString('sv-SE', { timeZone: 'Asia/Oral' });
  assert.deepEqual((await list(owner, { status: 'paid', from: date, to: date })).items.map(({ id }) => id), [second.id]);
  assert.deepEqual((await list(owner, { to: '2024-01-01' })).items, []);
  await list(owner, { from: '2026-02-30' }, 400);
  await list(owner, { from: '2026-02-02', to: '2026-02-01' }, 400);
  await list(owner, { status: 'unknown' }, 400);

  const { body: { user } } = await request('GET', '/v1/auth/me', 200, owner);
  const { rows: seed } = await fixture.query(
    `WITH receipts AS (
       INSERT INTO cart_checkouts (buyer_id, idempotency_key, expected_items, created_at)
       SELECT $1, gen_random_uuid(), '[]', '2025-05-01 12:00:00+05'::timestamptz FROM generate_series(1, 51)
       RETURNING id, created_at
     )
     INSERT INTO buyer_orders (checkout_id, buyer_id, company_id, seller_slug, seller_name, total_minor, status, created_at, updated_at)
     SELECT id, $1, $2, $3, $4, 100, 'cancelled', created_at, created_at FROM receipts
     RETURNING id, checkout_id`,
    [user.id, companyPath.split('/').at(-1), first.seller.slug, first.seller.name],
  );
  try {
    const filter = { status: 'cancelled', from: '2025-05-01', to: '2025-05-01' };
    const page1 = await list(owner, filter);
    assert.equal(page1.items.length, 50);
    assert.ok(page1.nextCursor);
    const page2 = await list(owner, { ...filter, before: page1.nextCursor });
    assert.equal(page2.items.length, 1);
    assert.equal(page2.nextCursor, null);
    assert.deepEqual([...page1.items, ...page2.items].map(({ id }) => id).sort(), seed.map(({ id }) => id).sort());
    assert.deepEqual(await list(stranger, filter), { items: [], nextCursor: null });
  } finally {
    const checkouts = seed.map(({ checkout_id }) => checkout_id);
    await fixture.query('DELETE FROM buyer_orders WHERE checkout_id = ANY($1::uuid[])', [checkouts]);
    await fixture.query('DELETE FROM cart_checkouts WHERE id = ANY($1::uuid[])', [checkouts]);
  }

  for (const url of ['/orders', '/orders/' + first.id]) {
    const shell = await fetch(new URL(url, api));
    assert.equal(shell.status, 200);
    const html = await shell.text();
    assert.match(html, /id="buyer-orders"/);
    assert.match(html, /src="\/assets\/buyer-orders\.js"/);
    assert.ok(!html.includes(first.id));
  }
  const script = await fetch(new URL('/assets/buyer-orders.js', api));
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);
}

async function verifyPaymentRecording(fixture, owner, stranger, member, firstList, firstPath, secondPath,
  first, second, buyerReceipt, firstRef, firstReceipt, firstBuyer) {
  const receivedOn = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Oral' });
  const transfer = { reference: 'TEST-TRANSFER-00001', receivedOn, amountMinor: first.totalMinor };
  const pay = (path, actor, body, code = 200) => request('POST', path + '/payment', code, { ...actor, body });
  const inventory = async () => (await fixture.query(
    'SELECT reserved_stock FROM products WHERE public_ref = $1', [firstRef],
  )).rows[0].reserved_stock;

  await pay(firstPath, {}, transfer, 401);
  await pay(firstPath, stranger, transfer, 404);
  await pay(firstPath, member, transfer, 403);
  await pay(firstPath, owner, { ...transfer, amountMinor: String(BigInt(transfer.amountMinor) - 1n) }, 409);
  await pay(firstPath, owner, { ...transfer, receivedOn: '2026-02-30' }, 400);
  await pay(firstPath, owner, { ...transfer, receivedOn: '9999-12-31' }, 400);
  const waiting = await request('GET', firstPath, 200, owner);
  assert.equal(waiting.body.status, 'confirmed');
  assert.equal(waiting.body.payment, null);
  const earlyShipment = await request('PATCH', firstPath, 409, { ...owner, body: { status: 'shipped' } });
  assert.match(earlyShipment.body.message, /только оплаченный/);

  const payments = await Promise.all([
    pay(firstPath, owner, transfer), pay(firstPath, owner, { ...transfer, reference: transfer.reference.toLowerCase() }),
  ]);
  assert.deepEqual(payments[0].body, payments[1].body);
  assert.equal(payments[0].body.status, 'paid');
  assert.equal(payments[0].body.payment.reference, transfer.reference);
  assert.equal(payments[0].body.payment.receivedOn, receivedOn);
  assert.equal(payments[0].body.payment.amountMinor, first.totalMinor);
  assert.deepEqual(payments[0].body.history.map((event) => event.to), ['reserved', 'confirmed', 'paid']);
  await pay(firstPath, owner, { ...transfer, reference: 'DIFFERENT-TRANSFER' }, 409);
  await request('PATCH', firstPath, 409, { ...owner, body: { status: 'cancelled' } });
  assert.equal(await inventory(), 1);
  assert.equal((await request('GET', firstList + '?status=paid', 200, owner)).body.items[0].id, first.id);

  await pay(secondPath, stranger, { ...transfer, amountMinor: second.totalMinor });
  const buyer = (await request('GET', '/v1/cart/checkouts/' + buyerReceipt, 200, owner)).body;
  assert.equal(buyer.orders.find(({ id }) => id === second.id).status, 'paid');
  assert.ok(!JSON.stringify(buyer).includes(transfer.reference));

  await request('POST', '/v1/cart/items', 201, { ...owner, body: { productRef: firstRef, quantity: 1 } });
  const cart = (await request('GET', '/v1/cart', 200, owner)).body;
  const items = cart.groups.flatMap((group) => group.items.map(({ id, quantity, priceMinor }) => ({ id, quantity, priceMinor })));
  const another = await request('POST', '/v1/cart/checkout', 200, {
    ...owner, body: { items }, extraHeaders: { 'Idempotency-Key': randomUUID() },
  });
  const thirdPath = firstList + '/' + another.body.orders[0].id;
  await request('PATCH', thirdPath, 200, { ...owner, body: { status: 'confirmed' } });
  assert.match((await pay(thirdPath, owner, transfer, 409)).body.message, /выставленный счёт/);
  await request('POST', thirdPath + '/invoice', 200, { ...owner, body: {} });
  assert.match((await pay(thirdPath, owner, transfer, 409)).body.message, /другому заказу/);
  assert.equal((await request('GET', thirdPath, 200, owner)).body.payment, null);
  await verifyShipment(fixture, owner, stranger, member, firstList, firstPath, thirdPath, first, second, firstReceipt, firstBuyer);
  assert.equal((await pay(firstPath, owner, transfer)).body.status, 'completed');
  await request('PATCH', thirdPath, 200, { ...owner, body: { status: 'cancelled' } });
  assert.equal(await inventory(), 0);
  assert.equal((await fixture.query('SELECT count(*)::int AS count FROM verified_order_payments WHERE reference = $1',
    [transfer.reference])).rows[0].count, 2);

  const stockForSecond = async () => (await fixture.query(
    'SELECT stock, reserved_stock FROM products WHERE public_ref = $1', [second.items[0].productRef],
  )).rows[0];
  const beforeRefund = await stockForSecond();
  const secondBuyerPath = '/v1/buyer/orders/' + second.id;
  const requested = await request('POST', secondBuyerPath + '/return', 200, { ...owner, body: {} });
  assert.equal(requested.body.requiresGoods, false);
  assert.deepEqual(await stockForSecond(), beforeRefund);
  await request('PATCH', secondPath, 409, { ...stranger, body: {
    status: 'shipped', deliveryMethod: 'Курьер', trackingNumber: 'SMPL-RETURN',
  } });
  await request('POST', secondPath + '/return/receive', 409, { ...stranger, body: {} });
  assert.deepEqual(await stockForSecond(), beforeRefund);
  const refundUnshipped = () => request('POST', secondPath + '/return/refund', 200, { ...stranger, body: {
    reference: 'REFUND-UNSHIPPED', amountMinor: second.totalMinor, receivedOn: '2020-01-01',
  } });
  await refundUnshipped();
  await refundUnshipped();
  assert.deepEqual(await stockForSecond(), {
    stock: beforeRefund.stock,
    reserved_stock: beforeRefund.reserved_stock - second.items[0].quantity,
  });
  const secondReturn = (await request('GET', secondBuyerPath, 200, owner)).body.returnInfo;
  assert.equal(secondReturn.status, 'refunded');
  assert.equal(secondReturn.receivedAt, null);
  const checkoutAfterRefund = (await request('GET', '/v1/cart/checkouts/' + buyerReceipt, 200, owner)).body;
  assert.deepEqual(checkoutAfterRefund.orders.find(({ id }) => id === second.id).returnInfo, secondReturn);
  const refundPeriod = '?from=2020-01-01&to=2020-01-01';
  const secondList = secondPath.slice(0, secondPath.lastIndexOf('/'));
  const firstReport = (await request('GET', firstList + '/report' + refundPeriod, 200, owner)).body;
  const secondReport = (await request('GET', secondList + '/report' + refundPeriod, 200, stranger)).body;
  for (const [report, order] of [[firstReport, first], [secondReport, second]]) {
    assert.deepEqual(report, {
      counts: {}, completedTotalMinor: '0', refundedTotalMinor: order.totalMinor, netRevenueMinor: '-' + order.totalMinor,
    });
  }
  await request('GET', secondList + '/report' + refundPeriod, 404, owner);
  await request('GET', secondList + '/report.csv' + refundPeriod, 404, owner);
  await request('GET', firstList + '/report.csv' + refundPeriod, 404, stranger);
  assertCsvReport(await downloadSellerReport(firstList + '/report.csv' + refundPeriod, owner), firstReport);
  assertCsvReport(await downloadSellerReport(secondList + '/report.csv' + refundPeriod, stranger), secondReport);
}

async function downloadSellerReport(path, account) {
  const response = await fetch(new URL(path, api), { headers: { Cookie: account.cookie } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/csv\b/);
  assert.match(response.headers.get('content-disposition'), /attachment; filename="orders-report-/);
  assert.match(response.headers.get('cache-control'), /no-store/);
  return response.text();
}

function assertCsvReport(csv, report) {
  const [, ...rows] = csv.trimEnd().split('\r\n').map((line) => line.split(','));
  assert.equal(rows.length, 9);
  const dates = rows.map((row) => row.slice(0, 2));
  const amounts = rows.splice(6).map((row) => row[5]);
  assert.deepEqual(amounts.map((amount) => {
    assert.match(amount, /^-?\d+\.\d{2}$/);
    return BigInt(amount.replace('.', '')).toString();
  }), [report.completedTotalMinor, report.refundedTotalMinor, report.netRevenueMinor]);
  assert.deepEqual(Object.fromEntries(rows.map((row) => [row[3], row[4]])),
    Object.fromEntries(['reserved', 'confirmed', 'cancelled', 'paid', 'shipped', 'completed'].map(
      (status) => [status, report.counts[status] ?? '0'],
    )));
  return dates;
}

async function verifyShipment(fixture, owner, stranger, member, firstList, shipPath, anotherPath,
  first, second, checkoutId, buyer) {
  const delivery = { deliveryMethod: 'Курьерская доставка', trackingNumber: 'SMPL-TRACK-2026' };
  const ship = (actor, expected = 200, path = shipPath) =>
    request('PATCH', path, expected, { ...actor, body: { status: 'shipped', ...delivery } });
  const item = first.items[0];
  const inventory = async (ref = item.productRef) => (await fixture.query(
    'SELECT stock, reserved_stock FROM products WHERE public_ref = $1', [ref],
  )).rows[0];
  const read = async (path = shipPath) => (await request('GET', path, 200, owner)).body;
  const initial = await read();
  assert.equal(initial.status, 'paid');
  assert.equal(initial.waybillNumber, null);
  const waybillPath = shipPath + '/waybill';
  const buyerWaybillPath = '/v1/buyer/orders/' + first.id + '/waybill';
  const issueWaybill = (actor, expected = 200, path = waybillPath) =>
    request('POST', path, expected, { ...actor, body: {} });
  await issueWaybill({}, 401);
  await issueWaybill(owner, 409);
  await issueWaybill(member, 403);
  await issueWaybill(stranger, 404);
  await issueWaybill(owner, 404, firstList + '/' + second.id + '/waybill');
  await request('GET', buyerWaybillPath, 404, buyer);
  const confirmPath = '/v1/cart/checkouts/' + checkoutId + '/orders/' + first.id + '/receipt';
  const confirm = (actor, expected = 200, path = confirmPath) => request('POST', path, expected, { ...actor, body: {} });
  await confirm(buyer, 409);
  await ship({}, 401);
  await ship(member, 403);
  await ship(stranger, 404);
  await ship(owner, 404, firstList + '/' + second.id);
  assert.deepEqual(await inventory(), { stock: 2, reserved_stock: 2 });

  await fixture.query(`
    CREATE FUNCTION smpl_test_abort_shipment() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Injected failure after shipment stock update';
    END;
    $$;
    CREATE TRIGGER smpl_test_abort_shipment BEFORE INSERT ON seller_order_events
      FOR EACH ROW WHEN (NEW.to_status = 'shipped') EXECUTE FUNCTION smpl_test_abort_shipment();
  `);
  try {
    await ship(owner, 500);
    assert.deepEqual(await read(), initial);
    assert.deepEqual(await inventory(), { stock: 2, reserved_stock: 2 });
  } finally {
    await fixture.query('DROP TRIGGER smpl_test_abort_shipment ON seller_order_events; DROP FUNCTION smpl_test_abort_shipment()');
  }

  const pair = await Promise.all([ship(owner), ship(owner)]);
  const shipped = pair[0].body;
  assert.deepEqual(pair[1].body, shipped);
  assert.equal(shipped.status, 'shipped');
  assert.deepEqual(shipped.history.map((event) => event.to), ['reserved', 'confirmed', 'paid', 'shipped']);
  assert.deepEqual(shipped.history.at(-1).from, 'paid');
  assert.equal(shipped.history.at(-1).actor, 'seller');
  assert.deepEqual(shipped.payment, initial.payment);
  assert.deepEqual((await ship(owner)).body, shipped);
  assert.deepEqual(await inventory(), { stock: 1, reserved_stock: 1 });
  assert.deepEqual(await inventory(second.items[0].productRef), { stock: 1, reserved_stock: 1 });
  assert.equal((await read(anotherPath)).status, 'confirmed');
  assert.deepEqual((await request('GET', firstList + '?status=shipped', 200, owner)).body.items.map(({ id }) => id), [first.id]);
  await request('PATCH', shipPath, 409, { ...owner, body: { status: 'cancelled' } });
  const buyerReceipt = (await request('GET', '/v1/cart/checkouts/' + checkoutId, 200, buyer)).body;
  assert.equal(buyerReceipt.orders.find(({ id }) => id === first.id).status, 'shipped');

  const unrelated = buyer.cookie === owner.cookie ? stranger : owner;
  const stockBeforeWaybill = await inventory();
  const waybills = await Promise.all([issueWaybill(owner), issueWaybill(owner)]);
  const waybill = waybills[0].body;
  assert.deepEqual(waybills[1].body, waybill);
  assert.equal(waybill.number, 'WB-000001');
  assert.deepEqual(await inventory(), stockBeforeWaybill);
  assert.equal((await fixture.query('SELECT 1 FROM order_waybills WHERE order_id = $1', [first.id])).rowCount, 1);
  const documentedShipment = await read();
  assert.equal(documentedShipment.waybillNumber, waybill.number);
  assert.deepEqual(documentedShipment.history, shipped.history);
  const orderPath = '/v1/buyer/orders/' + first.id;
  assert.deepEqual((await request('GET', orderPath, 200, buyer)).body.delivery,
    { method: delivery.deliveryMethod, trackingNumber: delivery.trackingNumber });
  await request('PATCH', shipPath, 409, { ...owner, body: { status: 'shipped', ...delivery, trackingNumber: 'OTHER' } });
  assert.equal((await request('GET', orderPath, 200, buyer)).body.waybillNumber, waybill.number);
  assert.equal((await request('GET', '/v1/buyer/orders?status=shipped', 200, buyer)).body.items
    .find(({ id }) => id === first.id).waybillNumber, waybill.number);
  await request('GET', waybillPath, 404, stranger);
  await request('GET', buyerWaybillPath, 404, unrelated);
  await request('GET', buyerWaybillPath, 401);
  const privatePdf = await downloadOrderPdf(buyerWaybillPath, buyer, waybill.number);
  assert.deepEqual(await downloadOrderPdf(waybillPath, owner, waybill.number), privatePdf);
  assert.deepEqual(await downloadOrderPdf(waybillPath, member, waybill.number), privatePdf);
  assertPdfLanguage(privatePdf, 'ru');
  const kazakhWaybill = await downloadOrderPdf(buyerWaybillPath + '?lang=kk', buyer, waybill.number);
  assertPdfLanguage(kazakhWaybill, 'kk');
  assert.deepEqual(await downloadOrderPdf(waybillPath + '?lang=kk', owner, waybill.number), kazakhWaybill);
  await request('GET', waybillPath + '?lang=xx', 400, owner);
  const account = (await request('GET', '/v1/auth/me', 200, buyer)).body.user;
  const { rows: [{ legal_name: sellerName }] } = await fixture.query(
    'SELECT c.legal_name FROM companies c JOIN buyer_orders o ON o.company_id = c.id WHERE o.id = $1', [first.id],
  );
  await fixture.query('BEGIN');
  try {
    await fixture.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', '', true)", [account.id]);
    const { rows: [{ snapshot }] } = await fixture.query('SELECT public.read_order_waybill($1) AS snapshot', [first.id]);
    assert.equal(snapshot.number, waybill.number);
    assert.equal(snapshot.issuedAt, waybill.issuedAt);
    assert.equal(snapshot.shippedAt, shipped.history.at(-1).at);
    assert.equal(snapshot.sellerName, sellerName);
    assert.equal(snapshot.buyerEmail, account.email);
    assert.equal(snapshot.orderId, first.id);
    assert.deepEqual(snapshot.items, first.items.map(({ sku, name, quantity }) => ({ sku, name, quantity })));
  } finally {
    await fixture.query('ROLLBACK');
  }
  const { rows: [{ name: originalName }] } = await fixture.query(
    'SELECT name FROM products WHERE public_ref = $1', [item.productRef],
  );
  await fixture.query('UPDATE products SET name = $2 WHERE public_ref = $1', [item.productRef, 'Изменено после отгрузки']);
  try {
    assert.deepEqual(await downloadOrderPdf(buyerWaybillPath, buyer, waybill.number), privatePdf);
  } finally {
    await fixture.query('UPDATE products SET name = $2 WHERE public_ref = $1', [item.productRef, originalName]);
  }
  await confirm({}, 401);
  await confirm(unrelated, 404);
  await confirm(buyer, 404, '/v1/cart/checkouts/' + randomUUID() + '/orders/' + first.id + '/receipt');
  await request('PATCH', shipPath, 400, { ...owner, body: { status: 'completed' } });
  const stockAfterShipping = await inventory();
  await fixture.query(`
    CREATE FUNCTION smpl_test_abort_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Injected failure during receipt history write';
    END;
    $$;
    CREATE TRIGGER smpl_test_abort_receipt BEFORE INSERT ON seller_order_events
      FOR EACH ROW WHEN (NEW.to_status = 'completed') EXECUTE FUNCTION smpl_test_abort_receipt();
  `);
  try {
    await confirm(buyer, 500);
    assert.deepEqual(await read(), documentedShipment);
    assert.deepEqual(await inventory(), stockAfterShipping);
  } finally {
    await fixture.query('DROP TRIGGER smpl_test_abort_receipt ON seller_order_events; DROP FUNCTION smpl_test_abort_receipt()');
  }
  const receipts = await Promise.all([confirm(buyer), confirm(buyer)]);
  assert.deepEqual(receipts[0].body, receipts[1].body);
  assert.equal(receipts[0].body.orders.find(({ id }) => id === first.id).status, 'completed');
  assert.deepEqual((await confirm(buyer)).body, receipts[0].body);
  const completed = await read();
  assert.equal(completed.status, 'completed');
  assert.equal(completed.waybillNumber, waybill.number);
  assert.deepEqual((await issueWaybill(owner)).body, waybill);
  assert.deepEqual(await downloadOrderPdf(buyerWaybillPath, buyer, waybill.number), privatePdf);
  assert.deepEqual(completed.history.map(({ to }) => to), ['reserved', 'confirmed', 'paid', 'shipped', 'completed']);
  assert.equal(completed.history.at(-1).from, 'shipped');
  assert.equal(completed.history.at(-1).actor, 'buyer');
  const reportDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Oral' })
    .format(new Date(completed.history.at(-1).at));
  const reportPath = firstList + '/report?from=2020-01-01&to=' + reportDate;
  await request('GET', reportPath, 401);
  await request('GET', reportPath, 404, stranger);
  const report = (await request('GET', reportPath, 200, owner)).body;
  assert.equal(report.counts.completed, '1');
  assert.equal(report.completedTotalMinor, first.totalMinor);
  assert.deepEqual((await request('GET', reportPath, 200, member)).body, report);
  const exportPath = firstList + '/report.csv?from=2020-01-01&to=' + reportDate;
  await request('GET', exportPath, 401);
  await request('GET', exportPath, 404, stranger);
  await request('GET', firstList + '/report.csv?from=2020-02-30&to=' + reportDate, 400, owner);
  const csv = await downloadSellerReport(exportPath, owner);
  assert.equal(await downloadSellerReport(exportPath, member), csv);
  for (const dates of assertCsvReport(csv, report)) assert.deepEqual(dates, ['2020-01-01', reportDate]);
  assert.ok(csv.startsWith('Дата с,Дата по,Показатель,'));
  const kazakhCsv = await downloadSellerReport(exportPath + '&lang=kk', owner);
  assert.ok(kazakhCsv.startsWith('Басталу күні,Аяқталу күні,Көрсеткіш,Күйі,Саны,Сомасы (KZT)\r\n'));
  assert.match(kazakhCsv, /,Аяқталған тапсырыстар,completed,/);
  assertCsvReport(kazakhCsv, report);
  assert.equal(await downloadSellerReport(exportPath + '&lang=ru', owner), csv);
  await request('GET', exportPath + '&lang=en', 400, owner);
  assert.deepEqual((await request('GET', firstList + '/report?from=2020-01-01&to=2020-01-01', 200, owner)).body,
    { counts: {}, completedTotalMinor: '0', refundedTotalMinor: '0', netRevenueMinor: '0' });
  await request('GET', firstList + '/report?from=2020-02-30&to=' + reportDate, 400, owner);
  const identity = await request('GET', '/v1/auth/me', 200, buyer);
  const { rows: receiptEvents } = await fixture.query(
    "SELECT actor_id, actor_kind FROM seller_order_events WHERE order_id = $1 AND to_status = 'completed'", [first.id],
  );
  assert.deepEqual(receiptEvents, [{ actor_id: identity.body.user.id, actor_kind: 'buyer' }]);
  assert.deepEqual(await inventory(), stockAfterShipping);
  assert.equal((await read(anotherPath)).status, 'confirmed');
  await request('PATCH', shipPath, 409, { ...owner, body: { status: 'cancelled' } });
  assert.deepEqual((await request('GET', firstList + '?status=completed', 200, owner)).body.items.map(({ id }) => id), [first.id]);

  const buyerOrderPath = '/v1/buyer/orders/' + first.id;
  const askReturn = (actor, expected = 200) => request('POST', buyerOrderPath + '/return', expected, { ...actor, body: {} });
  const acceptGoods = (actor, expected = 200) => request('POST', shipPath + '/return/receive', expected, { ...actor, body: {} });
  const refundPayment = { reference: 'REFUND-SMOKE-0001', amountMinor: first.totalMinor, receivedOn: '2020-01-01' };
  const recordRefund = (expected = 200, body = refundPayment) =>
    request('POST', shipPath + '/return/refund', expected, { ...owner, body });
  await askReturn({}, 401);
  await askReturn(unrelated, 404);
  const requests = await Promise.all([askReturn(buyer), askReturn(buyer)]);
  assert.deepEqual(requests[0].body, requests[1].body);
  assert.deepEqual(await inventory(), stockAfterShipping);
  assert.equal((await read()).returnInfo.status, 'requested');
  await acceptGoods(member, 403);
  await acceptGoods(stranger, 404);
  await recordRefund(409);
  assert.deepEqual(await inventory(), stockAfterShipping);

  const received = await Promise.all([acceptGoods(owner), acceptGoods(owner)]);
  assert.deepEqual(received[0].body, received[1].body);
  const stockAfterReturn = { ...stockAfterShipping, stock: stockAfterShipping.stock + item.quantity };
  assert.deepEqual(await inventory(), stockAfterReturn);
  assert.equal((await read()).returnInfo.status, 'received');
  assert.deepEqual((await request('GET', reportPath, 200, owner)).body, report);
  await recordRefund(409, { ...refundPayment, amountMinor: (BigInt(first.totalMinor) - 1n).toString() });
  const refunds = await Promise.all([recordRefund(), recordRefund()]);
  assert.deepEqual(refunds[0].body, refunds[1].body);
  await recordRefund(409, { ...refundPayment, reference: 'REFUND-SMOKE-0002' });
  assert.deepEqual(await inventory(), stockAfterReturn);
  const buyerHistory = (await request('GET', buyerOrderPath, 200, buyer)).body.returnInfo;
  assert.deepEqual(buyerHistory, (await read()).returnInfo);
  assert.equal(buyerHistory.status, 'refunded');
  assert.equal(buyerHistory.refundAmountMinor, first.totalMinor);
  assert.ok(buyerHistory.requestedAt && buyerHistory.receivedAt && buyerHistory.refundedAt);
  const { rows: [returnCount] } = await fixture.query('SELECT count(*)::int AS count FROM order_returns WHERE order_id = $1', [first.id]);
  assert.equal(returnCount.count, 1);
  const afterRefund = (await request('GET', reportPath, 200, owner)).body;
  assert.deepEqual(afterRefund, { ...report, refundedTotalMinor: first.totalMinor, netRevenueMinor: '0' });
  assertCsvReport(await downloadSellerReport(exportPath, owner), afterRefund);
  const laterPeriod = (await request('GET', firstList + '/report?from=2020-01-02&to=' + reportDate, 200, owner)).body;
  assert.deepEqual(laterPeriod, report);
}

function testIban(bban) {
  const digits = [...(bban + 'KZ00')].map((char) => /[0-9]/.test(char) ? char : String(char.charCodeAt(0) - 55)).join('');
  const check = String(98n - BigInt(digits) % 97n).padStart(2, '0');
  return 'KZ' + check + bban;
}

async function downloadOrderPdf(path, actor, number) {
  const response = await fetch(new URL(path, api), {
    headers: { Cookie: actor.cookie },
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/pdf/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="' + number + '.pdf"');
  const pdf = Buffer.from(await response.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 3000);
  return pdf;
}

function assertPdfLanguage(pdf, language) {
  assert.match(pdf.toString('latin1'), new RegExp('/Lang \\(' + language + '\\)'));
}

async function verifyCatalog(owner, stranger, companyId) {
  const ownerOptions = { cookie: owner.cookie };
  const strangerOptions = { cookie: stranger.cookie };
  const path = '/v1/companies/' + companyId + '/products';
  const product = { sku: 'smpl-001', name: 'Тестовый товар', description: 'Карточка товара', priceMinor: '1499950', stock: 12 };
  await request('GET', path, 401);
  await request('GET', path, 404, strangerOptions);
  await request('POST', path, 400, { ...ownerOptions, body: { ...product, priceMinor: 14999.5 } });
  await request('POST', path, 400, { ...ownerOptions, body: { ...product, stock: -1 } });
  const { body: created } = await request('POST', path, 201, { ...ownerOptions, body: product });
  assert.equal(created.sku, 'SMPL-001');
  assert.equal(created.priceMinor, '1499950');
  assert.equal(created.stock, 12);
  assert.equal(created.status, 'active');
  await request('POST', path, 409, { ...ownerOptions, body: { ...product, sku: ' SMPL-001 ' } });
  await request('POST', path, 404, { ...strangerOptions, body: product });

  const productPath = path + '/' + created.id;
  await request('GET', productPath, 404, strangerOptions);
  await request('PATCH', productPath, 404, { ...strangerOptions, body: { stock: 0 } });
  const { body: strangerCompany } = await request('POST', '/v1/companies', 201, {
    ...strangerOptions, body: { legalName: 'Independent Catalog', businessType: 'IP' },
  });
  const otherPath = '/v1/companies/' + strangerCompany.id + '/products';
  await request('POST', otherPath, 201, { ...strangerOptions, body: product });
  await request('GET', otherPath + '/' + created.id, 404, strangerOptions);

  const { body: updated } = await request('PATCH', productPath, 200, {
    ...ownerOptions, body: { name: 'Обновлённый товар', priceMinor: '1499901', stock: 0, description: '' },
  });
  assert.equal(updated.name, 'Обновлённый товар');
  assert.equal(updated.priceMinor, '1499901');
  assert.equal(updated.stock, 0);
  assert.equal(updated.description, '');
  assert.equal((await request('GET', productPath, 200, ownerOptions)).body.sku, 'SMPL-001');

  const runtime = new pg.Client({ connectionString: databaseUrl });
  await runtime.connect();
  try {
    await runtime.query('BEGIN');
    await runtime.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)",
      [stranger.userId, companyId]);
    assert.equal((await runtime.query('SELECT id FROM products WHERE id = $1', [created.id])).rowCount, 0);
    assert.equal((await runtime.query('UPDATE products SET stock = 1 WHERE id = $1', [created.id])).rowCount, 0);
  } finally {
    await runtime.query('ROLLBACK');
    await runtime.end();
  }

  await request('PATCH', productPath, 200, { ...ownerOptions, body: { status: 'archived' } });
  assert.deepEqual((await request('GET', path, 200, ownerOptions)).body, { items: [], nextCursor: null });
  const archive = (await request('GET', path + '?status=archived', 200, ownerOptions)).body;
  assert.equal(archive.items[0].id, created.id);
  assert.equal(archive.items[0].status, 'archived');
  await request('POST', path, 409, { ...ownerOptions, body: product });
  await request('PATCH', productPath, 200, { ...ownerOptions, body: { status: 'active' } });
  assert.equal((await request('GET', path, 200, ownerOptions)).body.items[0].id, created.id);

  const previewPath = path + '/import/preview';
  const commitPath = path + '/import/commit';
  const invalid = productWorkbook([
    ['XLS-01', 'Корректная строка', '14999,01', 0],
    ['XLS-02', 'Неверная цена', '10,001', 2],
    ['xls-01', 'Повтор в файле', 10, 1],
    ['XLS-03', 'Неверный остаток', 25, -1],
  ]);
  const wrongRows = (await request('POST', previewPath, 200, { ...ownerOptions, body: { file: invalid } })).body;
  assert.deepEqual(wrongRows.rows.map((row) => [row.row, row.action]), [[2, 'create'], [3, 'error'], [4, 'error'], [5, 'error']]);
  await request('POST', commitPath, 400, { ...ownerOptions, body: { file: invalid, digest: wrongRows.digest } });
  assert.equal((await request('GET', path, 200, ownerOptions)).body.items.length, 1);

  const file = productWorkbook([
    ['XLS-01', 'Импорт из XLSX', '14999,01', 0],
    ['000025', 'Числовая цена', 1250.25, 5],
    ['smpl-001', 'Существующий артикул', 1, 123],
  ]);
  await request('POST', previewPath, 404, { ...strangerOptions, body: { file } });
  const ready = (await request('POST', previewPath, 200, { ...ownerOptions, body: { file } })).body;
  assert.deepEqual(ready.rows.map((row) => row.action), ['create', 'create', 'skip']);
  assert.equal(ready.rows[0].product.priceMinor, '1499901');
  assert.equal(ready.rows[1].product.priceMinor, '125025');
  await request('POST', commitPath, 409, { ...ownerOptions, body: { file, digest: wrongRows.digest } });
  await request('POST', commitPath, 404, { ...strangerOptions, body: { file, digest: ready.digest } });
  const importOptions = { ...ownerOptions, body: { file, digest: ready.digest } };
  const concurrent = await Promise.all([
    request('POST', commitPath, 200, importOptions),
    request('POST', commitPath, 200, importOptions),
  ]);
  assert.deepEqual(concurrent.map(({ body }) => body.created).sort(), [0, 2]);
  assert.deepEqual((await request('POST', commitPath, 200, importOptions)).body, { created: 0, skipped: 3 });
  assert.deepEqual(
    (await request('POST', previewPath, 200, { ...ownerOptions, body: { file } })).body.rows.map((row) => row.action),
    ['skip', 'skip', 'skip'],
  );
  const { body: imported } = await request('GET', path, 200, ownerOptions);
  assert.equal(imported.items.find((item) => item.sku === 'XLS-01').stock, 0);
  assert.equal(imported.items.find((item) => item.sku === '000025').priceMinor, '125025');
  assert.equal(imported.items.find((item) => item.sku === 'SMPL-001').priceMinor, '1499901');
  assert.deepEqual((await request('GET', otherPath, 200, strangerOptions)).body.items.map((item) => item.sku), ['SMPL-001']);
}

async function verifyFreeSubscription(owner, stranger) {
  const ownerOptions = { cookie: owner.cookie };
  const strangerOptions = { cookie: stranger.cookie };
  const { body: company } = await request('POST', '/v1/companies', 201, {
    ...ownerOptions, body: { legalName: 'Компания для проверки FREE', businessType: 'TOO' },
  });
  const { body: otherCompany } = await request('POST', '/v1/companies', 201, {
    ...strangerOptions, body: { legalName: 'Компания с отдельным лимитом FREE', businessType: 'IP' },
  });
  const companyPath = '/v1/companies/' + company.id;
  const productsPath = companyPath + '/products';
  const subscriptionPath = companyPath + '/subscription';
  const otherSubscription = '/v1/companies/' + otherCompany.id + '/subscription';
  const expectedUsage = (activeProducts) => ({ plan: 'FREE', activeProductLimit: 30, activeProducts });
  async function assertUsage(activeProducts, options = ownerOptions, path = subscriptionPath) {
    const result = await request('GET', path, 200, options);
    assert.match(result.headers.get('cache-control'), /\bno-store\b/);
    const { plan, activeProductLimit, activeProducts: usage } = result.body;
    assert.deepEqual({ plan, activeProductLimit, activeProducts: usage }, expectedUsage(activeProducts));
  }
  function product(sku) {
    return { sku, name: 'Товар теста тарифа', priceMinor: '100', stock: 0 };
  }

  await request('GET', subscriptionPath, 401);
  await request('GET', subscriptionPath, 404, strangerOptions);
  await request('GET', otherSubscription, 404, ownerOptions);
  await assertUsage(0);
  await assertUsage(0, strangerOptions, otherSubscription);

  const fixture = new pg.Client({ connectionString: migrationUrl });
  await fixture.connect();
  try {
    await verifySubscriptionPeriods(fixture, company, otherCompany, owner, stranger);

    await fixture.query(
      `INSERT INTO products (company_id, sku, name, price_minor, stock)
       SELECT $1, 'FREE-SEED-' || n, 'Товар для проверки лимита', 100, 0
       FROM generate_series(1, 29) AS n`, [company.id],
    );
    await assertUsage(29);

    const simultaneous = await Promise.all(['FREE-RACE-A', 'FREE-RACE-B'].map(async (sku) => {
      const response = await fetch(new URL(productsPath, api), {
        method: 'POST',
        headers: { Origin: origin, Cookie: owner.cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(product(sku)),
        signal: AbortSignal.timeout(8000),
      });
      return { status: response.status, body: await response.json() };
    }));
    assert.deepEqual(simultaneous.map(({ status }) => status).sort(), [201, 409]);
    assert.match(simultaneous.find(({ status }) => status === 409).body.message, /лимит активных товаров/i);
    const { id, sku } = simultaneous.find(({ status }) => status === 201).body;
    const productPath = productsPath + '/' + id;
    await assertUsage(30);
    const { body: catalog } = await request('GET', productsPath, 200, ownerOptions);
    assert.equal(catalog.items.length, 30);
    assert.equal(catalog.items.filter(({ sku: entry }) => entry.startsWith('FREE-RACE-')).length, 1);
    await request('PATCH', productPath, 200, { ...ownerOptions, body: { name: 'Изменение при заполненном лимите' } });
    await assertUsage(30);

    await request('PATCH', productPath, 200, { ...ownerOptions, body: { status: 'archived' } });
    await assertUsage(29);
    const previewPath = productsPath + '/import/preview';
    const commitPath = productsPath + '/import/commit';
    async function preview(rows) {
      const file = productWorkbook(rows);
      const { body: result } = await request('POST', previewPath, 200, { ...ownerOptions, body: { file } });
      return { options: { ...ownerOptions, body: { file, digest: result.digest } }, actions: result.rows.map((row) => row.action) };
    }
    const importRow = ['FREE-IMPORT-01', 'Импорт в свободное место', 1, 1];
    const oversized = await preview([importRow, ['FREE-IMPORT-02', 'Импорт сверх лимита', 1, 1]]);
    assert.deepEqual(oversized.actions, ['create', 'create']);
    assert.match((await request('POST', commitPath, 409, oversized.options)).body.message, /лимит активных товаров/i);
    await assertUsage(29);
    assert.equal((await request('GET', productsPath, 200, ownerOptions)).body.items
      .filter(({ sku: entry }) => entry.startsWith('FREE-IMPORT-')).length, 0);

    const lastSlot = await preview([importRow, [sku, 'Артикул архивного товара', 1, 1]]);
    assert.deepEqual(lastSlot.actions, ['create', 'skip']);
    assert.deepEqual((await request('POST', commitPath, 200, lastSlot.options)).body, { created: 1, skipped: 1 });
    await assertUsage(30);
    assert.deepEqual((await request('POST', commitPath, 200, lastSlot.options)).body, { created: 0, skipped: 2 });
    assert.match((await request('PATCH', productPath, 409, {
      ...ownerOptions, body: { status: 'active' },
    })).body.message, /лимит активных товаров/i);
    assert.equal((await request('GET', productPath, 200, ownerOptions)).body.status, 'archived');

    const imported = (await request('GET', productsPath, 200, ownerOptions)).body.items
      .find(({ sku: entry }) => entry === importRow[0]);
    await request('PATCH', productsPath + '/' + imported.id, 200, { ...ownerOptions, body: { status: 'archived' } });
    await request('PATCH', productPath, 200, { ...ownerOptions, body: { status: 'active' } });
    await assertUsage(30);
    assert.equal((await fixture.query("SELECT count(*)::int AS count FROM products WHERE company_id = $1 AND status = 'active'",
      [company.id])).rows[0].count, 30);
    await request('POST', '/v1/companies/' + otherCompany.id + '/products', 201, {
      ...strangerOptions, body: product('FREE-INDEPENDENT'),
    });
    await assertUsage(1, strangerOptions, otherSubscription);
    await assertUsage(30);

    const runtime = new pg.Client({ connectionString: databaseUrl });
    await runtime.connect();
    try {
      await runtime.query('BEGIN');
      await runtime.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)",
        [stranger.userId, company.id]);
      assert.equal((await runtime.query('SELECT public.read_company_subscription() AS data')).rows[0].data, null);
      await assert.rejects(runtime.query('SELECT * FROM company_subscription_periods'), { code: '42501' });
    } finally {
      await runtime.query('ROLLBACK');
      await runtime.end();
    }

    await fixture.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')",
      [company.id, stranger.userId]);
    await assertUsage(30, strangerOptions);
    assert.deepEqual(
      (await request('GET', subscriptionPath, 200, strangerOptions)).body.periods,
      (await request('GET', subscriptionPath, 200, ownerOptions)).body.periods,
    );
    await request('POST', productsPath, 403, { ...strangerOptions, body: product('FREE-MEMBER') });
  } finally {
    await fixture.end();
  }
}

async function verifySubscriptionPeriods(fixture, company, otherCompany, owner, stranger) {
  const subscriptionPath = '/v1/companies/' + company.id + '/subscription';
  const otherPath = '/v1/companies/' + otherCompany.id + '/subscription';
  const read = async (path = subscriptionPath, account = owner) =>
    (await request('GET', path, 200, { cookie: account.cookie })).body;

  const initial = await read();
  assert.equal(initial.status, 'active');
  assert.equal(initial.periods.length, 1);
  assert.equal(initial.periods[0].plan, 'FREE');
  assert.equal(Date.parse(initial.periods[0].startedAt), Date.parse(company.createdAt));
  assert.equal(initial.periods[0].endedAt, null);

  const { rows: [times] } = await fixture.query(
    `SELECT started_at::text AS initial, (started_at + interval '1 microsecond')::text AS closed,
       (started_at + interval '2 microseconds')::text AS next
     FROM company_subscription_periods WHERE company_id = $1`, [company.id],
  );
  const openSql = 'SELECT open_company_subscription_period($1, $2)';
  const closeSql = 'SELECT close_company_subscription_period($1, $2, $3)';
  await fixture.query(openSql, [company.id, times.initial]);
  assert.deepEqual(await read(), initial);
  await assert.rejects(fixture.query(openSql, [company.id, times.next]), { code: '23514' });

  await fixture.query(closeSql, [company.id, times.initial, times.closed]);
  await fixture.query(closeSql, [company.id, times.initial, times.closed]);
  const inactive = await read();
  assert.equal(inactive.status, 'inactive');
  assert.equal(inactive.periods.length, 1);
  assert.ok(Number.isFinite(Date.parse(inactive.periods[0].endedAt)));

  const concurrent = new pg.Client({ connectionString: migrationUrl });
  await concurrent.connect();
  try {
    await Promise.all([fixture, concurrent].map((client) => client.query(openSql, [company.id, times.next])));
  } finally {
    await concurrent.end();
  }

  const reopened = await read();
  assert.equal(reopened.status, 'active');
  assert.equal(reopened.periods.length, 2);
  assert.equal(reopened.periods[0].plan, 'FREE');
  assert.equal(reopened.periods[0].endedAt, null);
  assert.deepEqual(reopened.periods[1], inactive.periods[0]);
  await fixture.query(openSql, [company.id, times.initial]);
  await fixture.query(openSql, [company.id, times.next]);
  assert.deepEqual(await read(), reopened);
  await request('GET', subscriptionPath, 404, { cookie: stranger.cookie });
  assert.equal((await read(otherPath, stranger)).periods.length, 1);

  const runtime = new pg.Client({ connectionString: databaseUrl });
  await runtime.connect();
  try {
    await assert.rejects(runtime.query(openSql, [company.id, times.next]), { code: '42501' });
    await assert.rejects(runtime.query(closeSql, [company.id, times.initial, times.closed]), { code: '42501' });
  } finally {
    await runtime.end();
  }
}

async function verifyManualSubscriptionPayments(owner, stranger) {
  const moderator = await createAccount('subscription-moderator');
  async function createCompany(account) {
    return (await request('POST', '/v1/companies', 201, {
      cookie: account.cookie, body: { legalName: 'Сверка подписки', businessType: 'TOO' },
    })).body;
  }
  const [company, other, self] = await Promise.all([createCompany(owner), createCompany(stranger), createCompany(moderator)]);
  const paymentPath = (id) => '/v1/moderation/companies/' + id + '/subscription-payments';
  const subscriptionPath = '/v1/companies/' + company.id + '/subscription';
  const read = async () => (await request('GET', subscriptionPath, 200, { cookie: owner.cookie })).body;
  const { periods: [free] } = await read();
  const payment = { reference: 'SUB-' + randomUUID().toUpperCase(), amountMinor: '690000', receivedOn: '2020-01-01' };
  const confirm = (expectedStatus, body = payment, id = company.id, account = moderator) =>
    request('POST', paymentPath(id), expectedStatus, { cookie: account.cookie, body });

  await request('POST', paymentPath(company.id), 401, { body: payment });
  await confirm(403, payment, company.id, owner);
  await confirm(403);

  const fixture = new pg.Client({ connectionString: migrationUrl });
  await fixture.connect();
  try {
    await enableModerator(fixture, moderator, company.id);
    await confirm(403, payment, self.id);
    await confirm(404, payment, randomUUID());
    await confirm(409, { ...payment, amountMinor: '689999' });
    await confirm(400, { ...payment, receivedOn: '9999-01-01' });
    await fixture.query(
      "ALTER TABLE verified_subscription_payments ADD CONSTRAINT smpl_test_payment_write_failure CHECK (false)",
    );
    try {
      await confirm(500);
      const rolledBack = await read();
      assert.equal(rolledBack.plan, 'FREE');
      assert.deepEqual(rolledBack.periods, [free]);
    } finally {
      await fixture.query('ALTER TABLE verified_subscription_payments DROP CONSTRAINT smpl_test_payment_write_failure');
    }

    const [first, parallel] = await Promise.all([confirm(200), confirm(200)]);
    assert.deepEqual(first.body, parallel.body);
    assert.equal(first.body.plan, 'START');
    assert.equal((await confirm(200, { ...payment, reference: ' ' + payment.reference.toLowerCase() + ' ' })).body.endedAt,
      first.body.endedAt);
    await confirm(409, { ...payment, amountMinor: '690001' });
    await confirm(409, payment, other.id);

    const start = await read();
    assert.equal(start.plan, 'START');
    assert.equal(start.status, 'active');
    assert.equal(start.activeProductLimit, 300);
    assert.deepEqual(start.periods, [first.body, { ...free, endedAt: first.body.startedAt }]);
    assert.equal((await request('GET', '/v1/companies/' + other.id + '/subscription', 200,
      { cookie: stranger.cookie })).body.plan, 'FREE');
    await request('GET', subscriptionPath, 404, { cookie: stranger.cookie });
    assert.deepEqual((await fixture.query(
      'SELECT amount_minor, received_on::text, recorded_by FROM verified_subscription_payments WHERE reference = $1',
      [payment.reference],
    )).rows, [{ amount_minor: 690000, received_on: payment.receivedOn, recorded_by: moderator.userId }]);
    assert.equal((await fixture.query(
      "SELECT ended_at = ((started_at AT TIME ZONE 'Asia/Oral') + interval '1 month') AT TIME ZONE 'Asia/Oral' AS matches " +
      "FROM company_subscription_periods WHERE company_id = $1 AND plan_code = 'START'", [company.id],
    )).rows[0].matches, true);

    await fixture.query(
      "INSERT INTO products(company_id, sku, name, price_minor, stock) " +
      "SELECT $1, 'SUB-' || n, 'Проверка лимита START', 100, 0 FROM generate_series(1,31) AS n", [company.id],
    );
    const renewal = { ...payment, reference: payment.reference + '-RENEW' };
    const { body: next } = await confirm(200, renewal);
    assert.equal(next.startedAt, first.body.endedAt);
    assert.deepEqual((await confirm(200)).body, first.body);
    assert.deepEqual((await confirm(200, renewal)).body, next);
    assert.deepEqual((await read()).periods, [next, ...start.periods]);
    assert.equal((await fixture.query(
      'SELECT count(*)::integer AS count FROM verified_subscription_payments WHERE company_id = $1', [company.id],
    )).rows[0].count, 2);
    await verifySubscriptionGrace(fixture, other, company, stranger, owner, moderator);
    await verifySubscriptionNotifications(fixture, owner, stranger, moderator);
    const historyPath = subscriptionPath + '/payments';
    await request('GET', historyPath, 401);
    await request('GET', historyPath, 404, { cookie: stranger.cookie });
    await request('GET', historyPath, 404, { cookie: moderator.cookie });
    await fixture.query("INSERT INTO company_members(company_id, user_id, role) VALUES ($1, $2, 'member')",
      [company.id, stranger.userId]);
    await request('GET', historyPath, 404, { cookie: stranger.cookie });
    const history = await request('GET', historyPath, 200, { cookie: owner.cookie });
    assert.match(history.headers.get('cache-control'), /no-store/);
    assert.deepEqual(history.body.items, [next, first.body].map((period) => ({
      ...period, amountMinor: '690000', receivedOn: payment.receivedOn,
    })));
    assert.deepEqual((await request('GET', '/v1/companies/' + self.id + '/subscription/payments', 200,
      { cookie: moderator.cookie })).body, { items: [] });
    const { rows: paymentAudits } = await fixture.query(`
      SELECT outcome, position($3 in to_jsonb(a)::text) = 0 AS reference_private
      FROM moderator_audit a WHERE actor_user_id = $1 AND target_id = $2 AND action = 'subscription_payment'`,
    [moderator.userId, company.id, payment.reference]);
    for (const outcome of ['succeeded', 'denied', 'failed']) assert.ok(paymentAudits.some((row) => row.outcome === outcome));
    assert.ok(paymentAudits.every(({ reference_private }) => reference_private));
  } finally {
    await fixture.query('DELETE FROM platform_moderators WHERE user_id = $1', [moderator.userId]);
    await fixture.end();
  }
}

async function verifySubscriptionNotifications(fixture, owner, member, moderator) {
  async function createCompany(label) {
    return (await request('POST', '/v1/companies', 201, {
      cookie: owner.cookie, body: { legalName: label, businessType: 'TOO' },
    })).body;
  }
  const company = await createCompany('Уведомления о подписке');
  const renewed = await createCompany('Продление до рассылки');
  const ownerOptions = { cookie: owner.cookie };
  const memberOptions = { cookie: member.cookie };
  await fixture.query("INSERT INTO company_members(company_id, user_id, role) VALUES ($1, $2, 'member')",
    [company.id, member.userId]);

  async function seedPaid(id, endOffsetDays) {
    await fixture.query(
      "UPDATE company_subscription_periods SET started_at = now() - interval '100 days', ended_at = now() - interval '40 days' " +
      "WHERE company_id = $1 AND plan_code = 'FREE'", [id],
    );
    await fixture.query(
      "WITH paid AS (INSERT INTO company_subscription_periods(company_id, plan_code, started_at, ended_at) " +
      "VALUES ($1, 'START', now() - interval '40 days', now() + $2 * interval '1 day') RETURNING started_at) " +
      "INSERT INTO verified_subscription_payments(reference, company_id, period_start, amount_minor, received_on, recorded_at, recorded_by) " +
      "SELECT $3, $1, started_at, 690000, '2020-01-01', started_at, $4 FROM paid",
      [id, endOffsetDays, 'NOTICE-' + randomUUID().toUpperCase(), moderator.userId],
    );
  }
  const workers = [new pg.Client({ connectionString: databaseUrl }), new pg.Client({ connectionString: databaseUrl })];
  await Promise.all(workers.map((client) => client.connect()));
  const runWorkers = () => Promise.all(workers.map((client) => client.query('SELECT generate_subscription_notifications()')));
  const rows = async (id) => (await fixture.query(
    'SELECT id, recipient_id, kind FROM order_notifications WHERE company_id = $1 AND subscription_period_start IS NOT NULL ORDER BY kind',
    [id],
  )).rows;
  const setEnd = (days) => fixture.query(
    "UPDATE company_subscription_periods SET ended_at = now() + $2 * interval '1 day' WHERE company_id = $1 AND plan_code = 'START'",
    [company.id, days],
  );
  try {
    await seedPaid(company.id, 4);
    await runWorkers();
    assert.deepEqual(await rows(company.id), []);

    for (const [offset, kind] of [[2, 'subscription_ending'], [-1, 'subscription_grace'], [-8, 'subscription_paused']]) {
      await setEnd(offset);
      await runWorkers();
      await runWorkers();
      const matching = (await rows(company.id)).filter((note) => note.kind === kind);
      assert.equal(matching.length, 1);
      assert.equal(matching[0].recipient_id, owner.userId);
    }
    const notes = await rows(company.id);
    assert.equal(notes.length, 3);
    const feed = (options) => request('GET', '/v1/notifications', 200, options);
    const own = (await feed(ownerOptions)).body.items.filter((item) => item.companyId === company.id);
    assert.deepEqual(own.map(({ kind }) => kind), ['subscription_paused', 'subscription_grace', 'subscription_ending']);
    assert.ok(own.every((item) => item.companyName === company.legalName && Date.parse(item.subscriptionDeadline)));
    assert.ok(!(await feed(memberOptions)).body.items.some((item) => item.companyId === company.id));
    const readPath = '/v1/notifications/' + notes[0].id + '/read';
    await request('PUT', readPath, 404, { ...memberOptions, body: {} });
    const countPath = '/v1/notifications/unread-count';
    const before = (await request('GET', countPath, 200, ownerOptions)).body.unreadCount;
    await request('PUT', readPath, 204, { ...ownerOptions, body: {} });
    assert.equal((await request('GET', countPath, 200, ownerOptions)).body.unreadCount, before - 1);

    // Hold the company row through reconciliation so the competing worker cannot send an outdated reminder.
    await fixture.query('BEGIN');
    try {
      await fixture.query('SELECT 1 FROM company_subscriptions WHERE company_id = $1 FOR UPDATE', [renewed.id]);
      await seedPaid(renewed.id, 1);
      assert.equal((await fixture.query(
        'SELECT kind FROM due_subscription_notification($1, clock_timestamp())', [renewed.id],
      )).rows[0].kind, 'subscription_ending');
      await fixture.query(`SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true),
        set_config('smpl.moderator_session', $3, true)`, [moderator.userId, renewed.id, hashCookie(moderator.cookie).toString('hex')]);
      await fixture.query('SELECT verify_company_subscription_payment($1, 690000, $2)', [
        'PREPAID-' + randomUUID().toUpperCase(), '2020-01-01',
      ]);
      await runWorkers();
      await fixture.query('COMMIT');
    } catch (error) {
      await fixture.query('ROLLBACK');
      throw error;
    }
    await runWorkers();
    assert.deepEqual(await rows(renewed.id), []);

    await request('POST', '/v1/moderation/companies/' + company.id + '/subscription-payments', 200, {
      cookie: moderator.cookie,
      body: { reference: 'RESUMED-' + randomUUID().toUpperCase(), amountMinor: '690000', receivedOn: '2020-01-01' },
    });
    await runWorkers();
    assert.deepEqual(await rows(company.id), notes);
  } finally {
    await Promise.all(workers.map((client) => client.end()));
  }
}

async function verifySubscriptionGrace(fixture, expiring, healthy, seller, otherSeller, moderator) {
  const sellerOptions = { cookie: seller.cookie };
  const buyerOptions = { cookie: moderator.cookie };
  const companyPath = '/v1/companies/' + expiring.id;
  const subscription = async () => (await request('GET', companyPath + '/subscription', 200, sellerOptions)).body;
  const historicalReference = 'GRACE-' + randomUUID().toUpperCase();
  await fixture.query(
    "UPDATE company_subscription_periods SET started_at = now() - interval '100 days', ended_at = now() - interval '40 days' " +
    "WHERE company_id = $1 AND plan_code = 'FREE'", [expiring.id],
  );
  await fixture.query(
    "WITH paid AS (INSERT INTO company_subscription_periods(company_id, plan_code, started_at, ended_at) " +
    "VALUES ($1, 'START', now() - interval '40 days', now() - interval '1 day') RETURNING started_at) " +
    "INSERT INTO verified_subscription_payments(reference, company_id, period_start, amount_minor, received_on, recorded_at, recorded_by) " +
    "SELECT $2, $1, started_at, 690000, '2020-01-01', started_at, $3 FROM paid",
    [expiring.id, historicalReference, moderator.userId],
  );
  const { rows: [boundaries] } = await fixture.query(
    "SELECT ended_at::text AS ended, ((ended_at AT TIME ZONE 'Asia/Oral' + interval '7 days') " +
    "AT TIME ZONE 'Asia/Oral')::text AS cutoff FROM company_subscription_periods WHERE company_id = $1 AND plan_code = 'START'",
    [expiring.id],
  );
  const { rows: [statuses] } = await fixture.query(
    "SELECT (SELECT status FROM company_subscription_state($1, $2::timestamptz - interval '1 microsecond')) AS before_end, " +
    "(SELECT status FROM company_subscription_state($1, $2::timestamptz)) AS at_end, " +
    "(SELECT status FROM company_subscription_state($1, $3::timestamptz - interval '1 microsecond')) AS before_cutoff, " +
    "(SELECT status FROM company_subscription_state($1, $3::timestamptz)) AS at_cutoff",
    [expiring.id, boundaries.ended, boundaries.cutoff],
  );
  assert.deepEqual(statuses, { before_end: 'active', at_end: 'grace', before_cutoff: 'grace', at_cutoff: 'paused' });
  const grace = await subscription();
  assert.equal(grace.status, 'grace');
  assert.equal(grace.plan, 'START');
  assert.equal(grace.activeProductLimit, 300);
  assert.equal(Date.parse(grace.graceEndsAt), Date.parse(boundaries.cutoff));

  async function publishAndAddProduct(company, account, sku) {
    const base = '/v1/companies/' + company.id;
    const options = { cookie: account.cookie };
    await request('POST', base + '/verification', 201, { ...options, body: {} });
    await request('PATCH', '/v1/moderation/company-verifications/' + company.id, 200, {
      ...buyerOptions, body: { decision: 'approved' },
    });
    await request('POST', base + '/storefront/publish', 201, { ...options, body: {} });
    const { body: product } = await request('POST', base + '/products', 201, {
      ...options, body: { sku, name: 'Проверка подписки ' + sku, priceMinor: '10001', stock: 5 },
    });
    const { rows: [{ public_ref: ref }] } = await fixture.query('SELECT public_ref FROM products WHERE id = $1', [product.id]);
    return { id: product.id, ref };
  }
  const first = await publishAndAddProduct(expiring, seller, 'GRACE-AVAILABLE');
  const second = await publishAndAddProduct(healthy, otherSeller, 'GRACE-OTHER-SELLER');
  const { body: archived } = await request('POST', companyPath + '/products', 201, {
    ...sellerOptions, body: { sku: 'GRACE-ARCHIVED', name: '=1+1', priceMinor: '101', stock: 0 },
  });
  await request('PATCH', companyPath + '/products/' + archived.id, 200, {
    ...sellerOptions, body: { status: 'archived' },
  });

  const add = (ref, expected = 201) => request('POST', '/v1/cart/items', expected, {
    ...buyerOptions, body: { productRef: ref, quantity: 1 },
  });
  const quote = async () => (await request('GET', '/v1/cart', 200, buyerOptions)).body.groups.flatMap(
    ({ items }) => items.map(({ id, quantity, priceMinor }) => ({ id, quantity, priceMinor })),
  );
  const place = (key, items, expected = 200) => request('POST', '/v1/cart/checkout', expected, {
    ...buyerOptions, body: { items }, extraHeaders: { 'Idempotency-Key': key },
  });
  await add(first.ref);
  const originalQuote = await quote();
  const originalKey = randomUUID();
  const { body: original } = await place(originalKey, originalQuote);
  const [order] = original.orders;
  assert.equal(order.status, 'reserved');

  await add(first.ref);
  await add(second.ref);
  const mixed = await quote();
  const mixedKey = randomUUID();
  const counts = async () => (await fixture.query(
    "SELECT (SELECT count(*)::int FROM buyer_orders WHERE buyer_id = $1) AS orders, " +
    "(SELECT count(*)::int FROM cart_checkouts WHERE buyer_id = $1) AS checkouts, " +
    "(SELECT sum(reserved_stock)::int FROM products WHERE id = ANY($2::uuid[])) AS reserved",
    [moderator.userId, [first.id, second.id]],
  )).rows[0];
  const beforePause = await counts();
  await fixture.query(
    "UPDATE company_subscription_periods SET ended_at = now() - interval '8 days' " +
    "WHERE company_id = $1 AND plan_code = 'START'", [expiring.id],
  );
  const paused = await subscription();
  assert.equal(paused.status, 'paused');
  assert.ok(Date.parse(paused.graceEndsAt) < Date.now());
  assert.equal((await request('GET', '/v1/catalog?q=GRACE-AVAILABLE', 200)).body.items[0].inStock, false);
  assert.deepEqual((await request('GET', '/v1/catalog?q=GRACE-AVAILABLE&availability=in-stock', 200)).body.items, []);
  await add(first.ref, 409);
  assert.match((await place(mixedKey, mixed, 409)).body.message, /приостановил приём/);
  assert.deepEqual(await counts(), beforePause);
  assert.deepEqual(await quote(), mixed);
  assert.deepEqual((await place(originalKey, originalQuote)).body, original);

  await request('GET', companyPath + '/products/' + first.id, 200, sellerOptions);
  const exportPath = companyPath + '/products/export.csv';
  await request('GET', exportPath, 401);
  await request('GET', exportPath, 404, { cookie: otherSeller.cookie });
  const csv = await fetch(new URL(exportPath, api), { headers: { Cookie: seller.cookie } });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /attachment/);
  assert.match(csv.headers.get('cache-control'), /no-store/);
  const data = await csv.text();
  assert.match(data, /"GRACE-AVAILABLE".*"100\.01"/);
  assert.match(data, /"GRACE-ARCHIVED","'=1\+1".*"В архиве"/);
  assert.doesNotMatch(data, /GRACE-OTHER-SELLER/);

  const orderPath = companyPath + '/orders/' + order.id;
  await request('GET', orderPath, 200, sellerOptions);
  await request('PATCH', orderPath, 200, { ...sellerOptions, body: { status: 'confirmed' } });
  await request('PUT', companyPath + '/bank-details', 200, {
    ...sellerOptions, body: { bankName: 'Тестовый банк', iban: testIban('9990000000000001'), bic: 'TSTAKZ22' },
  });
  await request('POST', orderPath + '/invoice', 200, { ...sellerOptions, body: {} });
  await request('POST', orderPath + '/payment', 200, {
    ...sellerOptions, body: { reference: historicalReference, amountMinor: order.totalMinor, receivedOn: '2020-01-01' },
  });
  await request('PATCH', orderPath, 200, { ...sellerOptions, body: { status: 'shipped' } });
  const done = await request('POST', '/v1/cart/checkouts/' + original.id + '/orders/' + order.id + '/receipt', 200, {
    ...buyerOptions, body: {},
  });
  assert.equal(done.body.orders[0].status, 'completed');

  const { body: reactivated } = await request('POST', '/v1/moderation/companies/' + expiring.id + '/subscription-payments', 200, {
    ...buyerOptions, body: { reference: historicalReference + '-NEW', amountMinor: '690000', receivedOn: '2020-01-01' },
  });
  const active = await subscription();
  assert.equal(active.status, 'active');
  assert.equal(active.graceEndsAt, null);
  assert.deepEqual(active.periods[0], reactivated);
  assert.equal((await request('GET', '/v1/catalog?q=GRACE-AVAILABLE', 200)).body.items[0].inStock, true);
  assert.equal((await place(mixedKey, mixed)).body.orders.length, 2);
}

await request('GET', '/health/live', 200);
await request('GET', '/health/ready', 200);
const cabinet = await fetch(new URL('/', api), { signal: AbortSignal.timeout(5000) });
assert.equal(cabinet.status, 200);
const cabinetHtml = await cabinet.text();
assert.match(cabinetHtml, /Кабинет компании/);
assert.match(cabinetHtml, /История тарифных периодов/);
assert.match(cabinetHtml, /Окончание льготного периода/);
await request('GET', '/v1/companies', 401);

await checkStandardSignup();
await checkPasswordReset();
const owner = await createAccount('owner');
const stranger = await createAccount('stranger');
const legalName = 'Smpl Integration Test ' + randomUUID();

await request('POST', '/v1/companies', 400, {
  cookie: owner.cookie,
  body: { legalName: '', businessType: 'TOO' },
});
await request('POST', '/v1/companies', 403, {
  cookie: owner.cookie,
  body: { legalName, businessType: 'TOO' },
  requestOrigin: 'https://other-origin.example',
});

const { body: company } = await request('POST', '/v1/companies', 201, {
  cookie: owner.cookie,
  body: { legalName, businessType: 'TOO' },
});
assert.equal(company.legalName, legalName);
assert.equal(company.businessType, 'TOO');
assert.equal(company.role, 'owner');

const { body: ownerCompanies } = await request('GET', '/v1/companies', 200, { cookie: owner.cookie });
assert.deepEqual(ownerCompanies.items.map((item) => item.id), [company.id]);
const { body: strangerCompanies } = await request('GET', '/v1/companies', 200, { cookie: stranger.cookie });
assert.deepEqual(strangerCompanies.items, []);

const companyPath = '/v1/companies/' + company.id;
await request('GET', companyPath, 404, { cookie: stranger.cookie });
await request('PATCH', companyPath, 404, {
  cookie: stranger.cookie,
  body: { legalName: 'Forbidden HTTP edit' },
});
await assertDatabaseIsolation(owner, stranger, company.id);

const { body: persisted } = await request('GET', companyPath, 200, { cookie: owner.cookie });
assert.equal(persisted.legalName, legalName);
await request('PATCH', companyPath, 200, {
  cookie: owner.cookie,
  body: { commercialName: 'Smpl Store' },
});
const { body: updated } = await request('GET', companyPath, 200, { cookie: owner.cookie });
assert.equal(updated.commercialName, 'Smpl Store');
assert.equal(updated.legalName, legalName);

const publicationCompany = await request('POST', '/v1/companies', 201, {
  cookie: owner.cookie,
  body: { legalName: 'Private Publication Seller', commercialName: 'Витрина Smpl Тест', businessType: 'TOO' },
});
await verifyPublication(owner, stranger, publicationCompany.body.id);
await verifyCatalog(owner, stranger, company.id);
await verifyFreeSubscription(owner, stranger);
await verifyManualSubscriptionPayments(owner, stranger);
await verifyAuditViewer(owner, stranger);

await request('DELETE', '/v1/auth/sessions/current', 204, { cookie: owner.cookie });
await request('GET', '/v1/auth/me', 401, { cookie: owner.cookie });
await request('GET', companyPath, 401, { cookie: owner.cookie });
await request('DELETE', '/v1/auth/sessions/current', 204, { cookie: stranger.cookie });

await resetAuthLimits();
console.log('API smoke passed: identity, tenant isolation, orders, subscriptions and subscription notifications');
