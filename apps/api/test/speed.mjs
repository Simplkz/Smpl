// TAP-103: the faster lists answer exactly what the slow ones did, and keep answering when there is a lot of data.
// Everything is invented and written straight into a separate local database. Needs MIGRATION_DATABASE_URL (the owner role).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { undo126 } from './undo.mjs';

const url = process.env.MIGRATION_DATABASE_URL;
assert.ok(url && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const db = new pg.Client({ connectionString: url });
await db.connect();
let passed = 0;
const check = async (name, body) => { await body(); passed += 1; console.log('PASS ' + name); };
const rows = async (sql, values) => (await db.query(sql, values)).rows;
const requests = Number(process.env.SPEED_REQUESTS ?? 6000);
try {
  // One transaction, never committed: the database stays as it was.
  await db.query('BEGIN');
  await db.query("SET LOCAL session_replication_role = replica");
  await db.query("SELECT setseed(0.42)");
  const [{ id: person }] = await rows("INSERT INTO users (email, password_hash) VALUES ('speed-' || gen_random_uuid() || '@example.test', 'synthetic-no-login') RETURNING id");
  await db.query(`CREATE TEMP TABLE firm ON COMMIT DROP AS SELECT gen_random_uuid() AS id, g AS n, g <= 10 AS buys, (SELECT array_agg(code) FROM cities) AS cities FROM generate_series(1, 60) g`);
  await db.query(`INSERT INTO companies (id, legal_name, business_type, storefront_slug, city_code, is_buyer, is_supplier, verification_status, submitted_at, decided_at)
    SELECT id, 'Скорость ' || n, 'TOO', 'shop-' || replace(id::text, '-', ''), cities[1 + floor(random() * cardinality(cities))::int], buys, NOT buys OR n = 1, 'approved', now(), now() FROM firm`);
  await db.query("INSERT INTO company_members (company_id, user_id, role) SELECT id, $1, 'owner' FROM firm", [person]);
  await db.query("INSERT INTO service_enrollments (company_id, service, status) SELECT id, 'rfq', 'active' FROM firm");
  await db.query("INSERT INTO service_roles (company_id, user_id, service, role) SELECT id, $1, 'rfq', 'admin' FROM firm", [person]);
  // No profile at all, the own city, the region, the country; one to three categories, whole sections among them.
  await db.query("INSERT INTO supplier_profiles (company_id, service_area) SELECT id, (ARRAY['city', 'region', 'country'])[1 + n % 3] FROM firm WHERE (NOT buys OR n = 1) AND n % 7 <> 0");
  await db.query(`INSERT INTO supplier_categories (company_id, category_code) SELECT DISTINCT f.id, c.code FROM firm f CROSS JOIN LATERAL
    (SELECT code FROM rfq_categories ORDER BY (parent_code IS NULL AND f.n % 2 = 0) DESC, md5(code || f.n) LIMIT 1 + f.n % 5 * 4) c WHERE (NOT f.buys OR f.n = 1) AND f.n % 11 <> 0`);
  await db.query("INSERT INTO company_blocks (company_id, reason) SELECT id, 'Проверка блокировки' FROM firm WHERE n IN (2, 20)");
  await db.query(`CREATE TEMP TABLE ask ON COMMIT DROP AS SELECT gen_random_uuid() AS id, g AS n, CASE WHEN g % 5 < 2 THEN 'open' WHEN g % 5 = 2 THEN 'expired' WHEN g % 5 = 3 THEN 'closed' ELSE 'draft' END AS status,
    now() - g * interval '40 minutes' AS at, (SELECT array_agg(code) FROM cities) AS cities, (SELECT array_agg(code) FROM rfq_categories) AS codes FROM generate_series(1, $1::int) g`, [requests]);
  await db.query(`INSERT INTO purchase_requests (id, public_no, buyer_company_id, created_by, category_code, city_code, status, title, needed_by, offers_due_at, close_reason, created_at, published_at, visibility)
    SELECT a.id, 'OM-2099-' || (100000 + a.n), (SELECT id FROM firm WHERE firm.n = 1 + a.n % 10), $1, a.codes[1 + floor(random() * cardinality(a.codes))::int], a.cities[1 + floor(random() * cardinality(a.cities))::int], a.status,
      'Заявка ' || a.n, current_date + 20, now() + interval '9 days', CASE WHEN a.status = 'closed' THEN 'not_needed' END, a.at, CASE WHEN a.status <> 'draft' THEN a.at END, CASE WHEN a.n % 9 = 0 THEN 'invited' ELSE 'feed' END FROM ask a`, [person]);
  await db.query(`INSERT INTO request_revisions (request_id, revision_no, title, needed_by, offers_due_at, budget_visible, payment_terms, vat_required, delivery_mode, partial_allowed, created_by)
    SELECT id, 1, title, needed_by, offers_due_at, false, 'any', false, 'any', true, $1 FROM purchase_requests WHERE public_no LIKE 'OM-2099-%'`, [person]);
  await db.query(`INSERT INTO request_invitations (request_id, supplier_company_id, invited_by) SELECT a.id, f.id, $1 FROM ask a JOIN firm f ON NOT f.buys AND (a.n + f.n) % 97 = 0 WHERE a.status <> 'draft'`, [person]);
  await db.query(`INSERT INTO offers (request_id, supplier_company_id, created_by, current_version, valid_until, created_at) SELECT a.id, f.id, $1, 1, now() + interval '20 days', a.at + interval '1 hour' FROM ask a JOIN firm f ON NOT f.buys AND (a.n + f.n) % 13 = 0 WHERE a.status <> 'draft'`, [person]);
  for (const table of ['purchase_requests', 'request_revisions', 'request_invitations', 'offers', 'supplier_categories', 'companies']) await db.query(`ANALYZE ${table}`);

  await check('the supplier sees the same requests as when each one was asked about separately', async () => {
    const [{ pairs, wrong }] = await rows(`WITH few AS (SELECT p.* FROM purchase_requests p JOIN ask a ON a.id = p.id WHERE a.n <= 700 AND a.status <> 'draft'),
      seller AS (SELECT id FROM firm WHERE NOT buys OR n = 1),
      slow AS (SELECT s.id AS supplier, f.id FROM seller s CROSS JOIN few f WHERE f.visibility = 'feed' AND f.buyer_company_id <> s.id AND public.rfq_request_matches(s.id, f)),
      quick AS (SELECT s.id AS supplier, m.id FROM seller s CROSS JOIN LATERAL public.rfq_matching_requests(s.id, ARRAY['open', 'expired', 'closed'], NULL, NULL) m WHERE m.id IN (SELECT id FROM few))
      SELECT (SELECT count(*)::int FROM slow) AS pairs, (SELECT count(*)::int FROM ((TABLE slow EXCEPT TABLE quick) UNION ALL (TABLE quick EXCEPT TABLE slow)) d) AS wrong`);
    assert.ok(pairs > 200, `only ${pairs} pairs to compare`);
    assert.equal(wrong, 0);
  });

  const supplier = (await rows('SELECT id FROM firm WHERE n = 23'))[0].id, buyer = (await rows('SELECT id FROM firm WHERE n = 3'))[0].id;
  const as = (company) => db.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [person, company]);
  await check('the figures count exactly the requests the supplier could see', async () => {
    await as(supplier);
    const [{ figures }] = await rows("SELECT rfq_analytics('supplier', 12) AS figures");
    const [{ n }] = await rows(`SELECT count(*)::int AS n FROM purchase_requests p WHERE p.published_at IS NOT NULL AND p.published_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Aqtobe') AT TIME ZONE 'Asia/Aqtobe' - interval '11 months'
      AND p.status IN ('open', 'expired', 'closed') AND (rfq_supplier_can_see($1, p) OR EXISTS (SELECT 1 FROM offers o WHERE o.request_id = p.id AND o.supplier_company_id = $1))`, [supplier]);
    assert.equal(Number(figures.seen), n);
    assert.ok(n > 0);
  });
  await check('the count of offers beside a request is the buyer\'s own, for the page only', async () => {
    await as(buyer);
    const mine = (await rows("SELECT id FROM purchase_requests WHERE buyer_company_id = $1 AND status <> 'draft' LIMIT 20", [buyer])).map((x) => x.id);
    const other = (await rows("SELECT p.id FROM purchase_requests p JOIN offers o ON o.request_id = p.id WHERE p.buyer_company_id <> $1 LIMIT 1", [buyer]))[0].id;
    const quick = await rows('SELECT * FROM rfq_offer_counts($1::uuid[]) ORDER BY 1', [[...mine, other]]);
    assert.deepEqual(quick, await rows('SELECT * FROM rfq_offer_counts() WHERE request_id = ANY($1) ORDER BY 1', [mine]));
    assert.ok(quick.length > 0);
  });
  await check(`the pages open in time with ${requests} requests: the server gives a query 2 s`, async () => {
    const took = {};
    for (const [who, call] of [[supplier, 'rfq_home()'], [supplier, "rfq_analytics('supplier', 12)"], [supplier, "rfq_supplier_feed('matching')"], [supplier, "message_threads('supplier')"], [buyer, 'rfq_home()'], [buyer, "message_threads('buyer')"], [buyer, 'rfq_public_feed(NULL, NULL, NULL, NULL)']]) {
      await as(who);
      const start = performance.now();
      await db.query(`SELECT ${call}`);
      took[call] = Math.round(performance.now() - start);
    }
    console.log('  ms: ' + Object.entries(took).map(([call, ms]) => `${call} ${ms}`).join(', '));
    for (const [call, ms] of Object.entries(took)) assert.ok(ms < 1000, `${call}: ${ms} ms`);
  });
  await check('the rollback of 095 and the migration again both work and answer the same', async () => {
    const all = async () => { await as(supplier); const [x] = await rows("SELECT rfq_home() AS home, rfq_analytics('supplier', 3) AS figures, rfq_supplier_feed('matching') AS feed, message_threads('supplier') AS threads"); return x; };
    await undo126(db);
    const now = await all();
    await db.query(readFileSync('migrations/rollback/095_speed.down.sql', 'utf8'));
    assert.deepEqual(await all(), now, 'the old functions say the same');
    await db.query(readFileSync('migrations/095_speed.sql', 'utf8'));
    assert.deepEqual(await all(), now);
  });
  console.log(`speed: ${passed} checks passed`);
} finally {
  await db.query('ROLLBACK').catch(() => {});
  await db.end();
}