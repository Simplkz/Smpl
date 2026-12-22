// TAP-050 (migration 072): consent texts with versions, consents at sign-up and for contacts, withdrawal, and "off"
// while no text is registered. The texts here are synthetic placeholders, not legal texts. Local database only.
// Texts are global, so the test needs a database without current texts and retires its own at the end.
// Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
const port = Number(process.env.SMPL_CONSENTS_TEST_PORT ?? 3030);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const v1 = `t-${runId}-1`;
const v2 = `t-${runId}-2`;
const kinds = ['rules', 'privacy', 'signup', 'buyer_contact', 'supplier_contact'];
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
const folder = await mkdtemp(join(tmpdir(), 'offerme-consents-'));
let passed = 0;

async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}
const cli = (...args) => new Promise((resolve) => {
  execFile(process.execPath, ['dist/consents.js', ...args], { env: process.env }, (error, stdout, stderr) =>
    resolve({ code: error ? error.code : 0, stdout, stderr }));
});
async function textFiles(kind, version) {
  const files = [];
  for (const lang of ['ru', 'kk', 'en']) {
    const file = join(folder, `${kind}-${version}-${lang}.txt`);
    await writeFile(file, `Test ${kind} ${lang}\nTest checkbox ${kind} ${lang}\n\n## Synthetic\n\nSynthetic text of ${kind} ${version} in ${lang}.\n`);
    files.push(file);
  }
  return files;
}
const register = async (kind, version) => cli('register', kind, version, ...await textFiles(kind, version));

async function startApi() {
  const output = [];
  const mail = join(folder, 'mail');
  await mkdir(mail);
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, AUTH_MAIL_DIRECTORY: mail, NOTIFY_WORKER: 'off' },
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

async function call(who, method, path, body, headers = {}) {
  if (body === undefined && method !== 'GET') body = {};
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], body: text ? JSON.parse(text) : undefined };
}
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`consents-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  return { id, cookie: `smpl_session=${token}` };
}
async function company(who, name, extra = {}) {
  const response = await call(who, 'POST', '/v1/companies', { legalName: `${name} ${runId}`, businessType: 'TOO', ...extra });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.id;
}
const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const contact = (n) => ({ personName: `Менеджер ${n}`, phone: `+7 700 000 00 ${String(n).padStart(2, '0')}`, email: `manager${n}-${runId}@example.test` });

// The sign-up limit counts addresses, so the test signs up as few people as it can.
async function signUp(label, consents, locale = 'ru') {
  const email = `signup-${label}-${runId}@example.test`;
  const answer = await call(null, 'POST', '/v1/auth/register', { email, password: randomBytes(12).toString('hex'), locale, ...(consents ? { consents } : {}) });
  if (answer.status !== 202) return answer;
  const token = new URLSearchParams(answer.body.testVerificationPath.split('#')[1]).get('token');
  const confirmed = await call(null, 'POST', '/v1/auth/confirm-email', { token });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  return { status: 202, id: confirmed.body.user.id, cookie: confirmed.cookie, email };
}

await owner.connect();
await app.connect();
const { rows: already } = await owner.query('SELECT kind FROM consent_editions WHERE retired_at IS NULL');
assert.deepEqual(already, [], 'the test needs a database without current consent texts');
// Earlier suites on the same database may have used up the sign-up limit of this address.
await owner.query('DELETE FROM auth_rate_limits');
const api = await startApi();
try {
  const buyer = await user('buyer');
  const buyerCompany = await company(buyer, 'Завод покупатель');
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [buyerCompany]);
  await owner.query('COMMIT');
  assert.equal((await call(buyer, 'PUT', `/v1/companies/${buyerCompany}/contact`, contact(1))).status, 200);
  const suppliers = [];
  for (const n of [2, 3]) {
    const who = await user(`supplier-${n}`);
    const id = await company(who, `Поставщик ${n}`, { isBuyer: false, isSupplier: true });
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/supplier-profile`, { categories: ['cables'] })).status, 200);
    assert.equal((await call(who, 'PUT', `/v1/companies/${id}/contact`, contact(n))).status, 200);
    suppliers.push({ who, id });
  }
  const [a, b] = suppliers;
  const requests = `/v1/companies/${buyerCompany}/requests`;
  async function openRequest(title) {
    const made = await call(buyer, 'POST', requests, { title, categoryCode: 'cables', neededBy: aktobeDate(14), partialAllowed: true,
      offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Кабель ВВГнг-LS 3x2,5', qty: '100', unit: 'm' }] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal((await call(buyer, 'POST', `${requests}/${made.body.id}/publish`)).body.status, 'open');
    return made.body.id;
  }
  const offer = (s, request, extra = {}) => call(s.who, 'PUT', `/v1/companies/${s.id}/feed/${request}/offer`, { deliveryMode: 'pickup', leadDays: 2,
    vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '50000' }], ...extra });
  const select = (request, offerId, extra = {}) => call(buyer, 'POST', `${requests}/${request}/selection`, { offerId, consent: true, ...extra });
  const mine = async (who, lang = 'ru') => (await call(who, 'GET', `/v1/auth/consents?lang=${lang}`)).body;
  let before;
  let first;

  await check('without texts nothing is asked: sign-up, an offer and a selection work as before and record no consent', async () => {
    assert.deepEqual((await call(null, 'GET', '/v1/public/consents?lang=kk')).body.items, []);
    assert.equal((await call(null, 'GET', '/v1/public/consents/rules')).status, 404);
    first = await signUp('before');
    assert.equal(first.status, 202);
    before = await openRequest('Кабель до текстов');
    const made = await offer(a, before);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const chosen = await select(before, made.body.id);
    assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
    assert.equal(chosen.body.supplier.contact.personName, 'Менеджер 2');
    const { rows } = await owner.query('SELECT 1 FROM user_consents WHERE user_id = ANY ($1)', [[buyer.id, a.who.id, first.id]]);
    assert.equal(rows.length, 0);
    assert.deepEqual(await mine(first), { items: [], pending: [] });
  });

  await check('the operator command: complete editions only, never from a repository, a version is never reused', async () => {
    const files = await textFiles('rules', v1);
    assert.equal((await cli('register', 'rules', v1, files[0], files[1])).code, 1, 'all three languages');
    assert.match((await cli('register', 'rules', v1, 'package.json', files[1], files[2])).stderr, /outside the Git repository/);
    const broken = join(folder, 'broken.txt');
    await writeFile(broken, 'Only a title');
    assert.equal((await cli('register', 'rules', v1, broken, files[1], files[2])).code, 1);
    assert.equal((await owner.query('SELECT 1 FROM consent_editions WHERE version = $1', [v1])).rowCount, 0, 'nothing is left of a refused text');
    for (const kind of kinds) assert.equal((await register(kind, v1)).code, 0, kind);
    assert.match((await register('rules', v1)).stderr, /new version/);
    const current = (await call(null, 'GET', '/v1/public/consents?lang=kk')).body.items;
    assert.deepEqual(current.map((x) => [x.kind, x.version, x.label]), kinds.map((kind) => [kind, v1, `Test checkbox ${kind} kk`]));
    const text = (await call(null, 'GET', '/v1/public/consents/privacy?lang=en')).body;
    assert.deepEqual([text.title, text.current], ['Test privacy en', true]);
    assert.match(text.body, /Synthetic text of privacy/);
    assert.equal((await call(null, 'GET', '/v1/public/consents/other')).status, 404);
    assert.equal((await call(null, 'GET', '/v1/public/consents/rules?version=nope')).status, 404);
    assert.equal((await call(null, 'GET', '/v1/public/consents?lang=de')).status, 400);
  });

  let person;
  await check('sign-up needs every current text by its version; the account keeps version, language and time', async () => {
    const all = { rules: v1, privacy: v1, signup: v1 };
    const missing = await signUp('x', { rules: v1, privacy: v1 });
    assert.deepEqual([missing.status, missing.body.field, missing.body.reason], [400, 'consents', 'missing']);
    assert.equal((await signUp('x')).status, 400);
    assert.equal((await signUp('z', { ...all, signup: 'old' })).body.reason, 'outdated');
    assert.equal((await signUp('z', 'yes')).body.reason, 'missing');
    person = await signUp('person', all, 'kk');
    assert.equal(person.status, 202, JSON.stringify(person.body));
    const { rows } = await owner.query('SELECT kind, version, lang, given_at <= now() AS past, company_id FROM user_consents WHERE user_id = $1 ORDER BY kind', [person.id]);
    assert.deepEqual(rows, ['privacy', 'rules', 'signup'].map((kind) => ({ kind, version: v1, lang: 'kk', past: true, company_id: null })));
    const list = await mine(person, 'en');
    assert.deepEqual(list.pending, []);
    assert.deepEqual(Object.fromEntries(list.items.map((x) => [x.kind, x.canWithdraw])), { rules: false, privacy: false, signup: true });
  });

  await check('people who signed up earlier see what is pending and may accept it, once', async () => {
    assert.deepEqual((await mine(first)).pending.map((x) => x.kind), ['rules', 'privacy', 'signup']);
    assert.equal((await call(first, 'POST', '/v1/auth/consents', { kind: 'rules', version: 'old' })).body.field, 'consentVersion');
    assert.equal((await call(first, 'POST', '/v1/auth/consents', { kind: 'buyer_contact', version: v1 })).body.field, 'kind', 'contacts only with an action');
    for (let n = 0; n < 2; n += 1) assert.equal((await call(first, 'POST', '/v1/auth/consents', { kind: 'rules', version: v1, lang: 'ru' })).status, 200);
    const list = await mine(first);
    assert.deepEqual([list.items.length, list.pending.map((x) => x.kind)], [1, ['privacy', 'signup']]);
    assert.equal((await call(null, 'GET', '/v1/auth/consents')).status, 401);
  });

  const agreed = { consentVersion: v1, consentLang: 'ru' };
  let request;
  let offerA;
  await check('an offer and a selection need the current contact text; a refused action leaves no consent', async () => {
    request = await openRequest('Кабель с согласием');
    const bare = await offer(a, request);
    assert.deepEqual([bare.status, bare.body.field, bare.body.reason], [400, 'consentVersion', 'missing']);
    assert.equal((await offer(a, request, { ...agreed, consentVersion: 'old' })).body.reason, 'outdated');
    assert.equal((await offer(a, request, { ...agreed, consentLang: 'de' })).body.field, 'consentLang');
    assert.equal((await offer(a, request, { ...agreed, leadDays: 900 })).status, 400);
    const count = async () => (await owner.query('SELECT kind, user_id FROM user_consents WHERE request_id = $1 ORDER BY given_at', [request])).rows;
    assert.deepEqual(await count(), [], 'the failed offers rolled their consent back');
    const made = await offer(a, request, agreed);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    offerA = made.body.id;
    assert.equal((await offer(a, request, agreed)).status, 200, 'a new version of the offer');
    assert.equal((await count()).length, 1, 'the same consent is not repeated');
    assert.equal((await offer(b, request, agreed)).status, 200);
    assert.equal((await select(request, offerA)).body.field, 'consentVersion');
    const done = await select(request, offerA, agreed);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.supplier.contact.personName, 'Менеджер 2');
    assert.deepEqual((await count()).map((x) => x.kind), ['supplier_contact', 'supplier_contact', 'buyer_contact']);
  });

  await check('withdrawing after the selection hides the contact from the other side and stops the disclosure record', async () => {
    const contacts = () => call(a.who, 'GET', `/v1/companies/${a.id}/feed/${request}/offer/contacts`);
    assert.equal((await contacts()).body.buyer.contact.personName, 'Менеджер 1');
    const item = (await mine(buyer)).items.find((x) => x.kind === 'buyer_contact');
    assert.equal(item.requestTitle, 'Кабель с согласием');
    assert.equal((await call(a.who, 'POST', `/v1/auth/consents/${item.id}/withdraw`)).status, 404, 'not theirs');
    assert.equal((await call(buyer, 'POST', `/v1/auth/consents/${item.id}/withdraw`)).status, 200);
    assert.equal((await call(buyer, 'POST', `/v1/auth/consents/${item.id}/withdraw`)).status, 409, 'once');
    const records = async () => (await owner.query('SELECT count(*)::int AS n FROM contact_disclosures WHERE request_id = $1', [request])).rows[0].n;
    const count = await records();
    const hidden = (await contacts()).body.buyer;
    assert.deepEqual([hidden.contact, hidden.contactWithdrawn, hidden.legalName], [null, true, `Завод покупатель ${runId}`]);
    assert.equal(await records(), count, 'nothing was disclosed');
    assert.equal((await call(buyer, 'GET', `${requests}/${request}/selection`)).body.supplier.contact.personName, 'Менеджер 2', 'the other direction stays');
    const theirs = (await mine(a.who)).items.find((x) => x.kind === 'supplier_contact' && x.requestTitle === 'Кабель с согласием');
    assert.equal((await call(a.who, 'POST', `/v1/auth/consents/${theirs.id}/withdraw`)).body.offerWithdrawn, false, 'a decided offer stays');
    assert.equal((await call(buyer, 'GET', `${requests}/${request}/selection`)).body.supplier.contactWithdrawn, true);
    const old = await call(buyer, 'GET', `${requests}/${before}/selection`);
    assert.equal(old.body.supplier.contact.personName, 'Менеджер 2', 'a selection made before the texts is not touched');
  });

  await check('withdrawing before a decision takes the offer back; a new offer with a new consent brings it back', async () => {
    const open = await openRequest('Кабель с отзывом');
    const made = await offer(a, open, agreed);
    const colleague = await user('colleague');
    await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'sales')", [a.id, colleague.id]);
    assert.deepEqual((await mine(colleague)).items, [], 'a colleague does not see them');
    const item = (await mine(a.who)).items.find((x) => x.requestTitle === 'Кабель с отзывом');
    assert.equal((await call(colleague, 'POST', `/v1/auth/consents/${item.id}/withdraw`)).status, 404);
    assert.equal((await call(a.who, 'POST', `/v1/auth/consents/${item.id}/withdraw`)).body.offerWithdrawn, true);
    assert.equal((await select(open, made.body.id, agreed)).status, 404, 'a withdrawn offer cannot be selected');
    assert.equal((await offer({ who: colleague, id: a.id }, open, agreed)).status, 200);
    const given = (await mine(a.who)).items.find((x) => x.requestTitle === 'Кабель с отзывом' && !x.withdrawnAt);
    assert.deepEqual([given.own, given.canWithdraw], [false, true], 'the owner sees and may withdraw what a colleague gave');
    assert.equal((await select(open, made.body.id, agreed)).body.supplier.contact.personName, 'Менеджер 2');
  });

  await check('a split by lines: a consent per supplier, repeated safely, and withdrawal', async () => {
    const split = await openRequest('Кабель по частям');
    const ids = [(await offer(a, split, agreed)).body.id, (await offer(b, split, agreed)).body.id];
    const give = (offerId, key, extra = agreed) => call(buyer, 'POST', `${requests}/${split}/allocations`, { offerId, lineNo: 1, qty: '40', consent: true, ...extra },
      { 'Idempotency-Key': `${key}-${runId}-allocate` });
    assert.equal((await give(ids[0], 'a', {})).body.field, 'consentVersion');
    for (const [id, key] of [[ids[0], 'a'], [ids[0], 'a'], [ids[1], 'b']]) {
      const done = await give(id, key);
      assert.equal(done.status, 200, JSON.stringify(done.body));
    }
    const rows = (await mine(buyer)).items.filter((x) => x.requestTitle === 'Кабель по частям');
    assert.equal(rows.length, 2, 'one per supplier');
    const { rows: [{ id }] } = await owner.query("SELECT id FROM user_consents WHERE offer_id = $1 AND kind = 'buyer_contact'", [ids[0]]);
    await call(buyer, 'POST', `/v1/auth/consents/${id}/withdraw`);
    const card = async (s) => (await call(s.who, 'GET', `/v1/companies/${s.id}/feed/${split}/offer/contacts`)).body.buyer;
    assert.equal((await card(a)).contactWithdrawn, true);
    assert.equal((await card(b)).contact.personName, 'Менеджер 1', 'only for that supplier');
    const theirs = (await mine(b.who)).items.find((x) => x.requestTitle === 'Кабель по частям');
    assert.equal((await call(b.who, 'POST', `/v1/auth/consents/${theirs.id}/withdraw`)).body.offerWithdrawn, false, 'lines are already given');
    const cards = (await call(buyer, 'GET', `${requests}/${split}/allocations`)).body.suppliers;
    assert.deepEqual(cards.map((x) => Boolean(x.supplier.contactWithdrawn)), [false, true]);
    assert.equal((await call(buyer, 'POST', `${requests}/${split}/allocations`, { offerId: ids[1], lineNo: 1, qty: '10', consent: true, ...agreed },
      { 'Idempotency-Key': `c-${runId}-allocate` })).status, 409, 'no new lines to a supplier that shares no contact');
  });

  await check('a new version is asked again; the earlier text stays readable; a withdrawn sign-up consent reaches the operator', async () => {
    assert.equal((await register('signup', v2)).code, 0);
    assert.deepEqual((await mine(person)).pending.map((x) => [x.kind, x.version]), [['signup', v2]]);
    assert.equal((await call(null, 'GET', `/v1/public/consents/signup?version=${v1}`)).body.current, false);
    assert.equal((await signUp('y', { rules: v1, privacy: v1, signup: v1 })).body.reason, 'outdated');
    const item = (await mine(person)).items.find((x) => x.kind === 'signup');
    assert.equal((await call(person, 'POST', `/v1/auth/consents/${item.id}/withdraw`)).status, 200);
    const rules = (await mine(person)).items.find((x) => x.kind === 'rules');
    assert.equal((await call(person, 'POST', `/v1/auth/consents/${rules.id}/withdraw`)).status, 409, 'accepted rules are not a consent');
    assert.ok(JSON.parse((await cli('withdrawn')).stdout).some((x) => x.email === person.email));
    assert.ok(JSON.parse((await cli('list')).stdout).some((x) => x.kind === 'signup' && x.version === v1 && x.withdrawn === 1));
  });

  await check('deleting the account keeps the proof without the email', async () => {
    const done = await call(person, 'POST', '/v1/auth/account/delete', { confirmEmail: person.email });
    assert.equal(done.status, 204, JSON.stringify(done.body));
    const { rows } = await owner.query('SELECT u.email FROM user_consents c JOIN users u ON u.id = c.user_id WHERE c.user_id = $1', [person.id]);
    assert.equal(rows.length, 3);
    assert.ok(rows.every((x) => x.email.endsWith('@deleted.invalid')));
    assert.ok(!(await cli('withdrawn')).stdout.includes(person.email));
  });

  await check('records and texts cannot be changed, and the application role cannot reach the tables', async () => {
    for (const sql of ["UPDATE consent_texts SET body = body || ' changed'", 'DELETE FROM consent_texts', 'DELETE FROM user_consents',
      'UPDATE user_consents SET withdrawn_at = NULL, withdrawn_by = NULL WHERE withdrawn_at IS NOT NULL', 'UPDATE user_consents SET version = version, given_at = now()',
      'UPDATE consent_editions SET retired_at = NULL WHERE retired_at IS NOT NULL']) {
      await assert.rejects(owner.query(sql), { code: 'SM147' }, sql);
    }
    for (const sql of ['SELECT * FROM user_consents', 'SELECT * FROM consent_texts', 'INSERT INTO consent_editions (kind, version) VALUES (\'rules\', \'x\')',
      'SELECT public.rfq_shared_card(gen_random_uuid(), gen_random_uuid(), NULL)', 'SELECT public.rfq_contact_withheld(gen_random_uuid(), gen_random_uuid(), NULL)']) {
      await assert.rejects(app.query(sql), /permission denied/, sql);
    }
  });

  await check('retiring the texts switches everything off again; given consents and withdrawals stay', async () => {
    for (const kind of kinds) assert.equal((await cli('retire', kind)).code, 0);
    assert.deepEqual((await call(null, 'GET', '/v1/public/consents')).body.items, []);
    const again = await openRequest('Кабель без текстов');
    const made = await offer(b, again);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.equal((await select(again, made.body.id)).status, 200);
    assert.equal((await call(buyer, 'GET', `${requests}/${request}/selection`)).body.supplier.contactWithdrawn, true);
  });
} finally {
  api.kill();
  await owner.query('UPDATE consent_editions SET retired_at = now() WHERE retired_at IS NULL AND version = ANY ($1)', [[v1, v2]]);
  await owner.end();
  await app.end();
  await delay(300);
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
}
console.log(`Consent checks passed: ${passed}.`);
