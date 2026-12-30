// C1 / TAP-027: RFQ organizations. Synthetic data only; local database only. Starts the built API itself.
// Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app) on a migrated database.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { referenceRows } from '../scripts/rfq-reference-sql.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_RFQ_TEST_PORT ?? 3013);
const origin = `http://127.0.0.1:${port}`;
// Letters only: a run id of digits (12345678) reads as a phone number and the contact filter refuses the text.
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
let passed = 0;

async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}

async function startApi() {
  const output = [];
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) assert.fail('API exited: ' + Buffer.concat(output).toString());
    if (await fetch(origin + '/health/ready').then((r) => r.ok, () => false)) return child;
    await delay(200);
  }
  child.kill();
  assert.fail('API did not become ready');
}

// A synthetic user with a session, made directly in the database (sign-up is covered by the smoke test).
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`rfq-${label}-${runId}@example.test`],
  );
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
    [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}

async function call(who, method, path, body) {
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined, headers: response.headers };
}

await owner.connect();
await app.connect();
const api = await startApi();
try {
  const reference = await referenceRows();

  await check('seeded categories and units match the mock-up catalogue', async () => {
    const { rows: categories } = await owner.query(
      'SELECT code, parent_code AS parent, kind, sort, name_ru, name_kk, name_en FROM rfq_categories ORDER BY sort, code');
    assert.deepEqual(categories.map((c) => ({ code: c.code, parent: c.parent, kind: c.kind, sort: c.sort, name: { ru: c.name_ru, kk: c.name_kk, en: c.name_en } })),
      [...reference.categories].sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code)),
      'run `node scripts/rfq-reference-sql.mjs` and add a migration for catalogue changes');
    const { rows: units } = await owner.query('SELECT code, scale, sort, name_ru, name_kk, name_en FROM rfq_units ORDER BY sort');
    assert.deepEqual(units.map((u) => ({ code: u.code, scale: u.scale, sort: u.sort, name: { ru: u.name_ru, kk: u.name_kk, en: u.name_en } })), reference.units);
  });

  await check('reference routes are public: all of Kazakhstan, every category, every unit', async () => {
    const cities = await call(null, 'GET', '/v1/cities');
    assert.equal(cities.status, 200);
    // TAP-087: Aktobe Region first, then the three cities outside regions, then the other regions.
    assert.deepEqual(cities.body.items[0], { code: 'aktobe', regionCode: 'aktobe_region', name: { ru: 'Актобе', kk: 'Ақтөбе', en: 'Aktobe' } });
    assert.deepEqual([cities.body.items.length, cities.body.regions.length, cities.body.regions[0].code], [90, 17, 'aktobe_region']);
    assert.deepEqual(cities.body.items.filter((c) => !c.regionCode).map((c) => c.code), ['astana', 'almaty', 'shymkent']);
    for (const region of cities.body.regions) assert.ok(cities.body.items.some((c) => c.regionCode === region.code), region.code);
    const mock = await import('../../tap-web/lib/cities.ts');
    assert.deepEqual(cities.body.items.map((c) => [c.code, c.name, c.regionCode]), mock.cities.map((c) => [c.code, c.name, c.region]), 'the mock-ups keep the same list');
    assert.match(cities.headers.get('cache-control'), /public/);
    const categories = await call(null, 'GET', '/v1/rfq/categories');
    assert.equal(categories.status, 200);
    // TAP-051: only the allowed ones are offered.
    const { rows: [{ open }] } = await owner.query('SELECT count(*)::int AS open FROM rfq_categories WHERE active');
    assert.equal(categories.body.items.length, open);
    assert.ok(open < reference.categories.length && !categories.body.items.some((c) => ['diesel', 'svc_guarding', 'svc_freight'].includes(c.code)));
    assert.ok(categories.body.items.some((c) => c.code === 'svc_office_cleaning' && c.kind === 'services'));
    assert.deepEqual((await call(null, 'GET', '/v1/units')).body.items.map((u) => u.code), reference.units.map((u) => u.code));
  });

  const buyer = await user('buyer');
  const supplier = await user('supplier');
  const stranger = await user('stranger');
  let buyerCompany;
  let supplierCompany;

  await check('a new company is a buyer in Aktobe by default; a supplier can say so', async () => {
    const created = await call(buyer, 'POST', '/v1/companies', { legalName: `Buyer ${runId}`, businessType: 'TOO' });
    assert.equal(created.status, 201);
    assert.equal(created.body.cityCode, 'aktobe');
    assert.equal(created.body.isBuyer, true);
    assert.equal(created.body.isSupplier, false);
    buyerCompany = created.body.id;
    const both = await call(supplier, 'POST', '/v1/companies',
      { legalName: `Supplier ${runId}`, businessType: 'IP', isBuyer: false, isSupplier: true, cityCode: 'aktobe' });
    assert.equal(both.status, 201);
    assert.equal(both.body.isSupplier, true);
    assert.equal(both.body.isBuyer, false);
    supplierCompany = both.body.id;
  });

  await check('only served cities and at least one role are accepted', async () => {
    for (const body of [
      { legalName: 'X', businessType: 'TOO', cityCode: 'aktobe_region' },
      { legalName: 'X', businessType: 'TOO', isBuyer: false, isSupplier: false },
      { legalName: 'X', businessType: 'TOO', isSupplier: 'yes' },
    ]) {
      assert.equal((await call(buyer, 'POST', '/v1/companies', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await call(buyer, 'PATCH', `/v1/companies/${buyerCompany}`, { cityCode: 'moscow' })).status, 400);
    const moved = await call(buyer, 'PATCH', `/v1/companies/${buyerCompany}`, { cityCode: 'astana' });
    assert.deepEqual([moved.status, moved.body.cityCode], [200, 'astana']);
    assert.equal((await call(buyer, 'PATCH', `/v1/companies/${buyerCompany}`, { cityCode: 'aktobe' })).body.cityCode, 'aktobe');
    assert.equal((await call(supplier, 'PATCH', `/v1/companies/${supplierCompany}`, { isSupplier: false })).status, 400,
      'a company that is only a supplier cannot drop its only role');
    const { rows: [row] } = await owner.query('SELECT city_code, is_supplier FROM companies WHERE id = $1', [supplierCompany]);
    assert.deepEqual(row, { city_code: 'aktobe', is_supplier: true });
  });

  await check('the owner fills the supplier profile and categories', async () => {
    const empty = await call(supplier, 'GET', `/v1/companies/${supplierCompany}/supplier-profile`);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body, { description: '', serviceArea: 'city', delivery: false, categories: [], brands: [], regions: [], updatedAt: null });
    const saved = await call(supplier, 'PUT', `/v1/companies/${supplierCompany}/supplier-profile`,
      { description: 'Кабель, автоматы, щиты в наличии на складе', serviceArea: 'region', delivery: true, categories: ['breakers', 'cables', 'svc_office_cleaning'] });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.categories, ['cables', 'breakers', 'svc_office_cleaning'], 'categories come back in catalogue order');
    assert.equal(saved.body.serviceArea, 'region');
    const changed = await call(supplier, 'PUT', `/v1/companies/${supplierCompany}/supplier-profile`,
      { description: '', categories: ['electrical'] });
    assert.equal(changed.status, 200);
    assert.deepEqual(changed.body.categories, ['electrical'], 'a whole section may be chosen; old categories are replaced');
    assert.equal(changed.body.serviceArea, 'city');
  });

  await check('the profile refuses contacts, unknown categories and too many categories', async () => {
    const path = `/v1/companies/${supplierCompany}/supplier-profile`;
    for (const [body, field] of [
      [{ description: 'Звоните +7 701 123 45 67', categories: ['cables'] }, 'description'],
      [{ description: 'Пишите sales@example.test', categories: ['cables'] }, 'description'],
      [{ categories: ['no_such_category'] }, 'categories'],
      [{ categories: [] }, 'categories'],
      [{ categories: ['cables', 'cables'] }, 'categories'],
      [{ categories: reference.categories.slice(0, 41).map((c) => c.code) }, 'categories'],
      [{ categories: ['cables'], serviceArea: 'kazakhstan' }, 'serviceArea'],
    ]) {
      const response = await call(supplier, 'PUT', path, body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.equal(response.body.field, field);
    }
    assert.equal((await call(supplier, 'PUT', path, { categories: ['cables'], phone: '1' })).status, 400);
  });

  await check('a buyer-only company has no supplier profile', async () => {
    assert.equal((await call(buyer, 'GET', `/v1/companies/${buyerCompany}/supplier-profile`)).status, 409);
    assert.equal((await call(buyer, 'PUT', `/v1/companies/${buyerCompany}/supplier-profile`, { categories: ['cables'] })).status, 409);
    const turned = await call(buyer, 'PATCH', `/v1/companies/${buyerCompany}`, { isSupplier: true });
    assert.equal(turned.status, 200);
    assert.equal(turned.body.isSupplier, true);
    assert.equal((await call(buyer, 'PUT', `/v1/companies/${buyerCompany}/supplier-profile`, { categories: ['tools'] })).status, 200);
  });

  await check('other users do not see or change the profile; members read but do not write', async () => {
    const path = `/v1/companies/${supplierCompany}/supplier-profile`;
    assert.equal((await call(stranger, 'GET', path)).status, 404);
    assert.equal((await call(stranger, 'PUT', path, { categories: ['tools'] })).status, 404);
    assert.equal((await call(null, 'GET', path)).status, 401);
    await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'viewer')", [supplierCompany, stranger.id]);
    await owner.query("INSERT INTO service_roles (company_id, user_id, service, role) VALUES ($1, $2, 'rfq', 'viewer')", [supplierCompany, stranger.id]);
    assert.equal((await call(stranger, 'GET', path)).status, 200);
    assert.equal((await call(stranger, 'PUT', path, { categories: ['tools'] })).status, 403);
    assert.deepEqual((await call(supplier, 'GET', path)).body.categories, ['electrical']);
  });

  await check('row-level security keeps supplier rows inside the company', async () => {
    // The database itself, not only the API: smpl_app in another company's context sees nothing and writes nothing.
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [buyer.id, supplierCompany]);
      assert.equal((await app.query('SELECT * FROM supplier_profiles')).rowCount, 0);
      assert.equal((await app.query('SELECT * FROM supplier_categories')).rowCount, 0);
      await assert.rejects(app.query("INSERT INTO supplier_categories (company_id, category_code) VALUES ($1, 'tools')", [supplierCompany]),
        /row-level security/);
    } finally {
      await app.query('ROLLBACK');
    }
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [buyer.id, buyerCompany]);
      const { rows } = await app.query('SELECT company_id FROM supplier_categories');
      assert.ok(rows.every((row) => row.company_id === buyerCompany));
      await assert.rejects(app.query('UPDATE cities SET served = true'), /permission denied/);
    } finally {
      await app.query('ROLLBACK');
    }
  });

  console.log(`RFQ organization checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
