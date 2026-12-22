// W10 (TAP-061): Wholesale from end to end on invented companies, under the legal rules in force (a sample release): people sign up
// with consents and a code from an SMS file, then CR-001 scenarios 2-6, 8, 9 and 11 follow one another on the same companies.
// At the end the database is copied, life goes on, the database is lost and is restored with infra/proffer/restore.sh.
// Needs the container of the test database: SMPL_POSTGRES_CONTAINER. Synthetic data only.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { app, check, client, count, dayAhead, owner, runId, startApi, xlsx } from './ws-fixture.mjs';

const port = Number(process.env.SMPL_WS_DEMO_TEST_PORT ?? 3036);
const container = process.env.SMPL_POSTGRES_CONTAINER;
assert.ok(container, 'SMPL_POSTGRES_CONTAINER is required: the container of the test database');
const ownerUrl = new URL(process.env.MIGRATION_DATABASE_URL);
const dbUser = decodeURIComponent(ownerUrl.username);
const source = ownerUrl.pathname.slice(1);
const copyDb = `${source}_ws_restored`;
const at = (url) => Object.assign(new URL(url), { pathname: `/${copyDb}` }).href;
const folder = await mkdtemp(join(tmpdir(), 'proffer-ws-demo-'));
const sms = join(folder, 'sms');
await mkdir(sms);
await mkdir(join(folder, 'mail'));
const version = `w-${runId}`;
const settings = { WHOLESALE_ENABLED: 'on', NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', AUTH_MAIL_DIRECTORY: join(folder, 'mail'), SMS_DIRECTORY: sms };

const cli = (file, args, env = {}) => new Promise((resolve) => {
  execFile(process.execPath, [`dist/legal/${file}.js`, ...args], { env: { ...process.env, ...env } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
});
/** A command inside the database container, with the connection settings the backup service has. */
const docker = (command, input = '') => new Promise((resolve, reject) => {
  const child = spawn('docker', ['exec', '-i', '-e', `PGPASSWORD=${decodeURIComponent(ownerUrl.password)}`, '-e', `PGUSER=${dbUser}`, '-e', `PGDATABASE=${copyDb}`,
    '-e', `RESTORE_CONFIRM=${copyDb}`, container, 'sh', '-c', command]);
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('error', reject);
  child.on('close', (code) => (code ? reject(new Error(`${code}: ${err}${out}`)) : resolve(out)));
  child.stdin.end(input);
});

await owner.connect();
await app.connect();
assert.equal((await owner.query('SELECT 1 FROM legal_releases WHERE retired_at IS NULL')).rowCount, 0, 'the test needs a database without a current legal release');
let api = await startApi(port, settings);
const { call, ok, refuse } = client(api.origin);
let restored, site;
try {
  const published = await cli('legal-cli', ['publish', version, '--sample']);
  assert.equal(published.code, 0, published.stderr);

  let phone = 77010000000 + randomInt(1, 90000000) * 10;
  async function person(label) {
    await owner.query('DELETE FROM auth_rate_limits');
    const email = `ws-demo-${randomBytes(4).toString('hex')}-${runId}@example.test`, password = `synthetic ${randomBytes(12).toString('hex')}`;
    const made = await ok(null, 'POST', '/v1/auth/register', { email, password, locale: 'ru', fullName: `Примеров Тест ${label}`, consents: { rules: version, signup: version, lang: 'ru' } });
    const token = new URLSearchParams(made.testVerificationPath.split('#')[1]).get('token');
    const signed = await call(null, 'POST', '/v1/auth/confirm-email', { token });
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    return { id: signed.body.user.id, email, password, cookie: signed.headers.get('set-cookie').split(';')[0] };
  }
  async function confirmPhone(who) {
    await owner.query('DELETE FROM auth_rate_limits');
    phone += 1;
    await ok(who, 'POST', '/v1/auth/codes', { channel: 'phone', purpose: 'verify', value: `+${phone}` });
    const [file] = await readdir(sms);
    const code = /\d{6}/.exec(JSON.parse(await readFile(join(sms, file), 'utf8')).text)[0];
    await rm(join(sms, file));
    await ok(who, 'POST', '/v1/auth/codes/confirm', { channel: 'phone', purpose: 'verify', code });
  }
  async function company(label, sides) {
    const who = await person(label);
    const { id } = await ok(who, 'POST', '/v1/companies', { legalName: `ТОО Пример ${label} ${runId}`, businessType: 'TOO', service: 'wholesale', authority: true, rules: true, ...sides });
    return { ...who, company: id, at: (path) => `/v1/companies/${id}/wholesale/${path}` };
  }
  const sells = { isBuyer: false, isSupplier: true }, buys = { isBuyer: true, isSupplier: false };
  const north = await company('Север', sells), south = await company('Юг', sells), west = await company('Запад', sells);
  const shop = await company('Магазин', buys), chain = await company('Сеть', buys), stranger = await company('Посторонний', buys);
  const leaver = await company('Ушедший', buys), back = await company('Вернувшийся', buys);
  const people = [north, south, west, shop, chain, stranger, leaver, back];

  async function moderator(db) {
    const token = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(token).digest();
    const email = `ws-demo-moderator-${runId}@example.test`;
    const found = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    const id = found.rows[0]?.id ?? (await db.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [email])).rows[0].id;
    await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
    await db.query('INSERT INTO platform_moderators (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
    await db.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0) ON CONFLICT DO NOTHING", [id]);
    await db.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [hash, id]);
    return { id, cookie: `smpl_session=${token}` };
  }
  const op = await moderator(owner);
  const [{ code: home }] = (await ok(null, 'GET', '/v1/cities')).items;
  const header = ['Артикул', 'Наименование', 'Категория', 'Единица продажи', 'В упаковке', 'Единица внутри', 'Минимум', 'Кратность', 'Наличие', 'Цена, ₸'];
  const row = (sku, name, price, min = 1, step = 1) => [sku, `${name} ${runId}`, 'cleaning', 'pack', 10, 'pcs', min, step, 'в наличии', price];
  const load = (who, rows, query = 'vat=included') => call(who, 'POST', who.at(`imports?${query}`), xlsx([header, ...rows]));
  const find = async (who, name) => (await ok(who, 'GET', who.at(`catalog?q=${encodeURIComponent(`${name} ${runId}`)}`))).items[0];
  const terms = (min) => ({ minTotalMinor: min, delivery: true, pickup: true, cityCodes: [home], weekdays: [1, 2, 3, 4, 5] });

  await check('11: nobody publishes goods, prices or terms before the phone is confirmed, by a form or by a file', async () => {
    const goods = { sku: 'X-1', nameRu: 'Салфетки', categoryCode: 'cleaning', sellUnit: 'pcs', availability: 'in_stock', basePriceMinor: '100', vat: 'included' };
    await refuse(403, /PHONE_REQUIRED/, north, 'POST', north.at('listings'), goods);
    const file = await load(north, [row('N-1', 'Мешки', 100)]);
    assert.deepEqual([file.status, file.body.message], [403, 'PHONE_REQUIRED']);
    await refuse(403, /PHONE_REQUIRED/, north, 'PUT', north.at('terms'), terms('100'));
    await refuse(403, /PHONE_REQUIRED/, north, 'PUT', north.at('price-lists'), { kind: 'base', vat: 'included' });
    for (const who of people) await confirmPhone(who);
  });

  await check('2: 120 rows with mistakes: every mistake has its row, half a file is never written', async () => {
    const rows = Array.from({ length: 120 }, (_, n) => row(`N-${n + 1}`, `Мешки${n + 1}`, 1000 + n, 2, 2));
    rows[7][9] = 'дорого'; rows[30][2] = 'Космос'; rows[59][7] = 3; rows[99][0] = 'N-1';
    const whole = await load(north, rows);
    assert.deepEqual([whole.status, whole.body.written], [200, false]);
    assert.deepEqual(whole.body.errors.map((e) => e.row).sort((a, b) => a - b), [9, 32, 61, 101]);
    assert.equal((await ok(north, 'GET', north.at('listings'))).total, 0);
    const some = await load(north, rows, 'vat=included&skipErrors=yes');
    assert.deepEqual([some.body.written, some.body.created], [true, 116]);
    assert.equal((await load(south, [row('S-1', 'Швабры', 2000), row('S-2', 'Ведра', 1500), row('S-3', 'Щетки', 700)])).body.created, 3);
    assert.equal((await load(west, [row('W-1', 'Перчатки', 900)])).body.created, 1);
    await ok(north, 'PUT', north.at('terms'), terms('1000000'));
    await ok(south, 'PUT', south.at('terms'), terms('300000'));
    await ok(west, 'PUT', west.at('terms'), terms('100'));
  });

  let bags, contractList;
  await check('3: two buyers see their own prices of the same goods, a third one sees neither, also through the search', async () => {
    bags = (await find(shop, 'Мешки1')).id;
    for (const who of [shop, chain]) await ok(who, 'POST', who.at(`sellers/${north.company}/introduce`));
    for (const [who, price] of [[shop, '95000'], [chain, '80000']]) {
      const list = (await ok(north, 'PUT', north.at('price-lists'), { kind: 'contract', targetId: who.company, vat: 'included' })).id;
      if (who === chain) contractList = list;
      await ok(north, 'PUT', north.at(`price-lists/${list}/prices`), { items: [{ listingId: bags, tiers: [{ minQty: '2', priceMinor: price }] }] });
    }
    const seen = async (who) => (await find(who, 'Мешки1')).steps[0].priceMinor;
    assert.deepEqual([await seen(shop), await seen(chain), await seen(stranger)], ['95000', '80000', '100000']);
    for (const who of [shop, stranger]) {
      assert.doesNotMatch(JSON.stringify([await find(who, 'Мешки1'), await ok(who, 'GET', who.at(`catalog/${bags}`))]), /80000/);
      await refuse(404, null, who, 'GET', north.at(`price-lists/${contractList}/prices`));
    }
  });

  let place, fromNorth, fromSouth;
  const line = (who, where, listing, qty) => ok(who, 'PUT', who.at(`locations/${where}/basket/${listing}`), { qty });
  const part = (who, totalMinor) => ({ sellerId: who.company, totalMinor, desiredDate: dayAhead(3), deliveryMode: 'delivery' });
  const send = (who, where, sellers, key) => call(who, 'POST', who.at('requests'), { locationId: where, sellers }, { 'Idempotency-Key': `demo-${runId}-${key}` });
  const request = (who, id) => ok(who, 'GET', who.at(`requests/${id}`));
  const act = (who, id, action, revision = 1) => ok(who, 'POST', who.at(`requests/${id}/${action}`), { revision });
  let mop;
  await check('4: one selection with two distributors is two requests with their own minimums; sending again makes no copies', async () => {
    mop = (await find(shop, 'Швабры')).id;
    place = (await ok(shop, 'POST', shop.at('locations'), { name: 'Магазин 1', cityCode: home, address: 'улица Примерная, 1' })).id;
    await line(shop, place, bags, '10');
    await line(shop, place, mop, '2');
    const basket = async () => Object.fromEntries((await ok(shop, 'GET', shop.at(`locations/${place}/basket`))).sellers.map((s) => [s.seller.id, s]));
    let now = await basket();
    assert.deepEqual([now[north.company].missingMinor, now[north.company].ready, now[south.company].ready], ['50000', false, true]);
    await line(shop, place, bags, '12');
    now = await basket();
    assert.deepEqual([now[north.company].totalMinor, now[south.company].totalMinor], ['1140000', '400000']);
    const answers = await Promise.all([1, 2, 3].map(() => send(shop, place, [part(north, '1140000'), part(south, '400000')], 'first-0001')));
    for (const { status, body } of answers) assert.equal(status, 201, JSON.stringify(body));
    assert.equal(new Set(answers.flatMap(({ body }) => body.ids)).size, 2);
    for (const id of answers[0].body.ids) { if ((await call(north, 'GET', north.at(`requests/${id}`))).status === 200) fromNorth = id; else fromSouth = id; }
    assert.ok(fromNorth && fromSouth);
  });

  await check('5: a price that changed after sending is agreed again, and what was sent stays as it was', async () => {
    const sent = (await request(shop, fromNorth)).revisions[0];
    await act(north, fromNorth, 'review');
    await ok(north, 'POST', north.at(`requests/${fromNorth}/propose`), { revision: 1, lines: [{ lineNo: 1, priceMinor: '99000' }] });
    await refuse(409, /revision_changed/, shop, 'POST', shop.at(`requests/${fromNorth}/confirm`), { revision: 1 });
    await act(shop, fromNorth, 'confirm', 2);
    await act(north, fromNorth, 'confirm', 2);
    const done = await request(shop, fromNorth);
    assert.deepEqual([done.state, done.revisions.length, done.revisions[1].totalMinor], ['SUPPLIER_CONFIRMED', 2, '1188000']);
    assert.deepEqual(done.revisions[0], sent);
    await act(south, fromSouth, 'review');
    await act(south, fromSouth, 'confirm');
  });

  await check('6: the same again at the prices of today; what is gone is named', async () => {
    const shown = (await ok(shop, 'POST', shop.at(`requests/${fromNorth}/repeat`), { locationId: place }));
    assert.deepEqual([shown.added, shown.repriced[0].wasMinor, shown.repriced[0].nowMinor], [1, '99000', '95000']);
    await ok(south, 'PUT', south.at(`listings/${mop}`), { status: 'archived' });
    assert.deepEqual((await ok(shop, 'POST', shop.at(`requests/${fromSouth}/repeat`), { locationId: place })).skipped.map((s) => s.reason), ['unavailable']);
    await ok(south, 'PUT', south.at(`listings/${mop}`), { status: 'active' });
  });

  await check('8 and 9: each side sees only its own, by a direct call, in lists and in the file', async () => {
    for (const who of [south, west, chain, stranger]) {
      for (const path of [`requests/${fromNorth}`, `requests/${fromNorth}/lines.csv`]) await refuse(404, null, who, 'GET', who.at(path));
      await refuse(404, null, who, 'POST', who.at(`requests/${fromNorth}/close`), { revision: 2 });
      await refuse(404, null, who, 'GET', shop.at(`requests/${fromNorth}`));
    }
    assert.equal((await ok(chain, 'GET', chain.at('requests?side=buyer'))).total, 0);
    assert.equal((await ok(south, 'GET', south.at('requests?side=seller'))).total, 1);
    assert.match(await ok(shop, 'GET', shop.at(`requests/${fromNorth}/lines.csv`)), /990,00/);
  });

  // ---------- the copy ----------
  const broom = (await find(shop, 'Щетки')).id, bucket = (await find(shop, 'Ведра')).id, gloves = (await find(shop, 'Перчатки')).id;
  const report = (who, listingId) => ok(who, 'POST', who.at('reports'), { listingId, category: 'fake', details: 'Описание не соответствует товару' });
  const decide = (who, id, extra) => ok(who, 'POST', `/v1/moderation/wholesale/reports/${id}/decision`, { decision: 'resolve', reason: 'Проверено по описанию', ...extra });
  const chainPlace = (await ok(chain, 'POST', chain.at('locations'), { name: 'Склад сети', cityCode: home, address: 'улица Выдуманная, 7' })).id;
  await line(chain, chainPlace, mop, '3');
  await ok(chain, 'PUT', chain.at(`favorites/${mop}`));
  await ok(chain, 'POST', chain.at('templates'), { name: 'Сеть, неделя', locationId: chainPlace });
  const open = (await send(chain, chainPlace, [part(south, '600000')], 'chain-0001')).body.ids[0];
  const leaverPlace = (await ok(leaver, 'POST', leaver.at('locations'), { name: 'Точка', cityCode: home })).id;
  await line(leaver, leaverPlace, mop, '3');
  const left = (await send(leaver, leaverPlace, [part(south, '600000')], 'leaver-001')).body.ids[0];
  const early = (await report(stranger, broom)).id;
  const dump = `/tmp/${copyDb}.dump`;
  const list = join(folder, 'deletions.json');
  const tables = (await owner.query("SELECT relname FROM pg_class WHERE relname LIKE 'ws\\_%' AND relkind = 'r' ORDER BY 1")).rows.map((r) => r.relname);
  assert.equal(tables.length, 19);
  const prints = async (db) => {
    const found = {};
    for (const t of tables) found[t] = (await db.query(`SELECT count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') AS p FROM ${t} t`)).rows[0].p;
    return found;
  };
  let before;

  await check('11: a withdrawn consent stops publishing by a form and by a file; taking goods off sale and refusing still work', async () => {
    await docker(`dropdb --if-exists --force ${copyDb}; pg_dump --format=custom --file=${dump} ${source}`);
    before = await prints(owner);
    const consent = (await ok(south, 'GET', '/v1/auth/consents?lang=ru')).items.find((x) => x.kind === 'signup' && !x.withdrawnAt);
    await ok(south, 'POST', `/v1/auth/consents/${consent.id}/withdraw`);
    const base = (await ok(south, 'GET', south.at('price-lists'))).items.find((x) => x.kind === 'base').id;
    const file = await load(south, [row('S-9', 'Тряпки', 100)]);
    assert.deepEqual([file.status, file.body.message], [403, 'PROCESSING_RESTRICTED']);
    await refuse(403, /PROCESSING_RESTRICTED/, south, 'PUT', south.at(`price-lists/${base}/prices`), { items: [{ listingId: bucket, tiers: [{ minQty: '1', priceMinor: '1' }] }] });
    await refuse(403, /PROCESSING_RESTRICTED/, south, 'PUT', south.at('terms'), terms('100'));
    await refuse(403, /PROCESSING_RESTRICTED/, south, 'PUT', south.at(`listings/${bucket}`), { status: 'archived', brand: 'Новая' });
    await ok(south, 'PUT', south.at(`listings/${bucket}`), { status: 'archived' });
    await refuse(403, /PROCESSING_RESTRICTED/, south, 'PUT', south.at(`listings/${bucket}`), { status: 'active' });
  });

  await check('8 and 11: goods are hidden, a supplier is blocked and gone from the catalog, a buyer deletes the account', async () => {
    assert.equal((await decide(op, early, { hideOffer: true })).hidden, true);
    const late = (await report(stranger, bags)).id;
    assert.equal((await decide(op, late, { hideOffer: true })).hidden, true);
    const mistake = (await report(stranger, gloves)).id;
    await decide(op, mistake, { hideOffer: true });
    await ok(op, 'POST', `/v1/moderation/wholesale/reports/${mistake}/restore`, { reason: 'Описание исправлено' });
    await ok(west, 'PUT', west.at(`listings/${gloves}`), { status: 'active' });
    assert.equal((await decide(op, (await report(shop, gloves)).id, { blockCompany: true })).companyBlocked, 'blocked');
    await refuse(404, null, shop, 'GET', shop.at(`catalog/${gloves}`));
    await ok(chain, 'POST', '/v1/auth/account/delete', { confirmEmail: chain.email });
    assert.equal((await request(south, open)).state, 'CANCELLED');
    // Two companies switch the service off after the copy; one of them comes back.
    await ok(leaver, 'POST', leaver.at(`requests/${left}/cancel`), { revision: 1 });
    for (const who of [leaver, back]) await ok(who, 'DELETE', `/v1/companies/${who.company}/services/wholesale`);
    await ok(back, 'PUT', `/v1/companies/${back.company}/services/wholesale`, { authority: true, rules: true, ...buys });
    const exported = await cli('privacy-cli', ['tombstones', 'export', list]);
    assert.equal(exported.code, 0, exported.stderr);
    const rows = JSON.parse(await readFile(list, 'utf8'));
    assert.ok(rows.every((x) => Object.keys(x).join() === 'kind,id'), 'kinds and numbers only');
    const has = (kind, id) => rows.some((x) => x.kind === kind && x.id === id);
    assert.deepEqual([has('goods_hidden', broom), has('goods_hidden', bags), has('company_block', west.company), has('company', chain.company), has('goods_hidden', gloves)], [true, true, true, true, false]);
    assert.deepEqual([has('wholesale_off', leaver.company), has('wholesale_off', back.company)], [true, false]);
  });

  // ---------- the loss and the restore ----------
  await check('11: restore.sh brings every Wholesale table back whole and keeps the application out until the list is repeated', async () => {
    const script = (await readFile('../../infra/proffer/restore.sh', 'utf8')).replaceAll('\r', '');
    await docker(`createdb --template=template0 ${copyDb}`);
    const said = await docker(`cat > ${dump}.sh && sh ${dump}.sh ${dump}`, script);
    assert.match(said, /restore_ok/);
    restored = new pg.Client({ connectionString: at(ownerUrl.href) });
    await restored.connect();
    assert.deepEqual(await prints(restored), before);
    // What the copy would bring back.
    const { rows: [back] } = await restored.query(`SELECT (SELECT address FROM ws_locations WHERE id = $1) AS address, (SELECT count(*)::int FROM ws_listings WHERE id = ANY ($2) AND status = 'active') AS goods,
      (SELECT count(*)::int FROM company_blocks WHERE company_id = $3) AS blocks, (SELECT state FROM ws_requests WHERE id = $4) AS state`, [chainPlace, [bags, broom], west.company, open]);
    assert.deepEqual(back, { address: 'улица Выдуманная, 7', goods: 2, blocks: 0, state: 'SUBMITTED' });
    const early = new pg.Client({ connectionString: at(process.env.DATABASE_URL) });
    await assert.rejects(early.connect(), /permission denied/);
    await early.end().catch(() => {});
  });

  await check('11: after the replay nothing that was deleted, withdrawn, hidden or blocked is back', async () => {
    const replay = () => cli('privacy-cli', ['tombstones', 'replay', list], { MIGRATION_DATABASE_URL: at(ownerUrl.href) });
    const done = await replay();
    assert.equal(done.code, 0, done.stderr);
    console.log(`  ${done.stdout.trim()}`);
    assert.match((await replay()).stdout, / 0 repeated/, 'safe to repeat');
    const { rows: [now] } = await restored.query(`SELECT (SELECT address FROM ws_locations WHERE id = $1) AS address, (SELECT place->>'address' FROM ws_requests WHERE id = $2) AS place, (SELECT state FROM ws_requests WHERE id = $2) AS state,
      (SELECT count(*)::int FROM ws_basket_lines WHERE company_id = $3) + (SELECT count(*)::int FROM ws_favorites WHERE company_id = $3) + (SELECT count(*)::int FROM ws_templates WHERE company_id = $3) + (SELECT count(*)::int FROM ws_clients WHERE buyer_company_id = $3) + (SELECT count(*)::int FROM ws_notices WHERE recipient_id = $4) AS traces`,
      [chainPlace, open, chain.company, chain.id]);
    assert.deepEqual(now, { address: null, place: null, state: 'CANCELLED', traces: 0 });
    const { rows: [off] } = await restored.query(`SELECT (SELECT status FROM service_enrollments WHERE company_id = $1) AS leaver, (SELECT status FROM service_enrollments WHERE company_id = $2) AS back,
      (SELECT state FROM ws_requests WHERE id = $3) AS state`, [leaver.company, back.company, left]);
    assert.deepEqual(off, { leaver: 'disconnected', back: 'active', state: 'CANCELLED' });
  });

  await check('11: the site works on the restored database and keeps to every decision; the agreed terms are the same', async () => {
    site = await startApi(port + 1500, { ...settings, DATABASE_URL: at(process.env.DATABASE_URL), MIGRATION_DATABASE_URL: '' });
    const there = client(site.origin);
    const enter = async (who) => {
      await restored.query('DELETE FROM auth_rate_limits');
      const answer = await there.call(null, 'POST', '/v1/auth/sessions', { email: who.email, password: who.password });
      return { ...who, status: answer.status, cookie: answer.headers.get('set-cookie')?.split(';')[0] };
    };
    assert.equal((await there.call(shop, 'GET', '/v1/auth/me')).status, 401, 'sessions of the copy are gone');
    assert.equal((await enter(chain)).status, 401, 'the deleted person');
    const [buyer, seller, limited] = [await enter(shop), await enter(north), await enter(south)];
    await there.refuse(403, /service_not_connected/, await enter(leaver), 'GET', leaver.at('home'));
    await there.ok(await enter(back), 'GET', back.at('home'));
    for (const id of [bags, broom, gloves]) await there.refuse(404, null, buyer, 'GET', buyer.at(`catalog/${id}`));
    await there.ok(buyer, 'GET', buyer.at(`catalog/${mop}`));
    const agreed = await there.ok(buyer, 'GET', buyer.at(`requests/${fromNorth}`));
    assert.deepEqual(agreed, await request(shop, fromNorth));
    assert.match((await there.ok(seller, 'GET', seller.at(`listings/${bags}`))).hiddenReason, /после восстановления.*қалпына/);
    await there.refuse(403, /PROCESSING_RESTRICTED/, limited, 'PUT', limited.at('terms'), terms('100'));
    const block = await restored.query('SELECT blocked_by, reason FROM company_blocks WHERE company_id = $1 AND lifted_at IS NULL', [west.company]);
    assert.deepEqual([block.rowCount, block.rows[0].blocked_by], [1, null], 'nobody is named as the author');
    // The complaint filed before the copy is open again: decided once more, it owns the hiding and can take it back.
    const judge = await moderator(restored);
    assert.equal((await there.ok(judge, 'POST', `/v1/moderation/wholesale/reports/${early}/decision`, { decision: 'resolve', reason: 'Проверено ещё раз', hideOffer: true })).hidden, true);
    await there.ok(judge, 'POST', `/v1/moderation/wholesale/reports/${early}/restore`, { reason: 'Описание исправлено' });
    assert.equal((await restored.query("SELECT 1 FROM deletion_tombstones WHERE subject_kind = 'goods_hidden' AND subject_id = $1", [broom])).rowCount, 0);
  });
  console.log(`${count()} PASS`);
} finally {
  site?.child.kill();
  api.child.kill();
  await restored?.end().catch(() => {});
  await docker(`dropdb --if-exists --force ${copyDb}; rm -f /tmp/${copyDb}.dump /tmp/${copyDb}.dump.sh`).catch((error) => console.error(error.message));
  await owner.query('UPDATE consent_editions SET retired_at = now() WHERE retired_at IS NULL AND version = $1', [version]);
  await owner.query('UPDATE legal_releases SET retired_at = now() WHERE retired_at IS NULL AND version = $1', [version]);
  await owner.end();
  await app.end();
  await delay(300);
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
}
