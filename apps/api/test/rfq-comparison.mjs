// C5 / TAP-027: the buyer's comparison of offers. Synthetic data only; local database only.
// Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_RFQ_COMPARISON_TEST_PORT ?? 3017);
const origin = `http://127.0.0.1:${port}`;
// Letters only: a run id of digits (12345678) reads as a phone number and the contact filter refuses the text.
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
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

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  const { rows: [{ id }] } = await owner.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`rfq-comparison-${label}-${runId}@example.test`],
  );
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  return { id, cookie: `smpl_session=${token}` };
}

async function call(who, method, path, body) {
  if (body === undefined && method !== 'GET') body = {};
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

async function company(who, name, extra = {}) {
  const response = await call(who, 'POST', '/v1/companies', { legalName: `${name} ${runId}`, businessType: 'TOO', ...extra });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.id;
}

async function approve(companyId) {
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [companyId]);
  await owner.query('COMMIT');
}

const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const requestForm = (changes = {}) => ({
  title: 'Кабель и наконечники',
  categoryCode: 'cables',
  neededBy: aktobeDate(14),
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
  items: [
    { name: 'Кабель ВВГнг-LS 3x2,5', qty: '10', unit: 'm', analogsAllowed: false },
    { name: 'Наконечник медный', qty: '4', unit: 'pcs' },
  ],
  ...changes,
});
const offer = (line1, line2, changes = {}) => ({
  deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 5, vatIncluded: true,
  validUntil: new Date(Date.now() + 10 * day).toISOString(), items: [{ lineNo: 1, ...line1 }, { lineNo: 2, ...line2 }], ...changes,
});
const priced = (price, extra = {}) => ({ availability: 'in_stock', unitPriceMinor: String(price), ...extra });

await owner.connect();
const api = await startApi();
try {
  const buyer = await user('buyer');
  const buyerCompany = await company(buyer, 'Завод покупатель');
  await approve(buyerCompany);
  const suppliers = {};
  for (const name of ['D', 'E', 'A', 'B', 'C']) {
    const who = await user(`supplier-${name.toLowerCase()}`);
    const id = await company(who, `Поставщик ${name}`, { isBuyer: false, isSupplier: true });
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/supplier-profile`, { categories: ['cables'] })).status, 200);
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/contact`, { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' })).status, 200);
    suppliers[name] = { who, id };
  }
  await approve(suppliers.A.id);
  const requests = `/v1/companies/${buyerCompany}/requests`;
  const made = await call(buyer, 'POST', requests, requestForm());
  const request = (await call(buyer, 'POST', `${requests}/${made.body.id}/publish`)).body.id;
  const empty = await call(buyer, 'POST', requests, requestForm({ title: 'Заявка без предложений' }));
  const emptyId = (await call(buyer, 'POST', `${requests}/${empty.body.id}/publish`)).body.id;
  let requestRevision = 1;
  const send = async (name, form) => {
    const { who, id } = suppliers[name];
    const response = await call(who, 'PUT', `/v1/companies/${id}/feed/${request}/offer`, { ...form, requestRevision });
    assert.equal(response.status, 200, `${name}: ${JSON.stringify(response.body)}`);
    return response.body;
  };
  // Numbering follows the first offer: D=1, E=2, A=3, B=4, C=5.
  await send('D', offer(priced(100), priced(100), { leadDays: 1 }));
  await send('E', offer(priced(100), priced(100)));
  const revised = await call(buyer, 'POST', `${requests}/${request}/revisions`, requestForm({ description: 'Уточнили марку кабеля' }));
  assert.equal(revised.status, 200, JSON.stringify(revised.body));
  requestRevision = 2;
  await send('E', offer(priced(100), priced(100)));
  assert.equal((await call(suppliers.E.who, 'POST', `/v1/companies/${suppliers.E.id}/feed/${request}/offer/withdraw`)).status, 200);
  await send('A', offer(priced(1000), priced(500), { deliveryCostMinor: '10000' }));
  await send('B', offer(priced(900), priced(400, { analog: true, analogNote: 'Наконечник другого завода' }),
    { deliveryMode: 'pickup', deliveryCostMinor: null, leadDays: 2, vatIncluded: false }));
  await send('C', offer(priced(950, { qty: '8' }), { availability: 'unavailable' }, { leadDays: 7 }));
  const table = async () => {
    const response = await call(buyer, 'GET', `${requests}/${request}/comparison`);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body;
  };
  const cell = (data, line, no) => data.lines.find((l) => l.lineNo === line).offers.find((o) => o.supplierNo === no);
  const row = (data, no) => data.offers.find((o) => o.supplierNo === no);

  await check('the table lists the current lines and every active offer; withdrawn offers are left out', async () => {
    const data = await table();
    assert.equal(data.request.revision, 2);
    assert.equal(data.request.lineCount, 2);
    assert.deepEqual(data.lines.map((l) => [l.lineNo, l.qty, l.unit, l.analogsAllowed]), [[1, '10', 'm', false], [2, '4', 'pcs', true]]);
    assert.deepEqual(data.offers.map((o) => o.supplierNo), [1, 3, 4, 5], 'E (2) withdrew');
    assert.deepEqual(data.summary, { offers: 4, comparable: 3, complete: 2, outdated: 1, expired: 0,
      lowestCompleteTotalMinor: '10600', shortestLeadDays: 2 });
  });

  await check('the best unit price is marked per line, with analogs and short quantities flagged', async () => {
    const data = await table();
    const line1 = data.lines[0];
    assert.equal(line1.bestUnitPriceMinor, '900');
    assert.deepEqual(line1.offers.map((o) => [o.supplierNo, o.unitPriceMinor, o.lineTotalMinor, o.best, o.short]),
      [[3, '1000', '10000', false, false], [4, '900', '9000', true, false], [5, '950', '7600', false, true]]);
    const line2 = data.lines[1];
    assert.equal(line2.bestUnitPriceMinor, '400');
    assert.deepEqual([cell(data, 2, 4).best, cell(data, 2, 4).analog, cell(data, 2, 4).analogNote], [true, true, 'Наконечник другого завода']);
    assert.deepEqual([cell(data, 2, 5).availability, cell(data, 2, 5).unitPriceMinor, cell(data, 2, 5).best], ['unavailable', null, false]);
  });

  await check('totals include delivery; VAT, lead time, incomplete and outdated offers are marked', async () => {
    const data = await table();
    assert.deepEqual([row(data, 3).itemsTotalMinor, row(data, 3).deliveryCostMinor, row(data, 3).totalMinor, row(data, 3).vatIncluded],
      ['12000', '10000', '22000', true]);
    assert.deepEqual([row(data, 4).totalMinor, row(data, 4).deliveryMode, row(data, 4).vatIncluded, row(data, 4).leadDays],
      ['10600', 'pickup', false, 2]);
    assert.deepEqual([row(data, 5).complete, row(data, 5).offeredLines, row(data, 5).totalMinor], [false, 1, '7600']);
    assert.deepEqual([row(data, 1).outdated, row(data, 1).comparable, row(data, 1).complete, row(data, 1).requestRevision],
      [true, false, null, 1]);
    assert.ok(data.lines.every((l) => !l.offers.some((o) => o.supplierNo === 1)), 'an outdated offer is not placed in the line table');
    // Hints, not a choice: the lowest complete total and the shortest lead time; the cheaper incomplete offer is not marked.
    assert.deepEqual(data.offers.map((o) => [o.supplierNo, o.lowestTotal, o.fastest]),
      [[1, false, false], [3, false, false], [4, true, true], [5, false, false]]);
    assert.ok(!/winner|selected|recommend/i.test(JSON.stringify(data)), 'the system picks no winner');
  });

  await check('an expired offer stays visible but leaves the marks', async () => {
    await owner.query("UPDATE offers SET valid_until = now() - interval '1 minute' WHERE request_id = $1 AND supplier_company_id = $2",
      [request, suppliers.B.id]);
    const data = await table();
    assert.deepEqual([row(data, 4).status, row(data, 4).comparable, row(data, 4).lowestTotal, row(data, 4).fastest], ['expired', false, false, false]);
    assert.equal(cell(data, 1, 4).expired, true);
    assert.equal(cell(data, 1, 4).best, false);
    assert.equal(data.lines[0].bestUnitPriceMinor, '950');
    assert.equal(cell(data, 1, 5).best, true);
    assert.equal(data.lines[1].bestUnitPriceMinor, '500');
    assert.deepEqual([row(data, 3).lowestTotal, row(data, 3).fastest], [true, true]);
    assert.equal(data.summary.lowestCompleteTotalMinor, '22000');
  });

  await check('only the buyer reads the table, and it never names a supplier company', async () => {
    const text = JSON.stringify(await table());
    for (const { who, id } of Object.values(suppliers)) {
      assert.ok(!text.includes(id) && !text.includes(who.id));
    }
    assert.ok(!text.includes('Поставщик '), 'no supplier names');
    const a = suppliers.A;
    assert.equal((await call(a.who, 'GET', `${requests}/${request}/comparison`)).status, 404);
    assert.equal((await call(a.who, 'GET', `/v1/companies/${a.id}/requests/${request}/comparison`)).status, 409, 'a supplier-only company is not a buyer');
    assert.equal((await call(null, 'GET', `${requests}/${request}/comparison`)).status, 401);
    assert.equal((await call(buyer, 'GET', `${requests}/${randomUUID()}/comparison`)).status, 404);
    const none = (await call(buyer, 'GET', `${requests}/${emptyId}/comparison`)).body;
    assert.deepEqual([none.offers, none.lines.map((l) => [l.bestUnitPriceMinor, l.offers]), none.summary.offers],
      [[], [[null, []], [null, []]], 0]);
  });

  console.log(`RFQ comparison checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
}
