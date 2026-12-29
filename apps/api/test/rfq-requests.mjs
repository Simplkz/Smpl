// C2 / TAP-027: purchase requests and their moderation. Synthetic data only; local database only.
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
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_RFQ_REQUESTS_TEST_PORT ?? 3014);
const origin = `http://127.0.0.1:${port}`;
// Letters only: a run id of digits (12345678) reads as a phone number and the contact filter refuses the text.
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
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
    [`rfq-req-${label}-${runId}@example.test`],
  );
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  return { id, hash, cookie: `smpl_session=${token}` };
}

// A moderator whose second factor is confirmed for this session (the enrolment itself is covered by the smoke test).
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
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const form = (changes = {}) => ({
  title: 'Кабель и автоматы для цеха',
  categoryCode: 'cables',
  description: 'Нужен кабель ВВГнг 3x2,5 и автоматы 16 А, сертификаты обязательны',
  neededBy: aktobeDate(14),
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
  budgetMinor: '50000000',
  budgetVisible: false,
  paymentTerms: 'postpay',
  vatRequired: true,
  deliveryMode: 'to_buyer',
  partialAllowed: true,
  items: [
    { name: 'Кабель ВВГнг-LS 3x2,5', qty: '250.5', unit: 'm', analogsAllowed: false },
    { name: 'Автомат 16 А', brand: 'IEK', specs: 'C16, 1P', qty: 40, unit: 'pcs' },
  ],
  ...changes,
});

await owner.connect();
await app.connect();
const api = await startApi();
try {
  const buyer = await user('buyer');
  const verifiedBuyer = await user('verified');
  const stranger = await user('stranger');
  const supplierOnly = await user('supplier');
  const mod = await moderator('moderator');
  const created = await call(buyer, 'POST', '/v1/companies', { legalName: `Покупатель ${runId}`, businessType: 'TOO' });
  const company = created.body.id;
  const verified = (await call(verifiedBuyer, 'POST', '/v1/companies', { legalName: `Проверенный ${runId}`, businessType: 'TOO' })).body.id;
  // Approved verification, set directly: the verification flow itself is covered by the smoke test.
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [verified]);
  await owner.query('COMMIT');
  const strangerCompany = (await call(stranger, 'POST', '/v1/companies', { legalName: `Чужая ${runId}`, businessType: 'IP' })).body.id;
  const supplierCompany = (await call(supplierOnly, 'POST', '/v1/companies',
    { legalName: `Поставщик ${runId}`, businessType: 'IP', isBuyer: false, isSupplier: true })).body.id;
  const base = `/v1/companies/${company}/requests`;
  let draft;

  await check('a buyer creates a draft with items and a public number', async () => {
    const response = await call(buyer, 'POST', base, form());
    assert.equal(response.status, 201);
    draft = response.body;
    assert.match(draft.publicNo, /^OM-\d{4}-\d{6}$/);
    assert.equal(draft.status, 'draft');
    assert.equal(draft.revision, 1);
    assert.equal(draft.cityCode, 'aktobe');
    assert.equal(draft.budgetMinor, '50000000');
    assert.deepEqual(draft.items.map((i) => [i.lineNo, i.name, i.qty, i.unit, i.analogsAllowed]),
      [[1, 'Кабель ВВГнг-LS 3x2,5', '250.5', 'm', false], [2, 'Автомат 16 А', '40', 'pcs', true]]);
    assert.deepEqual(draft.history.map((e) => e.action), ['created']);
  });

  await check('fields are checked, and contacts are refused anywhere in the text', async () => {
    const cases = [
      [{ title: '' }, 'title'],
      [{ description: 'Звоните +7 701 123 45 67' }, 'description', 'contacts'],
      [{ title: 'Пишите на zakup@example.test' }, 'title', 'contacts'],
      [{ items: [{ name: 'Болт', specs: 'подробно на www.example.test', qty: 1, unit: 'pcs' }] }, 'items.1.specs', 'contacts'],
      [{ categoryCode: 'electrical' }, 'categoryCode'],
      [{ categoryCode: 'no_such' }, 'categoryCode'],
      [{ items: [{ name: 'Болт', qty: '1.5', unit: 'pcs' }] }, 'items.1.qty'],
      [{ items: [{ name: 'Кабель', qty: '2.255', unit: 'm' }] }, 'items.1.qty'],
      [{ items: [{ name: 'Кабель', qty: '0', unit: 'm' }] }, 'items.1.qty'],
      [{ items: [{ name: 'Кабель', qty: 1, unit: 'barrel' }] }, 'items.1.unit'],
      [{ items: [] }, 'items'],
      [{ items: Array.from({ length: 51 }, () => ({ name: 'Болт', qty: 1, unit: 'pcs' })) }, 'items'],
      [{ offersDueAt: new Date(Date.now() - day).toISOString() }, 'offersDueAt'],
      [{ offersDueAt: new Date(Date.now() + 61 * day).toISOString() }, 'offersDueAt'],
      [{ neededBy: aktobeDate(1) }, 'offersDueAt'],
      [{ neededBy: aktobeDate(-1) }, 'neededBy'],
      [{ budgetMinor: '-5' }, 'budgetMinor'],
      [{ budgetMinor: null, budgetVisible: true }, 'budgetVisible'],
      [{ paymentTerms: 'barter' }, 'paymentTerms'],
      [{ contacts: 'x' }, 'contacts'],
    ];
    for (const [changes, field, reason] of cases) {
      const response = await call(buyer, 'POST', base, form(changes));
      assert.equal(response.status, 400, JSON.stringify(changes).slice(0, 80));
      assert.equal(response.body.field, field, JSON.stringify(changes).slice(0, 80));
      if (reason) assert.equal(response.body.reason, reason);
    }
    const { rows: [{ count }] } = await owner.query('SELECT count(*)::int FROM purchase_requests WHERE buyer_company_id = $1', [company]);
    assert.equal(count, 1, 'refused forms leave nothing behind');
  });

  await check('a draft is saved in place; only buyer companies have requests', async () => {
    const saved = await call(buyer, 'PUT', `${base}/${draft.id}`, form({ items: [{ name: 'Кабель ВВГнг-LS 3x2,5', qty: 300, unit: 'm' }] }));
    assert.equal(saved.status, 200);
    assert.equal(saved.body.revision, 1);
    assert.equal(saved.body.items.length, 1);
    assert.equal(saved.body.publicNo, draft.publicNo);
    assert.equal((await call(supplierOnly, 'POST', `/v1/companies/${supplierCompany}/requests`, form())).status, 409);
  });

  await check('without approved verification a submitted request waits for a moderator', async () => {
    const submitted = await call(buyer, 'POST', `${base}/${draft.id}/publish`);
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    assert.equal(submitted.body.status, 'pending_moderation');
    assert.ok(submitted.body.submittedAt);
    assert.equal(submitted.body.publishedAt, null);
    assert.equal((await call(buyer, 'POST', `${base}/${draft.id}/publish`)).status, 409);
    assert.equal((await call(buyer, 'PUT', `${base}/${draft.id}`, form())).status, 409);
  });

  await check('only a moderator with a confirmed second factor sees the queue', async () => {
    assert.equal((await call(buyer, 'GET', '/v1/moderation/requests')).status, 403);
    const queue = await call(mod, 'GET', '/v1/moderation/requests');
    assert.equal(queue.status, 200);
    const entry = queue.body.items.find((item) => item.id === draft.id);
    assert.ok(entry, 'the waiting request is in the queue');
    assert.equal(entry.company, `Покупатель ${runId}`);
    assert.equal(entry.items.length, 1);
    await owner.query('DELETE FROM moderator_sessions WHERE token_hash = $1', [mod.hash]);
    assert.equal((await call(mod, 'GET', '/v1/moderation/requests')).status, 403);
    await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [mod.hash, mod.id]);
  });

  await check('a rejection returns the draft with a reason; the edit is a new revision', async () => {
    const decide = `/v1/moderation/requests/${draft.id}/decision`;
    assert.equal((await call(mod, 'POST', decide, { decision: 'reject' })).status, 400, 'a rejection needs a reason');
    assert.equal((await call(buyer, 'POST', decide, { decision: 'approve' })).status, 403);
    const rejected = await call(mod, 'POST', decide, { decision: 'reject', reason: 'Уточните марку кабеля' });
    assert.deepEqual(rejected.body, { id: draft.id, status: 'draft' });
    const back = await call(buyer, 'GET', `${base}/${draft.id}`);
    assert.equal(back.body.status, 'draft');
    assert.equal(back.body.moderationReason, 'Уточните марку кабеля');
    const edited = await call(buyer, 'PUT', `${base}/${draft.id}`, form({ title: 'Кабель ВВГнг-LS и автоматы IEK' }));
    assert.equal(edited.body.revision, 2, 'the submitted revision 1 stays as the moderator saw it');
    const { rows: [first] } = await owner.query("SELECT title FROM request_revisions WHERE request_id = $1 AND revision_no = 1", [draft.id]);
    assert.equal(first.title, 'Кабель и автоматы для цеха');
    assert.equal((await call(buyer, 'POST', `${base}/${draft.id}/publish`)).body.status, 'pending_moderation');
    const approved = await call(mod, 'POST', decide, { decision: 'approve' });
    assert.deepEqual(approved.body, { id: draft.id, status: 'open' });
    const open = await call(buyer, 'GET', `${base}/${draft.id}`);
    assert.equal(open.body.status, 'open');
    assert.equal(open.body.moderationReason, null);
    assert.ok(open.body.publishedAt);
    assert.deepEqual(open.body.history.map((e) => `${e.action}:${e.actorKind}:${e.toStatus}`), [
      'created:buyer:draft', 'edited:buyer:draft', 'submitted:buyer:pending_moderation', 'rejected:moderator:draft',
      'edited:buyer:draft', 'submitted:buyer:pending_moderation', 'approved:moderator:open']);
    const { rows: audit } = await owner.query(
      "SELECT action FROM moderator_audit WHERE actor_user_id = $1 AND action LIKE 'request_%' ORDER BY id", [mod.id]);
    assert.deepEqual(audit.map((row) => row.action), ['request_queue', 'request_reject', 'request_approve']);
  });

  await check('an open request changes only by a new revision; the category stays', async () => {
    assert.equal((await call(buyer, 'POST', `${base}/${draft.id}/revisions`, form({ categoryCode: 'breakers' }))).body.field, 'categoryCode');
    const revised = await call(buyer, 'POST', `${base}/${draft.id}/revisions`, form({ title: 'Кабель и автоматы, срок сдвинут', neededBy: aktobeDate(20) }));
    assert.equal(revised.status, 200);
    assert.equal(revised.body.revision, 3);
    assert.equal(revised.body.status, 'pending_moderation', 'an unverified company goes back to the moderator');
    assert.equal((await call(mod, 'POST', `/v1/moderation/requests/${draft.id}/decision`, { decision: 'approve' })).body.status, 'open');
  });

  await check('submitted revisions and their items cannot be changed even in the database', async () => {
    await assert.rejects(owner.query("UPDATE request_revisions SET title = 'Подмена' WHERE request_id = $1 AND revision_no = 1", [draft.id]),
      (error) => error.code === 'SM141');
    await assert.rejects(owner.query('DELETE FROM request_items WHERE request_id = $1 AND revision_no = 3', [draft.id]),
      (error) => error.code === 'SM141');
    await assert.rejects(owner.query("INSERT INTO request_items (request_id, revision_no, line_no, name, requested_qty, unit_code, analogs_allowed) VALUES ($1, 3, 9, 'Лишнее', 1, 'pcs', true)", [draft.id]),
      (error) => error.code === 'SM141');
  });

  await check('a verified company opens at once; closing needs a reason and is final', async () => {
    const own = `/v1/companies/${verified}/requests`;
    const made = await call(verifiedBuyer, 'POST', own, form({ categoryCode: 'svc_loading', title: 'Перевозка оборудования',
      items: [{ name: 'Перевозка станка 3 т по городу', qty: 1, unit: 'job' }] }));
    assert.equal(made.status, 201);
    const opened = await call(verifiedBuyer, 'POST', `${own}/${made.body.id}/publish`);
    assert.equal(opened.body.status, 'open');
    assert.ok(!(await call(mod, 'GET', '/v1/moderation/requests')).body.items.some((i) => i.id === made.body.id));
    assert.equal((await call(verifiedBuyer, 'POST', `${own}/${made.body.id}/close`, {})).status, 400);
    // C6: "supplier selected" comes only from a selection of an offer.
    const direct = await call(verifiedBuyer, 'POST', `${own}/${made.body.id}/close`, { reason: 'supplier_selected' });
    assert.deepEqual([direct.status, direct.body.field, direct.body.reason], [400, 'reason', 'use_selection']);
    const closed = await call(verifiedBuyer, 'POST', `${own}/${made.body.id}/close`, { reason: 'not_needed' });
    assert.equal(closed.body.status, 'closed');
    assert.equal(closed.body.closeReason, 'not_needed');
    assert.equal((await call(verifiedBuyer, 'POST', `${own}/${made.body.id}/close`, { reason: 'other' })).status, 409);
    assert.equal((await call(verifiedBuyer, 'POST', `${own}/${made.body.id}/cancel`)).status, 409);
    const revisedClosed = await call(verifiedBuyer, 'POST', `${own}/${made.body.id}/revisions`, form());
    assert.equal(revisedClosed.status, 409);
  });

  await check('an open request past its deadline expires and can still be closed; a draft can be cancelled', async () => {
    const own = `/v1/companies/${verified}/requests`;
    const made = await call(verifiedBuyer, 'POST', own, form());
    await call(verifiedBuyer, 'POST', `${own}/${made.body.id}/publish`);
    await owner.query("UPDATE purchase_requests SET offers_due_at = now() - interval '1 minute' WHERE id = $1", [made.body.id]);
    const listed = await call(verifiedBuyer, 'GET', `${own}?status=expired`);
    assert.ok(listed.body.items.some((item) => item.id === made.body.id && item.status === 'expired'));
    assert.equal((await call(verifiedBuyer, 'POST', `${own}/${made.body.id}/close`, { reason: 'no_suitable_offers' })).body.status, 'closed');
    const second = await call(verifiedBuyer, 'POST', own, form());
    assert.equal((await call(verifiedBuyer, 'POST', `${own}/${second.body.id}/cancel`)).body.status, 'cancelled');
    assert.equal((await call(verifiedBuyer, 'GET', `${own}?status=bogus`)).status, 400);
  });

  await check('other companies see nothing, through the API or the database', async () => {
    assert.equal((await call(stranger, 'GET', `${base}/${draft.id}`)).status, 404);
    assert.equal((await call(stranger, 'GET', base)).status, 404);
    assert.equal((await call(stranger, 'GET', `/v1/companies/${strangerCompany}/requests/${draft.id}`)).status, 404);
    assert.equal((await call(stranger, 'POST', `/v1/companies/${strangerCompany}/requests/${draft.id}/cancel`)).status, 404);
    assert.equal((await call(null, 'GET', base)).status, 401);
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [stranger.id, strangerCompany]);
      for (const table of ['purchase_requests', 'request_revisions', 'request_items', 'request_events']) {
        const { rows } = await app.query(`SELECT * FROM ${table} WHERE ${table === 'purchase_requests' ? 'id' : 'request_id'} = $1`, [draft.id]);
        assert.equal(rows.length, 0, table);
      }
      await assert.rejects(app.query("UPDATE purchase_requests SET status = 'open'"), /permission denied/);
    } finally {
      await app.query('ROLLBACK');
    }
    await app.query('BEGIN');
    try {
      // Even in the buyer's own context the runtime role writes only through the functions.
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [buyer.id, company]);
      await assert.rejects(app.query("UPDATE purchase_requests SET status = 'closed', close_reason = 'other' WHERE id = $1", [draft.id]), /permission denied/);
    } finally {
      await app.query('ROLLBACK');
    }
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [buyer.id, company]);
      await assert.rejects(app.query('SELECT public.rfq_write_revision($1, 9, $2::jsonb, $3, false)', [draft.id, '{}', buyer.id]), /permission denied/);
    } finally {
      await app.query('ROLLBACK');
    }
  });

  await check('TAP-181: tonnes, cubic metres and litres are units of a request; a unit in use cannot be taken back', async () => {
    const items = [{ name: 'Цемент М400', qty: '5.125', unit: 't' }, { name: 'Бетон М300', qty: '12.5', unit: 'm3' }, { name: 'Дизтопливо', qty: 200, unit: 'l' }];
    const saved = await call(buyer, 'POST', base, form({ items }));
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.items.map((x) => [Number(x.qty), x.unit]), [[5.125, 't'], [12.5, 'm3'], [200, 'l']]);
    const back = readFileSync('migrations/rollback/123_bulk_units.down.sql', 'utf8'), put = readFileSync('migrations/123_bulk_units.sql', 'utf8');
    await owner.query('BEGIN');
    try {
      await owner.query('SAVEPOINT s');
      await assert.rejects(owner.query(back), { code: '23503' });
    } finally { await owner.query('ROLLBACK'); }
    assert.equal((await call(buyer, 'PUT', `${base}/${saved.body.id}`, form())).status, 200);
    await owner.query('BEGIN');
    try { await owner.query(back); await owner.query(put); assert.equal((await owner.query("SELECT count(*)::int AS n FROM rfq_units WHERE code IN ('t', 'm3', 'l')")).rows[0].n, 3); } finally { await owner.query('ROLLBACK'); }
  });
  console.log(`RFQ request checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
