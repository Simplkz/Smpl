// TAP-184: the parts every page is built of (apps/rfq-web/ui.js) and the three layouts, in a real browser (headless Chrome, no extra driver).
// The parts are drawn together on a page of the site, so they have its real styles and policy; the layouts and the menus are opened as people
// with different roles. Synthetic data only; local database only. Starts the built API itself. UI_SHOTS=<folder> also saves pictures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { launchChrome } from './chrome.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
assert.ok(ownerUrl && process.env.DATABASE_URL, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, process.env.DATABASE_URL]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_UI_TEST_PORT ?? 3053);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.UI_SHOTS;
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }

const output = [];
let api;
async function startApi() {
  api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, RFQ_WEB_DEV: '', NOTIFY_WORKER: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
  api.stdout.on('data', (chunk) => output.push(chunk));
  api.stderr.on('data', (chunk) => output.push(chunk));
  const deadline = Date.now() + 15000;
  while (!(await fetch(apiUrl + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
}
async function stopApi() {
  if (!api || api.exitCode !== null || api.signalCode !== null) return;
  const gone = new Promise((done) => api.once('exit', done));
  api.kill();
  await gone;
}

let chrome;
await owner.connect();
try {
  await startApi();
  await owner.query('UPDATE research_settings SET enabled = true');
  await owner.query('UPDATE invite_settings SET enabled = true');
  chrome = await launchChrome();
  const { send } = chrome;
  await send('Page.enable');
  await send('Network.enable');
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression, what, ms = 10000) => {
    const until = Date.now() + ms;
    while (!(await evaluate(expression).catch(() => false))) { if (Date.now() > until) assert.fail(`${what}: ${await evaluate('document.body.innerText.slice(0, 900)')}`); await delay(80); }
  };
  const size = (width, height = 800) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
  const open = async (url) => { await send('Page.navigate', { url: 'about:blank' }); await send('Page.navigate', { url: origin + url }); };
  const lang = (code) => evaluate(`localStorage.setItem('klick-lang', '${code}')`);
  const tidy = async (what) => {
    await evaluate(axeSource + ';0');
    const bad = await evaluate(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then((r) => r.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target).join(' ')))`);
    assert.deepEqual(bad, [], what);
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), what + ': nothing sticks out');
  };
  const shot = async (name) => {
    if (!shots) return;
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    writeFileSync(join(shots, name + '.png'), Buffer.from(data, 'base64'));
  };
  const person = async (label) => {
    const token = randomBytes(32).toString('base64url');
    const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`ui-${label}-${randomUUID().slice(0, 8)}@example.test`]);
    await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
    return { id, token };
  };
  const company = async (who, isBuyer, isSupplier) => {
    const made = await fetch(apiUrl + '/v1/companies', { method: 'POST', headers: { Origin: origin, Cookie: `smpl_session=${who.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ legalName: 'Пример для проверки', businessType: 'TOO', isBuyer, isSupplier, cityCode: 'aktobe' }) });
    assert.equal(made.status, 201);
    return (await made.json()).id;
  };
  const enter = async (who, hash) => {
    await send('Network.clearBrowserCookies');
    if (who) await send('Network.setCookie', { name: 'smpl_session', value: who.token, url: origin, httpOnly: true, sameSite: 'Strict' });
    await open('/app/?lang=ru#/public'); await evaluate("localStorage.removeItem('klick-side'); localStorage.removeItem('klick-company'); true").catch(() => {});
    await open(`/app/?lang=ru${hash}`);
    await waitFor("document.querySelector('#main h1') && !document.body.classList.contains('is-starting')", hash);
  };
  const menu = () => evaluate("[...document.querySelectorAll('#nav > ul a')].map((x) => x.getAttribute('href').slice(2))");
  const layout = () => evaluate('document.body.dataset.layout');

  await check('every part is drawn, passes the accessibility rules and fits a phone, a tablet and a wide screen', async () => {
    await enter(null, '#/public');
    for (const width of [360, 768, 1440]) {
      await size(width);
      await evaluate(`(async () => {
        const u = await import(performance.getEntriesByType('resource').find((x) => /\\/ui\\.js$/.test(x.name)).name), { h } = u, root = document.getElementById('main');
        window.tried = 0;
        const sheet = u.modal({ head: 'Боковой лист', side: true }, h('p', null, 'Текст'), u.button('Закрыть', { onclick: (e) => e.target.closest('dialog').close() }));
        const box = u.modal({ head: 'Окно' }, u.button('Закрыть окно', { onclick: (e) => e.target.closest('dialog').close() }));
        const columns = [['name', 'Поставщик', true], ['price', 'Цена', false]].map(([key, title, fixed]) => ({ key, title, fixed, width: 160, num: !fixed, node: (x) => x[key], text: (x) => String(x[key]), sort: (x) => x[key] }));
        const filter = u.foldFilter(h('form', { class: 'panel', role: 'search', 'aria-label': 'Фильтр' }, u.searchField('Поиск', 'q', ''), h('div', { class: 'grid2' }, u.field('Раздел', u.select('part', [['', 'Все'], ['a', 'Кабель']], ''))), h('div', { class: 'actions' }, u.button('Показать'))), 0);
        root.replaceChildren(h('h1', null, 'Части интерфейса'), h('nav', { 'aria-label': 'Где вы' }, u.breadcrumbs({ name: 'Закупки', href: '#/public' }, 'Кабель')),
          u.tabBar('Разделы', [{ href: '#/public', text: 'Все', n: 4, current: 'true' }, { href: '#/login', text: 'Мои', n: 1 }]), filter,
          h('p', null, ['', 'ok', 'warn', 'err', 'brand'].map((x) => [u.badge(x, x || 'без цвета'), ' ']), ['ok', 'ask', 'no', 'none'].map((x) => [u.fitMark(x, x), ' '])),
          u.noteBox('', 'Сообщение'), u.noteBox('ok', 'Готово'), u.noteBox('warn', 'Проверьте'), u.noteBox('err', 'Ошибка'),
          u.metrics(u.metric(['Средняя ', u.tip('Средняя', 'по количеству в предложениях')], '1 200', 'за штуку'), u.metric('Ответов', '3', '')),
          u.emptyBox('Пока ничего нет', h('a', { class: 'btn', href: '#/login' }, 'Войти')), u.failedBox('Сервер недоступен', () => { window.tried += 1; }), u.skeleton(3),
          h('form', { class: 'panel' }, u.field('Название', u.input('title'), { hint: 'Коротко' }), u.check('Согласен', u.input('yes')), h('div', { class: 'actions' }, u.button('Сохранить'), u.button('Отмена', { class: 'btn btn-secondary' }), u.button('Нельзя', { disabled: true }))),
          h('div', { class: 'panel' }, u.sourceView({ rows: [['Источник', 'Ответ поставщика'], null, ['Получено', '30.12.2026']], note: 'Это слова поставщика', href: '/app/icon.svg', open: 'Открыть оригинал' })),
          u.decisionPanel({ head: 'Решение', total: h('span', null, '1 200'), open: true }, h('p', { class: 'dc-sum' }, '1 200')),
          h('p', null, u.opener('Лист', sheet, { id: 'to-sheet' }), ' ', u.opener('Окно', box, { id: 'to-box', class: 'btn btn-secondary' })), sheet, box,
          u.dataTable(columns, [{ id: 'a', name: 'Поставщик 1', price: 20 }, { id: 'b', name: 'Поставщик 2', price: 10 }], { name: 'Предложения', memory: 'ui-test', more: (x) => h('p', null, 'Подробно ' + x.name) }));
        return true;
      })()`);
      await tidy(`the parts at ${width}`);
      await shot(`parts-${width}`);
    }
  });

  await check('a window and a sheet keep the focus and give it back; an explanation opens by a key; a failed part can be tried again', async () => {
    for (const id of ['to-box', 'to-sheet']) {
      await evaluate(`document.getElementById('${id}').focus(); document.getElementById('${id}').click(); true`);
      assert.equal(await evaluate("document.querySelector('dialog[open]').contains(document.activeElement)"), true, id);
      await tidy(id);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await waitFor("!document.querySelector('dialog[open]')", 'closed by Escape');
      assert.equal(await evaluate('document.activeElement.id'), id);
    }
    assert.deepEqual(await evaluate("(() => { const s = document.querySelector('.tip-sign'), said = () => s.nextSibling.textContent; const a = said(); s.click(); const b = said(); s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return [a, b, said(), s.getAttribute('aria-expanded')]; })()"), ['', 'по количеству в предложениях', '', 'false']);
    assert.equal(await evaluate("[...document.querySelectorAll('.failed button')][0].click(); window.tried"), 1);
    assert.deepEqual(await evaluate("(() => { document.querySelector('[data-sort=price]').click(); return [...document.querySelectorAll('.dt tbody tr[data-row]')].map((x) => x.dataset.row); })()"), ['b', 'a'], 'the table sorts');
  });

  const boss = await person('owner'), id = await company(boss, true, true);
  const staff = {};
  for (const role of ['procurement', 'sales', 'viewer']) {
    staff[role] = await person(role);
    await owner.query('INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, $3)', [id, staff[role].id, role]);
    await owner.query("INSERT INTO service_roles (company_id, user_id, service, role) VALUES ($1, $2, 'rfq', $3)", [id, staff[role].id, role]);
  }
  await check('three layouts: the site for a guest, the cabinet of a buyer and the cabinet of a supplier', async () => {
    await size(1440);
    await enter(null, '#/public');
    assert.deepEqual([await layout(), await evaluate("document.getElementById('side').hidden")], ['public', true]);
    await enter(boss, '#/home');
    assert.deepEqual([await layout(), await menu()], ['buyer', ['home', 'purchases', 'suppliers', 'research/history', 'research/list', 'analytics', 'company']]);
    await evaluate("document.querySelector('.side-switch').click(); true");
    await waitFor("document.body.dataset.layout === 'supplier'", 'the other cabinet');
    assert.deepEqual(await menu(), ['home', 'feed', 'offers', 'saved', 'analytics', 'company']);
    await tidy('the cabinet of a supplier');
    // A page of the other cabinet opens it with its own menu.
    await open('/app/#/purchases');
    await waitFor("document.body.dataset.layout === 'buyer' && document.querySelector('#nav [aria-current]')", 'back to the buyer');
  });

  await check('the menu follows the rights of the person: what the server refuses is not offered', async () => {
    const seen = {};
    for (const role of ['procurement', 'sales', 'viewer']) {
      await enter(staff[role], '#/home');
      seen[role] = [await layout()];
      for (const side of ['buyer', 'supplier']) {
        if (await layout() !== side) { await evaluate("document.querySelector('.side-switch').click(); true"); await waitFor(`document.body.dataset.layout === '${side}'`, side); }
        seen[role].push(await menu(), await evaluate("document.getElementById('top-create').hidden ? null : document.getElementById('top-create').getAttribute('href')"));
      }
    }
    const buyer = ['home', 'purchases', 'suppliers', 'research/history', 'research/list', 'analytics', 'company'], supplier = ['home', 'feed', 'offers', 'saved', 'analytics', 'company'];
    assert.deepEqual(seen.procurement, ['buyer', buyer, '#/new', supplier, '#/public']);
    // A salesman starts in the cabinet of the supplier; the preparations and the list of suppliers are closed for this role on the server too.
    assert.deepEqual(seen.sales, ['supplier', ['home', 'purchases', 'analytics', 'company'], null, supplier, '#/public']);
    assert.deepEqual(seen.viewer, ['buyer', buyer, null, supplier, '#/public']);
    const asked = await fetch(`${apiUrl}/v1/companies/${id}/research`, { headers: { Cookie: `smpl_session=${staff.sales.token}` } });
    assert.equal(asked.status, 403, 'the server refuses it by itself');
  });

  await check('on a phone the same sections stand in the bottom bar and in the sheet of the menu', async () => {
    await size(360);
    await enter(boss, '#/home');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#tabbar a')].map((x) => x.getAttribute('href').slice(2))"), ['home', 'purchases', 'new'], 'the open cabinet only');
    await evaluate("document.querySelector('#tabbar [data-more]').click(); true");
    await waitFor("document.getElementById('nav').classList.contains('is-open')", 'the sheet');
    assert.equal((await menu()).length, 7);
    await tidy('the menu on a phone');
    await shot('menu-360');
  });

  console.log(`ui-browser: ${passed} checks passed`);
} finally {
  await chrome?.close?.();
  await stopApi();
  await owner.end();
}
