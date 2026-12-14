// Shared helpers for the end-to-end checks that run against a local API (reputation, questions).
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

export const api = new URL(process.env.SMPL_TEST_API_URL ?? 'http://127.0.0.1:3001');
export const origin = process.env.SMPL_TEST_ORIGIN ?? api.origin;
const mailDirectory = process.env.AUTH_MAIL_DIRECTORY;
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname), 'Expected a local test API');
assert.ok(mailDirectory && isAbsolute(mailDirectory), 'AUTH_MAIL_DIRECTORY must be absolute');
assert.ok(process.env.DATABASE_URL && process.env.MIGRATION_DATABASE_URL, 'Database URLs are required');

export async function request(method, path, expectedStatus, { body, cookie, headers = {} } = {}) {
  const sent = { Origin: origin, ...headers };
  if (body !== undefined) sent['Content-Type'] = 'application/json';
  if (cookie) sent.Cookie = cookie;
  const response = await fetch(new URL(path, api), {
    method, headers: sent, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000),
  });
  const payload = await response.text();
  assert.equal(response.status, expectedStatus, method + ' ' + path + ' status: ' + payload.slice(0, 300));
  const isJson = response.headers.get('content-type')?.includes('json');
  return { headers: response.headers, body: payload.length && isJson ? JSON.parse(payload) : payload };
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
  assert.fail('Verification message was not delivered');
}

export async function createAccount(label) {
  const email = label + '-' + randomUUID() + '@example.com';
  const password = randomUUID() + '-Aa!';
  await request('POST', '/v1/auth/register', 202, { body: { email } });
  await request('POST', '/v1/auth/verify-email', 204, { body: { token: await verificationToken(email), password } });
  const session = await request('POST', '/v1/auth/sessions', 201, { body: { email, password } });
  const cookie = session.headers.getSetCookie().find((value) => value.startsWith('smpl_session=')).split(';', 1)[0];
  return { cookie, userId: session.body.user.id, email, password };
}

function authenticatorCode(secret) {
  const binary = [...secret].map((character) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(character)
    .toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(binary.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(counter).digest();
  return String((hash.readUInt32BE(hash.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export async function enableModerator(fixture, moderator) {
  const enrollment = randomBytes(32).toString('base64url');
  await fixture.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [moderator.userId]);
  await fixture.query(`INSERT INTO moderator_factors (user_id, enrollment_hash, enrollment_until)
    VALUES ($1, $2, now() + interval '30 minutes')`, [moderator.userId, createHash('sha256').update(enrollment).digest()]);
  const { body: { secret } } = await request('POST', '/v1/auth/moderator-factor/setup', 200,
    { cookie: moderator.cookie, body: { code: enrollment } });
  const verified = await request('POST', '/v1/auth/moderator-factor/verify', 200,
    { cookie: moderator.cookie, body: { code: authenticatorCode(secret) } });
  moderator.cookie = verified.headers.getSetCookie()[0].split(';', 1)[0];
}

export function testIban(bban) {
  const digits = [...(bban + 'KZ00')].map((char) => /[0-9]/.test(char) ? char : String(char.charCodeAt(0) - 55)).join('');
  return 'KZ' + String(98n - BigInt(digits) % 97n).padStart(2, '0') + bban;
}

export async function connect() {
  const fixture = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const runtime = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await fixture.connect();
  await runtime.connect();
  return { fixture, runtime };
}

// An approved company with a published storefront and products; returns their public references.
export async function publishedSeller(fixture, seller, moderator, skus) {
  const options = { cookie: seller.cookie };
  const { body: company } = await request('POST', '/v1/companies', 201, {
    ...options, body: { legalName: 'Test Seller ' + randomUUID(), businessType: 'TOO' },
  });
  const path = '/v1/companies/' + company.id;
  await request('POST', path + '/verification', 201, { ...options, body: {} });
  await request('PATCH', '/v1/moderation/company-verifications/' + company.id, 200, {
    cookie: moderator.cookie, body: { decision: 'approved' },
  });
  await request('POST', path + '/storefront/publish', 201, { ...options, body: {} });
  const products = [];
  for (const sku of skus) {
    const { body: product } = await request('POST', path + '/products', 201, {
      ...options, body: { sku, name: 'Товар ' + sku, priceMinor: '150000', stock: 100 },
    });
    const { rows: [{ public_ref: ref }] } = await fixture.query('SELECT public_ref FROM products WHERE id = $1', [product.id]);
    products.push({ id: product.id, ref });
  }
  return { company, path, products };
}
