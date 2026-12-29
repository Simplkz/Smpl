// C4 / TAP-027: supplier offers. Synthetic data only; local database only.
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
const port = Number(process.env.SMPL_RFQ_OFFERS_TEST_PORT ?? 3016);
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

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  const { rows: [{ id }] } = await owner.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`rfq-offers-${label}-${runId}@example.test`],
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
const due = new Date(Date.now() + 3 * day).toISOString();
const requestForm = (changes = {}) => ({
  title: 'Кабель и перчатки для цеха',
  categoryCode: 'cables',
  neededBy: aktobeDate(14),
  offersDueAt: due,
  items: [
    { name: 'Кабель ВВГнг-LS 3x2,5', qty: '300', unit: 'm', analogsAllowed: false },
    { name: 'Перчатки диэлектрические', qty: '10', unit: 'pcs' },
  ],
  ...changes,
});
const offerForm = (changes = {}) => ({
  deliveryMode: 'delivery',
  deliveryCostMinor: '500000',
  leadDays: 5,
  vatIncluded: true,
  validUntil: new Date(Date.now() + 10 * day).toISOString(),
  comment: 'Кабель со склада в Актобе',
  items: [
    { lineNo: 1, availability: 'in_stock', unitPriceMinor: '123456' },
    { lineNo: 2, availability: 'to_order', unitPriceMinor: '250000', analog: true, analogNote: 'Перчатки другого производителя, класс 1' },
  ],
  ...changes,
});

await owner.connect();
await app.connect();
const api = await startApi();
try {
  const buyer = await user('buyer');
  const supplierA = await user('supplier-a');
  const supplierB = await user('supplier-b');
  const supplierC = await user('supplier-c');
  const buyerCompany = await company(buyer, 'Завод покупатель', { isSupplier: true });
  await approve(buyerCompany);
  const companyA = await company(supplierA, 'Электро А', { isBuyer: false, isSupplier: true });
  const companyB = await company(supplierB, 'Электро Б', { isBuyer: false, isSupplier: true });
  const companyC = await company(supplierC, 'Инструмент В', { isBuyer: false, isSupplier: true });
  await approve(companyB);
  for (const [who, id, categories] of [[supplierA, companyA, ['electrical']], [supplierB, companyB, ['cables']],
    [supplierC, companyC, ['tools']], [buyer, buyerCompany, ['cables']]]) {
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/supplier-profile`, { categories })).status, 200);
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/contact`, { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' })).status, 200);
  }
  const requests = `/v1/companies/${buyerCompany}/requests`;
  async function openRequest(changes) {
    const made = await call(buyer, 'POST', requests, requestForm(changes));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const opened = await call(buyer, 'POST', `${requests}/${made.body.id}/publish`);
    assert.equal(opened.body.status, 'open');
    return opened.body.id;
  }
  // Strict: VAT invoice, delivery to the buyer, no partial offers. Open: the defaults (partial allowed, any delivery).
  const strict = await openRequest({ vatRequired: true, deliveryMode: 'to_buyer', partialAllowed: false });
  const loose = await openRequest({ title: 'Кабель, можно частично' });
  const offerPath = (companyId, request) => `/v1/companies/${companyId}/feed/${request}/offer`;
  let first;

  await check('the server computes line totals, the items total and the total in tiyn', async () => {
    const sent = await call(supplierA, 'PUT', offerPath(companyA, strict), offerForm({
      items: [
        { lineNo: 1, availability: 'in_stock', unitPriceMinor: '123456' },
        { lineNo: 2, availability: 'to_order', unitPriceMinor: '250000', qty: '12', analog: true, analogNote: 'Другой производитель, класс 1' },
      ],
    }));
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    first = sent.body;
    assert.equal(first.status, 'active');
    assert.equal(first.version, 1);
    assert.equal(first.currency, 'KZT');
    assert.deepEqual(first.items.map((x) => [x.lineNo, x.qty, x.lineTotalMinor]), [[1, '300', '37036800'], [2, '12', '3000000']]);
    assert.equal(first.itemsTotalMinor, '40036800');
    assert.equal(first.totalMinor, '40536800');
    // Fractional quantities round to a whole tiyn on the server.
    const rounded = await call(supplierA, 'PUT', offerPath(companyA, loose), offerForm({
      deliveryMode: 'pickup', deliveryCostMinor: null, vatIncluded: false, comment: null,
      items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '999', qty: '2.55' }, { lineNo: 2, availability: 'unavailable' }],
    }));
    assert.equal(rounded.status, 200, JSON.stringify(rounded.body));
    assert.deepEqual(rounded.body.items.map((x) => x.lineTotalMinor), ['2547', '0']);
    assert.equal(rounded.body.totalMinor, '2547');
    // Amounts from the client are not accepted at all.
    assert.equal((await call(supplierA, 'PUT', offerPath(companyA, strict), { ...offerForm(), totalMinor: '1' })).body.field, 'totalMinor');
  });

  await check('every field is checked against the request', async () => {
    const field = async (changes) => {
      const response = await call(supplierB, 'PUT', offerPath(companyB, strict), offerForm(changes));
      assert.equal(response.status, 400, JSON.stringify(response.body));
      return [response.body.field, response.body.reason];
    };
    assert.deepEqual(await field({ vatIncluded: false }), ['vatIncluded', undefined]);
    assert.deepEqual(await field({ deliveryMode: 'pickup', deliveryCostMinor: null }), ['deliveryMode', undefined]);
    assert.deepEqual(await field({ validUntil: new Date(Date.now() + day).toISOString() }), ['validUntil', undefined]);
    assert.deepEqual(await field({ validUntil: new Date(Date.now() + 100 * day).toISOString() }), ['validUntil', undefined]);
    assert.deepEqual(await field({ leadDays: 400 }), ['leadDays', undefined]);
    assert.deepEqual(await field({ comment: 'Звоните +7 701 123 45 67' }), ['comment', 'contacts']);
    assert.deepEqual(await field({ items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '100' }] }), ['items', undefined]);
    assert.deepEqual(await field({ items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '100' }, { lineNo: 1, availability: 'in_stock', unitPriceMinor: '100' }] }), ['items.1', undefined]);
    assert.deepEqual(await field({ items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '100', analog: true, analogNote: 'Аналог' }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '100' }] }), ['items.1.analog', 'analogs_not_allowed']);
    assert.deepEqual(await field({ items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '100' }, { lineNo: 2, availability: 'unavailable' }] }), ['items.2.availability', 'partial_not_allowed']);
    assert.deepEqual(await field({ items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '100', qty: '200' }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '100' }] }), ['items.1.qty', 'partial_not_allowed']);
    assert.deepEqual(await field({ items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '100' }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '100', qty: '10.5' }] }), ['items.2.qty', undefined]);
    assert.deepEqual(await field({ items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '0' }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '100' }] }), ['items.1.unitPriceMinor', undefined]);
    assert.deepEqual(await field({ items: [{ lineNo: 1, availability: 'soon', unitPriceMinor: '100' }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '100' }] }), ['items.1.availability', undefined]);
    const empty = await call(supplierA, 'PUT', offerPath(companyA, loose), offerForm({ deliveryMode: 'pickup', deliveryCostMinor: null,
      items: [{ lineNo: 1, availability: 'unavailable' }, { lineNo: 2, availability: 'unavailable' }] }));
    assert.equal(empty.body.field, 'items', 'an offer prices at least one line');
    assert.equal((await call(supplierA, 'PUT', offerPath(companyA, loose), offerForm({ deliveryMode: 'pickup', deliveryCostMinor: '100' }))).body.field, 'deliveryCostMinor');
  });

  await check('a change is a new version; old versions stay exactly as they were', async () => {
    const second = await call(supplierA, 'PUT', offerPath(companyA, strict), offerForm({ leadDays: 3 }));
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.version, 2);
    assert.equal(second.body.id, first.id);
    assert.equal(second.body.totalMinor, '40036800', 'line 2 back at the requested 10 pcs');
    const read = await call(supplierA, 'GET', offerPath(companyA, strict));
    assert.deepEqual(read.body.versions.map((v) => [v.version, v.totalMinor]), [[1, '40536800'], [2, '40036800']]);
    const { rows: [v1] } = await owner.query('SELECT lead_days, total_minor::text AS total FROM offer_versions WHERE offer_id = $1 AND version_no = 1', [first.id]);
    assert.deepEqual(v1, { lead_days: 5, total: '40536800' });
    // Not even the owner role can change or remove a version or a line.
    await assert.rejects(owner.query('UPDATE offer_versions SET lead_days = 1 WHERE offer_id = $1', [first.id]), (e) => e.code === 'SM147');
    await assert.rejects(owner.query('DELETE FROM offer_items WHERE offer_id = $1', [first.id]), (e) => e.code === 'SM147');
  });

  await check('supplier A never sees the offer of supplier B', async () => {
    const b = await call(supplierB, 'PUT', offerPath(companyB, strict), offerForm({ deliveryCostMinor: '0', comment: 'Предложение Б' }));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    const mine = await call(supplierA, 'GET', offerPath(companyA, strict));
    assert.equal(mine.body.id, first.id);
    assert.ok(!JSON.stringify(mine.body).includes(b.body.id) && !JSON.stringify(mine.body).includes('Предложение Б'));
    const list = await call(supplierA, 'GET', `/v1/companies/${companyA}/offers`);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.items.map((x) => x.id).sort(), [first.id, (await call(supplierA, 'GET', offerPath(companyA, loose))).body.id].sort());
    assert.ok(!JSON.stringify(list.body).includes(b.body.id));
    assert.equal((await call(supplierA, 'GET', offerPath(companyB, strict))).status, 404, 'not through the other company');
    assert.equal((await call(supplierA, 'GET', `/v1/companies/${companyB}/offers`)).status, 404);
    assert.equal((await call(supplierA, 'GET', `${requests}/${strict}/offers`)).status, 404, 'not through the buyer route');
    const feed = JSON.stringify((await call(supplierA, 'GET', `/v1/companies/${companyA}/feed/${strict}`)).body);
    assert.ok(!feed.includes(b.body.id) && !/"offers"|offerCount|totalMinor|Предложение/.test(feed), 'the feed says nothing about other offers');
    for (const [who, companyId, own] of [[supplierA, companyA, first.id], [supplierB, companyB, b.body.id]]) {
      await app.query('BEGIN');
      try {
        await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [who.id, companyId]);
        const { rows } = await app.query('SELECT id FROM offers WHERE request_id = $1', [strict]);
        assert.deepEqual(rows.map((r) => r.id), [own], 'direct reads show only the own offer');
        const other = own === first.id ? b.body.id : first.id;
        assert.equal((await app.query('SELECT 1 FROM offer_versions WHERE offer_id = $1', [other])).rowCount, 0);
        assert.equal((await app.query('SELECT 1 FROM offer_items WHERE offer_id = $1', [other])).rowCount, 0);
        await assert.rejects(app.query('SELECT public.rfq_offer_json(o, true) FROM offers o'), /permission denied/);
      } finally {
        await app.query('ROLLBACK');
      }
    }
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [supplierA.id, companyA]);
      await assert.rejects(app.query("UPDATE offers SET status = 'withdrawn' WHERE id = $1", [b.body.id]), /permission denied/);
    } finally {
      await app.query('ROLLBACK');
    }
  });

  await check('the buyer sees active offers numbered, without the supplier company', async () => {
    const seen = await call(buyer, 'GET', `${requests}/${strict}/offers`);
    assert.equal(seen.status, 200);
    assert.deepEqual(seen.body.items.map((x) => [x.supplierNo, x.supplierVerified, x.totalMinor]),
      [[1, false, '40036800'], [2, true, '39536800']]);
    assert.equal(seen.body.items[0].items.length, 2);
    const text = JSON.stringify(seen.body);
    for (const hidden of [companyA, companyB, supplierA.id, supplierB.id, 'Электро']) assert.ok(!text.includes(hidden), hidden);
    assert.equal((await call(supplierB, 'GET', `/v1/companies/${buyerCompany}/requests/${strict}/offers`)).status, 404);
  });

  await check('an offer can be withdrawn and submitted again; past its validity it is expired', async () => {
    const withdrawn = await call(supplierA, 'POST', `${offerPath(companyA, strict)}/withdraw`);
    assert.equal(withdrawn.status, 200);
    assert.equal(withdrawn.body.status, 'withdrawn');
    assert.equal((await call(supplierA, 'POST', `${offerPath(companyA, strict)}/withdraw`)).status, 409);
    assert.deepEqual((await call(buyer, 'GET', `${requests}/${strict}/offers`)).body.items.map((x) => x.supplierNo), [2]);
    const again = await call(supplierA, 'PUT', offerPath(companyA, strict), offerForm());
    assert.equal(again.body.status, 'active');
    assert.equal(again.body.version, 3);
    assert.equal(again.body.withdrawnAt, null);
    await owner.query("UPDATE offers SET valid_until = now() - interval '1 minute' WHERE id = $1", [first.id]);
    assert.equal((await call(supplierA, 'GET', offerPath(companyA, strict))).body.status, 'expired');
    assert.equal((await call(buyer, 'GET', `${requests}/${strict}/offers`)).body.items.find((x) => x.supplierNo === 1).status, 'expired');
  });

  await check('offers go only to visible open requests before the deadline', async () => {
    assert.equal((await call(supplierC, 'PUT', offerPath(companyC, strict), offerForm())).status, 404, 'not in its categories');
    assert.equal((await call(buyer, 'PUT', offerPath(buyerCompany, strict), offerForm())).status, 404, 'never on its own request');
    assert.equal((await call(supplierA, 'PUT', offerPath(companyA, randomUUID()), offerForm())).status, 404);
    assert.equal((await call(null, 'PUT', offerPath(companyA, strict), offerForm())).status, 401);
    // A revised request marks earlier offers as outdated.
    const revised = await call(buyer, 'POST', `${requests}/${strict}/revisions`, requestForm({ vatRequired: true, deliveryMode: 'to_buyer',
      partialAllowed: false, description: 'Добавили требование к упаковке' }));
    assert.equal(revised.status, 200, JSON.stringify(revised.body));
    const before = (await call(supplierB, 'GET', offerPath(companyB, strict))).body;
    assert.equal(before.outdated, true);
    for (const expected of [undefined, 1]) {
      const stale = await call(supplierB, 'PUT', offerPath(companyB, strict), offerForm({ requestRevision: expected }));
      assert.deepEqual([stale.status, stale.body.message], [409, 'REQUEST_REVISION_CHANGED']);
      assert.equal((await call(supplierB, 'GET', offerPath(companyB, strict))).body.version, before.version);
    }
    const fresh = await call(supplierB, 'PUT', offerPath(companyB, strict), offerForm({ requestRevision: 2 }));
    assert.equal(fresh.body.outdated, false);
    assert.equal(fresh.body.requestRevision, 2);
    await owner.query("UPDATE purchase_requests SET offers_due_at = now() - interval '1 minute' WHERE id = $1", [loose]);
    const late = await call(supplierA, 'PUT', offerPath(companyA, loose), offerForm({ deliveryMode: 'pickup', deliveryCostMinor: null }));
    assert.equal(late.status, 409, 'the deadline has passed');
    await call(buyer, 'POST', `${requests}/${strict}/close`, { reason: 'not_needed' });
    assert.equal((await call(supplierB, 'PUT', offerPath(companyB, strict), offerForm())).status, 409, 'a closed request takes no offers');
    assert.equal((await call(supplierB, 'POST', `${offerPath(companyB, strict)}/withdraw`)).status, 409);
    assert.equal((await call(supplierB, 'GET', offerPath(companyB, strict))).status, 200, 'the supplier still reads its own offer');
  });

  await check('TAP-172: the last own price for the same goods is shown; other goods, other suppliers and withdrawn offers are not', async () => {
    const own = async (who, id, request) => { const x = await call(who, 'GET', `/v1/companies/${id}/feed/${request}/earlier-answers`); return x.status === 200 ? x.body.items : x.status; };
    const goods = (extra = {}) => ({ name: 'Провод ПВ-3 1х6,0', specs: 'медный', qty: '100', unit: 'm', ...extra });
    const older = await openRequest({ title: 'Провод, первая', items: [goods(), goods({ name: 'Наконечник', specs: undefined, unit: 'pcs' })] });
    const newer = await openRequest({ title: 'Провод, вторая', items: [goods(), goods({ name: 'Зажим', specs: undefined, unit: 'pcs' })] });
    const now = await openRequest({ title: 'Провод, сейчас', items: [goods({ name: ' провод  ПВ-3 1 x 6.0 ' }), goods({ specs: 'алюминиевый' }), goods({ unit: 'pcs' }), goods({ name: 'НАКОНЕЧНИК', specs: undefined, unit: 'pcs' }), goods({ name: 'Зажим', specs: undefined, unit: 'pcs' })] });
    const lines = (...prices) => prices.map((unitPriceMinor, i) => ({ lineNo: i + 1, availability: 'in_stock', unitPriceMinor }));
    const send = async (who, id, request, items, extra = {}) => { const x = await call(who, 'PUT', offerPath(id, request), offerForm({ items, comment: null, ...extra })); assert.equal(x.status, 200, JSON.stringify(x.body)); };
    assert.deepEqual(await own(supplierA, companyA, now), []);
    await send(supplierA, companyA, older, lines('70000', '1500'));
    await send(supplierB, companyB, older, lines('11111', '22222'));
    // An equivalent is another product: its price is not the price of what was asked for.
    await send(supplierA, companyA, newer, [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '80000' }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '900', analog: true, analogNote: 'Другой зажим' }], { vatIncluded: false });
    const seen = await own(supplierA, companyA, now);
    assert.deepEqual(seen.map((x) => [x.lineNo, x.unitPriceMinor, x.vatIncluded, x.old]), [[1, '80000', false, false], [4, '1500', true, false]]);
    assert.deepEqual(Object.keys(seen[0]).sort(), ['at', 'lineNo', 'old', 'publicNo', 'unitPriceMinor', 'vatIncluded']);
    assert.equal((await call(supplierA, 'POST', `${offerPath(companyA, newer)}/withdraw`)).status, 200);
    assert.deepEqual((await own(supplierA, companyA, now)).map((x) => x.unitPriceMinor), ['70000', '1500']);
    assert.equal((await own(supplierA, companyA, older)).length, 0, 'the offer on the request itself is not a past price');
    assert.deepEqual((await own(supplierB, companyB, now)).map((x) => x.unitPriceMinor), ['11111', '22222']);
    // Rights: not in its feed, a made-up request, another company, no session, no direct way to the functions.
    assert.equal(await own(supplierC, companyC, now), 404);
    assert.equal(await own(supplierA, companyA, randomUUID()), 404);
    assert.ok([403, 404].includes(await own(supplierB, companyA, now)));
    assert.equal(await own(null, companyA, now), 401);
    await assert.rejects(app.query("SELECT public.own_goods_key('a', 'b', 'c', 'd')"), /permission denied/);
    await assert.rejects(app.query('SELECT public.rfq_own_prices($1)', [now]));
    const { readFile } = await import('node:fs/promises');
    await owner.query(await readFile('migrations/rollback/121_own_prices.down.sql', 'utf8'));
    assert.equal((await owner.query("SELECT 1 FROM pg_proc WHERE proname IN ('rfq_own_prices', 'own_goods_key')")).rowCount, 0);
    await owner.query(await readFile('migrations/121_own_prices.sql', 'utf8'));
    assert.equal((await own(supplierA, companyA, now)).length, 2);
  });

  console.log(`RFQ offer checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
