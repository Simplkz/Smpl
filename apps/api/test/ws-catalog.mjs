// W2-W5 (TAP-058): goods, import of a price list, prices for clients, the buyer's catalog. Synthetic data only.
import assert from 'node:assert/strict';
import { addMember, app, check, client, count, gtin13, owner, runId, startApi, xlsx } from './ws-fixture.mjs';

const api = await startApi(Number(process.env.SMPL_WS_CATALOG_TEST_PORT ?? 3032), { WHOLESALE_ENABLED: 'on' });
const { call, ok, refuse, party, user } = client(api.origin);
await owner.connect();
await app.connect();
try {
  const seller = await party('дистрибьютор', { isBuyer: false, isSupplier: true });
  const rival = await party('конкурент', { isBuyer: false, isSupplier: true });
  const shop = await party('магазин', { isBuyer: true, isSupplier: false });
  const other = await party('другой магазин', { isBuyer: true, isSupplier: false });
  const goods = (extra = {}) => ({ sku: 'A-1', nameRu: `Перчатки ${runId}`, categoryCode: 'cleaning', sellUnit: 'pack', baseUnit: 'pcs', packSize: '12',
    minQty: '2', orderMultiple: '2', availability: 'in_stock', basePriceMinor: '120000', vat: 'included', ...extra });
  const find = async (who, query = '') => (await ok(who, 'GET', who.at(`catalog?q=${encodeURIComponent(runId)}${query}`))).items;
  let first;

  await check('a seller adds goods and the rules are checked by the server', async () => {
    first = (await ok(seller, 'POST', seller.at('listings'), goods())).id;
    for (const [field, value, reason] of [['gtin', '4600000000001', /gtin/], ['sellUnit', 'job', /sellUnit/], ['categoryCode', 'no-such', /categoryCode/],
      ['minQty', '3', /minQty.*multiple/], ['packSize', '0', /packSize/], ['packSize', '1.5', /packSize.*whole/], ['sku', 'плохой', /sku/],
      ['nameRu', 'Звоните +7 700 111 22 33', /nameRu/], ['basePriceMinor', '0', /price/], ['basePriceMinor', '12.5', /price/]]) {
      await refuse(400, reason, seller, 'POST', seller.at('listings'), goods({ sku: 'B-1', [field]: value }));
    }
    await refuse(409, /sku_taken/, seller, 'POST', seller.at('listings'), goods({ sku: 'a-1' }));
    await refuse(400, /Unknown field/, seller, 'POST', seller.at('listings'), goods({ sellerId: rival.company }));
    // A category that is closed for the RFQ is closed here too.
    const { rows: [closed] } = await owner.query("SELECT code FROM rfq_categories WHERE status <> 'ALLOWED' LIMIT 1");
    await refuse(400, /categoryCode.*closed/, seller, 'POST', seller.at('listings'), goods({ sku: 'B-1', categoryCode: closed.code }));
    assert.equal((await ok(seller, 'GET', seller.at('listings'))).total, 1);
  });

  await check('strangers, buyers and staff without the right cannot change or read a seller’s goods', async () => {
    await refuse(404, null, rival, 'PUT', rival.at(`listings/${first}`), { nameRu: 'Чужой товар' });
    for (const path of ['listings', 'price-lists', 'clients', 'imports']) {
      const answer = await call(rival, 'GET', seller.at(path));
      assert.ok([403, 404].includes(answer.status), `${path} ${answer.status}`);
    }
    await refuse(409, /not a supplier/, shop, 'POST', shop.at('listings'), goods());
    const clerk = await user('viewer');
    await addMember(seller.company, clerk.id, 'procurement');
    const denied = await call(clerk, 'POST', seller.at('listings'), goods({ sku: 'B-2' }));
    assert.ok([403, 404].includes(denied.status), String(denied.status));
  });

  await check('the buyer sees the price of a pack and of one piece, not the seller’s inner data', async () => {
    const [item] = await find(shop);
    assert.equal(item.id, first);
    assert.deepEqual(item.steps, [{ minQty: '2', priceMinor: '120000', perBaseMinor: '10000', own: false, vat: 'included' }]);
    assert.equal(item.seller.id, seller.company);
    assert.doesNotMatch(JSON.stringify(item), /bin|group|contract|email|phone|version/i);
    await refuse(409, /not a buyer/, seller, 'GET', seller.at('catalog'));
  });

  let group;
  await check('contract price, then group price, then base; no adding up and no cheapest wins', async () => {
    await ok(shop, 'POST', shop.at(`sellers/${seller.company}/introduce`));
    const { clients } = await ok(seller, 'GET', seller.at('clients'));
    assert.deepEqual(clients.map(({ id }) => id), [shop.company]);
    group = (await ok(seller, 'POST', seller.at('groups'), { name: 'Сети' })).id;
    const base = (await ok(seller, 'GET', seller.at('price-lists'))).items.find(({ kind }) => kind === 'base').id;
    await ok(seller, 'PUT', seller.at(`price-lists/${base}/prices`), { items: [{ listingId: first, tiers: [{ minQty: '2', priceMinor: '120000' }, { minQty: '10', priceMinor: '90000' }] }] });
    const byGroup = (await ok(seller, 'PUT', seller.at('price-lists'), { kind: 'group', targetId: group, vat: 'included' })).id;
    await ok(seller, 'PUT', seller.at(`price-lists/${byGroup}/prices`), { items: [{ listingId: first, tiers: [{ minQty: '2', priceMinor: '110000' }] }] });
    assert.equal((await find(shop))[0].steps[0].priceMinor, '120000', 'the client is not in the group yet');
    await ok(seller, 'PUT', seller.at(`clients/${shop.company}`), { groupId: group });
    let { steps } = (await find(shop))[0];
    // From 10 packs the base price is lower, but the client's own list still decides.
    assert.deepEqual(steps.map(({ priceMinor, own }) => [priceMinor, own]), [['110000', true], ['110000', true]]);
    const contract = (await ok(seller, 'PUT', seller.at('price-lists'), { kind: 'contract', targetId: shop.company, vat: 'included' })).id;
    const saved = await ok(seller, 'PUT', seller.at(`price-lists/${contract}/prices`), { items: [{ listingId: first, tiers: [{ minQty: '4', priceMinor: '125000' }] }] });
    assert.deepEqual(saved.aboveBase, [first], 'the seller is told that the contract price is above the base price');
    ({ steps } = (await find(shop))[0]);
    assert.deepEqual(steps.map(({ minQty, priceMinor }) => [minQty, priceMinor]), [['2', '110000'], ['4', '125000'], ['10', '125000']]);
    // Another shop sees the base prices only and nothing about the rest.
    const [seen] = await find(other);
    assert.deepEqual(seen.steps.map(({ minQty, priceMinor, own }) => [minQty, priceMinor, own]), [['2', '120000', false], ['10', '90000', false]]);
    assert.doesNotMatch(JSON.stringify(seen), /110000|125000|Сети/);
    // A list that has run out no longer counts.
    await owner.query('UPDATE ws_price_lists SET valid_until = current_date - 3 WHERE id = $1', [contract]);
    assert.equal((await find(shop))[0].steps[1].priceMinor, '110000');
  });

  await check('one seller cannot use another seller’s goods, groups, lists or clients', async () => {
    const own = (await ok(rival, 'PUT', rival.at('price-lists'), { kind: 'base', vat: 'included' })).id;
    await refuse(404, /Listing not found/, rival, 'PUT', rival.at(`price-lists/${own}/prices`), { items: [{ listingId: first, tiers: [] }] });
    await refuse(404, /Group not found/, rival, 'PUT', rival.at('price-lists'), { kind: 'group', targetId: group, vat: 'included' });
    await refuse(404, /Client not found/, rival, 'PUT', rival.at('price-lists'), { kind: 'contract', targetId: shop.company, vat: 'included' });
    await refuse(404, /Client not found/, rival, 'PUT', rival.at(`clients/${shop.company}`), { groupId: null });
    const { items } = await ok(seller, 'GET', seller.at('price-lists'));
    await refuse(404, /Price list not found/, rival, 'GET', rival.at(`price-lists/${items[0].id}/prices`));
    await refuse(404, /Company not found/, shop, 'POST', shop.at(`sellers/${rival.company}/introduce`));
  });

  await check('the same goods of two sellers are matched by GTIN only', async () => {
    const gtin = gtin13('460123456789');
    await ok(seller, 'PUT', seller.at(`listings/${first}`), { gtin });
    const { id: same } = await ok(rival, 'POST', rival.at('listings'), goods({ sku: 'R-1', gtin, basePriceMinor: '100000' }));
    await ok(rival, 'POST', rival.at('listings'), goods({ sku: 'R-2', basePriceMinor: '100000' }));
    const item = await ok(shop, 'GET', shop.at(`catalog/${first}`));
    assert.deepEqual(item.sameGoods.map(({ id }) => id), [same]);
    // Taken off sale: gone from the catalog, "not found" by a direct link.
    await ok(rival, 'PUT', rival.at(`listings/${same}`), { status: 'archived' });
    await refuse(404, /Listing not found/, shop, 'GET', shop.at(`catalog/${same}`));
    assert.equal((await ok(shop, 'GET', shop.at(`catalog/${first}`))).sameGoods.length, 0);
  });

  await check('one kind of goods from several sellers, counted for the quantity needed (W11)', async () => {
    const gtin = gtin13('460777' + String(Date.now()).slice(-6));
    const big = await party('крупный опт', { isBuyer: false, isSupplier: true });
    const terms = { minTotalMinor: '3000000', delivery: true, pickup: false, cityCodes: ['aktobe'], weekdays: [1, 2, 3, 4, 5, 6, 7] };
    await ok(big, 'PUT', big.at('terms'), terms);
    const add = async (who, extra) => (await ok(who, 'POST', who.at('listings'), goods({ gtin, minQty: '1', orderMultiple: '1', ...extra }))).id;
    // A pack of 12 for 1 200 ₸ (100 ₸ a piece); a box of 50 for 4 500 ₸ (90 ₸), by twos; single pieces for 95 ₸.
    const pack = await add(seller, { sku: 'C-1', basePriceMinor: '120000' });
    const box = await add(big, { sku: 'C-2', packSize: '50', orderMultiple: '2', minQty: '2', basePriceMinor: '450000' });
    const single = await add(rival, { sku: 'C-3', sellUnit: 'pcs', packSize: '1', basePriceMinor: '9500' });
    const compare = (who, id, query = '') => ok(who, 'GET', who.at(`catalog/${id}/compare${query}`));
    const view = (x) => x.offers.map((o) => [o.id, o.qty, o.baseQty, o.perBaseMinor, o.totalMinor, o.best]);
    // Without terms a request cannot be sent: the price is shown, but below the others and never as the lowest.
    let seen = await compare(other, pack, '?need=130');
    assert.deepEqual(seen.offers.map((o) => [o.id, o.able, o.best]), [[box, true, true], [single, false, false], [pack, false, false]]);
    await ok(rival, 'PUT', rival.at('terms'), { ...terms, minTotalMinor: '0' });
    await ok(seller, 'PUT', seller.at('terms'), { ...terms, minTotalMinor: '0', delivery: false, pickup: true, cityCodes: [] });
    seen = await compare(other, pack, '?need=130');
    assert.deepEqual(view(seen), [[box, '4', '200', '9000', '1800000', true], [single, '130', '130', '9500', '1235000', false], [pack, '11', '132', '10000', '1320000', false]]);
    assert.equal(seen.offers[0].missingMinor, '1200000');
    assert.equal(seen.offers[0].cityServed, null);
    // The same from any of the offers; without a quantity - the least that seller sells.
    assert.deepEqual(view(await compare(other, single, '?need=130')), view(seen));
    assert.equal((await compare(other, box)).need, '100');
    assert.equal((await find(other)).find(({ id }) => id === pack).others, 2);
    // The point decides whether the seller delivers there; somebody else's point is not found.
    const { id: place } = await ok(other, 'POST', other.at('locations'), { kind: 'store', name: 'Точка', cityCode: 'aktobe', address: 'Пример, 2' });
    assert.deepEqual((await compare(other, pack, `?place=${place}`)).offers.map((o) => o.cityServed), [true, true, false]);
    await refuse(404, /Location not found/, shop, 'GET', shop.at(`catalog/${pack}/compare?place=${place}`));
    // The quantity shown is accepted by the selection as it is.
    await ok(other, 'PUT', other.at(`locations/${place}/basket/${box}`), { qty: seen.offers[0].qty });
    // The shop's own price counts for it alone.
    const list = (await ok(seller, 'PUT', seller.at('price-lists'), { kind: 'contract', targetId: shop.company, vat: 'included' })).id;
    await ok(seller, 'PUT', seller.at(`price-lists/${list}/prices`), { items: [{ listingId: pack, tiers: [{ minQty: '1', priceMinor: '84000' }] }] });
    const own = await compare(shop, pack, '?need=130');
    assert.deepEqual([own.offers[0].id, own.offers[0].perBaseMinor, own.offers[0].own, own.offers[0].best], [pack, '7000', true, true]);
    assert.doesNotMatch(JSON.stringify(await compare(other, pack, '?need=130')), /84000|"7000"/);
    // Prices with and without VAT: said, and nothing is called the lowest.
    const { id: base } = (await ok(rival, 'GET', rival.at('price-lists'))).items.find(({ kind }) => kind === 'base');
    await ok(rival, 'PUT', rival.at('price-lists'), { kind: 'base', vat: 'excluded' });
    seen = await compare(other, pack, '?need=130');
    assert.deepEqual([seen.vatDiffers, seen.offers.some((o) => o.best)], [true, false]);
    await ok(rival, 'PUT', rival.at('price-lists'), { kind: 'base', vat: 'included' });
    // Out of stock and other units stand last and are not compared.
    await ok(big, 'PUT', big.at(`listings/${box}`), { availability: 'unavailable' });
    const kilos = await add(big, { sku: 'C-4', sellUnit: 'kg', baseUnit: 'kg', packSize: '1', basePriceMinor: '100' });
    seen = await compare(other, pack, '?need=130');
    assert.deepEqual(Object.fromEntries(seen.offers.map((o) => [o.id, o.state])), { [single]: 'ok', [pack]: 'ok', [box]: 'unavailable', [kilos]: 'other_unit' });
    assert.deepEqual([seen.offers[0].id, seen.offers[0].best], [single, true]);
    assert.ok(base);
    for (const [need, reason] of [['0', /number/], ['abc', /number/], ['1.5', /whole/], ['999999999', null]]) {
      const answer = await call(other, 'GET', other.at(`catalog/${pack}/compare?need=${need}`));
      if (reason) { assert.equal(answer.status, 400); assert.match(JSON.stringify(answer.body), reason); } else assert.ok([200, 400].includes(answer.status), String(answer.status));
    }
    await refuse(409, /not a buyer/, seller, 'GET', seller.at(`catalog/${pack}/compare`));
    await ok(big, 'PUT', big.at(`listings/${kilos}`), { status: 'archived' });
    await refuse(404, /Listing not found/, other, 'GET', other.at(`catalog/${kilos}/compare`));
  });

  const importer = await party('импортёр', { isBuyer: false, isSupplier: true });
  const header = ['Артикул', 'Наименование', 'Категория', 'Единица продажи', 'В упаковке', 'Единица внутри', 'Минимум', 'Кратность', 'Наличие', 'Цена, ₸'];
  const row = (n, change = {}) => { const cells = [`IMP-${n}`, `Мешки ${runId} ${n}`, 'cleaning', 'pack', 10, 'pcs', 1, 1, 'в наличии', `1 ${String(100 + (n % 900)).padStart(3, '0')},50`]; for (const [i, v] of Object.entries(change)) cells[i] = v; return cells; };
  await check('120 mixed rows: every error has its row and nothing is written until the seller decides', async () => {
    const rows = Array.from({ length: 120 }, (_, i) => row(i + 1));
    rows[4][9] = 'дорого'; rows[9][2] = 'Космос'; rows[14][3] = 'бочка'; rows[19][0] = 'IMP-1'; rows[24][7] = 3; rows[29][1] = null; rows[34][9] = null; rows[39][8] = 'может быть';
    const file = xlsx([header, ...rows]);
    const preview = await ok(importer, 'POST', importer.at('imports/preview?vat=included'), file);
    assert.deepEqual(preview.errors.map(({ row: at, field }) => [at, field]).sort((a, b) => a[0] - b[0]),
      [[6, 'price'], [11, 'categoryCode'], [16, 'sellUnit'], [21, 'sku'], [26, 'minQty'], [31, 'nameRu'], [36, 'price'], [41, 'availability']]);
    assert.equal(preview.created, 112);
    const whole = await ok(importer, 'POST', importer.at('imports?vat=included'), file);
    assert.equal(whole.written, false);
    assert.equal((await ok(importer, 'GET', importer.at('listings'))).total, 0);
    assert.deepEqual((await ok(importer, 'GET', importer.at('price-lists'))).items, []);
    const some = await ok(importer, 'POST', importer.at('imports?vat=included&skipErrors=yes'), file);
    assert.deepEqual([some.written, some.created, some.errors.length], [true, 112, 8]);
    const { total, items } = await ok(importer, 'GET', importer.at('listings?q=IMP-2'));
    assert.equal(total, 9); // IMP-2, 20-29 without the two bad rows
    assert.equal(items.find(({ sku }) => sku === 'IMP-2').basePrices[0].priceMinor, '110250');
  });

  await check('a second import updates by SKU; undo brings the old prices back unless the goods changed since', async () => {
    const again = await ok(importer, 'POST', importer.at('imports'), xlsx([header, row(1, { 9: '900' }), row(500)]));
    assert.deepEqual([again.created, again.updated], [1, 1]);
    const price = async () => (await ok(importer, 'GET', importer.at('listings?q=IMP-1'))).items.find(({ sku }) => sku === 'IMP-1');
    assert.equal((await price()).basePrices[0].priceMinor, '90000');
    await refuse(404, /Import not found/, seller, 'POST', seller.at(`imports/${again.id}/undo`));
    await ok(importer, 'POST', importer.at(`imports/${again.id}/undo`));
    assert.equal((await price()).basePrices[0].priceMinor, '110150');
    assert.equal((await ok(importer, 'GET', importer.at('listings?q=IMP-500'))).total, 0);
    await refuse(409, /already_undone/, importer, 'POST', importer.at(`imports/${again.id}/undo`));
    const third = await ok(importer, 'POST', importer.at('imports'), xlsx([header, row(2, { 9: '700' })]));
    const changed = (await ok(importer, 'GET', importer.at('listings?q=IMP-2'))).items.find(({ sku }) => sku === 'IMP-2');
    await ok(importer, 'PUT', importer.at(`listings/${changed.id}`), { availability: 'to_order' });
    await refuse(409, /changed_since/, importer, 'POST', importer.at(`imports/${third.id}/undo`));
  });

  await check('unknown headers can be matched by hand; bad files are refused', async () => {
    const odd = xlsx([['Код1', 'Что', 'Ед', 'Сколько'], ['ODD-1', `Швабра ${runId}`, 'pcs', 1500]]);
    const preview = await ok(importer, 'POST', importer.at('imports/preview'), odd);
    assert.deepEqual(preview.missing, ['sku', 'nameRu', 'sellUnit', 'price', 'categoryCode']);
    assert.deepEqual(preview.headers, ['Код1', 'Что', 'Ед', 'Сколько']);
    const done = await ok(importer, 'POST', importer.at('imports?category=cleaning&columns=sku:0,nameRu:1,sellUnit:2,price:3'), odd);
    assert.equal(done.created, 1);
    await refuse(400, /columns/, importer, 'POST', importer.at('imports?columns=id:0'), odd);
    await refuse(400, /unreadable/, importer, 'POST', importer.at('imports'), new Uint8Array(200).fill(7));
    await refuse(400, /unreadable/, importer, 'POST', importer.at('imports'), xlsx([header, ...Array.from({ length: 1001 }, (_, i) => row(i))]));
    await refuse(413, null, importer, 'POST', importer.at('imports'), new Uint8Array(600 * 1024));
    await refuse(400, /Content-Type/, importer, 'POST', importer.at('imports'), { a: 1 });
    await refuse(409, /not a supplier/, shop, 'POST', shop.at('imports'), odd);
  });

  await check('the same price list as CSV gives the same result in every usual encoding and separator', async () => {
    const line = (cells, by) => cells.map((v) => { const s = v === null ? '' : String(v); return s.includes(by) || /["\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; }).join(by);
    const csv = (rows, by = ';', end = '\r\n') => rows.map((cells) => line(cells, by)).join(end) + end;
    const csvType = { 'Content-Type': 'text/csv' };
    const cp1251 = (text) => Buffer.from([...text].map((c) => { const n = c.charCodeAt(0); return n < 128 || n === 160 ? n : c === 'ё' ? 0xb8 : c === '₸' ? 0x3f : n - 0x410 + 0xc0; }));
    const plain = [...header.slice(0, 9), 'Цена'];
    const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    const rows = [row(1, { 1: `Мешки "Прочные"; ${runId}`, 9: '1 250,50' }), row(2, { 9: 'дорого' }), row(3, { 1: `Пакеты, белые ${runId}`, 9: '99' })];
    const files = { 'utf-8 ;': Buffer.from(csv([header, ...rows])), 'utf-8 mark ,': Buffer.from('\ufeff' + csv([header, ...rows], ',', '\n')), 'utf-16 tab': utf16(csv([header, ...rows], '\t')),
      'windows-1251 ;': cp1251(csv([plain, ...rows])), 'named separator': Buffer.from('sep=,\r\n' + csv([header, ...rows], ',')), 'empty lines after': Buffer.from(csv([header, ...rows]) + ';;;;;;;;;\r\n'.repeat(1200)) };
    for (const [name, file] of Object.entries(files)) {
      const who = await party('csv', { isBuyer: false, isSupplier: true });
      const preview = await ok(who, 'POST', who.at('imports/preview?vat=included'), file, csvType);
      assert.deepEqual([preview.created, preview.errors.map(({ row: at, field }) => [at, field])], [2, [[3, 'price']]], name);
      const done = await ok(who, 'POST', who.at('imports?vat=included&skipErrors=yes'), file, csvType);
      assert.deepEqual([done.written, done.created], [true, 2], name);
      const { items } = await ok(who, 'GET', who.at('listings'));
      assert.deepEqual(items.map((i) => [i.sku, i.nameRu, i.basePrices[0].priceMinor]).sort(),
        [['IMP-1', `Мешки "Прочные"; ${runId}`, '125050'], ['IMP-3', `Пакеты, белые ${runId}`, '9900']], name);
    }
    const bad = async (file, reason = /unreadable/) => refuse(400, reason, importer, 'POST', importer.at('imports'), Buffer.from(file), csvType);
    await bad(csv([header, ...Array.from({ length: 1001 }, (_, i) => row(i))]));
    await bad(csv([header]) + '"IMP-9;not closed');
    await bad(csv([Array.from({ length: 33 }, (_, i) => `c${i}`)]));
    await bad('\u0000\u0001 binary');
    await bad(csv([header]), /empty/);
    // A formula is only text, and it is made harmless again when a spreadsheet file is given out.
    const formula = await ok(importer, 'POST', importer.at('imports/preview'), Buffer.from(csv([header, row(700, { 9: '=1+1' })])), csvType);
    assert.deepEqual(formula.errors.map(({ field }) => field), ['price']);
  });

  await check('a thousand rows are imported within the time of one request', async () => {
    const big = await party('большой прайс', { isBuyer: false, isSupplier: true });
    const at = Date.now();
    const done = await ok(big, 'POST', big.at('imports?vat=not_applicable'), xlsx([header, ...Array.from({ length: 1000 }, (_, i) => row(i + 1))]));
    assert.equal(done.created, 1000);
    const took = Date.now() - at;
    assert.ok(took < 15000, `${took} ms`);
    const from = Date.now();
    const page = await ok(shop, 'GET', shop.at('catalog?category=cleaning&page=2'));
    assert.equal(page.items.length, 24);
    console.log(`  import ${took} ms, catalog page ${Date.now() - from} ms`);
    // A busy server: the database keeps the import waiting longer than the two seconds an ordinary request may take.
    await owner.query('BEGIN');
    await owner.query('LOCK TABLE ws_listings IN SHARE MODE');
    const late = ok(big, 'POST', big.at('imports?vat=not_applicable'), xlsx([header, row(5001)]));
    late.catch(() => {});
    await new Promise((resolve) => { setTimeout(resolve, 3000); });
    await owner.query('ROLLBACK');
    assert.equal((await late).created, 1);
    const undo = Date.now();
    await ok(big, 'POST', big.at(`imports/${done.id}/undo`));
    console.log(`  undo of a thousand rows ${Date.now() - undo} ms`);
  });
  console.log(`${count()} PASS`);
} finally {
  api.child.kill();
  await owner.end();
  await app.end();
}
