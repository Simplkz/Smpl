// TAP-190: the workspace of a supplier in a real browser (headless Chrome, no extra driver), [13]: a price list from a file, why a request
// suits, an answer from the own goods with a file and a named difference, the check before sending, a draft that survives a reload and a
// changed request, versions, a question with a topic, an answer by a link taken over, figures, papers; 360, 768 and 1280 px, Kazakh, axe-core.
// Synthetic data only; local database only. Starts the built API itself. SUPPLIER_SHOTS=<folder> also saves pictures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { axeSource, launchChrome } from './chrome.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
assert.ok(ownerUrl && process.env.DATABASE_URL, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, process.env.DATABASE_URL]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_SUPPLIER_BROWSER_TEST_PORT ?? 3097), origin = `http://localhost:${port}`, apiUrl = `http://127.0.0.1:${port}`, day = 86400_000;
const shots = process.env.SUPPLIER_SHOTS;
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }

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
  await owner.query('UPDATE invite_settings SET enabled = true; UPDATE deal_settings SET enabled = true; UPDATE guest_settings SET enabled = true');
  const company = async (label, sides) => {
    const token = randomBytes(32).toString('base64url');
    const { rows: [{ id: person }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`supplier-web-${randomUUID().slice(0, 8)}@example.test`]);
    await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), person]);
    const call = async (method, path, body) => {
      const response = await fetch(apiUrl + path, { method, headers: { Origin: origin, Cookie: `smpl_session=${token}`, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      const read = await response.json().catch(() => null);
      assert.ok(response.ok, `${method} ${path} ${JSON.stringify(read)}`);
      return read;
    };
    const { id } = await call('POST', '/v1/companies', { legalName: `ТЕСТ ${label}`, businessType: 'TOO', ...sides });
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]);
    await owner.query('COMMIT');
    const own = (method, path, body) => call(method, `/v1/companies/${id}/${path}`, body);
    await own('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' });
    if (sides.isSupplier) await own('PUT', 'supplier-profile', { categories: ['cables'], delivery: true });
    return { id, token, own };
  };
  const buyer = await company('Покупатель', { isBuyer: true, isSupplier: false }), seller = await company('Поставщик', { isBuyer: false, isSupplier: true });
  const draftOf = (title, qty = '100', extra = {}) => ({ title, categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 5 * day).toISOString(), partialAllowed: true, visibility: 'feed', documents: ['certificate'],
    items: [{ name: 'Кабель ВВГнг 3х2,5', brand: 'Пример', model: 'ВВГнг-LS 3х2,5', specs: 'Сечение: 2,5 мм²', qty, unit: 'm', analogsAllowed: true }, { name: 'Автомат С16', qty: '10', unit: 'pcs', analogsAllowed: true }], ...extra });
  const publish = async (body) => {
    const { id } = await buyer.own('POST', 'requests', body), out = await buyer.own('POST', `requests/${id}/publish`);
    if (out.status === 'pending_moderation') { await owner.query('BEGIN'); await owner.query('SET LOCAL session_replication_role = replica'); await owner.query("UPDATE purchase_requests SET status = 'open', published_at = now() WHERE id = $1", [id]); await owner.query('COMMIT'); }
    return id;
  };
  const { rows: [{ code: other }] } = await owner.query("SELECT code FROM rfq_categories WHERE active AND parent_code IS NOT NULL AND parent_code IS DISTINCT FROM (SELECT parent_code FROM rfq_categories WHERE code = 'cables') ORDER BY code LIMIT 1");
  const id = await publish(draftOf('Кабель для объекта')), far = await publish(draftOf('Не наш раздел', '5', { categoryCode: other })), closed = await publish(draftOf('Только по приглашению', '100', { visibility: 'invited' }));

  chrome = await launchChrome();
  const { send } = chrome;
  await send('Page.enable');
  await send('Network.enable');
  await send('Page.setBypassCSP', { enabled: true });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression, what, ms = 10000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) { if (await evaluate(expression).catch(() => false)) return; await delay(80); }
    assert.fail(`timed out: ${what}; the page says: ${(await evaluate('document.getElementById("main").innerText').catch(() => '')).slice(0, 1500)}`);
  };
  const says = (text) => waitFor(`document.getElementById('main').innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`, text);
  const signIn = (who) => send('Network.setCookie', { name: 'smpl_session', value: who.token, url: origin, httpOnly: true, sameSite: 'Strict' });
  const open = async (hash, { lang = 'ru', width = 360 } = {}) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: width < 700 ? 760 : 900, deviceScaleFactor: 1, mobile: width < 700 });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${origin}/app/?lang=${lang}${hash}` });
    await waitFor("document.querySelector('#main h1') && !document.body.classList.contains('is-starting') && document.getElementById('waiting')?.hidden !== false", `the page ${hash}`);
  };
  const problems = [];
  const look = async (name) => {
    await evaluate(axeSource + '; true');
    problems.push(...(await evaluate("axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }).then((r) => r.violations.map((v) => v.id + ': ' + v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')))")).map((x) => `${name}: ${x}`));
    const wide = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
    if (wide > 0) problems.push(`${name}: wider than the screen by ${wide} px`);
    if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })).data, 'base64'));
  };
  const press = async (text, within = '#main') => {
    const found = `[...document.querySelectorAll(${JSON.stringify(`${within} button, ${within} a, ${within} summary`)})].find((b) => !b.hidden && !b.disabled && b.textContent.trim().startsWith(${JSON.stringify(text)}))`;
    await waitFor(`Boolean(${found})`, `the button ${text}`);
    await evaluate(`(${found}).click(), true`);
  };
  const set = (selector, value) => evaluate(`(() => { const x = document.querySelector(${JSON.stringify(selector)}); if (x.type === 'checkbox') x.checked = ${JSON.stringify(value)}; else x.value = ${JSON.stringify(value)}; for (const kind of ['input', 'change']) x.dispatchEvent(new Event(kind, { bubbles: true })); return true; })()`);
  const value = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
  const file = (selector, name, text) => evaluate(`(() => { const x = document.querySelector(${JSON.stringify(selector)}), d = new DataTransfer(); d.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'text/csv' })); x.files = d.files; x.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const goodUntil = new Date(Date.now() + 20 * day).toISOString().slice(0, 10);
  const terms = async () => { await evaluate("(() => { const way = document.querySelector('#main form [name=deliveryMode][value=pickup]'); way.checked = true; way.dispatchEvent(new Event('change', { bubbles: true })); return true; })()"); await set('#main [name=leadDays]', '5'); await set('#main [name=validUntil]', goodUntil); };

  await signIn(seller);
  await check('a price list from a file: a row that cannot be read is named, the rest go into the own list', async () => {
    await open('#/my-goods');
    await says('Справочник пуст');
    await press('Загрузить прайс-лист');
    await file('[name=goodsFile]', 'price.csv', 'Наименование;Производитель;Модель;Артикул;Ед.;Цена, тг;Остаток\nКабель ВВГнг 3х2,5;Пример;ВВГнг-LS 3х2,5;KB-325;м;480,50;500\nЛампа;Пример;;L-1;шт;дорого;1\nИтого;;;;;480,50;\n');
    await says('Готово к добавлению: 1');
    await says('строка 3. Лампа');
    await look('360-ru-import');
    await press('Добавить товаров: 1');
    await says('Добавлено: 1');
    await says('Кабель ВВГнг 3х2,5');
    await look('360-ru-my-goods');
  });
  await check('the feed says why a request suits; a request of another section is found among all and opened by a press', async () => {
    await open('#/feed');
    await says('Почему показано: ваша категория');
    await says('есть в ваших товарах: 1 из 2');
    await look('360-ru-feed');
    await press('Все открытые');
    await says('Не наш раздел');
    assert.ok(!(await evaluate("document.getElementById('main').innerText")).includes('Только по приглашению'));
    await look('360-ru-feed-all');
    await press('Открыть заявку');
    await waitFor(`location.hash === '#/feed/${far}'`, 'the page of the request');
    await says('Ваше предложение');
  });
  await check('an answer from the own goods: put in by a press, a difference and a file named, the check says what to look at', async () => {
    await open(`#/feed/${id}`);
    await waitFor("document.querySelector('[data-own-goods] button')", 'own goods for a line');
    assert.equal(await value('[data-line="1"] [name=price]'), '', 'nothing is filled in without a press');
    await press('Подставить', '[data-own-goods]');
    assert.match(await value('[data-line="1"] [name=price]'), /^480[.,]50?$/);
    assert.equal(await value('[data-line="1"] [name=article]'), 'KB-325');
    await set('[data-line="1"] [name=deviation]', 'Бухты по 50 м');
    await set('[data-line="2"] [name=price]', '1200');
    await terms();
    await says('вы указали отличие - Бухты по 50 м');
    await says('Покупатель просит документы');
    await file('[name=attach]', 'Паспорт.csv', 'Товар;Значение\nКабель;2,5\n');
    await waitFor("document.querySelector('[data-offer-files] [name=withFile]')?.checked", 'the file in the offer');
    await says('Черновик сохранён');
    await look('360-ru-offer');
  });
  await check('the draft is there after a reload, with the file; a changed line has to be filled in again', async () => {
    await open(`#/feed/${id}`);
    await says('Открыт черновик');
    assert.equal(await value('[data-line="2"] [name=price]'), '1200');
    assert.equal(await value('[data-line="1"] [name=deviation]'), 'Бухты по 50 м');
    assert.equal(await value('#main [name=leadDays]'), '5');
    await buyer.own('POST', `requests/${id}/revisions`, draftOf('Кабель для объекта', '150'));
    await open(`#/feed/${id}`);
    await says('Покупатель изменил эти позиции');
    assert.deepEqual([await value('[data-line="1"] [name=price]'), await value('[data-line="2"] [name=price]'), await value('#main [name=leadDays]')], ['', '1200', '3'], 'the terms start afresh, with the usual three days');
    await look('360-ru-draft-changed');
    await open('#/offers');
    await says('Черновик ответа');
    await look('360-ru-offers-draft');
  });
  await check('sent and sent again: one offer, two versions, the difference in words; the buyer sees the goods, the difference and the file', async () => {
    await open(`#/feed/${id}`);
    await press('Подставить', '[data-own-goods]');
    await set('[data-line="1"] [name=deviation]', 'Бухты по 50 м');
    await terms();
    await press('Отправить', '#main form');
    await waitFor("document.querySelector('[data-versions]')", 'the sent offer');
    const own = async () => (await seller.own('GET', `feed/${id}/offer/versions`)).items;
    assert.deepEqual((await own()).map((x) => [x.files.length, x.items[0].goods.article, x.items[0].deviation]), [[1, 'KB-325', 'Бухты по 50 м']]);
    const { items: [sent] } = await seller.own('GET', `feed/${id}/offer/versions`);
    const line = (x) => ({ lineNo: x.lineNo, availability: x.availability, unitPriceMinor: x.lineNo === 1 ? '47000' : x.unitPriceMinor, qty: x.qty });
    await seller.own('PUT', `feed/${id}/offer`, { deliveryMode: 'pickup', deliveryCostMinor: '0', leadDays: 7, vatIncluded: sent.vatIncluded, validUntil: sent.validUntil, preliminary: true, requestRevision: 2, files: sent.files.map((f) => f.id), items: sent.items.map(line) });
    await open(`#/feed/${id}`, { width: 768 });
    await press('История версий (2)');
    await says('Первая отправка');
    await look('768-ru-versions');
    await signIn(buyer);
    await open(`#/requests/${id}?part=offers`, { width: 1280 });
    await says('Паспорт.csv');
    await look('1280-ru-buyer');
    await signIn(seller);
  });
  await check('the buyer asks with a topic; the supplier sees it on the overview and in the offers', async () => {
    const { items: [offer] } = await seller.own('GET', 'offers');
    await buyer.own('POST', `messages/${offer.id}`, { body: 'Пришлите сертификат', topic: 'documents' });
    await open('#/');
    await says('Покупатель просит уточнить предложение');
    await look('360-ru-home');
    await open('#/offers', { width: 1280 });
    await says('Нужен ответ');
    await look('1280-ru-offers');
  });
  await check('an answer by a link becomes a draft of the company, nothing is sent by itself', async () => {
    const { token } = await buyer.own('POST', `requests/${closed}/links`, { note: 'База' }), key = randomBytes(32).toString('base64url');
    const sent = await fetch(`${apiUrl}/v1/public/guest-answers/send`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token, key, submission: randomUUID(), revision: 1, questions: 0, contact: { company: 'ТЕСТ По ссылке', person: 'Тестовый человек', phone: '+7 700 000 00 09' }, answer: { items: [{ lineNo: 1, state: 'price', unitPriceMinor: '45000' }], leadDays: 4 }, consent: true }) });
    assert.ok(sent.ok, await sent.text());
    await evaluate(`localStorage.setItem('klick-guest', JSON.stringify({ ${JSON.stringify(token)}: { key: ${JSON.stringify(key)}, until: new Date(Date.now() + 86400000).toISOString() } })), true`);
    await open(`#/request-invite/${token}`);
    await waitFor("document.querySelector('[data-bind] button')", 'the panel of taking over');
    await look('360-ru-bind');
    await press('Перенести', '[data-bind]');
    await waitFor(`location.hash === '#/feed/${closed}'`, 'the request in the cabinet');
    await says('Ответ перенесён в черновик');
    assert.match(await value('[data-line="1"] [name=price]'), /^450/);
    assert.equal(await value('#main [name=leadDays]'), '4');
    assert.ok(!(await seller.own('GET', 'offers')).items.some((x) => x.requestId === closed));
  });
  await check('figures, papers, brands and notices; a paper is said to be not checked', async () => {
    await open('#/analytics', { width: 1280 });
    await says('Что стало с предложениями');
    await says('Выбранное предложение ещё не заказ');
    await look('1280-ru-analytics');
    await open('#/company');
    await says('Klick документы не проверяет');
    await set('[name=brands]', 'Пример, Второй');
    await evaluate("document.querySelector('[name=brands]').form.requestSubmit(), true");
    for (let i = 0; i < 60 && (await seller.own('GET', 'supplier-profile')).brands.length !== 2; i += 1) await delay(100);
    assert.deepEqual((await seller.own('GET', 'supplier-profile')).brands, ['Пример', 'Второй']);
    await open('#/company');
    await press('Добавить документ');
    await set('[name=paperTitle]', 'Сертификат на кабель');
    await file('[name=paperFile]', 'Сертификат.csv', 'Товар;Значение\nКабель;ГОСТ не указан\n');
    await evaluate("document.querySelector('[name=paperTitle]').form.requestSubmit(), true");
    await waitFor("document.querySelector('[data-paper]')", 'the paper in the list');
    await says('Приложен компанией, не проверен');
    await look('360-ru-company');
  });
  await check('Kazakh and the wide screen: the same pages, nothing sticks out, axe finds nothing', async () => {
    for (const [hash, width, name] of [['#/feed', 360, 'feed'], ['#/feed/all', 768, 'feed-all'], [`#/feed/${closed}`, 360, 'offer'], ['#/my-goods', 1280, 'my-goods'], ['#/analytics', 360, 'analytics'], ['#/offers', 768, 'offers']]) { await open(hash, { lang: 'kk', width }); await look(`${width}-kk-${name}`); }
    await open(`#/feed/${closed}`, { width: 1280 });
    await look('1280-ru-offer');
    assert.deepEqual(problems, []);
  });
  console.log(`supplier workspace in a browser: ${passed} checks passed`);
} catch (error) {
  console.error('FAIL', error);
  console.error(Buffer.concat(output).toString().slice(-2500));
  process.exitCode = 1;
} finally {
  await chrome?.close?.();
  await owner.query('UPDATE guest_settings SET enabled = false; UPDATE invite_settings SET enabled = false; UPDATE deal_settings SET enabled = false').catch(() => {}); // the next suite may share the database
  api.kill();
  await owner.end();
}
