// TAP-149: an answer by a one-time link without an account - what is accepted, what is refused, who sees what, versions, files, the
// decision, taking it back, the rollback of 115. Synthetic data only; local database only. Starts the built API itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { undo126 } from './undo.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_GUESTS_TEST_PORT ?? 3082), origin = `http://127.0.0.1:${port}`, day = 86400_000;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl }), app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`guest-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}
async function call(who, method, path, body, headers = {}) {
  if (body === undefined && method !== 'GET') body = {};
  const form = body instanceof FormData;
  const response = await fetch(origin + path, { method, signal: AbortSignal.timeout(8000), headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
  const text = await response.text();
  let read; try { read = text ? JSON.parse(text) : undefined; } catch { read = text; }
  return { status: response.status, body: read, headers: response.headers };
}
async function company(label, sides) {
  const who = await user(label), made = await call(who, 'POST', '/v1/companies', { legalName: `ТЕСТ Гость ${label} ${runId}`, businessType: 'TOO', ...sides });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id, own = (method, path, body, by = who) => call(by, method, `/v1/companies/${id}/${path}`, body);
  assert.equal((await own('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' })).status, 200);
  await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]);
  await owner.query('COMMIT');
  if (sides.isSupplier) assert.equal((await own('PUT', 'supplier-profile', { categories: ['cables'] })).status, 200);
  return { who, id, name: `ТЕСТ Гость ${label} ${runId}`, do: own };
}

await owner.connect(); await app.connect();
const output = [];
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (chunk) => output.push(chunk)); api.stderr.on('data', (chunk) => output.push(chunk));
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(origin + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
  await owner.query('UPDATE invite_settings SET enabled = true; UPDATE deal_settings SET enabled = true');
  const buyer = await company('buyer', { isBuyer: true, isSupplier: false }), stranger = await company('stranger', { isBuyer: true, isSupplier: false }), seller = await company('seller', { isBuyer: false, isSupplier: true });
  const viewer = await user('viewer');
  await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'viewer')", [buyer.id, viewer.id]);
  await owner.query("INSERT INTO service_roles (company_id, service, user_id, role) VALUES ($1, 'rfq', $2, 'viewer') ON CONFLICT DO NOTHING", [buyer.id, viewer.id]);
  const publish = async () => {
    const made = await buyer.do('POST', 'requests', { title: `Электрика ${runId}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 5 * day).toISOString(), partialAllowed: true, visibility: 'invited',
      items: [['Кабель', true], ['Автомат', false], ['Гофра', true]].map(([name, analogsAllowed]) => ({ name, qty: '10', unit: 'm', analogsAllowed })) });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal((await buyer.do('POST', `requests/${made.body.id}/publish`)).body.status, 'open');
    return made.body.id;
  };
  const link = async (id) => (await buyer.do('POST', `requests/${id}/links`, { note: 'База' })).body.token;
  const key = () => randomBytes(32).toString('base64url');
  const look = (token, mine) => call(null, 'POST', '/v1/public/guest-answers/look', { token, ...(mine ? { key: mine } : {}) });
  const contact = { company: 'ТЕСТ Поставщик по ссылке', kind: 'seller', person: 'Тестовый человек', phone: '+7 700 000 00 09' };
  const answer = { items: [{ lineNo: 1, state: 'price', unitPriceMinor: '10000', analog: 'Кабель другой марки' }, { lineNo: 2, state: 'price', unitPriceMinor: '20000' }] };
  const send = (token, mine, extra = {}) => call(null, 'POST', '/v1/public/guest-answers/send', { token, key: mine, submission: randomUUID(), revision: 1, questions: 0, contact, answer, consent: true, ...extra });
  const id = await publish(), token = await link(id), mine = key();

  await check('switched off, a link shows what it always did, and nothing can be sent', async () => {
    assert.deepEqual([(await look(token)).status, (await look(token)).body.guest], [200, undefined]);
    assert.equal((await send(token, mine)).status, 404);
    assert.deepEqual((await buyer.do('GET', `requests/${id}/guest-answers`)).body, { enabled: false, items: [], questions: null });
    await owner.query('UPDATE guest_settings SET enabled = true');
    assert.equal((await look(token)).body.guest, true);
    for (const table of ['guest_settings', 'link_answers', 'link_answer_versions', 'link_answer_files', 'request_questionnaires']) await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/);
  });
  await check('nonsense is refused by name: a zero price, a foreign line, an unwanted equivalent, no consent, a number of a person', async () => {
    const bad = async (extra, field) => { const x = await send(token, mine, extra); assert.deepEqual([x.status, x.body.field], [400, field], JSON.stringify(x.body)); };
    const lines = (...items) => ({ answer: { items } });
    await bad(lines({ lineNo: 1, state: 'price', unitPriceMinor: '0' }), 'items.1.unitPriceMinor');
    await bad(lines({ lineNo: 9, state: 'none' }), 'items.1.lineNo');
    await bad(lines({ lineNo: 2, state: 'price', unitPriceMinor: '5', analog: 'другой' }), 'items.1.analog');
    await bad(lines({ lineNo: 1, state: 'none' }), 'items');
    await bad({ answer: { ...answer, deliveryCostMinor: '5' } }, 'deliveryCostMinor');
    await bad({ answer: { ...answer, validUntil: '2020-01-01' } }, 'validUntil');
    await bad({ consent: false }, 'consent');
    await bad({ contact: { ...contact, bin: '900101300000' } }, 'bin');
    await bad({ contact: { ...contact, phone: undefined } }, 'phone');
    await bad({ answer: { ...answer, comment: 'Пишите на t.me/primer' } }, 'comment');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM link_answers')).rows[0].n, 0);
  });

  let first;
  await check('two lines of three, the delivery unknown: accepted as an incomplete answer, sent again it is the same one', async () => {
    const submission = randomUUID(), sent = await send(token, mine, { submission });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    first = sent.body.answer;
    assert.deepEqual([first.no, first.version, first.body.items.map((x) => x.state), first.body.deliveryMode, first.body.deliveryCostMinor], [1, 1, ['price', 'price', 'unfilled'], null, null]);
    assert.equal((await send(token, mine, { submission })).body.answer.version, 1, 'the same submission adds nothing');
    const both = await Promise.all([0, 1].map(() => send(token, mine, { submission: '3f0f7a52-7a4b-4d0e-9d0a-0123456789ab' })));
    assert.deepEqual(both.map((x) => [x.status, x.body.answer.version]), [[200, 2], [200, 2]], 'neither do two at once');
    const { items: [seen] } = (await buyer.do('GET', `requests/${id}/guest-answers`)).body;
    assert.deepEqual([seen.contact.company, seen.contact.phone, seen.lacks], [contact.company, contact.phone, ['lines', 'delivery', 'vat', 'leadDays', 'validUntil']]);
    const kinds = (await call(buyer.who, 'GET', '/v1/rfq/notifications')).body.items.map((x) => x.kind);
    assert.equal(kinds.filter((x) => x === 'guest_answered').length, 2);
  });
  await check('without the key the link is dead, for a guest and for a company; a foreign key and a made-up link are the same', async () => {
    for (const [a, b] of [[token], [token, key()], [token, 'x'], ['made-up', mine], [key(), mine]]) assert.deepEqual([(await look(a, b)).status, (await look(a, b)).body.message], [404, 'Invitation not found']);
    assert.equal((await send(token, key())).status, 404);
    assert.equal((await seller.do('POST', 'request-links/accept', { token })).status, 404);
    assert.equal((await call(null, 'POST', '/v1/public/guest-answers/withdraw', { token, key: key() })).status, 404);
    assert.equal((await look(token, mine)).body.answer.version, 2);
    assert.equal((await look(token, mine)).body.answer.contact.company, contact.company);
  });
  await check('others see nothing: a stranger, another guest, a supplier; a viewer sees no phone', async () => {
    const other = await link(id), page = JSON.stringify((await look(other)).body);
    assert.ok(!page.includes(contact.company) && !page.includes('10000') && !page.includes(buyer.name));
    assert.equal((await stranger.do('GET', `requests/${id}/guest-answers`)).status, 404);
    assert.equal((await stranger.do('GET', `requests/${id}/guest-answers`, undefined, buyer.who)).status, 404);
    assert.equal((await call(null, 'GET', `/v1/companies/${buyer.id}/requests/${id}/guest-answers`)).status, 401);
    assert.ok(!JSON.stringify((await seller.do('GET', 'feed')).body).includes(id), 'a closed request stays closed');
    const { items: [seen] } = (await buyer.do('GET', `requests/${id}/guest-answers`, undefined, viewer)).body;
    assert.deepEqual(seen.contact, { company: contact.company, kind: 'seller' });
  });

  const file = (bytes, name, a = token, b = mine) => { const form = new FormData(); form.append('file', new Blob([bytes]), name); return call(null, 'POST', '/v1/public/guest-answers/files', form, { 'X-Klick-Link': a, 'X-Klick-Key': b }); };
  await check('a file is checked by its bytes, kept once, given to the buyer only and saved to the disk', async () => {
    const table = Buffer.from('Товар;Цена\nКабель;100\nАвтомат;200\n');
    const kept = await file(table, '..\\КП.csv');
    assert.deepEqual([kept.status, kept.body.files?.map((x) => [x.name, x.type])], [201, [['КП.csv', 'csv']]], JSON.stringify(kept.body));
    assert.equal((await file(table, 'ещё раз.csv')).body.files.length, 1);
    assert.equal((await file(Buffer.from('MZ\u0000\u0001 not a paper'), 'КП.pdf')).status, 422);
    assert.equal((await file(table, 'x.csv', token, key())).status, 404);
    const at = `requests/${id}/guest-answers/files/${kept.body.files[0].id}`, got = await buyer.do('GET', at);
    assert.deepEqual([got.status, got.headers.get('content-type'), got.headers.get('x-content-type-options')], [200, 'application/octet-stream', 'nosniff']);
    assert.match(got.headers.get('content-disposition'), /^attachment/);
    assert.equal((await stranger.do('GET', at)).status, 404);
  });

  const options = async () => (await buyer.do('GET', `requests/${id}/decision/options?maxDays=30`)).body;
  const whole = { items: [1, 2, 3].map((lineNo) => ({ lineNo, state: 'price', unitPriceMinor: '10000' })), deliveryMode: 'delivery', deliveryCostMinor: '50000', vat: 'included', leadDays: 3, validUntil: new Date(Date.now() + 9 * day).toISOString().slice(0, 10), paymentTerms: 'postpay', paymentDays: 10 };
  await check('an incomplete answer never enters the count; a full one does, as unverified, and its change makes a decision stale', async () => {
    const before = await options();
    assert.deepEqual([before.options.cheapest, before.answers, before.excluded], [null, 1, [{ supplierNo: 1001, reason: 'incomplete' }]]);
    assert.equal((await send(token, mine, { answer: whole })).status, 200);
    const now = await options();
    assert.deepEqual([now.options.cheapest.totalMinor, now.options.cheapest.suppliers.map((x) => x.supplierNo), now.options.cheapest.risks.includes('unverified')], ['350000', [1001], true]);
    const rules = { verified: false, noPrepay: false, pickup: false, maxDays: 30, analogs: [] };
    const saved = await buyer.do('POST', `requests/${id}/decision`, { kind: 'cheapest', rules, totalMinor: '350000' });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.decision.current, true);
    assert.ok(!JSON.stringify(saved.body.decision.body).includes(contact.company), 'a decision keeps the number, not the name');
    assert.equal((await buyer.do('GET', `requests/${id}/decision/1/report.pdf?lang=kk`)).status, 200);
    assert.equal((await send(token, mine, { answer: { ...whole, leadDays: 4 } })).body.answer.version, 4);
    assert.equal((await buyer.do('GET', `requests/${id}/decision`)).body.decision.current, false);
  });

  await check('the questions of the buyer: every kind, a must, a change of them refuses the answer to the old ones', async () => {
    const put = (items, by) => buyer.do('PUT', `requests/${id}/questions`, { items }, by);
    const items = [{ kind: 'yes_no', label: 'Есть сертификат?', must: true }, { kind: 'choice', label: 'Упаковка', must: false, options: ['Бухта', 'Барабан'] }, { kind: 'many', label: 'Документы', must: false, options: ['Паспорт', 'Сертификат'] }, { kind: 'number', label: 'Запас, м', must: false }, { kind: 'date', label: 'Дата отгрузки', must: false }, { kind: 'text', label: 'Страна', must: false }];
    assert.equal((await put(items, viewer)).status, 403);
    assert.equal((await stranger.do('PUT', `requests/${id}/questions`, { items })).status, 404);
    assert.equal((await put([{ kind: 'choice', label: 'Один ответ', must: true, options: ['a'] }])).body.field, 'items.1.options');
    assert.equal((await put([{ kind: 'text', label: 'Звоните +7 700 000 00 01', must: true }])).body.reason, 'contacts');
    const { body } = await put(items);
    assert.deepEqual([body.version, (await put(items)).body.version], [1, 1], 'the same questions are no change');
    assert.equal((await send(token, mine, { answer: whole })).status, 409);
    const said = (answers) => send(token, mine, { questions: 1, answer: { ...whole, answers } });
    assert.equal((await said([])).body.field, 'answers.q1');
    assert.equal((await said([{ id: 'q1', value: 'yes' }, { id: 'q2', value: 'Ящик' }])).body.field, 'answers.q2');
    const good = [{ id: 'q1', value: 'yes' }, { id: 'q2', value: 'Бухта' }, { id: 'q3', value: ['Паспорт'] }, { id: 'q4', value: '120.5' }, { id: 'q5', value: '2027-01-10' }, { id: 'q6', value: 'Казахстан' }];
    assert.deepEqual((await said(good)).body.answer?.body.answers, good);
  });
  await check('a new revision of the request: the old answer is out of date, and an answer to the old one is refused', async () => {
    const r = (await buyer.do('GET', `requests/${id}`)).body;
    const changed = await buyer.do('POST', `requests/${id}/revisions`, { title: r.title, categoryCode: 'cables', neededBy: r.neededBy, offersDueAt: r.offersDueAt, partialAllowed: true, items: ['Кабель', 'Автомат', 'Гофра'].map((name) => ({ name, qty: '20', unit: 'm', analogsAllowed: true })) });
    assert.ok(changed.status < 300, JSON.stringify(changed.body));
    assert.deepEqual((await options()).excluded, [{ supplierNo: 1001, reason: 'outdated' }]);
    const late = await send(token, mine, { questions: 1, answer: whole });
    assert.deepEqual([late.status, late.body.message], [409, 'REQUEST_REVISION_CHANGED']);
    assert.equal((await look(token, mine)).body.revision, 2);
  });
  await check('refusing to answer names a reason and is no offer', async () => {
    const t = await link(id), k = key(), sent = await send(t, k, { revision: 2, questions: 1, answer: { decline: { reason: 'no_stock' } }, contact: undefined, consent: undefined });
    assert.deepEqual([sent.status, sent.body.answer.no, sent.body.answer.body.decline], [200, 2, { reason: 'no_stock' }], JSON.stringify(sent.body));
    assert.deepEqual(sent.body.answer.contact, {}, 'who only refuses leaves no contacts');
    assert.equal((await options()).answers, 1);
  });
  await check('taken back: the person, the prices and the files are gone, the number stays, the link does not open again', async () => {
    assert.equal((await call(null, 'POST', '/v1/public/guest-answers/withdraw', { token, key: mine })).status, 204);
    const { rows: [x] } = await owner.query('SELECT contact, withdrawn_at IS NOT NULL AS gone, (SELECT count(*) FROM link_answer_versions v WHERE v.answer_id = a.id)::int AS v, (SELECT count(*) FROM link_answer_files f WHERE f.answer_id = a.id)::int AS f FROM link_answers a WHERE no = 1 AND request_id = $1', [id]);
    assert.deepEqual(x, { contact: null, gone: true, v: 0, f: 0 });
    assert.equal((await look(token, mine)).status, 404);
    assert.equal((await send(token, mine, { revision: 2, questions: 1 })).status, 404);
    assert.deepEqual((await buyer.do('GET', `requests/${id}/guest-answers`)).body.items.map((g) => [g.no, Boolean(g.withdrawnAt), g.contact]).at(0), [1, true, null]);
  });
  await check('expired and revoked links refuse a first answer; one that was given in time can be changed until the offers close', async () => {
    const late = await link(id), kept = await link(id), k = key(), print = (x) => createHash('sha256').update(x).digest(), body = { revision: 2, questions: 1, answer: { decline: { reason: 'time' } } };
    assert.equal((await send(kept, k, body)).status, 200);
    await owner.query("UPDATE request_links SET expires_at = now() - interval '1 minute' WHERE token_hash = ANY($1)", [[print(late), print(kept)]]);
    assert.equal((await send(late, key(), body)).status, 404);
    assert.equal((await send(kept, k, body)).body.answer.version, 2);
    await owner.query('UPDATE request_links SET revoked_at = now() WHERE token_hash = $1', [print(kept)]);
    assert.equal((await send(kept, k, body)).status, 404);
  });
  await check('too many sendings from one address are held back', async () => {
    let status = 200;
    for (let i = 0; i < 80 && status !== 429; i += 1) status = (await send('made-up', key())).status;
    assert.equal(status, 429);
    assert.equal((await call(null, 'POST', '/v1/public/guest-answers/files/drop', { token: 'made-up', key: key(), file: randomUUID() })).status, 429, 'taking a file away is counted as well');
    await owner.query('DELETE FROM auth_rate_limits'); // the next suite may share the database and the address
  });
  await check('the rollback of 115 takes the answers by links away and leaves requests, links and decisions; it can be put back', async () => {
    const count = async () => (await owner.query('SELECT (SELECT count(*) FROM purchase_requests)::int AS r, (SELECT count(*) FROM request_links)::int AS l, (SELECT count(*) FROM purchase_decisions)::int AS d')).rows[0], before = await count();
    await owner.query('BEGIN');
    await undo126(owner);
    await owner.query(readFileSync(new URL('../migrations/rollback/115_guest_answers.down.sql', import.meta.url), 'utf8'));
    assert.equal((await owner.query("SELECT to_regclass('link_answers') AS x")).rows[0].x, null);
    assert.deepEqual(await count(), before);
    await owner.query(readFileSync(new URL('../migrations/115_guest_answers.sql', import.meta.url), 'utf8'));
    await owner.query('ROLLBACK');
  });
  console.log(`${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().split('\n').filter((x) => x.includes('rror')).slice(-5).join('\n'));
  throw error;
} finally {
  await owner.query('UPDATE guest_settings SET enabled = false; UPDATE invite_settings SET enabled = false; UPDATE deal_settings SET enabled = false').catch(() => {});
  api.kill();
  await owner.end(); await app.end();
}
