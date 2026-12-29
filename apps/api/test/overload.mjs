// TAP-178: when every database connection is busy, the answer is 503 "come back in a second", and the site recovers by itself.
// Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app). Synthetic data, a local database, starts the built API itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, port = Number(process.env.SMPL_OVERLOAD_TEST_PORT ?? 3058), origin = `http://127.0.0.1:${port}`;
for (const url of [ownerUrl, process.env.DATABASE_URL]) assert.ok(url && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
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
