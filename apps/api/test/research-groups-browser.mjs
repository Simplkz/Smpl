// TAP-119: a purchase of many positions in a real browser (headless Chrome): a list from Excel, one offer for several positions,
// the sum, a version and one request form, a phone, axe-core. Synthetic data only; local database only. Starts the built API itself.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { launchChrome } from './chrome.mjs';
import { offerPdf } from './document-samples.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
assert.ok(ownerUrl && process.env.DATABASE_URL, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, process.env.DATABASE_URL]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_RESEARCH_GROUPS_BROWSER_TEST_PORT ?? 3062);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.RESEARCH_SHOTS;
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`research-web-${label}-${randomUUID().slice(0, 8)}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  return { id, token };
}
const company = async (who, name, sides) => {
  const response = await fetch(apiUrl + '/v1/companies', { method: 'POST', headers: { Origin: origin, Cookie: `smpl_session=${who.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ legalName: name, businessType: 'TOO', ...sides }) });
  const body = await response.json();
  assert.equal(response.status, 201, JSON.stringify(body));
  return body.id;
};

const output = [];
await owner.connect();
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, RFQ_WEB_DEV: '', NOTIFY_WORKER: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (chunk) => output.push(chunk));
api.stderr.on('data', (chunk) => output.push(chunk));
let chrome;
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(apiUrl + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
  const buyer = await user('buyer');
  const own = await company(buyer, 'Склад списков', { isBuyer: true, isSupplier: false });
  await owner.query('UPDATE research_settings SET enabled = true');

  chrome = await launchChrome();
  const { send } = chrome;
  await send('Page.enable');
  await send('Network.enable');
  await send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  await send('Page.setBypassCSP', { enabled: true });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression, what, ms = 10000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) { if (await evaluate(expression).catch(() => false)) return; await delay(80); }
    assert.fail(`timed out: ${what}; the page says: ${(await evaluate('document.getElementById("main").innerText').catch(() => '')).slice(0, 600)}`);
  };
  const says = (text) => waitFor(`document.getElementById('main').innerText.includes(${JSON.stringify(text)})`, text);
  const signIn = async (who) => {
    await send('Network.clearBrowserCookies');
    await send('Network.setCookie', { name: 'smpl_session', value: who.token, url: origin, httpOnly: true, sameSite: 'Strict' });
  };
  const open = async (hash, { lang = 'ru', width = 1280 } = {}) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: width < 700 ? 760 : 900, deviceScaleFactor: 1, mobile: width < 700 });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${origin}/app/?lang=${lang}${hash}` });
    await waitFor("document.querySelector('#main h1') && !document.body.classList.contains('is-starting') && document.getElementById('waiting')?.hidden !== false", `the page ${hash}`);
  };
  const problems = [];
  const look = async (name) => {
    await evaluate(axeSource + '; true');
    const found = await evaluate("axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }).then((r) => r.violations.map((v) => v.id + ': ' + v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')))");
    problems.push(...found.map((x) => `${name}: ${x}`));
    const wide = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
    if (wide > 0) problems.push(`${name}: wider than the screen by ${wide} px`);
    if (shots) {
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'));
    }
  };
  const set = (name, value) => evaluate(`(() => { const x = document.querySelector('#main [name="${name}"]'); x.value = ${JSON.stringify(value)}; x.dispatchEvent(new Event(x.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return x.value; })()`);
  const press = async (text) => {
    const found = `[...document.querySelectorAll('#main button, #main a')].find((b) => !b.hidden && !b.disabled && b.textContent.trim() === ${JSON.stringify(text)})`;
    await waitFor(`Boolean(${found})`, `the button ${text}`);
    await evaluate(`(${found}).click(), true`);
  };

  /** A person choosing files: the bytes are made here, the page gets them as its own file field would. */
  const choose = (name, files) => evaluate("(() => { const x = document.querySelector('#main [name=" + name + "]'), all = new DataTransfer(); for (const [n, b] of " + JSON.stringify(files.map(([n, b]) => [n, b.toString('base64')])) + ") all.items.add(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], n)); x.files = all.files; x.dispatchEvent(new Event('change', { bubbles: true })); return x.files.length; })()");
  const values = (...names) => evaluate("Object.fromEntries(" + JSON.stringify(names) + ".map((x) => [x, document.querySelector('#main [name=' + x + ']').value]))");
  const docs = "#main a[href*=\"/doc/\"]";
  const count = (n) => "document.querySelectorAll(" + JSON.stringify(docs) + ").length === " + n;
  const hrefs = () => evaluate("Object.fromEntries([...document.querySelectorAll(" + JSON.stringify(docs) + ")].map((x) => [x.textContent, x.getAttribute('href')]))");
  await signIn(buyer);
  const LIST = "/^#\\/research\\/groups\\/[0-9a-f-]{36}$/.test(location.hash)";
  const text = () => evaluate("document.getElementById('main').innerText.replace(/[\\u00a0\\u202f]/g, ' ')");
  const row = (i, name, value) => evaluate("(() => { const x = document.querySelectorAll('.rg-form tbody tr')[" + i + "].querySelector('[name=" + name + "]'); x.value = " + JSON.stringify(value) + "; x.dispatchEvent(new Event('change', { bubbles: true })); return x.value; })()");
  const rows = () => evaluate("[...document.querySelectorAll('.rg-form tbody tr')].map((x) => ['name', 'qty', 'unit', 'categoryCode'].map((n) => x.querySelector('[name=' + n + ']').value))");
  const csv = Buffer.from('Наименование;Кол-во;Ед.\nКабель ВВГнг-LS 3x2,5;600;м\nГофра 20 мм;300;м\nАвтомат 16 А;12;шт\nНеведомая штуковина;5;бухта\n');
  let id;

  await check('the whole list goes from the quick start to a table to check; what is unknown is left to the person', async () => {
    await open('#/research/new');
    await choose('listFile', [['Список.csv', csv]]);
    await press('Взять все позиции: 4');
    await waitFor("location.hash === '#/research/groups/new' && document.querySelectorAll('.rg-form tbody tr').length === 4", 'the table');
    const seen = await rows();
    assert.deepEqual(seen.slice(0, 2).map((x) => x.slice(0, 3)), [['Кабель ВВГнг-LS 3x2,5', '600', 'm'], ['Гофра 20 мм', '300', 'm']]);
    assert.equal(seen[0][3], 'cables');
    assert.deepEqual([seen[3][2], seen[3][3]], ['', ''], 'an unknown unit and section are not guessed');
    await says('В файле: бухта');
    await look('list-new-1280-ru');
    await press('Создать список');
    await waitFor("document.querySelector('#main .error-summary')?.innerText.includes('Название закупки')", 'what is missing');
    const missing = await evaluate("document.querySelector('#main .error-summary').innerText");
    assert.ok(missing.toLowerCase().includes('позиция № 4, ед'), missing);
    await set('title', 'Электрика для склада');
    await row(3, 'unit', 'pcs');
    await set('categoryAll', 'cables');
    assert.ok((await rows()).every((x) => x[3]), 'the common section fills only the empty ones');
    await set('place', 'Актобе');
    await press('Создать список');
    await waitFor(LIST, 'the list');
    id = (await evaluate('location.hash')).split('/')[3];
    await says('Сопоставимых цен пока нет');
    assert.equal(await evaluate("document.querySelectorAll('#main table tbody tr').length"), 4);
  });

  let doc;
  await check('one offer is spread over the positions; the proposal is only a proposal', async () => {
    await choose('offerFiles', [['КП на список.pdf', await offerPdf()]]);
    await waitFor(count(1), 'the document');
    doc = Object.values(await hrefs())[0];
    assert.match(doc, new RegExp('^#/research/groups/' + id + '/doc/'));
    await open(doc);
    const chosen = () => evaluate("[...document.querySelectorAll('[data-item] [name=position]')].map((x) => x.selectedOptions[0].textContent)");
    assert.deepEqual(await chosen(), ['№ 1 Кабель ВВГнг-LS 3x2,5', '№ 2 Гофра 20 мм', '№ 3 Автомат 16 А']);
    await look('list-document-1280-ru');
    await press('Подтвердить и добавить');
    await waitFor("document.querySelector('[data-item] [name=match]').getAttribute('aria-invalid') === 'true'", 'what is to be answered');
    await set('offerDelivery', 'excluded');
    await set('matchAll', 'same');
    // The person decides against one line.
    await evaluate("(() => { const x = document.querySelectorAll('[data-item] [name=position]')[1]; x.value = ''; x.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    await press('Подтвердить и добавить');
    await waitFor(LIST + " && document.getElementById('rg-sum')", 'the list with prices');
    const seen = await text();
    assert.ok(seen.includes('264 000 ₸'), 'the sum: ' + seen.slice(0, 700));
    assert.ok(seen.includes('2 из 4') && seen.includes('Не вошли в сумму, сопоставимых цен нет: № 2 Гофра 20 мм; № 4 Неведомая штуковина.'), seen.slice(0, 900));
    await look('list-1280-ru');
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM researches WHERE company_id = $1 AND jsonb_array_length(body->'prices') > 0", [own])).rows[0].n, 2);
  });

  await check('a position opens as an ordinary research and leads back; the front list shows the list once', async () => {
    await evaluate("(document.querySelector('#rg-rows ~ table a')).click(), true");
    await waitFor("/^#\\/research\\/[0-9a-f-]{36}$/.test(location.hash) && document.querySelector('[data-price]')", 'the position');
    await says('позиция № 1');
    const link = await evaluate("document.querySelector('#main a[href*=\"/doc/\"]').getAttribute('href')");
    assert.equal(link, doc, 'its document is the one of the list');
    await press('Электрика для склада');
    await waitFor(LIST, 'back in the list');
    await open('#/research');
    assert.equal(await evaluate("document.querySelectorAll('#main .cards > li').length"), 1);
    await says('С ценами: 2 из 4');
    await look('lists-1280-ru');
  });

  await check('more positions from pasted rows; one is taken out and put back', async () => {
    await open('#/research/groups/' + id);
    await press('Добавить позиции');
    await waitFor("location.hash.endsWith('/add') && document.querySelector('[name=listText]')", 'the form');
    await set('listText', 'Лоток 100x50\t40\tм');
    await press('Добавить позиции');
    await waitFor("document.querySelector('#main .error-summary')?.innerText.includes('Разобрать строки')", 'rows left unread');
    await press('Разобрать строки');
    await waitFor("document.querySelectorAll('.rg-form tbody tr').length === 1", 'the row');
    await set('categoryAll', 'cables');
    await press('Добавить позиции');
    await waitFor(LIST + " && document.querySelectorAll('#rg-rows ~ table tbody tr').length === 5", 'five positions');
    await evaluate("[...document.querySelectorAll('#rg-rows ~ table a')].at(-1).click(), true");
    await press('Убрать позицию из списка');
    await waitFor(LIST + " && document.querySelectorAll('#rg-rows ~ table tbody tr').length === 4", 'four positions');
    await says('Убранные из списка: 1');
  });

  await check('TAP-157: a list is checked for repeats in the browser, downloaded and carried into a purchase; nothing is sent', async () => {
    const before = await evaluate('location.hash');
    const goods = Buffer.from('Наименование;Количество;Единица\nКабель ВВГнг-LS 3х2,5;100;м\nкабель ВВГнг-LS 3×2,5;50;м\nВВГнг-LS 3*2.5 кабель;5;м\nЛампа;много;шт\n');
    const number = (x) => evaluate("document.querySelector('[data-count=" + x + "] b').textContent");
    await open('#/research/groups/new');
    await evaluate("document.querySelector('#main a[href=\"#/research/list\"]').click(); true");
    await waitFor("document.querySelector('#main [name=goodsFile]')", 'the check');
    await evaluate("window.sent = 0; { const own = window.fetch; window.fetch = (...x) => { window.sent += 1; return own(...x); }; } true");
    await choose('goodsFile', [['Склад.csv', goods]]);
    await waitFor("document.querySelector('[data-count=ok]')", 'the result');
    assert.deepEqual([await number('ok'), await number('repeat'), await number('alike'), await number('check')], ['1', '1', '1', '1']);
    await says('Повторяет строку 2.');
    await says('Количество не распознано: много');
    const file = await evaluate("(async () => { const own = URL.createObjectURL; let blob; URL.createObjectURL = (x) => { blob = x; return own.call(URL, x); }; [...document.querySelectorAll('#main button')].find((x) => x.textContent === 'Скачать результат').click(); URL.createObjectURL = own; const { readSheet } = await import('/app/sheet.js'); return (await readSheet(await blob.arrayBuffer()))[0]; })()");
    assert.deepEqual(file[2].slice(0, 3), ['3', 'Кабель ВВГнг-LS 3×2,5', 'кабель ВВГнг-LS 3×2,5']);
    assert.equal(file[2][7], 'Повтор');
    assert.equal(await evaluate('window.sent'), 0, 'the list stays in the browser');
    await look('goods-1280-ru');
    for (const lang of ['ru', 'kk', 'en']) {
      await open('#/research/list', { lang, width: 360 });
      await choose('goodsFile', [['Склад.csv', goods]]);
      await waitFor("document.querySelector('[data-count=ok]')", 'the result');
      await look('goods-360-' + lang);
    }
    await open('#/research/list');
    await choose('goodsFile', [['Склад.csv', goods]]);
    await waitFor("document.querySelector('[data-count=ok]')", 'the result');
    await press('Подготовить закупку: 3');
    await waitFor("location.hash === '#/research/groups/new' && document.querySelectorAll('.rg-form tbody tr').length === 3", 'the positions without the repeat');
    await open(before);
  });

  await check('a version, its files, the decision, and one request form with all positions and no prices', async () => {
    await press('Сформировать отчёт');
    await waitFor("location.hash.endsWith('/v/1') && document.querySelectorAll('#main a[download]').length === 3", 'the version');
    assert.deepEqual(await evaluate("Promise.all([...document.querySelectorAll('#main a[download]')].map((x) => fetch(x.href).then(async (r) => [r.status, (await r.arrayBuffer()).byteLength > 1000])))"), [[200, true], [200, true], [200, true]]);
    await press('Согласовать');
    await waitFor("document.querySelector('#main [name=carryConfirmed]')", 'the way to a request');
    await look('list-version-1280-ru');
    const button = "[...document.querySelectorAll('#main form button')].find((x) => x.textContent === " + JSON.stringify(await evaluate("document.querySelector('#main [name=carryConfirmed]').form.querySelector('button').textContent")) + ")";
    await evaluate(button + '.click(), true');
    await waitFor("document.querySelector('#main [name=carryConfirmed]').getAttribute('aria-invalid') === 'true'", 'the person confirms');
    await evaluate("document.querySelector('#main [name=carryConfirmed]').click(), true");
    await evaluate(button + '.click(), true');
    await waitFor("location.hash === '#/requests/new' && document.querySelector('#main [name=title]')?.value === 'Электрика для склада'", 'the request form');
    const filled = await evaluate("[...document.querySelectorAll('#main input')].map((x) => x.value).join('|')");
    for (const x of ['Кабель ВВГнг-LS 3x2,5', 'Гофра 20 мм', 'Автомат 16 А', 'Неведомая штуковина']) assert.ok(filled.includes(x), x);
    assert.ok(!/41500|415|Пример/.test(filled));
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM purchase_requests WHERE buyer_company_id = $1', [own])).rows[0].n, 0, 'nothing is published by itself');
    // TAP-127: saved, the request and its preparation are one purchase in the list.
    await evaluate("(() => { const f = document.querySelector('#main form'); if (!f.categoryCode.value) f.categoryCode.value = 'cables'; f.requestSubmit(f.querySelector('button[value=draft]')); return true; })()");
    await waitFor("/^#\\/requests\\/[0-9a-f-]{36}$/.test(location.hash) && [...document.querySelectorAll('#main a')].some((x) => x.textContent === 'Открыть подготовку этой закупки')", 'the way back to the preparation');
    const joined = (await owner.query('SELECT group_id, version_no FROM purchase_links WHERE company_id = $1', [own])).rows;
    assert.deepEqual(joined, [{ group_id: id, version_no: 1 }]);
    await open('#/purchases');
    await waitFor("document.querySelectorAll('#main .wf-card').length > 0", 'the purchases');
    assert.equal(await evaluate("[...document.querySelectorAll('#main .wf-card h2')].filter((x) => x.textContent === 'Электрика для склада').length"), 1, 'one line for both');
    await says('Подготовлена заранее');
  });

  await check('three languages, a phone of 360 px and no WCAG 2.1 A/AA violation', async () => {
    const list = '#/research/groups/' + id;
    for (const [hash, lang, width, name] of [['#/research/groups/new', 'kk', 360, 'list-new-360-kk'], [list, 'ru', 360, 'list-360-ru'], [list, 'kk', 768, 'list-768-kk'], [list, 'en', 1280, 'list-1280-en'], [doc, 'en', 360, 'list-document-360-en'], [list + '/v/1', 'kk', 360, 'list-version-360-kk'], ['#/research', 'ru', 360, 'lists-360-ru']]) {
      await open(hash, { lang, width });
      if (hash.endsWith('/new')) { await choose('listFile', [['Список.csv', csv]]); await waitFor("document.querySelectorAll('.rg-form tbody tr').length === 4", 'the table'); }
      await evaluate("document.querySelectorAll('#main details').forEach((x) => { x.open = true; }); true");
      assert.equal(await evaluate("(document.getElementById('main').innerText.match(/\\b(rs|rd|rq|rg)[A-Z_]\\w+/g) ?? []).join(' ')"), '', 'a text without a translation');
      await look(name);
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });
} finally {
  await chrome?.close();
  api.kill();
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await owner.end().catch(() => {});
}
console.log('research groups in a browser: ' + passed + ' checks passed');
