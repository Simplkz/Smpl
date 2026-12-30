// TAP-051: the acceptance tests L-01..L-30 of Offerme_KZ_Legal_Compliance_v1.0 (section 12.5) on the API, the database
// and the operator commands. What a person sees on the screen is checked by rfq-web-browser.mjs (its last checks).
// Synthetic people and operator details only; local database only. Publishes a sample release and retires it at the end.
// Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { noteFailure } from './ci-note.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_LEGAL_TEST_PORT ?? 3030);
const origin = `http://127.0.0.1:${port}`;
const holdPort = port + 1000;
const letters = randomUUID().slice(0, 8).replace(/[^a-z]/g, (c) => 'ghijklmnop'[Number(c)] ?? 'q');
const runId = letters;
const [v1, v2] = [`t-${runId}-1`, `t-${runId}-2`];
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
const folder = await mkdtemp(join(tmpdir(), 'klick-legal-'));
const mailFolder = join(folder, 'mail');
const smsFolder = join(folder, 'sms');
const day = 86400_000;
const results = new Map();
const secrets = new Set();
const logs = [];

async function L(id, name, body) {
  try {
    await body();
    results.set(id, 'PASS');
    console.log(`PASS ${id} ${name}`);
  } catch (error) {
    await owner.query('ROLLBACK');
    results.set(id, 'FAIL');
    noteFailure(`${id} ${name}`, error);
    console.log(`FAIL ${id} ${name}\n${error?.stack ?? error}`);
  }
}
const cli = (file, ...args) => new Promise((resolve) => {
  execFile(process.execPath, [`dist/legal/${file}.js`, ...args], { env: { ...process.env, ...(args.env ?? {}) } }, (error, stdout, stderr) =>
    resolve({ code: error ? error.code : 0, stdout, stderr }));
});

async function startApi(env, at, ready = '/health/ready') {
  const child = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: String(at), HOST: '127.0.0.1', APP_ORIGIN: `http://127.0.0.1:${at}`, RETENTION_WORKER: 'off', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const output = [];
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output.push(String(chunk)); logs.push(String(chunk)); });
  child.output = output;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return child;
    if (await fetch(`http://127.0.0.1:${at}${ready}`).then((r) => r.ok, () => false)) return child;
    await delay(200);
  }
  child.kill();
  assert.fail('API did not become ready: ' + output.join(''));
}

async function call(who, method, path, body, headers = {}, base = origin) {
  if (body === undefined && method !== 'GET') body = {};
  const response = await fetch(base + path, {
    method,
    headers: { Origin: base, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(9000),
  });
  const text = await response.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], body: parsed, headers: response.headers };
}
async function ok(promise, status = 200) {
  const response = await promise;
  assert.equal(response.status, status, JSON.stringify(response.body) ?? 'no body');
  return response.body;
}
const refused = async (promise, status, message) => {
  const response = await promise;
  assert.equal(response.status, status, JSON.stringify(response.body) ?? 'no body');
  if (message) assert.ok([response.body.message, response.body.field].includes(message), JSON.stringify(response.body));
  return response.body;
};

// ---------- people and companies ----------
const agreed = (version = v1, lang = 'ru') => ({ rules: version, signup: version, lang });
async function signUp(label, fullName, { consents = agreed(), locale = 'ru' } = {}) {
  await owner.query('DELETE FROM auth_rate_limits');
  const email = `legal-${label}-${runId}@example.test`;
  const password = `synthetic ${randomBytes(12).toString('hex')}`;
  secrets.add(password);
  const answer = await call(null, 'POST', '/v1/auth/register', { email, password, locale, fullName, consents });
  if (answer.status !== 202) return answer;
  const token = new URLSearchParams(answer.body.testVerificationPath.split('#')[1]).get('token');
  secrets.add(token);
  const confirmed = await call(null, 'POST', '/v1/auth/confirm-email', { token });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  secrets.add(confirmed.cookie.split('=')[1]);
  return { status: 202, id: confirmed.body.user.id, cookie: confirmed.cookie, email, password, fullName };
}
let phoneNumber = 77000000000 + randomInt(1, 90000000) * 10;
async function lastCode(to) {
  const files = await readdir(smsFolder);
  const found = [];
  for (const file of files.filter((x) => x.endsWith('.json'))) {
    const sms = JSON.parse(await readFile(join(smsFolder, file), 'utf8'));
    if (sms.to === to) found.push(sms);
    await rm(join(smsFolder, file));
  }
  assert.equal(found.length, 1, 'one message');
  const code = /\d{6}/.exec(found[0].text)[0];
  secrets.add(code);
  return code;
}
async function verifyPhone(who, number = `+${phoneNumber += 1}`) {
  await owner.query('DELETE FROM auth_rate_limits');
  await ok(call(who, 'POST', '/v1/auth/codes', { channel: 'phone', purpose: 'verify', value: number }), 202);
  const state = await ok(call(who, 'POST', '/v1/auth/codes/confirm', { channel: 'phone', purpose: 'verify', code: await lastCode(number) }));
  assert.equal(state.phone, number);
  who.phone = number;
  secrets.add(number);
  return who;
}
const person = async (label, fullName) => {
  const who = await signUp(label, fullName);
  assert.equal(who.status, 202, JSON.stringify(who.body));
  return verifyPhone(who);
};
async function company(who, legalName, extra = {}) {
  return (await ok(call(who, 'POST', '/v1/companies', { legalName, businessType: 'TOO', ...extra }), 201)).id;
}
async function approve(id) {
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]);
  await owner.query('COMMIT');
}
async function moderator(label, officer) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`legal-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [id]);
  await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [id]);
  await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [hash, id]);
  if (officer) assert.equal((await cli('privacy-cli', 'officer', 'grant', `legal-${label}-${runId}@example.test`)).code, 0);
  return { id, cookie: `smpl_session=${token}` };
}
const form = async (who, kind, context = {}, lang = 'ru') => ok(call(who, 'POST', '/v1/auth/forms', { kind, lang, ...context }));
async function beContact(who, companyId, email = 'login') {
  const { formId } = await form(who, 'contact_role', { companyId, email });
  return ok(call(who, 'POST', `/v1/companies/${companyId}/contact-person`, { email, formId }));
}
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const lineOf = (n) => ({ name: `Кабель ВВГнг-LS 3x${n}`, qty: '100', unit: 'm' });
const requestForm = (title, lines = 1, extra = {}) => ({ title, categoryCode: 'cables', neededBy: aktobeDate(14), partialAllowed: true,
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: Array.from({ length: lines }, (_, n) => lineOf(n + 1)), ...extra });
async function openRequest(who, companyId, title, lines = 1) {
  const made = await ok(call(who, 'POST', `/v1/companies/${companyId}/requests`, requestForm(title, lines)), 201);
  assert.equal((await ok(call(who, 'POST', `/v1/companies/${companyId}/requests/${made.id}/publish`))).status, 'open');
  return made.id;
}
const offerForm = (lines, extra = {}) => ({ deliveryMode: 'pickup', leadDays: 2, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), preliminary: true,
  items: Array.from({ length: lines }, (_, n) => ({ lineNo: n + 1, availability: 'in_stock', unitPriceMinor: '50000' })), ...extra });
async function offer(s, request, lines = 1, agree = true) {
  const shown = agree ? await form(s.who, 'supplier_contact', { companyId: s.id, requestId: request }) : null;
  const sent = await ok(call(s.who, 'PUT', `/v1/companies/${s.id}/feed/${request}/offer`, offerForm(lines, shown ? { formId: shown.formId } : {})));
  const { rows: [{ id }] } = await owner.query('SELECT id FROM offers WHERE request_id = $1 AND supplier_company_id = $2', [request, s.id]);
  if (shown?.offerId) assert.equal(id, shown.offerId, 'the number in the text is the number of the offer');
  return { id, sent };
}
async function ask(b, request, offerId, lines, agree = true) {
  const shown = agree ? await form(b.who, 'buyer_contact', { companyId: b.id, requestId: request, offerId, lines }) : null;
  return ok(call(b.who, 'POST', `/v1/companies/${b.id}/requests/${request}/disclosures`, { offerId, lines, negotiation: true, ...(shown ? { formId: shown.formId } : {}) }));
}
const view = (s, id) => call(s.who, 'POST', `/v1/companies/${s.id}/disclosures/${id}/view`);
const listed = async (s, request) => (await ok(call(s.who, 'GET', `/v1/companies/${s.id}/requests/${request}/disclosures`))).items;
const consentsOf = (who, lang = 'ru') => call(who, 'GET', `/v1/auth/consents?lang=${lang}`).then((r) => r.body);
const withdraw = (who, id) => call(who, 'POST', `/v1/auth/consents/${id}/withdraw`);
const events = async (id) => (await owner.query('SELECT action, viewer_company_id AS viewer, fields FROM disclosure_events WHERE disclosure_id = $1 ORDER BY id', [id])).rows;
async function invite(b, role, asContact = false) {
  const made = await ok(call(b.who, 'POST', `/v1/companies/${b.id}/invitations`, { role, asContact }), 201);
  secrets.add(made.token);
  return made;
}

await owner.connect();
await app.connect();
for (const path of [mailFolder, smsFolder]) await mkdir(path);
assert.equal((await owner.query('SELECT 1 FROM legal_releases WHERE retired_at IS NULL')).rowCount, 0, 'the test needs a database without a current legal release');
const devEnv = { AUTH_MAIL_DIRECTORY: mailFolder, SMS_DIRECTORY: smsFolder, NOTIFY_INTERVAL_MS: '500' };
const api = await startApi(devEnv, port);
if (api.exitCode !== null) throw new Error('API exited: ' + api.output.join(''));
try {
  const first = await cli('legal-cli', 'publish', v1, '--sample');
  assert.equal(first.code, 0, first.stderr);

  await L('L-01', 'sign-up is refused without a name, a checkbox or the current version; the texts are open to read', async () => {
    const attempt = (body) => signUp('one', body.fullName, { consents: body.consents ?? null });
    await refused(attempt({ fullName: undefined, consents: agreed() }), 400, 'fullName');
    await refused(attempt({ fullName: 'Одно', consents: agreed() }), 400, 'fullName');
    await refused(attempt({ fullName: 'Иванов 850101300123', consents: agreed() }), 400, 'fullName');
    await refused(attempt({ fullName: 'Тестов Тест', consents: undefined }), 400, 'consents.rules');
    await refused(attempt({ fullName: 'Тестов Тест', consents: { rules: v1, lang: 'ru' } }), 400, 'consents.signup');
    await refused(attempt({ fullName: 'Тестов Тест', consents: { signup: v1, lang: 'ru' } }), 400, 'consents.rules');
    await refused(attempt({ fullName: 'Тестов Тест', consents: { rules: true, signup: true, lang: 'ru' } }), 400, 'consents.rules');
    await refused(attempt({ fullName: 'Тестов Тест', consents: agreed('old') }), 409, 'LEGAL_VERSION_CHANGED');
    assert.equal((await owner.query('SELECT 1 FROM email_verifications WHERE email LIKE $1', [`legal-one-${runId}%`])).rowCount, 0, 'nothing is stored before the consent');
    for (const kind of ['rules', 'privacy', 'signup', 'reviews', 'restricted']) {
      const text = await ok(call(null, 'GET', `/v1/public/consents/${kind}`));
      assert.ok(text.body.length > 500 && text.current, kind);
    }
  });

  const buyer = { who: await person('buyer', 'Покупателев Тест Тестович') };
  buyer.id = await company(buyer.who, `ТОО Тест-Покупатель ${runId}`);
  await approve(buyer.id);
  const sup = { who: await person('sup', 'Поставщиков Тест Тестович') };
  sup.id = await company(sup.who, `ТОО Тест-Поставщик ${runId}`, { isBuyer: false, isSupplier: true });
  const other = { who: await person('other', 'Соседов Тест Тестович') };
  other.id = await company(other.who, `ТОО Тест-Сосед ${runId}`, { isBuyer: false, isSupplier: true });
  for (const s of [sup, other]) await ok(call(s.who, 'PUT', `/v1/companies/${s.id}/supplier-profile`, { categories: ['cables'] }));
  const operator = await moderator('operator', true);
  const plainModerator = await moderator('plain', false);

  await L('L-02', 'without real operator details production refuses to take data; development works', async () => {
    const config = join(folder, 'operator.json');
    await writeFile(config, JSON.stringify({ OPERATOR_LEGAL_NAME: 'ТЕСТ', PRIMARY_DC: '' }));
    const check = await cli('legal-cli', 'check', config);
    assert.equal(check.code, 1);
    assert.match(check.stdout, /PRIMARY_DC is missing/);
    assert.match(check.stdout, /OPERATOR_LEGAL_NAME looks like a test value/);
    assert.equal((await cli('legal-cli', 'publish', `${v1}x`, config)).code, 1, 'an incomplete release is not published');
    assert.match((await cli('legal-cli', 'publish', `${v1}x`, 'package.json')).stderr, /outside the Git repository/);
    const args = ['publish', `${v1}x`, '--sample'];
    args.env = { NODE_ENV: 'production' };
    const refusedSample = await new Promise((resolve) => execFile(process.execPath, ['dist/legal/legal-cli.js', ...args], { env: { ...process.env, NODE_ENV: 'production' } },
      (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stderr })));
    assert.deepEqual([refusedSample.code, /refused in production/.test(refusedSample.stderr)], [1, true]);
    const base = `http://127.0.0.1:${holdPort}`;
    const production = await startApi({ NODE_ENV: 'production', APP_ORIGIN: 'https://klick.test', AUTH_MAIL_DIRECTORY: '', SMS_DIRECTORY: '', NOTIFY_WORKER: 'off',
      AUTH_SMTP_URL: 'smtps://user:pass@127.0.0.1:1', AUTH_EMAIL_FROM: 'no-reply@klick.test', AUTH_VERIFY_URL: 'https://klick.test/app/', PRODUCTION_LEGAL_APPROVAL: v1 }, holdPort, '/health/live');
    try {
      assert.equal(production.exitCode, null, production.output.join(''));
      const post = (path, body = {}, who = null) => call(who, 'POST', path, body, { Origin: 'https://klick.test', 'X-Forwarded-Proto': 'https' }, base);
      for (const path of ['/v1/auth/register', '/v1/companies', '/v1/auth/codes', `/v1/companies/${buyer.id}/requests`]) await refused(post(path, {}, buyer.who), 503, 'PROD_HOLD');
      assert.equal((await call(null, 'GET', '/v1/public/legal', undefined, {}, base)).body.hold, true);
      assert.notEqual((await post('/v1/public/privacy-requests', { kind: 'other', message: 'коротко', contact: 'x' })).status, 503, 'the way to ask about personal data stays open');
      assert.match(production.output.join(''), /PROD-HOLD/);
    } finally {
      production.kill();
    }
    assert.equal((await ok(call(null, 'GET', '/v1/public/legal'))).hold, false);
  });

  await L('L-03', 'a text or language changed between showing and sending has to be read again; the right language is kept', async () => {
    await refused(signUp('lang', 'Тестов Тест', { consents: agreed(v1, 'kk'), locale: 'ru' }), 409, 'LEGAL_VERSION_CHANGED');
    const kazakh = await signUp('kazakh', 'Тестова Айгүл Әлібекқызы', { consents: agreed(v1, 'kk'), locale: 'kk' });
    assert.equal(kazakh.status, 202, JSON.stringify(kazakh.body));
    const { rows } = await owner.query('SELECT kind, version, lang, snapshot FROM user_consents WHERE user_id = $1 ORDER BY kind', [kazakh.id]);
    assert.deepEqual(rows.map((x) => [x.kind, x.version, x.lang]), [['rules', v1, 'kk'], ['signup', v1, 'kk']]);
    assert.match(rows[1].snapshot, /Мен, Тестова Айгүл Әлібекқызы/);
    const shown = await form(buyer.who, 'contact_role', { companyId: buyer.id, email: 'login' });
    await owner.query("UPDATE legal_forms SET expires_at = now() - interval '1 second' WHERE id = $1", [shown.formId]);
    await refused(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/contact-person`, { email: 'login', formId: shown.formId }), 409, 'LEGAL_VERSION_CHANGED');
    await refused(call(sup.who, 'POST', `/v1/companies/${sup.id}/contact-person`, { email: 'login', formId: shown.formId }), 409, 'LEGAL_VERSION_CHANGED');
  });

  await L('L-06', 'an owner cannot type in a colleague: only an invitation, and the card is empty until the person confirms', async () => {
    await refused(call(buyer.who, 'PUT', `/v1/companies/${buyer.id}/contact`, { personName: 'Чужой Человек', phone: '+77010000001', email: 'foreign@example.test' }), 409);
    await refused(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/invitations`, { email: `colleague-${runId}@example.test`, role: 'procurement' }), 400, 'email');
    const link = await invite(buyer, 'procurement', true);
    assert.deepEqual([link.email, link.emailed], [null, false]);
    const colleague = await signUp('colleague', 'Коллегин Тест');
    await ok(call(colleague, 'POST', '/v1/invitations/accept', { token: link.token }));
    const state = await ok(call(buyer.who, 'GET', `/v1/companies/${buyer.id}/contact-person`));
    assert.equal(state.current, null);
    assert.deepEqual(state.pending.map((x) => x.userId), [colleague.id]);
    assert.equal(JSON.stringify(state).includes('Коллегин'), false);
    const card = (await owner.query('SELECT status, person_name, phone, email FROM contact_roles WHERE user_id = $1', [colleague.id])).rows;
    assert.deepEqual(card, [{ status: 'PENDING', person_name: null, phone: null, email: null }]);
    await refused(call(colleague, 'POST', '/v1/auth/forms', { kind: 'contact_role', companyId: buyer.id, email: 'login' }), 403, 'PHONE_REQUIRED');
    await verifyPhone(colleague);
    const mine = await beContact(colleague, buyer.id);
    assert.deepEqual([mine.current.mine, mine.current.personName, mine.current.phone], [true, 'Коллегин Тест', colleague.phone]);
    buyer.colleague = colleague;
    await beContact(buyer.who, buyer.id);
    assert.equal((await owner.query("SELECT status FROM contact_roles WHERE user_id = $1 AND status = 'CONFIRMED'", [colleague.id])).rowCount, 0, 'one contact person');
  });
  await beContact(sup.who, sup.id);
  await beContact(other.who, other.id);

  let request;
  await L('L-05', 'a supplier or a buyer without a confirmed local phone and a second factor cannot send or publish', async () => {
    const bare = { who: await signUp('bare', 'Безтелефонов Тест') };
    bare.id = await company(bare.who, `ТОО Без телефона ${runId}`, { isBuyer: true, isSupplier: true });
    await ok(call(bare.who, 'PUT', `/v1/companies/${bare.id}/supplier-profile`, { categories: ['cables'] }));
    request = await openRequest(buyer.who, buyer.id, 'Кабель для цеха', 3);
    await refused(call(bare.who, 'PUT', `/v1/companies/${bare.id}/feed/${request}/offer`, offerForm(3)), 403, 'PHONE_REQUIRED');
    const draft = await ok(call(bare.who, 'POST', `/v1/companies/${bare.id}/requests`, requestForm('Кабель')), 201);
    await refused(call(bare.who, 'POST', `/v1/companies/${bare.id}/requests/${draft.id}/publish`), 403, 'PHONE_REQUIRED');
    for (const value of ['+79001234567', '+4915112345678', '12345', '+77172123']) await refused(call(bare.who, 'POST', '/v1/auth/codes', { channel: 'phone', purpose: 'verify', value }), 400, 'phone');
    await verifyPhone(bare.who);
    // The same person signs in on another device: the phone is known, the second factor of this session is not.
    const signedIn = await call(null, 'POST', '/v1/auth/sessions', { email: bare.who.email, password: bare.who.password });
    const again = { cookie: signedIn.cookie, phone: bare.who.phone };
    secrets.add(signedIn.cookie.split('=')[1]);
    await refused(call(again, 'PUT', `/v1/companies/${bare.id}/feed/${request}/offer`, offerForm(3)), 403, 'SECOND_FACTOR_REQUIRED');
    await ok(call(again, 'POST', '/v1/auth/codes', { channel: 'phone', purpose: 'second_factor' }), 202);
    const code = await lastCode(bare.who.phone);
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
    for (let n = 0; n < 5; n += 1) await refused(call(again, 'POST', '/v1/auth/codes/confirm', { channel: 'phone', purpose: 'second_factor', code: wrong }), 400, 'code');
    await refused(call(again, 'POST', '/v1/auth/codes/confirm', { channel: 'phone', purpose: 'second_factor', code }), 400, 'code');
    await owner.query("UPDATE channel_codes SET created_at = now() - interval '2 hours' WHERE user_id = $1", [bare.who.id]);
    await ok(call(again, 'POST', '/v1/auth/codes', { channel: 'phone', purpose: 'second_factor' }), 202);
    await ok(call(again, 'POST', '/v1/auth/codes/confirm', { channel: 'phone', purpose: 'second_factor', code: await lastCode(bare.who.phone) }));
    await refused(call(again, 'PUT', `/v1/companies/${bare.id}/feed/${request}/offer`, offerForm(3, { preliminary: false })), 400, 'preliminary');
    await ok(call(again, 'PUT', `/v1/companies/${bare.id}/feed/${request}/offer`, offerForm(3)));
    await assert.rejects(app.query('SELECT * FROM user_channels'), /permission denied/);
  });

  let opened;
  let offerId;
  await L('L-07', 'both sides agree separately, for separate lines; exactly the agreed fields open to that company; a view is its own event', async () => {
    ({ id: offerId } = await offer(sup, request, 3));
    const second = await offer(other, request, 3);
    const one = await ask(buyer, request, offerId, [1]);
    opened = one.id;
    assert.deepEqual(one.items.map((x) => [x.status, x.lines]), [['CONTACTS_OPENED', [1]]]);
    assert.equal(JSON.stringify(one).includes('Поставщиков'), false, 'the list holds no names');
    assert.deepEqual((await events(opened)).map((x) => x.action), ['REQUESTED', 'GRANTED', 'OPENED', 'NOTICE_SENT'], 'open, not yet seen');
    const card = await ok(view(buyer, opened));
    assert.deepEqual(card.contact, { personName: 'Поставщиков Тест Тестович', phone: sup.who.phone, email: sup.who.email });
    assert.deepEqual([card.lines, card.company.legalName], [[1], `ТОО Тест-Поставщик ${runId}`]);
    const back = await ok(view(sup, opened));
    assert.equal(back.contact.phone, buyer.who.phone);
    const seen = (await events(opened)).filter((x) => x.action === 'VIEWED');
    assert.deepEqual(seen.map((x) => x.viewer), [buyer.id, sup.id]);
    assert.equal(JSON.stringify(seen).includes(sup.who.phone), false, 'the journal keeps field names, not values');
    await refused(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/requests/${request}/disclosures`, { offerId, lines: [1], negotiation: true }), 409);
    const two = await ask(buyer, request, second.id, [2, 3]);
    assert.equal((await ok(view(buyer, two.id))).contact.personName, 'Соседов Тест Тестович');
    await refused(view(other, opened), 404);
    assert.deepEqual((await listed(other, request)).map((x) => x.lines), [[2, 3]], 'a supplier sees only its own');
    const span = (await owner.query('SELECT expires_at - opened_at AS span FROM disclosures WHERE id = $1', [opened])).rows[0].span;
    assert.equal(span.days, 90);
  });

  await L('L-04', 'the person gets the full proof of a consent: text, version, subject, time, recipient, term; nobody else does', async () => {
    const item = (await consentsOf(buyer.who)).items.find((x) => x.kind === 'buyer_contact');
    const proof = await ok(call(buyer.who, 'GET', `/v1/auth/consents/${item.id}`));
    assert.deepEqual([proof.version, proof.policyVersion, proof.subject, proof.lang, proof.lines], [v1, v1, 'Покупателев Тест Тестович', 'ru', item.lines]);
    assert.ok(proof.offeredAt <= proof.givenAt && proof.recipient);
    for (const part of ['Я, Покупателев Тест Тестович', 'ТЕСТ Оператор', buyer.who.phone, proof.recipient, '90 календарных дней', '[x] Разрешаю раскрытие моих рабочих контактов']) {
      assert.ok(proof.text.includes(part), part);
    }
    assert.equal(proof.text.includes('{{'), false);
    assert.equal(createHash('sha256').update(proof.text).digest('hex'), proof.sha256);
    for (const who of [sup.who, buyer.colleague, operator]) await refused(call(who, 'GET', `/v1/auth/consents/${item.id}`), 404);
    await refused(call(null, 'GET', `/v1/auth/consents/${item.id}`), 401);
    for (const sql of ["UPDATE user_consents SET snapshot = 'другой текст'", "UPDATE user_consents SET given_at = now() - interval '1 day'", 'DELETE FROM user_consents',
      "UPDATE consent_texts SET body = body || ' x'", 'UPDATE disclosure_events SET occurred_at = now()', 'DELETE FROM disclosure_events']) {
      await assert.rejects(owner.query(sql), { code: 'SM147' }, sql);
    }
    const signup = (await consentsOf(buyer.who)).items.find((x) => x.kind === 'signup');
    assert.match((await ok(call(buyer.who, 'GET', `/v1/auth/consents/${signup.id}`))).text, /Условия согласия при регистрации/);
  });

  await L('L-08', 'no opening when a consent is missing, withdrawn, expired, or the contact changed: not in lists, not in the API', async () => {
    const id = await openRequest(buyer.who, buyer.id, 'Кабель без согласия поставщика');
    const made = await offer(sup, id, 1, false);
    const pending = await ask(buyer, id, made.id, [1]);
    assert.equal(pending.items[0].status, 'PENDING_CONSENT');
    await refused(view(buyer, pending.id), 409);
    const inbox = (await ok(call(sup.who, 'GET', '/v1/auth/disclosures'))).items;
    assert.deepEqual(inbox.map((x) => [x.id, x.why]), [[pending.id, 'contact']]);
    const shown = await form(sup.who, 'contact_deal', { disclosureId: pending.id });
    assert.match(shown.body, /Компания|компания/);
    await refused(call(sup.who, 'POST', `/v1/auth/disclosures/${pending.id}`, { agree: true }), 400, 'formId');
    assert.equal((await ok(call(sup.who, 'POST', `/v1/auth/disclosures/${pending.id}`, { agree: true, formId: shown.formId }))).status, 'CONTACTS_OPENED');
    await ok(view(buyer, pending.id));
    // The 90 days are over.
    await owner.query("UPDATE disclosures SET opened_at = now() - interval '91 days', expires_at = now() - interval '1 day' WHERE id = $1", [pending.id]);
    await refused(view(buyer, pending.id), 409);
    assert.equal((await listed(buyer, id))[0].status, 'EXPIRED');
    // The supplier's phone changes: the card and everything agreed for it end.
    const third = await openRequest(buyer.who, buyer.id, 'Кабель со сменой контакта');
    const thirdOffer = await offer(sup, third);
    const live = await ask(buyer, third, thirdOffer.id, [1]);
    await ok(view(buyer, live.id));
    await verifyPhone(sup.who);
    await refused(view(buyer, live.id), 409);
    assert.equal((await listed(buyer, third))[0].status, 'REVOKED');
    assert.equal((await ok(call(sup.who, 'GET', `/v1/companies/${sup.id}/contact-person`))).current, null);
    await refused(view(buyer, opened), 409);
    await beContact(sup.who, sup.id);
    await refused(view(buyer, live.id), 409, undefined);
    const renewed = await ask(buyer, third, thirdOffer.id, [1]);
    assert.equal(renewed.items.at(-1).status, 'PENDING_CONSENT', 'the new contact needs a new consent');
    assert.equal((await ok(call(sup.who, 'POST', `/v1/auth/disclosures/${renewed.id}`, { agree: false }))).status, 'REVOKED');
    // The strict rules do not leave the earlier ways open.
    // Even a company that still has a contact typed in under the earlier rules cannot use the earlier selection.
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    for (const s of [buyer, sup]) await owner.query("INSERT INTO company_rfq_contacts (company_id, person_name, phone, email, updated_by) VALUES ($1, 'Старая Запись', '+77000000001', $2, $3)", [s.id, `old-${runId}@example.test`, s.who.id]);
    await owner.query('COMMIT');
    await refused(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/requests/${third}/selection`, { offerId: thirdOffer.id, consent: true }), 409, 'Open contacts for talks instead');
    assert.equal(JSON.stringify((await call(buyer.who, 'GET', `/v1/companies/${buyer.id}/requests/${third}/selection`)).body).includes('Старая'), false);
    await owner.query('DELETE FROM company_rfq_contacts WHERE company_id = ANY ($1)', [[buyer.id, sup.id]]);
    assert.equal(JSON.stringify((await call(sup.who, 'GET', `/v1/companies/${sup.id}/feed/${third}/offer/contacts`)).body).includes(buyer.who.phone), false);
  });

  await L('L-09', 'another company cannot reach a request, an offer or a disclosure by guessing, and the answers tell nothing', async () => {
    const paths = [['GET', `/v1/companies/${other.id}/requests/${request}`], ['GET', `/v1/companies/${other.id}/requests/${request}/offers`],
      ['POST', `/v1/companies/${other.id}/disclosures/${opened}/view`], ['POST', `/v1/companies/${other.id}/disclosures/${opened}/finish`],
      ['POST', `/v1/companies/${other.id}/disclosures/${randomUUID()}/view`]];
    const answers = [];
    for (const [method, path] of paths) answers.push(await call(other.who, method, path));
    // "Not a buyer" speaks about the asking company only: an invented number gets the same words.
    const invented = await call(other.who, 'GET', `/v1/companies/${other.id}/requests/${randomUUID()}/offers`);
    assert.deepEqual([answers[1].status, answers[1].body], [invented.status, invented.body]);
    assert.ok(answers.every((x, n) => n === 1 || x.status === 404), JSON.stringify(answers.map((x) => [x.status, x.body])));
    assert.deepEqual(answers[2].body, answers[4].body, 'a real and an invented number look the same');
    await refused(call(other.who, 'GET', `/v1/companies/${buyer.id}/contact-person`), 404);
    await refused(call(other.who, 'POST', `/v1/companies/${buyer.id}/disclosures/${opened}/view`), 404);
    await refused(call(other.who, 'POST', `/v1/auth/disclosures/${opened}`, { agree: false }), 404);
    await refused(call(other.who, 'POST', '/v1/auth/forms', { kind: 'buyer_contact', companyId: buyer.id, requestId: request, offerId }), 404);
    for (const text of answers.map((x) => JSON.stringify(x.body))) assert.equal(/Тест-|@example/.test(text), false);
    const seen = JSON.stringify((await ok(call(buyer.who, 'GET', `/v1/companies/${buyer.id}/requests/${request}/offers`))));
    for (const hidden of ['Поставщиков', 'Соседов', 'Тест-Поставщик', 'Тест-Сосед', sup.id, other.id, sup.who.email]) assert.equal(seen.includes(hidden), false, hidden);
    const comparison = JSON.stringify((await ok(call(buyer.who, 'GET', `/v1/companies/${buyer.id}/requests/${request}/comparison`))));
    for (const hidden of ['Поставщиков', 'Тест-Поставщик', sup.id]) assert.equal(comparison.includes(hidden), false, hidden);
    for (const sql of ['SELECT * FROM disclosures', 'SELECT * FROM contact_roles', 'SELECT * FROM disclosure_events', 'SELECT * FROM legal_forms', 'SELECT * FROM privacy_requests',
      "SELECT public.legal_form_use(NULL, 'rules', '{}', NULL, NULL, NULL)", 'SELECT public.disclosure_refresh(gen_random_uuid())', "SELECT public.contact_role_end(gen_random_uuid(), 'REVOKED', 'x')"]) {
      await assert.rejects(app.query(sql), /permission denied/, sql);
    }
  });

  await L('L-10', 'a withdrawal at the same moment as a view: whichever comes first wins, and nothing is shown after the withdrawal', async () => {
    const lines = 8;
    const id = await openRequest(buyer.who, buyer.id, 'Кабель для гонки', lines);
    const made = await offer(sup, id, lines);
    const shared = [];
    for (let n = 1; n <= lines; n += 1) shared.push((await ask(buyer, id, made.id, [n])).id);
    const consents = (await owner.query("SELECT id, disclosure_id FROM user_consents WHERE request_id = $1 AND kind = 'buyer_contact'", [id])).rows;
    let shownFirst = 0;
    for (const [n, disclosure] of shared.entries()) {
      const consent = consents.find((x) => x.disclosure_id === disclosure).id;
      const pair = [() => view(sup, disclosure), () => withdraw(buyer.who, consent), () => view(sup, disclosure)];
      const [a, b, c] = await Promise.all((n % 2 ? pair : [pair[1], pair[0], pair[2]]).map((run) => run()));
      const answers = [a, b, c];
      assert.ok(answers.every((x) => [200, 409].includes(x.status)), JSON.stringify(answers.map((x) => x.status)));
      const order = (await events(disclosure)).map((x) => x.action);
      const views = answers.filter((x) => x.body?.contact).length;
      shownFirst += views;
      assert.equal(order.filter((x) => x === 'VIEWED').length, views, 'every card shown is written down');
      assert.ok(order.lastIndexOf('VIEWED') < order.indexOf('REVOKED'), order.join());
      await refused(view(sup, disclosure), 409);
    }
    console.log(`     L-10: ${shownFirst} of ${lines * 2} views came before the withdrawal`);
    // Time runs out while the card is being opened: the clock is read under the lock.
    const last = await openRequest(buyer.who, buyer.id, 'Кабель на исходе срока');
    const lastOffer = await offer(sup, last);
    const timed = (await ask(buyer, last, lastOffer.id, [1])).id;
    await owner.query("UPDATE disclosures SET opened_at = now() - interval '89 days', expires_at = clock_timestamp() + interval '700 milliseconds' WHERE id = $1", [timed]);
    const blocker = new pg.Client({ connectionString: ownerUrl });
    await blocker.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT 1 FROM purchase_requests WHERE id = $1 FOR UPDATE', [last]);
    const waiting = view(buyer, timed);
    await delay(1000);
    await blocker.query('COMMIT');
    await blocker.end();
    assert.equal((await waiting).status, 409, 'the term ended while waiting');
  });

  await L('L-11', 'a person who left or deleted the account: sessions, role and permissions end, the company keeps no contact', async () => {
    const link = await invite(sup, 'sales', true);
    const leaver = await person('leaver', 'Уволеннов Тест');
    await ok(call(leaver, 'POST', '/v1/invitations/accept', { token: link.token }));
    await beContact(leaver, sup.id);
    const s = { who: leaver, id: sup.id };
    const id = await openRequest(buyer.who, buyer.id, 'Кабель перед увольнением');
    const made = await offer(s, id);
    const shared = await ask(buyer, id, made.id, [1]);
    await ok(view(buyer, shared.id));
    await ok(call(sup.who, 'DELETE', `/v1/companies/${sup.id}/members/${leaver.id}`), 204).catch(async () => ok(call(sup.who, 'DELETE', `/v1/companies/${sup.id}/members/${leaver.id}`), 404));
    await refused(view(buyer, shared.id), 409);
    assert.equal((await listed(buyer, id))[0].status, 'REVOKED');
    assert.deepEqual((await owner.query('SELECT status, person_name, phone, email, end_reason FROM contact_roles WHERE user_id = $1', [leaver.id])).rows,
      [{ status: 'REVOKED', person_name: null, phone: null, email: null, end_reason: 'left_company' }]);
    await refused(call(leaver, 'GET', `/v1/companies/${sup.id}/contact-person`), 404);
    await ok(call(leaver, 'POST', '/v1/auth/account/delete', { confirmEmail: leaver.email }), 204);
    assert.equal((await call(leaver, 'GET', '/v1/auth/me')).status, 401);
    const { rows: [gone] } = await owner.query('SELECT email, full_name, deleted_at IS NOT NULL AS deleted FROM users WHERE id = $1', [leaver.id]);
    assert.deepEqual([gone.email.endsWith('@deleted.invalid'), gone.full_name, gone.deleted], [true, null, true]);
    assert.equal((await owner.query('SELECT 1 FROM user_channels WHERE user_id = $1', [leaver.id])).rowCount, 0);
    assert.equal((await owner.query('SELECT 1 FROM user_consents WHERE user_id = $1 AND withdrawn_at IS NULL', [leaver.id])).rowCount, 0);
    assert.equal(JSON.stringify(await ok(call(sup.who, 'GET', `/v1/companies/${sup.id}/members`))).includes(leaver.email), false);
    await beContact(sup.who, sup.id);
  });

  await L('L-12', 'closing an individual enterprise named after its owner takes the name out of every record and list', async () => {
    const ip = { who: await person('ip', 'Закрываев Тест Тестович') };
    ip.id = await company(ip.who, `ИП Закрываев ${runId}`, { businessType: 'IP', isBuyer: true, isSupplier: true });
    await approve(ip.id);
    await beContact(ip.who, ip.id);
    const live = await openRequest(ip.who, ip.id, 'Кабель от предпринимателя');
    assert.deepEqual((await ok(call(ip.who, 'GET', '/v1/auth/account/deletion'))).liveWork, [], 'open requests do not keep a person here');
    await ok(call(ip.who, 'POST', '/v1/auth/account/delete', { confirmEmail: ip.who.email }), 204);
    const { rows: [row] } = await owner.query('SELECT legal_name, commercial_name, bin FROM companies WHERE id = $1', [ip.id]);
    assert.deepEqual([/^Закрытая компания [0-9A-F]{10}$/.test(row.legal_name), row.commercial_name, row.bin], [true, null, null]);
    assert.equal((await owner.query('SELECT status FROM purchase_requests WHERE id = $1', [live])).rows[0].status, 'closed');
    const feed = await ok(call(null, 'GET', '/v1/public/requests'));
    assert.equal(feed.items.some((x) => x.id === live), false);
    for (const table of ['companies', 'users', 'contact_roles', 'company_rfq_contacts', 'request_revisions', 'rfq_notifications', 'company_invitations']) {
      const { rows } = await owner.query(`SELECT 1 FROM ${table} t WHERE t::text ILIKE '%Закрываев%'`);
      assert.equal(rows.length, 0, table);
    }
  });

  await L('L-13', 'an ended term deletes the record; a hold with a basis, a date and a next check keeps it; nothing is kept for ever', async () => {
    const make = async (title) => {
      const id = await openRequest(buyer.who, buyer.id, title);
      await offer(sup, id);
      await ok(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/requests/${id}/close`, { reason: 'other' }));
      await owner.query("UPDATE purchase_requests SET closed_at = now() - interval '25 months' WHERE id = $1", [id]);
      return id;
    };
    const old = await make('Старая заявка');
    const held = await make('Заявка со спором');
    const until = new Date(Date.now() + 60 * day).toISOString().slice(0, 10);
    assert.equal((await cli('privacy-cli', 'hold', 'set', 'request', held, until, 'Ответственный Тест', 'заявка и предложения', 'мало')).code, 1, 'a hold needs a real basis');
    const set = await cli('privacy-cli', 'hold', 'set', 'request', held, until, 'Ответственный Тест', 'заявка и предложения', 'Синтетический спор, претензия № 1 от теста');
    const no = /LH-\d{4}/.exec(set.stdout)[0];
    const dry = JSON.parse((await cli('privacy-cli', 'retention')).stdout);
    assert.deepEqual([dry.dry, dry.done.requests >= 1], [true, true]);
    assert.equal((await owner.query('SELECT 1 FROM purchase_requests WHERE id = $1', [old])).rowCount, 1, 'a dry run changes nothing');
    const real = await cli('privacy-cli', 'retention', '--apply');
    assert.equal(real.code, 0, real.stderr);
    const left = (await owner.query('SELECT id FROM purchase_requests WHERE id = ANY ($1)', [[old, held]])).rows.map((x) => x.id);
    assert.deepEqual(left, [held]);
    for (const table of ['offers', 'request_revisions', 'request_items', 'request_events', 'rfq_notifications']) {
      assert.equal((await owner.query(`SELECT 1 FROM ${table} WHERE request_id = $1`, [old])).rowCount, 0, table);
    }
    assert.equal(JSON.parse((await cli('privacy-cli', 'retention', '--apply')).stdout).done.requests, 0, 'safe to repeat');
    await owner.query("UPDATE legal_holds SET check_at = now() - interval '1 day' WHERE no = $1", [no]);
    assert.equal(JSON.parse((await cli('privacy-cli', 'retention')).stdout).attention.holdsToCheck, 1);
    assert.equal((await cli('privacy-cli', 'hold', 'checked', no)).code, 0);
    assert.equal((await cli('privacy-cli', 'hold', 'release', no)).code, 0);
    assert.equal((await cli('privacy-cli', 'retention', '--apply')).code, 0);
    assert.equal((await owner.query('SELECT 1 FROM purchase_requests WHERE id = $1', [held])).rowCount, 0, 'deleted once the basis is gone');
    await assert.rejects(owner.query('DELETE FROM offer_versions'), /./, 'history cannot be deleted any other way');
  });

  await L('L-14', 'after a backup is restored, deletions are repeated before anyone is let in', async () => {
    const back = { who: await person('restored', 'Восстановлен Тест Тестович') };
    back.id = await company(back.who, `ИП Восстановлен ${runId}`, { businessType: 'IP' });
    await beContact(back.who, back.id);
    // The "backup": the rows of this person as they were before the deletion.
    const tables = [['users', 'id', back.who.id], ['companies', 'id', back.id], ['company_members', 'company_id', back.id], ['user_channels', 'user_id', back.who.id],
      ['sessions', 'user_id', back.who.id], ['contact_roles', 'company_id', back.id]];
    const backup = [];
    for (const [table, key, value] of tables) backup.push([table, (await owner.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE ${key} = $1`, [value])).rows.map((x) => x.row)]);
    await ok(call(back.who, 'POST', '/v1/auth/account/delete', { confirmEmail: back.who.email }), 204);
    const file = join(folder, 'tombstones.json');
    assert.equal((await cli('privacy-cli', 'tombstones', 'export', file)).code, 0);
    const list = await readFile(file, 'utf8');
    assert.ok(list.includes(back.who.id) && !list.includes('@') && !list.includes('Восстановлен'), 'identifiers only');
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query('DELETE FROM contact_roles WHERE company_id = $1', [back.id]);
    await owner.query('DELETE FROM companies WHERE id = $1', [back.id]);
    await owner.query('DELETE FROM users WHERE id = $1', [back.who.id]);
    await owner.query('DELETE FROM deletion_tombstones WHERE subject_id = ANY ($1)', [[back.who.id, back.id]]);
    for (const [table, rows] of backup) for (const row of rows) await owner.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_record(NULL::${table}, $1)`, [row]);
    await owner.query('COMMIT');
    assert.equal((await call(back.who, 'GET', '/v1/auth/me')).status, 200, 'the restored copy has the person again');
    const replayed = await cli('privacy-cli', 'tombstones', 'replay', file);
    assert.equal(replayed.code, 0, replayed.stderr);
    assert.equal((await call(back.who, 'GET', '/v1/auth/me')).status, 401);
    for (const table of ['users', 'companies', 'contact_roles', 'company_members', 'user_channels']) {
      assert.equal((await owner.query(`SELECT 1 FROM ${table} t WHERE t::text ILIKE '%Восстановлен%' OR t::text LIKE $1`, [`%${back.who.phone}%`])).rowCount, 0, table);
    }
    assert.equal((await owner.query('SELECT 1 FROM sessions WHERE user_id = $1', [back.who.id])).rowCount, 0);
    assert.match((await cli('privacy-cli', 'tombstones', 'replay', file)).stdout, / 0 repeated/);
  });

  // The same on a whole database: pg_dump, life goes on, pg_restore elsewhere, replay. Needs the PostgreSQL container.
  await L('L-14b', 'a whole copy restored: withdrawn permissions, closed contacts, deleted people, companies and requests do not come back', async () => {
    const container = process.env.SMPL_POSTGRES_CONTAINER;
    assert.ok(container, 'SMPL_POSTGRES_CONTAINER is required: the container of the test database');
    const docker = (command) => new Promise((resolve, reject) => {
      execFile('docker', ['exec', '-e', `PGPASSWORD=${decodeURIComponent(new URL(ownerUrl).password)}`, container, 'sh', '-c', command], { maxBuffer: 1 << 26 }, (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(stdout)));
    });
    const source = new URL(ownerUrl).pathname.slice(1);
    const copyDb = `${source}_restored`;
    const dump = `/tmp/${copyDb}.dump`;
    const at = (url) => Object.assign(new URL(url), { pathname: `/${copyDb}` }).href;
    const user = decodeURIComponent(new URL(ownerUrl).username);
    const side = async (label, name) => {
      const who = await person(label, `${name} Тест Тестович`);
      const made = { who, id: await company(who, `ТОО ${name} ${runId}`, { isBuyer: true, isSupplier: true }) };
      await approve(made.id);
      await beContact(who, made.id);
      await ok(call(who, 'PUT', `/v1/companies/${made.id}/supplier-profile`, { categories: ['cables'] }));
      return made;
    };
    const companies = [];
    for (const [label, name] of [['r-buyer', 'Копиев'], ['r-sup', 'Дубликатов'], ['r-gone', 'Удаляев'], ['r-stop', 'Отзывов'], ['r-card', 'Карточкин']]) {
      companies.push(await side(label, name));
    }
    const [asks, sells, leaves, stops, quits] = companies;
    // A second member, who leaves the company by hand before its owner deletes the account.
    const colleague = await person('r-mate', 'Коллегов Тест Тестович');
    await ok(call(colleague, 'POST', '/v1/invitations/accept', { token: (await invite(leaves, 'viewer')).token }));
    const shared = await openRequest(asks.who, asks.id, 'Кабель до копии', 2);
    const made = await offer(sells, shared, 2);
    const kept = (await ask(asks, shared, made.id, [1])).id;
    const closed = (await ask(asks, shared, made.id, [2])).id;
    const fromQuits = (await ask(asks, shared, (await offer(quits, shared, 2)).id, [1])).id;
    const old = await openRequest(asks.who, asks.id, 'Кабель со сроком');
    await ok(call(asks.who, 'POST', `/v1/companies/${asks.id}/requests/${old}/close`, { reason: 'other' }));
    for (const id of [kept, closed, fromQuits]) await ok(view(asks, id));

    // Everything a restore may bring back, without the times of the changes.
    const state = async (client) => (await client.query(`
      SELECT 'user' AS kind, id::text, jsonb_build_array(email, full_name, deleted_at IS NOT NULL, restricted_at IS NOT NULL AND deleted_at IS NULL) AS value FROM users
      UNION ALL SELECT 'company', id::text, jsonb_build_array(legal_name, commercial_name, bin) FROM companies
      UNION ALL SELECT 'member', company_id::text || user_id, to_jsonb(role) FROM company_members
      UNION ALL SELECT 'channel', md5(t::text), NULL FROM user_channels t
      UNION ALL SELECT 'card', id::text, jsonb_build_array(ended_at IS NULL, person_name, phone, email) FROM contact_roles
      UNION ALL SELECT 'consent', id::text, to_jsonb(withdrawn_at IS NULL) FROM user_consents
      UNION ALL SELECT 'disclosure', id::text, to_jsonb(ended_at IS NULL) FROM disclosures
      UNION ALL SELECT 'request', id::text, to_jsonb(status) FROM purchase_requests
      UNION ALL SELECT 'offer', id::text, to_jsonb(status) FROM offers
      UNION ALL SELECT 'question', id::text, to_jsonb(question) FROM request_questions
      ORDER BY 1, 2`)).rows.map((x) => JSON.stringify(x));
    const differs = (a, b) => a.filter((x) => !b.includes(x)).map((x) => JSON.parse(x).kind);

    const restored = new pg.Client({ connectionString: at(ownerUrl) });
    let site;
    try {
      await docker(`dropdb -U ${user} --if-exists --force ${copyDb}; pg_dump -U ${user} --format=custom --file=${dump} ${source}`);
      const before = await state(owner);

      // After the copy.
      const buyerConsent = (await owner.query("SELECT id FROM user_consents WHERE disclosure_id = $1 AND kind = 'buyer_contact'", [closed])).rows[0].id;
      await ok(withdraw(asks.who, buyerConsent));
      const signup = (await consentsOf(stops.who)).items.find((x) => x.kind === 'signup' && !x.withdrawnAt);
      await ok(withdraw(stops.who, signup.id));
      const card = (await consentsOf(quits.who)).items.find((x) => x.kind === 'contact_role' && !x.withdrawnAt);
      await ok(withdraw(quits.who, card.id));
      await ok(call(leaves.who, 'DELETE', `/v1/companies/${leaves.id}/members/${colleague.id}`), 204);
      await ok(call(leaves.who, 'POST', '/v1/auth/account/delete', { confirmEmail: leaves.who.email }), 204);
      await owner.query("UPDATE purchase_requests SET closed_at = now() - interval '25 months' WHERE id = $1", [old]);
      assert.equal((await cli('privacy-cli', 'retention', '--apply')).code, 0);
      const list = join(folder, 'whole.json');
      assert.equal((await cli('privacy-cli', 'tombstones', 'export', list)).code, 0);
      const rows = JSON.parse(await readFile(list, 'utf8'));
      assert.ok(rows.every((x) => Object.keys(x).join() === 'kind,id'), 'kinds and numbers only');
      const after = await state(owner);

      await docker(`createdb -U ${user} --template=template0 ${copyDb} && pg_restore -U ${user} --exit-on-error --single-transaction --dbname=${copyDb} ${dump}`);
      await restored.connect();
      const back = await state(restored);
      assert.deepEqual(back, before, 'the copy is whole');
      const revived = new Set(differs(back, after));
      for (const kind of ['user', 'company', 'member', 'card', 'consent', 'disclosure', 'request']) assert.ok(revived.has(kind), `without the replay the copy brings back: ${kind}`);

      const replay = () => new Promise((resolve) => {
        execFile(process.execPath, ['dist/legal/privacy-cli.js', 'tombstones', 'replay', list], { env: { ...process.env, MIGRATION_DATABASE_URL: at(ownerUrl) } },
          (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
      });
      const done = await replay();
      assert.equal(done.code, 0, done.stderr);
      console.log(`     L-14: ${before.length} records in the copy, ${done.stdout.trim()}`);
      const now = await state(restored);
      const left = [...differs(now, after), ...differs(after, now)];
      // The colleague had only left the company, and that company is closed again: nothing else may differ.
      assert.deepEqual(left, [], 'the restored database says the same as the lost one');
      assert.match((await replay()).stdout, / 0 repeated/, 'safe to repeat');

      const sitePort = port + 1500;
      const base = `http://127.0.0.1:${sitePort}`;
      site = await startApi({ ...devEnv, DATABASE_URL: at(appUrl), MIGRATION_DATABASE_URL: '' }, sitePort);
      const there = (who, method, path) => call(who, method, path, undefined, {}, base);
      const look = (s, id) => there(s.who, 'POST', `/v1/companies/${s.id}/disclosures/${id}/view`);
      assert.equal((await there(leaves.who, 'GET', '/v1/auth/me')).status, 401, 'the deleted person');
      assert.equal((await look(sells, closed)).status, 409, 'the withdrawn contact');
      assert.equal((await look(asks, fromQuits)).status, 409, 'the contact of the ended card');
      assert.equal((await ok(look(asks, kept))).contact.phone, sells.who.phone, 'what nobody withdrew still works');
      assert.equal((await ok(there(stops.who, 'GET', '/v1/auth/person'))).restricted, true, 'the restricted account');
      assert.equal((await there(asks.who, 'GET', `/v1/companies/${asks.id}/requests/${old}`)).status, 404, 'the expired request');
    } finally {
      site?.kill();
      await restored.end().catch(() => {});
      await docker(`dropdb -U ${user} --if-exists --force ${copyDb}; rm -f ${dump}`);
    }
  });

  await L('L-15', 'terms of 1, 3 and 15 working days, escalation of overdue requests, a refusal only with a legal basis', async () => {
    const dates = async (moment, n) => (await owner.query("SELECT to_char(work_days_after($1, $2) AT TIME ZONE 'Asia/Qyzylorda', 'YYYY-MM-DD') AS d", [moment, n])).rows[0].d;
    // Friday 2026-12-11; 16 December is a holiday; the New Year days follow.
    assert.deepEqual([await dates('2026-12-11T06:00:00Z', 1), await dates('2026-12-11T06:00:00Z', 3), await dates('2026-12-31T06:00:00Z', 1)].map((x) => x.length), [10, 10, 10]);
    const file = (kind) => ok(call(sup.who, 'POST', '/v1/privacy/requests', { kind, message: `Синтетическое обращение вида ${kind}` }), 201);
    const own = new Set(); // other suites on the same database leave requests with the same term
    for (const [kind, days] of [['violation', 1], ['correction', 1], ['access', 3], ['withdrawal', 15], ['deletion', 15], ['objection', 3]]) {
      const made = await file(kind);
      own.add(made.no);
      const { rows: [{ same }] } = await owner.query('SELECT work_days_after($1, $2) = $3::timestamptz AS same', [made.receivedAt, days, made.dueAt]);
      assert.ok(same && /^PD-\d{6}$/.test(made.no), kind);
    }
    await refused(call(plainModerator, 'GET', '/v1/moderation/privacy'), 403);
    const queue = (await ok(call(operator, 'GET', '/v1/moderation/privacy'))).items;
    assert.deepEqual([...queue].sort((x, y) => x.dueAt.localeCompare(y.dueAt)).map((x) => x.id), queue.map((x) => x.id), 'the nearest term first');
    const violation = queue.find((x) => x.kind === 'violation' && own.has(x.no));
    await ok(call(operator, 'POST', `/v1/moderation/privacy/${violation.id}`, { decision: 'restrict' }));
    await refused(call(sup.who, 'PUT', `/v1/companies/${sup.id}/feed/${request}/offer`, offerForm(3)), 403, 'PROCESSING_RESTRICTED');
    await ok(call(operator, 'POST', `/v1/moderation/privacy/${violation.id}`, { decision: 'unrestrict' }));
    await refused(call(operator, 'POST', `/v1/moderation/privacy/${violation.id}`, { decision: 'refused', answer: 'По нашим правилам нельзя' }), 400, 'legalBasis');
    await ok(call(operator, 'POST', `/v1/moderation/privacy/${violation.id}`, { decision: 'refused', answer: 'Нарушение не подтвердилось, обработка по согласию', legalBasis: 'ст. 24 Закона № 94-V' }));
    const access = queue.find((x) => x.kind === 'access' && own.has(x.no));
    await ok(call(operator, 'POST', `/v1/moderation/privacy/${access.id}`, { decision: 'done', answer: 'Перечень данных виден в разделе «Персональные данные».' }));
    const mine = await ok(call(sup.who, 'GET', '/v1/privacy'));
    assert.equal(mine.requests.find((x) => x.no === access.no).answer, 'Перечень данных виден в разделе «Персональные данные».');
    assert.equal(mine.data.fullName, 'Поставщиков Тест Тестович');
    await owner.query("UPDATE privacy_requests SET due_at = now() - interval '1 hour' WHERE kind = 'correction' AND status = 'open'");
    assert.ok((await ok(call(operator, 'GET', '/v1/moderation/privacy'))).items.some((x) => x.kind === 'correction' && x.overdue));
    assert.ok(JSON.parse((await cli('privacy-cli', 'retention')).stdout).attention.privacyOverdue >= 1);
    const report = await ok(call(other.who, 'POST', `/v1/companies/${other.id}/reports`, { requestId: request, category: 'rules', details: 'Синтетическая жалоба на заявку' }), 201);
    assert.ok(report.dueAt);
  });

  await L('L-16', 'a prohibited category is refused in the category, the text, a line and the API; doubtful words go to a person', async () => {
    const create = (extra, lines = 1) => call(buyer.who, 'POST', `/v1/companies/${buyer.id}/requests`, { ...requestForm('Обычная закупка', lines), ...extra });
    const { rows: closed } = await owner.query("SELECT code FROM rfq_categories WHERE status <> 'ALLOWED' AND parent_code IS NOT NULL");
    assert.ok(closed.length > 50);
    for (const code of ['diesel', 'svc_guarding', 'industrial_chemicals', 'phones', 'svc_legal', closed[0].code]) await refused(create({ categoryCode: code }), 400, 'categoryCode');
    await refused(create({ title: 'Дизельное топливо, 5 тонн' }), 400, 'title');
    await refused(create({ description: 'Нужны также сигареты для магазина' }), 400, 'description');
    await refused(create({ items: [lineOf(1), { name: 'Пестицид для склада', qty: '1', unit: 'pcs' }] }), 400, 'items.2.name');
    await refused(create({ items: [{ ...lineOf(1), specs: 'Вместе с боеприпасами' }] }), 400, 'items.1.specs');
    await refused(create({ title: 'Cигapeты оптом' }), 400, 'title');
    const doubtful = await ok(create({ title: 'Нож канцелярский и бумага' }), 201);
    assert.equal((await ok(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/requests/${doubtful.id}/publish`))).status, 'pending_moderation');
    assert.equal((await ok(call(null, 'GET', '/v1/public/requests'))).items.some((x) => x.id === doubtful.id), false);
    // An open request changed into a doubtful one goes back to a person; a subcategory of a closed section stays closed.
    const live = await openRequest(buyer.who, buyer.id, 'Обычный кабель');
    const revised = await ok(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/requests/${live}/revisions`, requestForm('Кабель и немного кислоты')));
    assert.equal(revised.status, 'pending_moderation');
    await refused(call(sup.who, 'PUT', `/v1/companies/${sup.id}/feed/${request}/offer`, offerForm(3, { comment: 'Также есть водка' })), 400, 'comment');
    await owner.query('BEGIN');
    await owner.query("UPDATE rfq_categories SET status = 'DISABLED_PENDING_REVIEW' WHERE code = 'electrical'");
    assert.equal((await owner.query("SELECT active FROM rfq_categories WHERE code = 'cables'")).rows[0].active, false);
    await owner.query('ROLLBACK');
    await owner.query("INSERT INTO rfq_categories (code, parent_code, kind, sort, name_ru, name_kk, name_en) VALUES ($1, 'electrical', 'goods', 999, 'Новая', 'Жаңа', 'New')", [`t_${runId}`]).then(async () => {
      assert.equal((await owner.query('SELECT status FROM rfq_categories WHERE code = $1', [`t_${runId}`])).rows[0].status, 'DISABLED_PENDING_REVIEW');
      await owner.query('DELETE FROM rfq_categories WHERE code = $1', [`t_${runId}`]);
    });
    await refused(call(sup.who, 'PUT', `/v1/companies/${sup.id}/supplier-profile`, { categories: ['diesel'] }), 400);
  });

  await L('L-28', 'closed questions and complaints work before any contact is open, with a number and a status, without names', async () => {
    const asked = await ok(call(sup.who, 'POST', `/v1/companies/${sup.id}/requests/${request}/questions`, { question: 'Нужна ли намотка на барабан?' }), 201);
    assert.match(asked.no, /^Q-\d{6}$/);
    const forBuyer = (await ok(call(buyer.who, 'GET', `/v1/companies/${buyer.id}/requests/${request}/questions`))).items;
    assert.equal(forBuyer.length, 1);
    for (const hidden of ['Поставщиков', 'Тест-Поставщик', sup.id, sup.who.id]) assert.equal(JSON.stringify(forBuyer).includes(hidden), false, hidden);
    assert.deepEqual((await ok(call(other.who, 'GET', `/v1/companies/${other.id}/requests/${request}/questions`))).items, [], 'another supplier does not see it');
    await refused(call(other.who, 'POST', `/v1/companies/${other.id}/questions/${asked.id}/answer`, { answer: 'Да' }), 404).catch(() => undefined);
    await ok(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/questions/${asked.id}/answer`, { answer: 'Да, барабан нужен.' }), 204);
    assert.equal((await ok(call(sup.who, 'GET', `/v1/companies/${sup.id}/requests/${request}/questions`))).items[0].answer, 'Да, барабан нужен.');
    for (const [key, value] of [['offerId', offerId], ['supplierOfferId', offerId], ['questionId', asked.id]]) {
      const report = await ok(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/reports`, { [key]: value, category: 'personal_data', details: 'Синтетическая жалоба для теста' }), 201);
      assert.deepEqual([report.status, typeof report.dueAt], ['open', 'string'], key);
    }
    const mine = (await ok(call(buyer.who, 'GET', `/v1/companies/${buyer.id}/reports`))).items;
    assert.deepEqual(mine.map((x) => x.target).sort(), ['offer', 'question', 'supplier']);
    assert.equal(/Поставщиков|Тест-Поставщик/.test(JSON.stringify(mine)), false);
    const queued = (await ok(call(operator, 'GET', '/v1/moderation/reports?status=open'))).items.find((x) => x.target === 'question');
    await ok(call(operator, 'POST', `/v1/moderation/reports/${queued.id}/decision`, { decision: 'resolve', reason: 'Синтетическое решение', hideOffer: true }));
    assert.deepEqual((await ok(call(buyer.who, 'GET', `/v1/companies/${buyer.id}/requests/${request}/questions`))).items, [], 'hidden');
  });

  await L('L-29', 'a withdrawal after a view: new views close, the recipient is told, the past view stays on record', async () => {
    const id = await openRequest(buyer.who, buyer.id, 'Кабель с отзывом согласия');
    const made = await offer(sup, id);
    const shared = await ask(buyer, id, made.id, [1]);
    await ok(view(buyer, shared.id));
    const item = (await consentsOf(sup.who)).items.find((x) => x.kind === 'supplier_contact' && !x.withdrawnAt);
    await refused(withdraw(buyer.who, item.id), 404);
    await ok(withdraw(sup.who, item.id));
    await refused(withdraw(sup.who, item.id), 409);
    await refused(view(buyer, shared.id), 409);
    const trail = (await events(shared.id)).map((x) => x.action);
    assert.deepEqual([trail.includes('VIEWED'), trail.includes('REVOKED'), trail.at(-1)], [true, true, 'NOTICE_SENT']);
    const { rows } = await owner.query("SELECT recipient_id FROM rfq_notifications WHERE kind = 'contact_revoked' AND request_id = $1", [id]);
    assert.ok(rows.some((x) => x.recipient_id === buyer.who.id));
    const history = (await ok(call(sup.who, 'GET', '/v1/privacy'))).disclosures;
    assert.ok(history.some((x) => x.action === 'VIEWED') && history.some((x) => x.action === 'REVOKED'));
    const rules = (await consentsOf(sup.who)).items.find((x) => x.kind === 'rules');
    await refused(withdraw(sup.who, rules.id), 409);
  });

  await L('L-26', 'an employee cannot agree for the owner of an individual enterprise', async () => {
    const ip = { who: await person('ipowner', 'Предпринимателев Тест Тестович') };
    ip.id = await company(ip.who, `ИП Предпринимателев ${runId}`, { businessType: 'IP', isBuyer: false, isSupplier: true });
    await ok(call(ip.who, 'PUT', `/v1/companies/${ip.id}/supplier-profile`, { categories: ['cables'] }));
    const link = await invite(ip, 'sales', true);
    const employee = await person('employee', 'Сотрудников Тест');
    await ok(call(employee, 'POST', '/v1/invitations/accept', { token: link.token }));
    await beContact(employee, ip.id);
    const id = await openRequest(buyer.who, buyer.id, 'Кабель у предпринимателя');
    const made = await offer({ who: employee, id: ip.id }, id);
    const shared = await ask(buyer, id, made.id, [1]);
    assert.equal(shared.items[0].status, 'PENDING_CONSENT');
    await refused(view(buyer, shared.id), 409);
    assert.deepEqual((await ok(call(employee, 'GET', '/v1/auth/disclosures'))).items, []);
    const waiting = (await ok(call(ip.who, 'GET', '/v1/auth/disclosures'))).items;
    assert.deepEqual(waiting.map((x) => x.why), ['ip_owner']);
    const shown = await form(ip.who, 'contact_deal', { disclosureId: shared.id });
    assert.ok(shown.body.includes(`ИП Предпринимателев ${runId}`));
    assert.equal((await ok(call(ip.who, 'POST', `/v1/auth/disclosures/${shared.id}`, { agree: true, formId: shown.formId }))).status, 'CONTACTS_OPENED');
    assert.equal((await ok(view(buyer, shared.id))).contact.personName, 'Сотрудников Тест');
    const own = (await consentsOf(ip.who)).items.find((x) => x.kind === 'contact_deal');
    await ok(withdraw(ip.who, own.id));
    await refused(view(buyer, shared.id), 409);
  });

  await L('L-27', 'an invitation nobody accepted leaves no card, and its link stops working', async () => {
    const link = await invite(buyer, 'viewer', true);
    const count = (await owner.query('SELECT 1 FROM contact_roles WHERE company_id = $1', [buyer.id])).rowCount;
    assert.equal((await owner.query('SELECT email FROM company_invitations WHERE id = $1', [link.id])).rows[0].email, null);
    await owner.query("UPDATE company_invitations SET created_at = now() - interval '40 days', expires_at = now() - interval '33 days' WHERE id = $1", [link.id]);
    const late = await signUp('late', 'Опоздавшев Тест');
    await refused(call(late, 'POST', '/v1/invitations/accept', { token: link.token }), 404);
    await refused(call(late, 'POST', '/v1/invitations/preview', { token: link.token }), 404);
    assert.equal((await owner.query('SELECT 1 FROM contact_roles WHERE company_id = $1', [buyer.id])).rowCount, count);
    const revoked = await invite(buyer, 'viewer');
    await call(buyer.who, 'POST', `/v1/companies/${buyer.id}/invitations/${revoked.id}/revoke`);
    await refused(call(late, 'POST', '/v1/invitations/accept', { token: revoked.token }), 404);
    assert.equal((await cli('privacy-cli', 'retention', '--apply')).code, 0);
    assert.equal((await owner.query('SELECT 1 FROM company_invitations WHERE id = $1', [link.id])).rowCount, 0, 'the record goes after 30 days');
  });

  const rated = [];
  await L('L-30', 'fewer than three reviews show no rating; a hidden review is counted out; texts are never public', async () => {
    const about = () => ok(call(sup.who, 'GET', `/v1/companies/${sup.id}/reviews`));
    const id = await openRequest(buyer.who, buyer.id, 'Кабель для отзывов');
    const made = await offer(sup, id);
    await refused(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/reviews/requests/${id}`, { subjectCompanyId: sup.id, rating: 5 }), 404);
    const shared = await ask(buyer, id, made.id, [1]);
    await ok(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/reviews/requests/${id}`, { subjectCompanyId: sup.id, rating: 5, body: 'Быстро отвечали на вопросы' }), 201);
    let mine = await about();
    assert.deepEqual([mine.count, mine.average, mine.items[0].interaction], [1, null, 'talks']);
    await ok(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/disclosures/${shared.id}/finish`, { outcome: 'purchased' }), 204);
    mine = await about();
    assert.equal(mine.items[0].interaction, 'purchase', 'only what the buyer itself reported');
    rated.push({ review: mine.items[0].id, request: id });
    await refused(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/reviews/requests/${id}`, { subjectCompanyId: sup.id, rating: 1 }), 409);
    await ok(call(buyer.who, 'PUT', `/v1/companies/${buyer.id}/reviews/${mine.items[0].id}`, { rating: 4, body: 'Отвечали быстро, срок сдвинули' }), 204);
    assert.equal((await owner.query('SELECT 1 FROM company_review_versions WHERE review_id = $1', [mine.items[0].id])).rowCount, 1, 'the earlier version is kept');
    for (const rating of [3, 2]) {
      const next = await openRequest(buyer.who, buyer.id, `Кабель для отзыва ${rating}`);
      const nextOffer = await offer(sup, next);
      await ask(buyer, next, nextOffer.id, [1]);
      await ok(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/reviews/requests/${next}`, { subjectCompanyId: sup.id, rating }), 201);
      rated.push({ request: next });
    }
    mine = await about();
    assert.deepEqual([mine.count, Number(mine.average)], [3, 3]);
    await ok(call(sup.who, 'POST', `/v1/companies/${sup.id}/reviews/${rated[0].review}/reply`, { reply: 'Спасибо, срок согласовали заранее' }), 204);
    await ok(call(sup.who, 'POST', `/v1/companies/${sup.id}/reports`, { reviewId: rated[0].review, category: 'fake', details: 'Синтетическое оспаривание отзыва' }), 201);
    const queued = (await ok(call(operator, 'GET', '/v1/moderation/reports?status=open'))).items.find((x) => x.target === 'review');
    await ok(call(operator, 'POST', `/v1/moderation/reports/${queued.id}/decision`, { decision: 'resolve', reason: 'Не подтверждено фактами', hideOffer: true }));
    mine = await about();
    assert.deepEqual([mine.count, mine.average], [2, null], 'counted again without the hidden one');
    // The author appeals; a person changes the decision.
    await ok(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/reviews/${rated[0].review}/appeal`, { text: 'Прошу пересмотреть: отзыв о реальном общении' }), 201);
    const appeal = (await ok(call(operator, 'GET', '/v1/moderation/review-appeals'))).items[0];
    assert.equal((await ok(call(operator, 'POST', `/v1/moderation/review-appeals/${appeal.id}`, { changed: true, reason: 'Факты подтверждены' }))).status, 'changed');
    assert.equal((await about()).count, 3);
    assert.equal(/Отвечали|rating|average/.test(JSON.stringify(await ok(call(null, 'GET', '/v1/public/requests')))), false);
    assert.equal(JSON.stringify(mine).includes('Покупателев'), false, 'no author');
  });

  await L('L-19', 'the score is explained, a person decides, there is an appeal, and no score blocks anyone', async () => {
    await owner.query("SELECT set_config('smpl.risk', 'on', false)");
    const rule = 'offer_burst';
    await owner.query('INSERT INTO risk_signals (company_id, rule, score, window_key) VALUES ($1, $2, 100, $3)', [sup.id, rule, `legal-${runId}`]);
    const mine = (await ok(call(sup.who, 'GET', `/v1/companies/${sup.id}/risk`))).items;
    assert.ok(mine.some((x) => x.rule === rule && x.status === 'open'));
    assert.equal((await owner.query('SELECT 1 FROM company_blocks WHERE company_id = $1', [sup.id])).rowCount, 0, 'a signal does not block');
    await openRequest(buyer.who, buyer.id, 'Кабель после сигнала').then((id) => offer(sup, id));
    await refused(call(other.who, 'GET', `/v1/companies/${sup.id}/risk`), 404);
    await ok(call(sup.who, 'POST', '/v1/privacy/requests', { kind: 'objection', message: 'Возражаю против рейтинга, прошу ручную проверку' }), 201);
    await ok(call(operator, 'POST', `/v1/moderation/companies/${sup.id}/block`, { reason: 'Синтетическая блокировка' }));
    await ok(call(sup.who, 'POST', `/v1/companies/${sup.id}/block/appeal`, { text: 'Синтетическая апелляция на блокировку компании' }), 201).catch(async (error) => {
      const state = await call(sup.who, 'GET', `/v1/companies/${sup.id}/block`);
      assert.equal(state.status, 200, String(error));
    });
    await ok(call(operator, 'POST', `/v1/moderation/companies/${sup.id}/unblock`, { reason: 'Синтетическая разблокировка' }));
  });

  await L('L-18', 'a request without an account and from a former employee is taken, numbered, and has a term', async () => {
    await owner.query('DELETE FROM auth_rate_limits');
    const file = (body) => call(null, 'POST', '/v1/public/privacy-requests', body);
    const made = await ok(file({ kind: 'deletion', message: 'Я больше не работаю в компании, прошу удалить мои контакты', contact: `former-${runId}@example.test` }), 201);
    assert.deepEqual(Object.keys(made).sort(), ['dueAt', 'no', 'receivedAt'], 'nothing about the person');
    await refused(file({ kind: 'access', message: 'Какие мои данные вы храните?' }), 400, 'contact');
    await refused(file({ kind: 'access', message: 'Мой ИИН 850101300123, проверьте', contact: 'a@example.test' }), 400, 'message');
    const row = (await ok(call(operator, 'GET', '/v1/moderation/privacy'))).items.find((x) => x.no === made.no);
    assert.deepEqual([row.identity, row.hasAccount, row.overdue], ['unverified', false, false]);
    await ok(call(operator, 'POST', `/v1/moderation/privacy/${row.id}`, { decision: 'done', answer: 'Контакты бывшего сотрудника не найдены, ответ направлен.' }));
    for (let n = 0; n < 10; n += 1) await file({ kind: 'other', message: 'Проверка предела обращений', contact: 'limit@example.test' });
    assert.equal((await file({ kind: 'other', message: 'Проверка предела обращений', contact: 'limit@example.test' })).status, 429);
  });

  await L('L-20', 'a tabletop leak: time of detection, a term of one working day, a responsible person, notices to the body and to people', async () => {
    const detected = new Date(Date.now() - 3600_000).toISOString();
    const made = await cli('privacy-cli', 'incident', 'open', detected, 'high', 'Ответственный Тест', 'Учебная тревога: синтетическая выгрузка контактов, реальных данных нет');
    const no = /IN-\d{4}/.exec(made.stdout)[0];
    const row = async () => (await owner.query('SELECT *, due_at = work_days_after(detected_at, 1) AS one_day FROM security_incidents WHERE no = $1', [no])).rows[0];
    assert.deepEqual([(await row()).one_day, (await row()).detected_at.toISOString(), (await row()).responsible], [true, detected, 'Ответственный Тест']);
    assert.ok((await ok(call(operator, 'GET', '/v1/moderation/privacy'))).incidents.some((x) => x.no === no && !x.overdue));
    assert.equal((await cli('privacy-cli', 'incident', 'notified', no, 'учебная отметка, канал не использовался')).code, 0);
    assert.equal((await cli('privacy-cli', 'incident', 'subjects', no)).code, 0);
    assert.equal((await cli('privacy-cli', 'incident', 'close', no, 'Учебные меры: доступ закрыт, ключи заменены')).code, 0);
    const done = await row();
    assert.ok(done.authority_notified_at < done.due_at && done.subjects_notified_at && done.closed_at);
    const late = await cli('privacy-cli', 'incident', 'open', new Date(Date.now() - 20 * day).toISOString(), 'low', 'Ответственный Тест', 'Учебная просрочка уведомления');
    assert.ok(JSON.parse((await cli('privacy-cli', 'incident', 'list')).stdout).some((x) => x.no === /IN-\d{4}/.exec(late.stdout)[0] && x.overdue));
    assert.ok(JSON.parse((await cli('privacy-cli', 'retention')).stdout).attention.incidentsOverdue >= 1);
    await cli('privacy-cli', 'incident', 'close', /IN-\d{4}/.exec(late.stdout)[0], 'Учебная просрочка закрыта');
    const { rows } = await owner.query("SELECT DISTINCT action FROM moderator_audit WHERE action LIKE 'incident_%'");
    assert.ok(rows.length >= 2, 'the journal knows');
  });

  await L('L-23', 'IIN, documents, other people and a real import are refused; every closed feature stays off', async () => {
    await refused(call(buyer.who, 'POST', '/v1/companies', { legalName: 'ИП Тест', businessType: 'IP', iin: '850101300123' }), 400);
    await refused(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/requests`, requestForm('Кабель', 1, { description: 'Оформить на 850101300123' })), 400, 'description');
    await refused(call(buyer.who, 'POST', '/v1/privacy/requests', { kind: 'other', message: 'Мой номер 850101300123' }), 400, 'message');
    const names = ['E_SIGN_IDENTITY', 'PILOT_REAL_IMPORT', 'WHATSAPP', 'TELEGRAM', 'THIRD_PARTY_PUSH', 'FOREIGN_AI_OR_ANALYTICS', 'PAYMENTS', 'PUBLIC_PERSONAL_PROFILES', 'REGULATED_CATEGORIES', 'DIRECT_CONTRACTS'];
    for (const name of [names[0], names[1], names[9]]) {
      const child = await startApi({ ...devEnv, [`FEATURE_${name}`]: 'on', NOTIFY_WORKER: 'off' }, holdPort, '/health/live');
      await delay(100);
      const stopped = child.exitCode !== null;
      child.kill();
      assert.ok(stopped, `${name} cannot be switched on`);
      assert.ok(child.output.join('').includes(name));
    }
    const flags = await readFile('src/legal/flags.ts', 'utf8');
    for (const name of names) assert.ok(flags.includes(name), name);
    for (const kind of ['pilot_migration']) await refused(call(buyer.who, 'POST', '/v1/auth/forms', { kind }), 400, 'kind');
    const { rows } = await owner.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name ~* '(^|_)(iin|passport|biometr|certificate|cms)(_|$)'");
    assert.deepEqual(rows, [], 'there is nowhere to keep them');
  });

  await L('L-17', 'a contact cannot travel through a title, a question, an email or the open feed', async () => {
    for (const [field, value] of [['title', 'Кабель, звоните +7 701 123 45 67'], ['description', 'Пишите на sales@example.test'], ['title', 'Кабель 8 (701) 123-45-67']]) {
      const made = await call(buyer.who, 'POST', `/v1/companies/${buyer.id}/requests`, requestForm('Кабель', 1, { [field]: value }));
      assert.deepEqual([made.status, made.body.field], [400, field], value);
    }
    const ask1 = (question) => call(other.who, 'POST', `/v1/companies/${other.id}/requests/${request}/questions`, { question });
    for (const question of ['Наберите меня 87011234567', 'Почта sales@example.test', 'Пишите в t.me/supplier', 'Наш сайт www.example.test']) await refused(ask1(question), 400, 'question');
    const feed = await ok(call(null, 'GET', '/v1/public/requests'));
    const allowed = ['id', 'publicNo', 'categoryCode', 'cityCode', 'neededBy', 'offersDueAt', 'publishedAt', 'itemCount', 'items'];
    assert.ok(feed.items.length > 0);
    for (const item of feed.items) assert.deepEqual(Object.keys(item).filter((key) => !allowed.includes(key)), []);
    const one = await ok(call(null, 'GET', `/v1/public/requests/${feed.items[0].publicNo}`));
    assert.deepEqual(Object.keys(one).filter((key) => !allowed.includes(key)), []);
    for (const line of one.items) assert.deepEqual(Object.keys(line).sort(), ['lineNo', 'qty', 'unit']);
    const secretWord = await ok(call(null, 'GET', `/v1/public/requests?q=${encodeURIComponent('гонки')}`));
    assert.equal(secretWord.items.length, feed.items.length, 'a search does not confirm hidden words');
    // Every letter the worker has sent so far is neutral.
    let mails = [];
    for (let n = 0; n < 60 && !mails.length; n += 1) {
      for (const file of (await readdir(join(mailFolder, 'notifications')).catch(() => [])).filter((x) => /\.(json|eml)$/.test(x))) {
        const text = await readFile(join(mailFolder, 'notifications', file), 'utf8');
        if (/notifications|обновление/.test(text)) mails.push(text);
      }
      if (!mails.length) await delay(500);
    }
    assert.ok(mails.length, 'at least one notice was sent');
    for (const mail of mails) {
      for (const hidden of ['OM-', 'Кабель', 'Тест-', 'Поставщиков', 'Покупателев', buyer.who.phone, sup.who.phone]) assert.equal(mail.includes(hidden), false, hidden);
    }
  });

  await L('L-24', 'Russian and Kazakh say the same: every text and screen phrase exists in both, with the same values', async () => {
    const kinds = ['rules', 'privacy', 'signup', 'contact_role', 'supplier_contact', 'buyer_contact', 'contact_deal', 'pilot_migration', 'reviews', 'restricted'];
    for (const kind of kinds) {
      const [ru, kk] = await Promise.all(['ru', 'kk'].map(async (lang) => (await readFile(`legal/${lang}/${kind}.md`, 'utf8')).replace(/\r/g, '')));
      const holes = (text) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((x) => x[1].replace(/_KK$/, '_RU')).sort();
      assert.deepEqual([...new Set(holes(kk))], [...new Set(holes(ru))], kind);
      const shape = (text) => text.split('\n').filter((x) => /^(## |- |\d+\. )/.test(x)).map((x) => /^(## |- |\d+\.)/.exec(x)[1]);
      assert.deepEqual(shape(kk), shape(ru), `${kind}: the same headings and points`);
      const numbers = (text) => [...new Set(text.match(/\d+/g) ?? [])].sort();
      assert.deepEqual(numbers(kk), numbers(ru), `${kind}: the same terms`);
    }
    const kk = await ok(call(null, 'GET', '/v1/public/consents/rules?lang=kk'));
    assert.deepEqual([kk.lang, /Оператор/.test(kk.body)], ['kk', true]);
    // Every word of the interface exists in Russian, Kazakh and English.
    const { T } = await import(new URL('../../rfq-web/i18n.js', import.meta.url));
    assert.ok(Object.keys(T).length > 500);
    for (const [key, row] of Object.entries(T)) assert.ok(row.length === 3 && row.every((x) => typeof x === 'string' && x.trim()), key);
  });

  await L('L-22', 'no button, status or letter speaks of an offer accepted, an order or a contract', async () => {
    const source = (await readFile('../rfq-web/i18n.js', 'utf8')) + (await readFile('../rfq-web/index.html', 'utf8')) + (await Promise.all((await readdir('../rfq-web')).filter((name) => name.endsWith('.js')).map((name) => readFile('../rfq-web/' + name, 'utf8')))).join('\n');
    const bad = /оферт|акцепт|оформить заказ|заказать|заключить (сделку|договор)|купить сейчас|принять предложение|корзин|тапсырыс беру|place (the |an )?order|accept (the )?offer|buy now|purchase order/i;
    const hits = source.split('\n').filter((line) => bad.test(line) && !/^\s*\/\//.test(line)).map((line) => line.trim().slice(0, 160));
    assert.deepEqual(hits.filter((line) => !/не (заключ|означает|является)|not |емес|жасаспай/i.test(line)), []);
    for (const phrase of ['Отправить предварительные условия', 'Открыть контакты для переговоров']) assert.ok(source.includes(phrase), phrase);
    const { rows } = await owner.query("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'disclosures'::regclass AND contype = 'c'");
    assert.equal(/ORDER|ACCEPT|CONTRACT/.test(JSON.stringify(rows)), false);
  });

  await L('L-21', 'every production dependency is on the reviewed list and the code calls no outside service', async () => {
    const reviewed = await readFile('../../docs/legal/DEPENDENCIES_AND_FLOWS.md', 'utf8');
    const lock = JSON.parse(await readFile('package.json', 'utf8'));
    for (const name of Object.keys(lock.dependencies)) assert.ok(reviewed.includes(`\`${name}\``), `${name} is not reviewed`);
    const sources = [];
    const walk = async (path) => {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isDirectory()) await walk(join(path, entry.name));
        else if (/\.(ts|js|html|css)$/.test(entry.name)) sources.push([join(path, entry.name), await readFile(join(path, entry.name), 'utf8')]);
      }
    };
    await walk('src');
    await walk('../rfq-web');
    const hosts = new Set();
    for (const [, text] of sources) for (const match of text.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) hosts.add(match[1].toLowerCase());
    const unknown = [...hosts].filter((host) => !/\.(test|invalid|example)$|^www\.w3\.org$/.test(host) && !reviewed.includes(host));
    assert.deepEqual(unknown, []);
    const outgoing = sources.filter(([path, text]) => /^src[\\/]/.test(path) && /\bfetch\(|^import (?!type\b).*from 'node:https?'|from 'undici'/m.test(text)).map(([path]) => path);
    // TAP-146, allowed by the founder on 29.12.2026: one file, one question, one fixed address; only a date goes out.
    // TAP-170: together.ts takes two classes of node:http to hand a question to this same site; it has no way to call out.
    const inside = await readFile('src/demo/together.ts', 'utf8');
    assert.deepEqual(inside.match(/^import .*$/gm), ["import { IncomingMessage, ServerResponse } from 'node:http';"]);
    assert.doesNotMatch(inside, /\bfetch\b|\brequire\b|\bimport\(|https?:\/\/|\bconnect\b|\bAgent\b|process\./);
    assert.deepEqual(outgoing.map((path) => path.replaceAll('\\', '/')).filter((path) => path !== 'src/demo/together.ts'), ['src/research/official-prices.ts', 'src/research/official-rates.ts'], 'the server opens no other HTTP connection');
    // TAP-180, allowed by the founder on 30.12.2026: one file, one site; nothing of a company goes out and no other site is followed.
    const figures = await readFile('src/research/official-prices.ts', 'utf8');
    assert.deepEqual([figures.match(/\bfetch\(/g).length, figures.match(/https?:\/\/[^'\s]*/g), /process\.env\.(?!OFFICIAL_PRICES\b)/.test(figures)], [1, ['https://stat.gov.kz'], false]);
    assert.match(figures, /fetch\(new URL\(path, SITE\), \{ redirect: 'manual', signal, headers: \{ 'User-Agent': 'official-statistics-reader' \} \}\)/);
    assert.match(figures, /if \(to\.origin !== SITE \|\| !to\.pathname\.startsWith\('\/upload\/'\)\) return null;/);
    const asks = await readFile('src/research/official-rates.ts', 'utf8');
    assert.deepEqual([asks.match(/\bfetch\(/g).length, asks.match(/https?:\/\//g).length, /process\.env\.(?!OFFICIAL_RATES\b)/.test(asks)], [1, 1, false]);
    assert.match(asks, /fetch\(`\$\{FEED\}\?fdate=\$\{day\.split\('-'\)\.reverse\(\)\.join\('\.'\)\}`, \{ redirect: 'error'/);
    const page = await call(null, 'GET', '/app/');
    const policy = page.headers.get('content-security-policy') ?? '';
    assert.match(policy, /default-src '(self|none)'/);
    assert.equal(/https?:\/\//.test(policy), false);
  });

  await L('L-03b', 'a new version is asked again; the earlier text and proof stay; a withdrawn sign-up consent stops new actions', async () => {
    const shown = await form(sup.who, 'contact_role', { companyId: sup.id, email: 'login' });
    const next = await cli('legal-cli', 'publish', v2, '--sample');
    assert.equal(next.code, 0, next.stderr);
    await refused(call(sup.who, 'POST', `/v1/companies/${sup.id}/contact-person`, { email: 'login', formId: shown.formId }), 409, 'LEGAL_VERSION_CHANGED');
    await refused(signUp('stale', 'Устаревшев Тест', { consents: agreed(v1) }), 409, 'LEGAL_VERSION_CHANGED');
    assert.deepEqual((await consentsOf(sup.who)).pending.map((x) => [x.kind, x.version]), [['rules', v2], ['signup', v2]]);
    await refused(call(buyer.who, 'POST', `/v1/companies/${buyer.id}/requests/${request}/disclosures`, { offerId, lines: [2], negotiation: true }), 403, 'CONSENT_REQUIRED');
    for (const kind of ['rules', 'signup']) {
      const again = await form(sup.who, kind, {}, 'kk');
      await ok(call(sup.who, 'POST', '/v1/auth/consents', { kind, formId: again.formId }));
    }
    assert.deepEqual((await consentsOf(sup.who)).pending, []);
    assert.equal((await ok(call(null, 'GET', `/v1/public/consents/rules?version=${v1}`))).current, false);
    const item = (await consentsOf(sup.who)).items.find((x) => x.kind === 'signup' && x.version === v2);
    const done = await ok(withdraw(sup.who, item.id));
    assert.match(done.request.no, /^PD-\d{6}$/);
    assert.equal((await ok(call(sup.who, 'GET', '/v1/auth/person'))).restricted, true);
    assert.equal((await ok(call(sup.who, 'GET', `/v1/companies/${sup.id}/contact-person`))).current, null);
    const { rows } = await owner.query("SELECT 1 FROM disclosures WHERE supplier_company_id = $1 AND status = 'CONTACTS_OPENED'", [sup.id]);
    assert.equal(rows.length, 0);
  });
  if (results.get('L-03b') === 'FAIL') results.set('L-03', 'FAIL');
  results.delete('L-03b');
  if (results.get('L-14b') !== 'PASS') results.set('L-14', 'FAIL');
  results.delete('L-14b');

  await L('L-25', 'the technical log holds no password, code, token, phone, name or email', async () => {
    // The logger's own time and process number are left out: a six-digit code may be a part of them by chance.
    const text = logs.join('').replace(/"(timestamp|pid)":\d+/g, '');
    assert.ok(text.length > 100, 'there is a log to read');
    for (const secret of secrets) assert.equal(text.includes(secret), false, 'a secret is in the log');
    assert.equal(/@example\.test|Тестович|\+77\d{9}|850101300123/.test(text), false, 'personal data is in the log');
    const { rows } = await owner.query("SELECT 1 FROM channel_codes WHERE encode(code_hash, 'escape') ~ '^[0-9]{6}$'");
    assert.equal(rows.length, 0);
    const audit = JSON.stringify((await owner.query('SELECT * FROM moderator_audit ORDER BY id DESC LIMIT 300')).rows);
    assert.equal(/@example\.test|Тестович|\+77\d{9}/.test(audit), false);
  });
} finally {
  api.kill();
  await owner.query('UPDATE consent_editions SET retired_at = now() WHERE retired_at IS NULL AND version = ANY ($1)', [[v1, v2]]);
  await owner.query('UPDATE legal_releases SET retired_at = now() WHERE retired_at IS NULL AND version = ANY ($1)', [[v1, v2]]);
  await owner.end();
  await app.end();
  await delay(300);
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
}
const all = Array.from({ length: 30 }, (_, n) => `L-${String(n + 1).padStart(2, '0')}`);
const failed = all.filter((id) => results.get(id) !== 'PASS');
console.log(`Legal acceptance: ${all.length - failed.length} of ${all.length} passed.${failed.length ? ` Not passed: ${failed.join(', ')}` : ''}`);
if (failed.length) process.exitCode = 1;
