// TAP-108: a supplier's answer from Excel in a real browser (headless Chrome, no extra driver): the lines are downloaded, the filled
// file is read, shown and moved into the form; nothing is sent by itself and a file of an older revision is not taken where it differs.
// Synthetic data only; local database only. Starts the built API itself. OFFER_FILE_SHOTS=<folder> also saves pictures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { axeSource, launchChrome } from './chrome.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
assert.ok(ownerUrl && process.env.DATABASE_URL, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, process.env.DATABASE_URL]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_OFFER_FILE_TEST_PORT ?? 3049);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.OFFER_FILE_SHOTS;
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`file-${label}-${randomUUID().slice(0, 8)}@example.test`]);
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
  const buyer = await user('buyer'), near = await user('near'), far = await user('far');
  const ids = { buyer: await company(buyer, 'Склад быстрый', { isBuyer: true, isSupplier: false, cityCode: 'aktobe' }), near: await company(near, 'Кабель Актобе', { isBuyer: false, isSupplier: true, cityCode: 'aktobe' }),
    far: await company(far, 'Кабель Астана', { isBuyer: false, isSupplier: true, cityCode: 'astana' }) };
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [ids.buyer]);
  await owner.query('COMMIT');
  const call = async (who, id, method, path, body) => {
    const response = await fetch(`${apiUrl}/v1/companies/${id}/${path}`, { method, headers: { Origin: origin, Cookie: `smpl_session=${who.token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const ok = async (...args) => { const r = await call(...args); assert.ok(r.status < 300, JSON.stringify(r.body)); return r.body; };
  for (const [who, id] of [[buyer, ids.buyer], [near, ids.near], [far, ids.far]]) await ok(who, id, 'PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' });
  for (const [who, id] of [[near, ids.near], [far, ids.far]]) await ok(who, id, 'PUT', 'supplier-profile', { categories: ['cables'], serviceArea: 'city' });
  const day = 86400_000;
  const form = (extra = {}) => ({ title: 'Кабель для объекта', categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
    items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '100', unit: 'm' }], ...extra });
  const matching = async (who, id) => (await ok(who, id, 'GET', 'feed?scope=matching')).items.map((x) => x.id);

  const { readSheet, writeSheet } = await import(pathToFileURL(join(import.meta.dirname, '../../rfq-web/sheet.js')).href);
  const lines = [{ name: 'Кабель ВВГнг 3x1,5', brand: 'ТЕСТ Бренд', specs: 'ГОСТ; 1/2', qty: '100', unit: 'm', analogsAllowed: true }, { name: 'Автомат 16А', qty: '20', unit: 'pcs', analogsAllowed: false }, { name: 'Гофра 20 мм', qty: '50', unit: 'm', analogsAllowed: true }];
  const request = await ok(buyer, ids.buyer, 'POST', 'requests', form({ items: lines, partialAllowed: true }));
  await ok(buyer, ids.buyer, 'POST', `requests/${request.id}/publish`);
  const single = await ok(buyer, ids.buyer, 'POST', 'requests', form());
  await ok(buyer, ids.buyer, 'POST', `requests/${single.id}/publish`);
  const offers = async () => (await owner.query('SELECT count(*)::int AS n FROM offers WHERE request_id = $1', [request.id])).rows[0].n;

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



  const panel = "document.querySelector('#main [name=offerFile]').closest('details')";
  const openPanel = async () => { await waitFor("document.querySelector('#main [name=offerFile]')", 'the panel'); await evaluate(`${panel}.open = true`); };
  const upload = async (bytes, name = 'prices.xlsx') => {
    await evaluate(`(() => { const bytes = Uint8Array.from(atob(${JSON.stringify(Buffer.from(bytes).toString('base64'))}), (x) => x.charCodeAt(0)); const to = new DataTransfer(); to.items.add(new File([bytes], ${JSON.stringify(name)}));
      const x = document.querySelector('#main [name=offerFile]'); x.files = to.files; x.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await waitFor(`${panel}.querySelector('[role=status]').textContent`, 'the file is read');
    return evaluate(`${panel}.querySelector('[role=status]').textContent`);
  };
  const table = () => evaluate(`[...${panel}.querySelectorAll('tbody tr')].map((x) => [...x.cells].map((c) => c.textContent))`);
  const typed = () => evaluate("[...document.querySelectorAll('#main [data-line]')].map((x) => ['availability', 'price', 'qty'].map((n) => x.querySelector('[name=' + n + ']').value))");
  const move = () => evaluate("document.querySelector('[data-offer-file-add]').click(), true");
  const submit = () => evaluate("document.querySelector('#offer-form-h').closest('section').querySelector('button[type=submit]').click(), true");
  let columns, rows;
  const filled = (change) => writeSheet('test', columns.map((title) => ({ title, width: 10, number: true })), rows.map((row, i) => row.map((x, k) => change[i]?.[k] ?? x)));

  await check('360 px: the lines are downloaded with what the form already has', async () => {
    await signIn(near);
    await open(`#/feed/${request.id}`, { width: 360 });
    await openPanel();
    await set('price', '1 100,50');
    await evaluate("window.saved = null; URL.createObjectURL = (blob) => { window.saved = blob; return 'blob:none'; }; URL.revokeObjectURL = () => {}; document.querySelector('[data-offer-file-save]').click(), true");
    const base64 = await evaluate("window.saved.arrayBuffer().then((x) => btoa(String.fromCharCode(...new Uint8Array(x))))");
    const bytes = Buffer.from(base64, 'base64');
    if (shots) writeFileSync(join(shots, 'template.xlsx'), bytes);
    [[columns, ...rows]] = await readSheet(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    assert.deepEqual(columns, ['№', 'Наименование', 'Характеристики в заявке', 'Количество в заявке', 'Единица', 'Наличие', 'Цена за единицу, ₸', 'Предлагаемое количество', 'Аналог', 'Что предлагаете вместо']);
    assert.deepEqual(rows[0], ['1', 'Кабель ВВГнг 3x1,5', 'ТЕСТ Бренд; ГОСТ; 1/2', '100', 'м', 'В наличии', '1100.5', '100', 'Нет', '']);
    assert.equal(rows[1][8], '', 'no equivalent is offered where none is accepted');
  });

  await check('360 px: a filled file is shown first, then moved, and the offer goes only by the button', async () => {
    const status = await upload(filled([{ 5: 'Под заказ', 6: '1200.25', 7: '80', 8: 'Да', 9: 'Кабель Б' }, { 6: 'дорого' }, { 5: 'Недоступно' }]));
    assert.equal(status, 'Распознано позиций: 2 из 3. Нужно исправить строк: 1.');
    assert.deepEqual((await table())[0].slice(0, 2), ['3', 'Автомат 16А'], 'what needs a look comes first');
    assert.deepEqual(await typed(), [['in_stock', '1 100,50', '100'], ['in_stock', '', '20'], ['in_stock', '', '50']], 'the form has not changed yet');
    await look('preview-360-ru');
    await submit();
    await waitFor("document.querySelector('#main .error-summary')?.innerText.includes('Перенесите цены из файла')", 'a file left aside stops the offer');
    await move();
    assert.deepEqual(await typed(), [['to_order', '1200.25', '80'], ['in_stock', '', '20'], ['unavailable', '', '50']]);
    await waitFor(`${panel}.querySelector('[role=status]').textContent.startsWith('Перенесено позиций: 2.')`, 'said how many');
    assert.equal(await evaluate("document.activeElement.name"), 'availability');
    assert.equal(await evaluate("document.querySelector('.offer-sum').innerText.replace(/\\s/g, ' ').includes('96 020 ₸')"), true, 'the sum is counted again');
    assert.equal(await offers(), 0, 'nothing has been sent');
    await upload(filled([{}, { 6: '900' }, {}].map((x, i) => (i === 1 ? x : { 6: '', 5: '' }))));
    assert.match((await table()).find((x) => x[1] === 'Автомат 16А')[2], /^900\s₸; В наличии/);
    await move();
    await submit();
    await says('Предложение отправлено');
    const answer = await ok(near, ids.near, 'GET', `feed/${request.id}/offer`);
    const mine = answer.offer ?? answer;
    assert.deepEqual(mine.items.map((x) => [x.availability, x.unitPriceMinor === null || x.unitPriceMinor === undefined ? null : String(x.unitPriceMinor), Boolean(x.analog), x.analogNote ?? null]),
      [['to_order', '120025', true, 'Кабель Б'], ['in_stock', '90000', false, null], ['unavailable', null, false, null]]);
  });

  await check('a file of an older revision is not taken where the request has changed', async () => {
    await ok(buyer, ids.buyer, 'POST', `requests/${request.id}/revisions`, form({ partialAllowed: true, items: [{ ...lines[0], specs: 'другие' }, { ...lines[1], qty: '25' }, lines[2]] }));
    await open(`#/feed/${request.id}`, { width: 360 });
    await openPanel();
    assert.equal(await upload(filled([{ 6: '1' }, { 6: '2' }, { 6: '3' }])), 'Распознано позиций: 1 из 3. Нужно исправить строк: 2.');
    const seen = await table();
    assert.match(seen[0][2], /^Не совпадает с заявкой: характеристики\./);
    assert.match(seen[1][2], /^Не совпадает с заявкой: количество\./);
    assert.equal(seen[2][1], 'Гофра 20 мм');
    await look('revision-360-ru');
  });

  await check('a price for a line marked as unavailable is asked about', async () => {
    await upload(Buffer.from('Наименование;Цена\nГофра 20 мм;150'), 'own.csv');
    assert.match((await table())[0][2], /^В форме стоит «Недоступно»/);
    const choose = (value) => evaluate(`(() => { const x = document.querySelectorAll('#main [data-line] [name=availability]')[2]; x.value = '${value}'; x.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await choose('to_order');
    assert.match((await table())[0][2], /^150\s₸; наличие не указано, в форме: Под заказ/, 'the form answers for the file');
    await choose('unavailable');
    await upload(Buffer.from('Наименование;Цена;Наличие\nГофра 20 мм;150;есть'), 'own.csv');
    await move();
    assert.deepEqual((await typed())[2].slice(0, 2), ['in_stock', '150']);
  });

  await check('files that cannot be read are explained; one line has no panel', async () => {
    assert.match(await upload([0xd0, 0xcf, 0x11, 0xe0], 'old.xls'), /старый формат \.xls/);
    assert.match(await upload([0x50, 0x4b, 1, 2, 3]), /не читается/);
    assert.match(await upload(Buffer.from('Товар;Сумма\nГофра;5'), 'a.csv'), /Не нашли столбцы/);
    assert.equal(await evaluate("document.querySelector('[data-offer-file-add]').hidden"), true);
    await open(`#/feed/${single.id}`);
    await waitFor("document.getElementById('offer-form-h')", 'the form');
    assert.equal(await evaluate("Boolean(document.querySelector('#main [name=offerFile]'))"), false);
  });

  // TAP-195: one floating messages button above the mobile bar; the assistant is in the side menu.
  const corner = async (lang, sections) => {
    for (const width of [320, 360, 767]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 1, mobile: true });
      await waitFor("(() => { const b = document.querySelector('.dock-chat')?.getBoundingClientRect(), bar = document.querySelector('.tabbar')?.getBoundingClientRect(); return b?.width && bar?.height && b.bottom <= bar.top && b.right <= innerWidth; })()", 'the floating button stays above the bar');
      assert.deepEqual(await evaluate(`(() => { const box = (x) => x.getBoundingClientRect(), bar = box(document.querySelector('.tabbar')), tabs = [...document.querySelectorAll('.tabbar > *')], buttons = [...document.querySelectorAll('.dock-btn')].map(box);
        return { inside: buttons.length === 1 && buttons.every((b) => b.top >= 0 && b.left >= 0 && b.bottom <= bar.top && b.right <= innerWidth && b.width >= 44 && b.height >= 44), assistant: document.querySelectorAll('#nav .nav-assistant').length === 1, cut: tabs.filter((x) => box(x.querySelector('span:not(.count, .sr-only)')).width > box(x).width || box(x).width < ${width < 360 ? 40 : 44}).length, sections: tabs.length }; })()`), { inside: true, assistant: true, cut: 0, sections }, `${lang} ${width}`);
      if (shots && width === 360) writeFileSync(join(shots, `dock-${lang}-${sections}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    }
  };
  await check('TAP-172: own last prices stand under the lines and go into the form only by a press', async () => {
    const items = [{ name: 'Кабель ВВГнг 3x1,5', brand: 'ТЕСТ Бренд', specs: 'другие', qty: '30', unit: 'm' }, { name: 'автомат  16а', qty: '4', unit: 'pcs' }, { name: 'Гофра 20 мм', qty: '9', unit: lines[2].unit }, { name: 'Новый товар', qty: '1', unit: 'pcs' }];
    await ok(near, ids.near, 'PUT', `feed/${request.id}/offer`, { requestRevision: 2, deliveryMode: 'pickup', deliveryCostMinor: null, leadDays: 2, vatIncluded: true, validUntil: new Date(Date.now() + 9 * day).toISOString(),
      items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '123450' }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '90000' }, { lineNo: 3, availability: 'unavailable' }] });
    const next = await ok(buyer, ids.buyer, 'POST', 'requests', form({ title: 'Ещё раз для объекта', items }));
    await ok(buyer, ids.buyer, 'POST', `requests/${next.id}/publish`);
    const notes = () => evaluate("[...document.querySelectorAll('[data-own-price]')].filter((x) => !x.hidden).map((x) => [x.dataset.ownPrice, x.querySelector('span').textContent.replace(/\\s/g, ' '), !x.querySelector('button').hidden])");
    const prices = async () => (await typed()).map((x) => x[1]);
    for (const [lang, start] of [['kk', 'Сіздің алдыңғы бағаңыз: '], ['en', 'Your last price: '], ['ru', 'Ваша прошлая цена: ']]) {
      await open(`#/feed/${next.id}`, { lang, width: 360 });
      await waitFor("document.querySelector('[data-own-price]')", 'the past prices');
      const shown = await notes();
      assert.deepEqual(shown.map((x) => x[0]), ['1', '2']);
      assert.ok(shown[0][1].startsWith(start), shown[0][1]);
      await look(`own-prices-360-${lang}`);
      await corner(lang, 4);
    }
    assert.match((await notes())[0][1], /1 234,50 ₸, с НДС, .*заявка OM-/);
    assert.deepEqual(await prices(), ['', '', '', ''], 'nothing is filled in by itself');
    await evaluate("document.querySelector('[data-own-price=\"1\"] button').click(), true");
    assert.deepEqual(await prices(), ['1234.5', '', '', '']);
    assert.equal(await evaluate('document.activeElement.name'), 'price');
    assert.deepEqual((await notes()).map((x) => x[2]), [false, true]);
    await evaluate("(() => { const x = document.querySelector('[data-line=\"1\"] [name=price]'); x.value = '1300'; x.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await evaluate("document.querySelector('[data-own-prices] button').click(), true");
    assert.deepEqual(await prices(), ['1300', '900', '', ''], 'what is typed stays');
    assert.equal(await evaluate("document.querySelector('[data-own-prices] [role=status]').textContent"), 'Заполнено пустых цен: 1. Проверьте их перед отправкой.');
    assert.equal(await evaluate("document.querySelector('.offer-sum').innerText.replace(/\\s/g, ' ').includes('42 600 ₸')"), true);
    // TAP-176: the terms of an earlier offer are a template: by a press, without prices and without sending.
    await evaluate("document.querySelector('[data-own-terms] button').click(), true");
    await waitFor("document.querySelector('[name=ownTerms]')", 'the terms are taken');
    assert.deepEqual(await evaluate("(() => { const f = document.querySelector('#main form:has([name=leadDays])'); return [f.elements.deliveryMode.value, f.leadDays.value, f.vatIncluded.checked]; })()"), ['pickup', '2', true]);
    assert.deepEqual(await prices(), ['1300', '900', '', ''], 'the prices stay');
    await look('own-terms-360-ru');
    assert.equal((await owner.query('SELECT 1 FROM offers WHERE request_id = $1', [next.id])).rowCount, 0, 'nothing has been sent');
  });

  await check('TAP-195: one movable messages button and navigation on a phone, tablet and desktop', async () => {
    const both = (on) => owner.query('UPDATE companies SET is_buyer = $2 WHERE id = $1', [ids.near, on]);
    await both(true);
    for (const lang of ['kk', 'en', 'ru']) {
      await open('#/home', { lang, width: 360 });
      await waitFor("document.querySelectorAll('.dock-btn').length === 1", 'the corner');
      await corner(lang, 4);
    }
    await both(false);
    for (const width of [768, 1024, 1366, 1499, 1500, 1920]) {
      await open(`#/feed/${request.id}`, { width });
      await waitFor("document.querySelectorAll('.dock-btn').length === 1 && document.getElementById('offer-form-h')", 'the corner');
      await evaluate("document.querySelector('.dock-chat').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' })); true");
      const [left, page, wide] = await evaluate("[document.querySelector('.dock-chat').getBoundingClientRect().left, document.getElementById('main').getBoundingClientRect().right, document.documentElement.scrollWidth - document.documentElement.clientWidth]");
      assert.ok(page <= left && wide <= 0, `${width}: the page ends at ${page}, the buttons start at ${left}, wider by ${wide}`);
      if (shots && width === 1024) writeFileSync(join(shots, 'dock-1024.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    }
  });

  await check('three languages, a phone of 360 px and no WCAG 2.1 A/AA violation', async () => {
    for (const [lang, width] of [['kk', 360], ['en', 1280], ['ru', 1280]]) {
      await open(`#/feed/${request.id}`, { lang, width });
      await openPanel();
      await upload(Buffer.from('Наименование;Цена;Скидка\nГофра 20 мм;150;5\nЛампа;7;1\nАвтомат 16А;1,200;0'), 'own.csv');
      await look(`own-${width}-${lang}`);
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });
  console.log(`offer file: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-1500));
  throw error;
} finally {
  await chrome?.close();
  api.kill();
  await owner.end();
}
