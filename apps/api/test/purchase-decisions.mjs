// TAP-131, TAP-132: the decision of a purchase and its report - the count on the server, rights, approval, stale offers, files, the rollback of 108. Synthetic data only; local database only.
// Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { unzipSync } from 'fflate';
import pg from 'pg';
import { redo126, undo126 } from './undo.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_DECISIONS_TEST_PORT ?? 3071);
const origin = `http://127.0.0.1:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
const fingerprint = (token) => createHash('sha256').update(token).digest();

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`decide-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [fingerprint(token), id]);
  return { id, cookie: `smpl_session=${token}` };
}
async function call(who, method, path, body) {
  if (body === undefined && method !== 'GET') body = {};
  const response = await fetch(origin + path, { method, signal: AbortSignal.timeout(8000),
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
const day = 86400_000;
async function company(label, sides, categories = ['cables']) {
  const who = await user(label);
  const made = await call(who, 'POST', '/v1/companies', { legalName: `Решение ${label} ${runId}`, businessType: 'TOO', ...sides });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id;
  const own = (method, path, body, by = who) => call(by, method, `/v1/companies/${id}/${path}`, body);
  assert.equal((await own('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' })).status, 200);
  if (sides.isBuyer) {
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]);
    await owner.query('COMMIT');
  }
  if (sides.isSupplier) assert.equal((await own('PUT', 'supplier-profile', { categories })).status, 200);
  return { who, id, name: `Решение ${label} ${runId}`, do: own };
}
async function colleague(of, role) {
  const who = await user(`${role}-${of.id.slice(0, 8)}`);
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
  await owner.query('UPDATE deal_settings SET enabled = true');
  await owner.query('UPDATE research_settings SET enabled = true');
  const LINES = [['Кабель ВВГнг-LS 3x2,5', '500', 'm'], ['Автомат 1P C16', '40', 'pcs'], ['Светильник LED 36 Вт', '24', 'pcs'], ['Кабель-канал 40x25', '100', 'm'], ['Коробка распределительная', '60', 'pcs'], ['Гофра 20 мм', '300', 'm']];
  const SELLERS = [[[438, 1390, 9700, 590, 360, 118], 0, 3, { paymentTerms: 'postpay', paymentDays: 14 }], [[452, 1280, 8900, null, 395, 125], 8000, 2, { paymentTerms: 'prepay' }], [[429, null, 9950, 540, 310, 98], 12000, 5, { paymentTerms: 'on_delivery' }], [[470, 1420, 9400, 620, 370, 115], 5000, 1, { paymentTerms: 'prepay' }]];
  const buyer = await company('buyer', { isBuyer: true, isSupplier: false }), stranger = await company('stranger', { isBuyer: true, isSupplier: false });
  const worker = await colleague(buyer, 'procurement'), viewer = await colleague(buyer, 'viewer');
  const sellers = [];
  for (let i = 0; i < 4; i += 1) sellers.push(await company(`seller${i + 1}`, { isBuyer: false, isSupplier: true }));
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = ANY($1)", [sellers.slice(0, 3).map((x) => x.id)]);
  await owner.query('COMMIT');
  const made = await buyer.do('POST', 'requests', { title: `Электрика для цеха ${runId}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 3 * day).toISOString(), partialAllowed: true,
    items: LINES.map(([name, qty, unit]) => ({ name, qty, unit })) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id;
  assert.equal((await buyer.do('POST', `requests/${id}/publish`)).body.status, 'open');
  const answer = async (i, prices = SELLERS[i][0]) => {
    const [, delivery, leadDays, terms] = SELLERS[i];
    const sent = await sellers[i].do('PUT', `feed/${id}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: String(delivery * 100), leadDays, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), requestRevision: 1, ...terms,
      items: prices.map((p, n) => ({ lineNo: n + 1, ...(p === null ? { availability: 'unavailable' } : { availability: 'in_stock', unitPriceMinor: String(p * 100) }) })) });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
  };
  const options = (query = 'maxDays=5', by = buyer.who) => buyer.do('GET', `requests/${id}/decision/options?${query}`, undefined, by);
  const sums = (x) => ['cheapest', 'single', 'fastest'].map((kind) => x.options[kind] && Number(x.options[kind].totalMinor) / 100);
  const RULES = { verified: false, noPrepay: false, pickup: false, maxDays: 5, analogs: [] };
  const save = (extra = {}, by = buyer.who) => buyer.do('POST', `requests/${id}/decision`, { kind: 'cheapest', rules: RULES, totalMinor: '60130000', ...extra }, by);
  const verdict = (no, body, by = buyer.who) => buyer.do('POST', `requests/${id}/decision/${no}/verdict`, body, by);

  await check('no offers: nothing to choose and nothing to save', async () => {
    const x = await options();
    assert.equal(x.status, 200, JSON.stringify(x.body));
    assert.deepEqual([sums(x.body), x.body.answers, x.body.saved], [[null, null, null], 0, null]);
    assert.equal((await save()).status, 409);
  });
  await check('real offers give the control figures; the rules of the address are obeyed, nonsense is refused', async () => {
    for (let i = 0; i < 4; i += 1) await answer(i);
    assert.deepEqual(sums((await options()).body), [601300, 623400, 641100]);
    assert.deepEqual(sums((await options('maxDays=5&noPrepay=1')).body), [616900, 623400, 623400]);
    const checked = (await options('verified=1')).body;
    assert.deepEqual([sums(checked), checked.excluded.map((x) => x.reason)], [[601300, 623400, 607800], ['unverified']]);
    assert.deepEqual((await options('maxDays=1&noPrepay=1')).body.relax, ['noPrepay', 'maxDays']);
    for (const bad of ['maxDays=x', 'verified=yes', 'analogs=1', 'maxDays=999', 'minWarranty=0', 'minWarranty=x', 'receivingMinor=-1', 'extras=1:2', 'extras=1:::101', 'extras=1:5::,1:6::', 'documents=yes']) assert.equal((await options(bad)).status, 400, bad);
    assert.doesNotMatch(JSON.stringify(checked), new RegExp(`${runId}\\b.*seller|example\\.test`), 'suppliers have numbers only');
  });
  await check('TAP-143 the new rules over the API: warranty, documents, the cost of a delivery, a least sum, a discount', async () => {
    const x = (await options('maxDays=5&receivingMinor=3000000&extras=1::60000000:10')).body;
    assert.deepEqual([x.options.cheapest.totalMinor, x.options.cheapest.discountMinor, x.options.cheapest.receivingMinor, x.approx, x.numbers], ['59106000', '6234000', '3000000', true, [1, 2, 3, 4]]);
    const none = (await options('minWarranty=12')).body;
    assert.deepEqual([none.options.cheapest, none.excluded.every((y) => y.reason === 'warranty'), none.relax], [null, true, ['minWarranty']], 'nobody has named a warranty');
    assert.equal((await options('documents=1')).body.excluded[0].reason, 'documents');
  });
  await check('past prices are compared only on the same terms', async () => {
    const past = [455, 1450, 9800, 610, 380, 120];
    const added = await buyer.do('POST', 'research/history', { rows: LINES.map(([name, qty, unit], i) => ({ name, supplier: 'ТЕСТ Прежний поставщик', kind: 'own', date: '2026-06-01', priceMinor: String(past[i] * 100), qty, unit, currency: 'KZT', vat: 'included', delivery: 'included' })) });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const { savings } = (await options()).body;
    assert.deepEqual([savings.single.compared, savings.single.of, savings.single.pastMinor, savings.single.nowMinor], [6, 6, '64050000', '62340000'], 'the delivery is in both prices');
    assert.deepEqual([savings.cheapest.compared, savings.cheapest.of], [0, 6], 'the delivery is paid apart: nothing to compare with');
  });
  await check('saved by whoever buys, with the sum that was shown; a viewer and a stranger cannot', async () => {
    assert.equal((await save({ totalMinor: '1' })).status, 409);
    assert.equal((await save({ kind: 'best' })).status, 400);
    assert.equal((await save({ rules: { ...RULES, extra: 1 } })).status, 400);
    assert.equal((await save({}, viewer)).status, 403);
    assert.equal((await options('', viewer)).status, 200);
    for (const [method, path] of [['GET', 'decision'], ['GET', 'decision/options'], ['GET', 'decision/1/report.pdf']]) assert.equal((await stranger.do(method, `requests/${id}/${path}`)).status, 404, path);
    assert.equal((await stranger.do('POST', `requests/${id}/decision`, { kind: 'cheapest', rules: RULES, totalMinor: '60130000' })).status, 404);
    const saved = await save({}, worker);
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    const { decision } = saved.body;
    assert.deepEqual([decision.no, decision.status, decision.totalMinor, decision.current, decision.last, decision.body.others.map((x) => x.kind)], [1, 'review', '60130000', true, true, ['single', 'fastest', 'fewest', 'terms', 'safest']]);
    assert.deepEqual((await buyer.do('GET', 'decisions')).body.items.map((x) => [x.requestId, x.status, x.requestStatus, x.title]), [[id, 'review', 'open', `Электрика для цеха ${runId}`]]);
  });
  await check('returned with a remark, then approved: by an owner or an administrator, once', async () => {
    assert.equal((await verdict(1, { verdict: 'approved' }, worker)).status, 403);
    assert.equal((await verdict(1, { verdict: 'returned' })).status, 400);
    const back = await verdict(1, { verdict: 'returned', remark: 'Нужен вариант без предоплаты' });
    assert.deepEqual([back.status, back.body.decision.status, back.body.decision.remark], [200, 'returned', 'Нужен вариант без предоплаты']);
    assert.equal((await verdict(1, { verdict: 'approved' })).status, 409);
    assert.equal((await save({ kind: 'single', rules: { ...RULES, noPrepay: true }, totalMinor: '62340000' }, worker)).body.decision.no, 2);
    assert.equal((await verdict(2, { verdict: 'approved' })).body.decision.status, 'approved');
    assert.equal((await verdict(9, { verdict: 'approved' })).status, 404);
    for (const table of ['request_selections', 'request_allocations']) assert.equal((await owner.query(`SELECT count(*)::int AS n FROM ${table} WHERE request_id = $1`, [id])).rows[0].n, 0, 'approval selects nobody');
  });
  await check('the report in three formats and two languages, with no names of suppliers', async () => {
    const get = (path) => fetch(`${origin}/v1/companies/${buyer.id}/requests/${id}/decision/2/${path}`, { headers: { Cookie: buyer.who.cookie } });
    for (const lang of ['ru', 'kk']) for (const [format, sign] of [['pdf', '%PDF'], ['xlsx', 'PK'], ['docx', 'PK']]) {
      const answer = await get(`report.${format}?lang=${lang}`), bytes = Buffer.from(await answer.arrayBuffer());
      assert.deepEqual([answer.status, bytes.subarray(0, sign.length).toString()], [200, sign], `${format} ${lang}`);
      if (process.env.DECISION_FILES) writeFileSync(`${process.env.DECISION_FILES}/report-${lang}.${format}`, bytes);
      if (format === 'pdf') continue;
      const text = Object.values(unzipSync(bytes)).map((x) => Buffer.from(x).toString()).join('');
      assert.match(text, lang === 'ru' ? /Всё у одного поставщика/ : /Барлығы бір жеткізушіден/);
      assert.match(text, lang === 'ru' ? /Дешевле на 17 100,00 ₸/ : /17 100,00 ₸ арзан/);
      for (const part of lang === 'ru' ? ['1. Предмет закупки', '3. Техническая спецификация', '5. Список источников', '8. Расчёт стоимости', '10. Рассмотренные альтернативы', '13. Ограничения анализа', '14. Дата, версия и ответственный', 'не является юридическим заключением'] : ['1. Сатып алу мәні', '14. Күні, нұсқасы және жауапты адам', 'заңдық қорытынды емес']) assert.ok(text.includes(part), part);
      assert.doesNotMatch(text, /seller|undefined|\{\w+\}/);
    }
    assert.equal((await get('report.pdf?lang=en')).status, 400);
  });
  await check('TAP-159 the package: the request, the preparation and the decision in one file; what is missing is said; rights', async () => {
    const get = (path, who = buyer.who, of = buyer.id) => fetch(`${origin}/v1/companies/${of}/requests/${id}/decision/2/package/${path}`, { headers: { Cookie: who.cookie } });
    const read = async (path) => { const answer = await get(path); assert.equal(answer.status, 200, path); const bytes = Buffer.from(await answer.arrayBuffer()); if (process.env.DECISION_FILES) writeFileSync(`${process.env.DECISION_FILES}/package-${path.replace(/(\w+)\?lang=(\w+)/, '$2.$1')}`, bytes); return bytes; };
    const words = (bytes) => Object.values(unzipSync(bytes)).map((x) => Buffer.from(x).toString()).join(' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const bare = words(await read('docx?lang=ru'));
    for (const text of ['Чего не хватает', 'Нет подготовки', 'В решении нет плана', 'Нет требований в заявке у позиций: 6', '1.1 Условия заявки', '1.2 Позиции заявки', '3.1 Предмет закупки', '3.6 Проверка технического соответствия', '3.13 Дата, версия и ответственный', 'Светильник LED 36 Вт', 'не юридическое заключение']) assert.ok(bare.includes(text), text);
    assert.doesNotMatch(bare, / 2\.1 |undefined|\{\w+\}/);
    const list = await buyer.do('POST', 'research/groups', { title: 'ТЕСТ Подготовка электрики', context: 'commercial', items: [{ title: 'Кабель ВВГнг-LS 3x2,5', categoryCode: 'cables', qty: '500', unit: 'm', lines: [{ name: 'Сечение', value: '2,5', unit: 'мм²', must: true, origin: 'need' }] }] });
    assert.equal(list.status, 201, JSON.stringify(list.body));
    const group = list.body, fixed = await buyer.do('POST', `research/groups/${group.id}/versions`, { positions: group.positions.map((x) => ({ id: x.id, revision: x.revision })) });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
    const version = fixed.body.no;
    assert.equal((await buyer.do('POST', `research/groups/${group.id}/versions/${version}/remarks`, { kind: 'approved' })).status, 200);
    assert.equal((await buyer.do('POST', 'research/links', { requestId: id, of: group.id, no: version })).status, 204);
    for (const lang of ['ru', 'kk']) {
      const full = words(await read(`docx?lang=${lang}`)), book = unzipSync(await read(`xlsx?lang=${lang}`)), names = [...Buffer.from(book['xl/workbook.xml']).toString().matchAll(/<sheet name="([^"]+)"/g)].map((x) => x[1]);
      for (const text of lang === 'ru' ? ['2.1 Общие сведения', 'ТЕСТ Подготовка электрики', 'Проекты технических спецификаций', 'Сечение', '3.1 Предмет закупки', 'не все позиции: 1 из 6', 'у позиций подготовки: 1 из 1', ' 500 м '] : ['2.1 Жалпы мәліметтер', '1.2 Өтінім позициялары', '3.1 ']) assert.ok(full.includes(text), text);
      assert.doesNotMatch(full, /500,000|Сумма ниже|Нет подготовки|Дайындық жоқ|undefined|\{\w+\}/);
      assert.ok(names.length > 4 && new Set(names).size === names.length && names.every((x) => x.length <= 31), names.join());
      assert.equal((await read(`pdf?lang=${lang}`)).subarray(0, 5).toString(), '%PDF-');
    }
    await owner.query('UPDATE research_settings SET enabled = false');
    assert.ok(words(await read('docx?lang=ru')).includes('Нет подготовки'), 'the preparation is switched off: the rest is still there');
    await owner.query('UPDATE research_settings SET enabled = true');
    assert.equal((await get('pdf?lang=ru', viewer)).status, 200);
    assert.equal((await get('pdf?lang=ru', stranger.who)).status, 404);
    assert.equal((await get('pdf?lang=ru', stranger.who, stranger.id)).status, 404, 'the number of another company opens nothing');
    assert.equal((await get('pdf?lang=ru', sellers[0].who, sellers[0].id)).status >= 400, true);
    for (const bad of ['zip?lang=ru', 'pdf?lang=en']) assert.equal((await get(bad)).status, 400, bad);
  });
  await check('a changed offer makes the decision old: it is said so and cannot be approved', async () => {
    assert.equal((await save()).body.decision.no, 3);
    await answer(1, [452, 1300, 8900, null, 395, 125]);
    const { decision } = (await buyer.do('GET', `requests/${id}/decision`)).body;
    assert.deepEqual([decision.current, decision.totalMinor], [false, '60130000'], 'the figures of that day stay');
    assert.equal((await verdict(3, { verdict: 'approved' })).status, 409);
    assert.equal((await save()).status, 409, 'the sum is another one now');
    assert.equal((await verdict(3, { verdict: 'returned', remark: 'Цена изменилась' })).status, 200);
  });
  await check('TAP-189 a trial of another quantity: it is counted and explained, goes nowhere and cannot be saved', async () => {
    const trying = (body, by = buyer.who) => buyer.do('POST', `requests/${id}/decision/options`, body, by), rules = { ...RULES, maxDays: null }, now = (await trying({ rules })).body, n = async () => (await owner.query('SELECT count(*)::int AS n FROM purchase_decisions WHERE request_id = $1', [id])).rows[0].n, saved = await n();
    const more = await trying({ rules: { ...rules, qty: { 1: '1000' } }, before: rules, kind: 'cheapest' });
    assert.equal(more.status, 200, JSON.stringify(more.body));
    assert.deepEqual([more.body.whatIf, more.body.change.before.totalMinor, more.body.change.after.totalMinor, more.body.options.cheapest.open.includes('assumed')], [true, now.options.cheapest.totalMinor, more.body.options.cheapest.totalMinor, true]);
    assert.ok(BigInt(more.body.options.cheapest.totalMinor) > BigInt(now.options.cheapest.totalMinor));
    const poor = (await trying({ rules: { ...rules, budgetMinor: '100' } })).body;
    assert.deepEqual([poor.options.cheapest, poor.overBudgetMinor, poor.relax], [null, now.options.cheapest.totalMinor, ['budgetMinor']]);
    assert.equal((await save({ rules: { ...rules, qty: { 1: '1000' } }, totalMinor: more.body.options.cheapest.totalMinor })).body.field, 'rules.trial');
    for (const bad of [{ qty: { 1: '0' } }, { qty: { 0: '5' } }, { qty: [1] }, { points: [{ lineNo: 1, no: 1 }] }, { points: [{ lineNo: 1, no: 1, value: '' }] }, { costs: [{ supplierNo: 1, kind: 'gift', minor: '1' }] }, { costs: [{ supplierNo: 1, kind: 'fee', minor: '1' }, { supplierNo: 1, kind: 'fee', minor: '2' }] }, { split: 'yes' }, { budgetMinor: '-1' }]) assert.equal((await trying({ rules: { ...rules, ...bad } })).status, 400, JSON.stringify(bad));
    for (const bad of ['costs=1:gift:5', 'costs=x', 'split=yes', 'budgetMinor=x']) assert.equal((await options(bad)).status, 400, bad);
    assert.equal((await options('costs=1:trip:500000,2:service:0&split=1&vatOnly=1&budgetMinor=99999999999')).status, 200);
    assert.deepEqual([(await trying({ rules }, viewer)).status, await n()], [200, saved], 'nothing is kept');
  });
  await check('TAP-189 a saved decision is counted again out of its own data, whatever the offers say now', async () => {
    const recount = (no, who = buyer) => who.do('GET', `requests/${id}/decision/${no}/recount`), old = (await recount(3)).body;
    assert.deepEqual([old.repeatable, old.same, old.savedMinor, old.againMinor], [true, true, '60130000', '60130000']);
    assert.equal((await recount(99)).status, 404);
    const { decision } = (await buyer.do('GET', `requests/${id}/decision`)).body;
    assert.deepEqual([decision.body.input, decision.body.repeatable, decision.body.fits.length > 0, decision.body.risks.length], [undefined, true, true, 4], 'the page gets no copy of the input');
  });
  await check('TAP-189 the history: offers with their former sums, decisions and answers; numbers in the place of names', async () => {
    const trail = (await buyer.do('GET', `requests/${id}/trail`)).body.events, of = (what) => trail.filter((e) => e.what === what);
    assert.deepEqual([of('offer').length, of('offer_changed').length, of('decision').length, of('returned').length, of('approved').length], [4, 1, 3, 2, 1]);
    assert.ok(of('offer_changed')[0].wasMinor && of('offer_changed')[0].wasMinor !== of('offer_changed')[0].totalMinor);
    assert.ok(trail.every((e, i) => !i || trail[i - 1].at >= e.at), 'the latest first');
    assert.doesNotMatch(JSON.stringify(trail), new RegExp(sellers.map((y) => y.id).join('|')));
    assert.equal((await buyer.do('GET', `requests/${id}/trail`, undefined, viewer)).status, 200);
  });
  await check('TAP-189 scenario 14: another company opens nothing of this purchase, with its own number or with this one', async () => {
    const paths = [['GET', 'trail'], ['GET', 'decision/3/recount'], ['POST', 'decision/options', { rules: RULES }], ['GET', 'decision/3/report.pdf'], ['GET', `guest-answers/files/${id}`]], seen = [];
    for (const [method, path, body] of paths) for (const [of, by] of [[stranger, stranger.who], [buyer, stranger.who], [sellers[0], sellers[0].who]]) seen.push((await of.do(method, `requests/${id}/${path}`, body, by)).status);
    console.log(`     expected no 200, actual ${[...new Set(seen)].join(', ')}`);
    assert.ok(seen.every((status) => [403, 404, 409].includes(status)), seen.join());
  });
  await check('TAP-150 weights, the plan kept with the decision, the paid sum apart from it: rights and nonsense', async () => {
    const x = (await options('maxDays=5&weights=0:0:0:2')).body;
    assert.deepEqual([x.options.balanced.suppliers.length, x.options.balanced.points.suppliers, x.prices.length, (await options()).body.options.balanced], [1, 0, 6, null]);
    for (const bad of ['weights=4:0:0:0', 'weights=1:1', 'weights=a']) assert.equal((await options(bad)).status, 400, bad);
    const rules = { ...RULES, weights: { price: 0, time: 0, payment: 0, suppliers: 2 } }, body = { kind: 'balanced', rules, totalMinor: x.options.balanced.totalMinor };
    for (const bad of [{ minor: '0', source: 'бюджет' }, { minor: '100', source: '' }, { minor: '100', source: 'бюджет', saved: '1' }, { minor: 100, source: 'бюджет' }]) assert.equal((await save({ ...body, baseline: bad })).status, 400, JSON.stringify(bad));
    const made = await save({ ...body, baseline: { minor: '70000000', source: 'ТЕСТ Бюджет квартала' } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const { no } = made.body.decision, paid = (paidMinor, by = buyer.who) => buyer.do('POST', `requests/${id}/decision/${no}/paid`, { paidMinor }, by);
    assert.deepEqual([made.body.decision.kind, made.body.decision.body.baseline, made.body.decision.paid], ['balanced', { minor: '70000000', source: 'ТЕСТ Бюджет квартала' }, null]);
    assert.equal((await paid('65000000')).status, 409, 'nothing is paid before the approval');
    assert.equal((await verdict(no, { verdict: 'approved' })).status, 200);
    for (const bad of ['0', '-1', 5, 'x']) assert.equal((await paid(bad)).status, 400, String(bad));
    assert.equal((await paid('65000000', viewer)).status, 403);
    assert.equal((await stranger.do('POST', `requests/${id}/decision/${no}/paid`, { paidMinor: '1' })).status, 404);
    const kept = (await paid('65000000', worker)).body.decision;
    assert.deepEqual([kept.paid.minor, kept.body.baseline.minor, kept.totalMinor], ['65000000', '70000000', body.totalMinor], 'the plan and the decision stay as they were');
    for (const lang of ['ru', 'kk']) {
      const file = await fetch(`${origin}/v1/companies/${buyer.id}/requests/${id}/decision/${no}/report.docx?lang=${lang}`, { headers: { Cookie: buyer.who.cookie } });
      const text = Object.values(unzipSync(Buffer.from(await file.arrayBuffer()))).map((y) => Buffer.from(y).toString()).join('');
      assert.match(text, lang === 'ru' ? /План и факт[^]*дешевле на 50 000,00 ₸/ : /Жоспар және нақты төлем[^]*50 000,00 ₸ арзан/);
      assert.doesNotMatch(text, /undefined|\{\w+\}/);
    }
    assert.equal((await paid(null)).body.decision.paid, null);
    await assert.rejects(app.query('SELECT * FROM decision_results'), /permission denied/);
    await assert.rejects(owner.query(readFileSync(new URL('../migrations/rollback/116_decision_balance.down.sql', import.meta.url), 'utf8')), /keep migration 116/, 'the rollback stops while there are such decisions');
  });
  await check('TAP-158 the plan and the result of a company: confirmed and expected apart, the last approval counts, others see nothing', async () => {
    const results = (query = '', by = buyer.who) => buyer.do('GET', `plan-results${query}`, undefined, by);
    const plan = { minor: '70000000', source: 'ТЕСТ Бюджет квартала' }, total = (await options()).body.options.cheapest.totalMinor;
    const first = (await results()).body, no = first.items[0].no;
    assert.deepEqual([first.months, first.confirmed.n, first.expected.n, first.items.length, first.items[0].planMinor, first.items[0].paidMinor], [6, 0, 1, 1, '70000000', null]);
    assert.equal(first.expected.decidedMinor, first.items[0].decidedMinor);
    const paid = (paidMinor, n) => buyer.do('POST', `requests/${id}/decision/${n}/paid`, { paidMinor });
    await paid('72000000', no);
    const over = (await results()).body;
    assert.deepEqual([over.confirmed, over.expected.n], [{ n: 1, planMinor: '70000000', paidMinor: '72000000', over: 1 }, 0], 'dearer than the plan is said as it is');
    const next = await save({ totalMinor: total, baseline: plan });
    assert.equal(next.status, 201, JSON.stringify(next.body));
    assert.deepEqual((await results()).body.confirmed.n, 1, 'a decision that is not approved changes nothing');
    assert.equal((await verdict(next.body.decision.no, { verdict: 'approved' })).status, 200);
    const later = (await results()).body;
    assert.deepEqual([later.confirmed.n, later.expected], [0, { n: 1, planMinor: '70000000', decidedMinor: total }], 'one purchase is counted once, by its last approval');
    await owner.query("UPDATE purchase_requests SET status = 'cancelled' WHERE id = $1", [id]).then(async () => {
      assert.deepEqual([(await results()).body.expected.n], [0], 'a cancelled purchase is not expected to save');
      await owner.query("UPDATE purchase_requests SET status = 'open' WHERE id = $1", [id]);
    });
    assert.equal((await results('', viewer)).status, 200);
    assert.equal((await buyer.do('GET', 'plan-results', undefined, stranger.who)).status, 404);
    const none = (await stranger.do('GET', 'plan-results?months=12')).body;
    assert.deepEqual([none.confirmed.n, none.expected.n, none.noPlan, none.items], [0, 0, 0, []]);
    assert.equal((await sellers[0].do('GET', 'plan-results')).status >= 400, true, 'a supplier has no such figures');
    for (const bad of ['4', 'x', '-3']) assert.equal((await results(`?months=${bad}`)).status, 400, bad);
    await owner.query('BEGIN');
    try {
      const there = async () => (await owner.query("SELECT to_regprocedure('plan_results(integer)') IS NOT NULL AS x")).rows[0].x;
      await owner.query(readFileSync(new URL('../migrations/rollback/119_plan_results.down.sql', import.meta.url), 'utf8'));
      assert.equal(await there(), false);
      await owner.query(readFileSync(new URL('../migrations/119_plan_results.sql', import.meta.url), 'utf8'));
      assert.equal(await there(), true);
    } finally { await owner.query('ROLLBACK'); }
  });
  await check('TAP-163 how long a preparation takes: calendar time, a list once, a median from five cases, only the own company', async () => {
    const times = (by = stranger.who, query = '') => stranger.do('GET', `preparation-times${query}`, undefined, by);
    const none = { n: 0, hours: null, of: 0 };
    assert.deepEqual((await times()).body, { months: 6, report: none, approval: none, decision: none });
    const begun = "now() - interval '1 day' * 20", made = [];
    const research = async (of, hours, { group = null, no = null, approved = null, started = begun } = {}) => {
      const { rows: [r] } = await owner.query(`INSERT INTO researches (company_id, title, category_code, context, body, created_by, created_at, group_id, group_no) VALUES ($1, 'ТЕСТ время', 'cables', 'commercial', '{}', $2, ${started}, $3, $4) RETURNING id, created_at`, [of.id, of.who.id, group, no]);
      made.push(r.id);
      if (hours !== null) await owner.query("INSERT INTO research_versions (research_id, version_no, revision, title, category_code, context, body, result, created_by, created_at) VALUES ($1, 1, 1, 'ТЕСТ', 'cables', 'commercial', '{}', '{}', $2, $3::timestamptz + make_interval(hours => $4))", [r.id, of.who.id, r.created_at, hours]);
      if (approved !== null) await owner.query("INSERT INTO research_remarks (research_id, version_no, kind, author, author_role, created_at) VALUES ($1, 1, 'approved', $2, 'owner', $3::timestamptz + make_interval(hours => $4))", [r.id, of.who.id, r.created_at, approved]);
      return r;
    };
    for (const hours of [2, 4, 30]) await research(stranger, hours, { approved: hours + 1 });
    await research(stranger, null);
    await research(stranger, 1, { started: "now() - interval '2 years'" });
    const before = (await buyer.do('GET', 'preparation-times')).body.report;
    await research(buyer, 200);
    const { rows: [group] } = await owner.query(`INSERT INTO research_groups (company_id, title, context, created_by, created_at) VALUES ($1, 'ТЕСТ список', 'commercial', $2, ${begun}) RETURNING id, created_at`, [stranger.id, stranger.who.id]);
    await research(stranger, 1, { group: group.id, no: 1 });
    await research(stranger, 1, { group: group.id, no: 2 });
    await owner.query("INSERT INTO research_group_versions (group_id, version_no, title, context, positions, result, created_by, created_at) VALUES ($1, 1, 'ТЕСТ', 'commercial', '[]', '{}', $2, $3::timestamptz + interval '8 hours')", [group.id, stranger.who.id, group.created_at]);
    assert.deepEqual((await times()).body.report, { n: 4, hours: null, of: 5 }, 'four cases are not a figure; an old one, one of another company and the positions of a list are not counted');
    await research(stranger, 100);
    const five = (await times()).body;
    assert.deepEqual([five.report, five.approval], [{ n: 5, hours: 8, of: 6 }, { n: 3, hours: null, of: 6 }], 'the middle one of 2, 4, 8, 30, 100');
    const mine = (await buyer.do('GET', 'preparation-times')).body;
    assert.deepEqual([mine.report.n, mine.report.of, mine.decision], [before.n + 1, before.of + 1, { n: 1, hours: null, of: 1 }], 'one request with several decisions is one case');
    assert.equal((await buyer.do('GET', 'preparation-times', undefined, viewer)).status, 200);
    assert.equal((await buyer.do('GET', 'preparation-times', undefined, stranger.who)).status, 404);
    assert.equal((await sellers[0].do('GET', 'preparation-times')).status >= 400, true, 'a supplier has no such figures');
    for (const bad of ['4', 'x', '-3']) assert.equal((await times(stranger.who, `?months=${bad}`)).status, 400, bad);
    await owner.query('DELETE FROM researches WHERE id = ANY($1)', [made]);
    await owner.query('DELETE FROM research_groups WHERE id = $1', [group.id]);
    await owner.query('BEGIN');
    try {
      const there = async () => (await owner.query("SELECT to_regprocedure('preparation_times(integer)') IS NOT NULL AS x")).rows[0].x;
      await owner.query(readFileSync(new URL('../migrations/rollback/120_preparation_times.down.sql', import.meta.url), 'utf8'));
      assert.equal(await there(), false);
      await owner.query(readFileSync(new URL('../migrations/120_preparation_times.sql', import.meta.url), 'utf8'));
      assert.equal(await there(), true);
    } finally { await owner.query('ROLLBACK'); }
  });
  await check('the application role has no way past the functions, and a saved decision cannot be rewritten', async () => {
    await assert.rejects(app.query('SELECT * FROM purchase_decisions'), /permission denied/);
    await assert.rejects(app.query('SELECT decision_request(gen_random_uuid(), $1)', ['read']), /permission denied/);
    await assert.rejects(owner.query('UPDATE purchase_decisions SET total_minor = 1 WHERE request_id = $1', [id]), /cannot be changed/);
  });
  await check('TAP-189 migration 125: the way with the fewest risks is saved; the rollback stops while there is such a decision', async () => {
    const x = (await options()).body.options.safest;
    assert.equal((await save({ kind: 'safest', totalMinor: x.totalMinor })).body.decision.kind, 'safest');
    await assert.rejects(app.query('SELECT purchase_trail($1)', [id]), /not found/i, 'without a signed-in person there is nothing');
    const down = readFileSync(new URL('../migrations/rollback/125_purchase_intelligence.down.sql', import.meta.url), 'utf8');
    await assert.rejects(owner.query(down), /keep migration 125/);
    await owner.query('BEGIN');
    try {
      const there = async () => (await owner.query("SELECT to_regprocedure('purchase_trail(uuid)') IS NOT NULL AS x")).rows[0].x;
      await owner.query('ALTER TABLE purchase_decisions DISABLE TRIGGER USER');
      await owner.query("UPDATE purchase_decisions SET kind = 'cheapest' WHERE kind = 'safest'");
      await owner.query('ALTER TABLE purchase_decisions ENABLE TRIGGER USER');
      await owner.query(down);
      assert.equal(await there(), false);
      await owner.query(readFileSync(new URL('../migrations/125_purchase_intelligence.sql', import.meta.url), 'utf8'));
      assert.equal(await there(), true);
    } finally { await owner.query('ROLLBACK'); }
  });
  await check('the rollback of 108 takes back exactly this and runs again; requests and offers stay', async () => {
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const count = async () => (await owner.query('SELECT (SELECT count(*) FROM purchase_requests)::int AS requests, (SELECT count(*) FROM offer_versions)::int AS versions')).rows[0];
    const own = async () => (await owner.query("SELECT (SELECT count(*) FROM pg_proc WHERE proname LIKE 'decision\\_%' OR proname = 'guard_purchase_decision')::int AS functions, to_regclass('purchase_decisions') IS NOT NULL AS stored")).rows[0];
    await owner.query('BEGIN');
    try {
      const before = await count(), there = await own();
      await owner.query('DELETE FROM purchase_decisions');
      await undo126(owner);
      await owner.query(read('../migrations/rollback/125_purchase_intelligence.down.sql'));
      await owner.query(read('../migrations/rollback/116_decision_balance.down.sql'));
      await owner.query(read('../migrations/rollback/115_guest_answers.down.sql')); // the later one goes first and takes its notices away
      await owner.query(read('../migrations/rollback/109_supplier_answers.down.sql'));
      await owner.query(read('../migrations/rollback/108_purchase_decisions.down.sql'));
      assert.deepEqual([await count(), await own()], [before, { functions: 0, stored: false }]);
      await owner.query(read('../migrations/108_purchase_decisions.sql'));
      await owner.query(read('../migrations/109_supplier_answers.sql'));
      await owner.query(read('../migrations/115_guest_answers.sql'));
      await owner.query(read('../migrations/116_decision_balance.sql'));
      await owner.query(read('../migrations/125_purchase_intelligence.sql'));
      await redo126(owner);
      assert.deepEqual(await own(), there);
    } finally { await owner.query('ROLLBACK'); }
  });
  console.log(`purchase-decisions: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-2000));
  throw error;
} finally {
  api.kill();
  await owner.query('UPDATE deal_settings SET enabled = false; UPDATE research_settings SET enabled = false').catch(() => {}); // the next suite may share the database
  await Promise.allSettled([owner.end(), app.end()]);
}
