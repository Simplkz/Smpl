// TAP-180: the official table of producer prices - how it is asked for, read, kept and shown. The Bureau is replaced here by invented
// figures: no question leaves this computer. Synthetic data only; local database only. Starts the built API itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { strToU8, zipSync } from 'fflate';
import pg from 'pg';
import { launchChrome } from './chrome.mjs';

const require = createRequire(import.meta.url);
const { askPrices, nearest, newestFile, readTable } = require('../dist/research/official-prices.js');
const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_STATISTICS_TEST_PORT ?? 3087), origin = `http://localhost:${port}`, apiUrl = `http://127.0.0.1:${port}`, shots = process.env.RESEARCH_SHOTS;
const runId = randomUUID().slice(0, 8), axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }

// ---------- An invented table of the same shape ----------
const iso = (n) => new Date(Date.now() + 5 * 3600_000 + n * 86400_000).toISOString().slice(0, 10), dots = (day) => day.split('-').reverse().join('.');
const published = iso(-10), next = iso(20), period = `${iso(-45).slice(0, 7)}-01`;
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const goods = [['Провода и кабели электрические на напряжение более 80 В', 'Километр (тысяча метров)', 1111.5], ['Портландцемент (кроме белого)', 'Тонна (метрическая)', 2222], ['Стеновые блоки', 'Тонна (метрическая)', 3333],
  ['Вода питьевая', 'Метр кубический', 44], ['Трубы, трубки и шланги жесткие и их фитинги из полимеров этилена', 'Килограмм', 55], ['Кирпичи керамические, кроме изделий из цемента', 'Метр кубический', 66], ['Масло подсолнечное', 'Тонна (метрическая)', 77],
  ...Array.from({ length: 20 }, (_, i) => [`Товар условный ${'абвгдежзиклмнопрстуф'[i]}`, 'Тонна (метрическая)', 100 + i])];
const sheets = (over = {}) => [
  [['Цены в промышленности'], [`Дата опубликования: ${dots(over.published ?? published)}`], [`Дата следующего опубликования: ${dots(next)}`]],
  [['4. Цены предприятий-производителей на отдельные виды промышленной продукции, реализованной на внутреннем рынке'], [null, null, over.money ?? 'в теңге за единицу измерения'],
    ['Hаименование продукции', over.head ?? 'Единица измерения', `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}г.`],
    ...(over.goods ?? goods).flatMap(([name, unit, price]) => [[name, unit], ['Республика Казахстан', null, price], ['Актюбинская', null, price * 2], ['г.Шымкент', null, 'х'], ['город Астана', null, price * 3]])]];
function workbook(all) {
  const X = 'http://schemas.openxmlformats.org', esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const parts = { '[Content_Types].xml': `<Types xmlns="${X}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${all.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `<Relationships xmlns="${X}/package/2006/relationships"><Relationship Id="rId1" Type="${X}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${X}/spreadsheetml/2006/main" xmlns:r="${X}/officeDocument/2006/relationships"><sheets>${all.map((_, i) => `<sheet name="S${i + 1}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${X}/package/2006/relationships">${all.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${X}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>` };
  all.forEach((rows, n) => { parts[`xl/worksheets/sheet${n + 1}.xml`] = `<worksheet xmlns="${X}/spreadsheetml/2006/main"><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((c, i) => (c === null || c === undefined ? '' : typeof c === 'number' ? `<c r="${'ABC'[i]}${r + 1}"><v>${c}</v></c>` : `<c r="${'ABC'[i]}${r + 1}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`; });
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8('<?xml version="1.0" encoding="UTF-8"?>' + v)]))));
}
const line = (id, title) => `<a href="/api/iblock/element/${id}/file/ru/">\n ${title}</a>`;
const listPage = line(900, 'Индексы цен в строительстве') + line(777, 'Индексы цен и цены производителей промышленной продукции в Республике Казахстан (ноябрь)') + line(700, 'Индексы цен и цены производителей промышленной продукции в Республике Казахстан (октябрь)');
const file = workbook(sheets()), SITE = 'https://stat.gov.kz';

await check('the list gives the newest file of this series, and nothing else', () => {
  assert.equal(newestFile(listPage), '777');
  assert.equal(newestFile('<a href="https://evil.example/api/iblock/element/1/file/ru/">Индексы цен и цены производителей промышленной продукции</a>'), null);
});
await check('the table is read as it is; a changed one is not guessed', () => {
  const t = readTable(sheets());
  assert.deepEqual([t.period, t.published, t.next, t.goods.length], [period, published, next, goods.length]);
  assert.deepEqual(t.goods[0], { name: goods[0][0], unit: 'km', country: '111150', regions: [['Актюбинская', '222300'], ['г. Астана', '333450']] }, 'a confidential figure is left out');
  for (const bad of [sheets({ money: 'в процентах' }), sheets({ head: 'Код' }), sheets({ goods: goods.slice(0, 5) }), sheets().slice(0, 1), [], sheets({ goods: goods.map(([n, , p]) => [n, 'Штука', p]) })]) assert.equal(readTable(bad), null);
});
await check('a need meets a group only when the name of the group says so', () => {
  const t = readTable(sheets()).goods, of = (x) => nearest(x, t).map((y) => y.name);
  assert.deepEqual([of('Кабель силовой ВВГнг-LS 3x2,5'), of('Цемент М400'), of('Стеновые блоки'), of('Труба ПНД 110')], [[goods[0][0]], [goods[1][0]], [goods[2][0]], [goods[4][0]]]);
  for (const x of ['Блок питания', 'Насос для воды', 'Масло моторное', 'Труба стальная', 'Автоматический выключатель', 'силовой', '3x2,5', '']) assert.deepEqual(of(x), [], x);
});
await check('only the site of the Bureau is asked, nothing of a company goes out, and every failure is an honest nothing', async () => {
  const real = globalThis.fetch, asked = [];
  const answer = (steps) => { globalThis.fetch = async (url, options) => { asked.push([String(url), options]); const x = steps[String(url).replace(SITE, '')]; if (x instanceof Error || !x) throw x ?? new Error('not expected'); return x(); }; };
  const LIST = '/ru/industries/economy/prices/spreadsheets/?name=19078', FILE = '/api/iblock/element/777/file/ru/';
  const move = (to) => () => new Response(null, { status: 302, headers: { location: to } }), page = () => new Response(listPage);
  try {
    answer({ [LIST]: page, [FILE]: move(SITE + ':443/upload/a.xlsx'), '/upload/a.xlsx': () => new Response(file) });
    assert.equal((await askPrices()).goods.length, goods.length);
    assert.deepEqual(asked.map(([url]) => url), [SITE + LIST, SITE + FILE, SITE + '/upload/a.xlsx']);
    for (const [, o] of asked) assert.deepEqual([o.redirect, Object.keys(o).sort(), o.headers], ['manual', ['headers', 'redirect', 'signal'], { 'User-Agent': 'official-statistics-reader' }]);
    for (const steps of [
      { [LIST]: page, [FILE]: move('https://evil.example/upload/a.xlsx') }, { [LIST]: page, [FILE]: move('http://stat.gov.kz/upload/a.xlsx') }, { [LIST]: page, [FILE]: move('/login') }, { [LIST]: move('/other') },
      { [LIST]: page, [FILE]: move('/upload/a.xlsx'), '/upload/a.xlsx': move('/upload/b.xlsx') }, { [LIST]: () => new Response('busy', { status: 503 }) }, { [LIST]: () => new Response('<p>new design</p>') }, { [LIST]: new Error('no network') },
      { [LIST]: page, [FILE]: () => new Response(Buffer.alloc(3_100_000)) }, { [LIST]: page, [FILE]: () => new Response('<html>') }, { [LIST]: page, [FILE]: () => new Response(workbook(sheets({ money: 'в процентах' }))) }]) {
      answer(steps);
      assert.equal(await askPrices(), null);
    }
    assert.ok(asked.every(([url]) => url.startsWith(SITE + '/')), 'another site is never asked');
  } finally { globalThis.fetch = real; }
});

// ---------- The API ----------
const owner = new pg.Client({ connectionString: ownerUrl }), app = new pg.Client({ connectionString: appUrl });
const dir = mkdtempSync(join(tmpdir(), 'klick-stat-')), output = [];
let api, chrome;
async function start(mode) {
  const outside = `import { readFileSync } from 'node:fs'; globalThis.fetch = async (url) => { console.log('STAT ' + url); if (${JSON.stringify(mode)} === 'down') throw new Error('down');
    return new Response(String(url).includes('/spreadsheets/') ? ${JSON.stringify(listPage)} : readFileSync(${JSON.stringify(join(dir, 'a.xlsx'))})); };`;
  api = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(outside), 'dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', OFFICIAL_RATES: 'off', OFFICIAL_PRICES: mode === 'off' ? 'off' : 'on' }, stdio: ['ignore', 'pipe', 'pipe'] });
  api.stdout.on('data', (x) => output.push(x)); api.stderr.on('data', (x) => output.push(x));
  const until = Date.now() + 15000;
  while (!(await fetch(apiUrl + '/health/ready').then((r) => r.ok, () => false))) { if (api.exitCode !== null || Date.now() > until) assert.fail('API did not start: ' + Buffer.concat(output)); await delay(150); }
}
const stop = async () => { const gone = new Promise((done) => api.once('exit', done)); api.kill(); await gone; };
const knocks = () => (Buffer.concat(output).toString().match(/STAT /g) ?? []).length;
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`stat-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, token };
}
async function call(who, method, path, body) {
  const r = await fetch(apiUrl + path, { method, signal: AbortSignal.timeout(20000), headers: { Origin: origin, Cookie: who ? `smpl_session=${who.token}` : '', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined };
}
try {
  await owner.connect(); await app.connect();
  writeFileSync(join(dir, 'a.xlsx'), file);
  await owner.query('UPDATE research_settings SET enabled = true');
  await owner.query('DELETE FROM official_price_tables'); await owner.query('DELETE FROM official_price_asks');
  await start('off');
  const buyer = await user('buyer'), stranger = await user('stranger');
  const made = await call(buyer, 'POST', '/v1/companies', { legalName: `ТЕСТ Статистика ${runId}`, businessType: 'TOO', isBuyer: true, isSupplier: false });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const base = `/v1/companies/${made.body.id}/research`, ask = (title, who = buyer) => call(who, 'GET', `${base}/statistics${title === undefined ? '' : `?title=${encodeURIComponent(title)}`}`);
  await check('switched off, the server asks nobody and says there is nothing', async () => {
    const { status, body } = await ask('Кабель');
    assert.deepEqual([status, body.period, body.items, knocks()], [200, null, [], 0]);
  });
  await stop(); await start('down');
  await check('a silent source: no figures, one question a day, the page works', async () => {
    assert.deepEqual([(await ask('Кабель')).body.period, (await ask('Кабель')).body.period, knocks()], [null, null, 1]);
    assert.equal((await call(buyer, 'GET', base + '/about')).body.sources.find((x) => x.code === 'statistics').state, 'not_connected');
  });
  await stop(); await start('up');
  await owner.query('DELETE FROM official_price_asks');
  await check('the first question brings the table, later ones read what is kept; strangers and nonsense are refused', async () => {
    const before = knocks(), many = await Promise.all([1, 2, 3, 4].map(() => ask('Кабель силовой')));
    assert.ok(many.every((x) => x.status === 200));
    assert.equal(knocks() - before, 2, 'the list and the file, once');
    const { body } = await ask('Кабель силовой');
    assert.deepEqual([body.period, body.published, body.old, body.items.map((x) => [x.name, x.country, x.unit])], [period, published, false, [[goods[0][0], '111150', 'km']]]);
    assert.match(body.source, /Бюро национальной статистики/);
    assert.deepEqual((await ask('Блок питания')).body.items, []);
    assert.equal(knocks() - before, 2);
    assert.deepEqual([(await ask('Кабель', stranger)).status, (await ask('Кабель', null)).status, (await ask()).status, (await ask('x')).status, (await ask('к'.repeat(201))).status], [404, 401, 400, 400, 400]);
    assert.equal((await call(buyer, 'GET', base + '/about')).body.sources.find((x) => x.code === 'statistics').state, 'works');
  });
  await check('the landmark never enters a search or its counts', async () => {
    const { status, body } = await call(buyer, 'POST', base + '/search', { title: 'Кабель силовой', category: '', unit: 'm', qty: '10', lines: [] });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual([body.items, body.counts.different, body.sources.some((x) => x.code === 'statistics')], [[], 0, false]);
  });
  await check('an old table is called old; a kept month does not change; unfit figures are refused by the database', async () => {
    await owner.query("UPDATE official_price_tables SET published = published - 100, next_on = published - 60");
    await owner.query('INSERT INTO official_price_asks (day) VALUES ((now() AT TIME ZONE \'Asia/Almaty\')::date) ON CONFLICT DO NOTHING');
    assert.equal((await ask('Кабель')).body.old, true);
    await owner.query('UPDATE official_price_tables SET published = $1, next_on = $2', [published, next]);
    await assert.rejects(app.query('SELECT * FROM official_price_tables'), { code: '42501' });
    await assert.rejects(app.query('SELECT official_prices_last()'), 'no company, no figures');
    await owner.query('BEGIN');
    await owner.query("CREATE OR REPLACE FUNCTION research_require(text) RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid'").catch(async () => { await owner.query('ROLLBACK'); await owner.query('BEGIN'); });
    const fit = readTable(sheets());
    for (const bad of [{ ...fit, goods: [{ ...fit.goods[0], country: '-1' }] }, { ...fit, goods: 'x' }, { ...fit, published: iso(3) }, { ...fit, period: published }]) {
      await owner.query('SAVEPOINT s');
      await assert.rejects(owner.query('SELECT official_prices_save($1)', [JSON.stringify(bad)]));
      await owner.query('ROLLBACK TO s');
    }
    await owner.query('ROLLBACK');
  });

  chrome = await launchChrome();
  const { send } = chrome, problems = [];
  await send('Page.enable'); await send('Network.enable'); await send('Page.setBypassCSP', { enabled: true });
  await send('Network.setCookie', { name: 'smpl_session', value: buyer.token, url: origin, httpOnly: true, sameSite: 'Strict' });
  const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const waitFor = async (expression, what) => { const until = Date.now() + 10000; while (Date.now() < until) { if (await evaluate(expression).catch(() => false)) return; await delay(80); } assert.fail(`timed out: ${what}; the page says: ${(await evaluate('document.getElementById("main").innerText').catch(() => '')).slice(0, 700)}`); };
  const open = async (hash, lang, width) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: width < 700 });
    await send('Page.navigate', { url: 'about:blank' }); await send('Page.navigate', { url: `${origin}/app/?lang=${lang}${hash}` });
    await waitFor("document.querySelector('#main h1') && !document.body.classList.contains('is-starting')", hash);
  };
  const look = async (name) => {
    await evaluate(axeSource + '; true');
    problems.push(...(await evaluate("axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then((r) => r.violations.map((v) => v.id + ': ' + v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')))")).map((x) => `${name}: ${x}`));
    const wide = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
    if (wide > 0) problems.push(`${name}: wider than the screen by ${wide} px`);
    if (shots) { await evaluate("document.querySelector('[data-statistics]').scrollIntoView({ block: 'center' }), true"); writeFileSync(join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); }
  };
  await check('"Find prices" shows the landmark apart, with its month and source, in three languages', async () => {
    for (const [lang, width, words] of [['ru', 1280, 'а не предложение поставщика'], ['kk', 360, 'Бұл жеткізушінің ұсынысы емес'], ['en', 390, 'not an offer']]) {
      await open('#/research/search', lang, width);
      await evaluate("(() => { const x = document.querySelector('#main [name=title]'); x.value = 'Кабель силовой'; x.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#main [name=unit]').value = 'm'; x.form.requestSubmit(); return true; })()");
      await waitFor("document.querySelector('[data-statistics]')?.hidden === false", `the statistics in ${lang}`);
      const said = await evaluate("document.querySelector('[data-statistics]').innerText");
      assert.ok(said.includes(words) && said.includes(goods[0][0]) && /1.?111[.,]50|1.?112|1.?111/.test(said), said);
      assert.match(await evaluate("document.querySelector('[data-statistics] a').href"), /^https:\/\/stat\.gov\.kz\/ru\//);
      await evaluate("document.querySelector('[data-statistics] details').open = true");
      await look(`statistics-${width}-${lang}`);
    }
  });
  await check('a research has the same landmark behind a button; its own figures do not move', async () => {
    const saved = await call(buyer, 'POST', base, { title: 'Цемент М400', categoryCode: 'cement', context: 'commercial', need: { qty: '5', unit: 'pcs' }, spec: { lines: [] }, basis: { vat: 'included', delivery: 'included', maxAgeDays: 180 }, prices: [] });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    await open(`#/research/${saved.body.id}`, 'ru', 1280);
    assert.equal(await evaluate("document.querySelectorAll('[data-statistics]').length"), 0, 'not asked for before it is opened');
    await evaluate("[...document.querySelectorAll('#main details > summary')].find((x) => x.textContent === 'Официальная статистика цен').click(), true");
    await waitFor("document.querySelector('[data-statistics]')?.innerText.includes('Портландцемент')", 'the group of cement');
    await look('statistics-research');
    assert.deepEqual((await call(buyer, 'GET', `${base}/${saved.body.id}`)).body.body.prices, []);
  });
  await check('axe-core finds nothing and nothing is wider than the screen', () => assert.deepEqual(problems, []));
  await check('the rollback of 122 takes only the published figures; it can be put back', async () => {
    const count = async () => (await owner.query('SELECT count(*)::int AS n FROM researches')).rows[0].n, before = await count();
    await owner.query('BEGIN');
    await owner.query(readFileSync('migrations/rollback/122_official_prices.down.sql', 'utf8'));
    assert.equal((await owner.query("SELECT to_regclass('official_price_tables') AS x")).rows[0].x, null);
    await owner.query(readFileSync('migrations/122_official_prices.sql', 'utf8'));
    assert.equal(await count(), before);
    await owner.query('ROLLBACK');
  });
  console.log(`${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().split('\n').filter((x) => /rror/.test(x)).slice(-5).join('\n'));
  throw error;
} finally {
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await owner.query('DELETE FROM official_price_tables').catch(() => {}); await owner.query('DELETE FROM official_price_asks').catch(() => {});
  await chrome?.close?.(); api?.kill(); rmSync(dir, { recursive: true, force: true });
  await owner.end(); await app.end();
}
