// For company-service.mjs: a local API, invented people, calls with checks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { noteFailure } from './ci-note.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}

export const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
export const owner = new pg.Client({ connectionString: ownerUrl });
export const app = new pg.Client({ connectionString: appUrl });

let passed = 0;
export async function check(name, body) {
  try { await body(); } catch (error) { noteFailure(name, error); throw error; }
  passed += 1;
  console.log('PASS ' + name);
}
export const count = () => passed;

/** Starts the built API; with `refused` it must exit by itself and the output is returned. */
export async function startApi(port, extra = {}, refused = false) {
  const output = [];
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, ...extra }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => output.push(chunk));
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      if (refused) return { code: child.exitCode, output: Buffer.concat(output).toString() };
      assert.fail('API exited: ' + Buffer.concat(output).toString());
    }
    if (!refused && await fetch(origin + '/health/ready').then((r) => r.ok, () => false)) return { child, origin, output };
    await delay(150);
  }
  child.kill();
  return assert.fail(refused ? 'The API started although it must not' : 'API did not become ready');
}

export function client(origin) {
  async function call(who, method, path, body, headers = {}) {
    if (body === undefined && method !== 'GET') body = {};
    const response = await fetch(origin + path, {
      method, signal: AbortSignal.timeout(30000),
      headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const json = (response.headers.get('content-type') ?? '').includes('json');
    return { status: response.status, body: text && json ? JSON.parse(text) : text || undefined, headers: response.headers };
  }
  async function ok(...args) {
    const response = await call(...args);
    assert.ok(response.status < 300, `${args[1]} ${args[2]}: ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  }
  async function refuse(status, matcher, ...args) {
    const response = await call(...args);
    assert.equal(response.status, status, `${args[1]} ${args[2]}: ${JSON.stringify(response.body)}`);
    if (matcher) assert.match(JSON.stringify(response.body), matcher);
    return response.body;
  }
  async function user(label) {
    const token = randomBytes(32).toString('base64url');
    const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
      [`service-${label}-${randomUUID().slice(0, 8)}@example.test`]);
    await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
      [createHash('sha256').update(token).digest(), id]);
    return { id, cookie: `smpl_session=${token}` };
  }
  return { call, ok, refuse, user };
}

/** The next day of the week (1-7) at least `ahead` days from now, by Aktobe time. */
export function dayAhead(ahead, weekdays = [1, 2, 3, 4, 5]) {
  for (let days = ahead; ; days += 1) {
    const date = new Date(Date.now() + 5 * 3600_000 + days * 86400_000);
    if (weekdays.includes(date.getUTCDay() || 7)) return date.toISOString().slice(0, 10);
  }
}
