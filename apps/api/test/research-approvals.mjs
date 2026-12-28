// TAP-123: approval inside the company - who can be asked, one open question, the decision, the notices, rights, other companies, the rollback.
// Invented data only; local database only. Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_RESEARCH_APPROVALS_TEST_PORT ?? 3065);
const origin = `http://127.0.0.1:${port}`, runId = randomUUID().slice(0, 8);
const owner = new pg.Client({ connectionString: ownerUrl }), app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`h${label}-${randomUUID().slice(0, 8)}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}
const raw = (who, method, path, body) => fetch(origin + path, { method, signal: AbortSignal.timeout(20000), headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined || body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined || body instanceof FormData ? body : JSON.stringify(body) });
const call = async (...args) => { const response = await raw(...args), text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) : undefined }; };
async function company(label, sides = { isBuyer: true, isSupplier: false }) {
  const who = await user(label);
  const made = await call(who, 'POST', '/v1/companies', { legalName: `Решения ${label} ${runId}`, businessType: 'TOO', ...sides });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const path = `/v1/companies/${made.body.id}/research`;
  return { who, id: made.body.id, path, do: (method, at = '', body = undefined, by = who) => call(by, method, path + at, body) };
}
async function colleague(of, role) {
  const who = await user(role);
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
  await owner.query('UPDATE research_settings SET enabled = true');
  const buyer = await company('buyer'), other = await company('other');
  const [clerk, admin, sales, viewer] = [await colleague(buyer, 'procurement'), await colleague(buyer, 'admin'), await colleague(buyer, 'sales'), await colleague(buyer, 'viewer')];
  const at = '/approvals', price = (n) => ({ kind: 'offer', source: 'ПРИМЕР ' + n, date: new Date(Date.now() - 86400_000).toISOString().slice(0, 10), priceMinor: '40000', qty: '1', unit: 'm', vat: 'included', delivery: 'excluded', match: 'same' });
  const draft = (title, more = {}) => ({ title, categoryCode: 'cables', context: 'commercial', need: { qty: '10', unit: 'm' }, spec: { lines: [] }, basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 }, prices: [price(1)], ...more });
  const good = async (answer, status = 200) => { const x = await answer; assert.equal(x.status, status, JSON.stringify(x.body)); return x.body; };
  const refused = async (answer, status, message) => { const x = await answer; assert.deepEqual([x.status, x.body.message], [status, message], JSON.stringify(x.body)); };
  const fixed = async (title) => {
    const made = await good(buyer.do('POST', '', draft(title), clerk), 201);
    const { no } = await good(buyer.do('POST', '/' + made.id + '/versions', { revision: made.revision }, clerk));
    return { ...made, no };
  };
  const send = (x, to, by = clerk, note = undefined) => buyer.do('POST', at, { of: x.id, no: x.no, to: to.id, note }, by);
  const decide = (x, kind, by, remark = undefined) => buyer.do('POST', '/' + x.id + '/versions/' + x.no + '/remarks', { kind, remark }, by);
  const lists = async (by) => { const x = await good(buyer.do('GET', at, undefined, by)); return [x.waiting, x.sent, x.done].map((y) => y.map((z) => z.title + (z.outcome ? ':' + z.outcome : ''))); };
  const notices = async (by) => (await good(call(by, 'GET', '/v1/rfq/notifications'))).items.filter((x) => x.approval);
  const first = await fixed('Согласование первое');

  await check('only the owner and administrators can be asked, and never oneself', async () => {
    assert.deepEqual((await good(buyer.do('GET', at + '/people', undefined, clerk))).items.map((x) => [x.id, x.role]), [[buyer.who.id, 'owner'], [admin.id, 'admin']]);
    assert.deepEqual((await good(buyer.do('GET', at + '/people'))).items.map((x) => x.id), [admin.id]);
    for (const who of [clerk, sales, viewer, other.who]) { const x = await send(first, who); assert.deepEqual([x.status, x.body.field], [400, 'to']); }
    assert.equal((await send(first, buyer.who, sales)).status, 403);
    assert.equal((await send(first, buyer.who, viewer)).status, 403);
    assert.equal((await buyer.do('GET', at + '/people', undefined, viewer)).status, 403);
    assert.equal((await buyer.do('GET', at, undefined, sales)).status, 403);
    for (const [change, field] of [[{ to: 'x' }, 'to'], [{ of: '1' }, 'of'], [{ no: 0 }, 'no'], [{ no: '1' }, 'no'], [{ note: 'я'.repeat(1001) }, 'note'], [{ company: other.id }, 'body.company']]) {
      const x = await buyer.do('POST', at, { of: first.id, no: 1, to: admin.id, ...change }, clerk);
      assert.deepEqual([x.status, x.body.field], [400, field], JSON.stringify(x.body));
    }
  });
  await check('a sent version waits for one person: they are told, asked once, and the note is kept', async () => {
    const x = await good(send(first, admin, clerk, 'Нужно до пятницы'));
    assert.deepEqual([x.place, x.of, x.no, x.from.me, x.to.name, x.able, x.note, x.outcome], ['research', first.id, 1, true, (await owner.query('SELECT email FROM users WHERE id = $1', [admin.id])).rows[0].email, true, 'Нужно до пятницы', null]);
    assert.equal((await good(send(first, admin))).id, x.id, 'the same question again is the same question');
    assert.deepEqual([await lists(admin), await lists(clerk), await lists(buyer.who)], [[['Согласование первое'], [], []], [[], ['Согласование первое'], []], [[], [], []]]);
    assert.deepEqual([(await good(buyer.do('GET', at + '/waiting', undefined, admin))).waiting, (await good(buyer.do('GET', at + '/waiting', undefined, clerk))).waiting], [1, 0]);
    assert.deepEqual((await notices(admin)).map((n) => [n.kind, n.title, n.approval]), [['approval_asked', 'Согласование первое', { place: 'research', of: first.id, no: 1 }]]);
    assert.deepEqual(await notices(clerk), []);
    const { items } = await good(buyer.do('GET', at + '/of/' + first.id + '/1', undefined, viewer));
    assert.match(items[0].to.name, /^h\*\*\*@/, 'a viewer sees no addresses');
  });
  await check('another person instead of the first: the first one is told it was taken back', async () => {
    await good(send(first, buyer.who));
    assert.deepEqual((await notices(admin)).map((n) => n.kind), ['approval_recalled', 'approval_asked']);
    assert.deepEqual([(await lists(admin))[0], (await lists(buyer.who))[0]], [[], ['Согласование первое']]);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM research_approvals WHERE research_id = $1 AND outcome IS NULL", [first.id])).rows[0].n, 1);
  });
  await check('a remark reaches the other side once until it is read; the decision closes the question', async () => {
    await good(decide(first, 'comment', buyer.who, 'Уточните срок'));
    await good(decide(first, 'comment', buyer.who, 'И гарантию'));
    assert.deepEqual((await notices(clerk)).map((n) => n.kind), ['approval_comment']);
    await refused(decide(first, 'approved', clerk), 403, 'Your role does not allow this');
    await good(decide(first, 'returned', buyer.who, 'Нужны ещё цены'));
    assert.deepEqual((await notices(clerk)).map((n) => n.kind), ['approval_returned', 'approval_comment']);
    assert.deepEqual([await lists(clerk), (await lists(buyer.who))[2]], [[[], [], ['Согласование первое:returned', 'Согласование первое:recalled']], ['Согласование первое:returned']]);
    await refused(send(first, admin), 409, 'The version is decided');
    assert.equal((await good(call(clerk, 'POST', '/v1/rfq/notifications/read', {}))).marked >= 2, true);
    assert.equal((await notices(clerk)).every((n) => n.readAt), true);
  });
  await check('anybody who may decide still decides: both sides learn who did', async () => {
    const x = await fixed('Решил другой');
    await good(send(x, admin));
    await good(decide(x, 'approved', buyer.who));
    const { items: [done] } = await good(buyer.do('GET', at + '/of/' + x.id + '/1', undefined, clerk));
    assert.deepEqual([done.outcome, done.by.name === done.to.name], ['approved', false]);
    assert.deepEqual([(await notices(admin))[0].kind, (await notices(clerk))[0].kind, (await lists(buyer.who))[2][0]], ['approval_approved', 'approval_approved', 'Решил другой:approved']);
    // As before, a version can be approved without sending it to anybody.
    const alone = await fixed('Без отправки');
    await good(decide(alone, 'approved', buyer.who));
    assert.deepEqual((await good(buyer.do('GET', at + '/of/' + alone.id + '/1'))).items, []);
  });
  await check('taking back: by the sender or by those who decide; an old version and an archived purchase are refused', async () => {
    const x = await fixed('Отзыв'), mine = await good(send(x, admin)), second = await colleague(buyer, 'procurement');
    await refused(buyer.do('DELETE', at + '/' + mine.id, undefined, second), 403, 'Your role does not allow this');
    await good(buyer.do('DELETE', at + '/' + mine.id, undefined, clerk), 204);
    await refused(buyer.do('DELETE', at + '/' + mine.id, undefined, clerk), 409, 'The version is decided');
    const saved = await good(buyer.do('PUT', '/' + x.id, { ...draft('Отзыв', { prices: [price(1), price(2)] }), revision: x.revision }, clerk));
    const { no } = await good(buyer.do('POST', '/' + x.id + '/versions', { revision: saved.revision }, clerk));
    assert.equal(no, 2);
    await refused(send(x, admin), 409, 'There is a newer version');
    await good(send({ ...x, no }, admin));
    await good(buyer.do('PUT', '/' + x.id + '/archive', { archived: true }, clerk));
    assert.deepEqual((await lists(admin))[0], [], 'an archived purchase waits for nobody');
    await refused(send({ ...x, no }, buyer.who), 409, 'The research is archived');
    await good(buyer.do('PUT', '/' + x.id + '/archive', { archived: false }, clerk));
    assert.deepEqual((await lists(admin))[0], ['Отзыв']);
    const acts = (await good(buyer.do('GET', '/' + x.id + '/journal', undefined, clerk))).items.map((y) => y.action);
    assert.ok(acts.includes('sent') && acts.includes('recalled'), acts.join());
  });
  await check('a list goes as a whole, its positions do not', async () => {
    const list = await good(buyer.do('POST', '/groups', { title: 'Список на решение', context: 'commercial', items: [{ title: 'Кабель А', categoryCode: 'cables', qty: '5', unit: 'm' }, { title: 'Кабель Б', categoryCode: 'cables', qty: '6', unit: 'm' }] }, clerk), 201);
    const { no } = await good(buyer.do('POST', '/groups/' + list.id + '/versions', { positions: list.positions.map((y) => ({ id: y.id, revision: y.revision })) }, clerk));
    const position = { id: list.positions[0].id, no: 1 };
    await refused(send(position, admin), 409, 'Send the whole list');
    assert.equal((await good(buyer.do('GET', at + '/of/' + position.id + '/1', undefined, clerk))).group, list.id);
    assert.equal((await good(send({ id: list.id, no }, admin))).place, 'group');
    await good(buyer.do('POST', '/groups/' + list.id + '/versions/' + no + '/remarks', { kind: 'approved' }, admin));
    assert.deepEqual((await notices(clerk))[0].approval, { place: 'group', of: list.id, no });
    assert.equal((await notices(clerk))[0].kind, 'approval_approved');
  });
  await check('another company sees nothing and changes nothing', async () => {
    const x = await fixed('Чужое'), mine = await good(send(x, admin));
    await refused(other.do('POST', at, { of: x.id, no: 1, to: other.who.id }), 404, 'Research not found');
    await refused(other.do('GET', at + '/of/' + x.id + '/1'), 404, 'Research not found');
    await refused(other.do('DELETE', at + '/' + mine.id), 404, 'Approval not found');
    assert.deepEqual(await good(other.do('GET', at)), { waiting: [], sent: [], done: [] });
    assert.ok([403, 404].includes((await buyer.do('GET', at, undefined, other.who)).status));
    assert.equal((await raw(null, 'GET', buyer.path + at)).status, 401);
    for (const table of ['research_approvals', 'approval_notices']) await assert.rejects(app.query('SELECT * FROM ' + table), /permission denied/);
    for (const inner of ["approval_able(gen_random_uuid(), gen_random_uuid())", "approval_person(gen_random_uuid(), gen_random_uuid(), 'owner')", 'approval_my_notices()']) await assert.rejects(app.query('SELECT ' + inner), /permission denied/);
  });
  await check('two people sending at once leave one open question', async () => {
    const x = await fixed('Гонка');
    const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => send(x, i % 2 ? admin : buyer.who)));
    assert.deepEqual([...new Set(answers.map((y) => y.status))], [200]);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM research_approvals WHERE research_id = $1 AND outcome IS NULL', [x.id])).rows[0].n, 1);
  });
  await check('who lost the role neither waits nor reads titles; who left takes the notices along; half a year later they are gone', async () => {
    const x = await fixed('Роль ушла'), second = await colleague(buyer, 'admin');
    await good(send(x, second));
    await owner.query("UPDATE service_roles SET role = 'sales' WHERE company_id = $1 AND user_id = $2 AND service = 'rfq'", [buyer.id, second.id]);
    assert.deepEqual(await notices(second), []);
    assert.equal((await good(call(second, 'GET', '/v1/rfq/notifications'))).unread, 0);
    assert.equal((await good(buyer.do('GET', at, undefined, clerk))).sent.find((y) => y.title === 'Роль ушла').able, false);
    await good(send(x, admin));
    await owner.query('DELETE FROM service_roles WHERE company_id = $1 AND user_id = $2', [buyer.id, second.id]);
    await owner.query('DELETE FROM company_members WHERE company_id = $1 AND user_id = $2', [buyer.id, second.id]);
    assert.equal((await owner.query('SELECT 1 FROM approval_notices WHERE recipient_id = $1', [second.id])).rowCount, 0);
    assert.equal((await good(buyer.do('GET', at + '/of/' + x.id + '/1', undefined, clerk))).items.at(-1).to.name, null);
    await owner.query("UPDATE approval_notices SET created_at = now() - interval '7 months' WHERE recipient_id = $1", [admin.id]);
    assert.ok((await owner.query('SELECT service_notices_prune(true) AS n')).rows[0].n > 0);
    await owner.query('SELECT service_notices_prune(false)');
    assert.deepEqual(await notices(admin), []);
  });
  await check('switched off, nothing of it is there; the rollback keeps the versions and decisions and goes back up', async () => {
    await owner.query('UPDATE research_settings SET enabled = false');
    assert.equal((await buyer.do('GET', at)).status, 404);
    assert.deepEqual(await notices(clerk), []);
    await owner.query('UPDATE research_settings SET enabled = true');
    const count = async () => (await owner.query('SELECT (SELECT count(*)::int FROM research_versions) AS v, (SELECT count(*)::int FROM research_remarks) AS r, (SELECT count(*)::int FROM service_notices) AS n')).rows[0], before = await count();
    const text = async () => (await owner.query("SELECT md5(string_agg(pg_get_functiondef(oid), '' ORDER BY proname)) AS x FROM pg_proc WHERE proname IN ('with_service_notices', 'service_notices_read', 'service_notices_prune')")).rows[0].x, now = await text();
    await owner.query('BEGIN');
    try {
      await owner.query(readFileSync('migrations/rollback/106_purchase_approvals.down.sql', 'utf8'));
      assert.equal((await owner.query("SELECT to_regclass('research_approvals') AS x")).rows[0].x, null);
      assert.deepEqual(await count(), before);
      await owner.query("SELECT set_config('smpl.user_id', $1, true)", [clerk.id]);
      assert.deepEqual((await owner.query("SELECT with_service_notices(NULL, '{\"unread\": 0, \"items\": []}') AS x")).rows[0].x, { items: [], unread: 0 });
      await owner.query(readFileSync('migrations/106_purchase_approvals.sql', 'utf8'));
      assert.equal(await text(), now);
    } finally { await owner.query('ROLLBACK'); }
  });
  assert.doesNotMatch(Buffer.concat(output).toString(), /Согласование первое|Нужно до пятницы/, 'what is approved is not in the log');
} finally {
  api.kill();
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await owner.end();
  await app.end();
}
console.log(`research-approvals: ${passed} checks passed`);
