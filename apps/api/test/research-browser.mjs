// TAP-104: the market research in a real browser (headless Chrome, no extra driver): prices pasted from a spreadsheet, the count,
// a fixed version, the decision, the way into a request form, a narrow phone, three languages and axe-core.
// Synthetic data only; local database only. Starts the built API itself. RESEARCH_SHOTS=<folder> also saves pictures.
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
const port = Number(process.env.SMPL_RESEARCH_BROWSER_TEST_PORT ?? 3043);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.RESEARCH_SHOTS;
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
const date = (days) => new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10).split('-').reverse().join('.');

const output = [];
await owner.connect();
// TAP-146: today has been "asked about" already, so this API never goes to the bank; the figures are invented.
await owner.query("INSERT INTO official_rate_days (day, rates) VALUES ((now() AT TIME ZONE 'Asia/Almaty')::date, '{\"USD\": \"456.13\", \"EUR\": \"487.28\"}') ON CONFLICT (day) DO UPDATE SET rates = excluded.rates");
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, RFQ_WEB_DEV: '', NOTIFY_WORKER: 'off', OFFICIAL_RATES: 'on' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (chunk) => output.push(chunk));
api.stderr.on('data', (chunk) => output.push(chunk));
let chrome;
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(apiUrl + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
  const buyer = await user('buyer'), supplier = await user('supplier');
  const buyerCompany = await company(buyer, 'Склад исследователь', { isBuyer: true, isSupplier: false });
  await company(supplier, 'Кабель продавец', { isBuyer: false, isSupplier: true });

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

  await check('switched off: no section in the menu and no page', async () => {
    await signIn(buyer);
    await open('#/home');
    assert.equal(await evaluate(`Boolean(document.querySelector('#side a[href="#/research/history"]'))`), false);
    await open('#/research/new');
    await says('Не найдено или нет доступа');
    await owner.query('UPDATE research_settings SET enabled = true');
  });

  let id;
  await check('a buyer pastes prices from a spreadsheet, sees what was not understood, and gets the range', async () => {
    await open('#/home');
    await waitFor(`Boolean(document.querySelector('#side a[href="#/research/history"]'))`, 'the section in the menu');
    await open('#/research/new');
    await set('title', 'Кабель ВВГнг-LS 3x2,5');
    await set('categoryCode', 'cables');
    await set('qty', '600');
    await set('unit', 'm');
    await press('Начать подготовку');
    await waitFor("/^#\\/research\\/[0-9a-f-]{36}$/.test(location.hash) && document.querySelector('#main [name=purpose]')", 'the research');
    await press('Профессионально');
    await set('purpose', 'Освещение нового склада');
    await press('Добавить характеристики раздела');
    assert.equal(await evaluate("document.querySelectorAll('[data-spec]').length"), 7);
    await press('Добавить характеристики раздела');
    assert.equal(await evaluate("document.querySelectorAll('[data-spec]').length"), 7, 'twice adds nothing');
    await evaluate("(() => { const x = document.querySelectorAll('[data-spec]')[2]; x.querySelector('[name=lineValue]').value = '2,5'; x.querySelector('[name=lineOrigin]').value = 'need'; return true; })()");
    const rows = [['Источник', 'Дата', 'Цена', 'Количество', 'Единица', 'НДС', 'Доставка', 'Соответствие'],
      ['Прайс А', date(5), '41 500', '100', 'м', 'включен', 'без доставки', 'тот же'], ['Прайс Б', date(9), '398', '1', 'м', 'с НДС', 'нет', 'тот же'],
      ['Прайс В', date(12), '43 000,00', '100', 'м', 'включен', 'нет', 'тот же'], ['Прайс Г', date(14), '400', '1', 'м', 'включен', 'нет', 'тот же'],
      ['Прайс Д', date(20), '420', '1', 'м', 'включен', 'нет', 'тот же'], ['Прайс Е', date(3), '900', '1', 'м', 'включен', 'нет', 'аналог'], ['Прайс Ж', 'вчера', '500', '1', 'м', 'включен', 'нет', 'тот же']];
    await evaluate("document.querySelector('.paste').open = true");
    await set('pastedPrices', rows.map((x) => x.join('\t')).join('\n'));
    await waitFor("document.querySelector('.paste [role=status]').textContent.includes('Не распознано строк: 1 (строки 8)')", 'the row that was not understood');
    await press('Сохранить и посчитать');
    await says('Добавьте вставленный список');
    await press('Добавить цены: 6');
    await press('Сохранить и посчитать');
    id = (await evaluate('location.hash')).split('/')[2];
    await says('сопоставимых цен - 5');
    const text = await evaluate("(document.getElementById('main').innerText + document.querySelector('.rs-checks').textContent).replace(/\\u00a0/g, ' ')");
    for (const part of ['398 ₸', '415 ₸', '430 ₸', '249 000 ₸', 'Не в расчёте: аналог', 'Число жил: нет значения.']) assert.ok(text.includes(part), part);
    await look('research-1280-ru');
  });

  await check('TAP-161: what to check stands beside the form, leads to its place and marks what was changed; on a phone it opens from below', async () => {
    const count = () => evaluate("document.getElementById('rs-checks').textContent.replace(/\\D/g, '') * 1");
    const go = (text) => evaluate(`[...document.querySelectorAll('.rs-check')].find((x) => x.textContent.includes(${JSON.stringify(text)})).click(); true`);
    const at = () => evaluate("(() => { const x = document.activeElement, block = x.closest('[data-spec], [data-price]'), r = x.getBoundingClientRect(); return [x.name, block?.querySelector('[name=lineName], [name=source]').value ?? '', r.top >= 0 && r.bottom <= innerHeight]; })()");
    await open(`#/research/${id}`, { width: 1400 });
    await waitFor("document.querySelector('.rs-checks li')", 'the remarks');
    const before = await count();
    assert.equal(before, await evaluate("document.querySelectorAll('.rs-checks li').length"));
    await go('Число жил: нет значения');
    assert.deepEqual(await at(), ['lineValue', 'Число жил', true]);
    await evaluate("(() => { const x = document.activeElement; x.value = '3'; x.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    assert.equal(await count(), before - 1, 'a filled value is no longer waited for');
    await evaluate("(() => { const x = document.activeElement; x.value = ''; x.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    assert.equal(await count(), before, 'an emptied one is again');
    await go('Не вошло в расчёт цен: 1');
    assert.deepEqual(await at(), ['source', 'Прайс Е', true], 'the closed price is opened');
    await look('checks-1400-ru');
    // TAP-162: rows of one table; every field keeps its own name for a screen reader.
    for (const [width, lang, pro] of [[1400, 'ru', false], [1400, 'kk', true], [1280, 'en', false], [768, 'ru', true]]) {
      await open(`#/research/${id}`, { width, lang });
      if (pro) await evaluate("document.querySelectorAll('.rs-mode button')[1].click(); true");
      const rows = await evaluate("[...document.querySelectorAll('[data-spec]')].map((x) => { const r = (n) => x.querySelector(`[name=${n}]`).getBoundingClientRect(), b = x.querySelector('[data-remove]').getBoundingClientRect(), all = ['lineName', 'lineValue', 'lineUnit'].map(r), must = r('lineMust'); return [all.every((y) => Math.abs(y.top - all[0].top) < 2) && must.top > all[0].top && must.bottom < all[0].bottom + 2 && Math.abs(b.bottom - all[0].bottom) < 3, all[0].width, all[1].width, x.getBoundingClientRect().height, ['lineName', 'lineValue', 'lineUnit', 'lineMust'].every((n) => x.querySelector(`[name=${n}]`).labels[0]?.textContent.length > 3), x.querySelector('[data-remove]').getAttribute('aria-label')?.length > 5]; })");
      const heads = await evaluate("['lineName', 'lineValue', 'lineUnit'].map((n) => document.querySelector(`[data-spec] [name=${n}]`).labels[0].getBoundingClientRect().bottom)");
      assert.ok(heads.every((x) => Math.abs(x - heads[0]) < 1.5), heads.join());
      if (process.env.RESEARCH_SHOTS) console.log('rows', width, lang, JSON.stringify(rows.slice(0, 2)));
      assert.ok(rows.length === 7 && rows.every(([line, name, value, , labels, remove]) => line && name > 150 && value > 125 && labels && remove), JSON.stringify(rows));
      if (!pro) assert.ok(rows.slice(1).every((x) => x[3] < 70), 'a row, not a card');
      await look(`table-${width}-${lang}`);
    }
    await evaluate("document.querySelectorAll('.rs-mode button')[0].click(); true");
    for (const lang of ['ru', 'kk']) {
      await open(`#/research/${id}`, { lang, width: 360 });
      await waitFor("document.querySelector('.rs-open')", 'the button');
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.rs-beside')).display"), 'none');
      await evaluate("document.querySelectorAll('[data-spec]')[2].scrollIntoView(); true");
      assert.equal(await evaluate("(() => { const r = document.querySelector('.rs-open').getBoundingClientRect(), bar = document.querySelector('.tabbar').getBoundingClientRect(), dock = document.querySelector('.dock-chat').getBoundingClientRect(); const separate = r.right <= dock.left || dock.right <= r.left || r.bottom <= dock.top || dock.bottom <= r.top; return r.top > 0 && r.bottom <= bar.top && dock.bottom <= bar.top && separate; })()"), true, 'both actions are in sight, above the bar and do not cover each other');
      await look(`checks-button-360-${lang}`);
      await evaluate("document.querySelector('.rs-open').click(); true");
      await waitFor("document.querySelector('.rs-work dialog').open && document.querySelectorAll('dialog .rs-check').length", 'the sheet');
      await look(`checks-360-${lang}`);
      await evaluate("document.querySelector('dialog .rs-check').click(); true");
      // The browser tells of a closed window a little later; the list goes back to its place then.
      await waitFor(`document.querySelectorAll('.rs-beside .rs-check').length === ${before}`, 'the remarks are back in their place');
      assert.deepEqual(await evaluate("[document.querySelector('.rs-work dialog').open, document.activeElement.name, document.querySelectorAll('.rs-beside .rs-check').length]"), [false, 'neededBy', before]);
    }
  });

  await check('a wrong price is named by its number and opened', async () => {
    await open(`#/research/${id}`);
    await press('Добавить цену');
    await press('Сохранить и посчитать');
    await says('Цена 7: Источник цены, Дата цены, Цена');
    assert.equal(await evaluate("document.querySelectorAll('[data-price]')[6].open"), true);
    await look('research-errors-1280-ru');
  });

  await check('TAP-154: a description becomes proposals; a filled line changes only by its own press; what is said is not asked again', async () => {
    await open('#/research/new');
    await set('title', 'Автомат C16');
    await set('categoryCode', 'breakers');
    await set('qty', '20');
    await set('unit', 'pcs');
    await press('Начать подготовку');
    await waitFor("document.querySelector('#main [name=describe]')", 'the description');
    const table = () => evaluate("[...document.querySelectorAll('[data-spec]')].map((x) => ['lineName', 'lineValue', 'lineUnit', 'lineOrigin'].map((n) => x.querySelector(`[name=${n}]`).value))");
    const found = () => evaluate("[...document.querySelectorAll('[data-found] li')].map((x) => x.dataset.state + ' ' + x.querySelector('p').textContent)");
    assert.equal(await evaluate("document.querySelector('.rd summary').textContent"), 'Взять характеристики из описания');
    await evaluate("document.querySelector('.rd').open = true");
    assert.equal(await evaluate("document.querySelector('[name=describe]').value"), 'Автомат C16', 'the name is there already');
    await press('Разобрать');
    await waitFor("document.querySelectorAll('[data-found] li').length === 2", 'the proposals');
    assert.deepEqual(await found(), ['new Номинальный ток: 16 А', 'new Характеристика срабатывания: C']);
    assert.deepEqual(await table(), [], 'nothing enters by itself');
    await says('Из слов: «C16»');
    assert.equal(await evaluate("document.querySelector('.ask p').textContent"), 'Число полюсов?', 'the current is not asked about');
    await press('3P');
    await waitFor("document.querySelectorAll('[data-found] li').length === 3", 'the answer among the proposals');
    await look('describe-1280-ru');
    await press('Добавить все: 3');
    await waitFor("document.querySelectorAll('[data-spec]').length === 3", 'the lines');
    assert.deepEqual((await table()).map((x) => x.join('|')).sort(), ['Номинальный ток|16|А|need', 'Характеристика срабатывания|C||need', 'Число полюсов|3P||need']);
    await says('Уже указано');
    await set('describe', 'Автомат 1P C25\nОтключающая способность: 4.5 кА');
    await press('Разобрать');
    await waitFor("document.querySelectorAll('[data-found] li[data-state=other]').length === 2", 'the differences');
    await says('Сейчас в таблице: 16 А');
    assert.equal(await evaluate("[...document.querySelectorAll('[data-found] button')].some((x) => x.textContent.startsWith('Добавить все'))"), false, 'one new line needs no "all"');
    assert.deepEqual((await table()).map((x) => x[1]).sort(), ['16', '3P', 'C'], 'reading changes nothing');
    await evaluate("[...document.querySelectorAll('[data-found] li')].find((x) => x.textContent.includes('Номинальный ток')).querySelector('button').click(); true");
    await waitFor("[...document.querySelectorAll('[name=lineValue]')].some((x) => x.value === '25')", 'the replaced value');
    assert.deepEqual((await table()).map((x) => x[1]).sort(), ['25', '3P', 'C'], 'only the line that was pressed');
    await press('Сохранить и посчитать');
    await says('Подготовка сохранена');
    const own = (await evaluate('location.hash')).split('/')[2];
    for (const lang of ['ru', 'kk', 'en']) {
      await open(`#/research/${own}`, { lang, width: 360 });
      await evaluate("document.querySelector('.rd').open = true");
      await set('describe', 'Автомат 1P C16 6кА, для промышленного щита с очень длинным описанием');
      await evaluate("document.querySelector('.rd .actions button').click(); true");
      await waitFor("document.querySelectorAll('[data-found] li').length > 0", 'the proposals');
      await look(`describe-360-${lang}`);
    }
  });

  const professional = () => press('Профессионально');
  await check('equivalents follow the characteristics and are compared point by point; the best one is not named', async () => {
    await open(`#/research/${id}`);
    await professional();
    await press('Добавить аналог');
    await press('Добавить аналог');
    const rows = () => evaluate("[...document.querySelectorAll('[data-equivalent]')].map((x) => x.querySelectorAll('[data-answers] > *').length)");
    assert.deepEqual(await rows(), [7, 7]);
    const put = (n, row, answer, value) => evaluate(`(() => { const x = document.querySelectorAll('[data-equivalent]')[${n}].querySelectorAll('[data-answers] > *')[${row}]; const a = x.querySelector('select'); a.value = '${answer}'; a.dispatchEvent(new Event('change', { bubbles: true })); x.querySelector('input').value = '${value}'; return x.textContent; })()`);
    assert.match(await put(0, 2, 'meets', '2,5'), /Сечение жилы: 2,5 мм² \(обязательно\)/);
    await put(1, 2, 'differs', '');
    await evaluate("document.querySelectorAll('[name=eqName]')[0].value = 'Кабель марки А'; true");
    await press('Сохранить и посчитать');
    await says('Аналог 2');
    await evaluate("document.querySelectorAll('[name=eqName]')[1].value = 'Кабель марки Б'; true");
    await put(1, 2, 'meets', '1,5');
    // A removed line takes its answers away, the others keep theirs.
    await evaluate("document.querySelector('[data-spec] [data-remove]').click(); true");
    assert.deepEqual(await rows(), [6, 6]);
    await press('Сохранить и посчитать');
    await waitFor("document.querySelector('[data-equivalents] table')", 'the comparison');
    const row = await evaluate("[...document.querySelectorAll('[data-equivalents] tbody tr')].map((x) => [...x.children].map((y) => y.innerText.replace(/\\s+/g, ' ')).join(' | ')).filter((x) => x.startsWith('Сечение') || x.startsWith('Итог'))");
    assert.deepEqual(row, ['Сечение жилы 2,5 мм² · обязательно | Соответствует 2,5 | Требуется подтверждение 1,5 Отмечено совпадение, но число не подходит', 'Итого по обязательным | Соответствует: 1 | Требуется подтверждение: 1', 'Итог | Соответствие не подтверждено | Соответствие не подтверждено']);
    assert.equal(await evaluate("document.querySelectorAll('[data-equivalent] [name=eqAnswer]')[1].value"), 'meets', 'the saved answer stands beside its line');
    await look('equivalents-1280-ru');
  });

  await check('a version is fixed, approved and carried into a request form; nothing is published by itself', async () => {
    await open(`#/research/${id}`);
    await press('Сформировать отчёт');
    await waitFor("location.hash.endsWith('/v/1')", 'the version');
    await says('На проверке');
    assert.equal(await evaluate("[...document.querySelectorAll('#main button')].some((x) => x.textContent === 'Перенести в заявку')"), false, 'not before the approval');
    await press('Вернуть на доработку');
    await says('Обязательное поле'.slice(0, 5));
    await press('Согласовать');
    await says('Согласован в компании');
    await look('research-version-1280-ru');
    const files = await evaluate("Promise.all([...document.querySelectorAll('#main a[download]')].map((x) => fetch(x.href).then((r) => r.status + ' ' + r.headers.get('content-type'))))");
    if (files.some((x) => !x.startsWith('200'))) console.log(`the server says: ${Buffer.concat(output).toString().slice(-3000)}`);
    assert.deepEqual(files, ['200 application/pdf', '200 application/vnd.openxmlformats-officedocument.wordprocessingml.document', '200 application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '200 text/csv; charset=utf-8']);
    await press('Перенести в заявку');
    await waitFor("document.querySelector('#main [name=carryConfirmed]').getAttribute('aria-invalid') === 'true'", 'the confirmation');
    await evaluate("document.querySelector('#main [name=carryConfirmed]').click(); true");
    await press('Перенести в заявку');
    await waitFor("location.hash === '#/requests/new' && document.querySelector('#main [name=title]')?.value === 'Кабель ВВГнг-LS 3x2,5'", 'the request form');
    assert.deepEqual(await evaluate("['qty', 'unit', 'specs'].map((x) => document.querySelector(`[data-item] [name=${x}]`).value)"), ['600', 'm', 'Сечение жилы: 2,5 мм²']);
    await says('Цены в неё не попали');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM purchase_requests WHERE buyer_company_id = $1', [buyerCompany])).rows[0].n, 0);
    await open('#/requests/new');
    assert.equal(await evaluate("document.querySelector('#main [name=title]').value"), '', 'once only');
  });

  await check('a regulated research has no way into a request', async () => {
    await open('#/research/new');
    for (const [name, value] of [['title', 'Кабель для школы'], ['categoryCode', 'cables'], ['qty', '5'], ['unit', 'm'], ['context', 'state']]) await set(name, value);
    await press('Начать подготовку');
    await press('Сформировать отчёт');
    await waitFor("location.hash.endsWith('/v/1')", 'the version');
    await press('Согласовать');
    await says('Согласован в компании');
    await says('нельзя перенести в заявку');
    assert.equal(await evaluate("[...document.querySelectorAll('#main button')].some((x) => x.textContent === 'Перенести в заявку')"), false);
    await press('К подготовке');
    await waitFor("document.querySelector('#main [name=context]')", 'the form');
    assert.equal(await evaluate("[...document.querySelector('#main [name=context]').options].some((x) => x.value === 'commercial')"), false);
  });

  await check('a supplier has neither the section nor the page', async () => {
    await signIn(supplier);
    await open('#/home');
    assert.equal(await evaluate(`Boolean(document.querySelector('#side a[href="#/research/history"]'))`), false);
    await open(`#/research/${id}`);
    await says('Ваша роль в компании не позволяет');
    await signIn(buyer);
  });

  await check('TAP-146: the official rate is put in by a press with its day and source; the price is to be checked again', async () => {
    await signIn(buyer);
    await open(`#/research/${id}`, { width: 360 });
    await professional();
    const first = "document.querySelector('[data-price]')";
    await evaluate(`(() => { const x = ${first}; x.open = true; x.querySelector('details').open = true; x.querySelector('[name=checked]').checked = true; return true; })()`);
    assert.equal(await evaluate(`${first}.querySelector('[data-official]').hidden`), true, 'tenge needs no rate');
    await set('currency', 'USD');
    await evaluate(`${first}.querySelector('[data-rate-take]').click(), true`);
    await waitFor(`${first}.querySelector('[data-official] [role=status]').textContent.includes('456,13 ₸ за 1 USD')`, 'the rate');
    const [rate, day, source, checked] = await evaluate(`['rate', 'rateDate', 'rateSource'].map((n) => ${first}.querySelector('[name=' + n + ']').value).concat(${first}.querySelector('[name=checked]').checked)`);
    assert.deepEqual([rate, /^\d{4}-\d\d-\d\d$/.test(day), source.includes('nationalbank.kz'), checked], ['456,13', true, true, false]);
    await look('rate-360-ru');
    await set('currency', 'RUB');
    await evaluate(`${first}.querySelector('[data-rate-take]').click(), true`);
    await waitFor(`${first}.querySelector('[data-official] [role=status]').textContent.includes('Внесите курс вручную')`, 'no rate of this currency');
    assert.equal(await evaluate(`${first}.querySelector('[name=rate]').value`), '', 'a rate of another currency does not stay');
  });

  await check('three languages, a phone of 360 px and no WCAG 2.1 A/AA violation', async () => {
    await open('#/new');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.nw-ways a')].map((a) => a.getAttribute('href'))"), ['#/research/new', '#/purchases']);
    for (const [hash, lang, width, name] of [['#/purchases', 'ru', 1280, 'list-1280-ru'], ['#/purchases', 'kk', 360, 'list-360-kk'], ['#/new', 'ru', 1280, 'begin-1280-ru'], ['#/new', 'kk', 360, 'begin-360-kk'], [`#/research/${id}`, 'ru', 360, 'research-360-ru'], [`#/research/${id}`, 'kk', 360, 'research-360-kk'],
      [`#/research/${id}/v/1`, 'kk', 360, 'version-360-kk'], [`#/research/${id}/v/1`, 'en', 768, 'version-768-en'], ['#/research/new', 'en', 1280, 'new-1280-en']]) {
      await open(hash, { lang, width });
      await evaluate("document.querySelectorAll('#main details').forEach((x) => { x.open = true; }); true");
      const raw = await evaluate("(document.getElementById('main').innerText.match(/\\brs[A-Z_]\\w+/g) ?? []).join(' ')");
      assert.equal(raw, '', 'a text without a translation');
      await look(name);
      if (name === 'research-360-ru') {
        // TAP-160: a characteristic takes less than half of a phone screen; the unit stands beside the value.
        const cards = await evaluate("[...document.querySelectorAll('[data-spec]')].map((x) => { const at = (n) => x.querySelector(`[name=${n}]`).getBoundingClientRect(); return [Math.round(x.getBoundingClientRect().height), Math.abs(at('lineValue').top - at('lineUnit').top) < 2, at('lineName').width > 200, at('lineUnit').width > 80]; })");
        if (process.env.RESEARCH_SHOTS) console.log('cards', JSON.stringify(cards));
        assert.ok(cards.length && cards.every(([height, ...rest]) => height < 390 && rest.every(Boolean)), JSON.stringify(cards));
      }
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });
} finally {
  await chrome?.close();
  api.kill();
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await owner.query('DELETE FROM official_rate_days').catch(() => {});
  await owner.end().catch(() => {});
}
console.log(`research in a browser: ${passed} checks passed`);
