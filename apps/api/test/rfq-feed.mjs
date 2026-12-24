// C3 / TAP-027: the supplier feed and operator invitations. Synthetic data only; local database only.
// Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_RFQ_FEED_TEST_PORT ?? 3015);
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
    [`rfq-feed-${label}-${runId}@example.test`],
  );
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  return { id, hash, cookie: `smpl_session=${token}` };
}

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

async function company(who, name, extra = {}) {
  const response = await call(who, 'POST', '/v1/companies', { legalName: `${name} ${runId}`, businessType: 'TOO', ...extra });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.id;
}

async function approve(companyId) {
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [companyId]);
  await owner.query('COMMIT');
}

const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const form = (changes = {}) => ({
  title: 'Кабель для нового цеха',
  categoryCode: 'cables',
  description: 'Кабель ВВГнг 3x2,5, нужна доставка на объект',
  neededBy: aktobeDate(14),
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
  budgetMinor: '90000000',
  items: [{ name: 'Кабель ВВГнг-LS 3x2,5', qty: '300', unit: 'm' }],
  ...changes,
});

await owner.connect();
await app.connect();
const api = await startApi();
try {
  const buyer = await user('buyer');
  const supplierA = await user('supplier-a');
  const supplierB = await user('supplier-b');
  const both = await user('both');
  const plain = await user('plain');
  const op = await moderator('operator');
  const buyerCompany = await company(buyer, 'Завод покупатель');
  await approve(buyerCompany);
  const companyA = await company(supplierA, 'Электро поставщик', { isBuyer: false, isSupplier: true });
  const companyB = await company(supplierB, 'Инструмент поставщик', { isBuyer: false, isSupplier: true });
  const companyBoth = await company(both, 'Покупает и продаёт', { isSupplier: true });
  const plainCompany = await company(plain, 'Только покупатель');
  // A serves the whole Electrical section, B only tools; the dual company sells cables itself.
  assert.equal((await call(supplierA, 'PUT', `/v1/companies/${companyA}/supplier-profile`, { categories: ['electrical'], serviceArea: 'region' })).status, 200);
  assert.equal((await call(supplierB, 'PUT', `/v1/companies/${companyB}/supplier-profile`, { categories: ['tools'] })).status, 200);
  assert.equal((await call(both, 'PUT', `/v1/companies/${companyBoth}/supplier-profile`, { categories: ['cables'] })).status, 200);
  const requests = `/v1/companies/${buyerCompany}/requests`;
  const made = await call(buyer, 'POST', requests, form());
  const open = (await call(buyer, 'POST', `${requests}/${made.body.id}/publish`)).body;
  assert.equal(open.status, 'open');
  assert.equal(open.visibility, 'feed');
  const feed = (who, companyId, scope = '') => call(who, 'GET', `/v1/companies/${companyId}/feed${scope ? `?scope=${scope}` : ''}`);
  // The dual company's own request must never reach its own supplier feed.
  const own = await call(both, 'POST', `/v1/companies/${companyBoth}/requests`, form({ title: 'Свой кабель' }));
  await approve(companyBoth);
  assert.equal((await call(both, 'POST', `/v1/companies/${companyBoth}/requests/${own.body.id}/publish`)).body.status, 'open');

  await check('a supplier sees open requests in its categories; a section covers its categories', async () => {
    const a = await feed(supplierA, companyA);
    assert.equal(a.status, 200);
    const entry = a.body.items.find((item) => item.id === open.id);
    assert.ok(entry, 'electrical section covers cables');
    assert.equal(entry.publicNo, open.publicNo);
    assert.equal(entry.itemCount, 1);
    assert.equal(entry.invited, false);
    assert.ok(!(await feed(supplierB, companyB)).body.items.some((item) => item.id === open.id), 'tools supplier does not see cables');
    const bothFeed = (await feed(both, companyBoth)).body.items;
    assert.ok(bothFeed.some((item) => item.id === open.id), 'the dual company sees the other buyer');
    assert.ok(!bothFeed.some((item) => item.id === own.body.id), 'never its own request');
    assert.ok((await feed(supplierA, companyA)).body.items.some((item) => item.id === own.body.id));
  });

  await check('TAP-087: a supplier sees requests of its city, its region or the whole country, as it chose', async () => {
    const path = `/v1/companies/${companyA}/supplier-profile`;
    const sees = async (cityCode, serviceArea) => {
      assert.equal((await call(supplierA, 'PATCH', `/v1/companies/${companyA}`, { cityCode })).status, 200);
      assert.equal((await call(supplierA, 'PUT', path, { categories: ['electrical'], serviceArea })).status, 200);
      return (await feed(supplierA, companyA)).body.items.some((r) => r.id === open.id);
    };
    // The request is in Aktobe.
    assert.deepEqual([await sees('alga', 'city'), await sees('alga', 'region'), await sees('alga', 'country')], [false, true, true]);
    assert.deepEqual([await sees('astana', 'region'), await sees('almaty', 'region'), await sees('semey', 'region'), await sees('astana', 'country')], [false, false, false, true]);
    assert.equal(await sees('aktobe', 'region'), true);
  });

  await check('the supplier view has no buyer company, no buyer ids and no hidden budget', async () => {
    const list = (await feed(supplierA, companyA)).body.items.find((item) => item.id === open.id);
    const detail = await call(supplierA, 'GET', `/v1/companies/${companyA}/feed/${open.id}`);
    assert.equal(detail.status, 200);
    for (const view of [list, detail.body]) {
      const text = JSON.stringify(view);
      assert.ok(!text.includes(buyerCompany) && !text.includes(buyer.id), 'no buyer ids');
      assert.ok(!text.includes('Завод покупатель'), 'no buyer name');
      for (const key of ['company', 'buyerCompanyId', 'createdBy', 'moderationReason', 'history']) assert.ok(!(key in view), key);
      assert.equal(view.budgetMinor, null, 'the budget is hidden unless the buyer shows it');
    }
    assert.equal(detail.body.items[0].qty, '300');
    assert.equal(detail.body.deliveryMode, 'any');
    const shown = await call(buyer, 'POST', requests, form({ budgetVisible: true, title: 'Кабель с бюджетом' }));
    await call(buyer, 'POST', `${requests}/${shown.body.id}/publish`);
    const withBudget = await call(supplierA, 'GET', `/v1/companies/${companyA}/feed/${shown.body.id}`);
    assert.equal(withBudget.body.budgetMinor, '90000000');
  });

  await check('drafts, waiting, closed and expired requests and other categories stay out of reach', async () => {
    assert.equal((await call(supplierB, 'GET', `/v1/companies/${companyB}/feed/${open.id}`)).status, 404);
    const draft = await call(buyer, 'POST', requests, form({ title: 'Черновик кабеля' }));
    assert.equal((await call(supplierA, 'GET', `/v1/companies/${companyA}/feed/${draft.body.id}`)).status, 404);
    const waiting = await call(plain, 'POST', `/v1/companies/${plainCompany}/requests`, form({ title: 'Кабель на проверке' }));
    assert.equal((await call(plain, 'POST', `/v1/companies/${plainCompany}/requests/${waiting.body.id}/publish`)).body.status, 'pending_moderation');
    assert.equal((await call(supplierA, 'GET', `/v1/companies/${companyA}/feed/${waiting.body.id}`)).status, 404);
    const closed = await call(buyer, 'POST', requests, form({ title: 'Кабель закрыт' }));
    await call(buyer, 'POST', `${requests}/${closed.body.id}/publish`);
    await call(buyer, 'POST', `${requests}/${closed.body.id}/close`, { reason: 'not_needed' });
    assert.equal((await call(supplierA, 'GET', `/v1/companies/${companyA}/feed/${closed.body.id}`)).status, 404);
    const late = await call(buyer, 'POST', requests, form({ title: 'Кабель просрочен' }));
    await call(buyer, 'POST', `${requests}/${late.body.id}/publish`);
    await owner.query("UPDATE purchase_requests SET offers_due_at = now() - interval '1 minute' WHERE id = $1", [late.body.id]);
    assert.ok(!(await feed(supplierA, companyA)).body.items.some((item) => item.id === late.body.id));
    assert.equal((await call(supplierA, 'GET', `/v1/companies/${companyA}/feed/${late.body.id}`)).status, 404);
    assert.equal((await feed(plain, plainCompany)).status, 409, 'a company that is not a supplier has no feed');
    assert.equal((await feed(supplierA, companyB)).status, 404, 'only members read a company feed');
    assert.equal((await feed(supplierA, companyA, 'everything')).status, 400);
    assert.equal((await call(null, 'GET', `/v1/companies/${companyA}/feed`)).status, 401);
  });

  let privateRequest;
  await check('a request for invited suppliers only stays out of the feed', async () => {
    const made2 = await call(buyer, 'POST', requests, form({ title: 'Кабель по приглашению', visibility: 'invited' }));
    assert.equal(made2.status, 201);
    assert.equal(made2.body.visibility, 'invited');
    assert.equal((await call(buyer, 'POST', requests, form({ visibility: 'everyone' }))).body.field, 'visibility');
    privateRequest = (await call(buyer, 'POST', `${requests}/${made2.body.id}/publish`)).body;
    assert.equal(privateRequest.status, 'open');
    assert.ok(!(await feed(supplierA, companyA)).body.items.some((item) => item.id === privateRequest.id));
    assert.equal((await call(supplierA, 'GET', `/v1/companies/${companyA}/feed/${privateRequest.id}`)).status, 404);
  });

  await check('the operator lists open requests and suitable suppliers, never the buyer itself', async () => {
    assert.equal((await call(buyer, 'GET', '/v1/moderation/requests?status=open')).status, 403);
    const listed = await call(op, 'GET', '/v1/moderation/requests?status=open');
    assert.equal(listed.status, 200);
    const entry = listed.body.items.find((item) => item.id === privateRequest.id);
    assert.equal(entry.visibility, 'invited');
    assert.equal(entry.invitations, 0);
    assert.equal((await call(op, 'GET', '/v1/moderation/requests?status=closed')).status, 400);
    const candidates = await call(op, 'GET', `/v1/moderation/requests/${privateRequest.id}/suppliers`);
    assert.equal(candidates.status, 200);
    const ids = candidates.body.items.map((item) => item.companyId);
    assert.ok(ids.includes(companyA) && ids.includes(companyBoth), 'cable suppliers are suggested');
    assert.ok(!ids.includes(companyB), 'a tools supplier is not suggested');
    assert.ok(!ids.includes(buyerCompany), 'never the buyer');
  });

  await check('P1 matching (069): a score with its parts, best first, weights from the table, a count for the buyer', async () => {
    const path = `/v1/moderation/requests/${privateRequest.id}/suppliers`;
    const list = async () => (await call(op, 'GET', path)).body.items;
    const pick = (items, id) => items.find((item) => item.companyId === id);
    let items = await list();
    for (const item of items) {
      assert.ok(Number.isInteger(item.score) && item.score >= 0 && item.score <= 100, 'a score of 0-100');
      assert.deepEqual(Object.keys(item.parts).sort(), ['category', 'contacts', 'keywords', 'location', 'responses', 'speed', 'verification']);
    }
    assert.deepEqual(items.map((item) => item.score), [...items.map((item) => item.score)].sort((a, b) => b - a), 'best first');
    assert.equal(pick(items, companyBoth).parts.category, 1, 'the exact category');
    assert.equal(pick(items, companyA).parts.category, 0.7, 'only the section');
    assert.equal(pick(items, companyA).parts.responses, 0.5, 'no history: neutral');
    assert.equal(pick(items, companyA).parts.keywords, 0, 'no description: no words found');
    const before = pick(items, companyA).score;
    assert.equal((await call(supplierA, 'PUT', `/v1/companies/${companyA}/supplier-profile`,
      { categories: ['electrical'], serviceArea: 'region', description: 'Кабельная продукция ВВГнг и щиты' })).status, 200);
    items = await list();
    assert.ok(pick(items, companyA).parts.keywords > 0, 'words of the request found in the description');
    assert.ok(pick(items, companyA).score > before, 'the score grows');
    // Only verification counts: the approved company gets 100, the unapproved one 0. Then the weights come back.
    const { rows: saved } = await owner.query('SELECT feature, weight FROM matching_weights');
    try {
      await owner.query("UPDATE matching_weights SET weight = CASE feature WHEN 'verification' THEN 1 ELSE 0 END");
      items = await list();
      assert.equal(pick(items, companyBoth).score, 100);
      assert.equal(pick(items, companyA).score, 0);
      assert.ok(items.findIndex((item) => item.companyId === companyBoth) < items.findIndex((item) => item.companyId === companyA), 'approved above');
    } finally {
      for (const row of saved) await owner.query('UPDATE matching_weights SET weight = $2 WHERE feature = $1', [row.feature, row.weight]);
    }
    assert.ok(!JSON.stringify(await list()).includes(buyerCompany));
    const reach = await call(buyer, 'GET', `${requests}/${privateRequest.id}/reach`);
    assert.equal(reach.status, 200);
    assert.equal(reach.body.suppliers, (await list()).length, 'the same suppliers, counted');
    assert.deepEqual(Object.keys(reach.body), ['suppliers'], 'a count, no names');
    assert.equal((await call(supplierA, 'GET', `${requests}/${privateRequest.id}/reach`)).status, 404, 'only the buyer company');
    assert.equal((await call(both, 'GET', `/v1/companies/${companyBoth}/requests/${privateRequest.id}/reach`)).status, 404, 'not another buyer');
  });

  await check('P1 matching with history: answers, speed and purchases come from 180 days of invitations, offers and selections', async () => {
    const supplierC = await user('supplier-c');
    const companyC = await company(supplierC, 'История поставщик', { isBuyer: false, isSupplier: true });
    assert.equal((await call(supplierC, 'PUT', `/v1/companies/${companyC}/supplier-profile`, { categories: ['cables'] })).status, 200);
    const { rows } = await owner.query('SELECT id, title FROM purchase_requests WHERE buyer_company_id = $1', [buyerCompany]);
    const byTitle = (title) => rows.find((row) => row.title === title).id;
    const answered = [open.id, byTitle('Кабель с бюджетом'), byTitle('Кабель закрыт')];
    const unanswered = byTitle('Кабель просрочен'); // its offer period is over
    const tooOld = byTitle('Черновик кабеля');
    await owner.query('BEGIN');
    try {
      await owner.query('SET LOCAL session_replication_role = replica');
      // Invited 5 days ago, answered 48 hours later: speed (168 - 48) / 144 = 0.83.
      for (const request of [...answered, unanswered]) {
        await owner.query("INSERT INTO request_invitations (request_id, supplier_company_id, invited_by, invited_at) VALUES ($1, $2, $3, now() - interval '5 days')", [request, companyC, op.id]);
      }
      // 200 days ago: outside the window, so it does not count as an unanswered invitation.
      await owner.query("INSERT INTO request_invitations (request_id, supplier_company_id, invited_by, invited_at) VALUES ($1, $2, $3, now() - interval '200 days')", [tooOld, companyC, op.id]);
      const outcomes = ['purchased', 'purchased', 'not_purchased'];
      for (const [index, request] of answered.entries()) {
        const { rows: [offer] } = await owner.query(
          `INSERT INTO offers (request_id, supplier_company_id, created_by, current_version, valid_until, created_at)
           VALUES ($1, $2, $3, 1, now() + interval '10 days', now() - interval '3 days') RETURNING id`, [request, companyC, supplierC.id]);
        await owner.query(
          `INSERT INTO offer_versions (offer_id, version_no, request_revision, delivery_mode, delivery_cost_minor, lead_days, vat_included,
             valid_until, items_total_minor, total_minor, created_by) VALUES ($1, 1, 1, 'pickup', 0, 1, true, now() + interval '10 days', 100, 100, $2)`,
          [offer.id, supplierC.id]);
        await owner.query(
          `INSERT INTO request_selections (request_id, offer_id, offer_version, supplier_company_id, total_minor, selected_by, buyer_consent_at,
             purchase_outcome, outcome_at) VALUES ($1, $2, 1, $3, 100, $4, now(), $5, now())`, [request, offer.id, companyC, buyer.id, outcomes[index]]);
      }
      await owner.query('COMMIT');
    } catch (error) {
      await owner.query('ROLLBACK');
      throw error;
    }
    const items = (await call(op, 'GET', `/v1/moderation/requests/${privateRequest.id}/suppliers`)).body.items;
    const c = items.find((item) => item.companyId === companyC);
    assert.ok(c, 'the supplier with history is a candidate');
    assert.equal(c.parts.responses, 0.75, '3 answered of 4 invitations in the window');
    assert.equal(c.parts.speed, 0.83, 'answered 48 hours after the invitation');
    assert.equal(c.parts.contacts, 0.67, '2 purchases of 3 decided selections');
    assert.equal(c.parts.category, 1);
    // Every part times its weight, the same sum the database makes.
    const { rows: weights } = await owner.query('SELECT feature, weight::float AS weight FROM matching_weights');
    const sum = weights.reduce((total, w) => total + w.weight, 0);
    assert.equal(c.score, Math.round(100 * weights.reduce((total, w) => total + w.weight * c.parts[w.feature], 0) / sum));
  });

  await check('the operator invites; the invited supplier sees the request and the view is recorded', async () => {
    const path = `/v1/moderation/requests/${privateRequest.id}/invitations`;
    assert.equal((await call(buyer, 'POST', path, { supplierCompanyId: companyB })).status, 403);
    // The operator may invite a supplier outside the listed categories.
    const invited = await call(op, 'POST', path, { supplierCompanyId: companyB });
    assert.deepEqual(invited.body, { requestId: privateRequest.id, supplierCompanyId: companyB, result: 'invited' });
    assert.equal((await call(op, 'POST', path, { supplierCompanyId: companyB })).body.result, 'already');
    const invitedFeed = (await feed(supplierB, companyB, 'invited')).body.items;
    assert.deepEqual(invitedFeed.map((item) => [item.id, item.invited]), [[privateRequest.id, true]]);
    const { rows: [before] } = await owner.query('SELECT viewed_at FROM request_invitations WHERE request_id = $1 AND supplier_company_id = $2', [privateRequest.id, companyB]);
    assert.equal(before.viewed_at, null);
    const detail = await call(supplierB, 'GET', `/v1/companies/${companyB}/feed/${privateRequest.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.invited, true);
    const { rows: [after] } = await owner.query('SELECT viewed_at FROM request_invitations WHERE request_id = $1 AND supplier_company_id = $2', [privateRequest.id, companyB]);
    assert.ok(after.viewed_at, 'opening the invitation marks it viewed');
    assert.equal((await call(supplierA, 'GET', `/v1/companies/${companyA}/feed/${privateRequest.id}`)).status, 404, 'others still do not see it');
    const history = (await call(buyer, 'GET', `${requests}/${privateRequest.id}`)).body.history;
    const invitedEvent = history.find((event) => event.action === 'invited');
    assert.ok(invitedEvent && invitedEvent.actorKind === 'moderator');
    assert.ok(!JSON.stringify(history).includes(companyB), 'the buyer history does not name the supplier');
    const { rows: audit } = await owner.query(
      "SELECT action, outcome FROM moderator_audit WHERE actor_user_id = $1 AND action LIKE 'request_%' ORDER BY id", [op.id]);
    // Each candidate list is audited; the matching check above reads it several times.
    assert.deepEqual([...new Set(audit.map((row) => `${row.action}:${row.outcome}`))],
      ['request_open_list:succeeded', 'request_candidates:succeeded', 'request_invite:succeeded', 'request_invite:unchanged']);
  });

  await check('TAP-055: saved requests belong to the supplier company; the home page lists what needs a decision', async () => {
    const fresh = await call(buyer, 'POST', requests, form({ title: 'Кабель для обзора' }));
    const open = (await call(buyer, 'POST', `${requests}/${fresh.body.id}/publish`)).body;
    const saved = (id, companyId = companyA) => `/v1/companies/${companyId}/feed/${id}/saved`;
    assert.deepEqual((await call(supplierA, 'PUT', saved(open.id))).body, { saved: true });
    assert.equal((await call(supplierA, 'PUT', saved(open.id))).status, 200, 'saving twice is the same');
    assert.equal((await call(supplierA, 'PUT', saved(privateRequest.id))).status, 404, 'a request it cannot see is not saved');
    assert.equal((await call(supplierA, 'PUT', saved(open.id, companyB))).status, 404, 'only for the own company');
    assert.equal((await call(plain, 'PUT', saved(open.id, plainCompany))).status, 409, 'a buyer saves nothing');
    assert.equal((await feed(supplierA, companyA)).body.items.find((x) => x.id === open.id).saved, true);
    assert.equal((await feed(both, companyBoth)).body.items.find((x) => x.id === open.id).saved, false, 'another company does not see the mark');
    const list = (await feed(supplierA, companyA, 'saved')).body.items;
    assert.deepEqual(list.map((x) => [x.id, x.status, x.answered]), [[open.id, 'open', false]]);
    const viewer = await user('home-viewer');
    await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'viewer')", [companyA, viewer.id]);
    await owner.query("INSERT INTO service_roles (company_id, user_id, service, role) VALUES ($1, $2, 'rfq', 'viewer')", [companyA, viewer.id]);
    assert.equal((await call(viewer, 'PUT', saved(open.id))).status, 403, 'a viewer changes nothing');

    const home = async (who, id) => (await call(who, 'GET', `/v1/companies/${id}/home`));
    const b = (await home(supplierB, companyB)).body;
    assert.deepEqual(b.todo.map((x) => [x.kind, x.requestId]), [['invited', privateRequest.id]]);
    assert.equal(b.buyer, null);
    assert.equal(b.setup.profile, true);
    const a = (await home(supplierA, companyA)).body;
    assert.equal(a.supplier.saved, 1);
    assert.ok(!a.todo.some((x) => x.requestId === open.id), 'three days are left: not urgent yet');
    await owner.query("UPDATE purchase_requests SET offers_due_at = now() + interval '20 hours' WHERE id = $1", [open.id]);
    assert.deepEqual((await home(supplierA, companyA)).body.todo.map((x) => [x.kind, x.requestId]), [['saved_due', open.id]]);
    assert.deepEqual((await home(viewer, companyA)).body.todo, [], 'nothing to do for a viewer');
    const mine = (await home(buyer, buyerCompany)).body;
    assert.ok(mine.todo.some((x) => x.kind === 'no_offers' && x.requestId === open.id), 'the buyer is told while there is time');
    assert.equal(mine.supplier, null);
    for (const view of [a, b, list]) assert.ok(!JSON.stringify(view).includes(buyerCompany) && !JSON.stringify(view).includes('Завод покупатель'), 'the buyer stays unnamed');
    assert.equal((await home(supplierB, companyA)).status, 404);
    assert.equal((await home(null, companyA)).status, 401);

    const { rows: [due] } = await owner.query("UPDATE purchase_requests SET offers_due_at = now() - interval '1 minute' WHERE id = $1 RETURNING id", [open.id]);
    const over = (await feed(supplierA, companyA, 'saved')).body.items;
    assert.deepEqual(over.map((x) => [x.id, x.status, 'itemCount' in x]), [[due.id, 'expired', false]], 'a finished one stays in the list, without details');
    assert.ok((await home(buyer, buyerCompany)).body.todo.some((x) => x.kind === 'decide' && x.requestId === open.id));
    assert.equal((await call(buyer, 'GET', requests)).body.items.find((x) => x.id === open.id).offerCount, 0);
    assert.equal((await call(supplierA, 'DELETE', saved(open.id))).status, 200);
    assert.deepEqual((await feed(supplierA, companyA, 'saved')).body.items, []);
  });

  await check('invitations go only to suppliers of open requests, never to the buyer', async () => {
    const path = `/v1/moderation/requests/${privateRequest.id}/invitations`;
    assert.equal((await call(op, 'POST', path, { supplierCompanyId: buyerCompany })).status, 409);
    assert.equal((await call(op, 'POST', path, { supplierCompanyId: plainCompany })).status, 409);
    assert.equal((await call(op, 'POST', path, { supplierCompanyId: 'not-a-uuid' })).status, 400);
    assert.equal((await call(op, 'POST', path, { supplierCompanyId: randomUUID() })).status, 409);
    // A supplier company with no people left (068): nobody would read the invitation.
    const leaver = await user('leaver');
    const empty = await company(leaver, 'Пустой поставщик', { isBuyer: false, isSupplier: true });
    assert.equal((await call(leaver, 'PUT', `/v1/companies/${empty}/supplier-profile`, { categories: ['cables'] })).status, 200);
    const suggested = async () => (await call(op, 'GET', `/v1/moderation/requests/${privateRequest.id}/suppliers`)).body.items.map((item) => item.companyId);
    assert.ok((await suggested()).includes(empty), 'suggested while it has people');
    await owner.query('DELETE FROM company_members WHERE company_id = $1', [empty]);
    assert.ok(!(await suggested()).includes(empty), 'not suggested once empty');
    assert.equal((await call(op, 'POST', path, { supplierCompanyId: empty })).status, 409);
    await call(buyer, 'POST', `${requests}/${privateRequest.id}/cancel`);
    assert.equal((await call(op, 'POST', path, { supplierCompanyId: companyA })).status, 409);
    assert.equal((await call(op, 'GET', `/v1/moderation/requests/${privateRequest.id}/suppliers`)).status, 409);
    assert.equal((await feed(supplierB, companyB, 'invited')).body.items.length, 0, 'a cancelled request leaves the invited feed');
  });

  await check('suppliers cannot read requests or other invitations directly in the database', async () => {
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [supplierA.id, companyA]);
      assert.equal((await app.query('SELECT * FROM purchase_requests WHERE id = $1', [open.id])).rowCount, 0);
      assert.equal((await app.query('SELECT * FROM request_items WHERE request_id = $1', [open.id])).rowCount, 0);
      assert.equal((await app.query('SELECT * FROM request_invitations')).rowCount, 0, 'B invitation is not visible to A');
    } finally {
      await app.query('ROLLBACK');
    }
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [supplierA.id, companyA]);
      await assert.rejects(app.query('INSERT INTO request_invitations (request_id, supplier_company_id, invited_by) VALUES ($1, $2, $3)',
        [open.id, companyA, supplierA.id]), /permission denied/);
    } finally {
      await app.query('ROLLBACK');
    }
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [supplierA.id, companyA]);
      await assert.rejects(app.query('SELECT public.rfq_invite_supplier($1, $2)', [open.id, companyA]), (error) => error.code === 'SM144');
    } finally {
      await app.query('ROLLBACK');
    }
  });

  console.log(`RFQ feed checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
