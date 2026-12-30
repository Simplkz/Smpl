// TAP-106: warranty and payment terms of an offer, refusals with a reason, the outcome from both sides. Synthetic data only; local database only.
// Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { undo126 } from './undo.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_DEALS_TEST_PORT ?? 3046);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
const fingerprint = (token) => createHash('sha256').update(token).digest();

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`deals-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [fingerprint(token), id]);
  return { id, cookie: `smpl_session=${token}` };
}
async function call(who, method, path, body) {
  if (body === undefined && method !== 'GET') body = {};
  const response = await fetch(origin + path, { method, signal: AbortSignal.timeout(8000),
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
const day = 86400_000;
async function company(label, sides, categories = ['cables']) {
  const who = await user(label);
  const made = await call(who, 'POST', '/v1/companies', { legalName: `Условия ${label} ${runId}`, businessType: 'TOO', ...sides });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id;
  const own = (method, path, body, by = who) => call(by, method, `/v1/companies/${id}/${path}`, body);
  assert.equal((await own('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' })).status, 200);
  if (sides.isBuyer) {
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]);
    await owner.query('COMMIT');
  }
  if (sides.isSupplier) assert.equal((await own('PUT', 'supplier-profile', { categories })).status, 200);
  return { who, id, name: `Условия ${label} ${runId}`, do: own };
}
async function colleague(of, role) {
  const who = await user(`${role}-${of.id.slice(0, 8)}`);
  await owner.query('INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, $3)', [of.id, who.id, role]);
  await owner.query("INSERT INTO service_roles (company_id, service, user_id, role) VALUES ($1, 'rfq', $2, $3) ON CONFLICT DO NOTHING", [of.id, who.id, role]);
  return who;
}

await owner.connect();
await app.connect();
const output = [];
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (chunk) => output.push(chunk));
api.stderr.on('data', (chunk) => output.push(chunk));
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(origin + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
  const buyer = await company('buyer', { isBuyer: true, isSupplier: false });
  const stranger = await company('stranger', { isBuyer: true, isSupplier: false });
  const first = await company('first', { isBuyer: false, isSupplier: true });
  const second = await company('second', { isBuyer: false, isSupplier: true });
  const form = () => ({ title: `Кабель с гарантией ${runId}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10),
    offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '100', unit: 'm' }] });
  const publish = async (extra = {}) => {
    const made = await buyer.do('POST', 'requests', { ...form(), ...extra });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal((await buyer.do('POST', `requests/${made.body.id}/publish`)).body.status, 'open');
    return made.body.id;
  };
  const offer = (from, request, extra = {}, requestRevision = 1) => from.do('PUT', `feed/${request}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true,
    validUntil: new Date(Date.now() + 10 * day).toISOString(), items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '1000' }], requestRevision, ...extra });
  const terms = (o) => [o.paymentTerms, o.prepayPercent, o.paymentDays, o.warrantyMonths];
  const main = await publish({ paymentTerms: 'postpay' });

  await check('switched off: new terms are refused, nothing can be declined or reported, an offer works as before', async () => {
    assert.equal((await call(buyer.who, 'GET', '/v1/companies')).body.deals, false);
    const refused = await offer(first, main, { paymentTerms: 'prepay' });
    assert.deepEqual([refused.status, refused.body.field], [400, 'paymentTerms']);
    for (const extra of [{ kit: 'Кабель' }, { returnDays: 7 }, { documents: ['passport'] }]) assert.deepEqual((await offer(first, main, extra)).body.field, 'kit');
    assert.equal((await second.do('PUT', `feed/${main}/decline`, { reason: 'no_goods' })).status, 404);
    assert.equal((await buyer.do('GET', `requests/${main}/declines`)).status, 404);
    assert.equal((await first.do('GET', `feed/${main}/deal`)).body.deal, null);
    const sent = await offer(first, main);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual(terms(sent.body), [null, null, null, null], 'what is not stated stays unknown');
    await owner.query('UPDATE deal_settings SET enabled = true');
    assert.equal((await call(buyer.who, 'GET', '/v1/companies')).body.deals, true);
  });

  await check('an offer made before keeps "not stated"; the terms reach the buyer exactly as given', async () => {
    assert.deepEqual(terms((await buyer.do('GET', `requests/${main}/comparison`)).body.offers[0]), [null, null, null, null]);
    for (const [given, seen] of [[{ paymentTerms: 'partial', prepayPercent: 30, warrantyMonths: 12 }, ['partial', 30, null, 12]], [{ paymentTerms: 'postpay', paymentDays: 45, warrantyMonths: 0 }, ['postpay', null, 45, 0]],
      [{ paymentTerms: 'postpay' }, ['postpay', null, null, null]], [{ paymentTerms: 'on_delivery', prepayPercent: null, paymentDays: null }, ['on_delivery', null, null, null]]]) {
      const sent = await offer(first, main, given);
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      assert.deepEqual(terms(sent.body), seen);
      assert.deepEqual(terms((await buyer.do('GET', `requests/${main}/comparison`)).body.offers[0]), seen);
      assert.deepEqual(terms((await first.do('GET', `feed/${main}/offer`)).body), seen);
    }
  });

  await check('terms that make no sense are refused and leave no version', async () => {
    const versions = async () => (await owner.query('SELECT count(*)::int AS n FROM offer_versions v JOIN offers o ON o.id = v.offer_id WHERE o.request_id = $1', [main])).rows[0].n;
    const before = await versions();
    for (const [bad, field] of [[{ paymentTerms: 'card' }, 'paymentTerms'], [{ paymentTerms: 'partial' }, 'prepayPercent'], [{ paymentTerms: 'partial', prepayPercent: 100 }, 'prepayPercent'], [{ prepayPercent: 30 }, 'prepayPercent'],
      [{ paymentTerms: 'prepay', paymentDays: 10 }, 'paymentDays'], [{ paymentTerms: 'postpay', paymentDays: 181 }, 'paymentDays'], [{ warrantyMonths: 121 }, 'warrantyMonths'], [{ warrantyMonths: '12' }, 'warrantyMonths'],
      [{ warrantyMonths: 1.5 }, 'warrantyMonths'], [{ warrantyMonths: -1 }, 'warrantyMonths']]) {
      const answer = await offer(first, main, bad);
      assert.deepEqual([answer.status, answer.body.field], [400, field], JSON.stringify(bad));
    }
    assert.equal(await versions(), before);
  });

  await check('contents, returns and documents: exactly as given, not named stays unknown, nonsense and contacts are refused', async () => {
    const rest = (o) => [o.kit, o.returnDays, o.documents];
    const readers = async () => [(await buyer.do('GET', `requests/${main}/comparison`)).body.offers[0], (await first.do('GET', `feed/${main}/offer`)).body];
    for (const [given, seen] of [[{ kit: ' Кабель и бирка ', returnDays: 14, documents: ['passport', 'certificate'] }, ['Кабель и бирка', 14, ['certificate', 'passport']]],
      [{ returnDays: 0 }, [null, 0, null]], [{ kit: '', returnDays: null, documents: [] }, [null, null, null]], [{}, [null, null, null]]]) {
      const sent = await offer(first, main, given);
      assert.equal(sent.status, 200, JSON.stringify(sent.body));
      for (const o of [sent.body, ...await readers()]) assert.deepEqual(rest(o), seen);
    }
    const versions = async () => (await owner.query('SELECT count(*)::int AS n FROM offer_versions v JOIN offers o ON o.id = v.offer_id WHERE o.request_id = $1', [main])).rows[0].n;
    const before = await versions();
    for (const [bad, field] of [[{ kit: 'x'.repeat(301) }, 'kit'], [{ kit: 5 }, 'kit'], [{ kit: 'пишите a@example.test' }, 'kit'], [{ returnDays: 181 }, 'returnDays'], [{ returnDays: -1 }, 'returnDays'], [{ returnDays: '14' }, 'returnDays'],
      [{ documents: 'passport' }, 'documents'], [{ documents: ['licence'] }, 'documents'], [{ documents: [1] }, 'documents'], [{ documents: [null] }, 'documents'], [{ documents: ['passport', 'passport'] }, 'documents'], [{ documents: { passport: true } }, 'documents']]) {
      const answer = await offer(first, main, bad);
      assert.deepEqual([answer.status, answer.body.field], [400, field], JSON.stringify(bad).slice(0, 80));
    }
    assert.equal(await versions(), before);
  });

  await check('a refusal: the buyer sees the reason and the number, not the company; the request leaves the to-do list', async () => {
    const matching = async () => (await second.do('GET', 'home')).body.supplier.matching;
    const waiting = await matching();
    assert.deepEqual([(await second.do('PUT', `feed/${main}/decline`, { reason: 'too_dear' })).body.field, (await second.do('PUT', `feed/${main}/decline`, {})).status], ['reason', 400]);
    assert.equal((await second.do('PUT', `feed/${main}/decline`, { reason: 'deadline' })).status, 204);
    assert.equal((await second.do('PUT', `feed/${main}/decline`, { reason: 'no_goods' })).status, 204, 'the reason can be changed');
    const seen = await buyer.do('GET', `requests/${main}/declines`);
    assert.deepEqual(seen.body, { total: 1, reasons: [{ reason: 'no_goods', count: 1 }] });
    assert.equal((await second.do('GET', `feed/${main}`)).body.declined, 'no_goods');
    assert.equal((await second.do('GET', 'feed?scope=matching')).body.items.find((x) => x.id === main).declined, 'no_goods');
    assert.equal(await matching(), waiting - 1);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM offers WHERE supplier_company_id = $1', [second.id])).rows[0].n, 0, 'no answer is counted');
  });

  await check('only its own refusal, only with the right to sell, only the own request', async () => {
    const viewer = await colleague(second, 'viewer');
    assert.ok([403, 404].includes((await second.do('PUT', `feed/${main}/decline`, { reason: 'other' }, viewer)).status));
    assert.ok([403, 404].includes((await second.do('DELETE', `feed/${main}/decline`, undefined, viewer)).status));
    assert.equal((await stranger.do('GET', `requests/${main}/declines`)).status, 404);
    assert.equal((await second.do('PUT', `feed/${randomUUID()}/decline`, { reason: 'other' })).status, 404);
    assert.equal((await first.do('PUT', `feed/${main}/decline`, { reason: 'other' })).status, 409, 'a sent offer is withdrawn first');
    assert.equal((await first.do('DELETE', `feed/${main}/decline`)).status, 204, 'nothing of others is touched');
    assert.equal((await buyer.do('GET', `requests/${main}/declines`)).body.total, 1);
  });

  await check('a refusal ends by itself: with an offer, with a new revision, or on demand', async () => {
    assert.equal((await offer(second, main)).status, 200);
    assert.equal((await buyer.do('GET', `requests/${main}/declines`)).body.total, 0);
    const other = await publish();
    for (let i = 0; i < 2; i += 1) {
      assert.equal((await second.do('PUT', `feed/${other}/decline`, { reason: 'quantity' })).status, 204);
      if (!i) assert.equal((await second.do('DELETE', `feed/${other}/decline`)).status, 204);
      assert.equal((await buyer.do('GET', `requests/${other}/declines`)).body.total, i);
    }
    const revised = await buyer.do('POST', `requests/${other}/revisions`, { ...form(), items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '10', unit: 'm' }] });
    assert.equal(revised.status, 200, JSON.stringify(revised.body));
    assert.equal((await second.do('GET', `feed/${other}`)).body.declined, null);
    assert.equal((await buyer.do('GET', `requests/${other}/declines`)).body.total, 0);
  });

  await check('an own supplier who agreed to be known is shown as refused with the reason', async () => {
    await owner.query('UPDATE invite_settings SET enabled = true');
    const closed = await publish({ visibility: 'invited' });
    const { token } = (await buyer.do('POST', `requests/${closed}/links`, { note: 'База' })).body;
    assert.equal((await second.do('PUT', `feed/${closed}/decline`, { reason: 'place' })).status, 404, 'a closed request is unknown to those not invited');
    assert.equal((await second.do('POST', 'request-links/accept', { token })).status, 200);
    assert.equal((await second.do('PUT', `feed/${closed}/decline`, { reason: 'place' })).status, 204);
    const [own] = (await buyer.do('GET', `requests/${closed}/invitations`)).body.suppliers;
    assert.deepEqual([own.state, own.reason], ['declined', 'place']);
    assert.ok(!(await second.do('GET', 'home')).body.todo.some((x) => x.requestId === closed));
  });

  await check('the outcome is confirmed only when both sides say the same', async () => {
    const deal = async () => (await first.do('GET', `feed/${main}/deal`)).body.deal;
    const says = (outcome, from = first) => from.do('POST', `feed/${main}/deal`, { outcome });
    const buys = async (outcome) => (await buyer.do('POST', `requests/${main}/selection/outcome`, { outcome })).body.result;
    assert.equal(await deal(), null);
    assert.equal((await says('purchased')).status, 404, 'nothing to tell before the choice');
    const { items } = (await buyer.do('GET', `requests/${main}/offers`)).body;
    const chosen = (await owner.query('SELECT id FROM offers WHERE request_id = $1 AND supplier_company_id = $2', [main, first.id])).rows[0].id;
    assert.ok(items.some((x) => x.id === chosen));
    const selected = await buyer.do('POST', `requests/${main}/selection`, { offerId: chosen, consent: true });
    assert.equal(selected.status, 200, JSON.stringify(selected.body));
    assert.deepEqual(await deal(), { mine: null, result: 'waiting' });
    assert.equal((await says('purchased', second)).status, 404, 'the one not chosen has nothing to report');
    assert.equal((await says('maybe')).status, 400);
    assert.equal(await buys('purchased'), 'waiting');
    assert.deepEqual((await says('not_purchased')).body.deal, { mine: 'not_purchased', result: 'differs' });
    assert.equal((await buyer.do('GET', `requests/${main}/selection`)).body.result, 'differs');
    assert.deepEqual((await says('purchased')).body.deal, { mine: 'purchased', result: 'purchased' });
    assert.equal(await buys('not_purchased'), 'differs');
    assert.deepEqual((await says('not_purchased')).body.deal, { mine: 'not_purchased', result: 'not_purchased' });
    const viewer = await colleague(first, 'viewer');
    assert.ok([403, 404].includes((await first.do('POST', `feed/${main}/deal`, { outcome: 'purchased' }, viewer)).status));
  });

  await check('with opened contacts each side answers on the same card and sees only its own answer', async () => {
    const request = await publish();
    assert.equal((await offer(first, request)).status, 200);
    const opened = randomUUID();
    await owner.query(`INSERT INTO disclosures (id, request_id, offer_id, buyer_company_id, supplier_company_id, lines, status, requested_by, opened_at, expires_at)
      SELECT $1, o.request_id, o.id, $2, o.supplier_company_id, '{1}', 'CONTACTS_OPENED', $3, now(), now() + interval '30 days' FROM offers o WHERE o.request_id = $4 AND o.supplier_company_id = $5`, [opened, buyer.id, buyer.who.id, request, first.id]);
    const finish = async (from, outcome) => (await from.do('POST', `disclosures/${opened}/finish`, { outcome })).status;
    const card = async (from) => { const [x] = (await from.do('GET', `requests/${request}/disclosures`)).body.items; return [x.side, x.selfReported, x.result]; };
    assert.deepEqual([await finish(first, 'purchased'), await finish(second, 'purchased'), await finish(stranger, 'purchased')], [204, 404, 404]);
    assert.deepEqual([await card(first), await card(buyer)], [['supplier', 'purchased', 'waiting'], ['buyer', null, 'waiting']]);
    assert.equal(await finish(buyer, 'not_purchased'), 204);
    assert.deepEqual([await card(first), await card(buyer)], [['supplier', 'purchased', 'differs'], ['buyer', 'not_purchased', 'differs']]);
    assert.equal(await finish(buyer, 'purchased'), 204);
    assert.deepEqual(await card(buyer), ['buyer', 'purchased', 'purchased']);
  });

  await check('the application role has no way past the functions', async () => {
    for (const table of ['deal_settings', 'request_declines', 'supplier_outcomes']) await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/);
    for (const inner of ['deal_result(gen_random_uuid(), gen_random_uuid())', 'decline_reason(gen_random_uuid(), gen_random_uuid())']) await assert.rejects(app.query(`SELECT ${inner}`), /permission denied/);
  });

  await check('the rollback takes back exactly this and runs again; offers and choices stay', async () => {
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const count = async () => (await owner.query('SELECT (SELECT count(*) FROM offers)::int AS offers, (SELECT count(*) FROM offer_versions)::int AS versions, (SELECT count(*) FROM request_selections)::int AS chosen')).rows[0];
    await owner.query('BEGIN');
    try {
      const before = await count();
      await owner.query(read('../migrations/rollback/099_offer_terms.down.sql'));
      assert.deepEqual(await count(), before);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'offer_versions' AND column_name IN ('warranty_months', 'payment_terms')")).rows[0].n, 0);
      await owner.query(read('../migrations/099_offer_terms.sql'));
      assert.equal((await owner.query('SELECT deals_enabled() AS x')).rows[0].x, false);
    } finally { await owner.query('ROLLBACK'); }
  });
  await check('the rollback of the contents, returns and documents keeps the offers and runs again', async () => {
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const state = async () => (await owner.query("SELECT (SELECT count(*) FROM offer_versions)::int AS versions, (SELECT md5(string_agg(replace(pg_get_functiondef(p.oid), chr(13), ''), '' ORDER BY p.oid::regprocedure::text)) FROM pg_proc p WHERE proname IN ('rfq_submit_offer', 'rfq_offer_json', 'rfq_buyer_comparison')) AS code")).rows[0];
    await owner.query('BEGIN');
    try {
      await undo126(owner);
      const before = await state();
      await owner.query(read('../migrations/rollback/102_offer_completeness.down.sql'));
      assert.equal((await state()).versions, before.versions);
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'offer_versions' AND column_name IN ('kit', 'return_days', 'documents')")).rows[0].n, 0);
      await owner.query(read('../migrations/102_offer_completeness.sql'));
      assert.deepEqual(await state(), before);
    } finally { await owner.query('ROLLBACK'); }
  });
  console.log(`deals: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-2000));
  throw error;
} finally {
  api.kill();
  await owner.query('UPDATE invite_settings SET enabled = false; UPDATE deal_settings SET enabled = false').catch(() => {}); // the next suite may share the database
  await Promise.allSettled([owner.end(), app.end()]);
}
