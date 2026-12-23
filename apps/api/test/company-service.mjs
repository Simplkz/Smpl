// TAP-064, TAP-074: a company connects the price requests, colleagues get roles in them, and there is no other service:
// neither the platform for distributors, removed by migration 089, nor a retail one. A company switched off after a copy
// was made is switched off again in the restored copy. Invented companies, local database only.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { app, check, client, count, dayAhead, owner, runId, startApi } from './service-fixture.mjs';

const port = Number(process.env.SMPL_SERVICE_TEST_PORT ?? 3036);
const container = process.env.SMPL_POSTGRES_CONTAINER;
assert.ok(container, 'SMPL_POSTGRES_CONTAINER is required: the container of the test database');
await owner.connect();
await app.connect();
let api;
try {
  api = await startApi(port);
  const { ok, refuse, user } = client(api.origin);
  const yes = { authority: true, rules: true };
  async function company(label, body) {
    const who = await user(label);
    const made = await ok(who, 'POST', '/v1/companies', { legalName: `Пример ${label} ${runId}`, businessType: 'TOO', ...body });
    return { ...who, company: made.id, made, rfq: (path) => `/v1/companies/${made.id}/${path}`, services: `/v1/companies/${made.id}/services` };
  }
  const services = async (who) => (await ok(who, 'GET', who.services)).services;
  const requestForm = () => ({ title: `Кабель для склада ${runId}`, description: 'Нужен кабель для склада, пример', categoryCode: 'cables', budgetVisible: false, deliveryMode: 'to_buyer', partialAllowed: true, vatRequired: false, visibility: 'feed',
    neededBy: dayAhead(20), offersDueAt: new Date(Date.now() + 5 * 86400_000).toISOString(), items: [{ name: 'Кабель', qty: '10', unit: 'm' }] });

  const office = await company('офис', { service: 'rfq', ...yes, isBuyer: true, isSupplier: false });
  const other = await company('сосед', { service: 'rfq', ...yes, isBuyer: true, isSupplier: true });

  await check('a company is created with the authority confirmed and the rules accepted, or not at all', async () => {
    assert.deepEqual(Object.keys(office.made.services), ['rfq']);
    assert.equal(office.made.services.rfq.role, 'admin');
    const base = { legalName: `Без согласия ${runId}`, businessType: 'TOO', isBuyer: true, isSupplier: false };
    await refuse(400, /authority/, office, 'POST', '/v1/companies', { ...base, service: 'rfq', rules: true });
    await refuse(400, /rules/, office, 'POST', '/v1/companies', { ...base, service: 'rfq', authority: true });
    for (const service of ['wholesale', 'consumer']) await refuse(404, null, office, 'POST', '/v1/companies', { ...base, service, ...yes });
    assert.equal((await owner.query('SELECT 1 FROM companies WHERE legal_name = $1', [base.legalName])).rowCount, 0, 'a refusal leaves no company behind');
    const { rows: [row] } = await owner.query('SELECT authority_confirmed_at, connected_by FROM service_enrollments WHERE company_id = $1', [office.company]);
    assert.ok(row.authority_confirmed_at);
    assert.equal(row.connected_by, office.id);
  });

  await check('somebody else\'s company does not open by its number', async () => {
    await refuse(404, null, office, 'GET', other.services);
    await refuse(404, null, office, 'PUT', `${other.services}/rfq`, { ...yes, isBuyer: true });
    await refuse(404, null, office, 'DELETE', `${other.services}/rfq`);
  });

  const colleague = async (label, access) => {
    const who = await user(label);
    const { rows: [{ email }] } = await owner.query('SELECT email FROM users WHERE id = $1', [who.id]);
    const made = await ok(office, 'POST', office.rfq('invitations'), { email, ...access });
    await ok(who, 'POST', '/v1/invitations/accept', { token: made.token });
    return who;
  };
  let clerk;
  await check('a colleague works only with a role in the price requests, and only as the role allows', async () => {
    clerk = await colleague('clerk', { role: 'member', services: {} });
    await refuse(403, /no_service_role/, clerk, 'GET', office.rfq('requests'));
    await ok(office, 'PUT', office.rfq(`members/${clerk.id}`), { services: { rfq: 'viewer' } });
    await ok(clerk, 'GET', office.rfq('requests'));
    await refuse(403, /role does not allow/, clerk, 'POST', office.rfq('requests'), requestForm());
    await refuse(403, null, clerk, 'PUT', office.rfq(`members/${clerk.id}`), { services: { rfq: 'admin' } });
    assert.deepEqual((await ok(office, 'GET', office.rfq('members'))).members.find((m) => m.userId === clerk.id).services, { rfq: 'viewer' });
    const invite = (body) => [office, 'POST', office.rfq('invitations'), { email: `x-${runId}@example.test`, role: 'member', ...body }];
    await refuse(400, /services/, ...invite({ services: { rfq: 'king' } }));
    for (const name of ['wholesale', 'consumer']) await refuse(404, null, ...invite({ services: { [name]: 'viewer' } }));
    assert.deepEqual((await ok(...invite({ role: 'sales' }))).services, { rfq: 'sales' }, 'silence gives the same role in the requests');
  });

  await check('the service is switched off by the owner only, never while somebody waits; colleagues are told', async () => {
    const manager = await colleague('manager', { role: 'admin', services: { rfq: 'viewer' } });
    const kinds = async (who) => (await ok(who, 'GET', '/v1/rfq/notifications')).items.filter((n) => n.service).map((n) => [n.kind, n.service]);
    const sent = await ok(office, 'POST', office.rfq('requests'), requestForm());
    await ok(office, 'POST', office.rfq(`requests/${sent.id}/publish`));
    await refuse(409, /service_busy/, office, 'DELETE', `${office.services}/rfq`);
    await refuse(403, null, manager, 'DELETE', `${office.services}/rfq`);
    await ok(office, 'POST', office.rfq(`requests/${sent.id}/cancel`));
    assert.equal((await ok(office, 'DELETE', `${office.services}/rfq`)).services.rfq.status, 'disconnected');
    assert.equal((await refuse(403, /service_not_connected/, office, 'GET', office.rfq('home'))).service, 'rfq');
    const off = ['service_disconnected', 'rfq'], on = ['service_connected', 'rfq'];
    assert.deepEqual([await kinds(manager), await kinds(clerk), await kinds(office), await kinds(other)], [[off], [off], [], []]);
    await refuse(400, /authority/, office, 'PUT', `${office.services}/rfq`, { rules: true, isBuyer: true });
    await ok(manager, 'PUT', `${office.services}/rfq`, { ...yes, isBuyer: true, isSupplier: false });
    await refuse(409, /Already connected/, office, 'PUT', `${office.services}/rfq`, { ...yes, isBuyer: true });
    assert.deepEqual([await kinds(office), await kinds(clerk)], [[on], [on, off]]);
    assert.ok((await ok(office, 'GET', office.rfq('requests'))).items.some((r) => r.id === sent.id), 'nothing was deleted');
    // Reading, pages, leaving, and half a year.
    const [last, first] = (await ok(clerk, 'GET', '/v1/rfq/notifications')).items;
    assert.deepEqual((await ok(clerk, 'GET', `/v1/rfq/notifications?before=${encodeURIComponent(last.createdAt)}`)).items.map((n) => n.id), [first.id]);
    await refuse(404, null, other, 'POST', `/v1/rfq/notifications/${last.id}/read`);
    await ok(clerk, 'POST', `/v1/rfq/notifications/${last.id}/read`);
    assert.equal((await ok(clerk, 'GET', '/v1/rfq/notifications')).unread, 1);
    assert.equal((await ok(clerk, 'POST', '/v1/rfq/notifications/read')).marked, 1);
    const rows = async (who) => (await owner.query('SELECT 1 FROM service_notices WHERE recipient_id = $1', [who.id])).rowCount;
    await ok(office, 'DELETE', office.rfq(`members/${clerk.id}`));
    assert.equal(await rows(clerk), 0);
    await owner.query("UPDATE service_notices SET created_at = now() - interval '7 months' WHERE recipient_id = $1", [manager.id]);
    await owner.query('SELECT service_notices_prune(false)');
    assert.deepEqual([await rows(manager), await rows(office)], [0, 1]);
  });

  await check('a copy made before the service was switched off: restore.sh brings it back, the repeated list switches it off again', async () => {
    const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL);
    const source = ownerUrl.pathname.slice(1), copy = `${source}_restored`;
    const at = Object.assign(new URL(ownerUrl), { pathname: `/${copy}` }).href;
    const folder = await mkdtemp(join(tmpdir(), 'klick-service-'));
    const list = join(folder, 'list.json');
    const docker = (command, input = '') => new Promise((resolve, reject) => {
      const child = spawn('docker', ['exec', '-i', '-e', `PGPASSWORD=${decodeURIComponent(ownerUrl.password)}`, '-e', `PGUSER=${decodeURIComponent(ownerUrl.username)}`, '-e', `PGDATABASE=${copy}`,
        '-e', `RESTORE_CONFIRM=${copy}`, container, 'sh', '-c', command]);
      let said = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { said += d; });
      child.on('error', reject);
      child.on('close', (code) => (code ? reject(new Error(`${code}: ${said}`)) : resolve(said)));
      child.stdin.end(input);
    });
    const cli = (args, url) => new Promise((resolve, reject) => {
      execFile(process.execPath, ['dist/legal/privacy-cli.js', 'tombstones', ...args], { env: { ...process.env, MIGRATION_DATABASE_URL: url } }, (error, stdout, stderr) => (error ? reject(new Error(stderr)) : resolve(stdout)));
    });
    const dump = `/tmp/${copy}.dump`;
    let restored;
    try {
      const draft = await ok(office, 'POST', office.rfq('requests'), requestForm());
      const sent = await ok(office, 'POST', office.rfq('requests'), requestForm());
      await ok(office, 'POST', office.rfq(`requests/${sent.id}/publish`));
      await docker(`dropdb --if-exists --force ${copy}; pg_dump --format=custom --file=${dump} ${source}`);
      // After the copy: one company leaves the service, the other leaves and comes back.
      await ok(office, 'POST', office.rfq(`requests/${sent.id}/cancel`));
      for (const who of [office, other]) await ok(who, 'DELETE', `${who.services}/rfq`);
      await ok(other, 'PUT', `${other.services}/rfq`, { ...yes, isBuyer: true, isSupplier: true });
      await cli(['export', list], ownerUrl.href);
      const listed = JSON.parse(await readFile(list, 'utf8')).filter((x) => x.kind === 'rfq_off').map((x) => x.id);
      assert.deepEqual([listed.includes(office.company), listed.includes(other.company)], [true, false]);

      const script = (await readFile('../../infra/klick/restore.sh', 'utf8')).replaceAll('\r', '');
      assert.match(await docker(`createdb --template=template0 ${copy} && cat > ${dump}.sh && sh ${dump}.sh ${dump}`, script), /restore_ok/);
      restored = new pg.Client({ connectionString: at });
      await restored.connect();
      const status = async (who) => (await restored.query('SELECT status FROM service_enrollments WHERE company_id = $1', [who.company])).rows[0].status;
      const requests = async () => {
        const { rows } = await restored.query('SELECT id, status FROM purchase_requests WHERE id = ANY ($1)', [[draft.id, sent.id]]);
        return [draft.id, sent.id].map((id) => rows.find((r) => r.id === id).status);
      };
      assert.deepEqual([await status(office), await requests()], ['active', ['draft', 'pending_moderation']], 'as in the copy');
      await cli(['replay', list], at);
      assert.match(await cli(['replay', list], at), / 0 repeated/, 'safe to repeat');
      assert.deepEqual([await status(office), await status(other), await requests()], ['disconnected', 'active', ['draft', 'cancelled']]);
    } finally {
      await restored?.end();
      await docker(`dropdb --if-exists --force ${copy}; rm -f ${dump} ${dump}.sh`);
      await rm(folder, { recursive: true, force: true });
    }
  });

  await check('the application cannot read or write the tables of the service by itself', async () => {
    for (const sql of ['SELECT 1 FROM service_enrollments', 'SELECT 1 FROM service_notices', 'SELECT 1 FROM service_roles', "UPDATE service_enrollments SET status = 'active'"]) await assert.rejects(app.query(sql), /permission denied/);
    for (const inner of ["service_set_role(gen_random_uuid(), 'rfq', 'admin')", 'invited_services(gen_random_uuid(), gen_random_uuid())', 'member_services(gen_random_uuid(), gen_random_uuid())',
      "service_connected('rfq', gen_random_uuid())", "with_service_notices(NULL, '{}')"]) await assert.rejects(app.query(`SELECT ${inner}`), /permission denied/);
  });

  await check('there is no platform for distributors and no retail service: addresses, settings, database, code, pages', async () => {
    const paths = ['/v1/consumer', '/v1/shop', '/v1/retail/catalog', '/v1/wholesale/notifications', '/v1/moderation/wholesale/reports', other.rfq('consumer'), other.rfq('wholesale/catalog'), other.rfq('wholesale/requests')];
    for (const path of paths) await refuse(404, /Cannot/, other, 'GET', path);
    for (const service of ['wholesale', 'consumer']) await refuse(404, null, other, 'PUT', `${other.services}/${service}`, { ...yes, isBuyer: true });
    assert.deepEqual(Object.keys(await services(other)), ['rfq']);
    const { rows } = await owner.query(`SELECT relname::text AS name FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname ~ '(consumer|retail|wholesale|b2c|^cs_|^ws_)'
      UNION ALL SELECT proname::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND (proname ~ '(wholesale|^ws_)' OR prosrc ~ '(wholesale|\\mws_)')
      UNION ALL SELECT table_name || '.' || column_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name ~ '(wholesale|^ws_)'
      UNION ALL SELECT policyname::text FROM pg_policies WHERE policyname ~ 'wholesale'`);
    assert.deepEqual(rows, []);
    await assert.rejects(owner.query("INSERT INTO service_enrollments (company_id, service) VALUES ($1, 'wholesale')", [other.company]), /violates check/);
    const word = /wholesale|дистрибьют|CONSUMER_ENABLED|\bB2C\b|consumer[_-]?(enabled|catalog|cart|order)/i;
    const files = [];
    const walk = (dir) => {
      for (const x of readdirSync(dir, { withFileTypes: true })) {
        if (x.isDirectory()) walk(`${dir}/${x.name}`);
        else if (/\.(ts|js|mjs|html|css|yaml|yml|sh)$|\.env\.example$|^Caddyfile$/.test(x.name)) files.push(`${dir}/${x.name}`);
      }
    };
    for (const dir of ['src', 'demo', '../rfq-web', '../landing', '../../infra']) walk(dir);
    assert.ok(files.length > 50);
    assert.deepEqual(files.filter((f) => !/\/test\/|\/check[^/]*\.mjs$/.test(f) && word.test(readFileSync(f, 'utf8'))), []);
  });
  console.log(`${count()} PASS`);
} finally {
  api?.child.kill();
  await owner.end();
  await app.end();
}
