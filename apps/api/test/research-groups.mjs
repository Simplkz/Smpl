// TAP-119: a purchase of many positions - the sum, one offer for several positions, versions, the passport, the way to one request,
// rights, limits, the rollback. Invented data only; local database only. Starts the built API itself.
// Needs MIGRATION_DATABASE_URL (owner role) and DATABASE_URL (smpl_app).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { strFromU8, unzipSync } from 'fflate';
import pg from 'pg';
import { offerPdf, sheetDocx } from './document-samples.mjs';

const { total } = createRequire(import.meta.url)('../dist/research/groups/total.js');
const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_RESEARCH_GROUPS_TEST_PORT ?? 3061);
const origin = `http://127.0.0.1:${port}`, runId = randomUUID().slice(0, 8);
const owner = new pg.Client({ connectionString: ownerUrl }), app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }

await check('the sum: only budgets are added, different terms never go into one figure', () => {
  const at = (no, mid, more = {}) => ({ no, basis: { vat: 'included', delivery: 'excluded' }, estimate: mid === null ? null : { kind: 'offer', count: 3, minMinor: String(mid - 10), midMinor: String(mid), maxMinor: String(mid + 10) }, ...more });
  const plain = total([at(1, 100), at(2, 200), at(3, null)]);
  assert.deepEqual(plain.sums, [{ vat: 'included', delivery: 'excluded', count: 2, minMinor: '280', midMinor: '300', maxMinor: '320' }]);
  assert.deepEqual([plain.positions, plain.priced, plain.without], [3, 2, [3]]);
  const mixed = total([at(1, 100), at(2, 200), at(3, 50, { basis: { vat: 'excluded', delivery: 'excluded' } })]);
  assert.deepEqual(mixed.sums.map((x) => [x.vat, x.count, x.midMinor]), [['included', 2, '300'], ['excluded', 1, '50']]);
  const big = total([at(1, 1), { ...at(2, 1), estimate: { kind: 'catalog', count: 1, minMinor: '999999999999999999', midMinor: '999999999999999999', maxMinor: '999999999999999999' } }]);
  assert.deepEqual([big.sums[0].midMinor, big.single, big.catalog], ['1000000000000000000', [2], [2]], 'no rounding of big sums');
  assert.deepEqual(total([]), { complete: false, unchecked: [], sums: [], positions: 0, priced: 0, without: [], single: [], catalog: [] });
});

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`groups-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}
const raw = (who, method, path, body) => fetch(origin + path, { method, signal: AbortSignal.timeout(20000), headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined || body instanceof FormData ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined || body instanceof FormData ? body : JSON.stringify(body) });
const call = async (...args) => { const response = await raw(...args), text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) : undefined }; };
async function company(label) {
  const who = await user(label);
  const made = await call(who, 'POST', '/v1/companies', { legalName: `Списки ${label} ${runId}`, businessType: 'TOO', isBuyer: true, isSupplier: false });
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
  const buyer = await company('buyer'), other = await company('other');
  const [procurement, sales, viewer] = [await colleague(buyer, 'procurement'), await colleague(buyer, 'sales'), await colleague(buyer, 'viewer')];
  const recent = (days) => new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10), later = new Date(Date.now() + 40 * 86400_000).toISOString().slice(0, 10);
  const item = (title, qty, unit, more = {}) => ({ title, categoryCode: 'cables', qty, unit, ...more });
  const three = [item('Кабель ВВГнг-LS 3x2,5', '600', 'm', { lines: [{ name: 'Сечение жилы', value: '2,5', unit: 'мм²', must: true, origin: 'need' }] }), item('Гофра 20 мм', '300', 'm'), item('Автомат 16 А', '12', 'pcs')];
  const form = { title: 'Электрика для склада', context: 'commercial', place: 'Актобе', neededBy: later, items: three };
  let group;

  await check('a list becomes positions, each an ordinary research; the sum is empty until there are prices', async () => {
    const made = await buyer.do('POST', '/groups', form, procurement);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    group = made.body;
    assert.deepEqual(group.rows.map((x) => [x.no, x.title, x.qty, x.unit, x.estimate]), [[1, 'Кабель ВВГнг-LS 3x2,5', '600', 'm', null], [2, 'Гофра 20 мм', '300', 'm', null], [3, 'Автомат 16 А', '12', 'pcs', null]]);
    assert.deepEqual([group.result.total.sums, group.result.total.without], [[], [1, 2, 3]]);
    const one = (await buyer.do('GET', `/${group.rows[0].id}`)).body;
    assert.deepEqual([one.body.need, one.body.spec.lines.length, one.group], [{ qty: '600', unit: 'm', place: 'Актобе', neededBy: later }, 1, { id: group.id, title: form.title, no: 1 }]);
    const [card] = (await buyer.do('GET', '/groups')).body.items;
    assert.deepEqual([card.title, card.positions, card.priced, card.version], [form.title, 3, 0, null]);
    assert.ok((await buyer.do('GET')).body.items.every((x) => x.group === group.id));
    assert.equal((await buyer.do('GET', '/about')).body.plan.used.researches, 3, 'every position counts as a research');
  });

  await check('a wrong line is named and nothing is made', async () => {
    for (const [items, field] of [[[three[0], item('Б', '1', 'm')], 'items.2.title'], [[item('Кабель', '0', 'm')], 'items.1.qty'], [[item('Кабель', '1', 'mile')], 'items.1.unit'], [[{ ...three[0], categoryCode: 'none' }], 'items.1.categoryCode'],
      [[], 'items'], [Array.from({ length: 51 }, () => three[0]), 'items'], [[{ ...three[0], price: '1' }], 'items.1.price'], [[{ ...three[0], lines: [{ name: 'a', value: 'b', must: true, origin: 'source', doc: { id: randomUUID(), name: 'x' } }] }], 'items.1.lines']]) {
      const answer = await buyer.do('POST', '/groups', { ...form, items });
      assert.deepEqual([answer.status, answer.body.field], [400, field], JSON.stringify(answer.body));
    }
    assert.equal((await buyer.do('GET', '/groups')).body.items.length, 1);
    assert.equal((await buyer.do('GET')).body.items.length, 3);
  });

  await check('rights: strangers and the sales side see nothing, a viewer only looks, the tables are closed', async () => {
    const strange = (await other.do('POST', '/groups', form)).body;
    for (const [method, at, body] of [['GET', `/groups/${group.id}`], ['PUT', `/groups/${group.id}`, { title: 'Чужое' }], ['POST', `/groups/${group.id}/positions`, { items: three }], ['POST', `/groups/${group.id}/versions`, { positions: group.positions.map(({ id, revision }) => ({ id, revision })) }], ['GET', `/${group.id}/journal`]]) {
      assert.equal((await other.do(method, at, body)).status, 404, `${method} ${at}`);
      if (method !== 'GET') assert.equal((await buyer.do(method, at, body, viewer)).status, 403);
      assert.equal((await buyer.do(method, at, body, sales)).status, 403);
    }
    assert.equal((await buyer.do('GET', `/groups/${group.id}`, undefined, viewer)).status, 200);
    assert.deepEqual((await other.do('GET', '/groups')).body.items.map((x) => x.id), [strange.id]);
    for (const table of ['research_groups', 'research_group_versions', 'research_group_remarks']) await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/, table);
    // A position of a stranger inside one's own confirmation, a document of a stranger.
    const sent = (await other.send(strange.id, await offerPdf())).body, price = { kind: 'offer', source: 'ТОО «Чужой»', date: recent(1), priceMinor: '100', qty: '1', unit: 'm', vat: 'included', delivery: 'excluded', match: 'same', doc: { id: sent.id, name: 'x' } };
    assert.equal((await other.do('POST', `/groups/${strange.id}/documents/${sent.id}/confirm`, { positions: [{ id: group.rows[0].id, revision: 1, prices: [price] }] })).status, 400);
    assert.equal((await buyer.do('POST', `/groups/${group.id}/documents/${sent.id}/confirm`, { positions: [{ id: group.rows[0].id, revision: 1, prices: [price] }] })).status, 400);
    assert.equal((await buyer.do('GET', `/${group.rows[0].id}`)).body.body.prices.length, 0);
  });

  const priceFrom = (doc, i, more = {}) => { const x = doc.found.items[i]; return { kind: 'offer', source: 'ТОО «Пример Кабель», № 27/12', date: recent(8), priceMinor: x.priceMinor, qty: '1', unit: x.unit, vat: 'included', delivery: 'excluded', match: 'same', doc: { id: doc.id, name: doc.name, ...x.at }, ...more }; };
  let doc;
  await check('one offer gives prices to several positions at once, once, with the place of each', async () => {
    const pdf = await offerPdf();
    doc = (await buyer.send(group.id, pdf, { by: procurement })).body;
    assert.equal(doc.found.items.length, 3, JSON.stringify(doc));
    assert.equal((await buyer.send(group.id, sheetDocx(), { kind: 'technical', name: 'Паспорт.docx' })).status, 400, 'a data sheet belongs to its position');
    assert.equal((await buyer.send(group.id, pdf)).status, 409, 'the same file twice');
    const positions = group.positions.map((x, i) => ({ id: x.id, revision: x.revision, prices: [priceFrom(doc, i)] })), at = `/groups/${group.id}/documents/${doc.id}/confirm`;
    // One stale position stops all of them.
    assert.equal((await buyer.do('POST', at, { positions: [positions[0], { ...positions[1], revision: 7 }] })).status, 409);
    assert.equal((await buyer.do('POST', at, { positions: [positions[0], positions[0]] })).status, 400);
    assert.equal((await buyer.do('GET', `/groups/${group.id}`)).body.result.total.priced, 0, 'nothing of a refused confirmation stays');
    const done = await buyer.do('POST', at, { positions });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    group = done.body;
    assert.deepEqual(group.rows.map((x) => x.estimate.midMinor), ['24900000', '2865000', '1500000']);
    assert.deepEqual(group.result.total.sums, [{ vat: 'included', delivery: 'excluded', count: 3, minMinor: '29265000', midMinor: '29265000', maxMinor: '29265000' }], 'the total of the offer itself');
    assert.deepEqual(group.result.total.single, [1, 2, 3]);
    assert.equal((await buyer.do('POST', at, { positions: group.positions.map((x, i) => ({ id: x.id, revision: x.revision, prices: [priceFrom(doc, i)] })) })).status, 409, 'confirmed once');
    const one = (await buyer.do('GET', `/${group.rows[1].id}`)).body;
    assert.deepEqual([one.body.prices[0].checked, one.body.prices[0].doc.page, one.documents[0].group], [true, 1, group.id]);
    assert.equal((await raw(buyer.who, 'GET', `${buyer.path}/${group.rows[1].id}/documents/${doc.id}/file`)).status, 200, 'the position shows its source');
    // A list document is confirmed and removed only in the list.
    assert.equal((await buyer.do('DELETE', `/${group.rows[1].id}/documents/${doc.id}`)).status, 404);
  });

  await check('a position is worked on as before; the list shows it, a position without prices is named', async () => {
    const one = (await buyer.do('GET', `/${group.rows[0].id}`)).body;
    const price = (n, priceMinor) => ({ kind: 'offer', source: `ТОО «Поставщик ${n}»`, date: recent(n), priceMinor, qty: '1', unit: 'm', vat: 'included', delivery: 'excluded', match: 'same' });
    const { title, categoryCode, context, body, revision } = one;
    const saved = await buyer.do('PUT', `/${one.id}`, { title, categoryCode, context, ...body, prices: [...body.prices, price(2, '40000'), price(3, '43000')], revision });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const added = await buyer.do('POST', `/groups/${group.id}/positions`, { items: [item('Лоток 100x50', '40', 'm')] });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    group = added.body;
    assert.deepEqual([group.rows[0].estimate.midMinor, group.rows[0].estimate.count, group.rows.at(-1).no, group.result.total.without], [String(Math.round((41500 + 40000 + 43000) / 3) * 600), 3, 4, [4]]);
    assert.equal(group.result.total.sums[0].count, 3);
    // Taken out of the list, not lost; its number is not given again.
    assert.equal((await buyer.do('PUT', `/${group.rows[3].id}/archive`, { archived: true })).status, 200);
    group = (await buyer.do('GET', `/groups/${group.id}`)).body;
    assert.deepEqual([group.rows.length, group.removed.map((x) => x.no)], [3, [4]]);
  });

  let version;
  const now = () => group.positions.map(({ id, revision }) => ({ id, revision }));
  await check('a version fixes all positions and the sum of the day; later work does not touch it', async () => {
    assert.equal((await buyer.do('POST', `/groups/${group.id}/versions`, { positions: now().slice(1) })).status, 409, 'a position the person has not seen');
    assert.equal((await buyer.do('POST', `/groups/${group.id}/versions`, { positions: now().map((x) => ({ ...x, revision: 1 })) })).status, 409);
    const made = await buyer.do('POST', `/groups/${group.id}/versions`, { positions: now() });
    assert.deepEqual([made.status, made.body.no], [200, 1], JSON.stringify(made.body));
    assert.equal((await buyer.do('POST', `/groups/${group.id}/versions`, { positions: now() })).body.no, 1, 'nothing new, the same version');
    version = (await buyer.do('GET', `/groups/${group.id}/versions/1`)).body;
    assert.deepEqual([version.result.total, version.current, version.status], [group.result.total, true, 'review']);
    await assert.rejects(owner.query("UPDATE research_group_versions SET result = '{}' WHERE group_id = $1", [group.id]), /fixed/);
    const one = (await buyer.do('GET', `/${group.rows[2].id}`)).body;
    await buyer.do('PUT', `/${one.id}`, { title: one.title, categoryCode: one.categoryCode, context: one.context, ...one.body, need: { ...one.body.need, qty: '24' }, revision: one.revision });
    const after = (await buyer.do('GET', `/groups/${group.id}/versions/1`)).body;
    assert.deepEqual([after.current, after.result.rows[2].qty], [false, '12']);
    group = (await buyer.do('GET', `/groups/${group.id}`)).body;
    assert.equal((await buyer.do('POST', `/groups/${group.id}/versions`, { positions: now() })).body.no, 2);
  });

  await check('the passport of the list: PDF, Excel and Word from the fixed version, no live formulas, no way in for others', async () => {
    const at = `${buyer.path}/groups/${group.id}/versions/1`, bytes = async (name, lang = 'ru') => { const r = await raw(buyer.who, 'GET', `${at}/${name}?lang=${lang}`); assert.equal(r.status, 200, `${name} ${lang}`); assert.match(r.headers.get('content-disposition'), /^attachment/); return Buffer.from(await r.arrayBuffer()); };
    for (const lang of ['ru', 'kk']) {
      const pdf = await bytes('report.pdf', lang), xlsx = await bytes('passport.xlsx', lang), docx = await bytes('passport.docx', lang);
      assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
      const word = strFromU8(unzipSync(docx)['word/document.xml']), sheets = Object.entries(unzipSync(xlsx)).filter(([name]) => name.includes('worksheets/')).map(([, x]) => strFromU8(x));
      for (const text of ['Кабель ВВГнг-LS 3x2,5', 'Гофра 20 мм', 'Автомат 16 А', 'ТОО «Пример Кабель»', lang === 'ru' ? 'Общий ориентировочный бюджет' : 'Жалпы болжамды бюджет']) { assert.ok(word.includes(text), `Word ${lang}: ${text}`); assert.ok(sheets.join('').includes(text), `Excel ${lang}: ${text}`); }
      assert.equal(sheets.length, 5); assert.doesNotMatch(sheets.join(''), /<f>/); assert.doesNotMatch(word, /undefined|\[object|\{\w+\}/); assert.doesNotMatch(sheets.join(''), /undefined|\[object|\{\w+\}/);
      const sum = version.result.total.sums[0].midMinor, shown = new RegExp(sum.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, '[\\s\\u00a0\\u202f]'));
      assert.match(word, shown, 'the sum of the version');
      if (process.env.RESEARCH_SHOTS && lang === 'ru') for (const [name, x] of [['list.pdf', pdf], ['list.xlsx', xlsx], ['list.docx', docx]]) writeFileSync(join(process.env.RESEARCH_SHOTS, name), x);
    }
    assert.deepEqual(await bytes('passport.xlsx'), await bytes('passport.xlsx'), 'the same version, the same bytes');
    for (const [by, status] of [[sales, 403], [other.who, 404]]) assert.equal((await raw(by, 'GET', `${by === sales ? at : at.replace(buyer.id, other.id)}/report.pdf?lang=ru`)).status, status);
  });

  await check('one decision for the whole list; only an approved commercial list goes into one request form, without prices', async () => {
    const at = `/groups/${group.id}/versions/2`, requests = async () => (await owner.query('SELECT count(*)::int AS n FROM purchase_requests WHERE buyer_company_id = $1', [buyer.id])).rows[0].n;
    assert.equal((await buyer.do('POST', `${at}/remarks`, { kind: 'approved' }, procurement)).status, 403);
    assert.equal((await buyer.do('POST', `${at}/remarks`, { kind: 'returned' })).status, 400, 'a return needs a reason');
    assert.equal((await buyer.do('POST', `${at}/carry`, { confirmed: true })).status, 409);
    assert.equal((await buyer.do('POST', `${at}/remarks`, { kind: 'comment', remark: 'Проверьте автомат' }, procurement)).status, 200);
    const decided = await buyer.do('POST', `${at}/remarks`, { kind: 'approved' });
    assert.deepEqual([decided.body.status, decided.body.remarks.length], ['approved', 2]);
    assert.equal((await buyer.do('POST', `${at}/remarks`, { kind: 'approved' })).status, 409);
    assert.equal((await buyer.do('POST', `${at}/carry`, {})).status, 400, 'the person confirms');
    const before = await requests(), carried = (await buyer.do('POST', `${at}/carry`, { confirmed: true }, procurement)).body;
    assert.deepEqual([carried.title, carried.categoryCode, carried.neededBy, carried.items.map((x) => [x.title, x.qty, x.unit])], [form.title, 'cables', later, [['Кабель ВВГнг-LS 3x2,5', '600', 'm'], ['Гофра 20 мм', '300', 'm'], ['Автомат 16 А', '24', 'pcs']]]);
    assert.doesNotMatch(JSON.stringify(carried), /priceMinor|Пример Кабель|estimate/);
    assert.equal(await requests(), before, 'nothing is published');
  });

  await check('TAP-127: a request is joined to the approved version it was filled from: own, approved, once; suppliers and others see nothing', async () => {
    const book = `/v1/companies/${buyer.id}/requests`, links = '/links';
    const make = async (title) => { const x = await call(procurement, 'POST', book, { title, categoryCode: 'cables', neededBy: later, offersDueAt: new Date(Date.now() + 3 * 86400_000).toISOString(), items: [{ name: 'Кабель', qty: '10', unit: 'm' }] }); assert.equal(x.status, 201, JSON.stringify(x.body)); return x.body; };
    const one = await make('Связанная заявка'), body = { requestId: one.id, of: group.id, no: 2 };
    assert.equal((await buyer.do('POST', links, { ...body, no: 1 }, procurement)).status, 409, 'the first version was never approved');
    assert.equal((await buyer.do('POST', links, { ...body, no: 77 }, procurement)).status, 404);
    assert.equal((await buyer.do('POST', links, { ...body, of: one.id }, procurement)).status, 404);
    assert.equal((await buyer.do('POST', links, { ...body, extra: 1 }, procurement)).status, 400);
    assert.equal((await buyer.do('POST', links, body, viewer)).status, 403);
    assert.equal((await other.do('POST', links, body)).status, 404, 'another company cannot join it');
    assert.equal((await buyer.do('POST', links, body, procurement)).status, 204);
    assert.equal((await buyer.do('POST', links, body, procurement)).status, 204, 'twice is the same as once');
    const { items } = (await buyer.do('GET', links, undefined, viewer)).body;
    assert.deepEqual(items, [{ requestId: one.id, publicNo: one.publicNo, status: 'draft', place: 'group', of: group.id, no: 2 }]);
    assert.deepEqual((await other.do('GET', links)).body.items, []);
    await assert.rejects(app.query('SELECT * FROM purchase_links'), /permission denied/);
    const counts = async () => (await owner.query('SELECT (SELECT count(*)::int FROM purchase_requests) AS r, (SELECT count(*)::int FROM research_group_versions) AS g')).rows[0], before = await counts();
    await owner.query('BEGIN');
    try {
      await owner.query(readFileSync('migrations/rollback/107_purchase_links.down.sql', 'utf8'));
      assert.equal((await owner.query("SELECT to_regclass('purchase_links') AS x")).rows[0].x, null);
      assert.deepEqual(await counts(), before, 'the rollback takes the links alone');
      await owner.query(readFileSync('migrations/107_purchase_links.sql', 'utf8'));
    } finally { await owner.query('ROLLBACK'); }
  });

  await check('a regulated list, or one regulated position, never goes out', async () => {
    const pass = async (list) => { const { no } = (await buyer.do('POST', `/groups/${list.id}/versions`, { positions: list.positions.map(({ id, revision }) => ({ id, revision })) })).body; await buyer.do('POST', `/groups/${list.id}/versions/${no}/remarks`, { kind: 'approved' }); return buyer.do('POST', `/groups/${list.id}/versions/${no}/carry`, { confirmed: true }); };
    const state = (await buyer.do('POST', '/groups', { ...form, context: 'state' })).body;
    assert.deepEqual(state.positions.map((x) => x.context), ['state', 'state', 'state']);
    assert.equal((await pass(state)).status, 409);
    const grown = (await buyer.do('POST', `/groups/${state.id}/positions`, { items: [three[1]] })).body;
    assert.equal(grown.positions.at(-1).context, 'state', 'a new position takes the mode of the list');
    const mixed = (await buyer.do('POST', '/groups', form)).body, one = (await buyer.do('GET', `/${mixed.positions[1].id}`)).body;
    await buyer.do('PUT', `/${one.id}`, { title: one.title, categoryCode: one.categoryCode, context: 'state', ...one.body, revision: 1 });
    assert.equal((await pass((await buyer.do('GET', `/groups/${mixed.id}`)).body)).status, 409);
  });

  await check('limits: 50 positions in a list; a closed list takes nothing; a name can be mended; the journal keeps no content', async () => {
    const many = Array.from({ length: 50 }, (_, i) => item(`Позиция номер ${i + 1}`, '1', 'pcs')), at = Date.now();
    const full = await buyer.do('POST', '/groups', { ...form, title: 'Полный список', items: many });
    assert.deepEqual([full.status, full.body.rows.length], [201, 50], JSON.stringify(full.body).slice(0, 300));
    assert.ok(Date.now() - at < 5000);
    assert.equal((await buyer.do('POST', `/groups/${full.body.id}/positions`, { items: [three[0]] })).status, 409);
    assert.equal((await buyer.do('PUT', `/groups/${full.body.id}`, { title: 'Полный список, правка' })).status, 200);
    assert.equal((await buyer.do('PUT', `/groups/${full.body.id}`, { archived: true })).status, 200);
    const closed = (await buyer.do('GET', `/groups/${full.body.id}`)).body;
    assert.deepEqual([closed.title, closed.archived], ['Полный список, правка', true]);
    assert.equal((await buyer.do('POST', `/groups/${full.body.id}/versions`, { positions: closed.positions.map(({ id, revision }) => ({ id, revision })) })).status, 409);
    assert.equal((await buyer.send(full.body.id, await offerPdf())).status, 409);
    const journal = (await buyer.do('GET', `/${group.id}/journal`)).body.items;
    for (const action of ['created', 'uploaded', 'confirmed', 'fixed', 'exported', 'remarked', 'carried']) assert.ok(journal.some((x) => x.action === action), action);
    assert.doesNotMatch(JSON.stringify(journal), /Кабель|Электрика|Пример/);
  });

  await check('switched off, nothing of it is there; the rollback leaves the positions as ordinary researches and goes back up', async () => {
    await owner.query('UPDATE research_settings SET enabled = false');
    assert.equal((await buyer.do('GET', '/groups')).status, 404);
    await owner.query('UPDATE research_settings SET enabled = true');
    const all = async () => (await owner.query('SELECT count(*)::int AS n, (SELECT count(*)::int FROM research_versions) AS v FROM researches')).rows[0], before = await all();
    await owner.query('BEGIN');
    try {
      await owner.query(readFileSync('migrations/rollback/107_purchase_links.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/106_purchase_approvals.down.sql', 'utf8'));
      await owner.query(readFileSync('migrations/rollback/104_research_groups.down.sql', 'utf8'));
      assert.deepEqual(await all(), before);
      assert.equal((await owner.query("SELECT to_regclass('research_groups') AS x")).rows[0].x, null);
      // The functions of 103 work again as they were.
      await owner.query("SELECT set_config('smpl.company_id', $1, true), set_config('smpl.user_id', $2, true)", [buyer.id, buyer.who.id]);
      assert.ok(Array.isArray((await owner.query('SELECT research_documents_of($1) AS x', [group.rows[0].id])).rows[0].x));
      assert.ok((await owner.query('SELECT research_history($1) AS x', [group.rows[0].id])).rows[0].x.length > 0);
      await owner.query(readFileSync('migrations/104_research_groups.sql', 'utf8'));
      assert.deepEqual((await owner.query('SELECT research_group_list() AS x')).rows[0].x, []);
    } finally { await owner.query('ROLLBACK'); }
    assert.equal((await buyer.do('GET', `/groups/${group.id}`)).status, 200);
  });
  assert.doesNotMatch(Buffer.concat(output).toString(), /Электрика для склада|Кабель ВВГ/, 'the content of a list is not in the log');
} finally {
  api.kill();
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await owner.end();
  await app.end();
}
console.log(`research-groups: ${passed} checks passed`);
