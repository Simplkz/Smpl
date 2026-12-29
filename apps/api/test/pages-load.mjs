// TAP-178: how many people can work in the cabinets at once. Users open whole pages of /app (all questions of a page together, as the
// browser does), read for 3-8 s and open the next one; now and then a buyer publishes a request and a supplier answers one.
// Steps of more and more users on a database with thousands of invented requests. A step holds while p95 of a page is within 1 s and
// failures are under 1 %. Writes its data for good: only a separate local database made for this. Starts the built API itself.
// Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const steps = (process.env.PAGES_LOAD_USERS ?? '20,50,100,200').split(',').map(Number);
const seconds = Number(process.env.PAGES_LOAD_SECONDS ?? 12), requests = Number(process.env.PAGES_LOAD_REQUESTS ?? 6000);
const port = Number(process.env.SMPL_PAGES_LOAD_TEST_PORT ?? 3057), origin = `http://127.0.0.1:${port}`;
const most = Math.max(...steps), firms = Math.ceil(most / 2);
const day = 86400_000, date = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const percentile = (values, p) => { const s = [...values].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]) : 0; };
const owner = new pg.Client({ connectionString: ownerUrl });
await owner.connect();

// ---------- Invented companies, requests, offers and preparations ----------
async function seed() {
  assert.equal(Number((await owner.query('SELECT count(*) FROM purchase_requests')).rows[0].count), 0, 'an empty database is needed');
  const users = Array.from({ length: firms * 2 }, (_, i) => ({ n: i + 1, side: i < firms ? 'buyer' : 'supplier', token: randomBytes(32).toString('base64url') }));
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query('SELECT setseed(0.42)');
  await owner.query(`CREATE TEMP TABLE firm ON COMMIT DROP AS SELECT gen_random_uuid() AS id, gen_random_uuid() AS person, n, n <= $1 AS buys, hash FROM unnest($2::int[], $3::bytea[]) x(n, hash)`,
    [firms, users.map((u) => u.n), users.map((u) => createHash('sha256').update(u.token).digest())]);
  await owner.query("INSERT INTO users (id, email, password_hash) SELECT person, 'pages-' || n || '@example.test', 'synthetic-no-login' FROM firm");
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) SELECT hash, person, now() + interval '2 hours' FROM firm");
  await owner.query(`INSERT INTO companies (id, legal_name, business_type, storefront_slug, city_code, is_buyer, is_supplier, verification_status, submitted_at, decided_at)
    SELECT id, 'Нагрузка ' || n, 'TOO', 'shop-' || replace(id::text, '-', ''), (SELECT code FROM cities ORDER BY md5(code || firm.n) LIMIT 1), buys, NOT buys, 'approved', now(), now() FROM firm`);
  await owner.query("INSERT INTO company_members (company_id, user_id, role) SELECT id, person, 'owner' FROM firm");
  await owner.query("INSERT INTO service_enrollments (company_id, service, status) SELECT id, 'rfq', 'active' FROM firm");
  await owner.query("INSERT INTO service_roles (company_id, user_id, service, role) SELECT id, person, 'rfq', 'admin' FROM firm");
  await owner.query("INSERT INTO company_rfq_contacts (company_id, person_name, phone, email, updated_by) SELECT id, 'Синтетический контакт', '+77010000000', 'pages-' || n || '@example.test', person FROM firm");
  await owner.query("INSERT INTO supplier_profiles (company_id, service_area) SELECT id, (ARRAY['region', 'country'])[1 + n % 2] FROM firm WHERE NOT buys");
  await owner.query(`INSERT INTO supplier_categories (company_id, category_code) SELECT f.id, c.code FROM firm f CROSS JOIN LATERAL
    (SELECT code FROM rfq_categories WHERE parent_code IS NULL ORDER BY md5(code || f.n) LIMIT 3) c WHERE NOT f.buys`);
  await owner.query(`CREATE TEMP TABLE ask ON COMMIT DROP AS SELECT gen_random_uuid() AS id, g AS n, f.id AS firm, f.person, now() - g * interval '40 minutes' AS at,
    CASE WHEN g % 5 < 2 THEN 'open' WHEN g % 5 = 2 THEN 'expired' WHEN g % 5 = 3 THEN 'closed' ELSE 'draft' END AS status,
    (SELECT code FROM rfq_categories WHERE parent_code IS NOT NULL ORDER BY md5(code || g) LIMIT 1) AS category, (SELECT code FROM cities ORDER BY md5(code || g) LIMIT 1) AS city
    FROM generate_series(1, $1::int) g JOIN firm f ON f.n = 1 + (g / 5) % $2::int`, [requests, firms]);
  await owner.query(`INSERT INTO purchase_requests (id, public_no, buyer_company_id, created_by, category_code, city_code, status, title, needed_by, offers_due_at, close_reason, created_at, published_at)
    SELECT id, 'OM-2099-' || (100000 + n), firm, person, category, city, status, 'Закупка для проверки ' || n, current_date + 20, now() + interval '9 days',
      CASE WHEN status = 'closed' THEN 'not_needed' END, at, CASE WHEN status <> 'draft' THEN at END FROM ask`);
  await owner.query(`INSERT INTO request_revisions (request_id, revision_no, title, needed_by, offers_due_at, budget_visible, payment_terms, vat_required, delivery_mode, partial_allowed, created_by)
    SELECT id, 1, title, needed_by, offers_due_at, false, 'any', false, 'any', true, created_by FROM purchase_requests`);
  await owner.query(`INSERT INTO request_items (request_id, revision_no, line_no, name, specs, requested_qty, unit_code, analogs_allowed)
    SELECT id, 1, l, 'Кабель ВВГнг ' || l || 'x2,5 партия ' || n % 40, 'Выдуманная позиция', 10 * l, 'pcs', l % 2 = 0 FROM ask, generate_series(1, 5) l`);
  await owner.query(`CREATE TEMP TABLE bid ON COMMIT DROP AS SELECT gen_random_uuid() AS id, a.id AS request, a.at, f.id AS firm, f.person, f.n FROM ask a JOIN LATERAL
    (SELECT * FROM firm WHERE NOT buys ORDER BY md5(firm.n || '-' || a.n) LIMIT 2 + a.n % 5) f ON true WHERE a.status <> 'draft'`);
  await owner.query("INSERT INTO offers (id, request_id, supplier_company_id, created_by, current_version, valid_until, created_at) SELECT id, request, firm, person, 1, now() + interval '20 days', at + interval '1 hour' FROM bid");
  await owner.query(`INSERT INTO offer_items (offer_id, version_no, line_no, availability, unit_price_minor, offered_qty, line_total_minor)
    SELECT id, 1, l, 'in_stock', p, 10 * l, p * 10 * l FROM bid, generate_series(1, 5) l, LATERAL (SELECT (40000 + l * 1000 + n * 37 % 9000)::bigint AS p) x`);
  await owner.query(`INSERT INTO offer_versions (offer_id, version_no, request_revision, delivery_mode, delivery_cost_minor, lead_days, vat_included, valid_until, items_total_minor, total_minor, created_by)
    SELECT b.id, 1, 1, 'delivery', 500000, 1 + b.n % 14, true, now() + interval '20 days', s.sum, s.sum + 500000, b.person FROM bid b JOIN (SELECT offer_id, sum(line_total_minor)::bigint AS sum FROM offer_items GROUP BY 1) s ON s.offer_id = b.id`);
  await owner.query('UPDATE research_settings SET enabled = true');
  const price = (letter, days, priceMinor) => ({ kind: 'offer', source: `ПРИМЕР: выдуманный прайс ${letter}`, date: date(-days), priceMinor, qty: '1', unit: 'm', vat: 'included', delivery: 'excluded', match: 'same' });
  await owner.query("INSERT INTO researches (company_id, title, category_code, context, body, created_by) SELECT id, 'ПРИМЕР: кабель ' || g, 'cables', 'commercial', $1, person FROM firm, generate_series(1, 5) g WHERE buys", [JSON.stringify({
    need: { purpose: 'Выдуманный пример', qty: '600', unit: 'm', neededBy: date(30), place: 'Астана' },
    spec: { lines: [{ name: 'Число жил', value: '3', must: true, origin: 'need' }], delivery: 'Бухты по 100 м' }, basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 },
    prices: ['А', 'Б', 'В', 'Г', 'Д', 'Е'].map((x, i) => price(x, 3 + i, String(39000 + i * 900))) })]);
  await owner.query('COMMIT');
  await owner.query('ANALYZE');
  const { rows } = await owner.query(`SELECT c.id, substring(c.legal_name from '[0-9]+')::int AS n FROM companies c`);
  const firm = new Map(rows.map((x) => [x.n, x.id])), mine = new Map();
  for (const x of (await owner.query("SELECT id, buyer_company_id AS firm FROM purchase_requests WHERE status IN ('open', 'expired', 'closed') ORDER BY created_at DESC")).rows) mine.set(x.firm, [...(mine.get(x.firm) ?? []), x.id]);
  const studies = new Map((await owner.query('SELECT company_id, max(id::text) AS id FROM researches GROUP BY 1')).rows.map((x) => [x.company_id, x.id]));
  return users.map((u) => { const company = firm.get(u.n); return { ...u, company, cookie: `smpl_session=${u.token}`, own: mine.get(company) ?? [], study: studies.get(company), seen: [] }; });
}

// ---------- The API and one question to it ----------
async function startApi() {
  const output = [];
  const child = spawn(process.execPath, ['dist/main.js'],
    { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', OFFICIAL_RATES: 'off', OFFICIAL_PRICES: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output.push(chunk); if (output.length > 200) output.shift(); });
  for (let i = 0; i < 100; i += 1) {
    if (child.exitCode !== null) assert.fail('API exited: ' + Buffer.concat(output));
    if (await fetch(origin + '/health/ready').then((r) => r.ok, () => false)) return { child, output };
    await delay(200);
  }
  child.kill();
  return assert.fail('API did not become ready');
}
/** Processor seconds the API has used so far. Never waited for with the program stopped: that pause would be counted as the site's. */
const run = promisify(execFile);
const cpu = async (pid) => Number((process.platform === 'win32'
  ? await run('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).TotalProcessorTime.TotalSeconds.ToString([cultureinfo]::InvariantCulture)`])
  : await run('ps', ['-o', 'cputimes=', '-p', String(pid)])).stdout);
let log = [];
/** Where a pause comes from: this program itself, the API without the database, the database without the API. Each is asked ten times a second. */
async function pauses(until, seen) {
  const db = new pg.Client({ connectionString: ownerUrl });
  await db.connect();
  const watch = async (name, question) => { while (performance.now() < until()) { const from = performance.now(); await question(); seen.push({ name, from, ms: performance.now() - from }); await delay(100); } };
  let last = performance.now();
  await Promise.all([watch('API', () => fetch(origin + '/health/live').then((r) => r.text(), () => null)), watch('DB', () => db.query('SELECT 1')),
    (async () => { while (performance.now() < until()) { await delay(20); const now = performance.now(); seen.push({ name: 'own', from: last, ms: now - last - 20 }); last = now; } })()]);
  await db.end();
}
async function ask(who, path, method = 'GET', body = undefined) {
  const from = performance.now();
  let status = 0, data = null;
  try {
    const response = await fetch(origin + path, { method, headers: { Origin: origin, Cookie: who.cookie, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}), signal: AbortSignal.timeout(10000) });
    status = response.status; data = JSON.parse((await response.text()) || 'null');
  } catch { /* no answer: status 0 */ }
  log.push({ path: `${method} ${path.replace(/[0-9a-f-]{36}/g, ':id')}`, ms: performance.now() - from, status, from });
  return { status, data };
}

// ---------- The pages: what apps/rfq-web asks for on each ----------
const at = (u, path) => `/v1/companies/${u.company}/${path}`;
const buyerPages = {
  home: (u) => ['home', 'requests', 'plan', 'research', 'research/groups', 'research/links', 'decisions'].map((x) => at(u, x)),
  purchases: (u) => ['requests', 'research', 'research/groups', 'research/links', 'decisions'].map((x) => at(u, x)),
  request: (u) => { const id = pick(u.own.slice(0, 12)); return ['', '/comparison', '/offers', '/selection', '/allocations', '/decision', '/questions'].map((x) => at(u, `requests/${id}${x}`)).concat(at(u, 'research/links')); },
  decision: (u) => { const id = pick(u.own.slice(0, 12)); return [at(u, `requests/${id}`), at(u, `requests/${id}/decision/options?weights=1:1:1:1`)]; },
  analytics: (u) => [at(u, 'analytics?side=buyer&months=6'), at(u, 'plan-results?months=6'), at(u, 'preparation-times?months=6')],
  research: (u) => [at(u, `research/${u.study}`), at(u, 'research/about')],
  notifications: () => ['/v1/rfq/notifications', '/v1/rfq/notifications/settings'],
};
const supplierPages = {
  home: (u) => ['home', 'plan', 'feed?scope=matching', 'offers'].map((x) => at(u, x)),
  feed: (u) => [at(u, 'feed?scope=matching')],
  request: (u) => { const id = pick(u.seen); return id ? [at(u, `feed/${id}`), at(u, `feed/${id}/offer`), at(u, `requests/${id}/questions`)] : [at(u, 'feed?scope=matching')]; },
  offers: (u) => [at(u, 'offers')],
  analytics: (u) => [at(u, 'analytics?side=supplier&months=6')],
  notifications: () => ['/v1/rfq/notifications', '/v1/rfq/notifications/settings'],
};
const ways = { buyer: ['home', 'purchases', 'request', 'request', 'request', 'decision', 'analytics', 'research', 'notifications'], supplier: ['home', 'feed', 'request', 'request', 'request', 'offers', 'analytics', 'notifications'] };
const isFailure = (status) => status === 0 || status === 429 || status >= 500;
let shown = [];
async function openPage(u, name) {
  const from = performance.now();
  // Every page also asks for the unread notifications.
  const got = await Promise.all([...new Set([...(u.side === 'buyer' ? buyerPages : supplierPages)[name](u), '/v1/rfq/notifications'])].map((path) => ask(u, path)));
  if (u.side === 'supplier' && name === 'feed') u.seen = (got[0].data?.items ?? []).slice(0, 12).map((x) => x.id);
  shown.push({ page: `${u.side}: ${name}`, ms: performance.now() - from, from });
}
async function act(u) {
  if (u.side === 'buyer') {
    const made = await ask(u, at(u, 'requests'), 'POST', { title: 'Закупка во время проверки', categoryCode: 'cables', description: 'Выдуманная заявка', neededBy: date(14), offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
      items: [{ name: 'Кабель ВВГнг 3x2,5', qty: '100', unit: 'm' }] });
    if (made.data?.id) await ask(u, at(u, `requests/${made.data.id}/publish`), 'POST');
  } else if (u.seen.length) {
    const id = pick(u.seen), { data } = await ask(u, at(u, `feed/${id}`));
    if (data?.items) await ask(u, at(u, `feed/${id}/offer`), 'PUT', { deliveryMode: 'delivery', deliveryCostMinor: '500000', leadDays: 3, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(),
      items: data.items.map((x) => ({ lineNo: x.lineNo, availability: 'in_stock', unitPriceMinor: '41000' })) });
  }
}

const from = performance.now();
const users = await seed();
console.log(`data ${Math.round((performance.now() - from) / 1000)} s: ${(await owner.query("SELECT 'requests ' || (SELECT count(*) FROM purchase_requests) || ', offers ' || (SELECT count(*) FROM offers) || ', offer lines ' || (SELECT count(*) FROM offer_items) || ', companies ' || (SELECT count(*) FROM companies) AS x")).rows[0].x}`);
const { child: api, output } = await startApi();
try {
  // Each page once by one user: every address is right and what a page takes without a load.
  const alone = {};
  for (const u of [users[0], users[firms]]) {
    if (u.side === 'supplier') await openPage(u, 'feed');
    for (const round of [0, 1]) for (const name of new Set(ways[u.side])) { shown = []; await openPage(u, name); if (round) alone[shown[0].page] = Math.round(shown[0].ms); }
  }
  const wrong = [...new Set(log.filter((x) => x.status >= 400 && !(x.status === 404 && /\/(offer|selection)$/.test(x.path))).map((x) => `${x.status} ${x.path}`))];
  assert.deepEqual(wrong, [], 'every page question is answered');
  console.log('one user, ms: ' + Object.entries(alone).map(([k, v]) => `${k} ${v}`).join(', '));

  // People come one after another, not in one second: only pages opened after that are counted.
  const WARM = Number(process.env.PAGES_LOAD_WARM ?? 8), result = [];
  for (const count of steps) {
    const team = Array.from({ length: count }, (_, i) => users[i % 2 ? firms + (i >> 1) : i >> 1]);
    let measuring = false, active = 0, samples = 0;
    const until = performance.now() + (WARM + seconds) * 1000;
    const watch = (async () => { while (performance.now() < until) { if (measuring) { active += Number((await owner.query("SELECT count(*) FROM pg_stat_activity WHERE usename = 'smpl_app' AND state = 'active'")).rows[0].count); samples += 1; } await delay(200); } })();
    const work = team.map(async (u, i) => {
      await delay((i / count) * (WARM - 2) * 1000);
      let turn = i % ways[u.side].length;
      while (performance.now() < until) {
        await openPage(u, ways[u.side][turn % ways[u.side].length]);
        if (Math.random() < 0.04) await act(u);
        turn += 1;
        await delay(Math.min(3000 + Math.random() * 5000, Math.max(0, until - performance.now())));
      }
    });
    const seen = [], probes = pauses(() => until, seen);
    await delay(WARM * 1000);
    const used = await cpu(api.pid), start = performance.now();
    seen.length = 0; log = []; shown = []; measuring = true;
    await Promise.all([...work, watch, probes]);
    const took = (performance.now() - start) / 1000, busy = (await cpu(api.pid)) - used, failed = log.filter((x) => isFailure(x.status));
    shown = shown.filter((x) => x.from >= start);
    const row = { users: count, pages: shown.length, 'questions/s': Math.round(log.length / took), 'page p50': percentile(shown.map((x) => x.ms), 50), 'page p95': percentile(shown.map((x) => x.ms), 95), 'page max': percentile(shown.map((x) => x.ms), 100),
      'failed %': Number(((100 * failed.length) / log.length).toFixed(2)), 'API cores': Number((busy / took).toFixed(2)), 'DB active': Number((active / Math.max(1, samples)).toFixed(1)) };
    for (const name of ['own', 'API', 'DB']) row[`pause ${name}`] = Math.round(Math.max(0, ...seen.filter((x) => x.name === name).map((x) => x.ms)));
    row.holds = row['page p95'] <= 1000 && row['failed %'] < 1;
    result.push(row);
    const table = (items, key) => [...items.reduce((m, x) => m.set(x[key], [...(m.get(x[key]) ?? []), x.ms]), new Map())].map(([name, ms]) => `${name} ${percentile(ms, 50)}/${percentile(ms, 95)} (${ms.length})`).sort((a, b) => Number(b.match(/\/(\d+) \(/)[1]) - Number(a.match(/\/(\d+) \(/)[1]));
    console.log(`\n== ${count} users, p50/p95 ms (times)\n  pages: ${table(shown, 'page').slice(0, 6).join('; ')}\n  slowest questions: ${table(log, 'path').slice(0, 8).join('; ')}`);
    const long = seen.filter((x) => x.ms > 200).sort((a, b) => a.from - b.from);
    if (long.length) console.log('  pauses over 200 ms (second: ms): ' + long.slice(0, 12).map((x) => `${x.name} ${((x.from - start) / 1000).toFixed(1)}: ${Math.round(x.ms)}`).join(', '));
    const slow = log.filter((x) => x.ms > 1000).map((x) => (x.from - start) / 1000);
    if (slow.length) console.log(`  ${slow.length} questions over 1 s, asked from second ${Math.min(...slow).toFixed(1)} to ${Math.max(...slow).toFixed(1)}`);
    const statuses = log.reduce((m, x) => ({ ...m, [x.status]: (m[x.status] ?? 0) + 1 }), {});
    console.log('  answers: ' + JSON.stringify(statuses) + (failed.length ? ` failed: ${[...new Set(failed.map((x) => `${x.status} ${x.path}`))].slice(0, 5).join('; ')}` : ''));
    if (api.exitCode !== null) assert.fail('the API stopped: ' + Buffer.concat(output).toString().slice(-1500));
  }
  console.table(result);
  const held = result.filter((x, i) => result.slice(0, i + 1).every((y) => y.holds)).at(-1);
  console.log(held ? `pages-load: holds ${held.users} users at once (p95 of a page <= 1 s, failures < 1 %)` : 'pages-load: the first step does not hold');
  assert.ok(held, 'the first step holds');
} finally {
  api.kill();
  await owner.end();
}
