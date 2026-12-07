import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const api = new URL(process.env.SMPL_TEST_API_URL ?? 'http://127.0.0.1:3001');
const origin = process.env.SMPL_TEST_ORIGIN ?? api.origin;
const mailDirectory = process.env.AUTH_MAIL_DIRECTORY;
const databaseUrl = process.env.DATABASE_URL;

assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname), 'Expected a local test API');
assert.ok(mailDirectory && isAbsolute(mailDirectory), 'AUTH_MAIL_DIRECTORY must be absolute');
assert.ok(databaseUrl, 'DATABASE_URL must point to the API runtime connection');

async function request(method, path, expectedStatus, { body, cookie, requestOrigin = origin } = {}) {
  const headers = { Origin: requestOrigin };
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

async function createAccount(label) {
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

  return { cookie, userId: profile.body.user.id };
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

await request('GET', '/health/live', 200);
await request('GET', '/health/ready', 200);
await request('GET', '/v1/companies', 401);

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

await request('DELETE', '/v1/auth/sessions/current', 204, { cookie: owner.cookie });
await request('GET', '/v1/auth/me', 401, { cookie: owner.cookie });
await request('GET', companyPath, 401, { cookie: owner.cookie });
await request('DELETE', '/v1/auth/sessions/current', 204, { cookie: stranger.cookie });

console.log('API smoke passed: identity, sessions, company membership, origin checks and PostgreSQL RLS');
