// D4: checks a running Klick from outside, the way a visitor reaches it. Saves nothing and signs in to nothing.
//   node infra/klick/check-klick.mjs https://klick.example.kz
//   node infra/klick/check-klick.mjs --local          (rehearsal: https://localhost:8443, internal certificate)
// Prints PASS, FAIL or SKIP per check; the exit code is 1 when any check fails.
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';

const local = process.argv.includes('--local');
const target = new URL(process.argv.find((a) => /^https:\/\//.test(a)) ?? (local ? 'https://localhost:8443' : ''));
if (!target.host) {
  console.error('Usage: node check-klick.mjs https://<host> | --local');
  process.exit(2);
}
const origin = target.origin;
let failed = 0;
const report = (state, name, detail = '') => {
  if (state === 'FAIL') failed += 1;
  console.log(`${state} ${name}${detail ? ` - ${detail}` : ''}`);
};

function get(url, { method = 'GET', headers = {}, body } = {}) {
  const parsed = new URL(url);
  const send = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(parsed, { method, headers, rejectUnauthorized: !local, timeout: 10000 }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
async function check(name, body) {
  try {
    const result = await body();
    if (result === 'skip') report('SKIP', name); else report('PASS', name);
  } catch (error) {
    report('FAIL', name, error.message);
  }
}
const expect = (condition, message) => { if (!condition) throw new Error(message); };

await check('the front page: the landing without forms, strict CSP, links to /app/', async () => {
  const response = await get(origin + '/');
  expect(response.status === 200, `status ${response.status}`);
  expect(response.body.includes('href="/app/#/signup"') && !/<form/i.test(response.body), 'links to sign-up, no forms');
  const csp = response.headers['content-security-policy'] ?? '';
  expect(/default-src 'none'/.test(csp) && /frame-ancestors 'none'/.test(csp) && !/unsafe/.test(csp), 'content-security-policy');
  for (const path of ['/styles.css', '/app.js', '/i18n.js', '/logo.svg', '/fonts/inter-cyrillic.woff2']) {
    expect((await get(origin + path)).status === 200, path);
  }
  const guides = await get(origin + '/guides');
  expect(guides.status === 200 && guides.body.includes('<h1') && !/<form/i.test(guides.body), '/guides');
  expect((guides.headers['content-security-policy'] ?? '') === csp, '/guides: the same content-security-policy');
  const pricing = await get(origin + '/pricing');
  expect(pricing.status === 200 && pricing.body.includes('<h1') && (pricing.headers['content-security-policy'] ?? '') === csp, '/pricing');
  for (const path of ['/README.md', '/test/check.mjs', '/wholesale', '/wholesale.html']) expect((await get(origin + path)).status === 404, `${path} must stay closed`);
});

await check('the interface: strict CSP, no framing, security headers, no server banner', async () => {
  const response = await get(origin + '/app/');
  expect(response.status === 200, `status ${response.status}`);
  const csp = response.headers['content-security-policy'] ?? '';
  expect(/default-src 'none'/.test(csp) && /frame-ancestors 'none'/.test(csp), 'content-security-policy');
  expect(!/unsafe/.test(csp), 'no unsafe sources');
  expect(/max-age=\d+/.test(response.headers['strict-transport-security'] ?? ''), 'strict-transport-security');
  expect(response.headers['x-content-type-options'] === 'nosniff', 'x-content-type-options');
  expect(response.headers['referrer-policy'] === 'no-referrer', 'referrer-policy');
  expect(!response.headers.server && !response.headers['x-powered-by'], 'server or x-powered-by header');
});

await check('HTTP is redirected to HTTPS', async () => {
  if (local) return 'skip';
  const response = await get(`http://${target.host}/app/`);
  expect([301, 308].includes(response.status) && (response.headers.location ?? '').startsWith('https://'), `got ${response.status}`);
});

await check('health probes are not reachable from outside', async () => {
  for (const path of ['/health/live', '/health/ready']) {
    expect((await get(origin + path)).status === 404, path);
  }
});

await check('the closed marketplace and paid routes answer 404', async () => {
  for (const path of ['/catalog', '/cart', '/orders', '/v1/cart', '/v1/products']) {
    expect((await get(origin + path)).status === 404, path);
  }
});

await check('the API answers without a session: 401 for the account, the public feed is open', async () => {
  expect((await get(origin + '/v1/auth/me')).status === 401, '/v1/auth/me');
  const feed = await get(origin + '/v1/public/requests');
  expect(feed.status === 200 && Array.isArray(JSON.parse(feed.body).items), '/v1/public/requests');
});

await check('a write from another site is refused', async () => {
  const response = await get(origin + '/v1/auth/sessions', {
    method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}',
  });
  expect(response.status === 403, `status ${response.status}`);
});

await check('a body over 1 MB is refused by the gateway', async () => {
  const response = await get(origin + '/v1/auth/sessions', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: `{"x":"${'a'.repeat(1_100_000)}"}`,
  });
  expect(response.status === 413, `status ${response.status}`);
});

await check('the robots header is set (noindex until the founder opens the feed)', async () => {
  const response = await get(origin + '/app/');
  expect(Boolean(response.headers['x-robots-tag']), 'x-robots-tag');
});

console.log(failed ? `${failed} check(s) failed` : 'All checks passed');
process.exitCode = failed ? 1 : 0;
