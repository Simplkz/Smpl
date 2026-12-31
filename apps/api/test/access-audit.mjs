// TAP-191: every route of the API is asked by the wrong person. The list of routes comes from the start-up log of the server, so a new route is
// checked from its first day: without a session, by another company with the real numbers of somebody else's things, from another site, and with
// broken parameters. Everything the "victim" has written carries a mark, and no foreign answer may contain it.
// Synthetic data only; local database only. Starts the built API itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_ACCESS_TEST_PORT ?? 3098), origin = `http://127.0.0.1:${port}`, day = 86400_000;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]), mark = `Метка${runId}`;
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`access-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}
async function call(who, method, path, body, headers = {}) {
  if (body === undefined && !['GET', 'HEAD'].includes(method)) body = {};
  const form = body instanceof FormData;
  const response = await fetch(origin + path, { method, redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
  const text = await response.text();
  let read; try { read = text ? JSON.parse(text) : undefined; } catch { read = text; }
  return { status: response.status, body: read, text };
}
/** A route that takes files says so before it looks at rights: it is asked again in the form it wants. */
async function knock(who, method, path, headers = {}) {
  const x = await call(who, method, path, undefined, headers), type = x.status === 400 && /Content-Type must be ([\w/.+-]+)/.exec(x.text)?.[1];
  if (!type) return x;
  if (type === 'multipart/form-data') return call(who, method, path, file('Товар;Значение\nКабель;чужой\n', 'чужой.csv'), headers);
  const response = await fetch(origin + path, { method, headers: { Origin: origin, Cookie: who?.cookie ?? '', 'Content-Type': type, ...headers }, body: 'x' }), text = await response.text();
  return { status: response.status, text };
}
const fine = (x) => { assert.ok(x.status >= 200 && x.status < 300, `${x.status} ${x.text.slice(0, 400)}`); return x.body; };
async function company(label, sides, name) {
  const who = await user(label), made = fine(await call(who, 'POST', '/v1/companies', { legalName: name, businessType: 'TOO', ...sides }));
  const id = made.id, own = (method, path, body, by = who) => call(by, method, `/v1/companies/${id}/${path}`, body);
  fine(await own('PUT', 'contact', { personName: `Менеджер ${label === 'buyer' || label === 'seller' ? mark : 'другой'}`, phone: '+7 700 000 00 01', email: 'manager@example.test' }));
  await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]); await owner.query('COMMIT');
  if (sides.isSupplier) fine(await own('PUT', 'supplier-profile', { categories: ['cables'], delivery: true }));
  return { who, id, do: own };
}
/** Many questions, eight at a time: an audit, not a load test. */
async function each(list, ask) { const queue = [...list], out = []; await Promise.all(Array.from({ length: 8 }, async () => { while (queue.length) out.push(await ask(queue.shift())); })); return out.flat().filter(Boolean); }
const file = (text, name, fields = {}) => { const form = new FormData(); for (const [key, value] of Object.entries(fields)) form.append(key, value); form.append('file', new Blob([Buffer.from(text)]), name); return form; };

await owner.connect();
const output = [];
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', OFFICIAL_RATES: 'off', OFFICIAL_PRICES: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (chunk) => output.push(chunk)); api.stderr.on('data', (chunk) => output.push(chunk));
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(origin + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
  const routes = [...Buffer.concat(output).toString().matchAll(/Mapped \{([^,]+), (\w+)\} route/g)].map(([, path, method]) => ({ path, method, name: `${method} ${path}` })).filter((r) => r.path.startsWith('/v1/'));
  assert.ok(routes.length > 200, `routes: ${routes.length}`);
  await owner.query('UPDATE invite_settings SET enabled = true; UPDATE deal_settings SET enabled = true; UPDATE guest_settings SET enabled = true; UPDATE research_settings SET enabled = true');

  // ---------- The victim: a buyer and a supplier with one thing of every kind ----------
  const buyer = await company('buyer', { isBuyer: true, isSupplier: false }, `ТЕСТ Покупатель ${mark}`), seller = await company('seller', { isBuyer: false, isSupplier: true }, `ТЕСТ Поставщик ${mark}`);
  const thief = await company('thief', { isBuyer: true, isSupplier: true }, `ТЕСТ Чужой ${runId}`), viewer = await user('viewer');
  await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'viewer')", [buyer.id, viewer.id]);
  await owner.query("INSERT INTO service_roles (company_id, service, user_id, role) VALUES ($1, 'rfq', $2, 'viewer') ON CONFLICT DO NOTHING", [buyer.id, viewer.id]);
  const need = { title: `Кабель ${mark}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 5 * day).toISOString(), partialAllowed: true, visibility: 'invited', items: [{ name: `Кабель ВВГ ${mark}`, qty: '10', unit: 'm', analogsAllowed: true }] };
  const request = fine(await buyer.do('POST', 'requests', need)).id, draft = fine(await buyer.do('POST', 'requests', { ...need, title: `Черновик ${mark}` })).id;
  fine(await buyer.do('POST', `requests/${draft}/files`, file(`Товар;Значение\nКабель;${mark}\n`, `${mark}.csv`)));
  fine(await buyer.do('POST', `requests/${request}/publish`));
  await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE purchase_requests SET status = 'open', published_at = now() WHERE id = $1", [request]);
  await owner.query('INSERT INTO request_invitations (request_id, supplier_company_id, invited_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [request, seller.id, buyer.who.id]); await owner.query('COMMIT');
  fine(await seller.do('POST', 'supplier-goods', { items: [{ name: `Товар ${mark}`, article: 'A-1', unit: 'm', priceMinor: '48000' }] }));
  fine(await seller.do('POST', 'papers', file(`Товар;Значение\nКабель;${mark}\n`, `${mark}.csv`, { kind: 'other', title: `Документ ${mark}` })));
  const offerFile = fine(await seller.do('POST', `feed/${request}/files`, file(`Товар;Значение\nКабель;КП ${mark}\n`, `КП ${mark}.csv`))).items[0].id;
  fine(await seller.do('PUT', `feed/${request}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '300000', leadDays: 5, vatIncluded: true, validUntil: new Date(Date.now() + 20 * day).toISOString(), preliminary: true, requestRevision: 1, comment: `Условия ${mark}`, files: [offerFile], items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '50000', qty: '10', deviation: `Отличие ${mark}` }] }));
  const offer = fine(await seller.do('GET', 'offers')).items[0].id;
  fine(await buyer.do('POST', `messages/${offer}`, { body: `Вопрос ${mark}` }));
  const study = fine(await buyer.do('POST', 'research', { title: `Исследование ${mark}`, categoryCode: 'cables', context: 'commercial', need: { purpose: `Цель ${mark}`, qty: '10', unit: 'm' }, spec: { lines: [] }, basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 }, prices: [] })).id;
  assert.ok(study);
  // Every number that belongs to the victim, whatever table it is in.
  const { rows: columns } = await owner.query("SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name) WHERE c.table_schema = 'public' AND x.table_type = 'BASE TABLE' AND c.udt_name = 'uuid' AND c.column_name ~ '(company_id|request_id|offer_id|research_id)$'");
  const mine = [buyer.id, seller.id, request, draft, offer, study], ids = new Set([request, draft, offer, study, offerFile]), touched = [...new Set(columns.map((x) => x.t))];
  const has = new Set((await owner.query("SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'id' AND udt_name = 'uuid'")).rows.map((x) => x.t));
  for (const { t, c } of columns) if (has.has(t)) for (const row of (await owner.query(`SELECT id FROM "${t}" WHERE "${c}" = ANY ($1) LIMIT 5`, [mine])).rows) ids.add(row.id);
  for (const id of [thief.id]) ids.delete(id);
  /** The whole of what the victim has, as one number: a foreign write that got through would change it. */
  const whole = async () => { const parts = []; for (const t of touched) { const own = columns.filter((x) => x.t === t).map((x) => `"${x.c}" = ANY ($1)`).join(' OR '); parts.push(`${t}:${(await owner.query(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM "${t}" x WHERE ${own}`, [mine])).rows[0].h}`); } return parts; };
  const fill = (path, id, companyId) => path.replace('/companies/:companyId', `/companies/${companyId}`).replace('/companies/:id', `/companies/${companyId}`).replace(/:\w+/g, id);
  const inCompany = routes.filter((r) => /^\/v1\/companies\/:/.test(r.path)), writes = routes.filter((r) => r.method !== 'GET');

  await check(`${routes.length} routes without a session: 401, or a public page without a word of the victim`, async () => {
    const seen = await each(routes, async (r) => { const x = await knock(null, r.method, fill(r.path, request, buyer.id)); return { ...r, status: x.status, leak: x.text.includes(mark) }; });
    assert.deepEqual(seen.filter((x) => x.leak || x.status >= 500).map((x) => `${x.name} ${x.status}`), []);
    assert.deepEqual(inCompany.map((r) => seen.find((x) => x.name === r.name)).filter((x) => ![401, 404].includes(x.status)).map((x) => `${x.name} ${x.status}`), [], 'a cabinet is closed without a session');
    console.log('  answered without a session: ' + seen.filter((x) => x.status < 400).map((x) => x.name).join('; '));
  });

  await check(`${inCompany.length} routes of a cabinet by a member of another company: nothing opens and nothing changes`, async () => {
    const before = await whole(), list = [];
    for (const r of inCompany) for (const companyId of [buyer.id, seller.id]) for (const id of /:\w+/.test(r.path.replace(/^\/v1\/companies\/:\w+/, '')) ? ids : [request]) list.push({ ...r, url: fill(r.path, id, companyId) });
    const bad = await each(list, async (r) => { const x = await knock(thief.who, r.method, r.url); return x.status < 400 || x.status >= 500 || x.text.includes(mark) ? `${r.name} ${x.status} ${x.text.slice(0, 160)}` : null; });
    assert.deepEqual([...new Set(bad)], []);
    assert.deepEqual(await whole(), before);
    console.log(`  questions: ${list.length}, numbers of the victim: ${ids.size}`);
  });

  await check('the own cabinet of a stranger with the numbers of somebody else\'s things: no word of theirs, nothing changes', async () => {
    const before = await whole(), list = [];
    for (const r of routes.filter((x) => /:\w+/.test(x.path) && !/moderation|\/auth\//.test(x.path))) for (const id of ids) list.push({ ...r, url: fill(r.path, id, thief.id) });
    const bad = await each(list, async (r) => { const x = await knock(thief.who, r.method, r.url); return x.status >= 500 || x.text.includes(mark) ? `${r.name} ${x.status} ${x.text.slice(0, 160)}` : null; });
    assert.deepEqual([...new Set(bad)], []);
    assert.deepEqual(await whole(), before);
    console.log(`  questions: ${list.length}`);
  });

  await check('pages of a moderator are closed to everybody else', async () => {
    // With words that are right: the answer is about the rights and not about the form.
    const WORDS = { 'requests/:id/decision': { decision: 'approve' }, 'requests/:id/invitations': { supplierCompanyId: thief.id }, 'company-verifications/:id': { decision: 'approved' }, 'offers/:id/access': { reportId: study, reason: 'Проверка прав доступа' },
      'reviews/:id/hide': { reason: 'Проверка прав доступа' }, 'plans/:companyId': { period: 'month', reference: 'TEST-1' }, 'review-appeals/:id': { changed: true, reason: 'Проверка прав доступа' }, 'privacy/:id': { decision: 'done', answer: 'Проверка прав доступа' } };
    const list = routes.filter((r) => /moderation/.test(r.path));
    assert.ok(list.length > 10);
    assert.deepEqual(await each(list, async (r) => { const x = await call(buyer.who, r.method, fill(r.path, request, buyer.id), r.method === 'GET' ? undefined : WORDS[r.path.replace(/^\/v1\/moderation\//, '')] ?? {}); return [401, 403, 404].includes(x.status) || r.name === 'GET /v1/moderation/access' && x.body.moderator !== true ? null : `${r.name} ${x.status} ${x.text.slice(0, 200)}`; }), []);
  });

  await check('a viewer takes nothing away and sends nothing', async () => {
    const before = await whole(), list = [];
    for (const r of inCompany.filter((x) => x.method === 'DELETE' || /publish|cancel|close|withdraw|approve|revoke|archive|selection/.test(x.path) && x.method !== 'GET')) for (const id of ids) list.push({ ...r, url: fill(r.path, id, buyer.id) });
    const bad = await each(list, async (r) => { const x = await knock(viewer, r.method, r.url); return x.status < 400 || x.status >= 500 ? `${r.name} ${x.status}` : null; });
    // Leaving a company is the right of everybody in it; it is not asked with an own number here.
    assert.deepEqual([...new Set(bad)], []);
    assert.deepEqual(await whole(), before);
  });

  await check(`${writes.length} writing routes from another site are refused, whoever is signed in`, async () => {
    const bad = await each(writes, async (r) => {
      const out = [];
      for (const headers of [{ Origin: 'https://evil.example' }, { Origin: 'null' }]) { const x = await call(buyer.who, r.method, fill(r.path, request, buyer.id), {}, headers); if (![403, 404].includes(x.status)) out.push(`${r.name} ${x.status}`); }
      return out;
    });
    assert.deepEqual(bad, []);
  });

  await check('broken numbers, quotes, tags, zero bytes and nonsense in the address never break the server', async () => {
    const nonsense = ["1'%20OR%20'1'%3D'1", '%00', '%3Cscript%3Ealert(1)%3C%2Fscript%3E', '..%2F..%2Fetc%2Fpasswd', 'x'.repeat(3000), '00000000-0000-0000-0000-000000000000', '%F0%9F%98%80'], tails = ["?q='%3BDROP%20TABLE%20users--&limit=-1&page=x&months=abc&sort=%00&scope=constructor&side=__proto__&status[]=1&from=9999-99-99&weights=a:b", '?limit=99999999999999999999&months=1e9&q=%25%25%25&city=%27&category=%00'];
    const list = [];
    for (const r of routes) { for (const x of /:\w+/.test(r.path.replace(/^\/v1\/companies\/:\w+/, '')) ? nonsense : []) list.push({ ...r, url: fill(r.path, x, buyer.id) }); if (r.method === 'GET') for (const t of tails) list.push({ ...r, url: fill(r.path, request, buyer.id) + t }); }
    for (const r of inCompany) list.push({ ...r, url: r.path.replace(/:\w+/, "x'--").replace(/:\w+/g, request) });
    const bad = await each(list, async (r) => { const x = await call(buyer.who, r.method === 'DELETE' ? 'GET' : r.method, r.url); return x.status >= 500 || /syntax error|SELECT |node_modules|\.ts:\d/.test(x.text) ? `${r.name} ${r.url.slice(0, 160)} ${x.status} ${x.text.slice(0, 160)}` : null; });
    assert.deepEqual([...new Set(bad)], []);
    console.log(`  questions: ${list.length}`);
  });

  await check('bodies of a wrong shape are refused, not swallowed and not a mistake of the server', async () => {
    const shapes = [[], null, 'text', 5, { items: 'x' }, { __proto__: { admin: true }, constructor: 1 }, { title: { a: 1 }, body: [], items: [null], id: {} }, { title: 'a\u0000b', name: 'a\u0000b', body: 'a\u0000b', q: 'a\u0000b', items: [{ name: 'a\u0000b', qty: '1', unit: 'm' }] }];
    const list = writes.filter((r) => r.method !== 'DELETE' && !/\/auth\/|publish|cancel|close|withdraw|selection/.test(r.path)).flatMap((r) => shapes.map((body) => ({ ...r, body })));
    const bad = await each(list, async (r) => { const x = await fetch(origin + fill(r.path, draft, buyer.id), { method: r.method, headers: { Origin: origin, Cookie: buyer.who.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(r.body) }); const text = await x.text(); return x.status >= 500 ? `${r.name} ${JSON.stringify(r.body)} ${x.status} ${text.slice(0, 160)}` : null; });
    assert.deepEqual([...new Set(bad)], []);
    const long = await fetch(`${origin}/v1/companies/${buyer.id}/requests`, { method: 'POST', headers: { Origin: origin, Cookie: buyer.who.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'x'.repeat(5_000_000) }) });
    assert.equal(long.status, 413);
  });
  console.log(`access audit: ${passed} checks passed over ${routes.length} routes`);
} catch (error) {
  console.error('FAIL', error);
  console.error(Buffer.concat(output).toString().split('\n').filter((x) => !/Mapped|RouterExplorer|RoutesResolver|InstanceLoader/.test(x)).join('\n').slice(-3500));
  process.exitCode = 1;
} finally {
  await owner.query('ROLLBACK').catch(() => {});
  await owner.query('UPDATE guest_settings SET enabled = false; UPDATE invite_settings SET enabled = false; UPDATE deal_settings SET enabled = false; UPDATE research_settings SET enabled = false').catch(() => {}); // the next suite may share the database
  api.kill(); await owner.end();
}
