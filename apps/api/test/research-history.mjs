// TAP-121: the company's own past purchases - the count, the table from accounting, the three sources, joined names, rights, the rollback.
// Invented data only; local database only. Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const { goodsKey, readHistory } = createRequire(import.meta.url)('../dist/research/history/history.js');
const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_RESEARCH_HISTORY_TEST_PORT ?? 3063);
const origin = `http://127.0.0.1:${port}`, runId = randomUUID().slice(0, 8);
const owner = new pg.Client({ connectionString: ownerUrl }), app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }

const bought = (date, priceMinor, supplier, more = {}) => ({ from: 'file', id: date + supplier, name: 'Кабель 3x2,5', supplier, kind: 'own', date, priceMinor: String(priceMinor), per: '1', qty: null, unit: 'm', currency: 'KZT', vat: 'included', delivery: 'excluded', match: 'same', ...more });
await check('the figures: the last price, the change, the lowest, by supplier; a median from five', () => {
  const { items: [x], left } = readHistory([bought('2025-01-10', 40000, 'ТОО «А»'), bought('2025-06-10', 38000, 'ТОО Б'), bought('2026-02-01', 45000, 'тоо а')], {});
  const [s] = x.series;
  assert.deepEqual([x.count, x.first, x.last, left, x.series.length], [3, '2025-01-10', '2026-02-01', 0, 1]);
  assert.deepEqual([s.last.unitMinor, s.previous.unitMinor, s.change, s.lowest.supplier, s.lowest.unitMinor, s.aboveLowest, s.meanMinor, s.medianMinor], ['45000', '38000', 184, 'ТОО Б', '38000', 184, '41000', null]);
  assert.deepEqual(s.suppliers.map((y) => [y.supplier, y.count, y.last.unitMinor, y.lowest.unitMinor]), [['тоо а', 2, '45000', '40000'], ['ТОО Б', 1, '38000', '38000']], 'quotes and letter case do not make another supplier');
  const five = readHistory([1, 2, 3, 4, 100].map((n) => bought(`2025-0${n === 100 ? 5 : n}-01`, n * 100, 'А')), {}).items[0].series[0];
  assert.deepEqual([five.medianMinor, five.meanMinor], ['300', '2200']);
  assert.equal(readHistory([bought('2025-01-01', 50000, 'А'), bought('2025-02-01', 45000, 'А')], {}).items[0].series[0].change, -100);
});
await check('different terms, kinds and currencies are never compared; unknown terms are shown without figures', () => {
  const { items: [x] } = readHistory([bought('2025-01-10', 100, 'А'), bought('2025-02-10', 200, 'А'), bought('2025-03-10', 900, 'А', { vat: 'excluded' }), bought('2025-04-10', 900, 'А', { kind: 'contract' }), bought('2025-05-10', 900, 'А', { currency: 'USD' }),
    bought('2025-06-10', 10, 'А', { vat: 'unknown' }), bought('2025-07-10', 20, 'Б', { vat: 'unknown' })], {});
  assert.equal(x.series.length, 5);
  assert.deepEqual([x.series[0].count, x.series[0].highest.unitMinor], [2, '200']);
  const unknown = x.series.at(-1);
  assert.deepEqual([unknown.comparable, unknown.count, unknown.last.unitMinor, unknown.change, unknown.lowest, unknown.meanMinor, unknown.suppliers], [false, 2, '20', null, null, null, []]);
  const { items, left } = readHistory([bought('2025-01-10', 100, 'А', { match: 'analog' }), bought('2025-01-10', 100, 'А', { match: 'unknown' })], {});
  assert.deepEqual([items, left], [[], 2], 'an equivalent is another goods, an unclear one is not taken for the same');
});
await check('one goods is one spelling: case, spaces, 3х2,5 and 3x2.5; everything else is a different name until a person joins it', () => {
  const key = goodsKey('Кабель ВВГнг  3х2,5', 'm');
  for (const same of ['кабель ввгнг 3x2.5', 'Кабель ВВГнг 3 х 2,5']) assert.equal(goodsKey(same, 'm'), key, same);
  for (const other of [['Кабель ВВГнг 3x1.5', 'm'], ['Кабель ВВГнг 3x2,5', 'kg'], ['Кабель ВВГнг-LS 3x2,5', 'm']]) assert.notEqual(goodsKey(...other), key);
  const { items } = readHistory([bought('2025-01-10', 100, 'А'), bought('2025-02-10', 120, 'Б', { name: 'Кабель силовой 3x2,5' })], { [goodsKey('Кабель силовой 3x2,5', 'm')]: goodsKey('Кабель 3x2,5', 'm') });
  assert.deepEqual([items.length, items[0].name, items[0].names.length, items[0].series[0].change], [1, 'Кабель 3x2,5', 2, 200]);
});

const { goodGtin, likeness, spelling, spendReport } = createRequire(import.meta.url)('../dist/research/history/goods.js');
await check('TAP-142 the same goods: a spelling, a barcode, an article are asked about; another size, unit or maker never', () => {
  for (const same of ['Кабель ВВГнг-LS 3*2,5 мм²', 'кабель ВВГнг-LS 3x2.5мм2', 'ВВГнг-LS 3 х 2,5 кабель']) assert.equal(spelling(same), spelling('Кабель ВВГнг-LS 3×2,5'), same);
  for (const other of ['Кабель ВВГнг-LS 3×1,5', 'Кабель ВВГнг 3×2,5', 'Кабель ВВГнг-LS 4×2,5']) assert.notEqual(spelling(other), spelling('Кабель ВВГнг-LS 3×2,5'), other);
  assert.deepEqual([goodGtin('4006381333931'), goodGtin('4006381333932'), goodGtin('12345')], [true, false, false]);
  const x = (name, card, unit = 'm') => ({ name, unit, card });
  assert.equal(likeness(x('Кабель 3x2,5'), x('кабель 3*2.5 мм2')), 'spelling');
  assert.equal(likeness(x('Кабель 3x2,5'), x('Кабель 3x2,5', undefined, 'kg')), null);
  assert.equal(likeness(x('Кабель', { maker: 'Завод А' }), x('Кабель', { maker: 'Завод Б' })), null, 'the same words, another maker');
  assert.equal(likeness(x('Кабель', { model: 'А-1' }), x('Кабель', { model: 'А-2' })), null, 'another modification');
  assert.equal(likeness(x('Один', { gtin: '4006381333931' }), x('Другой', { gtin: '4006381333931' })), 'gtin');
  assert.equal(likeness(x('Один', { article: 'AB-12' }), x('Другой', { article: 'ab 12' })), null, 'an article without a maker says nothing');
  assert.equal(likeness(x('Один', { article: 'AB-12', maker: 'Завод' }), x('Другой', { article: 'ab 12', maker: 'завод' })), 'article');
});
await check('TAP-144 the summary: only purchases with a quantity, terms apart, a deal of one side is not spending, dearer than usual from three', () => {
  const list = [bought('2025-01-10', 100, 'А', { qty: '10' }), bought('2025-02-10', 110, 'А', { qty: '10' }), bought('2025-03-10', 120, 'Б', { qty: '10' }), bought('2026-01-10', 150, 'Б', { qty: '2.5' }), bought('2026-02-10', 100, 'Б'), bought('2026-03-10', 100, 'Б', { qty: '1', vat: 'excluded' }),
    bought('2026-03-11', 900, 'К', { from: 'klick', kind: 'klick', qty: '5', agreed: false }), bought('2026-03-12', 200, 'К', { from: 'klick', kind: 'klick', qty: '5', agreed: true })];
  const { items } = readHistory(list, {}), x = spendReport(items, { [items[0].key]: { category: 'cables' } }, '2026-01-01', '2026-12-31');
  assert.deepEqual(x.sums, [{ currency: 'KZT', vat: 'included', minor: '1375', count: 2 }, { currency: 'KZT', vat: 'excluded', minor: '100', count: 1 }]);
  assert.deepEqual([x.withoutQty, x.oneSide, x.goods[0].qty, x.categories[0].category], [1, 1, '8.5', 'cables']);
  assert.deepEqual(x.above.map((y) => [y.unitMinor, y.usualMinor, y.overMinor]), [['150', '110', '100']]);
  assert.deepEqual(x.changes.map((y) => [y.beforeMinor, y.nowMinor, y.change]), [['110', '125', 136]]);
  assert.deepEqual(spendReport(items, {}, '2020-01-01', '2020-12-31').sums, []);
});

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`history-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}
const raw = (who, method, path, body) => fetch(origin + path, { method, signal: AbortSignal.timeout(20000), headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined || body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined || body instanceof FormData ? body : JSON.stringify(body) });
const call = async (...args) => { const response = await raw(...args), text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) : undefined }; };
async function company(label, sides = { isBuyer: true, isSupplier: false }) {
  const who = await user(label);
  const made = await call(who, 'POST', '/v1/companies', { legalName: `История ${label} ${runId}`, businessType: 'TOO', ...sides });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const path = `/v1/companies/${made.body.id}/research`;
  return { who, id: made.body.id, path, do: (method, at = '', body = undefined, by = who) => call(by, method, path + at, body),
    send: (id, bytes, { name = 'Предложение на список.pdf', kind = 'offer', by = who } = {}) => { const form = new FormData(); form.append('file', new Blob([bytes]), name); return call(by, 'POST', `${path}/${id}/documents?kind=${kind}`, form); } };
}
async function colleague(of, role) {
  const who = await user(role);
  await owner.query('INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, $3)', [of.id, who.id, role]);
  await owner.query("INSERT INTO service_roles (company_id, service, user_id, role) VALUES ($1, 'rfq', $2, $3) ON CONFLICT DO NOTHING", [of.id, who.id, role]);
  return who;
}

await owner.connect();
await app.connect();
const output = [];
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (chunk) => output.push(chunk));
api.stderr.on('data', (chunk) => output.push(chunk));
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(origin + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
  await owner.query('UPDATE research_settings SET enabled = true');
  await owner.query('UPDATE deal_settings SET enabled = true');
  const buyer = await company('buyer'), other = await company('other'), seller = await company('seller', { isBuyer: false, isSupplier: true });
  const [procurement, sales, viewer] = [await colleague(buyer, 'procurement'), await colleague(buyer, 'sales'), await colleague(buyer, 'viewer')];
  const row = (date, priceMinor, supplier = 'ТОО А', more = {}) => ({ name: 'Гофра 20 мм', supplier, kind: 'own', date, priceMinor: String(priceMinor), qty: '300', unit: 'm', currency: 'KZT', vat: 'included', delivery: 'excluded', ...more });
  const recent = (days) => new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  let key;

  await check('TAP-142 the card belongs to its company; a wrong barcode, a foreign goods and different makers are refused; the summary over the API', async () => {
    const rows = [row('2026-02-01', 41000, 'ТОО К', { name: 'Кабель 3x2,5' }), row('2026-03-01', 42000, 'ТОО К', { name: 'кабель 3*2,5 мм²' })];
    assert.equal((await buyer.do('POST', '/history', { rows })).status, 200);
    const [a, b] = [goodsKey('Кабель 3x2,5', 'm'), goodsKey('кабель 3*2,5 мм²', 'm')], card = (goods, body, by = buyer) => by.do('PUT', `/history/${goods}/card`, body);
    assert.equal((await buyer.do('GET', `/history/${a}`)).body.others.find((x) => x.key === b).like, 'spelling');
    assert.equal((await card(a, { maker: 'Завод А', article: 'K-1', gtin: '4006381333931', category: 'no-such', params: [{ name: 'Сечение', value: '2,5 мм²' }] })).status, 400);
    assert.equal((await card(a, { gtin: '4006381333932' })).body.field, 'gtin');
    assert.equal((await card(a, { maker: 'Завод А', article: 'K-1', gtin: '4006381333931', params: [{ name: 'Сечение', value: '2,5 мм²' }] })).status, 200);
    assert.equal((await card(b, { maker: 'Завод Б' })).status, 200);
    assert.equal((await buyer.do('GET', `/history/${a}`)).body.others.find((x) => x.key === b).like, undefined);
    assert.equal((await buyer.do('PUT', `/history/${b}/same`, { as: a })).status, 409);
    assert.equal((await other.do('PUT', `/history/${a}/card`, {})).status, 404);
    for (const who of [sales, viewer]) assert.ok([403, 404].includes((await buyer.do('PUT', `/history/${a}/card`, {}, who)).status));
    for (const path of ['/history', `/history/${a}`, '/history/report?from=2026-01-01']) assert.ok([403, 404].includes((await buyer.do('GET', path, undefined, other.who)).status), path);
    assert.doesNotMatch(JSON.stringify((await other.do('GET', '/history')).body), /Завод/);
    const x = await buyer.do('GET', '/history/report?from=2026-01-01&to=2026-12-01');
    assert.deepEqual([x.status, x.body.sums], [200, [{ currency: 'KZT', vat: 'included', minor: '24900000', count: 2 }]]);
    for (const bad of ['', '?from=2026-02-30', '?from=2026-05-01&to=2026-04-01', '?from=2099-01-01']) assert.equal((await buyer.do('GET', '/history/report' + bad)).status, 400, bad);
    await assert.rejects(app.query('SELECT * FROM goods_cards'), { code: '42501' });
    // Left as it was for the checks below.
    await owner.query('DELETE FROM goods_cards'); await owner.query("DELETE FROM past_purchases WHERE supplier = 'ТОО К'");
  });

  await check('a table is added once, however many times it is sent', async () => {
    const rows = [row('2025-03-01', 9500), row('2025-09-01', 9000, 'ТОО Б'), row('2026-01-15', 9900)];
    assert.deepEqual((await buyer.do('POST', '/history', { rows }, procurement)).body, { added: 3, known: 0 });
    assert.deepEqual((await buyer.do('POST', '/history', { rows: [...rows.map((x) => ({ ...x, name: x.name.toUpperCase(), qty: '300.0' })), row('2026-02-01', 9900)] })).body, { added: 1, known: 3 });
    const { items, left } = (await buyer.do('GET', '/history')).body;
    assert.deepEqual([items.length, left, items[0].count, items[0].main.lowest, items[0].main.change, items[0].main.entries], [1, 0, 4, { unitMinor: '9000', date: '2025-09-01', supplier: 'ТОО Б' }, 0, undefined]);
    key = items[0].key;
    const x = (await buyer.do('GET', `/history/${key}`)).body;
    assert.deepEqual(x.series[0].entries.map((y) => [y.date, y.unitMinor, y.qty]), [['2026-02-01', '9900', '300'], ['2026-01-15', '9900', '300'], ['2025-09-01', '9000', '300'], ['2025-03-01', '9500', '300']]);
  });
  await check('a wrong row is named and nothing of its part is added', async () => {
    const tomorrow = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
    for (const [bad, field] of [[{ date: tomorrow }, 'date'], [{ priceMinor: '0' }, 'priceMinor'], [{ kind: 'offer' }, 'kind'], [{ unit: 'mile' }, 'unit'], [{ supplier: '' }, 'supplier'], [{ name: 'x' }, 'name'], [{ vat: 'yes' }, 'vat'], [{ qty: '-5' }, 'offered'], [{ currency: 'GBP' }, 'currency'], [{ company: other.id }, 'company']]) {
      const answer = await buyer.do('POST', '/history', { rows: [row('2024-01-01', 1), row('2024-01-02', 1, 'ТОО А', bad)] });
      assert.deepEqual([answer.status, answer.body.field], [400, `rows.2.${field}`], JSON.stringify(answer.body));
    }
    assert.equal((await buyer.do('POST', '/history', { rows: [] })).status, 400);
    assert.equal((await buyer.do('POST', '/history', { rows: Array(101).fill(row('2024-01-01', 1)) })).status, 400);
    assert.equal((await buyer.do('GET', '/history')).body.items[0].count, 4);
  });
  await check('TAP-207: isolated quote history, corrections, validation, and stale delete', async () => {
    const at = '/history/trends';
    const row = { supplier:'Test', sku:'X', title:'Item', unit:'pcs', brand:'', amount:'123', tier:'Test' };
    const data = { date:'2025-01-01', terms:'Test', rows:[row] };
    for (const who of [viewer, sales, other.who]) {
      assert.ok([403,404].includes((await buyer.do('GET',at,undefined,who)).status));
      assert.ok([403,404].includes((await buyer.do('PUT',at,data,who)).status));
    }
    for (const bad of [{ date:'2099-01-01' },{ terms:'' },{ rows:[row,row] },{ rows:[{ ...row,amount:'0' }] }]) {
      assert.equal((await buyer.do('PUT',at,{ ...data,...bad })).status,400);
    }
    assert.equal((await buyer.do('PUT',at,data,procurement)).body.written,1);
    assert.equal((await buyer.do('PUT',at,data)).body.written,0);
    const list = async () => (await buyer.do('GET',at)).body.rows;
    const [old] = await list();
    assert.deepEqual((await other.do('GET',at)).body.rows,[]);
    assert.equal((await buyer.do('PUT',at,{ ...data,rows:[{ ...row,amount:'321' }] })).body.written,1);
    await buyer.do('DELETE',at + '/' + old.id);
    const [fresh] = await list();
    assert.equal(fresh.amount,'321');
    assert.notEqual(old.id,fresh.id);
    await other.do('DELETE',at + '/' + fresh.id);
    assert.equal((await list()).length,1);
    assert.equal((await buyer.do('DELETE',at + '/' + fresh.id)).status,204);
    assert.deepEqual(await list(),[]);
  });

  await check('TAP-206: private, reversible decisions independent of order and price', async () => {
    const at = '/history/matches';
    const left = { supplier: 'One', sku: 'A', title: 'Test 125', brand: '', unit: 'pcs' };
    const right = { ...left, supplier: 'Two', sku: 'B' };
    const pair = { kind: 'same', left, right };
    for (const who of [viewer, sales, other.who]) {
      for (const method of ['GET', 'PUT']) assert.ok([403, 404].includes((await buyer.do(method, at, method === 'PUT' ? pair : undefined, who)).status));
    }
    for (const change of [{ price: 10 }, { unit: 'kg' }, { supplier: 'ONE' }]) {
      assert.equal((await buyer.do('PUT', at, { ...pair, right: { ...right, ...change } })).status, 400);
    }
    const made = await buyer.do('PUT', at, pair, procurement);
    assert.equal(made.status, 200);
    const { id } = made.body;
    assert.ok(id);
    assert.equal((await buyer.do('PUT', at, { ...pair, left: right, right: left })).body.id, id);
    assert.equal((await buyer.do('PUT', at, { ...pair, kind: 'analog' })).status, 409);
    assert.deepEqual((await other.do('GET', at)).body.matches, []);
    await other.do('DELETE', at + '/' + id);
    assert.deepEqual((await buyer.do('GET', at)).body.matches, [{ ...pair, id }]);
    assert.equal((await buyer.do('DELETE', at + '/' + id)).status, 204);
    assert.deepEqual((await buyer.do('GET', at)).body.matches, []);
  });

  await check('rights: another company, a supplier and the sales side see nothing; a viewer only looks; the tables are closed', async () => {
    const id = (await buyer.do('GET', `/history/${key}`)).body.series[0].entries[0].id;
    assert.deepEqual((await other.do('GET', '/history')).body, { left: 0, items: [] });
    assert.equal((await other.do('GET', `/history/${key}`)).status, 404);
    assert.equal((await other.do('DELETE', `/history/records/${id}`)).status, 404);
    assert.equal((await other.do('PUT', `/history/${key}/same`, { as: null })).status, 404);
    assert.equal((await seller.do('GET', '/history')).status, 409);
    assert.ok([403, 404].includes((await buyer.do('GET', '/history', undefined, other.who)).status));
    assert.equal((await buyer.do('GET', '/history', undefined, sales)).status, 403);
    assert.equal((await buyer.do('GET', '/history', undefined, viewer)).status, 200);
    for (const [method, at, body] of [['POST', '/history', { rows: [row('2024-01-01', 1)] }], ['DELETE', `/history/records/${id}`], ['PUT', `/history/${key}/same`, { as: null }]]) assert.equal((await buyer.do(method, at, body, viewer)).status, 403, at);
    for (const table of ['past_purchases', 'past_purchase_names']) await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/, table);
    await assert.rejects(app.query('SELECT purchase_history()'));
  });
  await check('names are joined and separated by a person; other units cannot be joined', async () => {
    await buyer.do('POST', '/history', { rows: [row('2026-03-01', 8800, 'ТОО Б', { name: 'Труба гофрированная 20 мм' }), row('2026-03-02', 100, 'ТОО Б', { name: 'Гофра 20 мм', unit: 'kg' })] });
    const items = (await buyer.do('GET', '/history')).body.items, pipe = items.find((x) => x.name.startsWith('Труба')).key, heavy = items.find((x) => x.unit === 'kg').key;
    assert.deepEqual((await buyer.do('GET', `/history/${key}`)).body.others.map((x) => x.key), [pipe]);
    assert.equal((await buyer.do('PUT', `/history/${pipe}/same`, { as: heavy })).status, 400);
    assert.equal((await buyer.do('PUT', `/history/${pipe}/same`, { as: pipe })).status, 400);
    assert.equal((await buyer.do('PUT', `/history/${pipe}/same`, { as: 'f'.repeat(32) })).status, 404);
    assert.deepEqual((await buyer.do('PUT', `/history/${pipe}/same`, { as: key })).body, { key });
    const joined = (await buyer.do('GET', `/history/${pipe}`)).body;
    assert.deepEqual([joined.key, joined.name, joined.count, joined.series[0].lowest.unitMinor, joined.names.length], [key, 'Гофра 20 мм', 5, '8800', 2]);
    assert.equal((await buyer.do('PUT', `/history/${key}/same`, { as: pipe })).status, 404, 'no circle of names');
    assert.equal((await buyer.do('PUT', `/history/${pipe}/same`, { as: null })).status, 200);
    assert.equal((await buyer.do('GET', `/history/${key}`)).body.count, 4);
  });
  await check('researches give their own purchases and contracts; the history gives its prices to a research of the same goods', async () => {
    const price = (kind, days, priceMinor, more = {}) => ({ kind, source: 'ТОО В', date: recent(days), priceMinor, qty: '100', unit: 'm', vat: 'included', delivery: 'excluded', match: 'same', ...more });
    const made = await buyer.do('POST', '', { title: 'гофра  20 мм', categoryCode: 'cables', context: 'state', need: { qty: '10', unit: 'm' }, spec: { lines: [] }, basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 },
      prices: [price('own', 5, '850000'), price('contract', 6, '900000'), price('offer', 1, '100'), price('own', 4, '100', { match: 'unknown' }), price('own', 3, '100', { skip: 'ошибка' })] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const x = (await buyer.do('GET', `/history/${key}`)).body, all = x.series.flatMap((y) => y.entries).filter((y) => y.from === 'research');
    assert.deepEqual(all.map((y) => [y.kind, y.unitMinor]).sort(), [['contract', '9000'], ['own', '8500']], 'the price of a hundred is counted for one');
    assert.equal((await buyer.do('GET', '/history')).body.left, 1);
    const past = (await buyer.do('GET', `/${made.body.id}/past`)).body.items;
    assert.deepEqual([past.length, past[0].price.priceMinor, past[0].price.kind, past[0].research], [4, '9900', 'own', x.name]);
    assert.equal((await buyer.do('PUT', `/${made.body.id}/archive`, { archived: true })).status, 200);
    assert.equal((await buyer.do('GET', `/history/${key}`)).body.count, 4);
  });
  await check('a chosen offer of Klick comes only after the buyer has said it did buy; the final price is not claimed', async () => {
    const day = 86400_000, own = (of, method, path, body) => call(of.who, method, `/v1/companies/${of.id}/${path}`, body);
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [buyer.id]);
    await owner.query('COMMIT');
    for (const x of [buyer, seller]) assert.equal((await own(x, 'PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' })).status, 200);
    assert.equal((await own(seller, 'PUT', 'supplier-profile', { categories: ['cables'] })).status, 200);
    const made = await own(buyer, 'POST', 'requests', { title: `Гофра и лоток ${runId}`, categoryCode: 'cables', neededBy: recent(-14), offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Гофра 20 мм', qty: '100', unit: 'm' }, { name: 'Лоток', qty: '5', unit: 'm' }] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const request = made.body.id;
    assert.equal((await own(buyer, 'POST', `requests/${request}/publish`, {})).body.status, 'open');
    const sent = await own(seller, 'PUT', `feed/${request}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), requestRevision: 1,
      items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '8700' }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '5000', analog: true, analogNote: 'Другой лоток' }] });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    // The choice itself is checked by its own suite; here is only what it leaves behind.
    const { rows: [offer] } = await owner.query('SELECT o.id, v.total_minor FROM offers o JOIN offer_versions v ON v.offer_id = o.id AND v.version_no = o.current_version WHERE o.request_id = $1', [request]);
    await owner.query('INSERT INTO request_selections (request_id, offer_id, offer_version, supplier_company_id, total_minor, selected_by, buyer_consent_at) VALUES ($1, $2, 1, $3, $4, $5, now())', [request, offer.id, seller.id, offer.total_minor, buyer.who.id]);
    const klick = async () => (await buyer.do('GET', `/history/${key}`)).body.series.filter((x) => x.kind === 'klick');
    assert.deepEqual(await klick(), []);
    await owner.query("UPDATE request_selections SET purchase_outcome = 'purchased', outcome_at = now() WHERE request_id = $1", [request]);
    const [x] = await klick();
    assert.deepEqual([x.entries.length, x.vat, x.delivery, x.last.unitMinor, x.entries[0].qty, x.entries[0].id, x.entries[0].agreed], [1, 'included', 'included', '8700', '100', request, false]);
    assert.ok(x.last.supplier.includes('История seller'));
    assert.equal((await buyer.do('GET', '/history')).body.left, 1, 'an equivalent is not the goods that was asked for');
    assert.deepEqual((await other.do('GET', '/history')).body.items, []);
  });
  await check('one purchase is deleted; the limit holds; switched off, nothing is there', async () => {
    const x = (await buyer.do('GET', `/history/${key}`)).body, id = x.series.flatMap((y) => y.entries).find((y) => y.from === 'file').id;
    assert.equal((await buyer.do('DELETE', `/history/records/${id}`)).status, 204);
    assert.equal((await buyer.do('DELETE', `/history/records/${id}`)).status, 404);
    await owner.query("INSERT INTO past_purchases (company_id, name, supplier, kind, bought_on, price_minor, unit_code, currency, vat, delivery, mark, created_by) SELECT $1, 'Товар ' || n, 'ТОО А', 'own', '2025-01-01', n, 'm', 'KZT', 'included', 'excluded', sha256(n::text::bytea), $2 FROM generate_series(1, 5000) n", [other.id, other.who.id]);
    const full = await other.do('POST', '/history', { rows: [row('2025-03-01', 1)] });
    assert.deepEqual([full.status, full.body.message], [409, 'Too many purchases']);
    const at = Date.now();
    assert.equal((await other.do('GET', '/history')).body.items.length, 5000);
    assert.ok(Date.now() - at < 3000, `the whole history came in ${Date.now() - at} ms`);
    await owner.query('UPDATE research_settings SET enabled = false');
    assert.equal((await buyer.do('GET', '/history')).status, 404);
    await owner.query('UPDATE research_settings SET enabled = true');
  });
  await check('the rollback takes back exactly this and runs again; researches and requests stay', async () => {
    const count = async () => (await owner.query('SELECT (SELECT count(*)::int FROM researches) AS r, (SELECT count(*)::int FROM purchase_requests) AS q')).rows[0], before = await count();
    await owner.query('BEGIN');
    try {
      await owner.query(readFileSync('migrations/rollback/129_supplier_quotes.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/129_supplier_quotes.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/128_catalog_matches.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/128_catalog_matches.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/111_goods_cards.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/105_purchase_history.down.sql', 'utf8'));
      assert.equal((await owner.query("SELECT to_regclass('past_purchases') AS x")).rows[0].x, null);
      assert.deepEqual(await count(), before);
      await owner.query(readFileSync('migrations/105_purchase_history.sql', 'utf8'));
    } finally { await owner.query('ROLLBACK'); }
  });
  assert.doesNotMatch(Buffer.concat(output).toString(), /Гофра|Труба гофр/, 'what was bought is not in the log');
} finally {
  api.kill();
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await owner.query('UPDATE deal_settings SET enabled = false').catch(() => {});
  await owner.end();
  await app.end();
}
console.log(`research-history: ${passed} checks passed`);
