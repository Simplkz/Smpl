// TAP-192: the figures of the business (migration 127): counters without a person, marks of a company, one purchase counted once, the pilot
// criteria, prices and costs, the founder's journal that is never rewritten, access of a founder only, the rollback.
// Synthetic data only; local database only. Starts the built API itself.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_GROWTH_TEST_PORT ?? 3101), origin = `http://127.0.0.1:${port}`, day = 86400_000;
const run = randomUUID().slice(0, 8).replace(/\d/g, (d) => 'ghijklmnop'[Number(d)]);
const owner = new pg.Client({ connectionString: ownerUrl }), app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }

const output = [];
await owner.connect(); await app.connect();
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (x) => output.push(x)); api.stderr.on('data', (x) => output.push(x));
const pilotBefore = (await owner.query('SELECT company_id, joined_at FROM pilot_companies')).rows;
try {
  for (const until = Date.now() + 15000; !(await fetch(origin + '/health/ready').then((r) => r.ok, () => false)); await delay(200)) if (api.exitCode !== null || Date.now() > until) assert.fail('API did not start: ' + Buffer.concat(output));
  await owner.query('DELETE FROM pilot_companies');

  const call = async (who, method, path, body) => {
    const r = await fetch(origin + path, { method, headers: { Origin: origin, ...(who ? { Cookie: `smpl_session=${who.token}` } : {}), ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const ok = async (...x) => { const r = await call(...x); assert.ok(r.status < 300, `${x[1]} ${x[2]} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const person = async (label) => {
    const token = randomBytes(32).toString('base64url'), hash = createHash('sha256').update(token).digest(), email = `growth-${label}-${run}@example.test`;
    const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [email]);
    await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
    return { id, token, hash, email };
  };
  const moderator = async (label, founder) => {
    const who = await person(label);
    await owner.query('INSERT INTO platform_moderators (user_id, founder) VALUES ($1, $2)', [who.id, founder]);
    await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [who.id]);
    await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [who.hash, who.id]);
    return who;
  };
  const company = async (label, sides) => {
    const who = await person(label), { id } = await ok(who, 'POST', '/v1/companies', { legalName: `ТЕСТ ${label} ${run}`, businessType: 'TOO', ...sides });
    await owner.query('BEGIN; SET LOCAL session_replication_role = replica'); await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]); await owner.query('COMMIT');
    const own = (method, path, body) => ok(who, method, `/v1/companies/${id}/${path}`, body);
    await own('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' });
    if (sides.isSupplier) await own('PUT', 'supplier-profile', { categories: ['cables'], delivery: true });
    return { ...who, company: id, own };
  };
  const chief = await moderator('chief', true), plain = await moderator('plain', false);
  const buyer = await company('покупатель', { isBuyer: true, isSupplier: false }), quiet = await company('тихий', { isBuyer: true, isSupplier: false });
  const s1 = await company('первый', { isBuyer: false, isSupplier: true }), s2 = await company('второй', { isBuyer: false, isSupplier: true });
  const report = (query = '') => ok(chief, 'GET', '/v1/founder/report' + query), write = (body) => call(chief, 'POST', '/v1/founder/journal', body);
  const publish = async (title) => {
    const { id } = await buyer.own('POST', 'requests', { title, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 5 * day).toISOString(), partialAllowed: true, visibility: 'feed',
      items: [{ name: 'Кабель', qty: '100', unit: 'm' }, { name: 'Автомат', qty: '10', unit: 'pcs' }] });
    if ((await buyer.own('POST', `requests/${id}/publish`)).status === 'pending_moderation') { await owner.query('BEGIN; SET LOCAL session_replication_role = replica'); await owner.query("UPDATE purchase_requests SET status = 'open', published_at = now() WHERE id = $1", [id]); await owner.query('COMMIT'); }
    return id;
  };
  const offer = (who, id, lines = [1, 2]) => who.own('PUT', `feed/${id}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 3, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), preliminary: true,
    items: [1, 2].map((lineNo) => (lines.includes(lineNo) ? { lineNo, availability: 'in_stock', unitPriceMinor: '10000' } : { lineNo, availability: 'unavailable' })) });

  await check('only a founder with a second factor: a stranger, a buyer and a plain moderator are refused, the database refuses too', async () => {
    for (const [who, status] of [[null, 401], [buyer, 403], [plain, 403]]) for (const [method, path] of [['GET', 'report'], ['GET', 'journal'], ['GET', 'companies?q=ТЕСТ'], ['POST', 'journal'], ['POST', 'journal/1/cancel']])
      assert.equal((await call(who, method, '/v1/founder/' + path, { kind: 'cost', cost: 'other', amountMinor: '100' })).status, status, `${method} ${path}`);
    assert.equal((await ok(chief, 'GET', '/v1/moderation/access')).founder, true);
    assert.equal((await ok(plain, 'GET', '/v1/moderation/access')).founder, undefined);
    for (const table of ['founder_journal', 'product_marks', 'product_counters']) await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/);
    await assert.rejects(app.query('SELECT growth_tasks()'), /permission denied/);
    await assert.rejects(app.query('SELECT growth_report(30, true)'), (e) => e.code === 'SM144');
    // The second factor of the session has to be alive.
    await owner.query('DELETE FROM moderator_sessions WHERE user_id = $1', [chief.id]);
    assert.equal((await call(chief, 'GET', '/v1/founder/report')).status, 403);
    await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [chief.hash, chief.id]);
  });

  await check('visits are numbers of a day and hold nothing about a person', async () => {
    const before = (await report()).visits;
    for (let n = 0; n < 3; n += 1) assert.equal((await fetch(origin + '/v1/public/requests?from=home')).status, 200);
    assert.equal((await call(null, 'POST', '/v1/public/steps', { step: 'signup_started' })).status, 204);
    for (const wrong of [{ step: 'home' }, { step: "x'; DROP" }, {}, []]) assert.equal((await call(null, 'POST', '/v1/public/steps', wrong)).status, 400);
    await delay(200);
    const after = (await report()).visits;
    assert.deepEqual([after.home - before.home, after.signupStarted - before.signupStarted], [3, 1]);
    const { rows } = await owner.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'product_counters' ORDER BY 1");
    assert.deepEqual(rows.map((x) => x.column_name), ['day', 'kind', 'times']);
  });

  await check('an empty pilot is empty: companies outside it are never taken for demand', async () => {
    const r = await report();
    assert.deepEqual([r.buyers.companies, r.suppliers.companies, r.northStar.tasks, r.requests.total, r.money.payers, r.clients.length], [0, 0, 0, 0, 0, 0]);
    assert.equal(r.invented, true);
    assert.ok((await report('?companies=all')).buyers.companies >= 2);
    for (const query of ['?days=7', '?days=x', '?companies=some']) assert.equal((await call(chief, 'GET', '/v1/founder/report' + query)).status, 400);
  });

  const old = await publish('Закупка до пилота');
  await check('the founder finds a company and adds it; what was before does not count', async () => {
    const { items } = await ok(chief, 'GET', `/v1/founder/companies?q=${encodeURIComponent(run)}`);
    assert.equal(items.length, 4);
    for (const x of [buyer, quiet, s1, s2]) assert.equal((await write({ kind: 'join', companyId: x.company })).status, 201);
    assert.equal((await write({ kind: 'join', companyId: buyer.company })).status, 409);
    assert.equal((await ok(chief, 'GET', `/v1/founder/companies?q=${encodeURIComponent(run)}`)).items.length, 0);
    const r = await report();
    assert.deepEqual([r.buyers.companies, r.suppliers.companies, r.requests.total, r.clients.length], [2, 2, 0, 4], old);
  });

  const first = await publish('Кабель для объекта');
  await check('one comparable offer is not a result, two are; an offer for a part is not comparable', async () => {
    await s1.own('GET', `feed/${first}`); await s2.own('GET', `feed/${first}`);
    await offer(s1, first);
    assert.equal((await report()).northStar.total, 0);
    await offer(s2, first, [1]);
    assert.equal((await report()).northStar.total, 0, 'a part of the lines');
    await offer(s2, first);
    const r = await report();
    assert.deepEqual([r.northStar.period, r.northStar.total, r.northStar.tasks], [1, 1, 1]);
    assert.deepEqual([r.requests.total, Number(r.requests.offers), r.buyers.activated, r.buyers.gotOffer, r.suppliers.active, r.suppliers.opened, r.suppliers.openedAnswered], [1, 2, 1, 1, 2, 2, 2]);
    assert.deepEqual([r.requests.over, r.requests.toFirstOffer.n, r.requests.toFirstOffer.hours], [0, 1, null], 'an open request is not judged, one case is not a median');
  });

  await check('a comparison, a trial and a report are marked for the company, without the purchase; a decision does not count the task twice', async () => {
    await buyer.own('GET', `requests/${first}/comparison`);
    const got = await buyer.own('GET', `requests/${first}/decision/options`);
    const rules = { verified: false, noPrepay: false, pickup: false, maxDays: null, analogs: [] }, { totalMinor } = got.options.cheapest;
    await buyer.own('POST', `requests/${first}/decision/options`, { rules, before: rules });
    const saved = await buyer.own('POST', `requests/${first}/decision`, { kind: 'cheapest', rules, totalMinor });
    const pdf = await fetch(`${origin}/v1/companies/${buyer.company}/requests/${first}/decision/${saved.no ?? saved.decision?.no ?? 1}/report.pdf`, { headers: { Cookie: `smpl_session=${buyer.token}` } });
    assert.equal(pdf.status, 200);
    const r = await report();
    assert.deepEqual([r.buyers.compared, r.buyers.tried, r.buyers.decided, r.buyers.reported], [1, 1, 1, 1]);
    assert.deepEqual([r.northStar.total, r.northStar.tasks], [1, 1]);
    const { rows } = await owner.query('SELECT * FROM product_marks WHERE company_id = $1', [buyer.company]);
    assert.deepEqual(Object.keys(rows[0]).sort(), ['company_id', 'day', 'kind', 'times']);
    assert.ok(!JSON.stringify(rows).includes(first));
  });

  await check('a request made out of a research is the same purchase; a second one out of it is another', async () => {
    const line = async (id, research, n) => { await owner.query('INSERT INTO purchase_links (request_id, company_id, research_id, version_no, created_at) VALUES ($1, $2, $3, 1, now() + $4 * interval \'1 second\')', [id, buyer.company, research, n]); };
    const { rows: [{ id: research }] } = await owner.query("INSERT INTO researches (company_id, title, category_code, context, body, created_by) VALUES ($1, 'Кабель', 'cables', 'commercial', '{}', $2) RETURNING id", [buyer.company, buyer.id]);
    assert.deepEqual((({ total, tasks }) => [total, tasks])((await report()).northStar), [1, 2]);
    const { rows: columns } = await owner.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'research_versions' AND is_nullable = 'NO' AND column_default IS NULL AND is_identity = 'NO'");
    const value = { research_id: research, version_no: 1, revision: 1, title: 'Кабель', category_code: 'cables', context: 'commercial', created_by: buyer.id, status: 'final' };
    const fill = columns.map((c) => value[c.column_name] ?? (c.data_type === 'jsonb' ? '{}' : c.data_type === 'integer' ? 1 : 'x'));
    await owner.query('BEGIN; SET LOCAL session_replication_role = replica');
    await owner.query(`INSERT INTO research_versions (${columns.map((c) => c.column_name)}) VALUES (${columns.map((_, n) => `$${n + 1}`)})`, fill);
    await owner.query('COMMIT');
    let r = await report();
    assert.deepEqual([r.northStar.total, r.northStar.tasks, r.intelligence.finished, r.intelligence.usefulAlone], [2, 2, 1, 1], 'a finished research is a result without a supplier');
    await line(first, research, 0);
    r = await report();
    assert.deepEqual([r.northStar.total, r.northStar.tasks, r.intelligence.usefulAlone], [1, 1, 0], 'joined, it is one purchase');
    await line(await publish('Ещё кабель'), research, 1);
    assert.deepEqual((({ total, tasks }) => [total, tasks])((await report()).northStar), [1, 2]);
  });

  await check('coming back is counted from customers who had the time to come back', async () => {
    let r = await report();
    assert.deepEqual(r.buyers.kept.map((x) => [x.days, x.back, x.of]), [[30, 0, 0], [60, 0, 0], [90, 0, 0]]);
    await owner.query("UPDATE pilot_companies SET joined_at = now() - interval '100 days'");
    await owner.query('BEGIN; SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE purchase_requests SET created_at = now() - interval '45 days' WHERE id = $1", [old]);
    await owner.query("UPDATE purchase_requests SET created_at = now() - interval '5 days' WHERE id <> $1 AND buyer_company_id = $2", [old, buyer.company]);
    await owner.query("UPDATE researches SET created_at = now() - interval '5 days' WHERE company_id = $1", [buyer.company]);
    await owner.query('COMMIT');
    r = await report();
    assert.deepEqual(r.buyers.kept.map((x) => [x.days, x.back, x.of]), [[30, 0, 1], [60, 0, 0], [90, 0, 0]], 'forty days later is not within thirty');
    assert.equal(r.buyers.repeated, 1);
    await owner.query('BEGIN; SET LOCAL session_replication_role = replica'); await owner.query("UPDATE purchase_requests SET created_at = now() - interval '20 days' WHERE id = $1", [first]); await owner.query('COMMIT');
    assert.deepEqual((await report()).buyers.kept[0], { days: 30, back: 1, of: 1 });
  });

  await check('money: only recorded payments, a year by its twelfth; a free period is no revenue', async () => {
    const plan = (who, period) => owner.query("INSERT INTO company_plans (company_id, period, trial_until) VALUES ($1, $2, now() + interval '30 days')", [who.company, period]);
    await plan(s1, 'month'); await plan(s2, 'year');
    let m = (await report()).money;
    assert.deepEqual([m.payers, m.mrrMinor, m.arpuMinor, m.planChosen], [0, '0', null, 2]);
    const pay = (who, period, amount, from, to) => owner.query('INSERT INTO plan_payments (company_id, period, amount_minor, starts_at, ends_at, reference, recorded_by) VALUES ($1, $2, $3, now() + $4::interval, now() + $5::interval, $6, $7)', [who.company, period, amount, from, to, randomUUID(), chief.id]);
    await pay(s1, 'month', 990000, '-1 day', '29 days'); await pay(s2, 'year', 9900000, '-1 day', '364 days');
    m = (await report()).money;
    assert.deepEqual([m.payers, m.mrrMinor, m.arrMinor, m.arpuMinor, m.everPaid, m.newPayers, m.lost], [2, '1815000', '21780000', '907500', 2, 2, { n: 0, of: 0 }]);
    await owner.query("UPDATE plan_payments SET starts_at = now() - interval '60 days', ends_at = now() - interval '5 days' WHERE company_id = $1", [s1.company]);
    m = (await report()).money;
    assert.deepEqual([m.payers, m.mrrMinor, m.lost], [1, '825000', { n: 1, of: 1 }]);
  });

  await check('the journal: every kind, nonsense and contacts are refused by name', async () => {
    const id = buyer.company;
    for (const [field, body] of [['kind', { kind: 'offer' }], ['kind', {}], ['companyId', { kind: 'stage', stage: 'result' }], ['companyId', { kind: 'stage', stage: 'result', companyId: 'x' }], ['companyId', { kind: 'time', before: 60, after: 10, companyId: randomUUID() }],
      ['stage', { kind: 'stage', companyId: id, stage: 'won' }], ['reason', { kind: 'stage', companyId: id, stage: 'stopped' }], ['before', { kind: 'time', companyId: id, before: 0, after: 5 }], ['after', { kind: 'time', companyId: id, before: 5 }],
      ['plan', { kind: 'price', companyId: id, plan: 'x', amountMinor: '100', answer: 'paid' }], ['amountMinor', { kind: 'price', companyId: id, plan: 'buyer_pro', amountMinor: '-5', answer: 'paid' }], ['answer', { kind: 'price', companyId: id, plan: 'buyer_pro', amountMinor: '100', answer: 'yes' }],
      ['topic', { kind: 'support' }], ['cost', { kind: 'cost', amountMinor: '100' }], ['note', { kind: 'support', topic: 'other', note: 'звонить +7 701 000 00 02' }], ['note', { kind: 'support', topic: 'other', note: 'x'.repeat(301) }], ['actor', { kind: 'support', topic: 'other', actor: plain.id }]]) {
      const r = await write(body); assert.deepEqual([r.status, r.body.field], [400, field], JSON.stringify(body));
    }
    const good = [{ kind: 'stage', companyId: id, stage: 'stopped', reason: 'price' }, { kind: 'stage', companyId: id, stage: 'result' }, { kind: 'time', companyId: id, before: 120, after: 30, note: 'по словам закупщика' },
      { kind: 'price', companyId: id, plan: 'buyer_pro', amountMinor: '990000', answer: 'agreed' }, { kind: 'price', companyId: quiet.company, plan: 'buyer_pro', amountMinor: '990000', answer: 'paid' }, { kind: 'support', topic: 'request' }, { kind: 'cost', cost: 'marketing', amountMinor: '5000000' }, { kind: 'cost', cost: 'infrastructure', amountMinor: '1335000' }];
    for (const body of good) assert.equal((await write(body)).status, 201, JSON.stringify(body));
    const r = await report(), mine = r.clients.find((x) => x.id === id);
    assert.deepEqual([mine.stage, mine.reason], ['result', undefined].map((x) => x ?? null), 'the last stage');
    assert.deepEqual(r.money.costs, { marketing: '5000000', infrastructure: '1335000' });
    assert.deepEqual(r.money.prices, [{ plan: 'buyer_pro', amountMinor: '990000', asked: 2, agreed: 1, paid: 1 }]);
    assert.equal(r.money.everPaid, 3, 'two suppliers with a recorded payment and a buyer from the journal');
    await write({ kind: 'price', companyId: quiet.company, plan: 'buyer_business', amountMinor: '2990000', answer: 'paid' });
    assert.equal((await report()).money.everPaid, 3, 'who paid twice is one customer');
    assert.deepEqual([r.intelligence.savedTime.n, r.intelligence.savedTime.before, r.support.asked], [1, null, 1], 'one story is not a median');
  });

  await check('the journal is never rewritten: a mistake is taken back once by one more line, with its author', async () => {
    const { items } = await ok(chief, 'GET', '/v1/founder/journal'), cost = items.find((x) => x.body.cost === 'marketing');
    assert.equal((await call(chief, 'POST', `/v1/founder/journal/${cost.id}/cancel`)).status, 201);
    assert.equal((await call(chief, 'POST', `/v1/founder/journal/${cost.id}/cancel`)).status, 409);
    assert.equal((await call(chief, 'POST', `/v1/founder/journal/${items.find((x) => x.kind === 'join').id}/cancel`)).status, 409);
    for (const odd of ['0', 'x', '99999999999999999999']) assert.equal((await call(chief, 'POST', `/v1/founder/journal/${odd}/cancel`)).status, 404);
    assert.deepEqual((await report()).money.costs, { infrastructure: '1335000' });
    const again = (await ok(chief, 'GET', '/v1/founder/journal')).items;
    assert.equal(again.length, items.length + 1);
    assert.equal(again.find((x) => x.id === cost.id).cancelled, true);
    for (const sql of ['UPDATE founder_journal SET body = \'{}\' WHERE id = $1', 'DELETE FROM founder_journal WHERE id = $1']) await assert.rejects(owner.query(sql, [cost.id]), /append-only/);
    const { rows } = await owner.query("SELECT count(*)::int AS n FROM founder_journal WHERE kind <> 'access' AND actor IS DISTINCT FROM $1 AND company_id = $2", [chief.id, buyer.company]);
    assert.equal(rows[0].n, 0);
    assert.ok((await owner.query("SELECT 1 FROM moderator_audit WHERE actor_user_id = $1 AND action = 'metrics_view'", [chief.id])).rowCount > 0, 'looking at the figures is kept too');
  });

  await check('nothing under the founder changes an offer or a decision', async () => {
    const state = async () => (await owner.query('SELECT md5(string_agg(x::text, \'|\' ORDER BY x::text)) AS h FROM (SELECT to_jsonb(o) AS x FROM offers o UNION ALL SELECT to_jsonb(v) FROM offer_versions v UNION ALL SELECT to_jsonb(d) FROM purchase_decisions d) AS z')).rows[0].h;
    const before = await state();
    await report('?days=365&companies=all'); await write({ kind: 'leave', companyId: quiet.company });
    assert.equal(await state(), before);
    const paths = readFileSync(new URL('../src/growth/growth.module.ts', import.meta.url), 'utf8');
    assert.ok(!/UPDATE|DELETE FROM|INSERT INTO/.test(paths));
  });

  await check('access is given and taken by a command, and every time it is written down', async () => {
    const command = (what, email) => execFileSync(process.execPath, ['dist/moderator.js', what, email], { env: process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const seen = async () => (await owner.query("SELECT body->>'founder' AS f FROM founder_journal WHERE kind = 'access' AND body->>'user' = $1 ORDER BY id", [plain.id])).rows.map((x) => x.f);
    command('grant-founder', plain.email);
    assert.equal((await call(plain, 'GET', '/v1/founder/report')).status, 200);
    command('revoke-founder', plain.email);
    assert.equal((await call(plain, 'GET', '/v1/founder/report')).status, 403);
    assert.deepEqual(await seen(), ['true', 'false']);
    assert.throws(() => command('grant-founder', buyer.email));
    assert.ok(!JSON.stringify((await ok(chief, 'GET', '/v1/founder/journal')).items).includes(plain.id), 'the page does not carry numbers of people');
  });

  await check('a mistake of the server is counted', async () => {
    const before = (await report()).support.errors;
    await owner.query('BEGIN; ALTER FUNCTION founder_journal_read() RENAME TO founder_journal_read_off; COMMIT');
    try { assert.equal((await call(chief, 'GET', '/v1/founder/journal')).status, 500); } finally { await owner.query('ALTER FUNCTION founder_journal_read_off() RENAME TO founder_journal_read'); }
    await delay(200);
    assert.equal((await report()).support.errors - before, 1);
  });

  await check('the rollback of 127 takes the figures away and leaves companies, offers and the pilot; it can be put back', async () => {
    const read = (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
    const count = async () => (await owner.query('SELECT (SELECT count(*) FROM offers) AS o, (SELECT count(*) FROM pilot_companies) AS p, (SELECT count(*) FROM platform_moderators) AS m')).rows[0];
    await owner.query('BEGIN');
    try {
      const before = await count();
      await owner.query(read('rollback/127_growth.down.sql'));
      assert.deepEqual(await count(), before);
      await owner.query(read('127_growth.sql'));
    } finally { await owner.query('ROLLBACK'); }
  });
  console.log(`growth: ${passed} checks passed`);
} finally {
  await owner.query('ROLLBACK').catch(() => {});
  await owner.query('DELETE FROM pilot_companies').catch(() => {});
  for (const x of pilotBefore) await owner.query('INSERT INTO pilot_companies (company_id, joined_at) VALUES ($1, $2)', [x.company_id, x.joined_at]).catch(() => {});
  api.kill();
  await owner.end(); await app.end();
}
