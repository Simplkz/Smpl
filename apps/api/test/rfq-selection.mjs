// C6 / TAP-027: selection of an offer and the contact exchange after it. Synthetic data only; local database only.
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
const port = Number(process.env.SMPL_RFQ_SELECTION_TEST_PORT ?? 3018);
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
    [`rfq-selection-${label}-${runId}@example.test`],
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
  title: 'Кабель для подстанции',
  categoryCode: 'cables',
  neededBy: aktobeDate(14),
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
  items: [{ name: 'Кабель АВБбШв 4x95', qty: '50', unit: 'm' }],
  ...changes,
});
const offerForm = (price) => ({
  deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 3, vatIncluded: true,
  validUntil: new Date(Date.now() + 10 * day).toISOString(),
  items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: String(price) }],
});
const contactOf = (n) => ({ personName: `Менеджер ${n}`, phone: `+7 700 000 00 0${n}`, email: `manager${n}-${runId}@example.test` });

await owner.connect();
await app.connect();
const api = await startApi();
try {
  const buyer = await user('buyer');
  const colleague = await user('colleague');
  const buyerCompany = await company(buyer, 'Подстанция покупатель');
  await approve(buyerCompany);
  await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')", [buyerCompany, colleague.id]);
    await owner.query("INSERT INTO service_roles (company_id, user_id, service, role) VALUES ($1, $2, 'rfq', 'member')", [buyerCompany, colleague.id]);
  const suppliers = {};
  for (const [index, name] of ['a', 'b', 'c', 'd'].entries()) {
    const who = await user(`supplier-${name}`);
    const id = await company(who, `Кабельный поставщик ${name.toUpperCase()}`, { isBuyer: false, isSupplier: true });
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/supplier-profile`, { categories: ['cables'] })).status, 200);
    if (name !== 'd') assert.equal((await call(who, 'PUT', `/v1/companies/${id}/contact`, contactOf(index + 1))).status, 200);
    suppliers[name] = { who, id };
  }
  const { a, b, c, d } = suppliers;
  const requests = `/v1/companies/${buyerCompany}/requests`;
  const open = async (changes) => {
    const made = await call(buyer, 'POST', requests, requestForm(changes));
    return (await call(buyer, 'POST', `${requests}/${made.body.id}/publish`)).body.id;
  };
  const request = await open();
  const other = await open({ title: 'Кабель, который не понадобился' });
  const offerPath = (s, r = request) => `/v1/companies/${s.id}/feed/${r}/offer`;
  const send = async (s, price, r = request, requestRevision = 1) => {
    const response = await call(s.who, 'PUT', offerPath(s, r), { ...offerForm(price), requestRevision });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.id;
  };

  await check('the owner sets the company contact; members read it; the phone is normalised', async () => {
    const path = `/v1/companies/${buyerCompany}/contact`;
    assert.deepEqual((await call(buyer, 'GET', path)).body, { contact: null });
    assert.equal((await call(buyer, 'PUT', path, { ...contactOf(9), phone: '12345' })).body.field, 'phone');
    assert.equal((await call(buyer, 'PUT', path, { ...contactOf(9), email: 'not-an-email' })).body.field, 'email');
    assert.equal((await call(buyer, 'PUT', path, { ...contactOf(9), personName: 'Я' })).body.field, 'personName');
    assert.equal((await call(buyer, 'PUT', path, { ...contactOf(9), extra: 1 })).body.field, 'extra');
    assert.equal((await call(colleague, 'PUT', path, contactOf(9))).status, 403, 'only the owner');
    assert.equal((await call(a.who, 'GET', path)).status, 404, 'not another company');
    assert.equal((await call(null, 'GET', path)).status, 401);
  });

  await check('an offer needs the supplier contact', async () => {
    const response = await call(d.who, 'PUT', offerPath(d), offerForm(1000));
    assert.deepEqual([response.status, response.body.field, response.body.reason], [400, 'contact', 'contact_missing']);
  });

  const offerA1 = await send(a, 1000);
  const offerB = await send(b, 900);
  const offerC = await send(c, 800);
  const otherA = await send(a, 1000, other);

  await check('before a selection nobody sees the other side', async () => {
    assert.equal((await call(buyer, 'GET', `${requests}/${request}/selection`)).status, 404);
    assert.equal((await call(a.who, 'GET', `${offerPath(a)}/contacts`)).status, 404);
    const offers = JSON.stringify((await call(buyer, 'GET', `${requests}/${request}/offers`)).body);
    assert.ok(!offers.includes('Кабельный поставщик') && !offers.includes('manager') && !offers.includes(a.id));
    assert.equal(JSON.parse(offers).items[0].outcome, null);
  });

  await check('only an active, valid offer for the current request version can be selected', async () => {
    const select = (offerId) => call(buyer, 'POST', `${requests}/${request}/selection`, { offerId, consent: true });
    const noContact = await select(offerA1);
    assert.deepEqual([noContact.status, noContact.body.field, noContact.body.reason], [400, 'contact', 'contact_missing']);
    const saved = await call(buyer, 'PUT', `/v1/companies/${buyerCompany}/contact`, { ...contactOf(9), phone: '8 (701) 111-22-33', email: ` Buyer-${runId}@Example.TEST ` });
    assert.deepEqual([saved.body.contact.phone, saved.body.contact.email], ['+77011112233', `buyer-${runId}@example.test`]);
    assert.equal((await call(colleague, 'GET', `/v1/companies/${buyerCompany}/contact`)).body.contact.phone, '+77011112233');
    assert.equal((await call(c.who, 'POST', `${offerPath(c)}/withdraw`)).status, 200);
    const noConsent = await call(buyer, 'POST', `${requests}/${request}/selection`, { offerId: offerA1 });
    assert.deepEqual([noConsent.status, noConsent.body.field], [400, 'consent'], 'explicit consent to share the contact');
    assert.equal((await select(offerC)).status, 404, 'a withdrawn offer');
    assert.equal((await select(otherA)).status, 404, 'an offer on another request');
    assert.equal((await select(randomUUID())).status, 404);
    assert.equal((await select('nope')).body.field, 'offerId');
    assert.equal((await call(colleague, 'POST', `/v1/companies/${a.id}/requests/${request}/selection`, { offerId: offerA1 })).status, 404);
    const revised = await call(buyer, 'POST', `${requests}/${request}/revisions`, requestForm({ description: 'Нужна бухта целиком' }));
    assert.equal(revised.status, 200);
    assert.equal((await select(offerA1)).status, 409, 'an offer for an earlier request version');
    await send(a, 950, request, 2);
    await send(b, 900, request, 2);
    await owner.query("UPDATE offers SET valid_until = now() - interval '1 minute' WHERE id = $1", [offerB]);
    assert.equal((await select(offerB)).status, 409, 'an expired offer');
  });

  let selection;
  await check('the buyer selects; the request closes with "supplier selected"; the buyer sees the supplier contact', async () => {
    const response = await call(buyer, 'POST', `${requests}/${request}/selection`, { offerId: offerA1, consent: true });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    selection = response.body;
    assert.ok(selection.buyerConsentAt);
    assert.equal(selection.purchaseOutcome, null);
    assert.deepEqual([selection.offerId, selection.offerVersion, selection.totalMinor, selection.supplierNo], [offerA1, 2, '47500', 1]);
    assert.equal(selection.supplier.legalName, `Кабельный поставщик A ${runId}`);
    assert.deepEqual(selection.supplier.contact.phone, '+77000000001');
    assert.equal(selection.supplier.contact.email, `manager1-${runId}@example.test`);
    const request1 = (await call(buyer, 'GET', `${requests}/${request}`)).body;
    assert.deepEqual([request1.status, request1.closeReason], ['closed', 'supplier_selected']);
    assert.deepEqual((await call(colleague, 'GET', `${requests}/${request}/selection`)).body, selection, 'members read it');
    assert.equal((await call(buyer, 'POST', `${requests}/${request}/selection`, { offerId: offerA1, consent: true })).status, 409, 'final');
  });

  await check('the selected supplier sees the buyer contact; the others see only "another supplier selected"', async () => {
    const own = await call(a.who, 'GET', offerPath(a));
    assert.equal(own.body.outcome, 'selected');
    const contacts = await call(a.who, 'GET', `${offerPath(a)}/contacts`);
    assert.equal(contacts.status, 200);
    assert.equal(contacts.body.buyer.legalName, `Подстанция покупатель ${runId}`);
    assert.deepEqual([contacts.body.buyer.contact.personName, contacts.body.buyer.contact.phone], ['Менеджер 9', '+77011112233']);
    assert.equal(contacts.body.totalMinor, '47500');
    for (const s of [b, c]) {
      const view = await call(s.who, 'GET', offerPath(s));
      assert.equal(view.body.outcome, 'other_selected');
      const text = JSON.stringify(view.body);
      assert.ok(!text.includes('Подстанция') && !text.includes('buyer-') && !text.includes(a.id) && !text.includes('Кабельный'), 'neutral, no details');
      assert.equal((await call(s.who, 'GET', `${offerPath(s)}/contacts`)).status, 404);
    }
    const list = (await call(b.who, 'GET', `/v1/companies/${b.id}/offers`)).body.items;
    assert.equal(list.find((x) => x.requestId === request).outcome, 'other_selected');
    // A request closed without a selection: the outcome says so, and nobody gets contacts.
    assert.equal((await call(buyer, 'POST', `${requests}/${other}/close`, { reason: 'no_suitable_offers' })).status, 200);
    assert.equal((await call(a.who, 'GET', offerPath(a, other))).body.outcome, 'request_closed');
    assert.equal((await call(a.who, 'GET', `${offerPath(a, other)}/contacts`)).status, 404);
    assert.equal((await call(buyer, 'GET', `${requests}/${other}/selection`)).status, 404);
  });

  await check('every read of a contact is logged; the buyer may mark the purchase outcome', async () => {
    const { rows } = await owner.query(
      'SELECT viewer_company_id, viewer_user_id, disclosed_company_id FROM contact_disclosures WHERE request_id = $1 ORDER BY id', [request]);
    assert.deepEqual(rows.map((r) => [r.viewer_company_id, r.viewer_user_id, r.disclosed_company_id]), [
      [buyerCompany, buyer.id, a.id], [buyerCompany, colleague.id, a.id], [a.id, a.who.id, buyerCompany]]);
    const path = `${requests}/${request}/selection/outcome`;
    assert.equal((await call(buyer, 'POST', path, { outcome: 'maybe' })).body.field, 'outcome');
    assert.equal((await call(a.who, 'POST', `/v1/companies/${a.id}/requests/${request}/selection/outcome`, { outcome: 'purchased' })).status, 409,
      'a supplier-only company is not a buyer');
    const marked = await call(buyer, 'POST', path, { outcome: 'purchased' });
    assert.deepEqual([marked.status, marked.body.purchaseOutcome], [200, 'purchased']);
    assert.equal((await call(buyer, 'POST', path, { outcome: 'not_purchased' })).body.purchaseOutcome, 'not_purchased', 'can be corrected');
    assert.equal((await call(buyer, 'POST', `${requests}/${other}/selection/outcome`, { outcome: 'purchased' })).status, 404);
    await assert.rejects(owner.query('UPDATE contact_disclosures SET viewer_user_id = viewer_user_id'), (e) => e.code === 'SM147');
  });

  await check('contacts and selections are closed in the database itself; a selection cannot be changed', async () => {
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [b.who.id, b.id]);
      const { rows } = await app.query('SELECT company_id FROM company_rfq_contacts');
      assert.deepEqual(rows.map((r) => r.company_id), [b.id], 'only the own contact');
      const denied = async (sql, params) => {
        await app.query('SAVEPOINT probe');
        await assert.rejects(app.query(sql, params), /permission denied/);
        await app.query('ROLLBACK TO SAVEPOINT probe');
      };
      await denied('SELECT * FROM request_selections');
      await denied('SELECT * FROM contact_disclosures');
      await denied('SELECT public.rfq_company_card($1)', [buyerCompany]);
      await denied("UPDATE company_rfq_contacts SET phone = '+77000000000'");
    } finally {
      await app.query('ROLLBACK');
    }
    await assert.rejects(owner.query('UPDATE request_selections SET offer_version = 1 WHERE request_id = $1', [request]), (e) => e.code === 'SM147');
    await assert.rejects(owner.query('DELETE FROM request_selections WHERE request_id = $1', [request]), (e) => e.code === 'SM147');
  });

  console.log(`RFQ selection checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
