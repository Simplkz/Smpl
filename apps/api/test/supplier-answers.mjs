// TAP-133 - TAP-136: what a link shows before an account, one request for a better price, why an offer was not chosen, notices about a decision, the rollback of 109. Synthetic data only; local database only.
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
const port = Number(process.env.SMPL_ANSWERS_TEST_PORT ?? 3073);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
const fingerprint = (token) => createHash('sha256').update(token).digest();

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`answers-${label}-${runId}@example.test`]);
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
  const made = await call(who, 'POST', '/v1/companies', { legalName: `Ответ ${label} ${runId}`, businessType: 'TOO', ...sides });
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
  return { who, id, name: `Ответ ${label} ${runId}`, do: own };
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
  await owner.query('UPDATE deal_settings SET enabled = true; UPDATE invite_settings SET enabled = true');
  const buyer = await company('buyer', { isBuyer: true, isSupplier: false }), stranger = await company('stranger', { isBuyer: true, isSupplier: false });
  const worker = await colleague(buyer, 'procurement'), viewer = await colleague(buyer, 'viewer');
  const first = await company('first', { isBuyer: false, isSupplier: true }), second = await company('second', { isBuyer: false, isSupplier: true }), third = await company('third', { isBuyer: false, isSupplier: true });
  const publish = async () => {
    const made = await buyer.do('POST', 'requests', { title: `Электрика ${runId}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 3 * day).toISOString(), partialAllowed: true,
      items: ['Кабель', 'Автомат', 'Гофра', 'Коробка'].map((name, i) => ({ name, qty: '10', unit: 'm', ...(i ? {} : { specs: 'ГОСТ 31996' }) })) });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal((await buyer.do('POST', `requests/${made.body.id}/publish`)).body.status, 'open');
    return made.body;
  };
  const offer = async (from, id, prices, extra = {}) => {
    const sent = await from.do('PUT', `feed/${id}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), requestRevision: 1, ...extra,
      items: prices.map((p, i) => ({ lineNo: i + 1, ...(p === null ? { availability: 'unavailable' } : { availability: 'in_stock', unitPriceMinor: String(p) }) })) });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    return sent.body.id;
  };
  const look = (token) => call(null, 'POST', '/v1/public/request-links/look', { token });
  const kinds = async (who) => (await call(who, 'GET', '/v1/rfq/notifications')).body.items.map((x) => x.kind);
  const main = await publish(), id = main.id;

  await check('a link shows a guest what is asked for, names nobody and is not used up; an earlier link keeps its promise', async () => {
    const { token } = (await buyer.do('POST', `requests/${id}/links`, { note: 'База' })).body;
    const seen = await look(token);
    assert.equal(seen.status, 200, JSON.stringify(seen.body));
    assert.deepEqual(seen.body.items.map((x) => [x.lineNo, x.name, x.qty, x.unit, x.specs]), [[1, 'Кабель', '10', 'm', 'ГОСТ 31996'], [2, 'Автомат', '10', 'm', null], [3, 'Гофра', '10', 'm', null], [4, 'Коробка', '10', 'm', null]]);
    assert.ok(!JSON.stringify(seen.body).includes(buyer.name) && !('budgetMinor' in seen.body) && !('id' in seen.body), 'neither the buyer nor the budget');
    assert.equal((await look(token)).status, 200, 'looking uses nothing up');
    await owner.query('UPDATE request_links SET shows_lines = false WHERE request_id = $1', [id]);
    assert.deepEqual(Object.keys((await look(token)).body).sort(), ['categoryCode', 'expiresAt', 'offersDueAt', 'publicNo']);
    assert.equal((await first.do('POST', 'request-links/accept', { token })).status, 200);
    for (const dead of [token, 'made-up', randomBytes(32).toString('base64url')]) assert.deepEqual([(await look(dead)).status, (await look(dead)).body.message], [404, 'Invitation not found']);
    assert.equal((await call(null, 'POST', '/v1/public/request-links/look', { token: 5 })).status, 400);
  });

  let offerId;
  await check('a better price is asked for once, about priced lines of a live offer, by whoever buys', async () => {
    offerId = await offer(first, id, [105, 120, 90, null]);
    await offer(second, id, [100, 100, 100, 100]);
    const ask = (body, by = worker) => buyer.do('POST', `requests/${id}/better`, body, by);
    assert.equal((await ask({ offerId, lines: [1] }, viewer)).status, 403);
    assert.equal((await stranger.do('POST', `requests/${id}/better`, { offerId, lines: [1] })).status, 404);
    for (const lines of [[], [4], [9], [1, 1], ['1'], [0]]) assert.deepEqual([(await ask({ offerId, lines })).status, (await ask({ offerId, lines })).body.field], [400, 'lines'], JSON.stringify(lines));
    assert.equal((await ask({ offerId: randomUUID(), lines: [1] })).status, 404);
    assert.equal((await ask({ offerId, lines: [2, 1] })).status, 204);
    assert.equal((await ask({ offerId, lines: [1] })).status, 409, 'once');
    const { better, why } = (await first.do('GET', `feed/${id}/feedback`)).body;
    assert.deepEqual([better.answered, better.lines, why], [false, [{ lineNo: 1, name: 'Кабель' }, { lineNo: 2, name: 'Автомат' }], null]);
    assert.ok((await kinds(first.who)).includes('better_asked'));
    assert.deepEqual((await second.do('GET', `feed/${id}/feedback`)).body, { better: null, why: null }, 'nobody else learns of it');
    assert.deepEqual((await third.do('GET', `feed/${id}/feedback`)).body, { better: null, why: null });
  });
  await check('the answer is a new version of the offer: the buyer sees what it was and what it is', async () => {
    await offer(first, id, [104, 115, 90, null]);
    const [x] = (await buyer.do('GET', `requests/${id}/better`)).body.items;
    assert.deepEqual([x.supplierNo, x.lines, x.answered, x.beforeMinor, x.nowMinor], [1, [1, 2], true, '3150', '3090']);
    for (const who of [buyer.who, worker]) assert.ok((await kinds(who)).includes('better_answered'));
    assert.equal((await first.do('GET', `feed/${id}/feedback`)).body.better.answered, true);
    assert.equal((await stranger.do('GET', `requests/${id}/better`)).status, 404);
  });

  await check('a decision tells the one who approves; the answer tells the one who asked; nobody hears about themselves', async () => {
    const found = (await buyer.do('GET', `requests/${id}/decision/options`)).body;
    const saved = await buyer.do('POST', `requests/${id}/decision`, { kind: 'cheapest', rules: { verified: false, noPrepay: false, pickup: false, maxDays: null, analogs: [] }, totalMinor: found.options.cheapest.totalMinor }, worker);
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    const has = async () => [(await kinds(buyer.who)).filter((x) => x.startsWith('decision')), (await kinds(worker)).filter((x) => x.startsWith('decision')), (await kinds(viewer)).filter((x) => x.startsWith('decision'))];
    assert.deepEqual(await has(), [['decision_asked'], [], []]);
    assert.equal((await buyer.do('POST', `requests/${id}/decision/1/verdict`, { verdict: 'returned', remark: 'Проверьте срок' })).status, 200);
    assert.deepEqual(await has(), [['decision_asked'], ['decision_returned'], []]);
  });

  await check('after the choice each supplier learns why, line by line, with no price and no name', async () => {
    const offers = (await buyer.do('GET', `requests/${id}/offers`)).body.items, winner = offers.find((x) => x.supplierNo === 2).id;
    assert.equal((await first.do('GET', `feed/${id}/feedback`)).body.why, null, 'nothing before the choice');
    const chosen = await buyer.do('POST', `requests/${id}/selection`, { offerId: winner, consent: true });
    assert.ok(chosen.status < 300, JSON.stringify(chosen.body));
    const { body } = await first.do('GET', `feed/${id}/feedback`);
    assert.deepEqual(body.why.lines.map((x) => x.state), ['little', 'more', 'terms', 'not_named']);
    assert.deepEqual(body.why.lines.map((x) => Object.keys(x).sort().join()), Array(4).fill('lineNo,name,state'));
    assert.ok(!JSON.stringify(body).includes(second.name));
    assert.equal((await second.do('GET', `feed/${id}/feedback`)).body.why, null, 'the chosen one has nothing to explain');
    assert.equal((await buyer.do('POST', `requests/${id}/better`, { offerId: winner, lines: [1] })).status, 409, 'too late to ask');
  });
  await check('lines given to several suppliers are explained line by line; a request closed without a choice explains nothing', async () => {
    const split = (await publish()).id;
    await offer(first, split, [100, 200, 100, 100]);
    await offer(second, split, [110, 100, 105, null], { vatIncluded: false });
    const offers = (await buyer.do('GET', `requests/${split}/offers`)).body.items, of = (n) => offers.find((x) => x.supplierNo === n).id;
    for (const [n, line] of [[1, 1], [2, 2], [1, 3]]) {
      const answer = await fetch(`${origin}/v1/companies/${buyer.id}/requests/${split}/allocations`, { method: 'POST', headers: { Origin: origin, Cookie: buyer.who.cookie, 'Content-Type': 'application/json', 'Idempotency-Key': `split-${runId}-${line}` }, body: JSON.stringify({ offerId: of(n), lineNo: line, qty: '10', consent: true }) });
      assert.ok(answer.ok, await answer.text());
    }
    assert.equal((await buyer.do('POST', `requests/${split}/close`, { reason: 'supplier_selected' })).status, 200);
    const states = async (who) => (await who.do('GET', `feed/${split}/feedback`)).body.why.lines.map((x) => [x.lineNo, x.state]);
    assert.deepEqual(await states(first), [[1, 'chosen'], [2, 'terms'], [3, 'chosen']], 'VAT differs, so prices are not compared; line 4 went to nobody');
    assert.deepEqual(await states(second), [[1, 'terms'], [2, 'chosen'], [3, 'terms']]);
    const none = (await publish()).id;
    await offer(first, none, [100, 100, 100, 100]);
    assert.equal((await buyer.do('POST', `requests/${none}/close`, { reason: 'not_needed' })).status, 200);
    assert.equal((await first.do('GET', `feed/${none}/feedback`)).body.why, null);
  });
  await check('the application role has no way past the functions', async () => {
    await assert.rejects(app.query('SELECT * FROM better_asks'), /permission denied/);
    await assert.rejects(app.query('SELECT * FROM chosen_lines(gen_random_uuid())'), /permission denied/);
  });
  await check('the rollback of 109 takes back exactly this and runs again; offers, links and decisions stay', async () => {
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const count = async () => (await owner.query('SELECT (SELECT count(*) FROM offer_versions)::int AS versions, (SELECT count(*) FROM request_links)::int AS links, (SELECT count(*) FROM purchase_decisions)::int AS decisions')).rows[0];
    await owner.query('BEGIN');
    try {
      const before = await count();
      await undo126(owner);
      await owner.query(read('../migrations/rollback/115_guest_answers.down.sql')); // the later one goes first and takes its notices away
      await owner.query(read('../migrations/rollback/109_supplier_answers.down.sql'));
      assert.deepEqual([await count(), (await owner.query("SELECT to_regclass('better_asks') IS NULL AS gone")).rows[0].gone], [before, true]);
      await owner.query(read('../migrations/109_supplier_answers.sql'));
      await owner.query(read('../migrations/115_guest_answers.sql'));
      assert.deepEqual(await count(), before);
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM request_links WHERE shows_lines')).rows[0].n, 0, 'links made before show the number only');
    } finally { await owner.query('ROLLBACK'); }
  });
  console.log(`supplier-answers: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-2000));
  throw error;
} finally {
  api.kill();
  await owner.query('UPDATE deal_settings SET enabled = false; UPDATE invite_settings SET enabled = false').catch(() => {}); // the next suite may share the database
  await Promise.allSettled([owner.end(), app.end()]);
}
