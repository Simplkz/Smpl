// TAP-148: "find prices" over the API and in a real browser (headless Chrome): own sources, rights, a source that breaks, the question about
// "at least", taking prices into a research, a phone, axe-core, the rollback of 114. Synthetic data only; local database only. Starts the built API itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { axeSource, launchChrome } from './chrome.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL, appUrl = process.env.DATABASE_URL;
assert.ok(ownerUrl && appUrl, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, appUrl]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_SEARCH_TEST_PORT ?? 3081), origin = `http://localhost:${port}`, apiUrl = `http://127.0.0.1:${port}`, shots = process.env.RESEARCH_SHOTS;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]), day = 86400_000;
const owner = new pg.Client({ connectionString: ownerUrl }), app = new pg.Client({ connectionString: appUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`search-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, token };
}
async function call(who, method, path, body) {
  const response = await fetch(apiUrl + path, { method, signal: AbortSignal.timeout(15000), headers: { Origin: origin, Cookie: who ? `smpl_session=${who.token}` : '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
async function company(label, sides) {
  const who = await user(label), made = await call(who, 'POST', '/v1/companies', { legalName: `ТЕСТ Поиск ${label} ${runId}`, businessType: 'TOO', ...sides });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.id, own = (method, path, body, by = who) => call(by, method, `/v1/companies/${id}/${path}`, body);
  assert.equal((await own('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' })).status, 200);
  await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]);
  await owner.query('COMMIT');
  if (sides.isSupplier) assert.equal((await own('PUT', 'supplier-profile', { categories: ['breakers'] })).status, 200);
  return { who, id, name: `ТЕСТ Поиск ${label} ${runId}`, do: own };
}

await owner.connect(); await app.connect();
const output = [];
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, NOTIFY_WORKER: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (chunk) => output.push(chunk)); api.stderr.on('data', (chunk) => output.push(chunk));
let chrome;
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(apiUrl + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
  const buyer = await company('buyer', { isBuyer: true, isSupplier: false }), stranger = await company('stranger', { isBuyer: true, isSupplier: false }), seller = await company('seller', { isBuyer: false, isSupplier: true });
  const lines = [{ name: 'Номинальный ток', value: '16', unit: 'А', must: true }, { name: 'Число полюсов', value: '1', must: true }, { name: 'Характеристика срабатывания', value: 'C', must: true }, { name: 'Отключающая способность', value: '6', unit: 'кА', must: true }];
  const question = { title: 'Автоматический выключатель', category: 'breakers', unit: 'pcs', qty: '40', lines };
  const search = (of, body = question, by = of.who) => of.do('POST', 'research/search', body, by);

  await check('intent preview accepts the two active sides and rejects other companies, anonymous callers and forged fields', async () => {
    const task = { text:'Найди 50 автоматов 3P 25А, 6 кА с доставкой в Актобе за три дня' };
    for (const actor of [buyer,seller]) {
      const parsed = await actor.do('POST','intent',task);
      assert.equal(parsed.status,200);
      assert.equal(parsed.body.lines[0].fields.qty.value,'50');
      assert.equal(parsed.body.global.days.value,'3');
    }
    assert.equal((await buyer.do('POST','intent',task,stranger.who)).status,404);
    assert.equal((await buyer.do('POST','intent',task,null)).status,401);
    assert.equal((await buyer.do('POST','intent',{ ...task, confirmed:true })).status,400);
  });
  await check('with the section off there is no search; a stranger, a seller and a guest get nothing', async () => {
    assert.equal((await search(buyer)).status, 404);
    await owner.query('UPDATE research_settings SET enabled = true');
    assert.equal((await search(seller)).status, 409, 'a supplier has no research');
    assert.equal((await search(buyer, question, stranger.who)).status, 404);
    assert.equal((await search(buyer, question, null)).status, 401);
    for (const table of ['purchase_searches']) await assert.rejects(app.query(`SELECT * FROM ${table}`), /permission denied/);
  });
  await check('nonsense is refused by name', async () => {
    for (const [bad, field] of [[{ ...question, title: 'x' }, 'title'], [{ ...question, extra: 1 }, 'body.extra'], [{ ...question, lines: [{ name: 'a', value: '1' }] }, 'lines.1.must'], [{ ...question, qty: '-1' }, 'qty']]) assert.deepEqual([(await search(buyer, bad)).status, (await search(buyer, bad)).body.field], [400, field], field);
  });

  const today = new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10), ago = (n) => new Date(Date.now() - n * day).toISOString().slice(0, 10);
  const row = (name, supplier, price, date) => ({ name, supplier, kind: 'own', date, priceMinor: String(price * 100), qty: '10', unit: 'pcs', currency: 'KZT', vat: 'included', delivery: 'included' });
  await check('own purchases, a price of a research and a real offer come together, each with its class and its own date', async () => {
    assert.equal((await buyer.do('POST', 'research/history', { rows: [row('Автомат 1P C16 6кА', 'ТЕСТ Склад А', 1200, ago(30)), row('Автомат 1P C16 6кА', 'ТЕСТ Склад Б', 900, ago(500)), row('Автомат 1P B16 6кА', 'ТЕСТ Склад А', 800, ago(20)), row('Автомат 1P C16 10кА', 'ТЕСТ Склад А', 1500, ago(20)), row('Автомат C16 6кА', 'ТЕСТ Склад А', 700, ago(20)), row('Кабель ВВГнг 3x2,5', 'ТЕСТ Склад А', 400, ago(20))] })).status, 200);
    assert.equal((await stranger.do('POST', 'research/history', { rows: [row('Автомат 1P C16 6кА', 'ЧУЖОЙ Склад', 100, ago(3))] })).status, 200);
    assert.equal((await buyer.do('POST', 'research', { title: 'Автомат 1P C16 6 кА', categoryCode: 'breakers', context: 'commercial', need: { qty: '5', unit: 'pcs' }, spec: { lines: [] }, basis: { vat: 'included', delivery: 'included', maxAgeDays: 180 },
      prices: [{ kind: 'catalog', source: 'ТЕСТ Каталог', date: ago(5), priceMinor: '130000', qty: '1', unit: 'pcs', vat: 'included', delivery: 'unknown', match: 'same' }, { kind: 'offer', source: 'ТЕСТ Другое', date: ago(5), priceMinor: '1000', qty: '1', unit: 'pcs', vat: 'included', delivery: 'included', match: 'analog' }] })).status, 201);
    const made = await buyer.do('POST', 'requests', { title: `Автоматы ${runId}`, categoryCode: 'breakers', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 3 * day).toISOString(), partialAllowed: true, items: [{ name: 'Автоматический выключатель', qty: '40', unit: 'pcs', specs: 'Номинальный ток: 16 А; Число полюсов: 1; Характеристика срабатывания: C; Отключающая способность: 6 кА' }] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal((await buyer.do('POST', `requests/${made.body.id}/publish`, {})).body.status, 'open');
    const sent = await seller.do('PUT', `feed/${made.body.id}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), requestRevision: 1, items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '110000' }] });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const { status, body } = await search(buyer);
    assert.equal(status, 200, JSON.stringify(body));
    const suitable = body.items.filter((x) => x.admitted);
    assert.deepEqual(suitable.map((x) => [x.source, x.priceClass, x.unitMinor, x.freshness, x.comparable]), [['offers', 'quote', '110000', 'fresh', true], ['past', 'purchase', '120000', 'fresh', true], ['researches', 'catalog', '130000', 'fresh', false], ['past', 'purchase', '90000', 'old', false]]);
    assert.deepEqual(suitable.map((x) => x.date), [today, ago(30), ago(5), ago(500)], 'the day of the paper, not of the search');
    assert.deepEqual([body.counts.suitable, body.counts.sellers, body.counts.comparable], [4, 4, 2]);
    assert.deepEqual(body.items.filter((x) => !x.admitted).map((x) => x.check.fit).sort(), ['insufficient', 'no', 'review']);
    assert.deepEqual(body.asks.map((x) => x.name), ['Отключающая способность']);
    assert.doesNotMatch(JSON.stringify(body), new RegExp(`ЧУЖОЙ|Кабель|${seller.name}|${seller.id}|party`), 'nothing of others, and the supplier stays a number');
    assert.deepEqual(body.sources.filter((x) => x.outside).map((x) => [x.code, x.status, x.at]), [['state_contracts', 'needs_key', null], ['state_history', 'needs_key', null], ['makers', 'needs_permission', null], ['distributors', 'needs_permission', null]]);
  });
  await check('a source that breaks says so; the rest answer and the list of searches stays', async () => {
    await owner.query('ALTER FUNCTION search_research_prices() RENAME TO search_research_prices_away');
    try {
      const { status, body } = await search(buyer);
      assert.deepEqual([status, body.sources.filter((x) => !x.outside).map((x) => x.status), body.counts.suitable, body.counts.failed], [200, ['ok', 'ok', 'failed'], 3, ['researches']]);
      assert.doesNotMatch(JSON.stringify(body), /search_research_prices|does not exist/);
    } finally { await owner.query('ALTER FUNCTION search_research_prices_away() RENAME TO search_research_prices'); }
    const { items } = (await buyer.do('GET', 'research/search')).body;
    assert.deepEqual([items.length, items[0].query.title, items[0].outcome.suitable], [1, question.title, 3], 'the same question is one line');
    assert.equal((await stranger.do('GET', 'research/search')).body.items.length, 0);
    assert.equal((await stranger.do('DELETE', `research/search/${items[0].id}`)).status, 404);
  });

  chrome = await launchChrome();
  const { send } = chrome;
  await send('Page.enable'); await send('Network.enable'); await send('Page.setBypassCSP', { enabled: true });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression, what, ms = 10000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) { if (await evaluate(expression).catch(() => false)) return; await delay(80); }
    assert.fail(`timed out: ${what}; the page says: ${(await evaluate('document.getElementById("main").innerText').catch(() => '')).slice(0, 800)}`);
  };
  const says = (text) => waitFor(`document.getElementById('main').innerText.replace(/[\\u00a0\\u202f]/g, ' ').includes(${JSON.stringify(text)})`, text);
  await send('Network.setCookie', { name: 'smpl_session', value: buyer.who.token, url: origin, httpOnly: true, sameSite: 'Strict' });
  const open = async (hash, { lang = 'ru', width = 1280 } = {}) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: width < 700 });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${origin}/app/?lang=${lang}${hash}` });
    await waitFor("document.querySelector('#main h1') && !document.body.classList.contains('is-starting') && document.getElementById('waiting')?.hidden !== false", `the page ${hash}`);
  };
  const problems = [];
  const look = async (name) => {
    await evaluate(axeSource + '; true');
    problems.push(...(await evaluate("axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then((r) => r.violations.map((v) => v.id + ': ' + v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')))")).map((x) => `${name}: ${x}`));
    const wide = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
    if (wide > 0) problems.push(`${name}: wider than the screen by ${wide} px`);
    if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })).data, 'base64'));
  };
  const set = (name, value) => evaluate(`(() => { const x = document.querySelector('#main [name="${name}"]'); x.value = ${JSON.stringify(value)}; x.dispatchEvent(new Event(x.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
  const press = async (text) => {
    const found = `[...document.querySelectorAll('#main button, #main a')].find((b) => !b.hidden && !b.disabled && b.textContent.trim() === ${JSON.stringify(text)})`;
    await waitFor(`Boolean(${found})`, `the button ${text}`);
    await evaluate(`(${found}).click(), true`);
  };

  await check('RFQ fills immediately with a normalized product name and keeps the unit empty if omitted', async () => {
    await open('#/requests/new');
    await waitFor("document.querySelector('[data-task] textarea')", 'task panel');
    await evaluate("document.querySelector('[data-task]').open=true");
    await evaluate("document.querySelector('[data-task] textarea').value='Найди 50 автоматов 3P 25А, 6 кА с доставкой в Актобе за три дня'");
    await press('Разобрать запрос');
    await waitFor("document.querySelector('[data-item] [name=qty]')?.value === '50'", 'automatic fill');
    assert.equal(await evaluate("document.querySelector('[data-item] [name=name]').value"),'Автоматы');
    assert.equal(await evaluate("Array.from(document.querySelectorAll('[data-task] button')).some(b=>/Верно|Убрать|Добавить позиции/.test(b.textContent))"),false);
    assert.equal(await evaluate("document.querySelector('[data-item] [name=qty]').value"),'50');
    assert.equal(await evaluate("document.querySelector('[data-item] [name=unit]').value"),'');
    assert.equal(await evaluate("document.querySelector('[data-item] [name=brand]').value"),'');
    await evaluate("document.querySelectorAll('[data-task] textarea')[1].value='70 шт'");
    await press('Уточнить');
    await waitFor("document.querySelector('[data-item] [name=qty]')?.value === '70' && !document.querySelector('[data-parse-task]').disabled", 'corrected quantity');
    assert.equal(await evaluate("document.querySelector('[data-item] [name=name]').value"),'Автоматы');
    assert.equal(await evaluate("document.querySelector('[data-item] [name=qty]').value"),'70');
    assert.equal(await evaluate("document.querySelector('[data-item] [name=unit]').value"),'pcs');
    assert.equal(await evaluate("document.querySelectorAll('[data-item]').length"),1);
  });
  await check('one phrase on "New purchase" leads to prices with reasons', async () => {
    await open('#/new');
    await set('list', 'Нужно 40 шт автоматических выключателей 1P C16 6кА в Актобе');
    await press('Найти цены');
    await waitFor("document.querySelector('#main [name=lineValue]')", 'the characteristics');
    assert.equal(await evaluate("document.querySelector('#main [name=categoryCode]').value"), 'breakers');
    await evaluate(`(() => { const want = { 'Номинальный ток': '16', 'Число полюсов': '1', 'Характеристика срабатывания': 'C', 'Отключающая способность': '6' }; for (const x of document.querySelectorAll('.se-line')) { const label = x.querySelector('label').textContent.split(',')[0], input = x.querySelector('input'); input.value = want[label] ?? ''; } })()`);
    await press('Найти цены');
    await says('Что нашлось'); await says('Предложение № 1'); await says('Не соответствуют: 1');
    await evaluate("document.querySelectorAll('#main details').forEach((x) => { x.open = true; })");
    await says('Характеристика срабатывания: нужно C, указано B'); await says('Это не меньше или ровно столько?'); await says('нужно разрешение владельца');
    await look('search-1280-ru');
  });
  await check('"at least" is said by the person, and what was in doubt becomes suitable', async () => {
    assert.equal(await evaluate("document.querySelectorAll('#main [data-fit=full]').length"), 4);
    await press('Не меньше');
    await waitFor("document.querySelectorAll('#main [data-fit=full]').length === 5 && !document.querySelector('[data-ask]')", 'five suitable');
  });
  await check('ticked prices become a research with their own dates; nothing is published', async () => {
    await evaluate("[...document.querySelectorAll('#main [name=take]')].slice(0, 2).forEach((x) => x.click())");
    await press('Начать исследование');
    await waitFor('/^#\\/research\\/[0-9a-f-]{36}$/.test(location.hash)', 'the research');
    await says('цен добавлено: 2');
    const id = await evaluate("location.hash.split('/')[2]"), { body } = await buyer.do('GET', `research/${id}`);
    assert.deepEqual([body.body.prices.length, body.body.prices.map((x) => x.kind).sort(), body.body.spec.lines.length, body.body.need.qty], [2, ['offer', 'own'], 4, '40']);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM purchase_requests WHERE buyer_company_id = $1', [buyer.id])).rows[0].n, 1);
    const again = (await search(buyer)).body;
    assert.deepEqual([again.counts.suitable, again.counts.sellers, again.items.reduce((n, x) => n + x.repeats, 0)], [4, 4, 2], 'a price taken from a search adds no weight to itself');
  });
  await check('an earlier search opens again on a phone, in Kazakh; the request form is filled in, not sent', async () => {
    const [{ id }] = (await buyer.do('GET', 'research/search')).body.items;
    await open(`#/research/search/${id}`, { lang: 'kk', width: 360 });
    await says('Сәйкес келетіндер');
    await look('search-360-kk');
    await press('Баға сұрау');
    await waitFor("location.hash === '#/requests/new' && document.querySelector('#main [name=title]')?.value", 'the filled form');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM purchase_requests WHERE buyer_company_id = $1', [buyer.id])).rows[0].n, 1);
  });
  await check('axe-core finds nothing and nothing is wider than the screen', () => assert.deepEqual(problems, []));

  await check('the rollback of 114 takes the search away and leaves offers, researches and purchases; it can be put back', async () => {
    const count = async () => (await owner.query('SELECT (SELECT count(*) FROM researches)::int AS r, (SELECT count(*) FROM offers)::int AS o, (SELECT count(*) FROM past_purchases)::int AS p')).rows[0], before = await count();
    await owner.query('BEGIN');
    await owner.query(readFileSync(new URL('../migrations/rollback/114_purchase_search.down.sql', import.meta.url), 'utf8'));
    assert.equal((await owner.query("SELECT to_regclass('purchase_searches') AS x")).rows[0].x, null);
    await owner.query(readFileSync(new URL('../migrations/114_purchase_search.sql', import.meta.url), 'utf8'));
    assert.deepEqual(await count(), before);
    await owner.query('ROLLBACK');
  });
  console.log(`${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().split('\n').filter((x) => x.includes('rror')).slice(-5).join('\n'));
  throw error;
} finally {
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await chrome?.close?.();
  api.kill();
  await owner.end(); await app.end();
}
