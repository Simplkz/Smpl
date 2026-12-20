// Acceptance test 7 (TAP B2B): paid and document routes of Smpl are frozen.
// Run against an API started WITHOUT SMPL_LEGACY_PAID_ROUTES=on.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import legacy from '../dist/legacy-paid-routes.js';

const api = new URL(process.env.SMPL_TEST_API_URL ?? 'http://127.0.0.1:3001');
const origin = process.env.SMPL_TEST_ORIGIN ?? api.origin;
const mailDirectory = process.env.AUTH_MAIL_DIRECTORY;

assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname), 'Expected a local test API');
assert.ok(mailDirectory && isAbsolute(mailDirectory), 'AUTH_MAIL_DIRECTORY must be absolute');

async function call(method, path, { cookie, body } = {}) {
  const headers = { Origin: origin };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path, api), {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  return { status: response.status, body: text && method !== 'HEAD' ? JSON.parse(text) : undefined, headers: response.headers };
}

async function verificationToken(email) {
  const deadline = Date.now() + 5000;
  do {
    const files = await readdir(mailDirectory).catch((error) => (error.code === 'ENOENT' ? [] : Promise.reject(error)));
    for (const file of files.filter((name) => name.endsWith('.json'))) {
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
  assert.fail('Verification message was not delivered to the local mail directory');
}

async function createOwner() {
  const email = 'frozen-' + randomUUID() + '@example.com';
  const password = randomUUID() + '-Aa!';
  assert.equal((await call('POST', '/v1/auth/register', { body: { email } })).status, 202);
  const token = await verificationToken(email);
  assert.equal((await call('POST', '/v1/auth/verify-email', { body: { token, password } })).status, 204);
  const session = await call('POST', '/v1/auth/sessions', { body: { email, password } });
  assert.equal(session.status, 201);
  const cookie = session.headers.getSetCookie().find((value) => value.startsWith('smpl_session=')).split(';', 1)[0];
  const company = await call('POST', '/v1/companies', { cookie, body: { legalName: 'Frozen Routes Check', businessType: 'TOO' } });
  assert.equal(company.status, 201);
  return { cookie, companyId: company.body.id };
}

const { cookie, companyId } = await createOwner();
const orderId = randomUUID();
const company = '/v1/companies/' + companyId;
const frozen = [
  ['GET', company + '/subscription'],
  ['GET', company + '/subscription/payments'],
  ['POST', '/v1/moderation/companies/' + companyId + '/subscription-payments'],
  ['GET', company + '/bank-details'],
  ['PUT', company + '/bank-details'],
  ['POST', company + '/orders/' + orderId + '/invoice'],
  ['GET', company + '/orders/' + orderId + '/invoice'],
  ['GET', '/v1/buyer/orders/' + orderId + '/invoice'],
  ['POST', company + '/orders/' + orderId + '/payment'],
  ['POST', company + '/orders/' + orderId + '/return/refund'],
  ['POST', company + '/orders/' + orderId + '/waybill'],
  ['GET', company + '/orders/' + orderId + '/waybill'],
  ['GET', '/v1/buyer/orders/' + orderId + '/waybill'],
  ['POST', company + '/storefront/publish'],
];
assert.equal(frozen.length, 14, 'Audit lists 13 paid and document routes and the storefront publication');
assert.equal(legacy.frozenPaidRouteCount, 14, 'The API freezes exactly 14 method and path pairs');

// Indistinguishable from a route that never existed.
const unknown = await call('GET', '/v1/route-that-does-not-exist');
assert.equal(unknown.status, 404);

for (const [method, path] of frozen) {
  const body = method === 'GET' ? undefined : {};
  for (const [variant, target] of [['plain', path], ['trailing slash', path + '/'], ['upper case', path.toUpperCase()]]) {
    for (const [who, session] of [['guest', undefined], ['owner', cookie]]) {
      const result = await call(method, target, { cookie: session, body });
      assert.equal(result.status, 404, `${method} ${variant} as ${who}: ${target}`);
      assert.deepEqual(Object.keys(result.body).sort(), Object.keys(unknown.body).sort(), `${method} ${target} body shape`);
      assert.equal(result.body.error, 'Not Found');
    }
  }
  if (method === 'GET') {
    assert.equal((await call('HEAD', path, { cookie })).status, 404, 'HEAD ' + path);
  }
}

// Unrelated routes keep working.
assert.equal((await call('GET', '/health/live')).status, 200, 'health');
assert.equal((await call('GET', company)).status, 401, 'company card still requires a session');
assert.equal((await call('GET', company, { cookie })).status, 200, 'owner still reads the company');
assert.equal((await call('GET', company + '/orders', { cookie })).status, 404, 'the order list belongs to the frozen marketplace (C8)');

console.log('Frozen routes passed: 14 paid, document and storefront routes answer 404 for guests and owners; other routes unchanged.');
