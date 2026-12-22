// M4-M6 (ADR-0003): roles in a company, invitations, the BIN, the role check on RFQ actions, risk signals and appeals.
// Synthetic data only; local database only. Starts the built API itself.
// Needs MIGRATION_DATABASE_URL (owner role), DATABASE_URL (smpl_app) and MODERATOR_MFA_KEY.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_ROLES_TEST_PORT ?? 3026);
const origin = `http://127.0.0.1:${port}`;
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
  const email = `roles-${label}-${runId}@example.test`;
  const { rows: [{ id }] } = await owner.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [email]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  return { id, hash, email, cookie: `smpl_session=${token}` };
}

async function moderator(label) {
  const who = await user(label);
  await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [who.id]);
  await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [who.id]);
  await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [who.hash, who.id]);
  return who;
}

async function call(who, method, path, body) {
  if (body === undefined && method !== 'GET' && method !== 'DELETE') body = {};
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

// A synthetic BIN with a valid check digit (the public algorithm: weights 1..11, then 3..11,1,2 when the rest is 10).
function syntheticBin() {
  for (;;) {
    const digits = Array.from({ length: 11 }, () => randomInt(10));
    let rest = digits.reduce((sum, d, i) => sum + d * (i + 1), 0) % 11;
    if (rest === 10) rest = digits.reduce((sum, d, i) => sum + d * (((i + 2) % 11) + 1), 0) % 11;
    if (rest !== 10) return digits.join('') + rest;
  }
}

const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const requestForm = () => ({
  title: 'Кабель для склада', categoryCode: 'cables', neededBy: aktobeDate(14),
  offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '100', unit: 'm' }],
});
const offerForm = () => ({
  deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true,
  validUntil: new Date(Date.now() + 10 * day).toISOString(), items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '1000' }],
});
const contact = { personName: 'Тестовый менеджер', phone: '+7 700 000 00 02', email: 'manager@example.test' };

await owner.connect();
await app.connect();
const api = await startApi();
try {
  await owner.query('DELETE FROM auth_rate_limits');
  const op = await moderator('operator');
  const boss = await user('owner');
  const team = await company(boss, 'Команда', { isBuyer: true, isSupplier: true });
  await approve(team);
  assert.equal((await call(boss, 'PUT', `/v1/companies/${team}/supplier-profile`, { categories: ['cables'] })).status, 200);
  assert.equal((await call(boss, 'PUT', `/v1/companies/${team}/contact`, contact)).status, 200);
  const people = { admin: await user('admin'), procurement: await user('procurement'), sales: await user('sales'), viewer: await user('viewer') };
  const stranger = await user('stranger');
  const tokens = {};

  await check('the owner invites; the link works once and only for the invited address', async () => {
    for (const role of ['admin', 'procurement', 'sales', 'viewer']) {
      const made = await call(boss, 'POST', `/v1/companies/${team}/invitations`, { email: people[role].email.toUpperCase(), role });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.match(made.body.token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(made.body.email, people[role].email);
      tokens[role] = made.body.token;
    }
    const { rows: [row] } = await owner.query('SELECT token_hash FROM company_invitations WHERE email = $1', [people.viewer.email]);
    assert.ok(!row.token_hash.toString('utf8').includes(tokens.viewer), 'only a hash is stored');
    assert.equal((await call(stranger, 'POST', '/v1/invitations/preview', { token: tokens.viewer })).status, 404);
    assert.equal((await call(stranger, 'POST', '/v1/invitations/accept', { token: tokens.viewer })).status, 404);
    const preview = await call(people.viewer, 'POST', '/v1/invitations/preview', { token: tokens.viewer });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.role, 'viewer');
    for (const role of ['admin', 'procurement', 'sales', 'viewer']) {
      const accepted = await call(people[role], 'POST', '/v1/invitations/accept', { token: tokens[role] });
      assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
      assert.equal(accepted.body.companyId, team);
    }
    assert.equal((await call(people.viewer, 'POST', '/v1/invitations/accept', { token: tokens.viewer })).status, 404);
    assert.equal((await call(people.viewer, 'POST', '/v1/invitations/accept', { token: 'short' })).status, 400);
    const list = await call(people.viewer, 'GET', `/v1/companies/${team}/members`);
    assert.equal(list.status, 200);
    assert.equal(list.body.myRole, 'viewer');
    assert.equal(list.body.members.length, 5);
    assert.deepEqual(list.body.invitations, [], 'a viewer does not see invitations');
    assert.equal((await call(stranger, 'GET', `/v1/companies/${team}/members`)).status, 404);
  });

  await check('who may invite and change roles: owner all, admin below admin, others nobody', async () => {
    assert.equal((await call(people.admin, 'POST', `/v1/companies/${team}/invitations`, { email: `x-${runId}@example.test`, role: 'admin' })).status, 403);
    const byAdmin = await call(people.admin, 'POST', `/v1/companies/${team}/invitations`, { email: `x-${runId}@example.test`, role: 'sales' });
    assert.equal(byAdmin.status, 201);
    for (const role of ['procurement', 'sales', 'viewer']) {
      assert.equal((await call(people[role], 'POST', `/v1/companies/${team}/invitations`, { email: `y-${runId}@example.test`, role: 'viewer' })).status, 403);
    }
    assert.equal((await call(boss, 'POST', `/v1/companies/${team}/invitations`, { email: people.sales.email, role: 'viewer' })).status, 409, 'already a member');
    assert.equal((await call(boss, 'POST', `/v1/companies/${team}/invitations`, { email: 'bad', role: 'viewer' })).status, 400);
    assert.equal((await call(boss, 'POST', `/v1/companies/${team}/invitations`, { email: `z-${runId}@example.test`, role: 'owner' })).status, 400);
    assert.equal((await call(boss, 'POST', `/v1/companies/${team}/invitations/${byAdmin.body.id}/revoke`)).status, 204);
    assert.equal((await call(boss, 'POST', `/v1/companies/${team}/invitations/${byAdmin.body.id}/revoke`)).status, 404);
    assert.equal((await call(people.admin, 'PUT', `/v1/companies/${team}/members/${boss.id}`, { role: 'viewer' })).status, 403, 'nobody demotes the owner');
    assert.equal((await call(people.admin, 'PUT', `/v1/companies/${team}/members/${people.viewer.id}`, { role: 'admin' })).status, 403);
    assert.equal((await call(people.sales, 'PUT', `/v1/companies/${team}/members/${people.viewer.id}`, { role: 'sales' })).status, 403);
    const changed = await call(people.admin, 'PUT', `/v1/companies/${team}/members/${people.viewer.id}`, { role: 'procurement' });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.members.find((m) => m.userId === people.viewer.id).role, 'procurement');
    assert.equal((await call(boss, 'PUT', `/v1/companies/${team}/members/${people.viewer.id}`, { role: 'viewer' })).status, 200);
    assert.equal((await call(people.admin, 'DELETE', `/v1/companies/${team}/members/${boss.id}`)).status, 403);
    assert.equal((await call(boss, 'DELETE', `/v1/companies/${team}/members/${boss.id}`)).status, 403, 'the owner cannot leave');
  });

  const seller = await user('other-buyer');
  const other = await company(seller, 'Покупатель');
  await approve(other);
  assert.equal((await call(seller, 'PUT', `/v1/companies/${other}/contact`, contact)).status, 200);
  const made = await call(seller, 'POST', `/v1/companies/${other}/requests`, requestForm());
  const foreignRequest = (await call(seller, 'POST', `/v1/companies/${other}/requests/${made.body.id}/publish`)).body.id;
  assert.ok(foreignRequest);

  await check('M5: every RFQ action checks the role in the company', async () => {
    const requests = `/v1/companies/${team}/requests`;
    for (const role of ['viewer', 'sales']) {
      assert.equal((await call(people[role], 'POST', requests, requestForm())).status, 403, role + ' cannot create a request');
    }
    const mine = await call(people.procurement, 'POST', requests, requestForm());
    assert.equal(mine.status, 201, JSON.stringify(mine.body));
    assert.equal((await call(people.viewer, 'GET', requests)).status, 200);
    assert.equal((await call(people.viewer, 'GET', `${requests}/${mine.body.id}`)).status, 200);
    assert.equal((await call(people.viewer, 'POST', `${requests}/${mine.body.id}/publish`)).status, 403);
    assert.equal((await call(people.sales, 'POST', `${requests}/${mine.body.id}/cancel`)).status, 403);
    assert.equal((await call(people.admin, 'POST', `${requests}/${mine.body.id}/publish`)).status, 200);
    const feed = `/v1/companies/${team}/feed/${foreignRequest}`;
    assert.equal((await call(people.viewer, 'GET', feed)).status, 200);
    for (const role of ['viewer', 'procurement']) {
      assert.equal((await call(people[role], 'PUT', `${feed}/offer`, offerForm())).status, 403, role + ' cannot offer');
    }
    const offered = await call(people.sales, 'PUT', `${feed}/offer`, offerForm());
    assert.ok([200, 201].includes(offered.status), JSON.stringify(offered.body));
    assert.equal((await call(people.viewer, 'POST', `${feed}/offer/withdraw`)).status, 403);
    assert.equal((await call(people.viewer, 'GET', `/v1/companies/${team}/offers`)).status, 200);
    assert.equal((await call(people.viewer, 'POST', `/v1/companies/${team}/reports`,
      { requestId: foreignRequest, category: 'spam', details: 'Проверка роли наблюдателя' })).status, 403);
    assert.equal((await call(people.admin, 'PUT', `/v1/companies/${team}/contact`, contact)).status, 403, 'the contact stays with the owner');
    assert.equal((await call(stranger, 'GET', requests)).status, 404);
  });

  await check('P1 (071): "procurement and sales" is given by invitation and in the team, buys and sells, does not manage the team', async () => {
    const both = await user('both');
    const invited = await call(people.admin, 'POST', `/v1/companies/${team}/invitations`, { email: both.email, role: 'member' });
    assert.equal(invited.status, 201, JSON.stringify(invited.body));
    assert.equal((await call(both, 'POST', '/v1/invitations/accept', { token: invited.body.token })).status, 200);
    assert.equal((await call(both, 'POST', `/v1/companies/${team}/requests`, requestForm())).status, 201);
    assert.equal((await call(both, 'PUT', `/v1/companies/${team}/feed/${foreignRequest}/offer`, offerForm())).status, 200);
    assert.equal((await call(both, 'POST', `/v1/companies/${team}/invitations`, { email: `w-${runId}@example.test`, role: 'viewer' })).status, 403);
    assert.equal((await call(both, 'PUT', `/v1/companies/${team}/contact`, contact)).status, 403);
    assert.equal((await call(boss, 'PUT', `/v1/companies/${team}/members/${both.id}`, { role: 'viewer' })).status, 200);
    assert.equal((await call(both, 'POST', `/v1/companies/${team}/requests`, requestForm())).status, 403, 'the new role works at once');
    assert.equal((await call(people.admin, 'PUT', `/v1/companies/${team}/members/${both.id}`, { role: 'member' })).status, 200);
    assert.ok((await call(boss, 'DELETE', `/v1/companies/${team}/members/${both.id}`)).status < 300);
  });

  await check('P1 (071): the supplier profile is edited by the roles that sell, in the API and in the database', async () => {
    const path = `/v1/companies/${team}/supplier-profile`;
    for (const role of ['procurement', 'viewer']) assert.equal((await call(people[role], 'PUT', path, { categories: ['tools'] })).status, 403, role);
    assert.equal((await call(stranger, 'PUT', path, { categories: ['tools'] })).status, 404);
    for (const role of ['admin', 'sales']) {
      const saved = await call(people[role], 'PUT', path, { categories: ['cables'], serviceArea: 'region' });
      assert.deepEqual([saved.status, saved.body.serviceArea], [200, 'region'], role);
    }
    // Row-level security refuses the same write past the API check.
    await app.query('BEGIN');
    await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [people.procurement.id, team]);
    assert.equal((await app.query('UPDATE supplier_profiles SET delivery = true WHERE company_id = $1', [team])).rowCount, 0);
    await assert.rejects(app.query("INSERT INTO supplier_categories (company_id, category_code) VALUES ($1, 'tools')", [team]), /row-level security/);
    await app.query('ROLLBACK');
  });

  await check('P1 (071): notifications follow the side of the deal', async () => {
    const heard = async (request) => (await owner.query('SELECT kind, recipient_id FROM rfq_notifications WHERE request_id = $1 AND company_id = $2', [request, team])).rows;
    const who = (rows, kind) => Object.entries({ boss, ...people }).filter(([, p]) => rows.some((r) => r.kind === kind && r.recipient_id === p.id)).map(([name]) => name).sort();
    const theirs = await call(seller, 'POST', `/v1/companies/${other}/requests`, requestForm());
    assert.equal((await call(seller, 'POST', `/v1/companies/${other}/requests/${theirs.body.id}/publish`)).status, 200);
    assert.deepEqual(who(await heard(theirs.body.id), 'request_matched'), ['admin', 'boss', 'sales', 'viewer']);
    const ours = await call(people.procurement, 'POST', `/v1/companies/${team}/requests`, requestForm());
    assert.equal((await call(people.procurement, 'POST', `/v1/companies/${team}/requests/${ours.body.id}/publish`)).status, 200);
    const rival = await user('rival');
    const rivalCompany = await company(rival, 'Другой поставщик', { isBuyer: false, isSupplier: true });
    assert.equal((await call(rival, 'PUT', `/v1/companies/${rivalCompany}/supplier-profile`, { categories: ['cables'] })).status, 200);
    assert.equal((await call(rival, 'PUT', `/v1/companies/${rivalCompany}/contact`, contact)).status, 200);
    assert.equal((await call(rival, 'PUT', `/v1/companies/${rivalCompany}/feed/${ours.body.id}/offer`, offerForm())).status, 200);
    assert.deepEqual(who(await heard(ours.body.id), 'offer_received'), ['admin', 'boss', 'procurement', 'viewer']);
  });

  await check('the BIN: a valid check digit, one company per BIN, only the owner, nothing for a sole proprietor', async () => {
    const candidate = await company(seller, 'БИН');
    const bin = syntheticBin();
    const wrong = bin.slice(0, 11) + ((Number(bin[11]) + 1) % 10);
    assert.equal((await call(seller, 'PUT', `/v1/companies/${candidate}/identity`, { bin: wrong, authorityBasis: 'director' })).status, 400);
    assert.equal((await call(seller, 'PUT', `/v1/companies/${candidate}/identity`, { bin, authorityBasis: 'boss' })).status, 400);
    const saved = await call(seller, 'PUT', `/v1/companies/${candidate}/identity`, { bin: bin.replace(/(\d{6})/, '$1 '), authorityBasis: 'director' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.bin, bin);
    const twin = await company(seller, 'БИН два');
    assert.equal((await call(seller, 'PUT', `/v1/companies/${twin}/identity`, { bin, authorityBasis: 'director' })).status, 409);
    assert.equal((await call(people.admin, 'PUT', `/v1/companies/${team}/identity`, { bin: syntheticBin(), authorityBasis: 'director' })).status, 403);
    const sole = await company(seller, 'ИП', { businessType: 'IP' });
    assert.equal((await call(seller, 'PUT', `/v1/companies/${sole}/identity`, { bin: syntheticBin(), authorityBasis: 'director' })).status, 400);
    assert.equal((await call(seller, 'PUT', `/v1/companies/${sole}/identity`, { bin: null, authorityBasis: 'director' })).status, 200);
    assert.equal((await call(seller, 'PUT', `/v1/companies/${team}/identity`, { bin, authorityBasis: 'director' })).status, 404);
    assert.equal((await call(seller, 'GET', `/v1/companies/${candidate}/identity`)).body.authorityBasis, 'director');
  });

  let signal;
  await check('M6: a risk signal reaches the moderator queue; nothing is blocked automatically', async () => {
    await owner.query("INSERT INTO security_events (user_id, kind, device) VALUES ($1, 'passkey_clone_suspected', 'Chrome, Windows')", [people.sales.id]);
    assert.equal((await call(boss, 'GET', '/v1/moderation/risk')).status, 403);
    const queue = await call(op, 'GET', '/v1/moderation/risk');
    assert.equal(queue.status, 200, JSON.stringify(queue.body));
    signal = queue.body.items.find((item) => item.company.companyId === team && item.rule === 'passkey_clone');
    assert.ok(signal, 'the signal is in the queue');
    assert.equal(signal.company.blocked, false);
    assert.ok(!JSON.stringify(signal).includes(people.sales.email), 'no personal data in the signal');
    const again = await call(op, 'GET', '/v1/moderation/risk');
    assert.equal(again.body.items.filter((item) => item.company.companyId === team && item.rule === 'passkey_clone').length, 1, 'a rescan adds nothing');
    assert.equal((await call(op, 'POST', `/v1/moderation/risk/${signal.id}/decision`, { decision: 'dismiss', reason: 'Ок', blockCompany: true })).status, 400);
    const decided = await call(op, 'POST', `/v1/moderation/risk/${signal.id}/decision`, { decision: 'confirm', reason: 'Подтверждено проверкой', blockCompany: true });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.companyBlocked, 'blocked');
    assert.equal((await call(op, 'POST', `/v1/moderation/risk/${signal.id}/decision`, { decision: 'dismiss', reason: 'Повтор' })).status, 404);
  });

  await check('M6: the blocked company appeals once; the moderator lifts the block with a reason', async () => {
    const status = await call(people.viewer, 'GET', `/v1/companies/${team}/block`);
    assert.equal(status.status, 200);
    assert.equal(status.body.blocked, true);
    assert.equal(status.body.canAppeal, false, 'a viewer cannot appeal');
    const text = 'Мы проверили устройства сотрудников и сменили ключи входа.';
    assert.equal((await call(people.viewer, 'POST', `/v1/companies/${team}/block/appeal`, { text })).status, 403);
    assert.equal((await call(boss, 'POST', `/v1/companies/${team}/block/appeal`, { text: 'коротко' })).status, 400);
    const filed = await call(boss, 'POST', `/v1/companies/${team}/block/appeal`, { text });
    assert.equal(filed.status, 200, JSON.stringify(filed.body));
    assert.equal(filed.body.appeals[0].status, 'open');
    assert.equal((await call(people.admin, 'POST', `/v1/companies/${team}/block/appeal`, { text })).status, 409, 'one appeal per block');
    assert.equal((await call(boss, 'GET', '/v1/moderation/appeals')).status, 403);
    const queue = await call(op, 'GET', '/v1/moderation/appeals');
    const appeal = queue.body.items.find((item) => item.company.companyId === team);
    assert.ok(appeal);
    assert.equal((await call(op, 'POST', `/v1/moderation/appeals/${appeal.id}/decision`, { decision: 'maybe', reason: 'Нет' })).status, 400);
    const lifted = await call(op, 'POST', `/v1/moderation/appeals/${appeal.id}/decision`, { decision: 'lift', reason: 'Ключи сменены' });
    assert.equal(lifted.status, 200);
    const after = await call(boss, 'GET', `/v1/companies/${team}/block`);
    assert.equal(after.body.blocked, false);
    assert.equal(after.body.appeals[0].status, 'lifted');
    assert.equal(after.body.appeals[0].decisionReason, 'Ключи сменены');
  });

  await check('moderator actions are audited; the new tables are closed to the application role', async () => {
    const { rows } = await owner.query('SELECT action, outcome FROM moderator_audit WHERE actor_user_id = $1', [op.id]);
    const actions = rows.map((r) => `${r.action}:${r.outcome}`);
    for (const expected of ['risk_queue:succeeded', 'risk_decision:succeeded', 'company_block:succeeded', 'appeal_queue:succeeded',
      'appeal_decision:succeeded', 'company_unblock:succeeded']) {
      assert.ok(actions.includes(expected), expected);
    }
    await app.query('BEGIN');
    try {
      await app.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [boss.id, team]);
      for (const table of ['company_invitations', 'risk_signals', 'block_appeals']) {
        await app.query('SAVEPOINT probe');
        await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/);
        await app.query('ROLLBACK TO SAVEPOINT probe');
      }
      for (const sql of ['SELECT public.rfq_risk_scan()']) {
        await app.query('SAVEPOINT probe');
        await assert.rejects(app.query(sql), /permission denied/);
        await app.query('ROLLBACK TO SAVEPOINT probe');
      }
      await app.query('SAVEPOINT probe');
      await assert.rejects(app.query("UPDATE company_members SET role = 'admin' WHERE user_id = $1", [people.viewer.id]), /permission denied/);
      await app.query('ROLLBACK TO SAVEPOINT probe');
    } finally {
      await app.query('ROLLBACK');
    }
  });

  await check('a member leaves; a removed member loses access at once', async () => {
    assert.equal((await call(people.viewer, 'DELETE', `/v1/companies/${team}/members/${people.viewer.id}`)).status, 204);
    assert.equal((await call(people.viewer, 'GET', `/v1/companies/${team}/requests`)).status, 404);
    assert.equal((await call(boss, 'DELETE', `/v1/companies/${team}/members/${people.sales.id}`)).status, 204);
    assert.equal((await call(people.sales, 'GET', `/v1/companies/${team}/feed/${foreignRequest}`)).status, 404);
  });

  console.log(`Role, invitation, risk and appeal checks passed: ${passed}.`);
} finally {
  api.kill();
  await owner.end();
  await app.end();
}
