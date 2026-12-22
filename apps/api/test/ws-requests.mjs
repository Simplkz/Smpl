// W6-W8 (TAP-058): the selection of goods, sending supply requests, agreeing terms, repeating. Synthetic data only.
import assert from 'node:assert/strict';
import { app, check, client, count, dayAhead, owner, runId, startApi } from './ws-fixture.mjs';

const api = await startApi(Number(process.env.SMPL_WS_REQUESTS_TEST_PORT ?? 3033), { WHOLESALE_ENABLED: 'on' });
const { call, ok, refuse, party } = client(api.origin);
await owner.connect();
await app.connect();
try {
  const cities = (await ok(null, 'GET', '/v1/cities')).items.map(({ code }) => code);
  const [home] = cities;
  const shop = await party('магазин', { isBuyer: true, isSupplier: false });
  const stranger = await party('посторонний', { isBuyer: true, isSupplier: true });
  const sellers = [];
  for (const name of ['север', 'юг']) {
    const who = await party(name, { isBuyer: false, isSupplier: true });
    who.goods = [];
    for (const n of [1, 2]) {
      who.goods.push((await ok(who, 'POST', who.at('listings'), { sku: `G-${n}`, nameRu: `Салфетки ${name} ${n} ${runId}`, categoryCode: 'cleaning', sellUnit: 'pack',
        baseUnit: 'pcs', packSize: '10', minQty: '2', orderMultiple: '2', availability: 'in_stock', basePriceMinor: String(n * 100000), vat: 'included' })).id);
    }
    sellers.push(who);
  }
  const [north, south] = sellers;
  const terms = (extra = {}) => ({ minTotalMinor: '500000', delivery: true, pickup: true, cityCodes: [home], weekdays: [1, 2, 3, 4, 5], ...extra });
  const day = dayAhead(3);
  const place = (await ok(shop, 'POST', shop.at('locations'), { name: 'Точка 1', cityCode: home, address: 'улица Примерная, 1' })).id;
  const line = (listing, qty, where = place) => call(shop, 'PUT', shop.at(`locations/${where}/basket/${listing}`), { qty });
  const basket = async (where = place) => (await ok(shop, 'GET', shop.at(`locations/${where}/basket`))).sellers;
  const send = (parts, key, where = place) => call(shop, 'POST', shop.at('requests'), { locationId: where, sellers: parts }, { 'Idempotency-Key': key });
  const part = (who, totalMinor, extra = {}) => ({ sellerId: who.company, totalMinor, desiredDate: day, deliveryMode: 'delivery', ...extra });
  const request = (who, id) => ok(who, 'GET', who.at(`requests/${id}`));
  const act = (who, id, action, revision = 1, reason) => call(who, 'POST', who.at(`requests/${id}/${action}`), { revision, ...(reason ? { reason } : {}) });

  await check('quantity follows the minimum and the multiple; money is counted by the server', async () => {
    for (const [qty, reason] of [['1', /minimum/], ['3', /multiple/], ['2.5', /whole/], ['-2', /number/], ['1e3', /number/]]) {
      const answer = await line(north.goods[0], qty);
      assert.equal(answer.status, 400);
      assert.match(JSON.stringify(answer.body), reason);
    }
    assert.equal((await line(north.goods[0], '4')).status, 204);
    const [group] = await basket();
    assert.equal(group.totalMinor, '400000');
    assert.equal(group.ready, false, 'the seller has no terms yet');
    await ok(north, 'PUT', north.at('terms'), terms());
    const [now] = await basket();
    assert.deepEqual([now.missingMinor, now.cityServed, now.ready], ['100000', true, false]);
    assert.equal((await send([part(north, '400000')], 'below-minimum-1')).status, 409);
    assert.equal((await line(north.goods[0], '6')).status, 204);
    assert.equal((await basket())[0].ready, true);
  });

  await check('city, day of the week, date and way of delivery are checked on sending', async () => {
    const away = (await ok(shop, 'POST', shop.at('locations'), { name: 'Дальняя', cityCode: home })).id;
    await line(north.goods[0], '6', away);
    // Only one city is served now, so the seller's list is emptied by hand.
    await owner.query("UPDATE ws_terms SET city_codes = '{}' WHERE seller_company_id = $1", [north.company]);
    assert.match(JSON.stringify((await send([part(north, '600000')], 'far-city-0001', away)).body), /city_not_served/);
    await ok(north, 'PUT', north.at('terms'), terms());
    const weekend = dayAhead(3, [6, 7]);
    for (const [extra, reason] of [[{ desiredDate: weekend }, /weekday/], [{ desiredDate: dayAhead(0, [1, 2, 3, 4, 5, 6, 7]) }, /range/], [{ desiredDate: dayAhead(120) }, /range/],
      [{ desiredDate: '2027-02-31' }, /desiredDate/], [{ deliveryMode: 'drone' }, /deliveryMode/], [{ comment: 'пишите на a@example.test' }, /comment/]]) {
      const answer = await send([part(north, '600000', extra)], 'bad-field-0001');
      assert.equal(answer.status, 400, JSON.stringify(extra));
      assert.match(JSON.stringify(answer.body), reason);
    }
    // After the cut-off hour tomorrow is no longer possible.
    await owner.query("UPDATE ws_terms SET cutoff = '00:00' WHERE seller_company_id = $1", [north.company]);
    const [group] = await basket();
    assert.equal(group.terms.earliestDate, dayAhead(2, [1, 2, 3, 4, 5, 6, 7]));
    await ok(north, 'PUT', north.at('terms'), terms());
    assert.equal((await ok(shop, 'GET', shop.at('requests?side=buyer'))).total, 0, 'a refused sending leaves nothing behind');
  });

  await check('a price that changed stops the sending and is shown before the buyer agrees', async () => {
    await ok(north, 'PUT', north.at(`listings/${north.goods[0]}`), { basePriceMinor: '110000' });
    const [group] = await basket();
    assert.deepEqual([group.lines[0].state, group.lines[0].shownPriceMinor, group.lines[0].priceMinor, group.ready], ['price_changed', '100000', '110000', false]);
    assert.match(JSON.stringify((await send([part(north, '660000')], 'price-moved-01')).body), /basket_changed/);
    await line(north.goods[0], '6');
    assert.match(JSON.stringify((await send([part(north, '600000')], 'price-moved-02')).body), /basket_changed/, 'a total the buyer did not see is refused');
    assert.equal((await basket())[0].ready, true);
  });

  let ids;
  await check('two sellers get two requests; the same key gives the same result, also at the same moment', async () => {
    await ok(south, 'PUT', south.at('terms'), terms());
    await line(south.goods[0], '2');
    await line(south.goods[1], '2');
    const parts = [part(north, '660000'), part(south, '600000')];
    const answers = await Promise.all(Array.from({ length: 5 }, () => send(parts, 'submit-both-01')));
    assert.deepEqual([...new Set(answers.map(({ status }) => status))], [201]);
    ids = answers[0].body.ids;
    assert.equal(ids.length, 2);
    for (const { body } of answers) assert.deepEqual(body.ids, ids);
    assert.equal((await ok(shop, 'GET', shop.at('requests?side=buyer'))).total, 2);
    assert.deepEqual(await basket(), []);
    assert.match(JSON.stringify((await send([part(north, '660000')], 'submit-both-01')).body), /key_reused/);
    assert.equal((await call(shop, 'POST', shop.at('requests'), { locationId: place, sellers: parts })).status, 400, 'no key');
    // All or nothing: a wrong part takes the right one with it.
    await line(north.goods[0], '6');
    assert.equal((await send([part(north, '660000'), part(south, '600000')], 'half-empty-01')).status, 409);
    assert.equal((await ok(shop, 'GET', shop.at('requests?side=buyer'))).total, 2);
  });
  const own = {};
  for (const id of ids) own[(await request(shop, id)).party.id] = id;
  const forNorth = own[north.company], forSouth = own[south.company];

  await check('only the two sides see a request, and each only its own', async () => {
    for (const who of [stranger, south]) {
      await refuse(404, /Request not found/, who, 'GET', who.at(`requests/${forNorth}`));
      await refuse(404, null, who, 'POST', who.at(`requests/${forNorth}/reject`), { revision: 1, reason: 'чужой запрос' });
      await refuse(404, null, who, 'POST', who.at(`requests/${forNorth}/propose`), { revision: 1, lines: [] });
      await refuse(404, null, who, 'GET', who.at(`requests/${forNorth}/lines.csv`));
    }
    await refuse(404, null, stranger, 'POST', stranger.at(`requests/${forNorth}/repeat`), { locationId: place });
    await refuse(404, /Location not found/, stranger, 'GET', stranger.at(`locations/${place}/basket`));
    await refuse(404, /Location not found/, stranger, 'PUT', stranger.at(`locations/${place}`), { name: 'x', cityCode: home });
    const seen = await request(north, forNorth);
    assert.equal(seen.location.address, 'улица Примерная, 1');
    assert.doesNotMatch(JSON.stringify(seen), /юг|email|phone|"bin"/);
    assert.equal((await ok(south, 'GET', south.at('requests?side=seller'))).total, 1);
  });

  await check('sent terms do not change with the goods, the prices or the location', async () => {
    const before = await request(shop, forNorth);
    await ok(north, 'PUT', north.at(`listings/${north.goods[0]}`), { nameRu: 'Другое название', basePriceMinor: '999900' });
    await ok(shop, 'PUT', shop.at(`locations/${place}`), { name: 'Точка 1', cityCode: home, address: 'улица Новая, 2' });
    assert.deepEqual(await request(shop, forNorth), before);
    for (const sql of ['UPDATE ws_revision_lines SET price_minor = 1', 'DELETE FROM ws_events', 'UPDATE ws_revisions SET total_minor = 1']) {
      await assert.rejects(owner.query(sql), /cannot be changed/);
    }
    await ok(north, 'PUT', north.at(`listings/${north.goods[0]}`), { nameRu: `Салфетки север 1 ${runId}`, basePriceMinor: '110000' });
  });

  await check('straight agreement: taken to work, confirmed, closed; other steps are refused', async () => {
    assert.equal((await act(shop, forNorth, 'review')).status, 409);
    assert.equal((await act(north, forNorth, 'confirm')).status, 409, 'not taken to work yet');
    assert.equal((await act(north, forNorth, 'review')).status, 204);
    assert.equal((await act(shop, forNorth, 'confirm')).status, 409, 'nothing was proposed');
    assert.equal((await act(north, forNorth, 'confirm')).status, 204);
    assert.equal((await act(shop, forNorth, 'cancel')).status, 409);
    assert.equal((await act(shop, forNorth, 'close')).status, 204);
    const done = await request(north, forNorth);
    assert.deepEqual(done.events.map(({ to }) => to), ['SUBMITTED', 'UNDER_REVIEW', 'SUPPLIER_CONFIRMED', 'CLOSED_EXTERNALLY']);
    assert.equal(done.revisions.length, 1);
  });

  await check('changed terms are a new revision and need the buyer again; an answer to old terms is refused', async () => {
    assert.equal((await act(south, forSouth, 'review')).status, 204);
    const propose = (body) => call(south, 'POST', south.at(`requests/${forSouth}/propose`), body);
    for (const [body, reason] of [[{ revision: 1 }, /nothing_changed/], [{ revision: 1, lines: [{ lineNo: 1, qty: '3' }] }, /more_than_asked/], [{ revision: 1, lines: [{ lineNo: 9, qty: '1' }] }, /lines/],
      [{ revision: 1, lines: [{ lineNo: 1, qty: '0' }, { lineNo: 2, qty: '0' }] }, /empty/], [{ revision: 1, lines: [{ lineNo: 1, priceMinor: '0' }] }, /price/]]) {
      const answer = await propose(body);
      assert.ok([400, 409].includes(answer.status), JSON.stringify(answer.body));
      assert.match(JSON.stringify(answer.body), reason);
    }
    assert.equal((await propose({ revision: 1, lines: [{ lineNo: 1, qty: '0' }, { lineNo: 2, priceMinor: '190000' }], deliveryCostMinor: '50000', comment: 'Первой позиции нет' })).status, 204);
    let now = await request(shop, forSouth);
    assert.deepEqual([now.state, now.revision, now.revisions.length], ['PROPOSED_CHANGE', 2, 2]);
    assert.deepEqual([now.revisions[1].totalMinor, now.revisions[1].lines.length, now.revisions[0].totalMinor], ['380000', 1, '600000']);
    assert.match(JSON.stringify((await act(shop, forSouth, 'confirm', 1)).body), /revision_changed/);
    assert.equal((await act(south, forSouth, 'confirm', 2)).status, 409, 'the seller cannot agree for the buyer');
    // Two steps of the buyer at once: they go one after the other, and the history has every step that was accepted.
    const race = await Promise.all([act(shop, forSouth, 'confirm', 2), act(shop, forSouth, 'cancel', 2)]);
    assert.equal(race[1].status, 204, 'giving up is possible before and after the agreement');
    now = await request(shop, forSouth);
    assert.equal(now.state, 'CANCELLED');
    assert.equal(now.events.length, 3 + race.filter(({ status }) => status === 204).length);
  });

  const sendOne = async (key) => {
    await line(south.goods[1], '4');
    const answer = await send([part(south, '800000')], key);
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    return answer.body.ids[0];
  };
  await check('the full round with a proposal ends with both confirmations', async () => {
    const id = await sendOne('full-round-01');
    await act(south, id, 'review');
    await ok(south, 'POST', south.at(`requests/${id}/propose`), { revision: 1, desiredDate: dayAhead(6) });
    assert.equal((await act(shop, id, 'confirm', 2)).status, 204);
    assert.equal((await act(south, id, 'confirm', 2)).status, 204);
    assert.equal((await request(shop, id)).state, 'SUPPLIER_CONFIRMED');
  });

  await check('refusing needs a reason without contacts; a request nobody answered expires', async () => {
    const id = await sendOne('refuse-01-aa');
    assert.equal((await act(south, id, 'reject')).status, 400);
    assert.equal((await act(south, id, 'reject', 1, 'звоните 87001112233')).status, 400);
    assert.equal((await act(south, id, 'reject', 1, 'Нет машины на этот день')).status, 204);
    assert.equal((await request(shop, id)).events.at(-1).reason, 'Нет машины на этот день');
    const late = await sendOne('expire-01-aa');
    await owner.query("UPDATE ws_requests SET reply_due_at = now() - interval '1 minute' WHERE id = $1", [late]);
    assert.equal((await request(shop, late)).state, 'EXPIRED');
    assert.equal((await act(south, late, 'review')).status, 409);
  });

  await check('repeating uses today’s prices and says what could not be repeated', async () => {
    const id = await sendOne('repeat-01-aa');
    await line(south.goods[0], '2');
    await line(south.goods[1], '4');
    const second = (await send([part(south, '1000000')], 'repeat-02-aa')).body.ids[0];
    await ok(south, 'PUT', south.at(`listings/${south.goods[1]}`), { basePriceMinor: '210000' });
    await ok(south, 'PUT', south.at(`listings/${south.goods[0]}`), { status: 'archived' });
    const result = await ok(shop, 'POST', shop.at(`requests/${second}/repeat`), { locationId: place });
    assert.equal(result.added, 1);
    assert.deepEqual(result.skipped.map(({ reason }) => reason), ['unavailable']);
    assert.deepEqual([result.repriced[0].wasMinor, result.repriced[0].nowMinor], ['200000', '210000']);
    assert.equal((await basket()).find(({ seller }) => seller.id === south.company).lines[0].priceMinor, '210000');
    assert.equal((await request(shop, id)).revisions[0].lines[0].priceMinor, '200000');
  });

  await check('the CSV file has the current terms and no live formulas', async () => {
    const risky = (await ok(north, 'POST', north.at('listings'), { sku: 'F-1', nameRu: '=HYPERLINK("x";"y")', categoryCode: 'cleaning', sellUnit: 'pcs', availability: 'in_stock', basePriceMinor: '700050', vat: 'included' })).id;
    await line(north.goods[0], null);
    await line(risky, '1');
    const answer = await send([part(north, '700050')], 'csv-file-0001');
    const file = await call(shop, 'GET', shop.at(`requests/${answer.body.ids[0]}/lines.csv`));
    assert.equal(file.status, 200);
    assert.match(file.body, /"'=HYPERLINK\(""x"";""y""\)";pcs;1;7000,50;included;7000,50/);
  });

  await check('a company that closes leaves no goods on sale, no open requests and no address', async () => {
    const id = await sendOne('closing-0001').catch(async () => { await line(south.goods[1], '4'); return (await send([part(south, '840000')], 'closing-0002')).body.ids[0]; });
    await owner.query('BEGIN');
    await owner.query("SET LOCAL smpl.company_roles = 'on'");
    await owner.query('SET LOCAL session_replication_role = replica');
    // Triggers and cascades are off here, so the roles go by hand: a role without a member would break a whole restore (L-14b).
    await owner.query('DELETE FROM service_roles WHERE company_id = $1', [shop.company]);
    await owner.query('DELETE FROM company_members WHERE company_id = $1', [shop.company]);
    await owner.query('SET LOCAL session_replication_role = origin');
    await owner.query('SELECT company_close($1)', [shop.company]);
    await owner.query('COMMIT');
    const left = await request(south, id);
    assert.equal(left.state, 'CANCELLED');
    assert.equal(left.location.address, null);
    assert.match(left.party.name, /Закрытая компания/);
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM ws_locations WHERE company_id = $1 AND (address IS NOT NULL OR archived_at IS NULL)', [shop.company]);
    assert.equal(rows[0].n, 0);
  });
  console.log(`${count()} PASS`);
} finally {
  api.child.kill();
  await owner.end();
  await app.end();
}
