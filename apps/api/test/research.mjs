// TAP-104: market research of a buyer: the count of prices, versions, rights, files. Synthetic data only; local database only.
// Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const { countRange, findWarnings, lineState, unitPrice } = createRequire(import.meta.url)('../dist/research/range.js');
const { compareEquivalents, fits } = createRequire(import.meta.url)('../dist/research/equivalents.js');
const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_RESEARCH_TEST_PORT ?? 3040);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`research-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}
const raw = (who, method, path, body) => fetch(origin + path, { method, signal: AbortSignal.timeout(15000),
  headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
async function call(who, method, path, body) {
  const response = await raw(who, method, path, body);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
async function company(label, sides) {
  const who = await user(label);
  const made = await call(who, 'POST', '/v1/companies', { legalName: `Исследование ${label} ${runId}`, businessType: 'TOO', ...sides });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id;
  return { who, id, path: `/v1/companies/${id}/research`, do: (method, path = '', body = undefined, by = who) => call(by, method, `/v1/companies/${id}/research${path}`, body) };
}
async function colleague(of, role) {
  const who = await user(role);
  await owner.query('INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, $3)', [of.id, who.id, role]);
  await owner.query("INSERT INTO service_roles (company_id, service, user_id, role) VALUES ($1, 'rfq', $2, $3) ON CONFLICT DO NOTHING", [of.id, who.id, role]);
  return who;
}

const today = '2026-12-27';
const basis = { vat: 'included', delivery: 'excluded', maxAgeDays: 180 };
const need = { qty: '100', unit: 'm' };
const price = (priceMinor, extra = {}) => ({ kind: 'offer', source: `Поставщик ${priceMinor}`, date: '2026-12-01', priceMinor: String(priceMinor), qty: '1', unit: 'm', vat: 'included', delivery: 'excluded', match: 'same', ...extra });

await check('the price of a unit: packs, thousandths and half a tiyn up', () => {
  assert.equal(unitPrice('125000', '100'), 1250n);
  assert.equal(unitPrice('100', '3'), 33n);
  assert.equal(unitPrice('5', '2'), 3n);
  assert.equal(unitPrice('1000', '0.125'), 8000n);
});

await check('minimum, median and maximum; under five prices there is no median', () => {
  const five = countRange([500, 100, 300, 200, 400].map((x) => price(x)), basis, need, today).ranges[0];
  assert.deepEqual([five.count, five.enough, five.minMinor, five.medianMinor, five.maxMinor], [5, true, '100', '300', '500']);
  assert.deepEqual(five.budget, { minMinor: '10000', medianMinor: '30000', maxMinor: '50000' });
  assert.equal(countRange([100, 200, 300, 401, 500, 600].map((x) => price(x)), basis, need, today).ranges[0].medianMinor, '351', 'an even number: the middle of two');
  const four = countRange([100, 200, 300, 400].map((x) => price(x)), basis, need, today).ranges[0];
  assert.deepEqual([four.enough, four.medianMinor, four.budget.medianMinor, four.minMinor, four.maxMinor], [false, null, null, '100', '400']);
  assert.deepEqual(countRange([], basis, need, today).ranges, []);
});

await check('what cannot be compared stays out, each with its reason; nothing is converted', () => {
  const rows = [
    price(100), price(100), price(100, { source: ' поставщик  100'.trim() }), price(110, { unit: 'kg' }), price(120, { match: 'unknown' }), price(130, { match: 'analog' }), price(140, { vat: 'unknown' }),
    price(150, { vat: 'excluded' }), price(160, { delivery: 'included' }), price(170, { delivery: 'unknown' }), price(180, { date: '2026-06-30' }), price(185, { date: '2026-06-29' }), price(190, { skip: 'опечатка в прайсе' }),
  ];
  const counted = countRange(rows, basis, need, today);
  assert.deepEqual(counted.rows.map((x) => x.reason ?? 'used'),
    ['used', 'duplicate', 'duplicate', 'unit', 'match_unknown', 'analog', 'vat', 'vat', 'delivery', 'delivery', 'used', 'old', 'manual']);
  assert.equal(counted.ranges[0].count, 2);
  assert.deepEqual(countRange(rows, basis, need, today), counted, 'the same observations give the same answer');
});

await check('offers, contracts and plans are never one row; an outlier is marked and stays', () => {
  const mixed = countRange([price(100), price(900, { kind: 'plan' }), price(500, { kind: 'contract' })], basis, need, today).ranges;
  assert.deepEqual(mixed.map((x) => [x.kind, x.count, x.minMinor]), [['offer', 1, '100'], ['contract', 1, '500'], ['plan', 1, '900']]);
  const wild = countRange([100, 101, 102, 103, 104, 9000].map((x) => price(x)), basis, need, today);
  assert.deepEqual(wild.rows.map((x) => Boolean(x.outlier)), [false, false, false, false, false, true]);
  assert.deepEqual([wild.ranges[0].outliers, wild.ranges[0].count, wild.ranges[0].maxMinor], [1, 6, '9000']);
});

await check('a characteristic without a source is not taken for checked; standards and makes are pointed out', () => {
  const line = (name, value, extra = {}) => ({ name, value, must: true, origin: 'need', ...extra });
  assert.equal(lineState(line('Сечение', '2,5', { origin: 'source' })), 'unverified');
  assert.equal(lineState(line('Сечение', '2,5', { origin: 'source', source: 'Паспорт изделия' })), 'unverified', 'no date of the check');
  assert.equal(lineState(line('Сечение', '2,5', { origin: 'source', source: 'Паспорт изделия', checkedOn: '2026-12-01' })), 'source');
  assert.equal(lineState(line('Сечение', '')), 'unverified');
  const found = findWarnings({ need: { purpose: 'Склад', neededBy: '2027-01-10' }, prices: [price(100)], spec: { lines: [
    line('Стандарт', 'ГОСТ Р 31996'), line('Стандарт', 'СТ РК 1234', { origin: 'source', source: 'adilet.zan.kz', checkedOn: '2026-12-01' }), line('Марка', 'ВВГнг'), line('Сечение', ''), line('Цвет', 'серый', { origin: 'unverified' }), line('Длина', '100') ] } });
  assert.deepEqual(found.map((x) => [x.code, x.line]), [['standard', 1], ['brand', 3], ['empty', 4], ['unverified', 5]]);
  assert.deepEqual(findWarnings({ need: {}, spec: { lines: [] }, prices: [] }).map((x) => x.code), ['no_purpose', 'no_needed_by', 'no_spec', 'no_prices']);
});

await check('equivalents: silence is not a match, a number that does not fit is not one either', async () => {
  const lines = [{ value: '16', unit: 'А' }, { value: 'не менее 230', unit: 'В' }, { value: 'медь' }, { value: '' }];
  const states = (answers) => compareEquivalents(lines, [{ name: 'x', answers }])[0];
  assert.deepEqual(states([]), ['unknown', 'unknown', 'unknown', 'unasked']);
  assert.deepEqual(states([{ line: 1, meets: true, value: '16' }, { line: 2, meets: true, value: '400 В' }, { line: 3, meets: true, value: 'медь' }, { line: 4, meets: true }]), ['meets', 'meets', 'meets', 'unasked']);
  assert.deepEqual(states([{ line: 1, meets: true, value: '10 А' }, { line: 2, meets: true, value: '220' }, { line: 3, meets: false, value: 'алюминий' }]), ['check', 'check', 'differs', 'unasked']);
  // The page of requests compares numbers by the same rule.
  const page = await import('data:text/javascript;base64,' + readFileSync('../rfq-web/specs.js').toString('base64'));
  for (const [asked, given] of [['ток: 16 А', '16 А'], ['ток: 16 А', '10 А'], ['ток: 16 А', '16000 мА'], ['вес: не более 2,5 кг', '2.4 кг'], ['вес: не более 2,5 кг', '3 кг'], ['сечение: 1,5 мм²', '1,5 мм2'], ['цвет: белый', 'белый'], ['масса: 1 200 кг', '1200 кг'], ['ток: ≥ 5 А', ''],
    ['напряжение: 220-240 В', '230 В'], ['напряжение: от 220 до 240 В', '250 В'], ['температура: -40 до 50 °C', '20 °C'], ['вес: 2,5–3 кг', '3 кг'], ['ток: 20-10 А', '15 А'], ['ток: 10-20 А', '15 В']]) assert.equal(fits(asked, given), page.fits(asked, given), `${asked} / ${given}`);
  // TAP-141: a range is two numbers in order with one unit; what is not one is left to people.
  assert.deepEqual([fits('U: 220-240 В', '230 В'), fits('U: 220-240 В', '240 В'), fits('U: от 220 до 240 В', '250 В'), fits('t: -40 до 50 °C', '20 °C'), fits('I: 20-10 А', '15 А'), fits('I: 10-20 А', '15 В')], [true, true, false, null, null, null]);
});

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
  const buyer = await company('buyer', { isBuyer: true, isSupplier: true });
  const other = await company('other', { isBuyer: true, isSupplier: false });
  const seller = await company('seller', { isBuyer: false, isSupplier: true });
  const [procurement, sales, viewer] = [await colleague(buyer, 'procurement'), await colleague(buyer, 'sales'), await colleague(buyer, 'viewer')];
  const recent = new Date(Date.now() - 20 * 86400_000).toISOString().slice(0, 10);
  const now = (x, extra) => price(x, { date: recent, ...extra });
  const draft = { title: 'Кабель для склада', categoryCode: 'cables', context: 'state', need: { purpose: 'Освещение склада', qty: '600', unit: 'm' }, basis,
    spec: { lines: [{ name: 'Сечение', value: '2,5', unit: 'мм²', must: true, origin: 'need' }, { name: 'Стандарт', value: 'ГОСТ 31996', must: true, origin: 'system' }] },
    prices: [now(41500), now(39800), now(43000, { source: '=HYPERLINK("x")' }), now(40000), now(42000), now(90000, { vat: 'unknown' })] };

  await check('off by default: no address answers and the site is not told of it', async () => {
    assert.equal((await buyer.do('GET')).status, 404);
    assert.equal((await buyer.do('POST', '', draft)).status, 404);
    assert.equal((await call(buyer.who, 'GET', '/v1/companies')).body.research, false);
    await owner.query('UPDATE research_settings SET enabled = true');
    assert.equal((await call(buyer.who, 'GET', '/v1/companies')).body.research, true);
  });

  let made;
  await check('a research is created and counted on the server; a wrong field is named', async () => {
    const answer = await buyer.do('POST', '', draft, procurement);
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    made = answer.body;
    const [range] = made.result.ranges;
    assert.deepEqual([range.count, range.minMinor, range.medianMinor, range.maxMinor, range.budget.medianMinor], [5, '39800', '41500', '43000', '24900000']);
    assert.equal(made.result.rows[5].reason, 'vat');
    assert.deepEqual(made.result.warnings.filter((x) => x.code !== 'missing').map((x) => x.code), ['no_needed_by', 'standard']);
    assert.equal(made.result.warnings.filter((x) => x.code === 'missing').length, 7, 'what is usually asked for in this section');
    for (const [change, field] of [[{ title: 'x' }, 'title'], [{ context: 'other' }, 'context'], [{ categoryCode: 'nothing' }, 'categoryCode'], [{ need: { qty: '0', unit: 'm' } }, 'qty'], [{ need: { qty: '1', unit: 'zz' } }, 'unit'],
      [{ prices: [now(1, { date: '2999-01-01' })] }, 'prices.1.date'], [{ prices: [now(1, { priceMinor: '0' })] }, 'prices.1.priceMinor'], [{ prices: Array(201).fill(now(1)) }, 'prices'], [{ extra: 1 }, 'body.extra'],
      [{ spec: { lines: [{ name: 'x', value: '1', must: true, origin: 'approved' }] } }, 'spec.1.origin']]) {
      const bad = await buyer.do('POST', '', { ...draft, ...change });
      assert.deepEqual([bad.status, bad.body.field], [400, field], JSON.stringify(bad.body));
    }
  });

  await check('rights: another company, a supplier, a sales manager and a guest see nothing; a viewer only reads', async () => {
    assert.equal((await other.do('GET', `/${made.id}`)).status, 404, 'a known id opens nothing in another company');
    assert.equal((await other.do('PUT', `/${made.id}`, { ...draft, revision: 1 })).status, 404);
    assert.equal((await call(other.who, 'GET', `${buyer.path}/${made.id}`)).status, 404, 'a stranger in the address of the company');
    assert.equal((await call(null, 'GET', `${buyer.path}/${made.id}`)).status, 401);
    assert.equal((await seller.do('GET')).status, 409, 'a supplier has no research');
    for (const [method, path, body] of [['GET', ''], ['GET', `/${made.id}`], ['POST', '', draft], ['PUT', `/${made.id}`, { ...draft, revision: 1 }], ['POST', `/${made.id}/versions`, { revision: 1 }]]) {
      assert.equal((await buyer.do(method, path, body, sales)).status, 403, `sales ${method} ${path}`);
    }
    assert.equal((await buyer.do('GET', `/${made.id}`, undefined, viewer)).status, 200);
    assert.equal((await buyer.do('PUT', `/${made.id}`, { ...draft, revision: 1 }, viewer)).status, 403);
    for (const table of ['researches', 'research_versions', 'research_remarks', 'research_settings']) await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/, table);
    await assert.rejects(app.query('SELECT research_own($1)', [made.id]), /permission denied/);
  });

  await check("a colleague's change is not overwritten; the same content saved twice changes nothing", async () => {
    const saved = await buyer.do('PUT', `/${made.id}`, { ...draft, title: 'Кабель для нового склада', revision: 1 });
    assert.deepEqual([saved.status, saved.body.revision], [200, 2]);
    const late = await buyer.do('PUT', `/${made.id}`, { ...draft, title: 'Другое', revision: 1 }, procurement);
    assert.deepEqual([late.status, late.body.message], [409, 'Research changed by a colleague']);
    assert.equal((await buyer.do('PUT', `/${made.id}`, { ...draft, title: 'Кабель для нового склада', revision: 1 })).body.revision, 2);
  });

  await check('TAP-154: a description is read for the company only, and nothing is kept', async () => {
    const body = { categoryCode: 'breakers', text: 'Автомат 1P C16 6кА', lines: [{ name: 'Число полюсов', value: '3', unit: '' }] };
    const count = async () => (await owner.query('SELECT count(*)::int AS n FROM researches')).rows[0].n, before = await count();
    const found = await buyer.do('POST', '/describe', body);
    assert.equal(found.status, 200, JSON.stringify(found.body));
    assert.deepEqual(found.body.items.map((x) => x.state), ['new', 'other', 'new', 'new']);
    assert.equal(await count(), before);
    for (const [wrong, field] of [[{ ...body, text: '' }, 'text'], [{ ...body, text: 'x'.repeat(4001) }, 'text'], [{ ...body, lines: Array(61).fill({ name: 'x', value: 'y' }) }, 'lines'], [{ ...body, lines: [{ name: 5 }] }, 'lines.1.name'], [{ ...body, extra: 1 }, 'body.extra']]) {
      const refused = await buyer.do('POST', '/describe', wrong);
      assert.deepEqual([refused.status, refused.body.field], [400, field]);
    }
    assert.ok([403, 404].includes((await buyer.do('POST', '/describe', body, other.who)).status), 'a stranger');
    assert.ok([401, 403].includes((await call(null, 'POST', `${buyer.path}/describe`, body)).status), 'nobody signed in');
  });

  await check('a regulated purchase never becomes a commercial one, and nothing of it is in the requests', async () => {
    const turned = await buyer.do('PUT', `/${made.id}`, { ...draft, context: 'commercial', revision: 2 });
    assert.deepEqual([turned.status, turned.body.field], [400, 'context']);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM purchase_requests WHERE buyer_company_id = $1', [buyer.id])).rows[0].n, 0);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM rfq_notifications x WHERE to_jsonb(x)::text LIKE '%' || $1 || '%'", [made.id])).rows[0].n, 0);
  });

  await check('a version is an exact copy: fixed once, not changed by later work or by the owner of the database', async () => {
    const [one, two] = await Promise.all([1, 2].map(() => buyer.do('POST', `/${made.id}/versions`, { revision: 2 }, procurement)));
    assert.deepEqual([one.body.no, two.body.no], [1, 1], JSON.stringify([one.body, two.body]));
    const before = (await buyer.do('GET', `/${made.id}/versions/1`)).body;
    assert.equal((await buyer.do('PUT', `/${made.id}`, { ...draft, prices: [], revision: 2 })).body.revision, 3);
    const after = (await buyer.do('GET', `/${made.id}/versions/1`)).body;
    assert.equal(after.current, false);
    assert.deepEqual({ ...after, current: true }, before);
    assert.equal((await buyer.do('POST', `/${made.id}/versions`, { revision: 2 })).status, 409);
    await assert.rejects(owner.query("UPDATE research_versions SET body = '{}' WHERE research_id = $1", [made.id]), /fixed/);
    assert.equal((await buyer.do('POST', `/${made.id}/versions`, { revision: 3 })).body.no, 2);
  });

  await check('remarks and the decision: only the owner or an administrator, once, with a reason for a return', async () => {
    const remark = (body, by, no = 1) => buyer.do('POST', `/${made.id}/versions/${no}/remarks`, body, by);
    assert.equal((await remark({ kind: 'comment', remark: 'Проверьте стандарт' }, procurement)).body.remarks.length, 1);
    assert.equal((await remark({ kind: 'approved' }, procurement)).status, 403);
    assert.equal((await remark({ kind: 'comment', remark: 'x' }, viewer)).status, 403);
    assert.equal((await remark({ kind: 'returned' })).status, 400);
    const done = (await remark({ kind: 'approved' })).body;
    assert.deepEqual([done.status, done.remarks[1].role, done.remarks[1].ownVersion], ['approved', 'admin', false], 'the owner is an administrator inside the service');
    assert.equal((await remark({ kind: 'returned', remark: 'Поздно' })).status, 409);
    assert.equal((await remark({ kind: 'returned', remark: 'Нет цен' }, undefined, 2)).body.status, 'returned');
    assert.doesNotMatch(JSON.stringify(done), /example\.test/, 'no personal details of colleagues');
  });

  await check('files of a version: a table without live formulas and a PDF, both marked as a draft; no way in for others', async () => {
    const path = `${buyer.path}/${made.id}/versions/1`;
    const csv = await raw(viewer, 'GET', `${path}/table.csv?lang=ru`);
    const table = Buffer.from(await csv.arrayBuffer()).toString('utf8');
    assert.match(csv.headers.get('content-disposition'), /klick-research-v1-table\.csv/);
    assert.ok(table.startsWith('\ufeff'));
    assert.match(table, /ПРОЕКТ/); assert.match(table, /"'=HYPERLINK\(""x""\)"/); assert.match(table, /другие условия НДС/); assert.match(table, /предложение поставщика;5;398,00;415,00;430,00;249000,00/);
    assert.match(await (await raw(viewer, 'GET', `${path}/table.csv?lang=kk`)).text(), /ЖОБА/);
    for (const lang of ['ru', 'kk']) {
      const pdf = await raw(viewer, 'GET', `${path}/report.pdf?lang=${lang}`);
      assert.equal(pdf.headers.get('content-type'), 'application/pdf');
      const bytes = Buffer.from(await pdf.arrayBuffer());
      assert.equal(bytes.subarray(0, 5).toString(), '%PDF-'); assert.ok(bytes.length > 10_000);
    }
    for (const file of ['table.csv', 'report.pdf']) {
      assert.equal((await raw(sales, 'GET', `${path}/${file}`)).status, 403);
      assert.equal((await raw(other.who, 'GET', `${path}/${file}`)).status, 404);
      assert.equal((await raw(other.who, 'GET', `${other.path}/${made.id}/versions/1/${file}`)).status, 404);
      assert.equal((await raw(null, 'GET', `${path}/${file}`)).status, 401);
    }
    assert.equal((await raw(viewer, 'GET', `${path}/report.pdf?lang=de`)).status, 400);
    const many = await Promise.all(Array.from({ length: 12 }, async (_, i) => { const r = await raw(viewer, 'GET', `${path}/${['report.pdf', 'passport.docx', 'passport.xlsx', 'table.csv'][i % 4]}`); await r.arrayBuffer(); return r.status; }));
    assert.deepEqual(many, Array(12).fill(200), `twelve files at once: ${Buffer.concat(output).toString().slice(-3000)}`);
  });

  await check('equivalents are kept with the research, fixed in a version, stand in both files; a wrong one is named', async () => {
    const own = [{ name: 'Кабель марки =А', source: 'Паспорт изделия, 2026', checkedOn: recent, answers: [{ line: 1, meets: true, value: '1,5' }] }, { name: 'Кабель марки Б', answers: [{ line: 1, meets: false, value: '4' }, { line: 2, meets: true }] }];
    const made2 = (await buyer.do('POST', '', { ...draft, equivalents: own })).body;
    assert.deepEqual(made2.result.equivalents, [['check', 'unknown'], ['differs', 'meets']]);
    assert.deepEqual(made2.body.equivalents, own);
    assert.equal('equivalents' in made.body, false, 'a research without them is the same document as before');
    assert.equal('equivalents' in (await buyer.do('PUT', `/${made2.id}`, { ...draft, equivalents: [], revision: 1 })).body.body, false);
    await buyer.do('PUT', `/${made2.id}`, { ...draft, equivalents: own, revision: 2 });
    assert.equal((await buyer.do('POST', `/${made2.id}/versions`, { revision: 3 })).body.no, 1);
    assert.deepEqual((await buyer.do('GET', `/${made2.id}/versions/1`)).body.result.equivalents, [['check', 'unknown'], ['differs', 'meets']]);
    const path = `${buyer.path}/${made2.id}/versions/1`;
    const table = await (await raw(viewer, 'GET', `${path}/table.csv?lang=ru`)).text();
    assert.match(table, /Сечение;2,5 мм²;обязательно;требуется подтверждение: 1,5;не соответствует: 4/); assert.match(table, /Стандарт;ГОСТ 31996;обязательно;недостаточно данных;соответствует/); assert.match(table, /не проверено/);
    for (const lang of ['ru', 'kk']) assert.equal((await raw(viewer, 'GET', `${path}/report.pdf?lang=${lang}`)).status, 200);
    assert.equal((await other.do('GET', `/${made2.id}`)).status, 404);
    for (const [bad, field] of [[{ name: 'x', answers: [] }, 'equivalents.1.name'], [{ name: 'Марка', answers: [{ line: 3, meets: true }] }, 'equivalents.1.answers'], [{ name: 'Марка', answers: [{ line: 1, meets: true }, { line: 1, meets: true }] }, 'equivalents.1.answers'],
      [{ name: 'Марка', answers: [{ line: 1, meets: false }] }, 'equivalents.1.answers'], [{ name: 'Марка', answers: [], best: true }, 'equivalents.1.best']]) {
      const refused = await buyer.do('POST', '', { ...draft, equivalents: [bad] });
      assert.deepEqual([refused.status, refused.body.field], [400, field], JSON.stringify(refused.body));
    }
    assert.equal((await buyer.do('POST', '', { ...draft, equivalents: Array(11).fill(own[0]) })).body.field, 'equivalents');
  });

  await check('the archive: closed for changes, opened again', async () => {
    assert.equal((await buyer.do('PUT', `/${made.id}/archive`, { archived: true })).status, 200);
    assert.equal((await buyer.do('PUT', `/${made.id}`, { ...draft, revision: 3 })).status, 409);
    assert.equal((await buyer.do('GET')).body.items[0].archived, true);
    assert.equal((await buyer.do('PUT', `/${made.id}/archive`, { archived: false })).status, 200);
    assert.deepEqual((await other.do('GET')).body.items, []);
  });
  await check('the rollback of 096 and the migration again both work; the price requests stay', async () => {
    await owner.query('BEGIN');
    try {
      await owner.query(readFileSync('migrations/rollback/111_goods_cards.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/110_recognized_documents.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/107_purchase_links.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/106_purchase_approvals.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/105_purchase_history.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/104_research_groups.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/103_research_documents.down.sql', 'utf8'));
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM research_versions')).rows[0].n > 0, true, 'the rollback of 103 leaves the researches');
      await owner.query(readFileSync('migrations/rollback/096_research.down.sql', 'utf8'));
      assert.equal((await owner.query("SELECT to_regclass('researches') AS x")).rows[0].x, null);
      assert.equal((await owner.query("SELECT to_regclass('purchase_requests') IS NOT NULL AS x")).rows[0].x, true);
      await owner.query(readFileSync('migrations/096_research.sql', 'utf8'));
      await owner.query(readFileSync('migrations/103_research_documents.sql', 'utf8'));
      await owner.query(readFileSync('migrations/104_research_groups.sql', 'utf8'));
      await owner.query(readFileSync('migrations/105_purchase_history.sql', 'utf8'));
      await owner.query(readFileSync('migrations/106_purchase_approvals.sql', 'utf8'));
      await owner.query(readFileSync('migrations/107_purchase_links.sql', 'utf8'));
      await owner.query(readFileSync('migrations/110_recognized_documents.sql', 'utf8'));
      await owner.query(readFileSync('migrations/111_goods_cards.sql', 'utf8'));
      assert.equal((await owner.query('SELECT research_enabled() AS x')).rows[0].x, false);
    } finally { await owner.query('ROLLBACK'); }
  });
  assert.doesNotMatch(Buffer.concat(output).toString(), /Кабель для|Освещение склада|HYPERLINK/, 'the content of a research is not in the log');
} finally {
  api.kill();
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await owner.end();
  await app.end();
}
console.log(`research: ${passed} checks passed`);
