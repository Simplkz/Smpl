// M2 (ADR-0003, TAP-041): passkeys, the list of sessions and security events, end to end over HTTP.
// A software authenticator built on node:crypto plays the device (ES256 and Ed25519); the API checks it as it would a
// real one. Security cases: replay, wrong origin, wrong site, missing user verification, a counter that does not grow,
// another user's challenge, passkey and session, row-level security. Synthetic data only; local database only.
// Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app). Starts the built API itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_PASSKEYS_TEST_PORT ?? 3025);
const origin = `http://127.0.0.1:${port}`;
const rpId = '127.0.0.1';
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
let passed = 0;

async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}

// ---------- a minimal CBOR encoder for the software authenticator ----------
function head(major, value) {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  if (value < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(value, 1); return b; }
  const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(value, 1); return b;
}
function cbor(value) {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (typeof value === 'string') { const b = Buffer.from(value, 'utf8'); return Buffer.concat([head(3, b.length), b]); }
  if (value instanceof Map) {
    return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  }
  throw new Error('unsupported CBOR value');
}

const b64 = (buffer) => Buffer.from(buffer).toString('base64url');
const sha256 = (data) => createHash('sha256').update(data).digest();

class SoftAuthenticator {
  constructor(kind = 'ec') {
    this.kind = kind;
    const pair = kind === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : generateKeyPairSync('ed25519');
    this.privateKey = pair.privateKey;
    const jwk = pair.publicKey.export({ format: 'jwk' });
    this.cose = kind === 'ec'
      ? new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]])
      : new Map([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(jwk.x, 'base64url')]]);
    this.credentialId = randomBytes(32);
    this.counter = 0;
    this.userHandle = null;
  }

  authData(flags, withCredential, site = rpId) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const parts = [sha256(site), Buffer.from([flags]), counter];
    if (withCredential) {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(this.credentialId.length);
      parts.push(Buffer.alloc(16), length, this.credentialId, cbor(this.cose));
    }
    return Buffer.concat(parts);
  }

  create(options, { originOverride, site, flags = 0x45 } = {}) {
    this.userHandle = options.user.id;
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin: originOverride ?? origin, crossOrigin: false }));
    const attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', this.authData(flags, true, site)]]));
    return {
      id: b64(this.credentialId), rawId: b64(this.credentialId), type: 'public-key',
      response: { clientDataJSON: b64(clientDataJSON), attestationObject: b64(attestationObject), transports: ['internal'] },
    };
  }

  get(options, { originOverride, site, flags = 0x05, bump = 1 } = {}) {
    this.counter += bump;
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin: originOverride ?? origin, crossOrigin: false }));
    const authenticatorData = this.authData(flags, false, site);
    const data = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
    const signature = this.kind === 'ec' ? sign('sha256', data, { key: this.privateKey, dsaEncoding: 'der' }) : sign(null, data, this.privateKey);
    return {
      id: b64(this.credentialId), rawId: b64(this.credentialId), type: 'public-key',
      response: { clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authenticatorData), signature: b64(signature), userHandle: this.userHandle },
    };
  }
}

// ---------- HTTP ----------
async function call(cookie, method, path, body) {
  if (body === undefined && method === 'POST') body = {};
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: cookie ?? '', 'User-Agent': userAgent, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
  return { status: response.status, cookies: response.headers.getSetCookie(), body: parsed, headers: response.headers };
}
const cookieValue = (cookies, name) => cookies.map((c) => c.split(';')[0]).find((c) => c.startsWith(name + '='));

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`passkey-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [sha256(token), id]);
  return { id, cookie: `smpl_session=${token}` };
}

async function enroll(who, authenticator, name) {
  const options = await call(who.cookie, 'POST', '/v1/auth/passkeys/options');
  assert.equal(options.status, 200, JSON.stringify(options.body));
  const created = await call(who.cookie, 'POST', '/v1/auth/passkeys', { ...authenticator.create(options.body), name });
  return { options: options.body, created };
}

async function signIn(authenticator, settings = {}) {
  const options = await call('', 'POST', '/v1/auth/passkey/options');
  assert.equal(options.status, 200);
  const browser = cookieValue(options.cookies, 'smpl_passkey');
  assert.ok(browser, 'the sign-in options set a browser cookie');
  const answer = authenticator.get(options.body, settings);
  const result = await call(browser, 'POST', '/v1/auth/passkey/session', answer);
  return { result, answer, browser, options: options.body };
}

// ---------- run ----------
await owner.connect();
// Every request here comes from 127.0.0.1: start from empty rate-limit windows so a repeated run is not throttled.
await owner.query('DELETE FROM auth_rate_limits');
const api = spawn(process.execPath, ['dist/main.js'], {
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, RFQ_WEB_DEV: '', NOTIFY_WORKER: 'off', AUTH_SMTP_URL: '' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let apiErrors = '';
api.stderr.on('data', (chunk) => { apiErrors += chunk; });
try {
  for (let attempt = 0; !(await fetch(origin + '/health/ready').then((r) => r.ok, () => false)); attempt += 1) {
    if (attempt > 100) throw new Error('API did not start: ' + apiErrors);
    await delay(200);
  }

  const alice = await user('alice');
  const bob = await user('bob');
  const device = new SoftAuthenticator('ec');

  await check('registration needs a session and offers ES256, Ed25519, RS256 with a discoverable key and user verification', async () => {
    assert.equal((await call('', 'POST', '/v1/auth/passkeys/options')).status, 401);
    const options = await call(alice.cookie, 'POST', '/v1/auth/passkeys/options');
    assert.equal(options.status, 200);
    assert.equal(options.headers.get('cache-control'), 'no-store');
    assert.equal(options.body.rp.id, rpId);
    assert.deepEqual(options.body.pubKeyCredParams.map((p) => p.alg), [-7, -8, -257]);
    assert.equal(options.body.authenticatorSelection.userVerification, 'required');
    assert.equal(options.body.authenticatorSelection.residentKey, 'required');
    assert.equal(options.body.attestation, 'none');
    assert.match(options.body.challenge, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(options.body.user.id, 'base64url').length, 16, 'the user handle is an opaque 16-byte id');
  });

  await check('a passkey is registered, listed by name and logged as a security event', async () => {
    const { created } = await enroll(alice, device, 'Ноутбук');
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.name, 'Ноутбук');
    const list = await call(alice.cookie, 'GET', '/v1/auth/passkeys');
    assert.equal(list.body.passkeys.length, 1);
    assert.deepEqual(Object.keys(list.body.passkeys[0]).sort(), ['backedUp', 'createdAt', 'id', 'lastUsedAt', 'name']);
    const events = await call(alice.cookie, 'GET', '/v1/auth/security-events');
    assert.deepEqual(events.body.events.map((e) => [e.kind, e.device]), [['passkey_added', 'Chrome, Windows']]);
  });

  await check('a registration challenge is single-use and belongs to the session that asked for it', async () => {
    const options = await call(alice.cookie, 'POST', '/v1/auth/passkeys/options');
    const other = new SoftAuthenticator('ec');
    const answer = other.create(options.body);
    assert.equal((await call(bob.cookie, 'POST', '/v1/auth/passkeys', answer)).status, 400, 'another user cannot use it');
    assert.equal((await call(alice.cookie, 'POST', '/v1/auth/passkeys', answer)).status, 201);
    assert.equal((await call(alice.cookie, 'POST', '/v1/auth/passkeys', answer)).status, 400, 'a replay is refused');
  });

  await check('registration refuses a wrong origin, a wrong site, no user verification and a known credential', async () => {
    for (const [settings, label] of [[{ originOverride: 'https://evil.example' }, 'origin'], [{ site: 'evil.example' }, 'site'], [{ flags: 0x41 }, 'user verification']]) {
      const options = await call(alice.cookie, 'POST', '/v1/auth/passkeys/options');
      const response = await call(alice.cookie, 'POST', '/v1/auth/passkeys', new SoftAuthenticator('ec').create(options.body, settings));
      assert.equal(response.status, 400, label);
    }
    const options = await call(bob.cookie, 'POST', '/v1/auth/passkeys/options');
    assert.equal((await call(bob.cookie, 'POST', '/v1/auth/passkeys', device.create(options.body))).status, 409, 'a credential is bound to one account');
    device.userHandle = Buffer.from(alice.id.replace(/-/g, ''), 'hex').toString('base64url');
  });

  await check('sign-in with a passkey opens a passkey session; the session list shows the method and the device', async () => {
    const { result } = await signIn(device);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.user.id, alice.id);
    const session = cookieValue(result.cookies, 'smpl_session');
    assert.ok(session);
    assert.match(result.cookies.find((c) => c.startsWith('smpl_session=')), /HttpOnly; SameSite=Strict; Path=\//);
    assert.ok(result.cookies.some((c) => /^smpl_passkey=;.*Max-Age=0/.test(c)), 'the browser cookie is cleared');
    const me = await call(session, 'GET', '/v1/auth/me');
    assert.equal(me.body.user.id, alice.id);
    const sessions = await call(session, 'GET', '/v1/auth/sessions');
    const current = sessions.body.sessions.find((s) => s.current);
    assert.equal(current.method, 'passkey');
    assert.equal(current.device, 'Chrome, Windows');
    assert.ok(!('token_hash' in current) && !('tokenHash' in current));
    const list = await call(session, 'GET', '/v1/auth/passkeys');
    assert.ok(list.body.passkeys.some((p) => p.lastUsedAt), 'the last use is recorded');
    alice.passkeyCookie = session;
  });

  await check('a replayed assertion, a wrong origin, a wrong site and no user verification are refused', async () => {
    const first = await signIn(device);
    assert.equal(first.result.status, 200);
    assert.equal((await call(first.browser, 'POST', '/v1/auth/passkey/session', first.answer)).status, 401, 'replay');
    for (const [settings, label] of [[{ originOverride: 'https://evil.example' }, 'origin'], [{ site: 'evil.example' }, 'site'], [{ flags: 0x01 }, 'user verification']]) {
      assert.equal((await signIn(device, settings)).result.status, 401, label);
    }
  });

  await check('a challenge is bound to the browser that asked for it and expires', async () => {
    const options = await call('', 'POST', '/v1/auth/passkey/options');
    const answer = device.get(options.body);
    assert.equal((await call('', 'POST', '/v1/auth/passkey/session', answer)).status, 401, 'no browser cookie');
    const elsewhere = cookieValue((await call('', 'POST', '/v1/auth/passkey/options')).cookies, 'smpl_passkey');
    assert.equal((await call(elsewhere, 'POST', '/v1/auth/passkey/session', answer)).status, 401, 'another browser');
    const late = await call('', 'POST', '/v1/auth/passkey/options');
    await owner.query("UPDATE passkey_challenges SET expires_at = now() - interval '1 second' WHERE challenge_hash = $1", [sha256(late.body.challenge)]);
    assert.equal((await call(cookieValue(late.cookies, 'smpl_passkey'), 'POST', '/v1/auth/passkey/session', device.get(late.body))).status, 401, 'expired');
  });

  await check('an unknown credential, a forged signature and a foreign user handle are refused', async () => {
    assert.equal((await signIn(new SoftAuthenticator('ec'))).result.status, 401, 'unknown credential');
    const forger = new SoftAuthenticator('ec');
    forger.credentialId = device.credentialId;
    forger.counter = device.counter + 5;
    assert.equal((await signIn(forger)).result.status, 401, 'signature by another key');
    const saved = device.userHandle;
    device.userHandle = Buffer.from(bob.id.replace(/-/g, ''), 'hex').toString('base64url');
    assert.equal((await signIn(device)).result.status, 401, 'user handle of another user');
    device.userHandle = saved;
  });

  await check('a counter that does not grow (a copied authenticator) is refused and reported to the owner', async () => {
    // Refused attempts above moved the software counter on; repeat the value the server last accepted.
    const { rows: [stored] } = await owner.query('SELECT sign_count FROM passkey_credentials WHERE credential_id = $1', [device.credentialId]);
    device.counter = Number(stored.sign_count);
    const { result } = await signIn(device, { bump: 0 });
    assert.equal(result.status, 401);
    const events = await call(alice.cookie, 'GET', '/v1/auth/security-events');
    assert.ok(events.body.events.some((e) => e.kind === 'passkey_clone_suspected'));
    assert.equal((await signIn(device)).result.status, 200, 'the real device still works');
  });

  await check('an Ed25519 passkey registers and signs in', async () => {
    const edwards = new SoftAuthenticator('ed25519');
    const { created } = await enroll(bob, edwards, 'Phone');
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { result } = await signIn(edwards);
    assert.equal(result.status, 200);
    assert.equal(result.body.user.id, bob.id);
  });

  await check('another user cannot see or remove a passkey, revoke a session or read the events', async () => {
    const [passkey] = (await call(alice.cookie, 'GET', '/v1/auth/passkeys')).body.passkeys;
    assert.equal((await call(bob.cookie, 'DELETE', `/v1/auth/passkeys/${passkey.id}`)).status, 404);
    const aliceSessions = (await call(alice.cookie, 'GET', '/v1/auth/sessions')).body.sessions;
    const other = aliceSessions.find((s) => !s.current);
    assert.equal((await call(bob.cookie, 'POST', `/v1/auth/sessions/${other.id}/revoke`)).status, 404);
    const bobsView = (await call(bob.cookie, 'GET', '/v1/auth/passkeys')).body.passkeys;
    assert.ok(bobsView.every((p) => p.id !== passkey.id));
    const bobsEvents = (await call(bob.cookie, 'GET', '/v1/auth/security-events')).body.events;
    assert.ok(bobsEvents.every((e) => e.kind !== 'passkey_clone_suspected'));
    assert.equal((await call(bob.cookie, 'DELETE', '/v1/auth/passkeys/not-a-uuid')).status, 404);
  });

  await check('row-level security: the application role without a user sees no passkeys and no events and cannot erase events', async () => {
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      assert.equal((await app.query('SELECT count(*)::int AS n FROM passkey_credentials')).rows[0].n, 0);
      assert.equal((await app.query('SELECT count(*)::int AS n FROM security_events')).rows[0].n, 0);
      await app.query('BEGIN');
      await app.query("SELECT set_config('smpl.user_id', $1, true)", [alice.id]);
      assert.equal((await app.query('SELECT count(*)::int AS n FROM passkey_credentials')).rows[0].n, 2);
      await assert.rejects(app.query('DELETE FROM security_events'), /permission denied/);
      await app.query('ROLLBACK');
      await app.query('BEGIN');
      await app.query("SELECT set_config('smpl.user_id', $1, true)", [bob.id]);
      await assert.rejects(app.query("INSERT INTO security_events (user_id, kind) VALUES ($1, 'login_password')", [alice.id]), /row-level security/);
      await app.query('ROLLBACK');
    } finally {
      await app.end();
    }
  });

  await check('sessions: one is revoked, then all others; the current one is kept and cannot be revoked by id', async () => {
    const extra = await signIn(device);
    const extraCookie = cookieValue(extra.result.cookies, 'smpl_session');
    const list = (await call(alice.cookie, 'GET', '/v1/auth/sessions')).body.sessions;
    const current = list.find((s) => s.current);
    assert.equal((await call(alice.cookie, 'POST', `/v1/auth/sessions/${current.id}/revoke`)).status, 400);
    const target = (await call(extraCookie, 'GET', '/v1/auth/sessions')).body.sessions.find((s) => s.current);
    assert.equal((await call(alice.cookie, 'POST', `/v1/auth/sessions/${target.id}/revoke`)).status, 204);
    assert.equal((await call(extraCookie, 'GET', '/v1/auth/me')).status, 401, 'the revoked session no longer works');
    const others = await call(alice.cookie, 'POST', '/v1/auth/sessions/revoke-others');
    assert.equal(others.status, 200);
    assert.ok(others.body.revoked >= 1);
    assert.equal((await call(alice.passkeyCookie, 'GET', '/v1/auth/me')).status, 401);
    assert.equal((await call(alice.cookie, 'GET', '/v1/auth/me')).status, 200, 'the current session stays');
    const kinds = (await call(alice.cookie, 'GET', '/v1/auth/security-events')).body.events.map((e) => e.kind);
    assert.ok(kinds.includes('session_revoked') && kinds.includes('other_sessions_revoked') && kinds.includes('login_passkey'));
  });

  await check('a removed passkey no longer signs in; removal is logged', async () => {
    const [passkey] = (await call(alice.cookie, 'GET', '/v1/auth/passkeys')).body.passkeys;
    assert.equal((await call(alice.cookie, 'DELETE', `/v1/auth/passkeys/${passkey.id}`)).status, 204);
    assert.equal((await signIn(device)).result.status, 401);
    const kinds = (await call(alice.cookie, 'GET', '/v1/auth/security-events')).body.events.map((e) => e.kind);
    assert.ok(kinds.includes('passkey_removed'));
  });

  await check('cross-site writes are refused and malformed answers give 400 or 401, never 500', async () => {
    const crossSite = await fetch(origin + '/v1/auth/passkey/options', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(crossSite.status, 403);
    const options = await call(alice.cookie, 'POST', '/v1/auth/passkeys/options');
    for (const bad of [{}, { type: 'public-key' }, { type: 'public-key', rawId: 'x', response: { clientDataJSON: '!!', attestationObject: 'AA' } },
      { type: 'public-key', rawId: b64(randomBytes(32)), response: { clientDataJSON: b64(Buffer.from('{"challenge":1}')), attestationObject: b64(Buffer.from([0xff])) } },
      { ...new SoftAuthenticator('ec').create(options.body), name: '<b>' }]) {
      const response = await call(alice.cookie, 'POST', '/v1/auth/passkeys', bad);
      assert.ok([400, 401].includes(response.status), `${response.status} ${JSON.stringify(response.body)}`);
    }
    const browser = cookieValue((await call('', 'POST', '/v1/auth/passkey/options')).cookies, 'smpl_passkey');
    for (const bad of [[], { type: 'public-key', rawId: 'AAAA', response: {} }, { type: 'public-key', rawId: b64(randomBytes(20)), response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AA' } }]) {
      const response = await call(browser, 'POST', '/v1/auth/passkey/session', bad);
      assert.ok([400, 401].includes(response.status), `${response.status}`);
    }
  });

  await check('nothing secret reaches the answers: no public keys, credential ids, token hashes or user agents', async () => {
    const texts = JSON.stringify([
      (await call(bob.cookie, 'GET', '/v1/auth/passkeys')).body,
      (await call(bob.cookie, 'GET', '/v1/auth/sessions')).body,
      (await call(bob.cookie, 'GET', '/v1/auth/security-events')).body,
    ]);
    assert.doesNotMatch(texts, /public_?key|credential_?id|token_?hash|Mozilla|AppleWebKit/i);
  });
} finally {
  api.kill();
  await owner.query('DELETE FROM users WHERE email LIKE $1', [`passkey-%-${runId}@example.test`]);
  await owner.end();
}
console.log(`${passed} passkey checks passed`);
