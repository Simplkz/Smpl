// TAP-105: closed requests, the buyer's own suppliers and one-time links. Synthetic data only; local database only.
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
const port = Number(process.env.SMPL_INVITES_TEST_PORT ?? 3044);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
const fingerprint = (token) => createHash('sha256').update(token).digest();

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`invites-${label}-${runId}-${randomUUID().slice(0, 4)}@example.test`]);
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
  const made = await call(who, 'POST', '/v1/companies', { legalName: `Закрытая ${label} ${runId}`, businessType: 'TOO', ...sides });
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
  return { who, id, name: `Закрытая ${label} ${runId}`, do: own };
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
  // Another section in the profile: only an invitation can show it a request for cables.
  const known = await company('known', { isBuyer: false, isSupplier: true }, ['breakers']);
  const matching = await company('matching', { isBuyer: false, isSupplier: true });
  const draft = async (from, extra = {}) => {
    const made = await from.do('POST', 'requests', { title: `Кабель для своих ${runId}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10),
      offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '100', unit: 'm' }], ...extra });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return made.body;
  };
  const publish = async (from, extra) => {
    const { id, publicNo } = await draft(from, extra);
    assert.equal((await from.do('POST', `requests/${id}/publish`)).body.status, 'open');
    return { id, publicNo };
  };
  const offer = (from, request) => from.do('PUT', `feed/${request}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(),
    items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '1000' }] });
  const link = async (request, note = 'Кабельная база', from = buyer) => {
    const made = await from.do('POST', `requests/${request}/links`, { note });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    return made.body;
  };
  const look = (who, token) => call(who, 'POST', '/v1/request-links/look', { token });
  const accept = (from, token, by) => from.do('POST', 'request-links/accept', { token }, by);

  await check('off by default: every address answers 404 and closed requests work as before', async () => {
    const r = await publish(buyer, { visibility: 'invited' });
    assert.equal((await call(buyer.who, 'GET', '/v1/companies')).body.invites, false);
    for (const [who, method, path, body] of [[buyer, 'GET', 'suppliers'], [buyer, 'GET', `requests/${r.id}/invitations`], [buyer, 'POST', `requests/${r.id}/links`, { note: 'База' }],
      [known, 'GET', 'inviting-buyers'], [known, 'POST', 'request-links/accept', { token: 'x' }]]) assert.equal((await who.do(method, path, body)).status, 404, path);
    assert.equal((await look(known.who, 'x')).status, 404);
  });
  await owner.query('UPDATE invite_settings SET enabled = true');

  const closed = await publish(buyer, { visibility: 'invited' });
  const inFeed = async (from, id) => (await Promise.all(['matching', 'invited'].map((scope) => from.do('GET', `feed?scope=${scope}`)))).flatMap((x) => x.body.items).some((x) => x.id === id);
  let first;

  await check('a closed request: not in the public list, not in the feed, no notice, no page, no offer for others', async () => {
    assert.equal((await call(buyer.who, 'GET', '/v1/companies')).body.invites, true);
    const open = await publish(buyer);
    assert.equal(await inFeed(matching, open.id), true, 'an open one is there as before');
    assert.equal(await inFeed(matching, closed.id), false);
    assert.equal((await matching.do('GET', `feed/${closed.id}`)).status, 404);
    assert.equal((await offer(matching, closed.id)).status, 404);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM rfq_notifications WHERE request_id = $1 AND company_id <> $2', [closed.id, buyer.id])).rows[0].n, 0);
    const listed = await call(null, 'GET', '/v1/public/requests');
    assert.equal(listed.status, 200);
    assert.ok(listed.body.items.some((x) => x.publicNo === open.publicNo), 'the open one is public');
    assert.ok(!listed.body.items.some((x) => x.publicNo === closed.publicNo));
    assert.equal((await call(null, 'GET', `/v1/public/requests/${closed.publicNo}`)).status, 404);
  });

  await check('the link: shown once, kept as a fingerprint, no contacts in the mark, not longer than the request', async () => {
    first = await link(closed.id);
    assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
    const { rows: [kept] } = await owner.query('SELECT * FROM request_links WHERE id = $1', [first.id]);
    assert.ok(kept.token_hash.equals(fingerprint(first.token)));
    const board = await buyer.do('GET', `requests/${closed.id}/invitations`);
    assert.ok(!JSON.stringify([kept.note, board.body]).includes(first.token));
    assert.deepEqual(board.body.links.map((x) => [x.note, x.state]), [['Кабельная база', 'waiting']]);
    assert.ok(Date.parse(first.expiresAt) - Date.now() <= 3 * day, 'the request ends before seven days');
    for (const note of ['', 'пишите на a@b.kz', '+7 700 000 00 01', 'x'.repeat(101)]) {
      const refused = await buyer.do('POST', `requests/${closed.id}/links`, { note });
      assert.deepEqual([refused.status, refused.body.field], [400, 'note'], note);
    }
    const drafted = await draft(buyer);
    assert.equal((await buyer.do('POST', `requests/${drafted.id}/links`, { note: 'База' })).status, 409, 'nothing to open before publication');
  });

  await check('looking at the link tells the section and the time, not the buyer and not the title; a guest sees nothing', async () => {
    const seen = await look(known.who, first.token);
    assert.equal(seen.status, 200);
    assert.deepEqual(Object.keys(seen.body).sort(), ['categoryCode', 'expiresAt', 'offersDueAt', 'publicNo']);
    assert.equal((await look(null, first.token)).status, 401);
    assert.equal(await inFeed(known, closed.id), false, 'a look opens nothing');
    assert.equal((await known.do('GET', `feed/${closed.id}`)).status, 404);
  });

  await check('roles: a viewer invites nobody and accepts nothing; a buyer company cannot accept; a foreign company is closed', async () => {
    const viewer = await colleague(buyer, 'viewer');
    assert.equal((await buyer.do('GET', 'suppliers', undefined, viewer)).status, 200);
    assert.equal((await buyer.do('POST', `requests/${closed.id}/links`, { note: 'База' }, viewer)).status, 403);
    assert.equal((await buyer.do('DELETE', `request-links/${first.id}`, undefined, viewer)).status, 403);
    assert.equal((await accept(known, first.token, await colleague(known, 'viewer'))).status, 403);
    assert.equal((await accept(stranger, first.token)).status, 409);
    assert.ok([403, 404].includes((await known.do('GET', 'inviting-buyers', undefined, stranger.who)).status));
    for (const [method, path, body] of [['GET', `requests/${closed.id}/invitations`], ['POST', `requests/${closed.id}/links`, { note: 'База' }], ['DELETE', `request-links/${first.id}`],
      ['PUT', `requests/${closed.id}/invitations/${randomUUID()}`]]) assert.equal((await stranger.do(method, path, body)).status, 404, `${method} ${path}`);
  });

  await check('accepting opens this one request, once; the supplier is on the list of this buyer only', async () => {
    const other = await publish(buyer, { visibility: 'invited' });
    // Pressed twice at the same moment: it works once.
    const both = await Promise.all([accept(known, first.token), accept(known, first.token)]);
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 404]);
    assert.equal(both.find((x) => x.status === 200).body.requestId, closed.id);
    assert.equal((await accept(matching, first.token)).status, 404, 'a used link is an unknown one');
    assert.equal(await inFeed(known, closed.id), true);
    assert.equal((await known.do('GET', `feed/${closed.id}`)).status, 200);
    assert.equal((await known.do('GET', `feed/${other.id}`)).status, 404, 'another closed request of the same buyer stays closed');
    const list = (await buyer.do('GET', 'suppliers')).body.items;
    assert.deepEqual(list.map((x) => [x.name, x.invitations]), [[known.name, 1]]);
    assert.deepEqual((await stranger.do('GET', 'suppliers')).body.items, []);
    const buyers = (await known.do('GET', 'inviting-buyers')).body.items;
    assert.deepEqual(buyers.map((x) => x.publicNo), [closed.publicNo]);
    assert.ok(!JSON.stringify(buyers).includes(buyer.name), 'the buyer is not named');
  });

  await check('revoked, expired, malformed, of a finished request or of a blocked buyer: the same 404', async () => {
    const r = await publish(buyer, { visibility: 'invited' });
    const revoked = await link(r.id), expired = await link(r.id), finished = await link(r.id);
    assert.equal((await buyer.do('DELETE', `request-links/${revoked.id}`)).status, 204);
    await owner.query("UPDATE request_links SET expires_at = now() - interval '1 second' WHERE id = $1", [expired.id]);
    const states = (await buyer.do('GET', `requests/${r.id}/invitations`)).body.links.map((x) => x.state).sort();
    assert.deepEqual(states, ['expired', 'revoked', 'waiting']);
    await owner.query("INSERT INTO company_blocks (company_id, reason) VALUES ($1, 'Проверка')", [buyer.id]);
    assert.equal((await look(matching.who, finished.token)).status, 404, 'a blocked buyer invites nobody');
    assert.equal((await accept(matching, finished.token)).status, 404);
    await owner.query('DELETE FROM company_blocks WHERE company_id = $1', [buyer.id]);
    assert.equal((await look(matching.who, finished.token)).status, 200);
    assert.equal((await buyer.do('POST', `requests/${r.id}/cancel`)).status, 200);
    const answers = [];
    for (const token of [revoked.token, expired.token, finished.token, 'made-up', randomBytes(32).toString('base64url')]) answers.push(await look(matching.who, token), await accept(matching, token));
    for (const x of answers) assert.deepEqual([x.status, x.body.message], [404, 'Invitation not found']);
    assert.equal((await matching.do('POST', 'request-links/accept', { token: 5 })).status, 400);
    assert.equal((await buyer.do('DELETE', `request-links/${first.id}`)).status, 409, 'a used link is not revoked: the invitation is taken back');
  });

  await check('inviting an own supplier again and taking it back; after an offer the invitation stays', async () => {
    const r = await publish(buyer, { visibility: 'invited' });
    const [{ id }] = (await buyer.do('GET', 'suppliers')).body.items;
    const state = async () => (await buyer.do('GET', `requests/${r.id}/invitations`)).body.suppliers.map((x) => x.state);
    assert.deepEqual(await state(), ['none']);
    for (let i = 0; i < 2; i += 1) assert.equal((await buyer.do('PUT', `requests/${r.id}/invitations/${id}`)).status, 204);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM rfq_notifications WHERE request_id = $1 AND kind = 'request_invited' AND recipient_id = $2", [r.id, known.who.id])).rows[0].n, 1);
    assert.deepEqual(await state(), ['invited']);
    assert.equal((await known.do('GET', `feed/${r.id}`)).status, 200);
    assert.deepEqual(await state(), ['seen']);
    assert.equal((await buyer.do('DELETE', `requests/${r.id}/invitations/${id}`)).status, 204);
    assert.equal((await known.do('GET', `feed/${r.id}`)).status, 404);
    assert.equal((await offer(known, r.id)).status, 404);
    assert.equal((await buyer.do('PUT', `requests/${r.id}/invitations/${id}`)).status, 204);
    assert.equal((await offer(known, r.id)).status, 200);
    assert.deepEqual(await state(), ['answered']);
    assert.equal((await buyer.do('DELETE', `requests/${r.id}/invitations/${id}`)).status, 409);
    const foreign = await publish(stranger, { visibility: 'invited' });
    assert.equal((await stranger.do('PUT', `requests/${foreign.id}/invitations/${id}`)).status, 404, "another buyer cannot use somebody's list");
  });

  await check('a mixed request: everybody it suits and the own supplier outside the section', async () => {
    const r = await publish(buyer);
    const [{ id }] = (await buyer.do('GET', 'suppliers')).body.items;
    assert.equal(await inFeed(known, r.id), false);
    assert.equal((await buyer.do('PUT', `requests/${r.id}/invitations/${id}`)).status, 204);
    assert.equal(await inFeed(known, r.id), true);
    assert.equal(await inFeed(matching, r.id), true);
  });

  await check('the operator does not add anybody to a closed request', async () => {
    await assert.rejects(async () => {
      await owner.query('BEGIN');
      try {
        await owner.query("SELECT set_config('smpl.user_id', $1, true)", [stranger.who.id]);
        await owner.query("CREATE OR REPLACE FUNCTION rfq_operator_request(request uuid) RETURNS purchase_requests LANGUAGE sql AS 'SELECT p FROM public.purchase_requests p WHERE id = request'");
        await owner.query('SELECT rfq_invite_supplier($1, $2)', [closed.id, matching.id]);
      } finally { await owner.query('ROLLBACK'); }
    }, (error) => error.code === 'SM146');
  });

  await check('TAP-153: the card says who stated each fact; a former agreement shows the name only', async () => {
    const [{ id }] = (await buyer.do('GET', 'suppliers')).body.items;
    const card = async () => (await buyer.do('GET', `suppliers/${id}`)).body;
    const seen = await card();
    assert.deepEqual([seen.name, seen.klick.verified, seen.klick.verifiedAt, seen.profileShared, seen.profile.categories, seen.own.cooperation, seen.checks], [known.name, false, null, true, ['breakers'], 'new', []]);
    const facts = JSON.stringify(seen);
    // The whole phone in any spelling: three digits alone also come up in a random id or a time (CI, 29.12.2026).
    assert.doesNotMatch(facts, /7\D{0,3}700\D{0,3}000\D{0,3}00\D{0,3}01/, 'the phone');
    for (const secret of ['example.test', 'manager', '"bin"', known.id]) assert.ok(!facts.includes(secret), secret);
    await owner.query('UPDATE company_suppliers SET profile_shared = false WHERE id = $1', [id]);
    const former = await card(), [hidden] = (await buyer.do('GET', 'suppliers')).body.items;
    assert.deepEqual([hidden.cityCode, hidden.categories], [null, []], 'the list keeps to the agreement as well');
    assert.deepEqual([former.profileShared, former.profile, former.name], [false, null, known.name]);
    await owner.query('UPDATE company_suppliers SET profile_shared = true WHERE id = $1', [id]);
    const [open] = (await buyer.do('GET', 'suppliers')).body.items;
    assert.deepEqual([open.cityCode, open.categories], ['aktobe', ['breakers']]);
  });

  await check('TAP-153: the history is of this buyer only, with a refusal and its reason', async () => {
    const [{ id }] = (await buyer.do('GET', 'suppliers')).body.items;
    const before = (await buyer.do('GET', `suppliers/${id}`)).body;
    assert.equal(before.counts.answered, 1);
    assert.equal(before.counts.requests, before.history.length);
    const [answered] = before.history.filter((x) => x.state === 'answered');
    await owner.query("UPDATE request_invitations SET invited_at = (SELECT created_at FROM offers WHERE request_id = $1 AND supplier_company_id = $2) - interval '150 minutes' WHERE request_id = $1 AND supplier_company_id = $2", [answered.requestId, known.id]);
    const timed = (await buyer.do('GET', `suppliers/${id}`)).body.history;
    assert.equal(timed.find((x) => x.requestId === answered.requestId).minutes, 150);
    assert.ok(timed.filter((x) => x.state !== 'answered').every((x) => x.minutes === null), 'no answer, no time');
    const foreign = await publish(stranger, { visibility: 'invited', title: `Чужая закупка ${runId}` });
    assert.equal((await accept(known, (await link(foreign.id, 'База', stranger)).token)).status, 200);
    assert.equal((await offer(known, foreign.id)).status, 200);
    const after = (await buyer.do('GET', `suppliers/${id}`)).body;
    assert.deepEqual([after.counts, JSON.stringify(after).includes('Чужая закупка')], [before.counts, false]);
    const [theirs] = (await stranger.do('GET', 'suppliers')).body.items;
    assert.deepEqual((await stranger.do('GET', `suppliers/${theirs.id}`)).body.history.map((x) => [x.publicNo, x.state]), [[foreign.publicNo, 'answered']]);
    await owner.query('UPDATE deal_settings SET enabled = true');
    try {
      await owner.query("INSERT INTO request_declines (request_id, supplier_company_id, revision_no, reason, declined_by) SELECT id, $2, current_revision, 'deadline', $3 FROM purchase_requests WHERE id = $1", [closed.id, known.id, known.who.id]);
      const x = (await buyer.do('GET', `suppliers/${id}`)).body;
      assert.equal(x.counts.declined, 1);
      assert.deepEqual(x.history.filter((r) => r.requestId === closed.id).map((r) => [r.state, r.reason]), [['declined', 'deadline']]);
    } finally {
      await owner.query('DELETE FROM request_declines WHERE request_id = $1', [closed.id]);
      await owner.query('UPDATE deal_settings SET enabled = false');
    }
    assert.equal((await stranger.do('DELETE', `suppliers/${theirs.id}`)).status, 204);
  });

  await check("TAP-153: the buyer's mark and its own register checks: rights, fields, a number in the address, nothing for the supplier", async () => {
    const [{ id }] = (await buyer.do('GET', 'suppliers')).body.items, at = `suppliers/${id}`;
    const mark = { cooperation: 'active', supplierKind: 'dealer', supplierNote: 'Возит по средам' };
    assert.equal((await buyer.do('PUT', at, mark)).status, 204);
    const today = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10), tomorrow = new Date(Date.now() + 29 * 3600_000).toISOString().slice(0, 10);
    const entry = { register: 'Выдуманный реестр', registerUrl: 'https://register.example.test/search', result: 'not_found', checkedOn: today };
    const made = await buyer.do('POST', `${at}/checks`, entry);
    assert.equal(made.status, 201);
    const seen = (await buyer.do('GET', at)).body;
    assert.deepEqual([seen.own.cooperation, seen.own.kind, seen.own.note], ['active', 'dealer', 'Возит по средам']);
    assert.deepEqual(seen.checks, [{ id: made.body.id, register: 'Выдуманный реестр', url: entry.registerUrl, result: 'not_found', checkedOn: today }]);
    const [row] = (await buyer.do('GET', 'suppliers')).body.items;
    assert.deepEqual([row.cooperation, row.kind, row.checkedOn, row.answers], ['active', 'dealer', today, 1]);
    for (const [change, field, reason] of [[{ register: '' }, 'register'], [{ register: 'a@b.kz реестр' }, 'register', 'contacts'], [{ registerUrl: 'javascript:alert(1)' }, 'registerUrl'], [{ registerUrl: 'https://x.test/?q=000000000000' }, 'registerUrl', 'number'],
      [{ result: 'reliable' }, 'result'], [{ checkedOn: tomorrow }, 'checkedOn'], [{ checkedOn: '2026-02-31' }, 'checkedOn'], [{ extra: '1' }, 'extra']]) {
      const refused = await buyer.do('POST', `${at}/checks`, { ...entry, ...change });
      assert.deepEqual([refused.status, refused.body.field, refused.body.reason], [400, field, reason], JSON.stringify(change));
    }
    for (const [change, field] of [[{ cooperation: 'best' }, 'cooperation'], [{ supplierKind: 'factory' }, 'supplierKind'], [{ supplierNote: '+7 700 000 00 01' }, 'supplierNote']]) assert.deepEqual([(await buyer.do('PUT', at, { ...mark, ...change })).body.field], [field]);
    const viewer = await colleague(buyer, 'viewer');
    assert.equal((await buyer.do('GET', at, undefined, viewer)).status, 200);
    for (const [method, path, body] of [['PUT', at, mark], ['POST', `${at}/checks`, entry], ['DELETE', `${at}/checks/${made.body.id}`]]) {
      assert.equal((await buyer.do(method, path, body, viewer)).status, 403, `${method} by a viewer`);
      assert.equal((await stranger.do(method, path, body)).status, 404, `${method} by another company`);
    }
    assert.equal((await stranger.do('GET', at)).status, 404);
    for (const path of ['inviting-buyers', 'reviews', 'supplier-profile']) assert.ok(!JSON.stringify((await known.do('GET', path)).body ?? {}).includes('Возит по средам'), path);
    assert.equal((await buyer.do('DELETE', `${at}/checks/${made.body.id}`)).status, 204);
    assert.equal((await buyer.do('DELETE', `${at}/checks/${made.body.id}`)).status, 404);
    await assert.rejects(app.query('SELECT * FROM supplier_checks'), /permission denied/);
    for (const inner of ["supplier_own(gen_random_uuid(), 'read')", 'supplier_history(gen_random_uuid(), gen_random_uuid())']) await assert.rejects(app.query(`SELECT ${inner}`), /permission denied/);
  });

  await check('the way out: the supplier leaves or the buyer removes it; unanswered requests close, a sent offer stays', async () => {
    const { rows: [answered] } = await owner.query('SELECT request_id FROM offers WHERE supplier_company_id = $1', [known.id]);
    const [{ id }] = (await known.do('GET', 'inviting-buyers')).body.items;
    assert.equal((await matching.do('DELETE', `inviting-buyers/${id}`)).status, 404);
    assert.equal((await known.do('DELETE', `inviting-buyers/${id}`)).status, 204);
    assert.deepEqual((await buyer.do('GET', 'suppliers')).body.items, []);
    assert.equal((await known.do('GET', `feed/${closed.id}`)).status, 404);
    assert.equal((await known.do('GET', `feed/${answered.request_id}`)).status, 200);
    const again = await link(closed.id, 'Ещё раз');
    assert.equal((await accept(known, again.token)).status, 200);
    const [mine] = (await buyer.do('GET', 'suppliers')).body.items;
    assert.equal((await stranger.do('DELETE', `suppliers/${mine.id}`)).status, 404);
    assert.equal((await buyer.do('DELETE', `suppliers/${mine.id}`)).status, 204);
    assert.equal((await known.do('GET', `feed/${closed.id}`)).status, 404);
  });

  await check('the purpose is told to suppliers and is fixed by publication; a guest does not see it', async () => {
    const made = await draft(buyer, { purpose: 'budget' });
    assert.equal(made.purpose, 'budget');
    assert.equal((await buyer.do('POST', `requests/${made.id}/publish`)).status, 200);
    assert.equal((await matching.do('GET', `feed/${made.id}`)).body.purpose, 'budget');
    assert.ok(!('purpose' in (await call(null, 'GET', `/v1/public/requests/${made.publicNo}`)).body));
    assert.equal((await draft(buyer)).purpose, 'purchase');
    const wrong = await buyer.do('POST', 'requests', { title: 'Кабель', categoryCode: 'cables', neededBy: made.neededBy, offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Кабель', qty: '1', unit: 'm' }], purpose: 'tender' });
    assert.deepEqual([wrong.status, wrong.body.field], [400, 'purpose']);
    const { title, neededBy, offersDueAt } = made;
    assert.equal((await buyer.do('POST', `requests/${made.id}/revisions`, { title, categoryCode: 'cables', neededBy, offersDueAt, items: [{ name: 'Кабель', qty: '1', unit: 'm' }], purpose: 'purchase' })).status, 409);
  });

  await check('the application role has no way past the functions; tokens are not in the log', async () => {
    for (const table of ['invite_settings', 'company_suppliers', 'request_links']) await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/);
    for (const inner of ['invites_request(gen_random_uuid())', 'invites_buyer(\'read\')', "invite_open('\\x00')"]) await assert.rejects(app.query(`SELECT ${inner}`), /permission denied/);
    assert.ok(!Buffer.concat(output).toString().includes(first.token));
  });

  await check('the rollback takes back exactly this and runs again', async () => {
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    await owner.query('BEGIN');
    try {
      await undo126(owner);
      await owner.query(read('../migrations/rollback/118_supplier_answers_time.down.sql'));
      await owner.query(read('../migrations/rollback/117_supplier_cards.down.sql')); // it stands on the list of 098
      await owner.query(read('../migrations/rollback/115_guest_answers.down.sql')); // it stands on the links of 098
      await owner.query(read('../migrations/rollback/098_closed_requests.down.sql'));
      assert.equal((await owner.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'purchase_requests' AND column_name = 'purpose'")).rows[0].n, 0);
      assert.equal((await owner.query('SELECT visibility FROM purchase_requests WHERE id = $1', [closed.id])).rows[0].visibility, 'invited');
      await owner.query(read('../migrations/098_closed_requests.sql'));
      assert.equal((await owner.query('SELECT invites_enabled() AS x')).rows[0].x, false);
    } finally { await owner.query('ROLLBACK'); }
  });
  console.log(`invites: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-2000));
  throw error;
} finally {
  api.kill();
  await owner.query('UPDATE invite_settings SET enabled = false').catch(() => {}); // the next suite may share the database
  await Promise.allSettled([owner.end(), app.end()]);
}
