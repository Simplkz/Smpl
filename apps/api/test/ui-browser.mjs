// TAP-184: the parts every page is built of (apps/rfq-web/ui.js) and the three layouts, in a real browser (headless Chrome, no extra driver).
// The parts are drawn together on a page of the site, so they have its real styles and policy; the layouts and the menus are opened as people
// with different roles. Synthetic data only; local database only. Starts the built API itself. UI_SHOTS=<folder> also saves pictures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { axeSource, launchChrome } from './chrome.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
assert.ok(ownerUrl && process.env.DATABASE_URL, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, process.env.DATABASE_URL]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_UI_TEST_PORT ?? 3053);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.UI_SHOTS;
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
    for (const width of [320, 360, 390, 430, 768, 1440]) {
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
          u.metrics(u.metric(['Средняя ', u.tip('Средняя', 'по количеству в предложениях')], '1 200', 'за штуку'), u.metric('Количество предложений от проверенных поставщиков', '3', '')),
          u.metricStrip('Показатели закупок', [u.metric('Заявки', '8', null, { plain: true }), u.metric('Предложения, по которым требуется решение покупателя', '4', 'Требуют внимания: 2', { plain: true })], true),
          u.emptyBox('Пока ничего нет', h('a', { class: 'btn', href: '#/login' }, 'Войти')), u.failedBox('Сервер недоступен', () => { window.tried += 1; }), u.skeleton(3),
          h('form', { class: 'panel' }, u.field('Название', u.input('title'), { hint: 'Коротко' }), u.check('Согласен', u.input('yes')), h('div', { class: 'actions' }, u.button('Сохранить'), u.button('Отмена', { class: 'btn btn-secondary' }), u.button('Нельзя', { disabled: true }))),
          h('div', { class: 'panel' }, u.sourceView({ rows: [['Источник', 'Ответ поставщика'], null, ['Получено', '30.12.2026']], note: 'Это слова поставщика', href: '/app/icon.svg', open: 'Открыть оригинал' })),
          u.decisionPanel({ head: 'Решение', total: h('span', null, '1 200'), open: true }, h('p', { class: 'dc-sum' }, '1 200')),
          h('p', null, u.opener('Лист', sheet, { id: 'to-sheet' }), ' ', u.opener('Окно', box, { id: 'to-box', class: 'btn btn-secondary' })), sheet, box,
          u.dataTable(columns, [{ id: 'a', name: 'Поставщик 1', price: 20 }, { id: 'b', name: 'Поставщик 2', price: 10 }], { name: 'Предложения', memory: 'ui-test', more: (x) => h('p', null, 'Подробно ' + x.name) }));
        return true;
      })()`);
      // TAP-196: card values must begin at the same height even with unequal labels and missing notes.
      const geometry = await evaluate(`(() => {
        const pairs = ['.figures > li', '.kpi > li'].map((sel) => [...document.querySelectorAll(sel)].map((card) => {
          const box = card.getBoundingClientRect(), value = card.querySelector('b').getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, value: value.top, fits: value.left >= box.left && value.right <= box.right && value.bottom <= box.bottom };
        }));
        const controls = [...document.querySelectorAll('form[role="search"] input[type="search"], form[role="search"] select, form[role="search"] .actions .btn')].filter((x) => x.getBoundingClientRect().height > 0).map((x) => x.getBoundingClientRect().height);
        return { pairs, controls };
      })()`);
      for (const [index, pair] of geometry.pairs.entries()) {
        assert.equal(pair.length, 2, `two cards at ${width}`);
        assert.ok(pair.every((card) => card.fits), JSON.stringify({ width, pair }));
        if (width < 360 && index === 0) {
          // The figures strip becomes a single column below 360px.
          assert.ok(pair[1].top >= pair[0].bottom, JSON.stringify({ width, pair }));
          continue;
        }
        assert.ok(Math.abs(pair[0].top - pair[1].top) <= 1 && Math.abs(pair[0].bottom - pair[1].bottom) <= 1 && Math.abs(pair[0].value - pair[1].value) <= 1, JSON.stringify({ width, pair }));
      }
      assert.ok(geometry.controls.length && geometry.controls.every((h) => h >= 44), JSON.stringify({ width, controls: geometry.controls }));
      if (width >= 768) assert.ok(Math.max(...geometry.controls) - Math.min(...geometry.controls) <= 1, JSON.stringify({ width, controls: geometry.controls }));
      if (width < 768) {
        // TAP-199: measure real buttons, the input and both kinds of mobile dialog.
        const fits = await evaluate(`(() => {
          const input = document.querySelector('input[name="title"]');
          const buttons = [...input.closest('form').querySelectorAll('.actions > .btn')];
          const inside = (node) => {
            const r = node.getBoundingClientRect();
            return r.left >= 0 && r.right <= innerWidth + 1 && r.height >= 44 && node.scrollWidth <= node.clientWidth + 1;
          };
          const dialogs = ['to-box', 'to-sheet'].map((id) => {
            document.getElementById(id).click();
            const d = document.querySelector('dialog[open]'), r = d.getBoundingClientRect();
            const ok = inside(d) && r.top >= 0 && r.bottom <= innerHeight + 1 && inside(d.querySelector('button'));
            d.close();
            return ok;
          });
          return parseFloat(getComputedStyle(input).fontSize) >= 16 && buttons.length === 3 && buttons.every(inside) && dialogs.every(Boolean);
        })()`);
        assert.ok(fits, 'mobile controls and dialogs fit at ' + width);
      }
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
    assert.deepEqual([await layout(), await menu()], ['buyer', ['home', 'purchases', 'research/smart', 'suppliers', 'research/history', 'goods', 'analytics', 'company']]);
    await evaluate("document.querySelector('.theme-header').click(); true");
    assert.equal(await evaluate("document.documentElement.dataset.theme"), 'dark');
    await tidy('the cabinet of a buyer in dark mode');
    await evaluate("document.querySelector('.side-switch').click(); true");
    await waitFor("document.body.dataset.layout === 'supplier'", 'the other cabinet');
    assert.deepEqual(await menu(), ['home', 'feed', 'offers', 'saved', 'my-goods', 'analytics', 'company']);
    await tidy('the cabinet of a supplier in dark mode');
    await evaluate("document.querySelector('.theme-header').click(); true");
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
    const buyer = ['home', 'purchases', 'research/smart', 'suppliers', 'research/history', 'goods', 'analytics', 'company'], supplier = ['home', 'feed', 'offers', 'saved', 'my-goods', 'analytics', 'company'];
    assert.deepEqual(seen.procurement, ['buyer', buyer, '#/new', supplier, '#/public']);
    // A salesman starts in the cabinet of the supplier; the preparations and the list of suppliers are closed for this role on the server too.
    assert.deepEqual(seen.sales, ['supplier', ['home', 'purchases', 'goods', 'analytics', 'company'], null, supplier, '#/public']);
    assert.deepEqual(seen.viewer, ['buyer', buyer.filter((item) => item !== 'research/smart'), null, supplier, '#/public']);
    const asked = await fetch(`${apiUrl}/v1/companies/${id}/research`, { headers: { Cookie: `smpl_session=${staff.sales.token}` } });
    assert.equal(asked.status, 403, 'the server refuses it by itself');
  });

  await check('on a phone the same sections stand in the bottom bar and in the sheet of the menu', async () => {
    await size(360);
    await enter(boss, '#/home');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#tabbar a')].map((x) => x.getAttribute('href').slice(2))"), ['home', 'purchases', 'new'], 'the open cabinet only');
    await evaluate("document.querySelector('#tabbar [data-more]').click(); true");
    await waitFor("document.getElementById('nav').classList.contains('is-open')", 'the sheet');
    assert.deepEqual(await menu(), ['home', 'purchases', 'research/smart', 'suppliers', 'research/history', 'goods', 'analytics', 'company']);
    assert.equal(await evaluate("document.querySelector('#nav .side-primary details').open"),false);
    await evaluate("document.querySelector('#nav .side-primary summary').click(); true");
    assert.ok(await evaluate(`document.querySelector('#nav a[href="#/research/history"]').getClientRects().length > 0`));
    await tidy('the menu on a phone');
    await shot('menu-360');
  });

  // TAP-185: the way of a new person.
  await check('a guest answers an open request: sign-in, the company in the same frame, then the request itself', async () => {
    const buyer = await person('need'), need = await company(buyer, true, false);
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [need]);
    await owner.query('COMMIT');
    const ask = async (method, path, body) => {
      const response = await fetch(`${apiUrl}/v1/companies/${need}/${path}`, { method, headers: { Origin: origin, Cookie: `smpl_session=${buyer.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const text = await response.text();
      assert.ok(response.ok, text);
      return text ? JSON.parse(text) : null;
    };
    await ask('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' });
    const made = await ask('POST', 'requests', { title: 'Кабель для проверки', categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 5 * 86400_000).toISOString(),
      items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '100', unit: 'm' }] });
    await ask('POST', `requests/${made.id}/publish`, {});
    const no = (await (await fetch(`${apiUrl}/v1/public/requests`)).json()).items.find((r) => r.id === made.id).publicNo;
    for (const width of [360, 1440]) {
      await size(width);
      await enter(null, `#/public/${no}`);
      await waitFor("document.querySelector('.pr-answer .btn')", 'the request');
      assert.equal(await evaluate("document.querySelector('.pr-answer .btn').getAttribute('href')"), `#/feed/${made.id}`);
      assert.equal(await evaluate("document.querySelector('.pr-answer .btn').getBoundingClientRect().bottom < innerHeight"), true, 'the answer is on the first screen');
      await tidy(`an open request at ${width}`);
      await shot(`request-${width}`);
    }
    await evaluate("document.querySelector('.pr-answer .btn').click(); true");
    await waitFor("location.hash === '#/login'", 'the sign-in');
    // A person without a company: the page asked for waits until the company is there.
    const fresh = await person('fresh');
    await enter(fresh, `#/feed/${made.id}`);
    await waitFor("location.hash === '#/company/new' && document.body.classList.contains('is-login')", 'the company');
    assert.deepEqual(await evaluate("['isBuyer', 'isSupplier'].map((x) => document.querySelector('#main input[name=' + x + ']').checked)"), [false, true], 'whoever came to answer is a supplier');
    assert.ok(await evaluate("Boolean(document.querySelector('.is-login .acc-toggle')?.getClientRects().length)"), 'the person can leave');
    for (const width of [360, 1440]) { await size(width); await tidy(`the company of a new person at ${width}`); await shot(`company-${width}`); }
    await evaluate("(() => { const f = document.querySelector('#main form'); f.legalName.value = 'Пример поставщика'; for (const n of ['authority', 'rules']) f.elements[n].checked = true; f.requestSubmit(); return true; })()");
    await waitFor(`location.hash === '#/feed/${made.id}'`, 'the request that was asked for');
    // The first steps lead on and can be put away.
    await open('/app/?lang=ru#/home');
    await waitFor("document.querySelector('.start-steps .btn')", 'the first steps');
    await tidy('the first steps');
    await shot('steps-1440');
    await evaluate("[...document.querySelectorAll('.start-steps button')].at(-1).click(); true");
    assert.equal(await evaluate("Boolean(document.querySelector('.start-steps'))"), false);
    await open('/app/?lang=ru#/home');
    await waitFor("document.querySelector('#main #todo-h')", 'the page again');
    assert.equal(await evaluate("Boolean(document.querySelector('.start-steps'))"), false, 'they stay away');
  });

  await check('the front page: its example counts again for every aim; help and an empty search lead further', async () => {
    const files = join(import.meta.dirname, '..', '..', 'landing'), types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml', woff2: 'font/woff2' };
    const front = createServer((q, r) => {
      const path = new URL(q.url, 'http://x').pathname, name = path === '/' ? 'index.html' : /^\/(guides|pricing)$/.test(path) ? path.slice(1) + '.html' : path.slice(1);
      if (!/^(fonts\/)?[a-z0-9-]+\.(html|css|js|svg|woff2)$/.test(name)) return r.writeHead(404).end();
      r.writeHead(200, { 'Content-Type': types[name.split('.').pop()] }).end(readFileSync(join(files, name)));
    });
    await new Promise((ready) => front.listen(0, '127.0.0.1', ready));
    try {
      for (const [width, code] of [[320, 'ru'], [360, 'kk'], [390, 'en'], [430, 'ru'], [768, 'en'], [1440, 'ru']]) {
        await size(width);
        await send('Page.navigate', { url: `http://127.0.0.1:${front.address().port}/?lang=${code}` });
        await waitFor(`document.documentElement.lang === '${code}' && document.querySelector('[data-desk-turn]')?.hidden === false`, 'the example');
        const now = () => evaluate("[document.querySelector('[data-desk-sum]').textContent, document.querySelector('.is-best').getAttribute('data-days')].join()");
        const seen = [await now()];
        for (let i = 0; i < 2; i++) { await evaluate("document.querySelector('[data-desk-turn]').click(); true"); seen.push(await now()); }
        assert.deepEqual(seen, ['283 200 ₸,5', '292 800 ₸,3', '283 200 ₸,5'], code);
        if (width < 480) {
          const aligned = await evaluate(`(() => {
            const [a, b] = [...document.querySelectorAll('.hero .cta-row .btn')].map((n) => n.getBoundingClientRect());
            return a.height >= 48 && b.height >= 48 && a.left === b.left && a.right === b.right && b.top >= a.bottom + 8;
          })()`);
          assert.ok(aligned, 'aligned phone actions: ' + code + ' ' + width);
        }
        await tidy(`the front page at ${width}`);
        await evaluate(width < 1100 ? "document.querySelector('.menu-toggle').click(); document.querySelector('.site-nav .theme-menu').click(); true" : "document.querySelector('.theme-header').click(); true");
        assert.deepEqual(await evaluate("[document.documentElement.dataset.theme, localStorage.getItem('klick-theme'), document.querySelectorAll('.logo-mark:not(:has(.santa-hat))').length]"), ['dark', 'dark', 2]);
        if (width < 1100) await evaluate("document.querySelector('.menu-toggle').click(); true");
        await tidy(`the dark front page at ${width}`);
        await evaluate(width < 1100 ? "document.querySelector('.menu-toggle').click(); document.querySelector('.site-nav .theme-menu').click(); document.querySelector('.menu-toggle').click(); true" : "document.querySelector('.theme-header').click(); true");
      }
    } finally { front.close(); front.closeAllConnections(); }
    await size(1440);
    await enter(null, '#/public?city=zzz');
    await waitFor("document.querySelector('.feed-none a.btn')", 'an empty list says what to do');
    await enter(null, '#/help');
    assert.ok(await evaluate("document.querySelectorAll('.help-cards').length >= 3"));
    await tidy('help');
    await enter(null, '#/reset');
    await tidy('the new password');
    for (const at of ['login', 'signup', 'reset']) {
      await size(768);
      await enter(null, '#/' + at);
      await tidy(`${at} on a tablet`);
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.login-promo')).backgroundColor"), 'rgb(18, 48, 45)', 'one look from a tablet on');
    }
  });

  await check('TAP-186: a tab opened before an update of the site loads it again by itself, and only once', async () => {
    let broken = 1, asked = 0;
    const between = createServer(async (request, response) => {
      if (/\/agreements\.js$/.test(request.url)) { asked += 1; if (broken-- > 0) return response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }).end("import { nameOfAnotherVersion } from './app.js';"); }
      const answer = await fetch(apiUrl + request.url, { headers: { Accept: request.headers.accept ?? '*/*' } });
      response.writeHead(answer.status, { 'Content-Type': answer.headers.get('content-type') ?? 'text/plain', 'Cache-Control': 'no-store' }).end(Buffer.from(await answer.arrayBuffer()));
    });
    await new Promise((done) => between.listen(0, '127.0.0.1', done));
    try {
      const at = `http://localhost:${between.address().port}/app/#`;
      await send('Page.navigate', { url: at + '/public' });
      await waitFor("document.querySelector('.feed-tiles, .feed-none')", 'the open requests');
      await evaluate("location.hash = '#/privacy-request'");
      await waitFor("document.querySelector('#main form textarea')", 'the page opens after the site has loaded again');
      assert.ok(asked >= 2, `asked ${asked} times`);
      broken = Infinity; asked = 0;
      await send('Page.navigate', { url: 'about:blank' });
      await send('Page.navigate', { url: at + '/public' });
      await waitFor("document.querySelector('.feed-tiles, .feed-none')", 'the open requests again');
      await evaluate("location.hash = '#/privacy-request'");
      await waitFor("document.querySelector('#main button')?.textContent && !document.querySelector('#main form textarea') && location.hash === '#/privacy-request'", 'a file that never fits is explained');
      await delay(700);
      assert.ok(asked <= 3, `no endless loading: ${asked}`);
    } finally { between.close(); between.closeAllConnections(); }
  });

  console.log(`ui-browser: ${passed} checks passed`);
} finally {
  await chrome?.close?.();
  await owner.query('UPDATE research_settings SET enabled = false; UPDATE invite_settings SET enabled = false').catch(() => {}); // the next suite may share the database
  await stopApi();
  await owner.end();
}
