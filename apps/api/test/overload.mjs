// TAP-178: when every database connection is busy, the answer is 503 "come back in a second", and the site recovers by itself.
// Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app). Synthetic data, a local database, starts the built API itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, port = Number(process.env.SMPL_OVERLOAD_TEST_PORT ?? 3058), origin = `http://127.0.0.1:${port}`;
for (const url of [ownerUrl, process.env.DATABASE_URL]) assert.ok(url && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
// TAP-191: so many questions a minute from one visitor. Counted without a server, by a clock of the test.
{
  const { calm, requestsPerMinute } = createRequire(import.meta.url)('../dist/calm.js');
  let time = 1_000_000;
  const gate = calm(5, () => time);
  const ask = (ip, session, path = '/v1/units') => { let status = 200, wait; gate({ path, ip, headers: { cookie: session ? `smpl_session=${session.repeat(43)}` : undefined } }, { setHeader: (_, v) => { wait = v; }, status: (code) => { status = code; return { json() {} }; } }, () => {}); return [status, wait]; };
  for (let i = 0; i < 5; i += 1) assert.equal(ask('1.1.1.1', 'a')[0], 200);
  time += 20_000;
  assert.deepEqual(ask('1.1.1.1', 'a'), [429, '40'], 'the sixth waits for the end of the minute');
  assert.equal(ask('1.1.1.1', 'b')[0], 200, 'a colleague from the same address goes on');
  assert.equal(ask('1.1.1.1', 'a', '/app/app.js')[0], 200, 'the pages themselves are not counted');
  for (let i = 0; i < 10; i += 1) assert.equal(ask('2.2.2.2')[0], 200);
  assert.equal(ask('2.2.2.2')[0], 429);
  for (let i = 0; i < 50; i += 1) ask('3.3.3.3', String.fromCharCode(65 + (i % 26)));
  assert.equal(ask('3.3.3.3', 'z')[0], 429, 'invented sessions do not help');
  time += 60_000;
  assert.equal(ask('2.2.2.2')[0], 200);
  assert.deepEqual([requestsPerMinute(undefined, true), requestsPerMinute(undefined, false), requestsPerMinute('30', false), requestsPerMinute('0', true)], [600, 0, 30, 0]);
  assert.throws(() => requestsPerMinute('many', true));
  console.log('calm: one visitor is held back, colleagues are not');
}
const owner = new pg.Client({ connectionString: ownerUrl });
await owner.connect();
const api = spawn(process.execPath, ['dist/main.js'], { stdio: 'ignore', env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin,
  NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', OFFICIAL_RATES: 'off', OFFICIAL_PRICES: 'off', DATABASE_POOL_MAX: '1', DATABASE_CONNECT_TIMEOUT_MS: '300' } });
try {
  for (let i = 0; !(await fetch(origin + '/health/ready').then((r) => r.ok, () => false)); i += 1) { assert.ok(i < 100 && api.exitCode === null, 'the API started'); await delay(200); }
  const question = () => fetch(origin + '/v1/auth/me', { headers: { Cookie: 'smpl_session=' + 'a'.repeat(43) } });
  assert.equal((await question()).status, 401, 'an unknown session, the database answers');
  // The only connection waits for a table that is locked.
  await owner.query('BEGIN');
  await owner.query('LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE');
  const first = question();
  await delay(100);
  const second = await question();
  assert.equal(second.status, 503);
  assert.equal(second.headers.get('retry-after'), '1');
  assert.deepEqual(await second.json(), { message: 'BUSY', statusCode: 503 });
  await owner.query('ROLLBACK');
  assert.equal((await first).status, 401, 'the one that waited is answered');
  assert.equal((await question()).status, 401, 'and the next one too');
  console.log('overload: busy answers 503 with Retry-After, then works again');
} finally {
  api.kill();
  await owner.end();
}
