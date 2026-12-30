// TAP-099: messages between the sides of an offer and the figures of the cabinet. Synthetic data only; local database only.
// Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { redo126, undo126 } from './undo.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_MESSAGES_TEST_PORT ?? 3038);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`messages-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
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
const contact = { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' };
async function company(label, sides) {
  const who = await user(label);
  const made = await call(who, 'POST', '/v1/companies', { legalName: `Переписка ${label} ${runId}`, businessType: 'TOO', ...sides });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id;
  const own = (method, path, body) => call(who, method, `/v1/companies/${id}/${path}`, body);
  assert.equal((await own('PUT', 'contact', contact)).status, 200);
  if (sides.isBuyer) {
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]);
    await owner.query('COMMIT');
  }
  if (sides.isSupplier) assert.equal((await own('PUT', 'supplier-profile', { categories: ['cables'] })).status, 200);
  return { who, id, do: own };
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
  const a = await company('a', { isBuyer: false, isSupplier: true });
  const b = await company('b', { isBuyer: false, isSupplier: true });
  const both = await company('both', { isBuyer: true, isSupplier: true });
  const publish = async (from) => {
    const { body } = await from.do('POST', 'requests', { title: 'Кабель для склада', categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10),
      offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '100', unit: 'm' }, { name: 'Кабель ВВГнг 5x6', qty: '10', unit: 'm' }] });
    assert.equal((await from.do('POST', `requests/${body.id}/publish`)).body.status, 'open');
    return body.id;
  };
  const answer = async (from, request, prices) => {
    const made = await from.do('PUT', `feed/${request}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(),
      items: prices.map((x, i) => ({ lineNo: i + 1, availability: 'in_stock', unitPriceMinor: String(x) })) });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    return (await owner.query('SELECT id FROM offers WHERE request_id = $1 AND supplier_company_id = $2', [request, from.id])).rows[0].id;
  };
  const request = await publish(buyer);
  const offer = await answer(a, request, [1000, 5000]);
  const other = await answer(b, request, [2000, 3000]);

  await check('a conversation: both sides write, see each other without names, unread is counted and goes after reading', async () => {
    const list = (await buyer.do('GET', 'messages?side=buyer')).body.items;
    assert.deepEqual(list.map((x) => [x.supplierNo, x.last, x.unread, x.open]).sort(), [[1, null, 0, true], [2, null, 0, true]], 'an offer can be written about at once');
    const sent = await buyer.do('POST', `messages/${offer}`, { body: '  Есть ли сертификаты?\nСрок 3 дня реален?  ' });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.equal(sent.body.body, 'Есть ли сертификаты?\nСрок 3 дня реален?');
    const [thread] = (await a.do('GET', 'messages?side=supplier')).body.items;
    assert.equal(thread.unread, 1); assert.equal(thread.lastMine, false); assert.equal(thread.supplierNo, null);
    const read = (await a.do('GET', `messages/${offer}`)).body;
    assert.deepEqual([read.side, read.items.length, read.items[0].mine], ['supplier', 1, false]);
    assert.doesNotMatch(JSON.stringify([read, thread]), /Переписка|manager|\+7|700 ?000/, 'no name and no contact');
    assert.equal((await a.do('GET', 'messages?side=supplier')).body.items[0].unread, 0);
    assert.equal((await a.do('POST', `messages/${offer}`, { body: 'Да, приложим к отгрузке.' })).status, 201);
    const fresh = (await buyer.do('GET', `messages/${offer}?after=${sent.body.id}`)).body;
    assert.deepEqual(fresh.items.map((x) => [x.mine, x.body]), [[false, 'Да, приложим к отгрузке.']]);
    assert.equal(fresh.supplierNo, 1);
  });

  await check('nobody else: another supplier, another buyer, a guest and the application role itself reach nothing', async () => {
    for (const who of [b, both]) {
      assert.equal((await who.do('GET', `messages/${offer}`)).status, 404);
      assert.equal((await who.do('POST', `messages/${offer}`, { body: 'Привет' })).status, 404);
    }
    assert.equal((await call(b.who, 'GET', `/v1/companies/${buyer.id}/messages/${offer}`)).status, 404, 'a company of another person');
    assert.equal((await call(null, 'GET', `/v1/companies/${buyer.id}/messages?side=buyer`)).status, 401);
    for (const table of ['rfq_messages', 'rfq_message_reads']) await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/);
    for (const name of ['message_side($1, false)', 'message_open($1)', 'message_agreed($1)']) await assert.rejects(app.query(`SELECT ${name}`, [offer]), /permission denied/);
    // A viewer reads but does not write.
    const viewer = await user('viewer');
    await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'viewer')", [buyer.id, viewer.id]);
    await owner.query("INSERT INTO service_roles (company_id, service, user_id, role) VALUES ($1, 'rfq', $2, 'viewer') ON CONFLICT DO NOTHING", [buyer.id, viewer.id]);
    assert.equal((await call(viewer, 'GET', `/v1/companies/${buyer.id}/messages/${offer}`)).status, 200);
    assert.equal((await call(viewer, 'POST', `/v1/companies/${buyer.id}/messages/${offer}`, { body: 'Здравствуйте' })).status, 403);
  });

  await check('contacts, forbidden goods, empty and long texts and extra fields are refused and stored nowhere', async () => {
    const before = (await owner.query('SELECT count(*)::int AS n FROM rfq_messages')).rows[0].n;
    for (const text of ['Звоните +7 700 000 00 02', 'пишите на a@example.test', 'https://example.test', 'мой t.me/example', '@example_name']) {
      const { status, body } = await a.do('POST', `messages/${offer}`, { body: text });
      assert.deepEqual([status, body.field, body.reason], [400, 'body', 'contacts'], text);
    }
    for (const body of [{ body: '   ' }, { body: 'я'.repeat(1001) }, {}, { body: 'Привет', extra: '1' }, { body: 5 }]) assert.equal((await a.do('POST', `messages/${offer}`, body)).status, 400);
    for (const path of ['messages', 'messages?side=x', `messages/${offer}?after=x`, `messages/${offer}?after=-1`]) assert.equal((await a.do('GET', path)).status, 400, path);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM rfq_messages')).rows[0].n, before);
  });

  await check('a notice comes at most once an hour, and not to a person who is reading', async () => {
    const count = async (id) => (await owner.query("SELECT count(*)::int AS n FROM rfq_notifications WHERE kind = 'message_received' AND recipient_id = $1", [id])).rows[0].n;
    assert.equal(await count(a.who.id), 1, 'the first message');
    await owner.query("UPDATE rfq_message_reads SET read_at = now() - interval '5 minutes'");
    for (let i = 0; i < 3; i += 1) await a.do('POST', `messages/${offer}`, { body: 'Уточнение по срокам' });
    assert.ok(await count(buyer.who.id) <= 2, 'at most one an hour'); assert.ok(await count(buyer.who.id) >= 1);
    const [notice] = (await call(buyer.who, 'GET', '/v1/rfq/notifications')).body.items.filter((x) => x.kind === 'message_received');
    assert.equal(notice.requestId, request);
    assert.doesNotMatch(JSON.stringify(notice), /Уточнение/, 'the text is not in the notice');
    await buyer.do('GET', `messages/${other}`);
    await buyer.do('POST', `messages/${other}`, { body: 'Добрый день' });
    const had = await count(b.who.id);
    await b.do('GET', `messages/${other}`);
    await owner.query("DELETE FROM rfq_notifications WHERE kind = 'message_received' AND recipient_id = $1", [b.who.id]);
    await buyer.do('POST', `messages/${other}`, { body: 'Есть вопрос' });
    assert.deepEqual([had, await count(b.who.id)], [1, 0], 'the conversation is open on the screen');
  });

  await check('a complaint carries the real text to the moderator; one cannot complain about oneself', async () => {
    const items = (await buyer.do('GET', `messages/${offer}`)).body.items;
    const theirs = items.find((x) => !x.mine), mine = items.find((x) => x.mine);
    assert.equal((await buyer.do('POST', `message-reports/${mine.id}`, { category: 'spam', details: 'Проверка жалобы' })).status, 404);
    assert.equal((await both.do('POST', `message-reports/${theirs.id}`, { category: 'spam', details: 'Проверка жалобы' })).status, 404);
    assert.equal((await buyer.do('POST', `message-reports/${theirs.id}`, { category: 'spam', details: 'мало' })).status, 400);
    const filed = await buyer.do('POST', `message-reports/${theirs.id}`, { category: 'spam', details: 'Проверка жалобы' });
    assert.equal(filed.status, 200, JSON.stringify(filed.body));
    const { rows: [row] } = await owner.query('SELECT details, target, subject_company_id FROM abuse_reports WHERE id = $1', [filed.body.id]);
    assert.match(row.details, /^Проверка жалобы[\s\S]+Да, приложим к отгрузке\.$/);
    assert.deepEqual([row.target, row.subject_company_id], ['supplier', a.id]);
    const question = (await a.do('GET', `messages/${offer}`)).body.items.find((x) => !x.mine);
    assert.equal((await a.do('POST', `message-reports/${question.id}`, { category: 'other', details: 'Проверка жалобы' })).status, 200);
  });

  await check('figures: the counts, the median wait, the difference from the average; a supplier learns nothing about the prices of others', async () => {
    await owner.query("UPDATE purchase_requests SET published_at = now() - interval '10 hours' WHERE id = $1", [request]);
    await owner.query("UPDATE offers SET created_at = now() - interval '6 hours' WHERE id = $1", [offer]);
    let figures = (await buyer.do('GET', 'analytics?side=buyer&months=6')).body;
    assert.deepEqual([figures.requests, figures.offers, figures.answered, figures.agreed, figures.firstHours, figures.agreedMinor, figures.byMonth.length], [1, 2, 1, 0, 4, '0', 6]);
    assert.deepEqual(figures.categories, [{ code: 'cables', n: 1 }]);
    assert.equal(figures.byMonth.reduce((sum, x) => sum + x.a, 0), 1);
    const picked = await buyer.do('POST', `requests/${request}/selection`, { offerId: offer, consent: true });
    assert.ok(picked.status < 300, JSON.stringify(picked.body));
    figures = (await buyer.do('GET', 'analytics?side=buyer&months=3')).body;
    // 100 x 1000 + 10 x 5000 = 150000 against the averages 1500 and 4000: 150000 + 40000.
    assert.deepEqual([figures.agreed, figures.agreedMinor, figures.comparedLines, figures.savedMinor], [1, '150000', 2, '40000']);
    const won = (await a.do('GET', 'analytics?side=supplier&months=6')).body, lost = (await b.do('GET', 'analytics?side=supplier&months=12')).body;
    // The suites of CI share a database, so requests of the others may match this supplier too.
    assert.ok(won.seen >= 1);
    assert.deepEqual([won.offers, won.agreed, won.firstHours, won.offersMinor, won.agreedMinor], [1, 1, 4, '150000', '150000']);
    assert.deepEqual([lost.offers, lost.agreed, lost.offersMinor, lost.agreedMinor, lost.byMonth.length], [1, 0, '230000', '0', 12]);
    assert.ok(!('savedMinor' in lost) && !JSON.stringify(lost).includes('150000'), 'nothing about the other offer');
    for (const path of ['analytics', 'analytics?side=buyer&months=5', 'analytics?side=buyer&months=x']) assert.equal((await buyer.do('GET', path)).status, 400, path);
    assert.equal((await a.do('GET', 'analytics?side=buyer')).status, 409);
    assert.equal((await b.do('GET', `analytics?side=buyer`)).status, 409);
  });

  await check('after the choice only the chosen supplier goes on writing; the other conversation stays readable', async () => {
    assert.equal((await a.do('POST', `messages/${offer}`, { body: 'Спасибо за выбор' })).status, 201);
    const late = await b.do('POST', `messages/${other}`, { body: 'Можем снизить цену' });
    const closed = (await owner.query('SELECT status FROM purchase_requests WHERE id = $1', [request])).rows[0].status === 'closed';
    assert.equal(late.status, closed ? 409 : 201);
    assert.equal((await b.do('GET', `messages/${other}`)).body.open, !closed);
  });

  await check('a company on both sides has two separate cabinets', async () => {
    const wanted = await publish(both);
    const id = await answer(a, wanted, [900, 4000]);
    const next = await publish(buyer);
    const mine = await answer(both, next, [950, 4100]);
    await a.do('POST', `messages/${id}`, { body: 'Здравствуйте' });
    const as = async (side) => (await both.do('GET', `messages?side=${side}`)).body.items.map((x) => [x.offerId, x.unread]);
    assert.deepEqual(await as('buyer'), [[id, 1]]);
    assert.deepEqual(await as('supplier'), [[mine, 0]]);
    assert.deepEqual([(await both.do('GET', 'analytics?side=buyer')).body.requests, (await both.do('GET', 'analytics?side=supplier')).body.offers], [1, 1]);
  });

  await check('a limit of 300 messages a day; a blocked company neither writes nor reads', async () => {
    const id = (await b.do('GET', 'messages?side=supplier')).body.items[0].offerId;
    await owner.query("INSERT INTO rfq_messages (offer_id, author_company_id, author_user_id, body) SELECT $1, $2, $3, 'x' FROM generate_series(1, 300)", [offer, a.id, a.who.id]);
    const over = await a.do('POST', `messages/${offer}`, { body: 'Ещё одно' });
    assert.deepEqual([over.status, over.body.quota], [429, 'messages']);
    assert.equal((await a.do('GET', `messages/${offer}`)).body.items.length, 200, 'the last 200');
    await owner.query("INSERT INTO company_blocks (company_id, reason, blocked_by) VALUES ($1, 'Проверка блокировки', $2)", [b.id, buyer.who.id]);
    assert.equal((await b.do('GET', `messages/${id}`)).status, 403);
    assert.equal((await b.do('GET', 'messages?side=supplier')).status, 403);
  });

  await check('erasing a request erases its conversations; the rollback of 094 and the migration again both work', async () => {
    await owner.query('BEGIN');
    await owner.query('SELECT request_erase($1)', [request]);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM rfq_messages WHERE offer_id = ANY($1)', [[offer, other]])).rows[0].n, 0);
    await undo126(owner);
    await owner.query(readFileSync('migrations/rollback/094_messages_analytics.down.sql', 'utf8'));
    assert.equal((await owner.query("SELECT to_regclass('rfq_messages') AS t")).rows[0].t, null);
    await owner.query(readFileSync('migrations/094_messages_analytics.sql', 'utf8'));
    await redo126(owner);
    await owner.query('ROLLBACK');
  });
  console.log(`messages and figures: ${passed} checks passed`);
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
