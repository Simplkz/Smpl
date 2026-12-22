// Checks a running B1 launch from outside, as a visitor would: node infra/launch/check-launch.mjs <origin>
//   node infra/launch/check-launch.mjs https://pilot.example.kz
//   node infra/launch/check-launch.mjs https://localhost:8443 --local     (local rehearsal, self-signed TLS)
// Read-only on a real server: it only sends a honeypot form, which the API answers like a person but never stores.
// --local adds checks that write synthetic rows or use up the rate limit; it refuses any host but localhost.
import assert from 'node:assert/strict';

const [originArg, ...flags] = process.argv.slice(2);
if (!originArg) {
  console.error('Usage: node infra/launch/check-launch.mjs <https://host[:port]> [--local]');
  process.exit(2);
}
const origin = new URL(originArg).origin;
const local = flags.includes('--local');
if (local) {
  assert.ok(['localhost', '127.0.0.1'].includes(new URL(origin).hostname), '--local is only for a local rehearsal');
  // The rehearsal uses Caddy's internal certificate authority.
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}
assert.equal(new URL(origin).protocol, 'https:', 'The launch must be served over HTTPS');

const results = [];
async function check(name, body) {
  try {
    const skipped = await body();
    results.push(skipped ? ['SKIP', name + ': ' + skipped] : ['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name + ': ' + error.message]);
  }
}
const get = (path, init) => fetch(origin + path, { redirect: 'manual', ...init, signal: AbortSignal.timeout(10000) });
const post = (body, headers = {}) => get('/v1/pilot/leads', {
  method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const bot = { kind: 'buyer', lang: 'ru', website: 'launch-check', elapsedMs: 5000 };

await check('the landing is served with the live page and safe headers', async () => {
  const response = await get('/');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<script src="intake\.js"><\/script>/, 'this is the demo page, not the live build');
  assert.match(html, /connect-src 'self'/);
  assert.match(html, /form-action 'none'/);
  const h = response.headers;
  assert.match(h.get('strict-transport-security') ?? '', /max-age=\d{7,}/);
  assert.equal(h.get('x-frame-options'), 'DENY');
  assert.equal(h.get('x-content-type-options'), 'nosniff');
  assert.equal(h.get('referrer-policy'), 'no-referrer');
  assert.match(h.get('x-robots-tag') ?? '', /noindex/);
  assert.equal(h.get('server'), null, 'Server header must be removed');
});

await check('the live intake script holds approved consent texts', async () => {
  const response = await get('/intake.js');
  assert.equal(response.status, 200);
  const js = await response.text();
  assert.ok(!js.includes('/*TAP_INTAKE_CONFIG*/'), 'intake.js was not built');
  assert.match(js, /"version":"[a-z0-9][a-z0-9.-]*"/);
});

await check('the rest of the API is not reachable from outside', async () => {
  for (const path of ['/health/ready', '/health/live', '/v1/auth/sessions', '/v1/products', '/assets/localization.js',
    '/v1/pilot/', '/v1/moderation/audit']) {
    const response = await get(path);
    assert.equal(response.status, 404, path + ' answered ' + response.status);
  }
  const signIn = await get('/v1/auth/sessions', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });
  assert.ok([404, 405].includes(signIn.status), 'POST /v1/auth/sessions answered ' + signIn.status);
});

await check('plain HTTP is redirected to HTTPS', async () => {
  if (local) return 'not checked locally: port 80 is bound to another port in the rehearsal';
  const response = await fetch('http://' + new URL(origin).host + '/', { redirect: 'manual', signal: AbortSignal.timeout(10000) });
  assert.ok([301, 302, 308].includes(response.status), 'HTTP answered ' + response.status);
  assert.match(response.headers.get('location') ?? '', /^https:/);
});

await check('consent versions are published and the forms are open', async () => {
  const response = await get('/v1/pilot/consents');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { versions } = await response.json();
  assert.ok(Object.keys(versions).length > 0, 'no consent text is registered: run npm run pilot -- register-consent');
  const js = await (await get('/intake.js')).text();
  for (const [key, version] of Object.entries(versions)) {
    assert.ok(js.includes(`"version":"${version}"`), `${key}: the server has ${version}, the page does not — rebuild the landing`);
  }
});

await check('cross-site posts are refused and bots learn nothing', async () => {
  assert.equal((await post(bot, { Origin: 'https://evil.invalid' })).status, 403);
  const accepted = await post(bot);
  // TAP-051: without an approved legal release the API takes in no data at all, and the check says so.
  if (accepted.status === 503) return 'PROD-HOLD: the forms are closed until the legal release is approved (docs/legal/PROD_HOLD.md)';
  assert.equal(accepted.status, 202);
  assert.deepEqual(await accepted.json(), { status: 'received' });
});

await check('oversized bodies stop at the gateway', async () => {
  const response = await post({ ...bot, need: 'x'.repeat(40000) });
  assert.equal(response.status, 413);
});

if (local) {
  await check('a forged X-Forwarded-For does not bypass the per-visitor limit (local only)', async () => {
    let limited = false;
    for (let i = 0; i < 12 && !limited; i += 1) {
      const response = await post(bot, { 'X-Forwarded-For': `198.51.100.${i + 1}` });
      limited = response.status === 429;
    }
    assert.ok(limited, 'twelve posts with different forged addresses were never limited');
  });
}

for (const [status, line] of results) console.log(status + ' ' + line);
const failed = results.filter(([status]) => status === 'FAIL').length;
console.log(failed ? `launch check: ${failed} of ${results.length} failed` : `launch check: ${results.length} checks passed`);
process.exitCode = failed ? 1 : 0;
