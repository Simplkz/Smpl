// TAP-060: notifications and complaints of Wholesale: who hears of what, one list with the RFQ, neutral letters, the settings,
// complaints about goods and requests, the moderator's decision, hiding and giving back, the journal, forgetting. Synthetic data only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, check, client, count, dayAhead, owner, runId, startApi, xlsx } from './ws-fixture.mjs';

const port = Number(process.env.SMPL_WS_NOTICES_TEST_PORT ?? 3035);
const folder = await mkdtemp(join(tmpdir(), 'proffer-ws-mail-'));
let api = await startApi(port, { WHOLESALE_ENABLED: 'on', NOTIFY_WORKER: 'off' });
const stop = async () => { const gone = new Promise((done) => api.child.once('exit', done)); api.child.kill(); await gone; };
const { call, ok, refuse, user, party } = client(api.origin);
await owner.connect();
await app.connect();
try {
  const member = async (who, role) => {
    const person = await user(role);
    await owner.query('INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, $3)', [who.company, person.id, role]);
    return { ...person, company: who.company, at: who.at };
  };
  const moderator = async (label) => {
    const who = await user(label);
    const hash = createHash('sha256').update(who.cookie.split('=')[1]).digest();
    await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [who.id]);
    await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [who.id]);
    await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [hash, who.id]);
    return who;
  };
  const [{ code: home }] = (await ok(null, 'GET', '/v1/cities')).items;
  const shop = await party('магазин', { isBuyer: true, isSupplier: false });
  const store = await party('склад', { isBuyer: false, isSupplier: true });
  const stranger = await party('посторонний', { isBuyer: true, isSupplier: true });
  const sales = await member(store, 'sales'), purchasing = await member(store, 'procurement'), viewer = await member(store, 'viewer');
  const op = await moderator('operator'), own = await moderator('insider');
  await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'viewer')", [store.company, own.id]);
  const price = '777700';
  const goods = [];
  for (const n of [1, 2]) {
    goods.push((await ok(store, 'POST', store.at('listings'), { sku: `N-${n}`, nameRu: `Салфетки ${n} ${runId}`, categoryCode: 'cleaning', sellUnit: 'pcs', baseUnit: 'pcs', packSize: '1',
      minQty: '1', orderMultiple: '1', availability: 'in_stock', basePriceMinor: price, vat: 'included' })).id);
  }
  await ok(store, 'PUT', store.at('terms'), { minTotalMinor: '100', delivery: true, pickup: true, cityCodes: [home], weekdays: [1, 2, 3, 4, 5] });
  const place = (await ok(shop, 'POST', shop.at('locations'), { name: 'Точка', cityCode: home, address: 'улица Примерная, 1' })).id;
  let sent = 0;
  const order = async (comment) => {
    sent += 1;
    await ok(shop, 'PUT', shop.at(`locations/${place}/basket/${goods[0]}`), { qty: '1' });
    const body = { locationId: place, sellers: [{ sellerId: store.company, totalMinor: price, desiredDate: dayAhead(3), deliveryMode: 'delivery', ...(comment ? { comment } : {}) }] };
    const headers = { 'Idempotency-Key': `notice-${runId}-${sent}` };
    const { ids: [id] } = await ok(shop, 'POST', shop.at('requests'), body, headers);
    assert.deepEqual((await ok(shop, 'POST', shop.at('requests'), body, headers)).ids, [id]);
    return id;
  };
  const act = (who, id, action, revision = 1, reason) => ok(who, 'POST', who.at(`requests/${id}/${action}`), { revision, ...(reason ? { reason } : {}) });
  const notices = (who) => ok(who, 'GET', '/v1/rfq/notifications');
  const kinds = async (who, id) => (await notices(who)).items.filter((n) => !id || n.requestId === id).map((n) => n.kind);

  let first;
  await check('a new request is told to those who sell and to a viewer, once; not to purchasing, the buyer or a stranger', async () => {
    first = await order('Нужна разгрузка');
    for (const who of [store, sales, viewer]) assert.deepEqual(await kinds(who), ['ws_new']);
    for (const who of [purchasing, shop, stranger]) assert.deepEqual(await kinds(who), []);
    const { unread, items: [n] } = await notices(store);
    assert.equal(unread, 1);
    assert.deepEqual([n.side, n.requestId, n.companyId, n.title], ['seller', first, store.company, `Пример магазин ${runId}`]);
    assert.match(n.publicNo, /^OFW-/);
  });

  await check('each answer goes to the side that waits for it; taking on and closing are silent', async () => {
    await act(store, first, 'review');
    await ok(store, 'POST', store.at(`requests/${first}/propose`), { revision: 1, lines: [{ lineNo: 1, priceMinor: '777800' }] });
    await act(shop, first, 'confirm', 2);
    await act(store, first, 'confirm', 2);
    await act(shop, first, 'close', 2);
    assert.deepEqual(await kinds(shop, first), ['ws_confirmed', 'ws_changed']);
    assert.deepEqual(await kinds(store, first), ['ws_accepted', 'ws_new']);
    assert.equal((await notices(shop)).items[0].side, 'buyer');
    const refused = await order(), cancelled = await order(), late = await order();
    await act(store, refused, 'reject', 1, 'Нет на складе');
    await act(shop, cancelled, 'cancel');
    await owner.query("UPDATE ws_requests SET reply_due_at = now() - interval '1 minute' WHERE id = $1", [late]);
    // The mail worker notices the deadline; nobody has to open a page.
    await app.query('SELECT public.ws_claim_emails(1)');
    assert.deepEqual(await kinds(shop, refused), ['ws_rejected']);
    assert.deepEqual(await kinds(store, cancelled), ['ws_cancelled', 'ws_new']);
    assert.deepEqual([await kinds(shop, late), await kinds(store, late)], [['ws_expired'], ['ws_expired', 'ws_new']]);
  });

  await check('asking for own prices is told once', async () => {
    for (let i = 0; i < 2; i += 1) await ok(shop, 'POST', shop.at(`sellers/${store.company}/introduce`));
    assert.equal((await kinds(sales)).filter((k) => k === 'ws_prices_asked').length, 1);
    assert.equal((await kinds(purchasing)).length, 0);
  });

  await check('reading: one, all, only the person\'s own', async () => {
    const { unread, items: [n] } = await notices(sales);
    await refuse(404, null, stranger, 'POST', `/v1/rfq/notifications/${n.id}/read`);
    await refuse(404, null, store, 'POST', `/v1/rfq/notifications/${n.id}/read`);
    await ok(sales, 'POST', `/v1/rfq/notifications/${n.id}/read`);
    assert.equal((await notices(sales)).unread, unread - 1);
    assert.equal((await ok(sales, 'POST', '/v1/rfq/notifications/read')).marked, unread - 1);
    assert.equal((await notices(sales)).unread, 0);
    assert.ok((await notices(store)).unread > 0, 'a colleague keeps its own');
    const { items } = await notices(store);
    const page = await ok(store, 'GET', `/v1/rfq/notifications?before=${encodeURIComponent(items[1].createdAt)}`);
    assert.deepEqual(page.items.map((x) => x.id), items.slice(2).map((x) => x.id));
  });

  const report = (who, body) => call(who, 'POST', who.at('reports'), { category: 'fake', details: 'Описание не соответствует товару', ...body });
  let onGoods, onRequest;
  await check('a complaint: about goods the buyer sees or a request it is in, one open per target, with a deadline', async () => {
    const filed = await report(shop, { listingId: goods[1] });
    assert.equal(filed.status, 201, JSON.stringify(filed.body));
    assert.equal(filed.body.created, true);
    assert.ok(new Date(filed.body.dueAt) - Date.now() > 4 * 86400_000);
    onGoods = filed.body.id;
    const twice = await Promise.all([1, 2, 3].map(() => report(store, { requestId: first, category: 'spam' })));
    assert.deepEqual(twice.map(({ body }) => body.created).sort(), [false, false, true]);
    onRequest = twice[0].body.id;
    for (const [who, body, status] of [[stranger, { requestId: first }, 404], [store, { listingId: goods[1] }, 409], [shop, { listingId: first }, 404], [viewer, { requestId: first }, 403],
      [shop, {}, 400], [shop, { listingId: goods[1], requestId: first }, 400], [shop, { listingId: 'x' }, 400], [shop, { listingId: goods[0], category: 'none' }, 400],
      [shop, { listingId: goods[0], details: 'мало' }, 400], [shop, { listingId: goods[0], price: 1 }, 400]]) {
      const answer = await report(who, body);
      assert.equal(answer.status, status, JSON.stringify([body, answer.body]));
    }
    const { items } = await ok(shop, 'GET', shop.at('reports'));
    assert.deepEqual(items.map((r) => [r.id, r.target, r.status]), [[onGoods, 'listing', 'open']]);
    assert.equal((await ok(stranger, 'GET', stranger.at('reports'))).items.length, 0);
  });

  const queue = (who, status = 'open') => ok(who, 'GET', `/v1/moderation/wholesale/reports?status=${status}`);
  const decide = (id, body) => call(op, 'POST', `/v1/moderation/wholesale/reports/${id}/decision`, { reason: 'Проверено по описанию', ...body });
  await check('the queue needs the second factor, hides cases of the moderator\'s own company and shows no prices', async () => {
    await refuse(403, null, store, 'GET', '/v1/moderation/wholesale/reports');
    await refuse(403, null, store, 'POST', `/v1/moderation/wholesale/reports/${onGoods}/decision`, { decision: 'dismiss', reason: 'Нет причин' });
    const items = (await queue(op)).items.filter((r) => [onGoods, onRequest].includes(r.id));
    assert.equal(items.length, 2);
    assert.match(items.find((r) => r.id === onGoods).content, /Салфетки 2/);
    assert.equal(items.find((r) => r.id === onRequest).content, 'Нужна разгрузка');
    assert.doesNotMatch(JSON.stringify(items), /7777|7778|Примерная/);
    assert.equal((await queue(own)).items.filter((r) => [onGoods, onRequest].includes(r.id)).length, 0);
    await refuse(404, null, own, 'POST', `/v1/moderation/wholesale/reports/${onGoods}/decision`, { decision: 'dismiss', reason: 'Нет причин' });
    for (const body of [{ decision: 'dismiss', hideOffer: true }, { decision: 'other' }, { decision: 'resolve', reason: 'x' }, { decision: 'resolve', hideOffer: 'yes' }]) assert.equal((await decide(onGoods, body)).status, 400);
    assert.equal((await decide(onRequest, { decision: 'resolve', hideOffer: true })).status, 400, 'a request cannot be hidden');
  });

  await check('hidden goods leave the catalog; the seller learns why, not from whom, and cannot put them back, also by import', async () => {
    assert.equal((await decide(onGoods, { decision: 'resolve', hideOffer: true })).body.hidden, true);
    await refuse(409, /already decided/, op, 'POST', `/v1/moderation/wholesale/reports/${onGoods}/decision`, { decision: 'dismiss', reason: 'Повторно' });
    await refuse(404, null, shop, 'GET', shop.at(`catalog/${goods[1]}`));
    assert.equal((await ok(store, 'GET', store.at(`listings/${goods[1]}`))).hiddenReason, 'Проверено по описанию');
    await refuse(400, /hidden/, store, 'PUT', store.at(`listings/${goods[1]}`), { status: 'active' });
    await ok(store, 'PUT', store.at(`listings/${goods[1]}`), { brand: 'Пример' });
    const file = xlsx([['Артикул', 'Название', 'Категория', 'Единица', 'Цена'], ['N-2', `Салфетки 2 ${runId}`, 'cleaning', 'шт', 7777], ['N-3', `Салфетки 3 ${runId}`, 'cleaning', 'шт', 100]]);
    const done = await ok(store, 'POST', store.at('imports?skipErrors=yes&vat=included'), file);
    assert.deepEqual([done.written, done.created, done.updated], [true, 1, 0]);
    assert.deepEqual(done.errors.map((e) => [e.row, e.field, e.reason]), [[2, 'status', 'hidden']], 'the row says why');
    const after = await ok(store, 'GET', store.at(`listings/${goods[1]}`));
    assert.deepEqual([after.status, after.basePrices[0].priceMinor, Boolean(after.hiddenReason)], ['archived', '777700', true], 'the import does not bring the goods back');
    await refuse(404, null, shop, 'GET', shop.at(`catalog/${goods[1]}`));
    const [notice] = (await notices(sales)).items;
    assert.deepEqual([notice.kind, notice.listingId], ['ws_listing_hidden', goods[1]]);
    assert.doesNotMatch(JSON.stringify(notice), /магазин/);
    assert.equal((await kinds(shop))[0], 'ws_report_decided');
    assert.equal((await ok(shop, 'GET', shop.at('reports'))).items[0].status, 'resolved');
  });

  await check('a mistake is taken back: the seller may show the goods again', async () => {
    assert.equal((await queue(op, 'resolved')).items.find((r) => r.id === onGoods).canRestore, true);
    await ok(op, 'POST', `/v1/moderation/wholesale/reports/${onGoods}/restore`, { reason: 'Описание исправлено' });
    await refuse(409, null, op, 'POST', `/v1/moderation/wholesale/reports/${onGoods}/restore`, { reason: 'Ещё раз' });
    assert.equal((await kinds(sales))[0], 'ws_listing_restored');
    await refuse(404, null, shop, 'GET', shop.at(`catalog/${goods[1]}`));
    await ok(store, 'PUT', store.at(`listings/${goods[1]}`), { status: 'active' });
    await ok(shop, 'GET', shop.at(`catalog/${goods[1]}`));
  });

  await check('ten complaints a day for one company', async () => {
    await owner.query(`INSERT INTO ws_reports (reporter_company_id, reporter_user_id, subject_company_id, listing_id, category, details, status, due_at, decided_at, decision_reason)
      SELECT $1, $2, $3, $4, 'other', 'Выдуманная жалоба', 'dismissed', now(), now(), 'Выдумано' FROM generate_series(1, 9)`, [shop.company, shop.id, store.company, goods[0]]);
    const answer = await report(shop, { listingId: goods[0] });
    assert.deepEqual([answer.status, answer.body.message], [409, 'too_many_reports']);
  });

  await stop();
  await check('letters are neutral and follow the settings of each person', async () => {
    api = await startApi(port, { WHOLESALE_ENABLED: 'on', AUTH_MAIL_DIRECTORY: folder, NOTIFY_INTERVAL_MS: '500' });
    await ok(shop, 'PUT', '/v1/rfq/notifications/settings', { locale: 'kk', emailNewRequests: true, emailOffers: true, emailSelection: true });
    await ok(sales, 'PUT', '/v1/rfq/notifications/settings', { locale: 'ru', emailNewRequests: false, emailOffers: true, emailSelection: true });
    const id = await order();
    await ok(store, 'POST', store.at(`requests/${id}/reject`), { revision: 1, reason: 'Нет на складе' });
    const states = async (who) => (await owner.query('SELECT kind, email_state, email_note FROM ws_notices WHERE recipient_id = $1 AND request_id = $2', [who.id, id])).rows;
    const until = Date.now() + 15000;
    while (Date.now() < until && [...await states(shop), ...await states(sales)].some((r) => ['pending', 'sending'].includes(r.email_state))) await delay(200);
    assert.deepEqual(await states(shop), [{ kind: 'ws_rejected', email_state: 'sent', email_note: null }]);
    assert.equal((await states(sales))[0].email_state, 'skipped');
    const { rows: [{ email }] } = await owner.query('SELECT email FROM users WHERE id = $1', [shop.id]);
    // A letter is written as .tmp and renamed; other people's letters may still be on their way.
    const mails = await Promise.all((await readdir(join(folder, 'notifications'))).filter((name) => name.endsWith('.json')).map(async (name) => JSON.parse(await readFile(join(folder, 'notifications', name), 'utf8'))));
    assert.ok(mails.some((m) => m.to === email && /[әіңғүұқөһ]/i.test(m.text)), 'in Kazakh, as chosen');
    for (const m of mails) assert.doesNotMatch(m.subject + m.text, /OFW-|Салфетки|Пример|Нет на складе|7777|[–—]/);
  });

  await check('blocking the company is a decision too; every step is in the operator\'s journal', async () => {
    assert.equal((await decide(onRequest, { decision: 'resolve', blockCompany: true })).body.companyBlocked, 'blocked');
    assert.equal((await owner.query('SELECT 1 FROM company_blocks WHERE company_id = $1 AND lifted_at IS NULL', [shop.company])).rowCount, 1);
    const { rows } = await owner.query('SELECT action, target_id FROM moderator_audit WHERE actor_user_id = $1 ORDER BY id', [op.id]);
    const has = (action, target) => rows.filter((r) => r.action === action && r.target_id === target).length;
    assert.deepEqual([has('report_decision', onGoods), has('report_decision', onRequest), has('company_block', shop.company)], [2, 1, 1]);
    assert.ok(has('report_queue', null) >= 2);
  });

  await check('who leaves the company keeps nothing; old notifications and decided complaints go by their periods', async () => {
    await owner.query('DELETE FROM company_members WHERE company_id = $1 AND user_id = $2', [store.company, sales.id]);
    assert.equal((await owner.query('SELECT 1 FROM ws_notices WHERE recipient_id = $1', [sales.id])).rowCount, 0);
    await owner.query("UPDATE ws_notices SET created_at = now() - interval '7 months' WHERE recipient_id = $1", [viewer.id]);
    await owner.query("UPDATE ws_reports SET decided_at = now() - interval '25 months' WHERE id = $1", [onGoods]);
    const left = async () => [(await owner.query('SELECT 1 FROM ws_notices WHERE recipient_id = $1', [viewer.id])).rowCount > 0, (await owner.query('SELECT 1 FROM ws_reports WHERE id = $1', [onGoods])).rowCount];
    const dry = (await app.query('SELECT public.ws_prune(true) AS r')).rows[0].r;
    assert.ok(dry.notices > 0 && dry.reports > 0);
    assert.deepEqual(await left(), [true, 1], 'a dry run only counts');
    await app.query('SELECT public.ws_prune(false)');
    assert.deepEqual(await left(), [false, 0]);
  });

  await stop();
  await check('with the module off the list has no Wholesale at all', async () => {
    api = await startApi(port, { WHOLESALE_ENABLED: 'off', NOTIFY_WORKER: 'off' });
    assert.deepEqual(await notices(store), { unread: 0, items: [] });
    await refuse(404, null, op, 'GET', '/v1/moderation/wholesale/reports');
  });
} finally {
  api.child.kill();
  await owner.end().catch(() => {});
  await app.end().catch(() => {});
  await rm(folder, { recursive: true, force: true }).catch(() => {});
}
console.log(`ws-notices: ${count()} checks passed`);
