// CR-003 / TAP-064: RFQ and Wholesale are connected apart, roles are given apart, and nothing of a retail service exists.
// Acceptance tests 7 and 12 of the change request. Invented companies, local database only.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { app, check, client, count, dayAhead, owner, runId, startApi } from './ws-fixture.mjs';

const port = Number(process.env.SMPL_SERVICES_TEST_PORT ?? 3036);
await owner.connect();
await app.connect();
let api;
try {
  api = await startApi(port, { WHOLESALE_ENABLED: 'on' });
  const { call, ok, refuse, user } = client(api.origin);
  const yes = { authority: true, rules: true };
  async function company(label, body) {
    const who = await user(label);
    const made = await ok(who, 'POST', '/v1/companies', { legalName: `Пример ${label} ${runId}`, businessType: 'TOO', ...body });
    return { ...who, company: made.id, made, rfq: (path) => `/v1/companies/${made.id}/${path}`, ws: (path) => `/v1/companies/${made.id}/wholesale/${path}`, services: `/v1/companies/${made.id}/services` };
  }
  const services = async (who, whose = who) => (await ok(who, 'GET', whose.services)).services;
  const requestForm = () => ({ title: `Кабель для склада ${runId}`, description: 'Нужен кабель для склада, пример', categoryCode: 'cables', budgetVisible: false, deliveryMode: 'to_buyer', partialAllowed: true, vatRequired: false, visibility: 'feed',
    neededBy: dayAhead(20), offersDueAt: new Date(Date.now() + 5 * 86400_000).toISOString(), items: [{ name: 'Кабель', qty: '10', unit: 'm' }] });

  const sup = await company('склад', { service: 'wholesale', ...yes, isBuyer: false, isSupplier: true });
  const shop = await company('магазин', { service: 'wholesale', ...yes, isBuyer: true, isSupplier: false });
  const office = await company('офис', { service: 'rfq', ...yes, isBuyer: true, isSupplier: false });

  await check('a company is created for one service, with the authority confirmed and the rules accepted', async () => {
    assert.deepEqual(Object.keys(sup.made.services), ['wholesale']);
    assert.deepEqual(Object.keys(office.made.services), ['rfq']);
    assert.equal(office.made.services.rfq.role, 'admin');
    const base = { legalName: `Без согласия ${runId}`, businessType: 'TOO', isBuyer: true, isSupplier: false };
    await refuse(400, /authority/, office, 'POST', '/v1/companies', { ...base, service: 'wholesale', rules: true });
    await refuse(400, /rules/, office, 'POST', '/v1/companies', { ...base, service: 'rfq', authority: true });
    await refuse(404, null, office, 'POST', '/v1/companies', { ...base, service: 'consumer', ...yes });
    assert.equal((await owner.query('SELECT 1 FROM companies WHERE legal_name = $1', [base.legalName])).rowCount, 0, 'a refusal leaves no company behind');
    const { rows: [row] } = await owner.query("SELECT authority_confirmed_at, connected_by FROM service_enrollments WHERE company_id = $1 AND service = 'rfq'", [office.company]);
    assert.ok(row.authority_confirmed_at);
    assert.equal(row.connected_by, office.id);
  });

  let supply;
  await check('a company of Wholesale alone goes the whole way there without RFQ', async () => {
    await ok(sup, 'PUT', sup.ws('terms'), { minTotalMinor: '0', delivery: false, pickup: true, cityCodes: ['aktobe'], weekdays: [1, 2, 3, 4, 5], cutoff: null, note: null });
    const goods = await ok(sup, 'POST', sup.ws('listings'), { sku: 'KAB-1', nameRu: `Кабель ${runId}`, categoryCode: 'cables', sellUnit: 'm', packSize: '1', baseUnit: 'm',
      minQty: '1', orderMultiple: '1', availability: 'in_stock', status: 'active', basePriceMinor: '50000', vat: 'included' });
    const place = await ok(shop, 'POST', shop.ws('locations'), { kind: 'store', name: 'Точка', cityCode: 'aktobe', address: 'Пример, 1' });
    await ok(shop, 'PUT', shop.ws(`locations/${place.id}/basket/${goods.id}`), { qty: '5' });
    const sent = await ok(shop, 'POST', shop.ws('requests'), { locationId: place.id, sellers: [{ sellerId: sup.company, totalMinor: '250000', deliveryMode: 'pickup', desiredDate: dayAhead(5, [1, 2, 3, 4, 5]) }] }, { 'Idempotency-Key': `services-${runId}` });
    supply = sent;
    assert.ok(JSON.stringify(sent).length > 2);
  });

  await check('RFQ stays closed to a company of Wholesale, through every address, and the answer says why', async () => {
    for (const [method, path, body] of [['GET', 'requests'], ['POST', 'requests', requestForm()], ['GET', 'home'], ['GET', 'feed'], ['GET', 'offers'], ['GET', 'reviews'],
      ['GET', 'reports'], ['GET', 'supplier-profile']]) {
      const answer = await call(sup, method, sup.rfq(path), body);
      assert.ok([403, 404].includes(answer.status), `${method} ${path}: ${answer.status} ${JSON.stringify(answer.body)}`);
    }
    const why = await refuse(403, /service_not_connected/, sup, 'GET', sup.rfq('home'));
    assert.equal(why.service, 'rfq');
    // Neither does RFQ look for them.
    await owner.query("SELECT set_config('smpl.wholesale', 'on', false)");
    const { rows: [r] } = await owner.query("SELECT service_connected('rfq', $1) AS rfq, service_connected('wholesale', $1) AS wholesale", [sup.company]);
    assert.deepEqual(r, { rfq: false, wholesale: true });
  });

  await check('a company of RFQ alone goes its way, and Wholesale stays closed to it', async () => {
    const made = await ok(office, 'POST', office.rfq('requests'), requestForm());
    assert.equal((await ok(office, 'POST', office.rfq(`requests/${made.id}/publish`))).status, 'pending_moderation');
    for (const [method, path] of [['GET', 'home'], ['GET', 'catalog'], ['GET', 'locations'], ['GET', 'requests?side=buyer'], ['POST', 'reports'], ['GET', 'price-lists']]) {
      await refuse(403, /service_not_connected/, office, method, office.ws(path), method === 'POST' ? { category: 'spam', details: 'Пример жалобы для проверки', listingId: '00000000-0000-4000-8000-000000000000' } : undefined);
    }
    await ok(office, 'POST', office.rfq(`requests/${made.id}/cancel`));
  });

  await check('somebody else\'s company does not open by its number', async () => {
    await refuse(404, null, office, 'GET', sup.services);
    await refuse(404, null, office, 'PUT', `${sup.services}/rfq`, { ...yes, isBuyer: true });
    await refuse(404, null, office, 'GET', sup.ws('home'));
    await refuse(404, null, office, 'DELETE', `${sup.services}/wholesale`);
  });

  await check('connecting the second service keeps the sides and the first one as they were', async () => {
    await refuse(400, /authority/, sup, 'PUT', `${sup.services}/rfq`, { rules: true, isBuyer: true });
    await refuse(400, /isBuyer/, sup, 'PUT', `${sup.services}/rfq`, yes);
    const now = (await ok(sup, 'PUT', `${sup.services}/rfq`, { ...yes, isBuyer: true, isSupplier: false })).services;
    assert.deepEqual([now.rfq.isBuyer, now.rfq.isSupplier, now.wholesale.isBuyer, now.wholesale.isSupplier], [true, false, false, true]);
    await refuse(409, /Already connected/, sup, 'PUT', `${sup.services}/rfq`, { ...yes, isBuyer: true });
    assert.equal((await ok(sup, 'GET', sup.rfq('requests'))).items.length, 0);
    await refuse(409, /not a buyer/, sup, 'GET', sup.ws('catalog'));
    await ok(sup, 'PATCH', `${sup.services}/wholesale`, { isBuyer: true, isSupplier: true });
    assert.equal((await services(sup)).rfq.isSupplier, false);
    await ok(sup, 'GET', sup.ws('catalog'));
  });

  let clerk;
  await check('a colleague opens only the services they were given a role in', async () => {
    clerk = await user('clerk');
    const { rows: [{ email }] } = await owner.query('SELECT email FROM users WHERE id = $1', [clerk.id]);
    const made = await ok(sup, 'POST', sup.rfq('invitations'), { email, role: 'member', services: { wholesale: 'sales' } });
    assert.deepEqual(made.services, { wholesale: 'sales' });
    assert.deepEqual((await ok(clerk, 'POST', '/v1/invitations/preview', { token: made.token })).services, { wholesale: 'sales' });
    await ok(clerk, 'POST', '/v1/invitations/accept', { token: made.token });
    await ok(clerk, 'GET', sup.ws('listings'));
    await refuse(403, /no_service_role/, clerk, 'GET', sup.rfq('requests'));
    // The role in one service changes; the other does not.
    await ok(sup, 'PUT', sup.rfq(`members/${clerk.id}`), { services: { rfq: 'viewer' } });
    await ok(clerk, 'GET', sup.rfq('requests'));
    await refuse(403, /role does not allow/, clerk, 'POST', sup.rfq('requests'), requestForm());
    await ok(sup, 'PUT', sup.rfq(`members/${clerk.id}`), { services: { wholesale: null } });
    await refuse(403, /no_service_role/, clerk, 'GET', sup.ws('listings'));
    const team = await ok(sup, 'GET', sup.rfq('members'));
    assert.deepEqual(team.members.find((m) => m.userId === clerk.id).services, { rfq: 'viewer' });
    // A role in the company alone gives nothing either, and a colleague cannot help themselves to one.
    await refuse(403, null, clerk, 'PUT', sup.rfq(`members/${clerk.id}`), { services: { wholesale: 'admin' } });
    await refuse(403, null, clerk, 'PUT', `${sup.services}/wholesale`, { ...yes, isBuyer: true });
    await refuse(400, /services/, sup, 'POST', sup.rfq('invitations'), { email: `x-${runId}@example.test`, role: 'member', services: { rfq: 'king' } });
    await refuse(404, null, sup, 'POST', sup.rfq('invitations'), { email: `x-${runId}@example.test`, role: 'member', services: { consumer: 'viewer' } });
    // Silence about services means RFQ, as before there were two; never Wholesale.
    assert.deepEqual((await ok(sup, 'POST', sup.rfq('invitations'), { email: `y-${runId}@example.test`, role: 'sales' })).services, { rfq: 'sales' });
    assert.deepEqual((await ok(shop, 'POST', shop.rfq('invitations'), { email: `z-${runId}@example.test`, role: 'member' })).services, {});
  });

  await check('each service has its own notifications and its own mail switches', async () => {
    const own = await ok(sup, 'GET', '/v1/wholesale/notifications');
    assert.ok(own.items.length && own.items.every((n) => n.kind.startsWith('ws_')));
    assert.equal((await ok(sup, 'GET', '/v1/rfq/notifications')).items.length, 0);
    await ok(sup, 'PUT', '/v1/wholesale/notifications/settings', { locale: 'ru', emailNewRequests: false, emailOffers: true, emailSelection: true });
    assert.equal((await ok(sup, 'GET', '/v1/rfq/notifications/settings')).emailNewRequests, true);
    assert.equal((await ok(sup, 'GET', '/v1/wholesale/notifications/settings')).emailNewRequests, false);
  });

  await check('a service is disconnected by the owner only, never while somebody waits, and the other one does not change', async () => {
    assert.ok(supply);
    await refuse(409, /service_busy/, sup, 'DELETE', `${sup.services}/wholesale`);
    await refuse(403, null, clerk, 'DELETE', `${sup.services}/rfq`);
    const list = await ok(shop, 'GET', shop.ws('requests?side=buyer'));
    for (const r of list.items) await ok(shop, 'POST', shop.ws(`requests/${r.id}/cancel`), { revision: 1 });
    const before = (await services(sup)).rfq;
    const left = (await ok(sup, 'DELETE', `${sup.services}/wholesale`)).services;
    assert.equal(left.wholesale.status, 'disconnected');
    assert.deepEqual(left.rfq, before);
    await refuse(403, /service_not_connected/, sup, 'GET', sup.ws('home'));
    await ok(sup, 'GET', sup.rfq('requests'));
    // Its goods leave the catalogue at once and come back with it; nothing was deleted.
    assert.equal((await ok(shop, 'GET', shop.ws('catalog'))).items.filter((g) => g.seller.id === sup.company).length, 0);
    await ok(sup, 'PUT', `${sup.services}/wholesale`, { ...yes, isBuyer: false, isSupplier: true });
    assert.equal((await ok(shop, 'GET', shop.ws('catalog'))).items.filter((g) => g.seller.id === sup.company).length, 1);
    const { events } = await ok(sup, 'GET', sup.rfq('team-events'));
    assert.deepEqual([...new Set(events.filter((e) => e.service === 'wholesale').map((e) => e.action))].sort(), ['service_connected', 'service_disconnected', 'service_role']);
  });

  await check('S3: the owner, administrators and those with a role learn that a service was connected or disconnected; not the one who did it, not strangers', async () => {
    const join = async (label, access) => {
      const who = await user(label);
      const { rows: [{ email }] } = await owner.query('SELECT email FROM users WHERE id = $1', [who.id]);
      const made = await ok(sup, 'POST', sup.rfq('invitations'), { email, ...access });
      await ok(who, 'POST', '/v1/invitations/accept', { token: made.token });
      return who;
    };
    const manager = await join('manager', { role: 'admin', services: { rfq: 'viewer' } });
    const seller = await join('seller', { role: 'member', services: { wholesale: 'sales' } });
    const about = async (who, box) => { const list = await ok(who, 'GET', `/v1/${box}/notifications`); return { unread: list.unread, items: list.items.filter((n) => n.service) }; };
    const kinds = async (who, box = 'rfq') => (await about(who, box)).items.map((n) => [n.kind, n.service]);
    for (const who of [sup, manager, seller, clerk]) assert.deepEqual(await kinds(who), [], 'nothing of what was before them');
    await ok(sup, 'DELETE', `${sup.services}/wholesale`);
    const off = ['service_disconnected', 'wholesale'];
    for (const who of [manager, seller]) for (const box of ['rfq', 'wholesale']) assert.deepEqual(await kinds(who, box), [off]);
    for (const who of [sup, clerk, shop, office]) assert.deepEqual(await kinds(who), []);
    const [item] = (await about(manager, 'rfq')).items;
    assert.deepEqual([item.companyId, item.title, item.readAt], [sup.company, sup.made.legalName ?? `Пример склад ${runId}`, null]);
    // The administrator connects it again: now the owner is told, and the seller, whose role was kept.
    await ok(manager, 'PUT', `${sup.services}/wholesale`, { ...yes, isBuyer: false, isSupplier: true });
    const on = ['service_connected', 'wholesale'];
    assert.deepEqual([await kinds(sup), await kinds(seller), await kinds(manager), await kinds(clerk)], [[on], [on, off], [off], []]);
    // Read in one list means read in the other; somebody else's cannot be touched.
    await refuse(404, null, office, 'POST', `/v1/rfq/notifications/${item.id}/read`);
    const unread = async (who, box) => (await about(who, box)).unread;
    const before = await unread(manager, 'wholesale');
    await ok(manager, 'POST', `/v1/rfq/notifications/${item.id}/read`);
    assert.equal(await unread(manager, 'wholesale'), before - 1);
    assert.ok((await ok(seller, 'POST', '/v1/wholesale/notifications/read')).marked >= 2);
    assert.deepEqual([await unread(seller, 'wholesale'), await unread(seller, 'rfq')], [0, 0]);
    // Pages: what is older than the given moment.
    const [last, first] = (await about(seller, 'rfq')).items;
    assert.deepEqual((await ok(seller, 'GET', `/v1/rfq/notifications?before=${encodeURIComponent(last.createdAt)}`)).items.map((n) => n.id), [first.id]);
    // Whoever leaves the company takes them along; the rest go after half a year.
    const rows = async (who) => (await owner.query('SELECT 1 FROM service_notices WHERE recipient_id = $1', [who.id])).rowCount;
    await ok(sup, 'DELETE', sup.rfq(`members/${seller.id}`));
    assert.equal(await rows(seller), 0);
    await owner.query("UPDATE service_notices SET created_at = now() - interval '7 months' WHERE recipient_id = $1", [manager.id]);
    const prune = async (dry) => (await owner.query('SELECT service_notices_prune($1) AS n', [dry])).rows[0].n;
    assert.deepEqual([await prune(true), await rows(manager), await prune(false), await rows(manager), await rows(sup)], [1, 1, 1, 0, 1]);
    await ok(sup, 'DELETE', sup.rfq(`members/${manager.id}`));
  });

  await check('S2: a service switched off after a copy was made is switched off again, once, and nobody is left waiting', async () => {
    const listed = async (kind, who) => (await owner.query('SELECT 1 FROM deletion_tombstones WHERE subject_kind = $1 AND subject_id = $2', [kind, who.company])).rowCount;
    const replay = async (kind, who) => (await owner.query('SELECT tombstone_replay($1, $2) AS again', [kind, who.company])).rows[0].again;
    assert.equal(await listed('wholesale_off', sup), 0, 'connecting again took it off the list');
    // As in a copy: the service works and a request waits.
    const place = (await ok(shop, 'GET', shop.ws('locations'))).items[0].id;
    const goods = (await ok(shop, 'GET', shop.ws('catalog'))).items.find((g) => g.seller.id === sup.company);
    await ok(shop, 'PUT', shop.ws(`locations/${place}/basket/${goods.id}`), { qty: '5' });
    const { ids: [waiting] } = await ok(shop, 'POST', shop.ws('requests'), { locationId: place, sellers: [{ sellerId: sup.company, totalMinor: '250000', deliveryMode: 'pickup', desiredDate: dayAhead(5, [1, 2, 3, 4, 5]) }] }, { 'Idempotency-Key': `restore-${runId}` });
    const rfq = (await services(sup)).rfq;
    assert.deepEqual([await replay('wholesale_off', sup), await replay('wholesale_off', sup)], [true, false]);
    assert.equal(await listed('wholesale_off', sup), 1);
    const now = await services(sup);
    assert.deepEqual([now.wholesale.status, now.rfq], ['disconnected', rfq]);
    await refuse(403, /service_not_connected/, sup, 'GET', sup.ws('home'));
    assert.equal((await ok(shop, 'GET', shop.ws(`requests/${waiting}`))).state, 'REJECTED');
    // RFQ in the same way: what waits is ended, a draft stays a draft.
    const [draft, sent] = [await ok(office, 'POST', office.rfq('requests'), requestForm()), await ok(office, 'POST', office.rfq('requests'), requestForm())];
    await ok(office, 'POST', office.rfq(`requests/${sent.id}/publish`));
    assert.equal(await replay('rfq_off', office), true);
    assert.equal((await services(office)).rfq.status, 'disconnected');
    assert.deepEqual((await owner.query('SELECT status FROM purchase_requests WHERE id = ANY ($1) ORDER BY status', [[draft.id, sent.id]])).rows.map((r) => r.status), ['cancelled', 'draft']);
    await ok(office, 'PUT', `${office.services}/rfq`, { ...yes, isBuyer: true, isSupplier: false });
    assert.equal(await listed('rfq_off', office), 0);
    assert.equal(await replay('wholesale_off', office), false, 'a service the company never had');
    await owner.query("DELETE FROM deletion_tombstones WHERE subject_kind = 'wholesale_off' AND subject_id = $1", [office.company]);
    await ok(sup, 'PUT', `${sup.services}/wholesale`, { ...yes, isBuyer: false, isSupplier: true });
  });

  await check('the application cannot read or write the tables of services by itself', async () => {
    for (const sql of ['SELECT 1 FROM service_enrollments', 'SELECT 1 FROM service_notices', 'SELECT 1 FROM service_roles', "UPDATE service_enrollments SET status = 'active'"]) await assert.rejects(app.query(sql), /permission denied/);
    for (const call_ of ["service_set_role(gen_random_uuid(), 'rfq', 'admin')", 'invited_services(gen_random_uuid(), gen_random_uuid())', 'member_services(gen_random_uuid(), gen_random_uuid())',
      "service_connected('rfq', gen_random_uuid())", "with_service_notices(NULL, '{}')"]) await assert.rejects(app.query(`SELECT ${call_}`), /permission denied/);
  });

  await check('nothing of a retail service exists: addresses, settings, tables, texts, plans in the code (test 12)', async () => {
    for (const path of ['/v1/consumer', '/v1/consumer/catalog', '/v1/shop', '/v1/retail/catalog', `/v1/companies/${sup.company}/consumer`, `/v1/companies/${sup.company}/services/consumer`]) await refuse(404, null, sup, 'GET', path);
    const { rows } = await owner.query("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname ~ '(consumer|retail|b2c|^cs_)'");
    assert.deepEqual(rows, []);
    const word = /CONSUMER_ENABLED|\bB2C\b|consumer[_-]?(enabled|catalog|cart|order)/i;
    const files = [];
    const walk = (dir) => { for (const x of readdirSync(dir, { withFileTypes: true })) if (x.isDirectory()) walk(`${dir}/${x.name}`); else if (/\.(ts|js|mjs|html|css|yaml|yml|sh)$|\.env\.example$/.test(x.name)) files.push(`${dir}/${x.name}`); };
    for (const dir of ['src', '../rfq-web', '../landing', '../../infra']) walk(dir);
    assert.ok(files.length > 50);
    assert.deepEqual(files.filter((f) => !f.includes('/test/') && word.test(readFileSync(f, 'utf8'))), []);
  });
  console.log(`${count()} PASS`);
} finally {
  api?.child.kill();
  await owner.end();
  await app.end();
}
