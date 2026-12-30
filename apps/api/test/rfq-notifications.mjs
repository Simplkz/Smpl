// D3 / TAP-033: RFQ notifications in the interface and by email. Synthetic data only; local database only.
// Starts the built API itself: first without the email worker (events, isolation, settings, retries), then with the
// worker writing emails into a temporary directory. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_RFQ_NOTIFICATIONS_TEST_PORT ?? 3021);
const origin = `http://127.0.0.1:${port}`;
// Letters only: a run id of digits (12345678) reads as a phone number and the contact filter refuses the text.
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const mailDirectory = await mkdtemp(join(tmpdir(), 'smpl-notify-'));
let passed = 0;

async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}

async function startApi(extra) {
  const output = [];
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, AUTH_SMTP_URL: '', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));
  child.output = output;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) assert.fail('API exited: ' + Buffer.concat(output).toString());
    if (await fetch(origin + '/health/ready').then((r) => r.ok, () => false)) return child;
    await delay(200);
  }
  child.kill();
  assert.fail('API did not become ready');
}
async function stopApi(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await exited;
}

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  const email = `notify-${label}-${runId}@example.test`;
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [email]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  return { id, email, hash, cookie: `smpl_session=${token}` };
}
async function moderator(label) {
  const who = await user(label);
  await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [who.id]);
  await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [who.id]);
  await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [who.hash, who.id]);
  return who;
}
async function call(who, method, path, body, headers = {}) {
  if (body === undefined && method !== 'GET') body = {};
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
async function company(who, name, extra = {}) {
  const response = await call(who, 'POST', '/v1/companies', { legalName: `${name} ${runId}`, businessType: 'TOO', ...extra });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const id = response.body.id;
  const contact = await call(who, 'PUT', `/v1/companies/${id}/contact`,
    { personName: `Контакт ${name}`, phone: '+77010000000', email: `contact-${runId}@example.test` });
  assert.equal(contact.status, 200, JSON.stringify(contact.body));
  return id;
}
async function asOwner(sql, values) {
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  const result = await owner.query(sql, values);
  await owner.query('COMMIT');
  return result;
}
const approveCompany = (id) => asOwner("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]);
async function join_(member, companyId) {
  await asOwner("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'member')", [companyId, member.id]);
    await asOwner("INSERT INTO service_roles (company_id, user_id, service, role) VALUES ($1, $2, 'rfq', 'member')", [companyId, member.id]);
}
const notices = async (who) => (await call(who, 'GET', '/v1/rfq/notifications')).body;
const kinds = async (who, requestId) => (await notices(who)).items.filter((n) => n.requestId === requestId).map((n) => n.kind).sort();
const rows = async (requestId) => (await owner.query(
  'SELECT n.id, n.kind, n.recipient_id, n.email_state, n.email_attempts, n.email_note FROM rfq_notifications n WHERE request_id = $1 ORDER BY created_at, id',
  [requestId])).rows;

const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const form = (changes = {}) => ({
  title: `Кабель для цеха ${runId}`,
  categoryCode: 'cables',
  description: 'Нужна доставка на объект',
  neededBy: aktobeDate(14),
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
  budgetMinor: '90000000',
  items: [{ name: 'Кабель ВВГнг-LS 3x2,5', qty: '300', unit: 'm' }, { name: 'Автомат 16 А', qty: '10', unit: 'pcs' }],
  ...changes,
});
const offerForm = (price) => ({
  deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true,
  validUntil: new Date(Date.now() + 10 * day).toISOString(),
  items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: String(price), qty: '300' },
    { lineNo: 2, availability: 'in_stock', unitPriceMinor: '50000' }],
});

await owner.connect();
// Earlier tests may leave notifications due in the shared test database; this test claims only its own.
await owner.query("UPDATE rfq_notifications SET email_due_at = now() + interval '30 days' WHERE email_state IN ('pending', 'sending')");
let api = await startApi({ NOTIFY_WORKER: 'off' });
try {
  const buyer = await user('buyer');
  const buyerColleague = await user('buyer-colleague');
  const supplierA = await user('supplier-a');
  const colleagueA = await user('colleague-a');
  const supplierB = await user('supplier-b');
  const supplierFar = await user('supplier-far');
  const dual = await user('dual');
  const op = await moderator('operator');
  const buyerCompany = await company(buyer, 'Завод покупатель');
  await join_(buyerColleague, buyerCompany);
  const companyA = await company(supplierA, 'Электро поставщик', { isBuyer: false, isSupplier: true });
  await join_(colleagueA, companyA);
  const companyB = await company(supplierB, 'Инструмент поставщик', { isBuyer: false, isSupplier: true });
  const companyFar = await company(supplierFar, 'Кабель другой город', { isBuyer: false, isSupplier: true, cityCode: 'aktobe' });
  const companyDual = await company(dual, 'Покупает и продаёт', { isSupplier: true });
  assert.equal((await call(supplierA, 'PUT', `/v1/companies/${companyA}/supplier-profile`, { categories: ['electrical'], serviceArea: 'region' })).status, 200);
  assert.equal((await call(supplierB, 'PUT', `/v1/companies/${companyB}/supplier-profile`, { categories: ['tools'] })).status, 200);
  assert.equal((await call(supplierFar, 'PUT', `/v1/companies/${companyFar}/supplier-profile`, { categories: ['cables'] })).status, 200);
  assert.equal((await call(dual, 'PUT', `/v1/companies/${companyDual}/supplier-profile`, { categories: ['cables'] })).status, 200);
  const requests = `/v1/companies/${buyerCompany}/requests`;
  const draft = (await call(buyer, 'POST', requests, form())).body;
  assert.equal((await call(buyer, 'POST', `${requests}/${draft.id}/publish`)).body.status, 'pending_moderation');

  await check('nothing is announced before moderation; after approval every member of each suitable supplier hears once', async () => {
    assert.deepEqual(await rows(draft.id), []);
    assert.equal((await call(op, 'POST', `/v1/moderation/requests/${draft.id}/decision`, { decision: 'approve' })).body.status, 'open');
    assert.deepEqual(await kinds(supplierA, draft.id), ['request_matched']);
    assert.deepEqual(await kinds(colleagueA, draft.id), ['request_matched']);
    assert.deepEqual(await kinds(supplierFar, draft.id), ['request_matched'], 'same city as the request');
    assert.deepEqual(await kinds(dual, draft.id), ['request_matched']);
    assert.deepEqual(await kinds(supplierB, draft.id), [], 'tools do not suit cables');
    assert.deepEqual(await kinds(buyer, draft.id), [], 'the buyer is not told about its own request');
    const entry = (await notices(supplierA)).items.find((n) => n.requestId === draft.id);
    assert.deepEqual(Object.keys(entry).sort(), ['companyId', 'createdAt', 'id', 'kind', 'publicNo', 'readAt', 'requestId', 'title']);
    assert.equal(entry.companyId, companyA);
    assert.equal(entry.publicNo, draft.publicNo);
    // A replayed "open" event (here written again by the owner, triggers on) still makes one notification per person.
    await owner.query("INSERT INTO request_events (request_id, actor_kind, action, from_status, to_status, revision_no) VALUES ($1, 'system', 'visibility', 'open', 'open', 1)", [draft.id]);
    assert.deepEqual(await kinds(supplierA, draft.id), ['request_matched']);
    const ours = [supplierA, colleagueA, supplierFar, dual, supplierB, buyer, buyerColleague].map((who) => who.id);
    assert.equal((await rows(draft.id)).filter((n) => ours.includes(n.recipient_id)).length, 4, 'A, its colleague, the far supplier and the dual company, once each');
  });

  await check('an operator invitation reaches every member of the invited supplier once', async () => {
    const path = `/v1/moderation/requests/${draft.id}/invitations`;
    assert.equal((await call(op, 'POST', path, { supplierCompanyId: companyB })).body.result, 'invited');
    assert.equal((await call(op, 'POST', path, { supplierCompanyId: companyB })).body.result, 'already');
    assert.deepEqual(await kinds(supplierB, draft.id), ['request_invited']);
  });

  let offerA;
  await check('each new offer reaches every member of the buyer once; a new version of it does not', async () => {
    offerA = (await call(supplierA, 'PUT', `/v1/companies/${companyA}/feed/${draft.id}/offer`, offerForm(1000))).body.id;
    assert.ok(offerA);
    assert.deepEqual(await kinds(buyer, draft.id), ['offer_received']);
    assert.deepEqual(await kinds(buyerColleague, draft.id), ['offer_received']);
    assert.equal((await call(supplierA, 'PUT', `/v1/companies/${companyA}/feed/${draft.id}/offer`, offerForm(990))).status, 200);
    assert.deepEqual(await kinds(buyer, draft.id), ['offer_received'], 'a new version is not a new offer');
    assert.equal((await call(supplierFar, 'PUT', `/v1/companies/${companyFar}/feed/${draft.id}/offer`, offerForm(1100))).status, 200);
    assert.deepEqual(await kinds(buyer, draft.id), ['offer_received', 'offer_received']);
    assert.deepEqual(await kinds(supplierB, draft.id), ['request_invited'], 'suppliers never hear of each other\'s offers');
  });

  await check('the selected supplier hears of the selection; nobody else does', async () => {
    const selected = await call(buyer, 'POST', `${requests}/${draft.id}/selection`, { offerId: offerA, consent: true });
    assert.equal(selected.body.offerId, offerA, JSON.stringify(selected.body));
    assert.deepEqual(await kinds(supplierA, draft.id), ['request_matched', 'supplier_selected']);
    assert.deepEqual(await kinds(colleagueA, draft.id), ['request_matched', 'supplier_selected']);
    assert.deepEqual(await kinds(supplierFar, draft.id), ['request_matched']);
  });

  const split = (await call(buyer, 'POST', requests, form({ title: `Раздельная закупка ${runId}` }))).body;
  await approveCompany(buyerCompany);
  assert.equal((await call(buyer, 'POST', `${requests}/${split.id}/publish`)).body.status, 'open');

  await check('several allocations to one supplier make one notification for it', async () => {
    const offerId = (await call(supplierA, 'PUT', `/v1/companies/${companyA}/feed/${split.id}/offer`, offerForm(1000))).body.id;
    for (const [lineNo, qty] of [[1, '100'], [2, '5']]) {
      const allocated = await call(buyer, 'POST', `${requests}/${split.id}/allocations`, { offerId, lineNo, qty, consent: true },
        { 'Idempotency-Key': randomUUID() });
      assert.ok(allocated.status < 300, JSON.stringify(allocated.body));
    }
    assert.deepEqual(await kinds(supplierA, split.id), ['lines_allocated', 'request_matched']);
  });

  // 062: a rejection, a new revision and a report decision.
  const newBuyer = await user('new-buyer');
  const newBuyerCompany = await company(newBuyer, 'Новый покупатель');
  const newRequests = `/v1/companies/${newBuyerCompany}/requests`;
  const returned = (await call(newBuyer, 'POST', newRequests, form({ title: `Возврат на доработку ${runId}` }))).body;
  const revisedRequest = (await call(buyer, 'POST', requests, form({ title: `Заявка с правкой ${runId}` }))).body;
  await check('a rejection reaches the buyer, a revision the suppliers with an active offer, a report decision the reporter', async () => {
    assert.equal((await call(newBuyer, 'POST', `${newRequests}/${returned.id}/publish`)).body.status, 'pending_moderation');
    const rejected = await call(op, 'POST', `/v1/moderation/requests/${returned.id}/decision`, { decision: 'reject', reason: 'Уточните марку кабеля' });
    assert.equal(rejected.body.status, 'draft', JSON.stringify(rejected.body));
    assert.deepEqual(await kinds(newBuyer, returned.id), ['request_rejected']);
    assert.deepEqual(await kinds(supplierA, returned.id), [], 'suppliers never hear of a rejection');

    assert.equal((await call(buyer, 'POST', `${requests}/${revisedRequest.id}/publish`)).body.status, 'open');
    assert.equal((await call(supplierA, 'PUT', `/v1/companies/${companyA}/feed/${revisedRequest.id}/offer`, offerForm(1000))).status, 200);
    const revised = await call(buyer, 'POST', `${requests}/${revisedRequest.id}/revisions`, form({ title: `Заявка с правкой, срок сдвинут ${runId}` }));
    assert.equal(revised.body.status, 'open', JSON.stringify(revised.body));
    assert.deepEqual(await kinds(supplierA, revisedRequest.id), ['request_matched', 'request_revised']);
    assert.deepEqual(await kinds(colleagueA, revisedRequest.id), ['request_matched', 'request_revised']);
    assert.deepEqual(await kinds(supplierFar, revisedRequest.id), ['request_matched'], 'no offer, no revision notice');
    assert.deepEqual(await kinds(buyer, revisedRequest.id), ['offer_received']);

    const filed = await call(supplierA, 'POST', `/v1/companies/${companyA}/reports`,
      { requestId: revisedRequest.id, category: 'spam', details: 'Синтетическая жалоба для проверки' });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    assert.deepEqual(await kinds(supplierA, revisedRequest.id), ['request_matched', 'request_revised'], 'nothing before the decision');
    const decided = await call(op, 'POST', `/v1/moderation/reports/${filed.body.id}/decision`, { decision: 'dismiss', reason: 'Нарушения не нашли' });
    assert.ok(decided.status < 300, JSON.stringify(decided.body));
    assert.deepEqual(await kinds(supplierA, revisedRequest.id), ['report_resolved', 'request_matched', 'request_revised']);
    assert.deepEqual(await kinds(buyer, revisedRequest.id), ['offer_received'], 'the reported side is not told');
    // Their emails wait for the worker part below.
    await asOwner("UPDATE rfq_notifications SET email_due_at = now() + interval '30 days' WHERE request_id = ANY($1)", [[returned.id, revisedRequest.id]]);
  });

  await check('a person reads and marks only their own notifications', async () => {
    const mine = (await notices(supplierA)).items.find((n) => n.requestId === draft.id && n.kind === 'supplier_selected');
    assert.equal((await call(supplierB, 'POST', `/v1/rfq/notifications/${mine.id}/read`)).status, 404);
    assert.equal((await call(buyer, 'POST', `/v1/rfq/notifications/${mine.id}/read`)).status, 404);
    assert.ok(!(await notices(supplierB)).items.some((n) => n.id === mine.id));
    assert.equal((await call(null, 'GET', '/v1/rfq/notifications')).status, 401);
    const before = (await notices(supplierA)).unread;
    assert.equal((await call(supplierA, 'POST', `/v1/rfq/notifications/${mine.id}/read`)).status, 200);
    assert.equal((await notices(supplierA)).unread, before - 1);
    assert.equal((await notices(colleagueA)).items.find((n) => n.requestId === draft.id && n.kind === 'supplier_selected').readAt, null,
      'a colleague keeps an own copy');
    assert.equal((await call(supplierA, 'POST', '/v1/rfq/notifications/read')).status, 200);
    assert.equal((await notices(supplierA)).unread, 0);
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      assert.equal((await app.query('SELECT count(*)::int AS n FROM rfq_notifications')).rows[0].n, 0, 'nothing without a user');
      await assert.rejects(app.query("INSERT INTO rfq_notifications (recipient_id, company_id, kind, request_id, event_key) VALUES ($1, $2, 'offer_received', $3, 'x')",
        [buyer.id, buyerCompany, draft.id]), /permission denied/);
      await assert.rejects(app.query('SELECT email_state FROM rfq_notifications'), /permission denied/);
    } finally {
      await app.end();
    }
  });

  await check('settings: email per kind and language, validated; a turned-off email is skipped, the notification stays', async () => {
    assert.deepEqual((await call(supplierB, 'GET', '/v1/rfq/notifications/settings')).body,
      { locale: 'ru', emailNewRequests: true, emailOffers: true, emailSelection: true, emailReminders: true, matchedDaily: false });
    for (const [body, field] of [[{ locale: 'de', emailNewRequests: true, emailOffers: true, emailSelection: true }, 'locale'],
      [{ locale: 'kk', emailNewRequests: 'no', emailOffers: true, emailSelection: true }, 'emailNewRequests'],
      [{ locale: 'kk', emailNewRequests: true, emailSelection: true }, 'emailOffers']]) {
      assert.equal((await call(supplierB, 'PUT', '/v1/rfq/notifications/settings', body)).body.field, field);
    }
    const saved = await call(supplierFar, 'PUT', '/v1/rfq/notifications/settings', { locale: 'kk', emailNewRequests: false, emailOffers: true, emailSelection: true });
    assert.deepEqual(saved.body, { locale: 'kk', emailNewRequests: false, emailOffers: true, emailSelection: true, emailReminders: true, matchedDaily: false });
    assert.equal((await call(supplierA, 'PUT', '/v1/rfq/notifications/settings', { locale: 'kk', emailNewRequests: true, emailOffers: true, emailSelection: true })).status, 200);
  });

  await check('a failed email is retried after 1, 5, 30 and 120 minutes, then marked failed; an expired lease is taken again', async () => {
    // An offer notice: always sent (an announcement of a request that has closed meanwhile would be skipped).
    const target = (await rows(draft.id)).find((n) => n.kind === 'offer_received' && n.recipient_id === buyer.id);
    await asOwner("UPDATE rfq_notifications SET email_due_at = now() + interval '30 days' WHERE request_id = ANY($1)", [[draft.id, split.id]]);
    await asOwner('UPDATE rfq_notifications SET email_due_at = now() WHERE id = $1', [target.id]);
    const app = new pg.Client({ connectionString: appUrl });
    await app.connect();
    try {
      const claim = async () => (await app.query('SELECT public.rfq_claim_notification_emails(20) AS b')).rows[0].b;
      const finish = async (sent) => (await app.query('SELECT public.rfq_finish_notification_email($1, $2, $3) AS r', [target.id, sent, 'ECONNREFUSED'])).rows[0].r;
      const due = async () => (await owner.query("SELECT round(extract(epoch FROM email_due_at - now()) / 60)::int AS m, email_state, email_attempts FROM rfq_notifications WHERE id = $1", [target.id])).rows[0];
      await assert.rejects(app.query('SELECT public.rfq_claim_notification_emails(0)'), /batch/);
      const first = await claim();
      assert.deepEqual(first.map((n) => n.id), [target.id]);
      assert.deepEqual(Object.keys(first[0]).sort(), ['email', 'id', 'kind', 'locale', 'offersDueAt', 'publicNo', 'requestId', 'title']);
      assert.equal(first[0].email, buyer.email);
      assert.deepEqual(await claim(), [], 'a leased row is not taken twice');
      for (const [attempt, minutes] of [[1, 1], [2, 5], [3, 30], [4, 120]]) {
        if (attempt > 1) {
          await asOwner('UPDATE rfq_notifications SET email_due_at = now() WHERE id = $1', [target.id]);
          assert.equal((await claim()).length, 1);
        }
        assert.equal(await finish(false), 'retry');
        assert.deepEqual(await due(), { m: minutes, email_state: 'pending', email_attempts: attempt });
      }
      await asOwner('UPDATE rfq_notifications SET email_due_at = now() WHERE id = $1', [target.id]);
      assert.equal((await claim()).length, 1);
      // The worker dies here: after the lease the row would be due again, but the attempts are spent.
      await asOwner("UPDATE rfq_notifications SET email_due_at = now() - interval '1 second' WHERE id = $1", [target.id]);
      assert.deepEqual(await claim(), []);
      assert.equal((await due()).email_state, 'failed');
      assert.equal(await finish(true), 'ignored', 'a late result changes nothing');
      // A lease that runs out with attempts left is simply taken again.
      await asOwner("UPDATE rfq_notifications SET email_state = 'sending', email_attempts = 1, email_done_at = NULL, email_due_at = now() - interval '1 second' WHERE id = $1", [target.id]);
      assert.equal((await claim()).length, 1);
      assert.equal(await finish(true), 'sent');
      assert.equal((await due()).email_state, 'sent');
    } finally {
      await app.end();
    }
  });

  await stopApi(api);
  await asOwner("UPDATE rfq_notifications SET email_due_at = now() WHERE request_id = ANY($1) AND email_state = 'pending'", [[draft.id, split.id, returned.id, revisedRequest.id]]);
  api = await startApi({ AUTH_MAIL_DIRECTORY: mailDirectory, NOTIFY_INTERVAL_MS: '500' });

  await check('the worker emails every due notification once, in the chosen language, with no buyer, contact or price', async () => {
    const deadline = Date.now() + 15000;
    let states;
    do {
      await delay(500);
      states = [...await rows(draft.id), ...await rows(split.id), ...await rows(returned.id), ...await rows(revisedRequest.id)];
    } while (states.some((n) => ['pending', 'sending'].includes(n.email_state)) && Date.now() < deadline);
    const byState = (state) => states.filter((n) => n.email_state === state);
    assert.deepEqual(byState('pending').concat(byState('sending')), [], 'everything due was handled');
    assert.deepEqual(byState('failed'), []);
    // The far supplier turned new-request emails off; its request_matched was skipped by its setting.
    const far = states.find((n) => n.recipient_id === supplierFar.id && n.kind === 'request_matched');
    assert.deepEqual([far.email_state, far.email_note], ['skipped', 'setting']);
    // The request is closed by the selection: announcing it as open would be stale.
    // (Suppliers left by earlier tests in a shared database may match too; only this run's people are judged.)
    const mine = [supplierA.id, colleagueA.id, dual.id];
    const staleMatched = states.filter((n) => n.kind === 'request_matched' && mine.includes(n.recipient_id) && n.email_state === 'skipped');
    assert.ok(staleMatched.length >= 3, 'A, its colleague and the dual company heard of the first request by now closed');
    assert.ok(staleMatched.every((n) => n.email_note === 'closed'));
    const folder = join(mailDirectory, 'notifications');
    const mails = await Promise.all((await readdir(folder)).filter((name) => name.endsWith('.json')).map(async (name) => JSON.parse(await readFile(join(folder, name), 'utf8'))));
    const ours = mails.filter((m) => m.to.includes(runId));
    // One email per notification of this run sent by the worker (the one finished by hand above wrote no file).
    const people = [buyer, buyerColleague, supplierA, colleagueA, supplierB, supplierFar, dual, newBuyer].map((who) => who.id);
    assert.equal(ours.length, byState('sent').filter((n) => people.includes(n.recipient_id)).length - 1, 'one email per sent notification');
    assert.equal(new Set(ours.map((m) => m.messageId)).size, ours.length);
    // TAP-051: every letter is the same neutral line in the person's language, with a link to the account only.
    const said = { ru: 'Обновление в Klick', kk: 'Klick жүйесіндегі жаңарту' };
    assert.ok(ours.some((m) => m.to === supplierA.email) && ours.filter((m) => m.to === supplierA.email).every((m) => m.subject === said.kk), 'Kazakh, as chosen in the settings');
    assert.ok(ours.some((m) => m.to === buyer.email) && ours.filter((m) => m.to === buyer.email).every((m) => m.subject === said.ru));
    for (const mail of ours) {
      assert.ok(mail.text.includes(`${origin}/app/#/notifications`));
      for (const request of [draft, split, returned, revisedRequest]) {
        for (const word of [request.id, request.publicNo, request.title].filter(Boolean)) assert.ok(!(mail.subject + mail.text).includes(word), 'nothing about the request');
      }
    }
    for (const mail of ours) {
      for (const hidden of [`Завод покупатель ${runId}`, `Электро поставщик ${runId}`, 'Контакт Завод', 'Контакт Электро', '+77010000000', `contact-${runId}`, '90000000']) {
        assert.ok(!(mail.subject + mail.text).includes(hidden), `an email contains ${hidden}`);
      }
      assert.doesNotMatch(mail.subject + mail.text, /[–—]/);
    }
  });
} finally {
  await stopApi(api);
  await owner.end();
  await rm(mailDirectory, { recursive: true, force: true });
}
console.log(`RFQ notification checks passed: ${passed} (D3).`);
