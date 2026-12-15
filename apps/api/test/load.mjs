// Load profile for catalog search and checkout. Run it after test:smoke against a disposable local database:
// it resets registration limits, raises stock of one public product and leaves reserved test orders behind.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const api = new URL(process.env.SMPL_TEST_API_URL ?? 'http://127.0.0.1:3001');
const origin = process.env.SMPL_TEST_ORIGIN ?? api.origin;
const mailDirectory = process.env.AUTH_MAIL_DIRECTORY;
const migrationUrl = process.env.MIGRATION_DATABASE_URL;

function setting(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  assert.ok(Number.isFinite(value) && value > 0, name + ' must be a positive number');
  return value;
}

const profile = {
  durationSeconds: setting('LOAD_DURATION_SECONDS', 30),
  searchConcurrency: setting('LOAD_SEARCH_CONCURRENCY', 20),
  checkoutBuyers: setting('LOAD_CHECKOUT_BUYERS', 5),
};
const thresholds = {
  searchP95Ms: setting('LOAD_SEARCH_P95_MS', 500),
  checkoutP95Ms: setting('LOAD_CHECKOUT_P95_MS', 1500),
  maxErrorRate: setting('LOAD_MAX_ERROR_RATE', 0.01),
};

assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname), 'Expected a local test API');
assert.ok(mailDirectory && isAbsolute(mailDirectory), 'AUTH_MAIL_DIRECTORY must be absolute');
assert.ok(migrationUrl, 'MIGRATION_DATABASE_URL is required for test fixtures');
assert.ok(profile.checkoutBuyers <= 14, 'LOAD_CHECKOUT_BUYERS must fit the registration limit of 15 per window');

async function call(method, path, { body, cookie, headers = {} } = {}) {
  const response = await fetch(new URL(path, api), {
    method,
    headers: {
      Origin: origin,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : undefined };
}

async function verificationToken(email) {
  const deadline = Date.now() + 5000;
  do {
    for (const file of await readdir(mailDirectory).catch(() => [])) {
      if (!file.endsWith('.json')) continue;
      const path = join(mailDirectory, file);
      const content = await readFile(path, 'utf8').catch(() => '');
      if (!content) continue;
      const delivery = JSON.parse(content);
      if (delivery.email === email) {
        await unlink(path);
        return delivery.token;
      }
    }
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail('Verification message was not delivered to ' + mailDirectory);
}

async function createBuyer(index) {
  const email = 'load-buyer-' + index + '-' + randomUUID() + '@example.com';
  const password = randomUUID() + '-Aa!';
  assert.equal((await call('POST', '/v1/auth/register', { body: { email } })).status, 202);
  const token = await verificationToken(email);
  assert.equal((await call('POST', '/v1/auth/verify-email', { body: { token, password } })).status, 204);
  const session = await call('POST', '/v1/auth/sessions', { body: { email, password } });
  assert.equal(session.status, 201);
  return session.headers.getSetCookie().find((value) => value.startsWith('smpl_session=')).split(';', 1)[0];
}

function summarize(samples, errors, seconds) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p) => sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]) : null;
  const total = samples.length + errors;
  return {
    requests: total,
    perSecond: Number((total / seconds).toFixed(1)),
    errors,
    errorRate: total ? Number((errors / total).toFixed(4)) : 1,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
  };
}

const fixture = new pg.Client({ connectionString: migrationUrl });
await fixture.connect();
try {
  const catalog = await call('GET', '/v1/catalog?availability=in-stock');
  assert.equal(catalog.status, 200);
  const product = catalog.body.items[0];
  assert.ok(product, 'The catalog has no products in stock: run npm run test:smoke first');
  const queries = [...new Set([
    '', product.sku, product.sku.slice(0, 3), product.name.split(/\s+/)[0], 'нет-такого-товара',
  ])];

  await fixture.query('DELETE FROM auth_rate_limits');
  await fixture.query('UPDATE products SET stock = stock + 1000000 WHERE public_ref = $1 AND stock <= 1000000000', [product.ref]);
  const buyers = [];
  for (let index = 0; index < profile.checkoutBuyers; index++) buyers.push(await createBuyer(index));

  const search = { samples: [], errors: 0 };
  const checkout = { samples: [], errors: 0, statuses: {} };
  const deadline = Date.now() + profile.durationSeconds * 1000;
  let sequence = 0;

  async function searchWorker() {
    while (Date.now() < deadline) {
      const n = sequence++;
      const params = new URLSearchParams({ availability: ['all', 'in-stock'][n % 2] });
      const q = queries[n % queries.length];
      if (q) params.set('q', q);
      if (n % 3 === 0) params.set('minPrice', '1');
      const started = performance.now();
      try {
        const response = await call('GET', '/v1/catalog?' + params);
        if (response.status === 200 && Array.isArray(response.body.items)) search.samples.push(performance.now() - started);
        else search.errors++;
      } catch {
        search.errors++;
      }
    }
  }

  async function checkoutWorker(cookie) {
    while (Date.now() < deadline) {
      try {
        const added = await call('POST', '/v1/cart/items', { cookie, body: { productRef: product.ref, quantity: 1 } });
        if (added.status !== 201) throw new Error('cart ' + added.status);
        const cart = await call('GET', '/v1/cart', { cookie });
        const items = cart.body.groups.flatMap((group) => group.items)
          .map(({ id, quantity, priceMinor }) => ({ id, quantity, priceMinor }));
        const started = performance.now();
        const result = await call('POST', '/v1/cart/checkout', {
          cookie, body: { items }, headers: { 'Idempotency-Key': randomUUID() },
        });
        checkout.statuses[result.status] = (checkout.statuses[result.status] ?? 0) + 1;
        if (result.status === 200) checkout.samples.push(performance.now() - started);
        else checkout.errors++;
      } catch {
        checkout.errors++;
      }
    }
  }

  const started = performance.now();
  await Promise.all([
    ...Array.from({ length: profile.searchConcurrency }, () => searchWorker()),
    ...buyers.map((cookie) => checkoutWorker(cookie)),
  ]);
  const seconds = (performance.now() - started) / 1000;
  const report = {
    profile,
    thresholds,
    search: summarize(search.samples, search.errors, seconds),
    checkout: { ...summarize(checkout.samples, checkout.errors, seconds), statuses: checkout.statuses },
  };
  console.log(JSON.stringify(report, null, 2));

  const failures = [];
  if (!(report.search.p95Ms <= thresholds.searchP95Ms)) failures.push('search p95 ' + report.search.p95Ms + ' ms');
  if (!(report.checkout.p95Ms <= thresholds.checkoutP95Ms)) failures.push('checkout p95 ' + report.checkout.p95Ms + ' ms');
  if (report.search.errorRate > thresholds.maxErrorRate) failures.push('search error rate ' + report.search.errorRate);
  if (report.checkout.errorRate > thresholds.maxErrorRate) failures.push('checkout error rate ' + report.checkout.errorRate);
  assert.deepEqual(failures, [], 'Load thresholds exceeded');
  console.log('Load profile passed: catalog search and checkout within thresholds');
} finally {
  await fixture.end();
}
