// D2 / TAP-032: the public request feed, a minimal projection for visitors without an account.
// Synthetic data only; local database only. Starts the built API itself.
// Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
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
const port = Number(process.env.SMPL_PUBLIC_FEED_TEST_PORT ?? 3020);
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
    [`public-feed-${label}-${runId}@example.test`],
  );
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  return { id, hash, cookie: `smpl_session=${token}` };
}

async function moderator(label) {
  const who = await user(label);
  await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [who.id]);
  await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [who.id]);
  await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [who.hash, who.id]);
  return who;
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
  return { status: response.status, headers: response.headers, text, body: text ? JSON.parse(text) : undefined };
}

async function approveCompany(companyId) {
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [companyId]);
  await owner.query('COMMIT');
}

const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const secret = `Секрет${runId}`;
const form = (changes = {}) => ({
  title: `Кабель для цеха ${runId}`,
  categoryCode: 'cables',
  description: `${secret}: доставка на объект, звонить менеджеру`,
  neededBy: aktobeDate(14),
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
  paymentTerms: 'postpay',
  budgetMinor: '90000000',
  budgetVisible: true,
  items: [{ name: 'Кабель ВВГнг-LS 3x2,5', qty: '300.5', unit: 'm', brand: `Бренд${runId}`, model: `Модель${runId}`, specs: `${secret} ГОСТ 31996` }],
  ...changes,
});
// Everything a visitor may read about a request, and nothing more.
const feedKeys = ['categoryCode', 'cityCode', 'deliveryMode', 'id', 'itemCount', 'neededBy', 'offersDueAt', 'partialAllowed', 'publicNo',
  'publishedAt', 'title', 'vatRequired'];
const itemKeys = ['analogsAllowed', 'lineNo', 'name', 'qty', 'unit'];
const guest = null;
const one = (publicNo) => call(guest, 'GET', `/v1/public/requests/${publicNo}`);
// The feed is newest first; reading just after a request's publication finds it however many others exist.
async function inFeed(request, query = '') {
  const before = new Date(Date.parse(request.publishedAt) + 1).toISOString();
  const response = await call(guest, 'GET', `/v1/public/requests?before=${encodeURIComponent(before)}${query}`);
  assert.equal(response.status, 200);
  return response.body.items.some((item) => item.publicNo === request.publicNo);
}

await owner.connect();
const api = await startApi();
try {
  const buyer = await user('buyer');
  const verified = await user('verified');
  const mod = await moderator('moderator');
  const created = await call(buyer, 'POST', '/v1/companies', { legalName: `Скрытый Покупатель ${runId}`, businessType: 'TOO' });
  assert.equal(created.status, 201);
  const buyerCompany = created.body.id;
  assert.equal((await call(buyer, 'PUT', `/v1/companies/${buyerCompany}/contact`,
    { personName: `Контакт ${runId}`, phone: '+77010000000', email: `contact-${runId}@example.test` })).status, 200);
  const verifiedCompany = (await call(verified, 'POST', '/v1/companies', { legalName: `Проверенный ${runId}`, businessType: 'TOO' })).body.id;
  await approveCompany(verifiedCompany);
  const requests = `/v1/companies/${buyerCompany}/requests`;
  const draft = (await call(buyer, 'POST', requests, form())).body;
  const submitted = (await call(buyer, 'POST', `${requests}/${draft.id}/publish`)).body;
  assert.equal(submitted.status, 'pending_moderation');

  await check('a request is not public before moderation', async () => {
    assert.equal((await one(draft.publicNo)).status, 404);
    const feed = await call(guest, 'GET', '/v1/public/requests');
    assert.equal(feed.status, 200);
    assert.ok(!feed.body.items.some((item) => item.publicNo === draft.publicNo));
  });

  const decided = await call(mod, 'POST', `/v1/moderation/requests/${draft.id}/decision`, { decision: 'approve' });
  assert.equal(decided.body.status, 'open');
  const open = (await call(buyer, 'GET', `${requests}/${draft.id}`)).body;

  await check('after approval a visitor without an account reads the request in the feed and by its number', async () => {
    assert.ok(await inFeed(open));
    const response = await one(open.publicNo);
    assert.equal(response.status, 200);
    assert.equal(response.body.title, open.title);
    assert.deepEqual(response.body.items.map((item) => [item.lineNo, item.name, item.qty, item.unit]), [[1, 'Кабель ВВГнг-LS 3x2,5', '300.5', 'm']]);
    assert.match(response.headers.get('cache-control'), /^public, max-age=60$/);
    assert.equal(response.headers.get('set-cookie'), null);
  });

  await check('the projection has no buyer, contact, budget, payment terms, description, brand, model or specification', async () => {
    const response = await one(open.publicNo);
    assert.deepEqual(Object.keys(response.body).sort(), [...feedKeys, 'items'].sort());
    for (const item of response.body.items) assert.deepEqual(Object.keys(item).sort(), itemKeys);
    const before = new Date(Date.parse(open.publishedAt) + 1).toISOString();
    const feed = await call(guest, 'GET', `/v1/public/requests?before=${encodeURIComponent(before)}`);
    const entry = feed.body.items.find((item) => item.publicNo === open.publicNo);
    assert.deepEqual(Object.keys(entry).sort(), feedKeys);
    for (const text of [response.text, feed.text]) {
      for (const hidden of [secret, `Скрытый Покупатель ${runId}`, buyerCompany, `Контакт ${runId}`, '+77010000000', `contact-${runId}`,
        `Бренд${runId}`, `Модель${runId}`, '90000000', '900000', 'postpay', 'budget', 'company', 'contact', 'payment', 'description']) {
        assert.ok(!text.includes(hidden), `the public answer contains ${hidden}`);
      }
    }
  });

  await check('search words find a request by its title and line names only, never by the private fields', async () => {
    const q = (text) => `&q=${encodeURIComponent(text)}`;
    assert.ok(await inFeed(open, q(`ЦЕХА ${runId}`)), 'a title word, any case, with the run id');
    assert.ok(await inFeed(open, q(`вввнг ${runId}`.replace('вввнг', 'ввгнг'))), 'a line name word');
    assert.ok(await inFeed(open, q('   ')), 'blank words are no filter');
    assert.ok(!(await inFeed(open, q(`цеха нетакогослова${runId}`))), 'every word must occur');
    for (const hidden of [secret, `Бренд${runId}`, `Модель${runId}`, `Скрытый Покупатель ${runId}`, '%', '_']) {
      assert.ok(!(await inFeed(open, q(hidden))), `found by ${hidden}`);
    }
    const tooLong = await call(guest, 'GET', `/v1/public/requests${q('а'.repeat(101)).replace('&', '?')}`);
    assert.equal(tooLong.status, 400);
  });

  await check('a verified company publishes at once; an invitation-only request never becomes public', async () => {
    const vRequests = `/v1/companies/${verifiedCompany}/requests`;
    const made = (await call(verified, 'POST', vRequests, form({ title: `Опора ${runId}` }))).body;
    assert.equal((await call(verified, 'POST', `${vRequests}/${made.id}/publish`)).body.status, 'open');
    const published = (await call(verified, 'GET', `${vRequests}/${made.id}`)).body;
    assert.ok(await inFeed(published));
    assert.equal((await one(published.publicNo)).status, 200);
    const invited = (await call(verified, 'POST', vRequests, form({ title: `По приглашению ${runId}`, visibility: 'invited' }))).body;
    assert.equal((await call(verified, 'POST', `${vRequests}/${invited.id}/publish`)).body.status, 'open');
    assert.equal((await one(invited.publicNo)).status, 404);
  });

  await check('contacts never reach the public feed: the form refuses them, and text written past the form stays private', async () => {
    const vRequests = `/v1/companies/${verifiedCompany}/requests`;
    for (const changes of [
      { title: `Кабель, звоните +7 701 123 45 67 ${runId}` },
      { items: [{ name: 'Кабель, пишите sales@example.test', qty: '1', unit: 'm' }] },
      { items: [{ name: 'Кабель, прайс на www.example.test', qty: '1', unit: 'm' }] },
      { title: `Кабель БИН 123456789012 ${runId}` },
    ]) {
      const refused = await call(verified, 'POST', vRequests, form(changes));
      assert.equal(refused.status, 400, JSON.stringify(changes));
      assert.equal(refused.body.reason, 'contacts');
    }
    // Text that got past the form (here written by the owner role with triggers off) keeps the request out of public view.
    for (const [column, table, value] of [
      ['title', 'request_revisions', `Кабель, звоните 8 701 123 45 67 ${runId}`],
      ['name', 'request_items', 'Кабель, пишите в t.me/synthetic_seller'],
    ]) {
      const made = (await call(verified, 'POST', vRequests, form({ title: `Обход формы ${column} ${runId}` }))).body;
      await call(verified, 'POST', `${vRequests}/${made.id}/publish`);
      assert.equal((await one(made.publicNo)).status, 200);
      await owner.query('BEGIN');
      await owner.query('SET LOCAL session_replication_role = replica');
      await owner.query(`UPDATE ${table} SET ${column} = $2 WHERE request_id = $1`, [made.id, value]);
      await owner.query('COMMIT');
      assert.equal((await one(made.publicNo)).status, 404, column);
      assert.equal((await call(verified, 'GET', `${vRequests}/${made.id}`)).body.status, 'open', 'the request itself stays open');
    }
  });

  await check('filters by category group, category and city; wrong filters are refused', async () => {
    assert.ok(await inFeed(open, '&category=electrical'));
    assert.ok(await inFeed(open, '&category=cables&city=aktobe'));
    assert.ok(!(await inFeed(open, '&category=tools')));
    assert.ok(!(await inFeed(open, '&city=kandyagash')));
    assert.ok(await inFeed(open, '&city=aktobe_region'), 'a whole region');
    assert.ok(!(await inFeed(open, '&city=abai_region')));
    for (const query of ['category=CABLES', "city=aktobe'", 'before=yesterday', `category=${'x'.repeat(41)}`]) {
      const response = await call(guest, 'GET', `/v1/public/requests?${query}`);
      assert.equal(response.status, 400, query);
    }
    for (const path of ['OM-2099-000001', 'not-a-number', open.id]) assert.equal((await one(path)).status, 404, path);
  });

  await check('a blocked buyer, a cancelled request and a request past its offer deadline leave the public feed', async () => {
    const vRequests = `/v1/companies/${verifiedCompany}/requests`;
    const cancelled = (await call(verified, 'POST', vRequests, form({ title: `Отменённый ${runId}` }))).body;
    await call(verified, 'POST', `${vRequests}/${cancelled.id}/publish`);
    assert.equal((await one(cancelled.publicNo)).status, 200);
    assert.equal((await call(verified, 'POST', `${vRequests}/${cancelled.id}/cancel`)).status, 200);
    assert.equal((await one(cancelled.publicNo)).status, 404);

    const late = (await call(verified, 'POST', vRequests, form({ title: `Поздний ${runId}` }))).body;
    await call(verified, 'POST', `${vRequests}/${late.id}/publish`);
    assert.equal((await one(late.publicNo)).status, 200);
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE request_revisions SET offers_due_at = now() - interval '1 minute' WHERE request_id = $1", [late.id]);
    await owner.query('COMMIT');
    assert.equal((await one(late.publicNo)).status, 404, 'an open request past its deadline is not public even before the expiry job');

    const blocked = await call(mod, 'POST', `/v1/moderation/companies/${buyerCompany}/block`, { reason: 'Синтетическая проверка ленты' });
    assert.equal(blocked.body.result, 'blocked', JSON.stringify(blocked.body));
    assert.equal((await one(open.publicNo)).status, 404);
    assert.ok(!(await inFeed(open)));
  });

  await check('the application role cannot read the tables behind the feed without the functions', async () => {
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      const { rows } = await app.query('SELECT count(*)::int AS n FROM purchase_requests');
      assert.equal(rows[0].n, 0, 'row-level security hides requests from a connection without a user');
      const { rows: [{ feed }] } = await app.query('SELECT public.rfq_public_feed(NULL, NULL, NULL) AS feed');
      assert.ok(Array.isArray(feed));
      await assert.rejects(app.query("SELECT public.rfq_public_projection(p, true) FROM purchase_requests p"), /permission denied/);
    } finally {
      await app.end();
    }
  });
} finally {
  api.kill();
  await owner.end();
}
console.log(`Public feed checks passed: ${passed} (D2).`);
