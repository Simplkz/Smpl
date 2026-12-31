// TAP-187: the detailed request - requirements, files, the responsible person, favourite suppliers, the goods asked for before. Synthetic data only; local database only.
// Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_BUYER_TEST_PORT ?? 3074);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
const fingerprint = (token) => createHash('sha256').update(token).digest();

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`bws-${label}-${runId}@example.test`]);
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
  const made = await call(who, 'POST', '/v1/companies', { legalName: `Закупка ${label} ${runId}`, businessType: 'TOO', ...sides });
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
  return { who, id, name: `Закупка ${label} ${runId}`, do: own };
}
async function colleague(of, role) {
  const who = await user(`${role}-${of.id.slice(0, 8)}`);
  await owner.query('INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, $3)', [of.id, who.id, role]);
  await owner.query("INSERT INTO service_roles (company_id, service, user_id, role) VALUES ($1, 'rfq', $2, $3) ON CONFLICT DO NOTHING", [of.id, who.id, role]);
  return who;
}

async function upload(who, path, name, bytes) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), name);
  const response = await fetch(origin + path, { method: 'POST', signal: AbortSignal.timeout(20000), headers: { Origin: origin, Cookie: who.cookie }, body: form });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
async function download(who, path) {
  const response = await fetch(origin + path, { headers: { Origin: origin, Cookie: who.cookie }, signal: AbortSignal.timeout(8000) });
  return { status: response.status, headers: response.headers, text: await response.text() };
}
async function moderator() {
  const who = await user('moderator'), hash = fingerprint(who.cookie.split('=')[1]);
  await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [who.id]);
  await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [who.id]);
  await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [hash, who.id]);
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
  await owner.query('UPDATE invite_settings SET enabled = true');
  const buyer = await company('buyer', { isBuyer: true, isSupplier: false }), stranger = await company('stranger', { isBuyer: true, isSupplier: false });
  const first = await company('first', { isBuyer: false, isSupplier: true });
  const mod = await moderator(), viewer = await colleague(buyer, 'viewer'), purchaser = await colleague(buyer, 'procurement');
  const form = (extra = {}) => ({ title: `Кабель для склада ${runId}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
    items: [{ name: 'Кабель ВВГнг 3x1,5', brand: 'Тест', specs: 'Материал жилы: медь', qty: '100', unit: 'm' }], ...extra });
  const wants = { warrantyMonths: 24, documents: ['passport', 'certificate'], supplierNeeds: 'Склад в городе покупателя, опыт поставок от года', criteria: ['lead', 'price'] };
  const save = async (extra, by = buyer) => { const x = await by.do('POST', 'requests', form(extra)); assert.equal(x.status, 201, JSON.stringify(x.body)); return x.body; };
  const asked = (r) => ({ warrantyMonths: r.warrantyMonths, documents: r.documents, supplierNeeds: r.supplierNeeds, criteria: r.criteria });
  const none = { warrantyMonths: null, documents: null, supplierNeeds: null, criteria: null };

  await check('a request without the new fields works as before and says nothing of them', async () => {
    const made = await save();
    assert.deepEqual([asked(made), made.files, made.responsible], [none, [], null]);
  });

  let open;
  await check('requirements are kept with the revision and reach the supplier; wrong values and contacts are refused by name', async () => {
    const made = await save(wants);
    assert.deepEqual(asked(made), { ...wants, documents: ['certificate', 'passport'] });
    for (const [extra, name] of [[{ warrantyMonths: 0 }, 'warrantyMonths'], [{ warrantyMonths: 121 }, 'warrantyMonths'], [{ warrantyMonths: '12' }, 'warrantyMonths'], [{ warrantyMonths: 1.5 }, 'warrantyMonths'], [{ documents: ['iso'] }, 'documents'], [{ documents: 'passport' }, 'documents'],
      [{ criteria: ['price', 'price'] }, 'criteria'], [{ criteria: ['best'] }, 'criteria'], [{ supplierNeeds: 'Звоните +7 700 123 45 67' }, 'supplierNeeds'], [{ supplierNeeds: 'x'.repeat(1001) }, 'supplierNeeds']]) {
      const x = await buyer.do('POST', 'requests', form(extra));
      assert.deepEqual([x.status, x.body.field], [400, name], JSON.stringify(extra));
    }
    assert.equal((await buyer.do('POST', `requests/${made.id}/publish`)).body.status, 'open');
    assert.deepEqual(asked((await first.do('GET', `feed/${made.id}`)).body), { ...wants, documents: ['certificate', 'passport'] });
    open = made.id;
  });

  await check('the public feed says nothing of the requirements, the files or the responsible person', async () => {
    const no = (await buyer.do('GET', `requests/${open}`)).body.publicNo, x = await fetch(`${origin}/v1/public/requests/${no}`).then((r) => r.text());
    assert.doesNotMatch(x, /warranty|supplierNeeds|criteria|documents|files|responsible|Склад в городе/);
  });

  await check('a change of the conditions is a new revision, and who has answered is told what changed', async () => {
    const offer = await first.do('PUT', `feed/${open}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '1000' }], requestRevision: 1 });
    assert.equal(offer.status, 200, JSON.stringify(offer.body));
    const was = (await buyer.do('GET', `requests/${open}`)).body;
    const revised = await buyer.do('POST', `requests/${open}/revisions`, form({ ...wants, warrantyMonths: 36, offersDueAt: was.offersDueAt }));
    assert.deepEqual([revised.status, revised.body.revision, revised.body.warrantyMonths], [200, 2, 36]);
    const seen = (await first.do('GET', `feed/${open}`)).body.changesSinceOffer;
    assert.deepEqual([seen.revision, seen.items, seen.terms], [1, [], ['warrantyMonths']]);
    const { rows: [{ warranty_months: before }] } = await owner.query('SELECT warranty_months FROM request_revisions WHERE request_id = $1 AND revision_no = 1', [open]);
    assert.equal(before, 24, 'the first revision stays as it was');
  });

  const paper = Buffer.from('Наименование;Количество\r\nКабель ВВГнг 3x1,5;100\r\n'), files = (id) => `/v1/companies/${buyer.id}/requests/${id}/files`;
  let draft, file;
  await check('files: only in an own draft, up to five, by what they are and not by the name', async () => {
    draft = (await save()).id;
    const x = await upload(buyer.who, files(draft), 'Спецификация.csv', paper);
    assert.equal(x.status, 201, JSON.stringify(x.body));
    file = x.body.items[0];
    assert.deepEqual([file.name, file.type, x.body.items.length], ['Спецификация.csv', 'csv', 1]);
    assert.equal((await upload(buyer.who, files(draft), 'ещё раз.csv', paper)).body.items.length, 1, 'the same file is kept once');
    assert.equal((await upload(buyer.who, files(draft), 'программа.pdf', Buffer.from('MZ\x90\x00 not a pdf'))).status, 422);
    assert.deepEqual((await upload(buyer.who, files(draft), 'звоните 87001234567.csv', Buffer.from('а;б\r\n1;2\r\n'))).body.field, 'fileName');
    for (let i = 2; i <= 5; i += 1) assert.equal((await upload(buyer.who, files(draft), `файл ${i}.csv`, Buffer.from(`а;б\r\n${i};${i}\r\n`))).status, 201);
    assert.equal((await upload(buyer.who, files(draft), 'шестой.csv', Buffer.from('а;б\r\n6;6\r\n'))).status, 409);
    const all = (await buyer.do('GET', `requests/${draft}/files`)).body.items;
    assert.equal(all.length, 5);
    for (const y of all.slice(1)) assert.equal((await buyer.do('DELETE', `requests/${draft}/files/${y.id}`)).status, 204);
    assert.equal((await upload(buyer.who, files(open), 'поздно.csv', paper)).status, 409, 'an open request keeps its files');
  });

  await check('files: nobody else reads, adds or removes them', async () => {
    for (const who of [stranger, first]) {
      assert.equal((await download(who.who, `/v1/companies/${who.id}/requests/${draft}/files/${file.id}`)).status, 404);
      assert.equal((await download(who.who, `${files(draft)}/${file.id}`)).status, 404);
      assert.ok([404, 409].includes((await upload(who.who, `/v1/companies/${who.id}/requests/${draft}/files`, 'чужой.csv', paper)).status));
      assert.ok([404, 409].includes((await call(who.who, 'DELETE', `/v1/companies/${who.id}/requests/${draft}/files/${file.id}`)).status));
    }
    await assert.rejects(app.query('SELECT * FROM request_files'), /permission denied/);
    assert.equal((await upload(viewer, files(draft), 'наблюдатель.csv', Buffer.from('в;г\r\n1;2\r\n'))).status, 403, 'a viewer does not change a request');
  });

  await check('files: a request with files waits for a person, then the supplier who sees the request reads them', async () => {
    assert.equal((await buyer.do('POST', `requests/${draft}/publish`)).body.status, 'pending_moderation', 'an approved company too: no filter reads a file');
    const waiting = (await call(mod, 'GET', '/v1/moderation/requests')).body.items.find((x) => x.id === draft);
    assert.deepEqual(waiting.files.map((x) => x.name), ['Спецификация.csv']);
    assert.equal((await download(mod, `/v1/moderation/requests/${draft}/files/${file.id}`)).text, paper.toString());
    assert.equal((await download(buyer.who, `/v1/moderation/requests/${draft}/files/${file.id}`)).status, 403);
    assert.equal((await call(mod, 'POST', `/v1/moderation/requests/${draft}/decision`, { decision: 'approve' })).body.status, 'open');
    assert.deepEqual((await first.do('GET', `feed/${draft}`)).body.files.map((x) => x.name), ['Спецификация.csv']);
    const got = await download(first.who, `/v1/companies/${first.id}/requests/${draft}/files/${file.id}`);
    assert.deepEqual([got.status, got.text, got.headers.get('x-content-type-options')], [200, paper.toString(), 'nosniff']);
    assert.match(got.headers.get('content-disposition'), /^attachment/);
    assert.equal((await download(mod, `/v1/moderation/requests/${draft}/files/${file.id}`)).status, 404, 'an open request is no longer the business of the moderator');
    assert.equal((await download(stranger.who, `/v1/companies/${stranger.id}/requests/${draft}/files/${file.id}`)).status, 404);
  });

  await check('files of a closed request are not for a supplier who was not asked', async () => {
    const closed = (await save({ visibility: 'invited' })).id;
    const kept = (await upload(buyer.who, files(closed), 'закрытая.csv', paper)).body.items[0];
    await buyer.do('POST', `requests/${closed}/publish`);
    await call(mod, 'POST', `/v1/moderation/requests/${closed}/decision`, { decision: 'approve' });
    assert.equal((await buyer.do('GET', `requests/${closed}`)).body.status, 'open');
    assert.equal((await download(first.who, `/v1/companies/${first.id}/requests/${closed}/files/${kept.id}`)).status, 404);
  });

  await check('the responsible person is one of the company who may buy; suppliers and strangers do not learn it', async () => {
    const people = (await buyer.do('GET', 'request-people')).body.items, me = people.find((x) => x.me);
    assert.equal(me.id, buyer.who.id);
    assert.equal((await buyer.do('PUT', `requests/${open}/responsible`, { person: me.id })).status, 204);
    assert.equal((await buyer.do('GET', 'requests')).body.items.find((x) => x.id === open).responsible.id, me.id);
    assert.equal((await buyer.do('GET', `requests/${open}`)).body.responsible.id, me.id);
    assert.deepEqual([(await buyer.do('PUT', `requests/${open}/responsible`, { person: first.who.id })).body.field, (await buyer.do('PUT', `requests/${open}/responsible`, { person: 'x' })).body.field], ['responsible', 'responsible']);
    assert.equal((await stranger.do('PUT', `requests/${open}/responsible`, { person: stranger.who.id })).status, 404);
    assert.equal((await first.do('GET', `feed/${open}`)).body.responsible, undefined);
    assert.equal((await buyer.do('GET', `requests/${open}`)).body.revision, 2, 'no new revision for an inner matter');
    assert.equal((await buyer.do('PUT', `requests/${open}/responsible`, { person: null })).status, 204);
    assert.ok(people.some((x) => x.id === purchaser.id) && !people.some((x) => x.id === viewer.id), 'who only looks is not offered');
    assert.equal((await buyer.do('PUT', `requests/${open}/responsible`, { person: purchaser.id })).status, 204);
    await owner.query('DELETE FROM service_roles WHERE company_id = $1 AND user_id = $2', [buyer.id, purchaser.id]); assert.equal((await buyer.do('GET', `requests/${open}`)).body.responsible, null, 'whoever may no longer buy is not named');
  });

  await check('a favourite supplier is the mark of one company', async () => {
    const { rows: [{ id }] } = await owner.query('INSERT INTO company_suppliers (buyer_company_id, supplier_company_id, request_id, added_by) VALUES ($1, $2, $3, $4) RETURNING id', [buyer.id, first.id, open, first.who.id]);
    assert.equal((await buyer.do('GET', 'suppliers')).body.items[0].favourite, false);
    assert.equal((await buyer.do('PUT', `suppliers/${id}/favourite`, { favourite: true })).status, 204);
    const card = (await buyer.do('GET', `suppliers/${id}`)).body;
    assert.deepEqual([(await buyer.do('GET', 'suppliers')).body.items[0].favourite, card.favourite, card.rating], [true, true, { count: 0, average: null }]);
    assert.equal((await buyer.do('PUT', `suppliers/${id}/favourite`, { favourite: 'yes' })).body.field, 'favourite');
    assert.equal((await stranger.do('PUT', `suppliers/${id}/favourite`, { favourite: false })).status, 404);
  });

  await check('goods asked for before: one row for a name and a unit, only of the own company', async () => {
    await save({ items: [{ name: 'кабель  ВВГнг 3x1,5', qty: '7.5', unit: 'm', specs: 'ГОСТ не указан' }, { name: 'Кабель ВВГнг 3x1,5', qty: '2', unit: 'pcs' }] });
    const goods = (await buyer.do('GET', 'request-goods')).body, metres = goods.items.filter((x) => x.unit === 'm');
    assert.equal(goods.left, 0);
    assert.deepEqual([metres.length, metres[0].qty, metres[0].specs, metres[0].times >= 4], [1, '7.5', 'ГОСТ не указан', true]);
    assert.equal(goods.items.filter((x) => x.unit === 'pcs').length, 1);
    assert.deepEqual((await stranger.do('GET', 'request-goods')).body, { left: 0, items: [] });
    assert.equal((await first.do('GET', 'request-goods')).status, 409, 'a supplier has none');
  });

  await check('the migration goes back and forth, requests stay', async () => {
    const count = async () => (await owner.query('SELECT count(*)::int AS n FROM purchase_requests')).rows[0].n, before = await count();
    await owner.query('BEGIN');
    await owner.query(readFileSync('migrations/rollback/124_buyer_workspace.down.sql', 'utf8'));
    assert.equal((await owner.query("SELECT to_regclass('request_files') AS x")).rows[0].x, null);
    await owner.query(readFileSync('migrations/124_buyer_workspace.sql', 'utf8'));
    await owner.query('COMMIT');
    assert.equal(await count(), before);
    assert.equal((await buyer.do('GET', `requests/${open}`)).body.revision, 2);
  });
  console.log(`Buyer workspace checks passed: ${passed}.`);
} finally {
  await owner.query('UPDATE invite_settings SET enabled = false').catch(() => {}); // the next suite may share the database
  api.kill();
  await app.end();
  await owner.end();
}