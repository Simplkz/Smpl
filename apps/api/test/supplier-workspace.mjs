// TAP-190 (ADR 0026): the workspace of a supplier through the API - why a request suits, the search among all open requests, drafts, goods, files,
// versions, questions with a topic, an answer by a link taken over by a company, figures, reminders, papers, foreign companies, the rollback of 126.
// The fourteen acceptance scenarios of the phase are marked [1]..[14]; work on a phone, [13], is in supplier-workspace-browser.mjs.
// Synthetic data only; local database only. Starts the built API itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_SUPPLIER_TEST_PORT ?? 3096), origin = `http://127.0.0.1:${port}`, day = 86400_000;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl }), app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`supplier-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}
async function call(who, method, path, body, headers = {}) {
  if (body === undefined && method !== 'GET') body = {};
  const form = body instanceof FormData;
  const response = await fetch(origin + path, { method, signal: AbortSignal.timeout(8000), headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined || form ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
  const text = await response.text();
  let read; try { read = text ? JSON.parse(text) : undefined; } catch { read = text; }
  return { status: response.status, body: read, headers: response.headers };
}
async function approve(id, status = 'approved') {
  await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query('UPDATE companies SET verification_status = $2, submitted_at = now(), decided_at = now() WHERE id = $1', [id, status]);
  await owner.query('COMMIT');
}
async function company(label, sides, { categories = ['cables'], checked = true } = {}) {
  const who = await user(label), name = `ТЕСТ Кабинет ${label} ${runId}`, made = await call(who, 'POST', '/v1/companies', { legalName: name, businessType: 'TOO', ...sides });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id, own = (method, path, body, by = who) => call(by, method, `/v1/companies/${id}/${path}`, body);
  assert.equal((await own('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' })).status, 200);
  if (checked) await approve(id);
  if (sides.isSupplier) assert.equal((await own('PUT', 'supplier-profile', { categories, delivery: true })).status, 200);
  return { who, id, name, do: own };
}
const fine = (x, status = 200) => { assert.equal(x.status, status, JSON.stringify(x.body)); return x.body; };
const fileForm = (bytes, name, fields = {}) => { const form = new FormData(); for (const [key, value] of Object.entries(fields)) form.append(key, value); form.append('file', new Blob([bytes]), name); return form; };
const table = (text) => Buffer.from(`Товар;Значение\nКабель;${text}\n`);

await owner.connect(); await app.connect();
const output = [];
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (chunk) => output.push(chunk)); api.stderr.on('data', (chunk) => output.push(chunk));
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(origin + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
  await owner.query('UPDATE invite_settings SET enabled = true; UPDATE deal_settings SET enabled = true; UPDATE guest_settings SET enabled = true');
  const { rows: [{ code: other }] } = await owner.query("SELECT code FROM rfq_categories WHERE active AND code <> 'cables' AND parent_code IS DISTINCT FROM (SELECT parent_code FROM rfq_categories WHERE code = 'cables') AND parent_code IS NOT NULL ORDER BY code LIMIT 1");
  const buyer = await company('buyer', { isBuyer: true, isSupplier: false }), seller = await company('seller', { isBuyer: false, isSupplier: true }), rival = await company('rival', { isBuyer: false, isSupplier: true }), far = await company('far', { isBuyer: false, isSupplier: true }, { categories: [other] });
  const viewer = await user('viewer');
  await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'viewer')", [seller.id, viewer.id]);
  await owner.query("INSERT INTO service_roles (company_id, service, user_id, role) VALUES ($1, 'rfq', $2, 'viewer') ON CONFLICT DO NOTHING", [seller.id, viewer.id]);
  const lines = [{ name: 'Кабель ВВГнг 3х2,5', brand: 'Пример', model: 'ВВГнг-LS 3х2,5', specs: 'Сечение: не менее 2,5 мм²; Напряжение: 660 В', qty: '100', unit: 'm', analogsAllowed: true }, { name: 'Автомат С16', qty: '10', unit: 'pcs', analogsAllowed: false }];
  const draftOf = (extra = {}) => ({ title: `Кабель для объекта ${runId}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 5 * day).toISOString(), partialAllowed: true, visibility: 'feed', items: lines, ...extra });
  const publish = async (extra) => {
    const { id } = fine(await buyer.do('POST', 'requests', draftOf(extra)), 201), out = fine(await buyer.do('POST', `requests/${id}/publish`));
    if (out.status === 'pending_moderation') { await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica'); await owner.query("UPDATE purchase_requests SET status = 'open', published_at = now() WHERE id = $1", [id]); await owner.query('COMMIT'); }
    return id;
  };
  const offer = (extra = {}, items = [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '50000', qty: '100' }, { lineNo: 2, availability: 'to_order', unitPriceMinor: '120000', qty: '10' }]) =>
    ({ deliveryMode: 'delivery', deliveryCostMinor: '300000', leadDays: 5, vatIncluded: true, validUntil: new Date(Date.now() + 20 * day).toISOString(), preliminary: true, requestRevision: 1, items, ...extra });
  const id = await publish(), closed = await publish({ visibility: 'invited', title: `Закрытая закупка ${runId}` });
  const kinds = async (who) => (await call(who, 'GET', '/v1/rfq/notifications')).body.items.map((x) => x.kind);

  await check('why a request suits is told in facts, and a supplier of other goods finds the request itself', async () => {
    const mine = fine(await seller.do('GET', 'feed')).items.find((x) => x.id === id);
    assert.ok(mine.why.some((x) => x.code === 'category'), JSON.stringify(mine.why));
    assert.ok(!mine.why.some((x) => x.code === 'goods' || x.code === 'past'), 'nothing is said about goods and answers that are not there');
    assert.ok(!fine(await far.do('GET', 'feed')).items.some((x) => x.id === id));
    assert.equal((await far.do('GET', `feed/${id}`)).status, 404);
    const all = fine(await far.do('GET', 'open-requests')).items, found = all.find((x) => x.id === id);
    assert.equal(found.reach, false);
    assert.ok(!JSON.stringify(all).includes(buyer.name) && !all.some((x) => x.id === closed), 'neither the buyer nor a request for invited suppliers only');
    assert.equal(fine(await far.do('GET', `open-requests?q=${encodeURIComponent('автомат с16')}`)).items.filter((x) => x.id === id).length, 1, 'a line is found by its name');
    assert.deepEqual(fine(await far.do('GET', 'open-requests?q=%25')).items, [], 'a percent sign is only a sign');
    assert.equal((await far.do('POST', `open-requests/${closed}`)).status, 404);
    fine(await far.do('POST', `open-requests/${id}`), 204);
    assert.equal(fine(await far.do('GET', `feed/${id}`)).items.length, 2);
    assert.equal((await far.do('POST', `open-requests/${id}`, {}, viewer)).status, 404);
  });

  let goods;
  await check('a list of goods: read strictly, one article is one goods, nothing is invented, foreign companies see nothing', async () => {
    const rows = [{ name: 'Кабель ВВГнг 3х2,5', maker: 'Пример', model: 'ВВГнг-LS 3х2,5', article: 'KB-325', specs: 'Сечение: 2,5 мм²', unit: 'm', priceMinor: '48000', vatIncluded: true, stock: '500', leadDays: 2, document: 'Паспорт кабеля' }, { name: 'Автомат С16 однополюсный', unit: 'pcs' }];
    assert.deepEqual(fine(await seller.do('POST', 'supplier-goods', { items: rows })), { added: 2, changed: 0 });
    assert.deepEqual(fine(await seller.do('POST', 'supplier-goods', { items: [{ name: 'Кабель ВВГнг 3х2,5', article: 'kb 325', unit: 'm', priceMinor: '49000' }] })), { added: 0, changed: 1 }, 'the spelling of an article does not matter');
    goods = fine(await seller.do('GET', 'supplier-goods'));
    const cable = goods.items.find((x) => x.article), breaker = goods.items.find((x) => !x.article);
    assert.deepEqual([goods.all, cable.priceMinor, cable.maker, cable.stock, breaker.priceMinor, breaker.stock, breaker.leadDays], [2, '49000', 'Пример', '500', null, null, null], 'a row of a file changes only what it names');
    for (const [row, field] of [[{ name: '', unit: 'm' }, 'items.1.name'], [{ name: 'x', unit: 'm', priceMinor: '0' }, 'items.1.priceMinor'], [{ name: 'x', unit: 'm', price: 5 }, 'items.1.price'], [{ name: 'x', unit: 'nope' }, 'unit']]) { const bad = await seller.do('POST', 'supplier-goods', { items: [row] }); assert.deepEqual([bad.status, bad.body.field], [400, field]); }
    assert.equal((await seller.do('GET', 'supplier-goods', undefined, viewer)).status, 403);
    assert.equal((await rival.do('GET', 'supplier-goods')).body.all, 0);
    assert.equal((await rival.do('DELETE', `supplier-goods/${cable.id}`)).status, 404);
    assert.equal((await call(rival.who, 'GET', `/v1/companies/${seller.id}/supplier-goods`)).status, 404);
    const why = fine(await seller.do('GET', 'feed')).items.find((x) => x.id === id).why;
    assert.deepEqual(why.find((x) => x.code === 'goods'), { code: 'goods', n: 1, of: 2 });
    assert.deepEqual(why.find((x) => x.code === 'stock'), { code: 'stock', n: 1 });
    await owner.query("UPDATE supplier_goods SET stock_at = now() - interval '8 days' WHERE id = $1", [cable.id]);
    assert.ok(!fine(await seller.do('GET', 'feed')).items.find((x) => x.id === id).why.some((x) => x.code === 'stock'), 'an old stock says nothing');
    const desk = fine(await seller.do('GET', `feed/${id}/desk`));
    assert.deepEqual(desk.goods.map((x) => [x.lineNo, x.items[0].how, x.items[0].stockOld]), [[1, 'model', true], [2, 'words', null]]);
  });

  await check('a draft is kept for the company, foreign ones see nothing, and it goes with the sent offer', async () => {
    const body = { leadDays: '5', items: { 1: { price: '480' } } };
    fine(await seller.do('PUT', `feed/${id}/draft`, { revision: 1, body }));
    assert.deepEqual(fine(await seller.do('GET', `feed/${id}/desk`)).draft.body, body);
    assert.equal(fine(await seller.do('GET', `feed/${id}/desk`, undefined, viewer)).draft, null);
    assert.equal(fine(await rival.do('GET', `feed/${id}/desk`)).draft, null);
    assert.deepEqual(fine(await seller.do('GET', 'offer-drafts')).items.map((x) => [x.requestId, x.open, x.old]), [[id, true, false]]);
    assert.equal(fine(await seller.do('GET', 'supplier-counts')).counts.drafts, 1);
    assert.equal((await seller.do('PUT', `feed/${id}/draft`, { revision: 7, body })).status, 409);
    assert.equal((await rival.do('PUT', `feed/${closed}/draft`, { revision: 1, body })).status, 404);
    assert.equal((await seller.do('PUT', `feed/${id}/draft`, { revision: 1, body: { a: 'x'.repeat(5000) } })).body.field, 'body');
  });

  let files;
  await check('[1] a registered supplier sends an offer with what exactly it offers and with files; [10] the buyer receives all of it', async () => {
    files = fine(await seller.do('POST', `feed/${id}/files`, fileForm(table('паспорт'), 'Паспорт.csv')), 201).items;
    assert.equal(fine(await seller.do('POST', `feed/${id}/files`, fileForm(table('паспорт'), 'Ещё раз.csv')), 201).items.length, 1, 'the same file is kept once');
    assert.equal((await seller.do('POST', `feed/${id}/files`, fileForm(Buffer.from('MZ\u0000\u0001 not a paper'), 'КП.pdf'))).status, 422);
    assert.equal((await rival.do('POST', `feed/${closed}/files`, fileForm(table('x'), 'x.csv'))).status, 404);
    const items = [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '50000', qty: '100', goods: { maker: 'Пример', model: 'ВВГнг-LS 3х2,5', article: 'KB-325' }, deviation: 'Бухты по 50 м вместо 100 м' }, { lineNo: 2, availability: 'to_order', unitPriceMinor: '120000', qty: '10' }];
    for (const [change, field] of [[{ goods: { maker: 'a', price: '1' } }, 'items.1.goods'], [{ goods: { model: '+7 701 234 56 78' } }, 'items.1.goods'], [{ deviation: 'пишите на a@b.kz' }, 'items.1.deviation']]) { const bad = await seller.do('PUT', `feed/${id}/offer`, offer({}, [{ ...items[0], ...change }, items[1]])); assert.deepEqual([bad.status, bad.body.field], [400, field], JSON.stringify(bad.body)); }
    assert.equal((await rival.do('PUT', `feed/${id}/offer`, offer({ files: [files[0].id] }))).body.field, 'files', 'a foreign file is no file');
    const sent = fine(await seller.do('PUT', `feed/${id}/offer`, offer({ files: [files[0].id] }, items)));
    assert.deepEqual([sent.version, sent.files.map((x) => x.name), sent.items[0].goods.article, sent.items[0].deviation], [1, ['Паспорт.csv'], 'KB-325', items[0].deviation]);
    assert.equal(fine(await seller.do('GET', `feed/${id}/desk`)).draft, null, 'the draft went with the offer');
    const seen = fine(await buyer.do('GET', `requests/${id}/comparison`)), cell = seen.lines[0].offers[0];
    assert.deepEqual([cell.goods, cell.deviation, seen.offers[0].files.length], [items[0].goods, items[0].deviation, 1]);
    assert.ok(!JSON.stringify(seen).includes(seller.name));
    const got = await buyer.do('GET', `requests/${id}/offer-files/${files[0].id}`);
    assert.deepEqual([got.status, got.headers.get('x-content-type-options')], [200, 'nosniff']);
    assert.ok((await kinds(buyer.who)).includes('offer_received'));
  });
  await check('[4] sent again it is a new version of the same offer; [9] every version stays whole; a sent file cannot be taken away', async () => {
    const more = fine(await seller.do('POST', `feed/${id}/files`, fileForm(table('сертификат'), 'Сертификат.csv')), 201).items.find((x) => x.name === 'Сертификат.csv');
    fine(await seller.do('PUT', `feed/${id}/offer`, offer({ files: [more.id], leadDays: 7, warrantyMonths: 12 }, [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '47000', qty: '100' }, { lineNo: 2, availability: 'to_order', unitPriceMinor: '120000', qty: '10' }])));
    assert.equal(fine(await buyer.do('GET', `requests/${id}/comparison`)).offers.length, 1, 'one supplier is one offer');
    const { items } = fine(await seller.do('GET', `feed/${id}/offer/versions`));
    assert.deepEqual(items.map((x) => [x.version, x.leadDays, x.items[0].unitPriceMinor, x.files[0].name, x.items[0].deviation]), [[2, 7, '47000', 'Сертификат.csv', null], [1, 5, '50000', 'Паспорт.csv', 'Бухты по 50 м вместо 100 м']]);
    assert.equal((await seller.do('DELETE', `feed/${id}/files/${files[0].id}`)).status, 409);
    assert.equal((await rival.do('GET', `feed/${id}/offer/versions`)).status, 404);
    await assert.rejects(app.query('SELECT * FROM offer_files'), /permission denied/);
  });
  await check('[5] a part of a request with several lines: taken where the buyer allows it, refused where not', async () => {
    const part = [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '51000', qty: '100' }, { lineNo: 2, availability: 'unavailable' }];
    fine(await rival.do('PUT', `feed/${id}/offer`, offer({}, part)));
    const whole = await publish({ partialAllowed: false, title: `Только целиком ${runId}` });
    assert.equal((await rival.do('PUT', `feed/${whole}/offer`, offer({}, part))).status, 400);
  });
  await check('[6] goods that differ and [7] a paper that is missing: said, marked in the decision, never hidden; [11] the decision counts with them', async () => {
    const need = await publish({ title: `С документами ${runId}`, documents: ['certificate'] });
    const equivalent = (value, meets) => [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '30000', qty: '100', analog: true, analogNote: 'Другая марка', analogParams: [{ asked: 'Сечение: не менее 2,5 мм²', meets, value }, { asked: 'Напряжение: 660 В', meets: true }] }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '100000', qty: '10' }];
    const bad = await seller.do('PUT', `feed/${need}/offer`, offer({}, equivalent('1,5 мм²', false)));
    fine(bad);
    fine(await rival.do('PUT', `feed/${need}/offer`, offer({ documents: ['certificate'], leadDays: 3 }, [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '52000', qty: '100', deviation: 'Цвет оболочки серый, а не чёрный' }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '110000', qty: '10' }])));
    const seen = fine(await buyer.do('GET', `requests/${need}/comparison`)), no = (x) => seen.offers.find((o) => o.leadDays === x).supplierNo;
    const decision = fine(await buyer.do('GET', `requests/${need}/decision/options`)), fit = (n) => decision.fits.find((x) => x.lineNo === 1 && x.supplierNo === n);
    assert.deepEqual([fit(no(5)).state, fit(no(5)).kind], ['no', 'unfit'], 'cheap goods that differ do not enter');
    assert.deepEqual([fit(no(3)).state, fit(no(3)).kind, fit(no(3)).deviation], ['ask', 'potential', 'Цвет оболочки серый, а не чёрный'], 'a difference named by the supplier is a question, not a match');
    assert.ok(decision.left.some((x) => x.supplierNo === no(5) && x.reason === 'unfit'));
    assert.equal(seen.offers.find((o) => o.supplierNo === no(5)).documents, null, 'a paper that was not named is not shown as named');
  });
  await check('[8] the buyer changes the request: an answer to the former revision is refused, the draft is kept and says what changed', async () => {
    const moving = await publish({ title: `Меняется ${runId}` }), body = { items: { 1: { price: '10' }, 2: { price: '20' } } };
    fine(await seller.do('PUT', `feed/${moving}/draft`, { revision: 1, body }));
    const revised = await buyer.do('POST', `requests/${moving}/revisions`, draftOf({ title: `Меняется ${runId}`, items: [{ ...lines[0], qty: '150' }, lines[1]] }));
    assert.ok([200, 201].includes(revised.status), JSON.stringify(revised.body));
    const { rows: [now] } = await owner.query('SELECT current_revision AS n, status FROM purchase_requests WHERE id = $1', [moving]);
    assert.deepEqual(now, { n: 2, status: 'open' });
    assert.equal((await seller.do('PUT', `feed/${moving}/offer`, offer({ requestRevision: 1 }))).status, 409);
    const { draft } = fine(await seller.do('GET', `feed/${moving}/desk`));
    assert.deepEqual([draft.revision, draft.changed, draft.body], [1, [1], body]);
    assert.deepEqual(fine(await seller.do('GET', 'offer-drafts')).items.filter((x) => x.requestId === moving).map((x) => x.old), [true]);
  });
  await check('a question with a topic waits until it is answered; the supplier sees where', async () => {
    const { items: [thread] } = fine(await seller.do('GET', 'messages?side=supplier')), at = fine(await seller.do('GET', 'offers')).items.find((x) => x.requestId === id);
    assert.ok(thread && at);
    assert.equal((await buyer.do('POST', `messages/${at.id}`, { body: 'Какая гарантия?', topic: 'bribe' })).body.field, 'topic');
    fine(await buyer.do('POST', `messages/${at.id}`, { body: 'Пришлите сертификат', topic: 'documents' }), 201);
    const waits = async () => fine(await seller.do('GET', 'offers')).items.find((x) => x.requestId === id).asks;
    assert.equal(await waits(), true);
    const { counts } = fine(await seller.do('GET', 'supplier-counts'));
    assert.deepEqual([counts.asks, counts.todo.some((x) => x.kind === 'clarify' && x.requestId === id)], [1, true]);
    assert.equal(fine(await seller.do('GET', `messages/${at.id}`)).items.at(-1).topic, 'documents');
    fine(await seller.do('POST', `messages/${at.id}`, { body: 'Приложили к предложению' }), 201);
    assert.equal(await waits(), false);
    assert.equal((await rival.do('POST', `messages/${at.id}`, { body: 'x', topic: 'terms' })).status, 404);
  });

  const key = () => randomBytes(32).toString('base64url'), link = async (x) => fine(await buyer.do('POST', `requests/${x}/links`, { note: 'База' }), 201).token;
  const guest = (token, mine, extra = {}) => call(null, 'POST', '/v1/public/guest-answers/send', { token, key: mine, submission: randomUUID(), revision: 1, questions: 0, contact: { company: 'ТЕСТ По ссылке', person: 'Тестовый человек', phone: '+7 700 000 00 09' }, answer: { items: [{ lineNo: 1, state: 'price', unitPriceMinor: '45000' }] }, consent: true, ...extra });
  await check('[2] an offer by a link without an account; [3] a made-up, an expired and a revoked link are all the same nothing', async () => {
    const good = await link(closed), mine = key();
    assert.equal(fine(await guest(good, mine)).answer.version, 1);
    assert.equal((await guest(key(), key())).status, 404);
    const old = await link(closed);
    await owner.query("UPDATE request_links SET created_at = now() - interval '40 days', expires_at = now() - interval '1 day' WHERE token_hash = $1", [createHash('sha256').update(old).digest()]);
    assert.equal((await guest(old, key())).status, 404);
    const gone = await buyer.do('POST', `requests/${closed}/links`, { note: 'x' });
    assert.ok([200, 204].includes((await buyer.do('DELETE', `request-links/${gone.body.id}`)).status));
    assert.equal((await guest(gone.body.token, key())).status, 404);
  });
  await check('a checked company takes its answer by a link over; without the key, without the check, twice by another - nothing', async () => {
    const token = await link(closed), mine = key(), fresh = await company('fresh', { isBuyer: false, isSupplier: true }, { checked: false });
    fine(await guest(token, mine));
    const bind = (who, k = mine) => who.do('POST', 'request-links/bind', { token, key: k });
    assert.equal((await bind(rival, key())).status, 404);
    const waits = await bind(fresh);
    assert.deepEqual([waits.status, waits.body.message], [403, 'COMPANY_NOT_CHECKED']);
    assert.equal((await fresh.do('GET', `feed/${closed}`)).status, 404, 'an unchecked company gets nothing by it');
    await approve(fresh.id);
    const bound = fine(await bind(fresh));
    assert.deepEqual([bound.requestId, bound.answer.body.items[0].unitPriceMinor], [closed, '45000']);
    assert.equal((await bind(rival)).status, 404, 'taken once');
    assert.equal(fine(await buyer.do('GET', `requests/${closed}/guest-answers`)).items.filter((x) => !x.withdrawnAt).length, 2, 'the answer stays until the company has sent its own');
    fine(await fresh.do('PUT', `feed/${closed}/offer`, offer({}, [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '45000', qty: '100' }, { lineNo: 2, availability: 'unavailable' }])));
    assert.equal(fine(await buyer.do('GET', `requests/${closed}/guest-answers`)).items.filter((x) => !x.withdrawnAt).length, 1, 'one supplier is counted once');
  });

  await check('[12] [14] a supplier sees neither an offer, a file, a paper nor a figure of another company', async () => {
    for (const path of [`requests/${id}/offer-files/${files[0].id}`, `requests/${id}/comparison`]) assert.ok([404, 409].includes((await rival.do('GET', path)).status), path);
    for (const path of ['supplier-figures', 'supplier-counts', 'papers', 'offer-drafts', 'offers', `feed/${id}/desk`]) assert.equal((await call(rival.who, 'GET', `/v1/companies/${seller.id}/${path}`)).status, 404, path);
    const page = JSON.stringify([fine(await rival.do('GET', `feed/${id}`)), fine(await rival.do('GET', `feed/${id}/desk`)), fine(await rival.do('GET', 'supplier-figures'))]);
    assert.ok(!page.includes(seller.name) && !page.includes('47000') && !page.includes('KB-325'));
    assert.equal((await buyer.do('GET', `requests/${closed}/offer-files/${files[0].id}`)).status, 404);
  });
  await check('papers: a file behind each, whose goods an official representative speaks for is named, nobody is confirmed by it', async () => {
    const add = (fields, by = seller) => by.do('POST', 'papers', fileForm(table('письмо завода'), 'Письмо.csv', fields));
    assert.equal((await add({ kind: 'official', title: 'Письмо завода' })).body.field, 'brand');
    const { items: [paper] } = fine(await add({ kind: 'official', title: 'Письмо завода', brand: 'Пример', validUntil: '2027-12-31' }), 201);
    assert.ok(!JSON.stringify(paper).includes('erified'));
    assert.equal((await rival.do('GET', `papers/${paper.id}/file`)).status, 404);
    const listed = fine(await seller.do('POST', `feed/${id}/files/paper`, { paper: paper.id }), 201).items;
    assert.ok(listed.some((x) => x.name === 'Письмо.csv'));
    assert.equal((await rival.do('POST', `feed/${id}/files/paper`, { paper: paper.id })).status, 404);
    fine(await seller.do('DELETE', `papers/${paper.id}`), 204);
    assert.deepEqual(fine(await seller.do('GET', 'papers')).items, []);
  });
  await check('the profile: brands and regions; a form that does not know them leaves them; a region opens requests of that region', async () => {
    const { rows: [{ code: region }] } = await owner.query("SELECT c.region_code AS code FROM purchase_requests p JOIN cities c ON c.code = p.city_code WHERE p.id = $1", [id]);
    const base = { categories: ['cables'], delivery: true };
    assert.deepEqual(fine(await rival.do('PUT', 'supplier-profile', { ...base, brands: ['Пример'], regions: region ? [region] : [] })).brands, ['Пример']);
    assert.deepEqual(fine(await rival.do('PUT', 'supplier-profile', base)).brands, ['Пример']);
    assert.equal((await rival.do('PUT', 'supplier-profile', { ...base, regions: ['nowhere'] })).body.field, 'regions');
    assert.equal((await rival.do('PUT', 'supplier-profile', { ...base, brands: ['a@b.kz'] })).body.field, 'brands');
    assert.ok(fine(await rival.do('GET', 'feed')).items.find((x) => x.id === id).why.some((x) => x.code === 'brand' && x.text === 'Пример'));
  });
  await check('figures keep a chosen offer, opened contacts and a confirmed purchase apart, and say why offers were not chosen', async () => {
    const x = fine(await seller.do('GET', 'supplier-figures?months=6'));
    assert.deepEqual([x.sent, x.chosen, x.opened, x.done], [2, 0, 0, 0]);
    assert.equal(x.quality.rating.average, null);
    assert.equal(x.quality.asked, 1);
    assert.ok(!Object.keys(x).some((name) => /revenue|income/i.test(name)));
    fine(await seller.do('PUT', `feed/${await publish({ title: `Не наше ${runId}` })}/decline`, { reason: 'no_goods' }), 204);
    assert.deepEqual(fine(await seller.do('GET', 'supplier-figures')).declines, [{ reason: 'no_goods', n: 1 }]);
    assert.equal((await seller.do('GET', 'supplier-figures?months=5')).body.field, 'months');
    assert.equal(fine(await buyer.do('GET', 'supplier-counts')).counts, null);
  });
  await check('lists of the feed: answered, finished; reminders come once and only to whom they concern', async () => {
    assert.ok(fine(await seller.do('GET', 'feed?scope=answered')).items.some((x) => x.id === id));
    const soon = await publish({ title: `Скоро закроется ${runId}` });
    fine(await seller.do('PUT', `feed/${soon}/saved`));
    await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE purchase_requests SET offers_due_at = now() + interval '3 hours' WHERE id = $1", [soon]);
    await owner.query("UPDATE offers SET valid_until = now() + interval '30 hours' WHERE request_id = $1 AND supplier_company_id = $2", [id, seller.id]);
    await owner.query('COMMIT');
    assert.ok((await app.query('SELECT supplier_remind() AS n')).rows[0].n >= 2);
    assert.equal((await app.query('SELECT supplier_remind() AS n')).rows[0].n, 0);
    const mine = await kinds(seller.who), theirs = await kinds(rival.who);
    assert.ok(mine.includes('deadline_near') && mine.includes('offer_ending') && !theirs.includes('deadline_near'));
    await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE purchase_requests SET status = 'closed', close_reason = 'not_needed', closed_at = now() WHERE id = $1", [id]);
    await owner.query('COMMIT');
    assert.deepEqual(fine(await seller.do('GET', 'feed?scope=finished')).items.map((x) => [x.id, x.status, x.budgetMinor]), [[id, 'closed', undefined]]);
  });
  await check('letters about new requests once a day: one pending letter, the rest only in the cabinet', async () => {
    const settings = { locale: 'ru', emailNewRequests: true, emailOffers: true, emailSelection: true };
    assert.equal(fine(await call(seller.who, 'PUT', '/v1/rfq/notifications/settings', { ...settings, matchedDaily: true, emailReminders: false })).matchedDaily, true);
    assert.equal(fine(await call(seller.who, 'PUT', '/v1/rfq/notifications/settings', settings)).matchedDaily, true, 'an older page changes nothing here');
    const at = new Date();
    await publish({ title: `Раз ${runId}` }); await publish({ title: `Два ${runId}` });
    const { rows } = await owner.query("SELECT email_state AS state, count(*)::int AS n, bool_and(email_due_at > now()) AS later FROM rfq_notifications WHERE recipient_id = $1 AND kind = 'request_matched' AND created_at >= $2 GROUP BY 1 ORDER BY 1", [seller.who.id, at]);
    assert.deepEqual(rows.map((x) => [x.state, x.n]), [['pending', 1], ['skipped', 1]]);
    assert.equal(rows[0].later, true);
  });
  await check('the rollback of 126 refuses to lose data, and without data takes everything back', async () => {
    const read = (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
    const down = read('rollback/126_supplier_workspace.down.sql'), up = read('126_supplier_workspace.sql');
    await owner.query('BEGIN');
    await assert.rejects(owner.query(down), /data of migration 126/);
    await owner.query('ROLLBACK');
    await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("DELETE FROM offer_drafts; DELETE FROM supplier_goods; DELETE FROM supplier_papers; DELETE FROM request_openings; UPDATE offer_versions SET files = NULL; DELETE FROM offer_files; UPDATE offer_items SET goods = NULL, deviation = NULL; UPDATE supplier_profiles SET brands = NULL, regions = NULL; UPDATE rfq_messages SET topic = NULL; UPDATE link_answers SET company_id = NULL");
    await owner.query('SET LOCAL session_replication_role = origin');
    await owner.query(down); await owner.query(up);
    await owner.query('ROLLBACK');
  });
  console.log(`supplier workspace: ${passed} checks passed`);
} catch (error) {
  console.error('FAIL', error);
  console.error(Buffer.concat(output).toString().slice(-3000));
  process.exitCode = 1;
} finally {
  await owner.query('UPDATE guest_settings SET enabled = false; UPDATE invite_settings SET enabled = false; UPDATE deal_settings SET enabled = false').catch(() => {}); // the next suite may share the database
  api.kill(); await owner.end(); await app.end();
}
