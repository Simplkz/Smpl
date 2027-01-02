// The interface apps/rfq-web in a real browser (headless Chrome over the DevTools protocol, no extra driver):
// - the drop-down catalog: open, groups and sections, arrows, search, a link, Escape, a narrow screen;
// - the request search and the language in the header; two display themes;
// - one sending per form: a double click on "save draft" makes one request;
// - the comparison as a CSV file: separators, decimal comma, no supplier names, a formula cell neutralised;
// - accessibility: axe-core (WCAG 2.1 A and AA rules) on the main pages for a guest, a buyer, a supplier and a moderator,
//   in Russian, Kazakh and English. Any violation fails the test.
// Synthetic data only; local database only. Starts the built API itself. Needs MIGRATION_DATABASE_URL (owner role),
// DATABASE_URL (smpl_app) and Chrome or Edge (CHROME_PATH, or a usual install path).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { axeSource, launchChrome } from './chrome.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
assert.ok(ownerUrl && process.env.DATABASE_URL, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, process.env.DATABASE_URL]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_RFQ_BROWSER_TEST_PORT ?? 3024);
// The test talks to the API on 127.0.0.1; the page opens as localhost, because WebAuthn (passkeys) refuses an IP address
// as the site. The API knows the page origin (APP_ORIGIN), so cookies, Origin checks and passkeys all use it.
const apiUrl = `http://127.0.0.1:${port}`;
const origin = `http://localhost:${port}`;
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
let passed = 0;
async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}

// ---------- Synthetic data ----------
const owner = new pg.Client({ connectionString: ownerUrl });
async function user(label, moderator = false) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest();
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`web-${label}-${runId}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
  if (moderator) {
    await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [id]);
    await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [id]);
    await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [hash, id]);
  }
  return { id, token, cookie: `smpl_session=${token}` };
}
async function call(who, method, path, body) {
  if (body === undefined && method !== 'GET') body = {};
  const response = await fetch(apiUrl + path, {
    method,
    headers: { Origin: origin, Cookie: who.cookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
async function company(who, name, extra = {}) {
  const created = await call(who, 'POST', '/v1/companies', { legalName: `${name} ${runId}`, businessType: 'TOO', ...extra });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const contact = await call(who, 'PUT', `/v1/companies/${created.body.id}/contact`,
    { personName: `Контакт ${name}`, phone: '+77010000000', email: `contact-${runId}@example.test` });
  assert.equal(contact.status, 200, JSON.stringify(contact.body));
  return created.body.id;
}
const day = 86400_000;
const aktobeDate = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);

// ---------- The run ----------
const output = [];
const mailFolder = await mkdtemp(join(tmpdir(), 'klick-web-mail-'));
const smsFolder = await mkdtemp(join(tmpdir(), 'klick-web-sms-'));
const consentVersion = `web-${runId}`;
const api = spawn(process.execPath, ['dist/main.js'], {
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, RFQ_WEB_DEV: '', NOTIFY_WORKER: 'off', AUTH_SMTP_URL: '', AUTH_MAIL_DIRECTORY: mailFolder, SMS_DIRECTORY: smsFolder },
  stdio: ['ignore', 'pipe', 'pipe'],
});
api.stdout.on('data', (chunk) => output.push(chunk));
api.stderr.on('data', (chunk) => output.push(chunk));
let chrome;
let ownerConnected = false;
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(apiUrl + '/health/ready').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }
  await owner.connect();
  ownerConnected = true;
  const buyer = await user('buyer');
  const supplier = await user('supplier');
  const moderator = await user('moderator', true);
  const buyerCompany = await company(buyer, 'Склад покупатель');
  const approve = async (id) => {
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [id]);
    await owner.query('COMMIT');
  };
  await approve(buyerCompany);
  const supplierCompany = await company(supplier, 'Кабель поставщик', { isBuyer: false, isSupplier: true });
  assert.equal((await call(supplier, 'PUT', `/v1/companies/${supplierCompany}/supplier-profile`, { categories: ['cables'] })).status, 200);
  const requests = `/v1/companies/${buyerCompany}/requests`;
  const request = (await call(buyer, 'POST', requests, {
    title: `Кабель для склада ${runId}`, categoryCode: 'cables', description: 'Нужна доставка на склад', neededBy: aktobeDate(14),
    offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
    items: [{ name: 'Кабель ВВГнг-LS 3x2,5', qty: '300', unit: 'm' }, { name: 'Автомат 16 А', qty: '10', unit: 'pcs' }],
  })).body;
  assert.equal((await call(buyer, 'POST', `${requests}/${request.id}/publish`)).body.status, 'open');
  const offer = await call(supplier, 'PUT', `/v1/companies/${supplierCompany}/feed/${request.id}/offer`, {
    deliveryMode: 'delivery', deliveryCostMinor: '1500050', leadDays: 3, vatIncluded: true,
    validUntil: new Date(Date.now() + 10 * day).toISOString(), comment: '=СУММ(A1) без формул',
    items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '125050', qty: '300' },
      { lineNo: 2, availability: 'in_stock', unitPriceMinor: '50000', analog: true, analogNote: '+ аналог другой марки' }],
  });
  assert.equal(offer.status, 200, JSON.stringify(offer.body));

  chrome = await launchChrome();
  const { send } = chrome;
  await send('Page.enable');
  await send('Network.enable');
  await send('Page.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  // The page keeps its strict policy; only the test's own scripts (axe) are let in.
  await send('Page.setBypassCSP', { enabled: true });
  const evaluate = async (expression, channel = send) => {
    const result = await channel('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression, what, ms = 10000, channel = send) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (await evaluate(expression, channel).catch(() => false)) return;
      await delay(100);
    }
    assert.fail(`timed out: ${what}`);
  };
  const signIn = async (who) => {
    await send('Network.clearBrowserCookies');
    if (who) await send('Network.setCookie', { name: 'smpl_session', value: who.token, url: origin, httpOnly: true, sameSite: 'Strict' });
  };
  const open = async (hash, { lang = 'ru', width = 1280, channel = send } = {}) => {
    await channel('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
    await channel('Page.navigate', { url: `${origin}/app/` });
    await waitFor("document.readyState === 'complete'", 'load', 10000, channel);
    await evaluate(`localStorage.setItem('klick-lang', ${JSON.stringify(lang)}); true`, channel);
    // A hash alone would stay in the same document, which keeps the language it picked at load: load the page anew.
    await channel('Page.navigate', { url: 'about:blank' });
    await waitFor("location.href === 'about:blank'", 'blank page', 10000, channel);
    await channel('Page.navigate', { url: `${origin}/app/${hash}` });
    await waitFor(`document.documentElement.lang === ${JSON.stringify(lang)}`, `language ${lang}`, 10000, channel);
    await waitFor("document.readyState === 'complete' && document.querySelector('#main h1') && !document.querySelector('[aria-busy=\"true\"]')", `page ${hash}`, 10000, channel);
    await delay(300);
  };


  await check('TAP-198: visible notification Open links navigate on desktop and phone, mark read, and work with Enter', async () => {
    const box = '/v1/rfq/notifications';
    for (const [who, kind, href, lang, width, label] of [
      [buyer, 'offer_received', `#/requests/${request.id}`, 'ru', 1280, 'Открыть'],
      [supplier, 'request_matched', `#/feed/${request.id}`, 'kk', 360, 'Ашу'],
    ]) {
      const list = async () => (await call(who, 'GET', box)).body.items;
      const notice = (await list()).find((n) => n.kind === kind && n.requestId === request.id);
      assert.ok(notice && !notice.readAt, kind + ' is unread');
      const selector = `.notice-row .notice-open[href="${href}"]`;
      const find = `document.querySelector(${JSON.stringify(selector)})`;
      await signIn(who);
      await open('#/notifications', { lang, width });
      await waitFor(find, kind + ' Open action');
      const hit = await evaluate(`(() => {
        const a = ${find}; a.scrollIntoView({ block: 'center' });
        const r = a.getBoundingClientRect(), x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
        return { tag: a.tagName, text: a.textContent, label: a.getAttribute('aria-label'), titleHref: a.closest('li').querySelector('h2 a').getAttribute('href'),
          x, y, hit: document.elementFromPoint(x, y) === a, fits: document.documentElement.scrollWidth <= innerWidth };
      })()`);
      assert.equal(hit.tag, 'A');
      assert.equal(hit.text, label);
      assert.ok(hit.label.startsWith(label + ': '), 'accessible name identifies the notice');
      assert.equal(hit.titleHref, href);
      assert.ok(hit.hit && hit.fits, 'the visible action is clickable and fits');
      if (width < 600) {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: hit.x, y: hit.y }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hit.x, y: hit.y, button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hit.x, y: hit.y, button: 'left', clickCount: 1 });
      }
      const target = `location.hash === ${JSON.stringify(href)} && !document.querySelector('.notice-row') && document.querySelector('#main h1') && document.getElementById('main').textContent.includes(${JSON.stringify(request.title)})`;
      await waitFor(target, kind + ' request opens');
      assert.ok((await list()).find((n) => n.id === notice.id).readAt, kind + ' was marked read');
      await open('#/notifications', { lang, width });
      assert.equal(await evaluate(`(() => { const a = ${find}; a.focus(); return document.activeElement === a; })()`), true);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await waitFor(target, kind + ' opens via Enter');
    }
  });

  await check('TAP-201: My offers opens the right request from the visible action', async () => {
    await signIn(supplier);
    const href = `#/feed/${request.id}`;
    for (const [width, lang, label] of [[360, 'ru', 'Открыть'], [1280, 'kk', 'Ашу']]) {
      await open('#/offers', { width, lang });
      const selector = `#main .row-act a.btn[href="${href}"]`;
      await waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 'My offers action');
      const hit = await evaluate(`(() => {
        const a = document.querySelector(${JSON.stringify(selector)});
        a.scrollIntoView({ block: 'center' });
        const rect = a.getBoundingClientRect(), x = Math.round(rect.left + rect.width / 2), y = Math.round(rect.top + rect.height / 2);
        return { x, y, label: a.firstChild.textContent, clickable: a.contains(document.elementFromPoint(x, y)),
          title: a.closest('li').querySelector('h2 a').getAttribute('href') };
      })()`);
      assert.equal(hit.label, label);
      assert.equal(hit.title, href);
      assert.ok(hit.clickable);
      const { x, y } = hit;
      if (width < 600) {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
      await waitFor(`location.hash === ${JSON.stringify(href)} && !document.querySelector('#main .row-act') && document.getElementById('main').textContent.includes(${JSON.stringify(request.title)})`, 'supplier request opens');
    }
  });

  await check('the drop-down catalog: groups, sections, arrows, search, a link, Escape and a narrow screen', async () => {
    await signIn(null);
    await open('#/public');
    assert.equal(await evaluate("document.getElementById('catalog-toggle').getAttribute('aria-expanded')"), 'false');
    assert.equal(await evaluate("document.getElementById('catalog').hidden"), true);
    await evaluate("document.getElementById('catalog-toggle').click(); true");
    await waitFor("document.querySelectorAll('#catalog .catalog-group').length > 3", 'catalog groups');
    assert.equal(await evaluate("document.getElementById('catalog-toggle').getAttribute('aria-expanded')"), 'true');
    const groups = await evaluate("[...document.querySelectorAll('#catalog .catalog-group')].map((b) => b.dataset.code)");
    assert.ok(groups.length >= 4, 'groups are listed');
    // Arrows move through the groups and show the sections of the focused one.
    await evaluate("document.querySelector('#catalog .catalog-group').focus(); true");
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 });
    assert.equal(await evaluate('document.activeElement.dataset.code'), groups[1]);
    await waitFor(`document.querySelector('#catalog .catalog-group[data-code="${groups[1]}"]').getAttribute('aria-current') === 'true'`, 'group follows the arrow');
    assert.ok(await evaluate("document.querySelectorAll('#catalog-leaves .catalog-leaf-list a').length > 0"), 'sections of the group');
    // Escape closes the catalog and gives the focus back to its button.
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    assert.equal(await evaluate("document.getElementById('catalog').hidden"), true);
    assert.equal(await evaluate('document.activeElement.id'), 'catalog-toggle');
    // Search in the chosen language, then a section link opens the public feed of that section and closes the catalog.
    await evaluate("document.getElementById('catalog-toggle').click(); true");
    await waitFor("document.activeElement?.id === 'catalog-search'", 'catalog search');
    await evaluate("(() => { const s = document.getElementById('catalog-search'); s.value = 'кабел'; s.dispatchEvent(new Event('input')); return true; })()");
    await waitFor("document.querySelectorAll('#catalog .catalog-found a').length > 0", 'search results');
    const href = await evaluate("document.querySelector('#catalog .catalog-found a').getAttribute('href')");
    assert.match(href, /^#\/public\?category=[a-z_-]+$/);
    await evaluate("document.querySelector('#catalog .catalog-found a').click(); true");
    await waitFor(`location.hash === ${JSON.stringify(href)} && document.getElementById('catalog').hidden`, 'link opens the feed');
    // The feed takes the focus to its title when it is drawn: the next opening waits for that.
    await waitFor("document.activeElement?.tagName === 'H1'", 'the feed is drawn');
    // Nothing is found: a plain message and a way to the whole feed.
    await evaluate("document.getElementById('catalog-toggle').click(); true");
    await waitFor("document.activeElement?.id === 'catalog-search'", 'catalog search again');
    await evaluate("(() => { const s = document.getElementById('catalog-search'); s.value = 'zzzqqq'; s.dispatchEvent(new Event('input')); return true; })()");
    await waitFor("document.querySelector('#catalog .catalog-body a[href=\"#/public\"]')", 'nothing found');
    // A narrow screen: groups first, a group opens its sections, "back" returns to the groups; nothing scrolls sideways.
    await open('#/public', { width: 375 });
    await evaluate("document.getElementById('catalog-toggle').click(); true");
    await waitFor("document.querySelectorAll('#catalog .catalog-group').length > 3", 'narrow catalog');
    assert.equal(await evaluate("document.querySelector('#catalog .catalog-body').dataset.step"), 'groups');
    await evaluate("document.querySelectorAll('#catalog .catalog-group')[2].click(); true");
    await waitFor("document.querySelector('#catalog .catalog-body').dataset.step === 'leaves'", 'sections step');
    await evaluate("document.querySelector('#catalog .catalog-back').click(); true");
    await waitFor("document.querySelector('#catalog .catalog-body').dataset.step === 'groups'", 'back to groups');
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'no sideways scroll at 375 px');
  });

  await check('TAP-098: a page left while it loads does not cover the sign-in; the first page comes without the header of another', async () => {
    await signIn(null);
    await open('#/reset');
    await evaluate("(() => { const real = window.fetch; window.fetch = async (path, ...rest) => { const answer = await real(path, ...rest); if (String(path).startsWith('/v1/public/requests')) { await new Promise((r) => setTimeout(r, 700)); window.lateFeed = true; } return answer; }; location.hash = '#/public'; return true; })()");
    await delay(300);
    await evaluate("document.querySelector('.top-links a[href=\"#/purchases\"]').click(); true");
    await waitFor("location.hash === '#/login' && document.body.classList.contains('is-login')", 'the sign-in');
    await waitFor('window.lateFeed === true', 'the late answer of the feed');
    await delay(300);
    assert.equal(await evaluate("document.querySelector('#main h1').textContent"), 'Войдите в Klick');
    assert.equal(await evaluate("document.body.classList.contains('is-login')"), true);
    const page = await (await fetch(`${origin}/app/`)).text();
    assert.match(page, /<body [^>]*class="is-starting">/, 'the page starts with the logo alone');
    assert.equal(await evaluate("document.body.classList.contains('is-starting')"), false);
    for (const name of ['language', 'texts(?:ru|en)', 'early', 'plans', 'service', 'cabinet', 'legal']) assert.match(page, new RegExp(`<link rel="modulepreload" href="/app/v/[0-9a-f]{12}/${name}\\.js">`), name);
  });

  await check('TAP-103: a slow page says it is loading at once; nothing is asked for twice while the site opens', async () => {
    await signIn(buyer);
    await open('#/home');
    const asked = await evaluate("performance.getEntriesByType('resource').map((x) => new URL(x.name)).filter((x) => x.pathname.startsWith('/v1/')).map((x) => x.pathname + x.search)");
    assert.deepEqual(asked.filter((path, i) => asked.indexOf(path) !== i), [], 'asked for twice');
    assert.ok(!asked.some((path) => path.endsWith('/plan')) , 'whether there are plans comes with the companies');
    await evaluate("(() => { const real = window.fetch; window.fetch = async (path, ...rest) => { const answer = await real(path, ...rest); if (String(path).endsWith('/requests')) await new Promise((r) => setTimeout(r, 900)); return answer; }; location.hash = '#/requests'; return true; })()");
    await waitFor("!document.getElementById('waiting').hidden && document.getElementById('main').getAttribute('aria-busy') === 'true'", 'the loading note');
    assert.ok((await evaluate("document.getElementById('waiting').textContent")).trim().length > 3);
    await waitFor("document.querySelector('#main h1').textContent === 'Закупки'", 'the page');
    assert.deepEqual(await evaluate("[document.getElementById('waiting').hidden, document.getElementById('main').hasAttribute('aria-busy')]"), [true, false]);
  });

  await check('the request search in the header: words open the public feed, the field keeps them, a phone keeps the names', async () => {
    await signIn(null);
    await open('#/public'); // TAP-182: the catalogue and the search stand over the open requests
    // The catalogue button sits under the logo, the search beside it.
    const layout = await evaluate(`(() => {
      const box = (id) => document.getElementById(id).getBoundingClientRect();
      const logo = document.querySelector('.top .logo').getBoundingClientRect();
      return { underLogo: box('catalog-toggle').top >= logo.bottom, beside: Math.abs(box('catalog-toggle').top - box('top-find-q').top) < 4 };
    })()`);
    assert.deepEqual(layout, { underLogo: true, beside: true });
    assert.equal(await evaluate("document.getElementById('top-find-q').value"), '');
    await evaluate(`(() => { document.getElementById('top-find-q').value = ${JSON.stringify(runId)};
      document.getElementById('top-find').requestSubmit(); return true; })()`);
    await waitFor(`location.hash === ${JSON.stringify('#/public?q=' + runId)}`, 'search opens the feed');
    await waitFor(`document.getElementById('main').textContent.includes(${JSON.stringify('Кабель для склада ' + runId)})`, 'the request is found');
    // Loaded anew with the words in the address: the field shows them; another page empties it.
    await open(`#/public?q=${runId}`);
    assert.equal(await evaluate("document.getElementById('top-find-q').value"), runId);
    await evaluate("location.hash = '#/requests'; true");
    await waitFor("document.getElementById('top-find-q').value === ''", 'field empties on another page');
    // A phone: icons only, the names stay for assistive technology, nothing scrolls sideways.
    await open('#/public', { width: 320 });
    const phone = await evaluate(`(() => {
      const visible = (el) => el.getBoundingClientRect().width > 2;
      return { catalogText: visible(document.querySelector('.catalog-label')), goText: visible(document.querySelector('.top-find-text')),
        catalogName: document.getElementById('catalog-toggle').textContent.trim(), goName: document.querySelector('.top-find-go').textContent.trim(),
        fits: document.documentElement.scrollWidth <= innerWidth };
    })()`);
    assert.deepEqual(phone, { catalogText: false, goText: false, catalogName: 'Каталог', goName: 'Найти', fits: true });
  });

  await check('TAP-084: "For suppliers" opens the open requests; figures, sections, order and the answer of a supplier', async () => {
    await signIn(null);
    await open('#/reset');
    assert.equal(await evaluate("document.querySelector('.top-links [data-t=topSupplier]').getAttribute('href')"), '#/public');
    await evaluate("document.querySelector('.top-links [data-t=topSupplier]').click(); true");
    await waitFor("location.hash === '#/public' && document.querySelectorAll('#main .slip').length > 0", 'open requests');
    const first = await evaluate(`({ tiles: [...document.querySelectorAll('.feed-tiles b')].map((x) => Number(x.textContent)), cards: document.querySelectorAll('.slip').length,
      invite: !!document.querySelector('.feed-invite'), answers: document.querySelectorAll('.slip a[href^="#/feed/"]').length })`);
    assert.equal(first.tiles.length, 3);
    assert.equal(first.tiles[0], first.cards, 'the figure is the number of cards');
    assert.ok(first.invite && first.answers === 0, 'a guest is invited to sign up');
    // Every figure opens exactly as many requests as it says.
    for (const [i, view] of [[1, 'new'], [2, 'soon']]) {
      await evaluate(`document.querySelectorAll('.feed-tiles a')[${i}].click(); true`);
      await waitFor(`location.hash === '#/public?show=${view}' && document.querySelectorAll('.feed-tiles a')[${i}]?.getAttribute('aria-current') === 'true'`, view);
      assert.equal(await evaluate("document.querySelectorAll('.slip').length"), first.tiles[i], view);
      await open('#/public');
    }
    const section = await evaluate("(() => { const a = document.querySelectorAll('#main .tabs a')[1]; return { href: a.getAttribute('href'), n: Number(a.querySelector('.tab-n').textContent) }; })()");
    await open(section.href);
    assert.equal(await evaluate("document.querySelectorAll('.slip').length"), section.n, 'the number of a section');
    // The order is kept in the address together with the section.
    await evaluate("(() => { const f = document.querySelector('#main form [name=sort]').form; f.elements.sort.value = 'due'; f.requestSubmit(); return true; })()");
    await waitFor("location.hash.includes('sort=due') && location.hash.includes('category=')", 'the order');
    await open('#/public?city=zzz');
    assert.ok(await evaluate("document.querySelectorAll('.slip').length === 0 && !!document.querySelector('#main form a[href=\"#/public\"]')"), 'nothing found: a way back');
    await signIn(supplier);
    await open('#/public');
    assert.ok(await evaluate("document.querySelectorAll('.slip a[href^=\"#/feed/\"]').length === document.querySelectorAll('.slip').length && !document.querySelector('.feed-invite')"), 'a supplier answers from the card');
    await open('#/public', { width: 320 });
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'no sideways scroll at 320 px');
  });

  await check('TAP-087: the choice of a city unfolds regions, finds by name and works in a form and in the filter', async () => {
    await signIn(buyer);
    await open('#/company/new');
    await waitFor("document.querySelector('.city-pick')", 'the choice of a city');
    assert.equal(await evaluate("document.querySelector('.city-pick > summary').textContent"), 'Актобе, Актюбинская область');
    await evaluate("document.querySelector('.city-pick > summary').click(); true");
    assert.deepEqual(await evaluate(`(() => { const l = document.querySelector('.city-list'); return [[...l.children].slice(0, 5).map((x) => (x.querySelector('summary') ?? x).textContent),
      l.querySelectorAll('.city-region').length, l.querySelectorAll('.city-region[open]').length, l.querySelectorAll('input').length]; })()`),
      [['Актюбинская область', 'Астана', 'Алматы', 'Шымкент', 'Область Абай'], 17, 1, 90]);
    const find = (word) => evaluate(`(() => { const s = document.querySelector('.city-drop input[type=search]'); s.value = ${JSON.stringify(word)}; s.dispatchEvent(new Event('input'));
      return [...document.querySelectorAll('.city-list .check')].filter((x) => x.checkVisibility()).map((x) => x.textContent); })()`);
    assert.deepEqual(await find('усть каменогорск'), ['Усть-Каменогорск']);
    assert.deepEqual(await find('мангистауская'), ['Актау', 'Жанаозен', 'Форт-Шевченко']);
    assert.deepEqual(await find('нет такого'), []);
    assert.deepEqual(await find('семей'), ['Семей']);
    await evaluate("document.querySelector('.city-list input[value=semey]').click(); true");
    assert.deepEqual(await evaluate("[document.querySelector('.city-pick').closest('form').cityCode.value, document.querySelector('.city-pick > summary').textContent]"), ['semey', 'Семей, Область Абай']);
    await open('#/public');
    await waitFor("document.querySelector('.city-pick')", 'the filter');
    assert.deepEqual(await evaluate("[document.querySelector('.city-pick').closest('form').elements.city.value, document.querySelector('.city-pick > summary').textContent]"), ['', 'Весь Казахстан']);
    await open('#/public?city=abai_region');
    await waitFor("document.querySelector('.city-pick')", 'the filter');
    assert.equal(await evaluate("document.querySelector('.city-pick > summary').textContent"), 'Область Абай');
    assert.equal(await evaluate("document.querySelectorAll('.slip').length"), 0);
    await open('#/public?city=fort_shevchenko', { width: 900 });
    await waitFor("document.querySelector('.city-pick')", 'the filter');
    assert.ok(await evaluate("document.querySelector('.city-pick').getBoundingClientRect().right <= document.querySelector('select[name=sort]').getBoundingClientRect().left"), 'a long name stays inside its field');
    await open('#/public?city=aktobe_region');
    await waitFor("document.querySelector('.slip')", 'the requests of the region');
  });

  await check('TAP-085: the logo leads to the front page; "For buyers" asks a guest to sign in, then opens the page asked for', async () => {
    await signIn(null);
    await open('#/public', { lang: 'kk' });
    assert.equal(await evaluate("document.querySelector('.top .logo').getAttribute('href')"), '/?lang=kk');
    await open('#/public');
    assert.equal(await evaluate("document.querySelector('.top .logo').getAttribute('href')"), '/');
    await evaluate("document.querySelector('.top-links [data-t=topBuyer]').click(); true");
    await waitFor("location.hash === '#/login' && document.querySelector('.login-side a[href=\"#/signup\"]')", 'the sign-in with the sign-up under it');
    assert.equal(await evaluate("document.getElementById('hero-h')"), null, 'the sign-in stays short');
    await open('#/requests/new');
    await waitFor("location.hash === '#/login' && document.querySelector('.login-card form')", 'the sign-in');
    // The password check itself is covered by the API suites: here its answer is given, and the session is real.
    await signIn(buyer);
    await evaluate(`(() => { const real = window.fetch; window.fetch = (url, options) => (url === '/v1/auth/sessions' ? Promise.resolve(new Response('{}')) : real(url, options));
      const f = document.querySelector('.login-card form'); f.email.value = 'buyer@example.test'; f.password.value = 'synthetic'; f.requestSubmit(); return true; })()`);
    await waitFor("location.hash === '#/requests/new' && document.querySelector('#main [data-item]')", 'the page asked for');
    await open('#/login');
    await waitFor("location.hash !== '#/login'", 'a signed-in person does not stay at the sign-in');
  });

  await check('the typeface of the interface loads in the browser: Latin, Cyrillic and Kazakh letters', async () => {
    await signIn(null);
    await open('#/public');
    await evaluate("document.fonts.load('16px \"Klick Inter\"', 'Aа\u04d9'); true");
    await waitFor("[...document.fonts].filter((f) => f.status === 'loaded').length >= 3", 'fonts load');
    assert.equal(await evaluate("[...document.fonts].filter((f) => f.status === 'error').length"), 0, 'no broken font file');
  });

  await check('the language and display preference in the header: three languages and two persistent themes', async () => {
    await signIn(null);
    await open('#/public');
    const before = await evaluate(`(() => ({ theme: document.documentElement.dataset.theme ?? null,
      label: document.getElementById('lang-toggle').getAttribute('aria-label'), hidden: document.getElementById('lang-list').hidden,
      inMenu: !!document.querySelector('#acc-panel [lang]'), themeControls: document.querySelectorAll('[data-acc]').length }))()`);
    assert.deepEqual(before, { theme: 'light', label: 'RU, Язык: Русский', hidden: true, inMenu: false, themeControls: 0 });
    await evaluate("document.querySelector('.theme-header').click(); true");
    assert.deepEqual(await evaluate("[document.documentElement.dataset.theme, localStorage.getItem('klick-theme'), document.querySelector('.theme-header').getAttribute('aria-pressed'), getComputedStyle(document.body).backgroundColor, location.hash]"), ['dark', 'dark', 'true', 'rgb(16, 24, 21)', '#/public']);
    assert.equal(await evaluate("document.querySelectorAll('.logo-mark:not(:has(.santa-hat))').length"), 2);
    await open('#/public');
    assert.equal(await evaluate('document.documentElement.dataset.theme'), 'dark', 'the display preference stays after reload');
    await evaluate("document.querySelector('.theme-header').click(); true");
    assert.equal(await evaluate('document.documentElement.dataset.theme'), 'light');
    await evaluate("document.getElementById('lang-toggle').click(); true");
    await waitFor("!document.getElementById('lang-list').hidden", 'list opens');
    assert.equal(await evaluate("document.querySelectorAll('#lang-list button').length"), 3);
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true");
    await waitFor("document.getElementById('lang-list').hidden && document.activeElement?.id === 'lang-toggle'", 'Escape closes and returns focus');
    await evaluate("document.getElementById('lang-toggle').click(); document.querySelector('#lang-list button[lang=\"kk\"]').click(); true");
    await waitFor("document.documentElement.lang === 'kk' && document.getElementById('lang-list').hidden", 'Kazakh chosen');
    const after = await evaluate(`({ label: document.getElementById('lang-toggle').getAttribute('aria-label'), saved: localStorage.getItem('klick-lang'),
      pressed: document.querySelector('#lang-list [aria-pressed="true"]').lang })`);
    assert.deepEqual(after, { label: 'KZ, Тіл: Қазақша', saved: 'kk', pressed: 'kk' });
    // The narrowest phone: the logo, the language and the way in keep one row; nothing scrolls sideways.
    await open('#/public', { lang: 'kk', width: 320 });
    const row = await evaluate(`(() => { const box = (s) => document.querySelector(s).getBoundingClientRect();
      return { oneRow: box('#lang-toggle').top < box('.top .logo').bottom && box('#top-signup').top < box('.top .logo').bottom && box('#top-signup').width > 40,
        fits: document.documentElement.scrollWidth <= innerWidth }; })()`);
    assert.deepEqual(row, { oneRow: true, fits: true });
    await evaluate("document.getElementById('top-menu').click(); document.querySelector('#top-links .theme-menu').click(); true");
    assert.deepEqual(await evaluate("[document.documentElement.dataset.theme, document.querySelector('#top-links .theme-menu').getAttribute('aria-label'), document.documentElement.scrollWidth <= innerWidth]"), ['dark', 'Қараңғы режим', true]);
    await evaluate("document.querySelector('#top-links .theme-menu').click(); true");
  });

  await check('TAP-160: a guest loads one language and no pages of the cabinet; without a connection the language stays; a page left while its file loads does not come back', async () => {
    await signIn(null);
    await open('#/login', { lang: 'kk' });
    const files = await evaluate("performance.getEntriesByType('resource').map((x) => x.name.split('/').pop()).filter((x) => x.endsWith('.js'))");
    assert.deepEqual(files.filter((x) => /^(research|analytics|search|goodscheck|describe|purchases|need)/.test(x)), [], 'pages of a buyer');
    assert.ok(files.includes('textskk.js') && !files.includes('textsru.js'), files.join()); // the English of this browser is only a guess of the server
    const press = (lang) => evaluate(`document.getElementById('lang-toggle').click(); document.querySelector('#lang-list button[lang="${lang}"]').click(); true`);
    await send('Network.setBlockedURLs', { urls: ['*textsru.js'] });
    await press('ru');
    await waitFor("document.getElementById('status').textContent.length > 5", 'it is said that it did not work');
    assert.deepEqual(await evaluate("[document.documentElement.lang, localStorage.getItem('klick-lang')]"), ['kk', 'kk']);
    await send('Network.setBlockedURLs', { urls: [] });
    await open('#/login', { lang: 'kk' });
    await press('ru');
    await waitFor("document.documentElement.lang === 'ru' && document.querySelector('#main h1').textContent === 'Войдите в Klick'", 'Russian');
    await signIn(buyer);
    await open('#/home');
    await evaluate("location.hash = '#/analytics'; true");
    await evaluate("location.hash = '#/requests'; true");
    await waitFor("document.querySelector('#main h1').textContent === 'Закупки'", 'the page that was asked for last');
    await delay(700);
    assert.deepEqual(await evaluate("[location.hash, document.querySelector('#main h1').textContent]"), ['#/purchases', 'Закупки']);
    await evaluate("location.hash = '#/analytics'; true");
    await waitFor("document.querySelector('#main h1').textContent === 'Аналитика'", 'the page itself');
    await signIn(null);
  });

  await check('TAP-053: a link of the landing opens sign-up in the language chosen there; the address stays clean, a later choice wins', async () => {
    await signIn(null);
    await open('#/public', 'ru');
    await send('Page.navigate', { url: 'about:blank' });
    await waitFor("location.href === 'about:blank'", 'blank page');
    await send('Page.navigate', { url: `${origin}/app/?lang=kk#/signup` });
    await waitFor("document.documentElement.lang === 'kk' && document.querySelector('#main form [name=email]')", 'sign-up in Kazakh');
    assert.deepEqual(await evaluate("[location.pathname + location.search + location.hash, localStorage.getItem('klick-lang')]"), ['/app/#/signup', 'kk']);
    await send('Page.navigate', { url: 'about:blank' });
    await waitFor("location.href === 'about:blank'", 'blank page');
    await send('Page.navigate', { url: `${origin}/app/?lang=xx#/public` });
    await waitFor("document.querySelector('#main h1') && location.search === ''", 'an unknown language');
    assert.equal(await evaluate('document.documentElement.lang'), 'kk', 'an unknown language changes nothing');
  });

  await check('a form is sent once: a double click on "save draft" makes one request', async () => {
    await signIn(buyer);
    await open('#/requests/new');
    const before = (await call(buyer, 'GET', requests)).body.items.length;
    await evaluate(`(() => {
      const form = document.querySelector('#main form');
      form.title.value = 'Двойной клик ${runId}';
      form.categoryCode.value = 'cables';
      form.querySelector('[data-item] [name="name"]').value = 'Кабель КГ 3x4';
      form.querySelector('[data-item] [name="qty"]').value = '50';
      const draft = form.querySelector('button[value="draft"]');
      draft.click(); draft.click(); form.requestSubmit(draft);
      return true;
    })()`);
    await waitFor("/^#\\/requests\\/[0-9a-f-]{36}$/.test(location.hash)", 'the draft opens');
    await delay(800);
    const after = (await call(buyer, 'GET', requests)).body.items;
    assert.equal(after.length, before + 1, 'one request, not two');
    assert.equal(after.filter((r) => r.title === `Двойной клик ${runId}`).length, 1);
  });

  await check('TAP-076: a list from Excel fills the lines, an unknown unit waits for an answer, nothing is lost or sent early', async () => {
    await signIn(buyer);
    await open('#/requests/new');
    const before = (await call(buyer, 'GET', requests)).body.items.length;
    // Cells pasted into the first name open the preview.
    await evaluate(`(() => {
      const data = new DataTransfer();
      data.setData('text/plain', 'Наименование\\tЕд. изм.\\tКол-во\\tЦена\\nКабель ВВГнг 3х2,5\\tм\\t1 500,5\\t520\\nИзолента\\tрулон\\t10\\t300');
      document.querySelector('[data-item] [name="name"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      return true;
    })()`);
    const seen = await evaluate("(() => { const p = document.querySelector('.paste'); return { open: p.open, text: p.textContent, rows: p.querySelectorAll('tbody tr').length }; })()");
    assert.ok(seen.open && seen.rows === 2);
    assert.match(seen.text, /Распознано позиций: 2\. Нужно проверить: 1\./);
    assert.match(seen.text, /не переносим: Цена/);
    const save = "(() => { const f = document.querySelector('#main form'); f.requestSubmit(f.querySelector('button[value=\"draft\"]')); return document.querySelector('.error-summary')?.textContent ?? ''; })()";
    await evaluate(`(() => { const f = document.querySelector('#main form'); f.title.value = 'Из Excel ${runId}'; f.categoryCode.value = 'cables'; return true; })()`);
    assert.match(await evaluate(save), /Добавьте вставленный список/, 'a list left in the field stops the form');
    await evaluate("document.querySelector('[data-paste-add]').click(), true");
    const lines = await evaluate("[...document.querySelectorAll('[data-item]')].map((b) => ['name', 'qty', 'unit'].map((n) => b.querySelector('[name=\"' + n + '\"]').value))");
    assert.deepEqual(lines, [['Кабель ВВГнг 3х2,5', '1500.5', 'm'], ['Изолента', '10', '']], 'the empty first line is replaced');
    assert.equal(await evaluate('document.activeElement.name'), 'unit', 'the focus is on what needs an answer');
    assert.match(await evaluate(save), /Позиция 2, Единица/);
    assert.equal((await call(buyer, 'GET', requests)).body.items.length, before, 'nothing is stored yet');
    await evaluate("document.activeElement, document.querySelectorAll('[data-item] [name=\"unit\"]')[1].value = 'pcs', true");
    await evaluate(save);
    await waitFor("/^#\\/requests\\/[0-9a-f-]{36}$/.test(location.hash)", 'the draft opens');
    const saved = (await call(buyer, 'GET', `${requests}/${await evaluate("location.hash.split('/').at(-1)")}`)).body;
    assert.deepEqual(saved.items.map((x) => [x.name, x.qty, x.unit]), [['Кабель ВВГнг 3х2,5', '1500.5', 'm'], ['Изолента', '10', 'pcs']]);
  });

  await check('repeating a request (P1) fills a new form from it, stores nothing until saved, and starts fresh dates', async () => {
    await signIn(buyer);
    await open(`#/requests/${request.id}`);
    await evaluate(`[...document.querySelectorAll('#main a')].find((a) => a.textContent === 'Повторить закупку').click(), true`);
    await waitFor(`location.hash === '#/requests/${request.id}/repeat' && document.querySelector('#main form [name="title"]')`, 'the filled form');
    const before = (await call(buyer, 'GET', requests)).body.items.length;
    const filled = await evaluate(`(() => {
      const form = document.querySelector('#main form');
      return { title: form.title.value, category: form.categoryCode.value, item: form.querySelector('[data-item] [name="name"]').value,
        qty: form.querySelector('[data-item] [name="qty"]').value, lead: document.querySelector('#main .notice')?.textContent ?? '',
        neededBy: form.neededBy.value, min: form.neededBy.min };
    })()`);
    assert.equal(filled.title, request.title);
    assert.equal(filled.category, request.categoryCode);
    assert.equal(filled.item, request.items[0].name);
    assert.equal(filled.qty, request.items[0].qty);
    assert.match(filled.lead, new RegExp(request.publicNo));
    assert.ok(filled.neededBy >= filled.min, 'the needed-by date is not in the past');
    assert.equal((await call(buyer, 'GET', requests)).body.items.length, before, 'opening the form stores nothing');
    await evaluate(`(() => { const form = document.querySelector('#main form'); form.requestSubmit(form.querySelector('button[value="draft"]')); return true; })()`);
    await waitFor("/^#\\/requests\\/[0-9a-f-]{36}$/.test(location.hash)", 'the new draft opens');
    const copy = (await call(buyer, 'GET', requests)).body.items[0];
    assert.notEqual(copy.id, request.id);
    assert.equal(copy.status, 'draft');
    assert.equal(copy.title, request.title);
  });

  await check('list filters (P1): search, status and order on the buyer\'s requests, search in the supplier\'s feed, kept in the address', async () => {
    await signIn(buyer);
    await open('#/requests');
    const titles = () => evaluate(`[...document.querySelectorAll('#main .cards h2')].map((x) => x.textContent)`);
    const all = await titles();
    assert.ok(all.length >= 3, 'the published request and two drafts');
    const apply = (script) => evaluate(`(() => { const form = document.querySelector('#main form[role=search]'); ${script}; form.requestSubmit(); return true; })()`);
    await apply(`form.q.value = 'двойной КЛИК'`);
    await waitFor(`location.hash.startsWith('#/purchases?q=') && document.querySelectorAll('#main .cards h2').length === 1`, 'one match');
    assert.deepEqual(await titles(), [`Двойной клик ${runId}`], 'the search ignores letter case');
    assert.match(await evaluate(`document.querySelector('#main [role=status]').textContent`), /1/);
    await apply(`form.q.value = ''; form.elements.status.value = 'mine'`);
    await waitFor(`location.hash === '#/purchases?status=mine' && document.querySelector('#main form[role=search]')?.elements.status.value === 'mine'`
      + ` && [...document.querySelectorAll('#main .cards h2')].some((x) => x.textContent === ${JSON.stringify(request.title)})`, 'what waits for the buyer');
    await apply(`form.q.value = 'нет такого ${runId}'`);
    await waitFor(`document.querySelector('#main [role=status]')?.textContent === 'По этим условиям заявок нет.'`, 'nothing matches');
    await evaluate(`[...document.querySelectorAll('#main a')].find((a) => a.textContent === 'Сбросить').click(), true`);
    await waitFor(`location.hash === '#/purchases' && document.querySelectorAll('#main .cards h2').length === ${all.length}`, 'the reset list');
    await apply(`form.elements.sort.value = 'due'`);
    await waitFor(`location.hash === '#/purchases?sort=due' && document.querySelector('#main form[role=search]')?.elements.sort.value === 'due'`, 'the order kept in the address and the form');
    await signIn(supplier);
    await open('#/feed');
    await waitFor(`document.querySelector('#main form[role=search]')`, 'the feed filter');
    await apply(`form.q.value = '${request.publicNo}'`);
    await waitFor(`document.querySelectorAll('#main .cards h2').length === 1`, 'the request by its number');
    await apply(`form.q.value = 'нет такого ${runId}'`);
    await waitFor(`document.querySelectorAll('#main .cards h2').length === 0 && location.hash.startsWith('#/feed?q=')`, 'an empty feed');
  });

  await check('TAP-126: purchases in one list, each with its step and the next action; the filter is kept in the address', async () => {
    await signIn(buyer);
    await open('#/purchases');
    await waitFor("document.querySelector('#main h1')?.textContent === 'Закупки'", 'the list');
    const rows = () => evaluate("JSON.stringify([...document.querySelectorAll('#main .wf-card')].map((x) => ({ title: x.querySelector('h2').textContent, step: x.querySelector('.wf-steps')?.textContent, next: x.querySelector('.btn')?.childNodes[0].textContent })))").then(JSON.parse);
    const all = await rows();
    assert.equal(all.length, (await call(buyer, 'GET', requests)).body.items.length, 'every request is here');
    assert.ok(all.some((x) => x.step === 'Шаг 1 из 6: Потребность' && x.next === 'Дополнить список'), 'a draft asks for the rest of the list');
    assert.ok(all.some((x) => x.title === request.title && x.step === 'Шаг 3 из 6: Предложения' && x.next === 'Сравнить цены'), 'an open request with offers asks to compare');
    await open('#/purchases?status=mine');
    const mine = await rows();
    assert.ok(mine.length && mine.every((x) => x.next), 'only what waits for the buyer');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#nav [aria-current=\"page\"]')].map((a) => a.getAttribute('href'))"), ['#/purchases']);
    // TAP-137: the menu holds the sections only; the addresses of the earlier menu lead here and are not left in the history.
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#nav > ul a')].map((a) => a.getAttribute('href'))"), ['#/home', '#/purchases', '#/goods', '#/analytics', '#/company']);
    for (const old of ['#/requests?q=двойной', '#/research']) {
      await open(old);
      await waitFor("location.hash.startsWith('#/purchases') && document.querySelector('#main h1')?.textContent === 'Закупки'", old);
    }
    assert.equal(await evaluate("location.hash.includes('?')"), false);
    await open(`#/requests/${request.id}`);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.track .steps li')].map((x) => x.querySelector('.step-dot + span').firstChild.textContent)"), ['Потребность', 'Рынок', 'Предложения', 'Решение', 'Согласование', 'Отчёт']);
    // TAP-176: any section by its name.
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyK', ctrlKey: true, bubbles: true })), true");
    await waitFor("document.querySelector('dialog.palette[open]')", 'the quick jump');
    await evaluate("(() => { const x = document.querySelector('[name=palette]'); x.value = 'аналит'; x.dispatchEvent(new Event('input', { bubbles: true })); x.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()");
    await waitFor("location.hash === '#/analytics' && !document.querySelector('dialog.palette')", 'the section');
  });

  await check('supplier matching (P1): the buyer sees a count, the operator sees scored suppliers and invites one', async () => {
    // CI runs every suite against one database: other suites leave suppliers of cables too, so the count comes from the API.
    const reach = (await call(buyer, 'GET', `${requests}/${request.id}/reach`)).body.suppliers;
    assert.ok(reach >= 1, 'at least the test supplier');
    await signIn(buyer);
    await open(`#/requests/${request.id}`);
    await waitFor(`[...document.querySelectorAll('#main .panel')].some((p) => p.textContent.startsWith('Подходящих поставщиков на площадке: ${reach}.'))`, 'the count');
    assert.ok(!(await evaluate(`document.querySelector('#main').textContent`)).includes('Кабель поставщик'), 'no supplier name for the buyer');
    await signIn(moderator);
    await open('#/moderation/matching');
    await waitFor(`document.getElementById('mr-${request.id}')`, 'the open request');
    await evaluate(`document.getElementById('mr-${request.id}').closest('article').querySelector('button').click(), true`);
    const mine = `[...document.querySelectorAll('#match-${request.id} li')].find((li) => li.querySelector('h3').textContent === 'Кабель поставщик ${runId}')`;
    await waitFor(mine, 'the scored supplier');
    const card = await evaluate(`(() => { const li = ${mine};
      return { score: li.querySelector('.meta strong').textContent, parts: li.querySelectorAll('dl dt').length, button: li.querySelector('.actions button').textContent }; })()`);
    assert.match(card.score, /^Оценка \d{1,3} из 100$/);
    assert.equal(card.parts, 7);
    assert.equal(card.button, 'Пригласить');
    await evaluate(`${mine}.querySelector('.actions button').click(), true`);
    await waitFor(`${mine}.querySelector('.actions button').textContent === 'Приглашён'`, 'invited');
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM request_invitations WHERE request_id = $1 AND supplier_company_id = $2', [request.id, supplierCompany]);
    assert.equal(rows[0].n, 1);
  });

  await check('a supplier chooses a whole section: one code is saved, its categories show as chosen and locked', async () => {
    await signIn(supplier);
    await open('#/company');
    await waitFor(`document.querySelector('#main input[data-section][value="electrical"]')`, 'the section box');
    const state = await evaluate(`(() => {
      const all = document.querySelector('#main input[data-section][value="electrical"]');
      const cables = all.closest('details').querySelector('input[value="cables"]');
      const before = cables.checked && !cables.disabled;
      all.click();
      const locked = cables.checked && cables.disabled;
      all.closest('form').requestSubmit();
      return { before, locked };
    })()`);
    assert.deepEqual(state, { before: true, locked: true });
    await waitFor(`[...document.querySelectorAll('#main .notice')].some((n) => n.textContent === 'Сохранено.')`, 'saved');
    const saved = (await call(supplier, 'GET', `/v1/companies/${supplierCompany}/supplier-profile`)).body;
    assert.deepEqual(saved.categories, ['electrical'], 'the section alone, not its categories');
    await open('#/company');
    await waitFor(`document.querySelector('#main input[data-section][value="electrical"]')?.checked`, 'the section stays chosen');
    assert.equal(await evaluate(`document.querySelector('#main details input[value="cables"]').disabled`), true);
    assert.equal((await call(supplier, 'PUT', `/v1/companies/${supplierCompany}/supplier-profile`, { categories: ['cables'] })).status, 200);
  });

  await check('the comparison downloads as a CSV file: separators, decimal comma, no names, no formula', async () => {
    await signIn(buyer);
    await open(`#/requests/${request.id}`);
    assert.equal(await evaluate("document.querySelector('.track [aria-current=\"step\"]').textContent.includes('Предложения')"), true, 'the way of the request');
    await evaluate("document.querySelector('.track .btn').click(); true");
    assert.equal(await evaluate("document.activeElement.id"), 'offers-h', 'one press leads to the offers');
    await evaluate(`(() => {
      window.__csv = null;
      const original = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        blob.arrayBuffer().then((buffer) => {
          const bytes = new Uint8Array(buffer);
          window.__bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
          window.__csv = new TextDecoder().decode(bytes);
        });
        return original(blob);
      };
      [...document.querySelectorAll('#main button')].find((b) => b.textContent === 'Скачать сравнение (CSV)').click();
      return true;
    })()`);
    await waitFor('window.__csv !== null', 'the CSV file');
    const csv = await evaluate('window.__csv');
    const rows = csv.replace(/^\ufeff/, '').trim().split('\r\n');
    assert.equal(await evaluate('window.__bom'), true, 'a byte order mark for spreadsheets');
    assert.equal(rows.length, 3, 'a header and one row per line');
    assert.match(rows[0], /^"Поставщик";"№ позиции";"Наименование";/);
    assert.match(rows[1], /^"Поставщик 1";"1";"Кабель ВВГнг-LS 3x2,5";"[^"]+";"Нет";"";"300";"[^"]+";"1250,50";"375150,00";/);
    assert.match(rows[2], /"Да";"'\+ аналог другой марки"/, 'a cell that could start a formula is neutralised');
    assert.match(rows[1], /"15000,50"/, 'delivery with a decimal comma');
    assert.ok(!csv.includes('Кабель поставщик') && !csv.includes('+77010000000') && !csv.includes('contact-'), 'no supplier name or contact');
    await waitFor("(document.getElementById('status')?.textContent ?? '').includes('Файл сравнения сохранён')", 'the file is announced');
  });

  await check('TAP-075: groups with numbers, offers side by side, the sum of an offer, a published request changed and the offer updated', async () => {
    const press = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click(), true`);
    const own = (await call(buyer, 'POST', requests, { title: `Две цены ${runId}`, categoryCode: 'cables', neededBy: new Date(Date.now() + 40 * day).toISOString().slice(0, 10),
      offersDueAt: new Date(Date.now() + 20 * day).toISOString(), vatRequired: true, deliveryMode: 'to_buyer', budgetMinor: '90000000', budgetVisible: false,
      items: [{ name: 'Кабель ВВГнг-LS 3x2,5', qty: '10.5', unit: 'm' }, { name: 'Кабель ВВГнг-LS 3x4', qty: '20', unit: 'm' }] })).body;
    assert.equal((await call(buyer, 'POST', `${requests}/${own.id}/publish`)).body.status, 'open');
    // The supplier: a number beside the section, the way to the form, only what the buyer allows, a sum counted while typing.
    await signIn(supplier);
    await open(`#/feed/${own.id}`);
    await waitFor(`document.querySelector('#nav a[href="#/feed"] .count')`, 'the number of requests without an answer');
    await press('.request-top .btn');
    assert.equal(await evaluate('document.activeElement.id'), 'offer-form-h');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[name=deliveryMode]')].map((x) => x.value)"), ['delivery']);
    assert.deepEqual(await evaluate("(({ checked, disabled }) => [checked, disabled])(document.querySelector('[name=vatIncluded]'))"), [true, true]);
    await evaluate(`(() => {
      const [first, second] = document.querySelectorAll('[data-line]');
      const put = (box, name, value) => { const x = box.querySelector('[name="' + name + '"]'); x.value = value; x.dispatchEvent(new Event('input', { bubbles: true })); };
      put(first, 'price', '100,55'); put(second, 'price', '7'); put(second, 'availability', 'unavailable');
      put(document.querySelector('.offer-sum').form ?? document.querySelector('form:has(.offer-sum)'), 'deliveryCost', '500');
      return true;
    })()`);
    // 100.55 x 10.5 = 1055.775, a whole tiyn is 1055.78.
    assert.equal(await evaluate("document.querySelector('.offer-sum dd:last-child').textContent.replace(/\\s/g, ' ')"), '1 555,78 ₸');
    assert.equal(await evaluate("document.querySelector('.offer-sum dd').textContent"), '1 из 2');
    assert.equal(await evaluate("document.querySelectorAll('[data-line]')[1].querySelector('[name=price]').closest('.field').hidden"), true, 'no price for what is not there');
    await evaluate("document.querySelector('form:has(.offer-sum)').requestSubmit(), true");
    await waitFor("document.getElementById('my-offer-h')", 'the offer with the default term is taken');
    const sent = (await call(supplier, 'GET', `/v1/companies/${supplierCompany}/offers`)).body.items.find((o) => o.requestId === own.id);
    assert.equal(sent.totalMinor, '155578', 'the page and the server count the same');
    // Two offers side by side: the order is the buyer's, the rows and the cards move together.
    const second = await user('second');
    const secondCompany = await company(second, 'Второй кабель', { isBuyer: false, isSupplier: true });
    assert.equal((await call(second, 'PUT', `/v1/companies/${secondCompany}/supplier-profile`, { categories: ['cables'] })).status, 200);
    assert.equal((await call(second, 'PUT', `/v1/companies/${secondCompany}/feed/${own.id}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 1, vatIncluded: true,
      validUntil: new Date(Date.now() + 25 * day).toISOString(), items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '9000' }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '800' }] })).status, 200);
    await signIn(buyer);
    await open(`#/requests/${own.id}`);
    const order = () => evaluate("[[...document.querySelectorAll('[data-part=sellers] > .panel .link-btn')].map((b) => b.textContent.at(-1)).join(''), [...document.querySelectorAll('[id^=sup-]')].map((b) => b.id.at(-1)).join('')]");
    assert.deepEqual(await order(), ['12', '12']);
    await evaluate("[...document.querySelectorAll('#main .tabs button')].find((b) => b.textContent === 'Сначала дешевле').click(), true");
    assert.deepEqual(await order(), ['21', '21']);
    assert.equal(await evaluate("document.querySelectorAll('.price-grid .is-best').length"), 2, 'the lowest price of each line');
    await press('[data-part=sellers] > .panel .link-btn');
    assert.equal(await evaluate('document.activeElement.id'), 'sup-2');
    // The buyer changes the published request; the category stays and the budget is not lost.
    await signIn(buyer);
    await open(`#/requests/${own.id}`);
    assert.ok(await evaluate("document.getElementById('offers-h').closest('[hidden]') === null && document.querySelector('#main [data-part=need]').hidden"), 'the offers are what the page opens with');
    await open(`#/requests/${own.id}/edit`);
    assert.equal(await evaluate("document.querySelector('[name=categoryCode]').disabled"), true);
    await evaluate(`(() => {
      const f = document.querySelector('#main form');
      const [first, second] = f.querySelectorAll('[data-item]');
      first.querySelector('[name=qty]').value = '12';
      second.querySelector('[name=name]').value += ' XL';
      f.requestSubmit();
      return true;
    })()`);
    await waitFor(`location.hash === '#/requests/${own.id}' && document.getElementById('offers-h')`, 'back on the request');
    const revised = (await call(buyer, 'GET', `${requests}/${own.id}`)).body;
    assert.equal(revised.items[0].qty, '12');
    assert.equal(String(revised.budgetMinor), '90000000');
    for (const [lang, badge] of [['ru', 'Требуется обновление'], ['kk', 'Жаңарту қажет']]) {
      await open(`#/requests/${own.id}`, { lang, width: 360 });
      await waitFor("document.querySelector('[data-offers-awaiting=\"2\"]')", 'both offers need updating');
      const badges = await evaluate("[...document.querySelectorAll('article[aria-labelledby^=sup-] .badge-warn')].map((x) => x.textContent)");
      assert.equal(badges.filter((x) => x === badge).length, 2);
      assert.equal(await evaluate("document.querySelector('.price-grid td').firstChild.textContent"), '-', 'old prices do not describe the new lines');
      assert.equal(await evaluate("Boolean(document.querySelector('.select-form, button[data-talks]'))"), false);
      assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    }
    await signIn(second);
    await open(`#/feed/${own.id}`, { width: 360 });
    assert.equal(await evaluate("document.querySelector('[data-revision-change=changed] [name=price]').value"), '', 'a price for a changed item is cleared');
    // The supplier is told where it matters: on the overview, in the list and on the request.
    await signIn(supplier);
    await open('#/home');
    await waitFor(`document.querySelector('.tasks a[href="#/feed/${own.id}"]')?.textContent.startsWith('Обновить')`, 'the overview asks to update the offer');
    await open('#/offers?status=update');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#main .cards h2')].map((x) => x.textContent)"), [`Две цены ${runId}`]);
    for (const [lang, qtyLabel, changedLabel] of [
      ['ru', 'Количество изменилось', 'Позиция изменилась'],
      ['kk', 'Саны өзгерді', 'Позиция өзгерді'],
    ]) {
      await open(`#/feed/${own.id}`, { lang, width: 360 });
      await waitFor("document.querySelector('#my-offer-h ~ .notice-warn')", 'why the offer waits');
      const shown = await evaluate(`(() => {
        const first = document.querySelector('[data-revision-change=quantity]');
        const second = document.querySelector('[data-revision-change=changed]');
        return [first.textContent, second.textContent, first.querySelector('[name=qty]').value,
          second.querySelector('[name=price]').value, document.documentElement.scrollWidth <= innerWidth];
      })()`);
      assert.ok(shown[0].includes(qtyLabel) && shown[0].includes('10.5 → 12'));
      assert.ok(shown[1].includes(changedLabel));
      assert.deepEqual(shown.slice(2), ['12', '', true]);
    }
    await evaluate(`(() => {
      const f = document.querySelector('form:has(.offer-sum)');
      f.querySelector('[data-revision-change=changed] [name=availability]').value = 'unavailable';
      f.requestSubmit();
      return true;
    })()`);
    await waitFor("document.getElementById('my-offer-h') && !document.querySelector('#my-offer-h ~ .notice-warn')", 'the offer answers the new revision');
    await signIn(buyer);
    await open(`#/requests/${own.id}`, { width: 360 });
    await waitFor("document.querySelector('[data-offers-awaiting=\"1\"]')", 'only the other offer needs updating');
    assert.equal(await evaluate("document.querySelectorAll('.select-form').length"), 1);
  });
  await check('passkeys in the browser: a virtual authenticator adds a key, signs in without a password, the security page shows it', async () => {
    await send('WebAuthn.enable', { enableUI: false });
    const { authenticatorId } = await send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true } });
    try {
      await signIn(buyer);
      await open('#/security');
      await evaluate(`(() => { const form = [...document.querySelectorAll('#main form')].find((f) => f.passkeyName);
        form.passkeyName.value = 'Тестовый ключ'; form.requestSubmit(); return true; })()`);
      // The status message, not the account deletion notice further down the same page.
      await waitFor("document.querySelector('#main .notice[role=status]') || document.querySelector('#main .error-summary')", 'the passkey answer');
      assert.match(await evaluate("(document.querySelector('#main .notice[role=status]') ??document.querySelector('#main .error-summary')).textContent"), /Ключ добавлен/);
      assert.ok(await evaluate("[...document.querySelectorAll('#main .card h3')].some((h) => h.textContent === 'Тестовый ключ')"));
      const { credentials } = await send('WebAuthn.getCredentials', { authenticatorId });
      assert.equal(credentials.length, 1);
      assert.equal(credentials[0].isResidentCredential, true, 'a discoverable key, no email needed to sign in');

      await signIn(null);
      await open('#/login');
      await evaluate("document.querySelector('.passkey-login button').click(); true");
      await waitFor("location.hash === '#/home'", 'signed in with the passkey');
      await open('#/security');
      const view = await evaluate(`({ current: document.querySelector('#main .card .badge')?.textContent,
        method: [...document.querySelectorAll('#main .card .meta span')].some((s) => s.textContent === 'по Passkey'),
        event: [...document.querySelectorAll('#main .event-list li')].some((li) => li.textContent.startsWith('Вход по Passkey')) })`);
      assert.deepEqual(view, { current: 'Это устройство', method: true, event: true });
    } finally {
      await send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
      await send('WebAuthn.disable');
    }
  });

  const runAxe = async (where, channel = send) => {
    const result = await evaluate(`(async () => {
      if (!window.axe) { ${axeSource}; }
      const r = await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
      return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ') + ': ' + n.failureSummary.split('\\n').slice(0, 2).join(' ')) }));
    })()`, channel);
    return result.map((v) => `${where}: ${v.id} (${v.impact}) ${v.nodes.join(' | ')}`);
  };
  const problems099 = [];
  await check('TAP-128, TAP-129: a list written by hand becomes the lines; a question is answered with one press; a guest keeps the list', async () => {
    await signIn(buyer);
    await open('#/purchases');
    await waitFor("document.querySelector('.wf-bar')", 'the bar of steps');
    assert.deepEqual(await evaluate("(() => { const x = [...document.querySelector('.wf-bar').children]; return [x.length, new Set(x.map((i) => i.offsetTop)).size]; })()"), [6, 1], 'five steps in one row');
    await open('#/new');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.nw-ways a')].map((a) => a.getAttribute('href'))"), ['#/purchases'], 'no way to a section that is off');
    await evaluate("(() => { const f = document.querySelector('.list-box'); f.list.value = 'Кабель ВВГнг-LS 3×2,5 500 м\\nАвтомат 1P C16 40 шт\\nТруба 20 300 м'; f.requestSubmit(); return true; })()");
    await waitFor("location.hash === '#/requests/new' && document.querySelectorAll('[data-item]').length === 3", 'three lines');
    const lines = await evaluate("[...document.querySelectorAll('[data-item]')].map((b) => ['name', 'qty', 'unit'].map((n) => b.querySelector('[name=\"' + n + '\"]').value))");
    assert.deepEqual(lines, [['Кабель ВВГнг-LS 3×2,5', '500', 'm'], ['Автомат 1P C16', '40', 'pcs'], ['Труба', '', 'm']], 'a number read two ways waits for the buyer');
    assert.equal(await evaluate("document.activeElement.name"), 'qty', 'the focus is on what needs an answer');
    assert.match(await evaluate("document.querySelector('[data-list]').textContent"), /добавлено позиций: 3/);
    assert.equal(await evaluate("sessionStorage.getItem('klick-list')"), null, 'the list is used once');
    const second = "document.querySelectorAll('[data-item]')[1]";
    assert.equal(await evaluate(second + ".querySelector('.ask').getAttribute('aria-label')"), 'Отключающая способность');
    await evaluate("[..." + second + ".querySelectorAll('.chip')].find((x) => x.textContent === '6 кА').click(), true");
    assert.equal(await evaluate(second + ".querySelector('[name=specs]').value"), 'Отключающая способность: 6 кА');
    assert.equal(await evaluate(second + ".querySelector('.ask').hidden"), true, 'nothing more to ask');
    const problems = await runAxe('the list as lines');
    assert.deepEqual(problems, [], problems.join('\n'));
    await evaluate("[...document.querySelectorAll('#main form a')].find((x) => x.textContent === 'Отмена').click(), true");
    // From the front page: the words come after "#", leave the address at once and wait for the sign-in.
    await signIn(null);
    await open('#/requests/new?list=' + encodeURIComponent('Перчатки - 200'));
    await waitFor("location.hash === '#/login'", 'a guest signs in first');
    assert.equal(await evaluate("sessionStorage.getItem('klick-list')"), 'Перчатки - 200');
    await evaluate("sessionStorage.removeItem('klick-list'), Object.keys(localStorage).filter((x) => x.startsWith('klick-unfinished:')).forEach((x) => localStorage.removeItem(x)), true");
  });

  await check('TAP-055: the cabinet - sections by role, the current one marked, a menu button on a phone, saving a request', async () => {
    await signIn(buyer);
    await open('#/');
    await waitFor("location.hash === '#/home' && document.getElementById('todo-h')", 'the home page comes first');
    const menu = await evaluate("[...document.querySelectorAll('#nav > ul a')].map((a) => a.getAttribute('href'))");
    assert.ok(menu.includes('#/purchases') && !menu.includes('#/feed') && menu.length <= 5, 'a buyer has no sales section');
    assert.equal(await evaluate("document.querySelector('#nav [aria-current=\"page\"]').getAttribute('href')"), '#/home');
    assert.equal(await evaluate("document.getElementById('nav').getBoundingClientRect().right <= document.getElementById('main').getBoundingClientRect().left"), true, 'beside the page');
    await open('#/requests/new');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#nav [aria-current=\"page\"]')].map((a) => a.getAttribute('href'))"), ['#/purchases'], 'one current section');
    for (const width of [320, 375]) {
      await open('#/home', { width, lang: 'kk' });
      assert.deepEqual(await evaluate("[document.getElementById('nav').getBoundingClientRect().height, document.documentElement.scrollWidth <= innerWidth]"), [0, true], `${width} px`);
    }
    await evaluate("document.getElementById('nav-toggle').click(); true");
    assert.equal(await evaluate("document.getElementById('nav').getBoundingClientRect().height > 120"), true, 'the menu opens');
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true");
    assert.deepEqual(await evaluate("[document.getElementById('nav').getBoundingClientRect().height, document.activeElement.id]"), [0, '']);
    assert.equal(await evaluate("document.activeElement.matches('#tabbar [data-more]')"), true, 'back to the button of the bottom bar');
    // TAP-078, a phone: the sections at the bottom, the menu as a sheet, the filter folded, the way back above the title.
    const phone = (code) => evaluate(`JSON.stringify((() => { const box = (q) => document.querySelector(q).getBoundingClientRect(); ${code} })())`).then(JSON.parse);
    for (const width of [320, 375]) {
      await open('#/requests', { width });
      await waitFor("document.querySelector('#main form.fold')", 'the list with a filter');
      const got = await phone(`const bar = box('#tabbar'); return { bottom: Math.round(innerHeight - bar.bottom), links: [...document.querySelectorAll('#tabbar a')].map((a) => a.getAttribute('href')), current: document.querySelector('#tabbar [aria-current]').getAttribute('href'),
        low: [...document.querySelectorAll('#tabbar > *, #nav-notices')].filter((x) => x.getBoundingClientRect().height < 44 || x.getBoundingClientRect().width < 44).length, oneRow: new Set([...document.querySelectorAll('#nav-notices')].map((x) => x.getBoundingClientRect().top)).size,
        names: [...document.querySelectorAll('#nav-notices')].every((x) => x.textContent.trim()), folded: document.querySelector('.fold .actions').offsetParent === null, fits: document.documentElement.scrollWidth <= innerWidth };`);
      assert.deepEqual(got, { bottom: 0, links: ['#/home', '#/purchases', '#/new'], current: '#/purchases', low: 0, oneRow: 1, names: true, folded: true, fits: true }, `${width} px`);
    }
    await evaluate("document.querySelector('.filter-more').click(); true");
    assert.deepEqual(await phone("return [document.querySelector('.filter-more').getAttribute('aria-expanded'), document.querySelector('.fold .actions').offsetParent !== null];"), ['true', true]);
    await send('Emulation.setFocusEmulationEnabled', { enabled: true }); // a headless window has no focus of its own
    await evaluate("document.querySelector('#main form.fold [name=q]').focus(); true");
    assert.equal(await phone("return getComputedStyle(document.getElementById('tabbar')).display;"), 'none', 'typing: the bar gives its room to the keyboard');
    await evaluate("document.activeElement.blur(); document.querySelector('#tabbar [data-more]').click(); true");
    assert.deepEqual(await phone("return [document.getElementById('nav').contains(document.activeElement), document.querySelector('#tabbar [data-more]').getAttribute('aria-expanded'), Math.round(box('#nav').bottom) <= Math.round(box('#tabbar').top) + 1];"), [true, 'true', true], 'the sheet stands on the bar');
    await evaluate("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); true");
    assert.equal(await phone("return box('#nav').height;"), 0, 'a touch outside closes the menu');
    await open(`#/requests/${request.id}`, { width: 375 });
    await waitFor("!document.getElementById('back-link').hidden", 'the way back');
    assert.equal(await phone("return document.getElementById('back-link').getAttribute('href');"), '#/purchases');
    await open('#/requests');
    assert.equal(await phone("return getComputedStyle(document.getElementById('tabbar')).display;"), 'none', 'a wide screen keeps the side menu');
    await signIn(supplier);
    await open(`#/feed/${request.id}`);
    await evaluate("document.querySelector('.save-btn').click(); true");
    await waitFor("document.querySelector('.save-btn').getAttribute('aria-pressed') === 'true'", 'saved');
    await open('#/saved');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#nav > ul a')].map((x) => [x.getAttribute('href'), x.getAttribute('aria-current')])"), [['#/home', null], ['#/feed', null], ['#/offers', null], ['#/saved', 'page'], ['#/my-goods', null], ['#/analytics', null], ['#/company', null]], 'a section of its own (TAP-182)');
    assert.equal(await evaluate("document.getElementById('back-link').hidden"), true, 'a section is not a page inside');
    assert.equal(await evaluate(`Boolean(document.querySelector('#main a[href="#/feed/${request.id}"]'))`), true);
    await signIn(null);
    await open('#/login');
    assert.equal(await evaluate("document.getElementById('side').hidden"), true, 'a guest has no cabinet menu');
    await evaluate("document.querySelector('.reveal').click(); true");
    assert.equal(await evaluate("document.querySelector('[name=password]').type"), 'text');
    // TAP-188: one promise beside the form instead of the slides; nothing there to press.
    assert.deepEqual(await evaluate("[document.querySelectorAll('.login-promo h2').length, document.querySelector('.login-promo h2').textContent, document.querySelectorAll('.login-promo :is(a, button)').length]"), [1, 'Все закупочные решения в одной системе.', 0]);
    assert.equal(await evaluate("document.body.classList.contains('is-login')"), true);
    await open('#/signup');
    assert.equal(await evaluate("Boolean(document.querySelector('.is-login .login-promo')) && document.querySelector('.login-side form').password.type"), 'password', 'sign-up stands beside the same panel');
    await open('#/reset'); // TAP-185: the whole way in looks the same
    assert.equal(await evaluate("document.body.classList.contains('is-login') && Boolean(document.querySelector('.login-side form').email)"), true);
    await open('#/public');
    assert.equal(await evaluate("document.body.classList.contains('is-login') || Boolean(document.querySelector('.login-promo'))"), false);
  });

  await check('TAP-099: messages in the corner, the assistant, the figures and two cabinets of one company', async () => {
    const press = (selector) => waitFor(`(() => { const x = document.querySelector(${JSON.stringify(selector)}); if (!x) return false; x.click(); return true; })()`, selector);
    const type = (selector, value) => evaluate(`(() => { const x = document.querySelector(${JSON.stringify(selector)}); x.value = ${JSON.stringify(value)}; x.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
    const has = (selector, part) => waitFor(`(document.querySelector(${JSON.stringify(selector)})?.textContent ?? '').includes(${JSON.stringify(part)})`, `${selector}: ${part}`);
    // TAP-195: only messages float; the assistant belongs to the cabinet menu.
    const floating = '[data-view="chat"]';
    const rect = () => evaluate("(() => { const b = document.querySelector('#dock .dock-chat').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()");
    await signIn(buyer);
    await open('#/home');
    await waitFor("document.querySelector('#dock .dock-chat') && document.querySelector('#nav .nav-assistant')", 'both tools');
    assert.equal(await evaluate("document.querySelectorAll('#dock .dock-btn').length"), 1);
    assert.equal(await evaluate("document.querySelectorAll('#nav [data-view=help]').length"), 1);
    await evaluate("document.querySelector('#dock .dock-chat').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' })); true");
    const start = await rect();
    const x = Math.round(start.x + start.w / 2), y = Math.round(start.y + start.h / 2);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 240, y: y - 180, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x - 240, y: y - 180, button: 'left', buttons: 0, clickCount: 1 });
    const moved = await rect();
    assert.ok(Math.abs(start.x - moved.x - 240) <= 2 && Math.abs(start.y - moved.y - 180) <= 2);
    assert.equal(await evaluate("document.getElementById('dock-panel').hidden"), true, 'dragging is not a click');
    await open('#/home');
    assert.deepEqual(await rect(), moved, 'the position survives reload');
    await open('#/home', { width: 320 });
    const mobile = await rect();
    assert.ok(mobile.x >= 0 && mobile.y >= 0 && mobile.x + mobile.w <= 320);
    const barTop = await evaluate("document.getElementById('tabbar').getBoundingClientRect().top");
    assert.ok(mobile.y + mobile.h <= barTop, 'does not cover the mobile tabs');
    const tx = Math.round(mobile.x + mobile.w / 2), ty = Math.round(mobile.y + mobile.h / 2);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tx, y: ty }] });
    await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: tx - 35, y: ty - 60 }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const touched = await rect();
    assert.ok(Math.abs(mobile.x - touched.x - 35) <= 2 && Math.abs(mobile.y - touched.y - 60) <= 2);
    assert.equal(await evaluate("document.getElementById('dock-panel').hidden"), true, 'touch drag is not a tap');
    await press('#tabbar [data-more]');
    await press('#nav .nav-assistant');
    await waitFor("document.getElementById('dock-panel').dataset.panelMode === 'help' && !document.getElementById('dock-panel').hidden", 'assistant from mobile menu');
    await press('.dock-head .dock-x:last-child');
    await waitFor("document.getElementById('dock-panel').hidden", 'assistant closed');
    await open('#/home');
    await evaluate("document.querySelector('#dock .dock-chat').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' })); true");
    assert.deepEqual(await rect(), start, 'Home restores the corner');
    await press(floating);
    await waitFor("!document.getElementById('dock-panel').hidden", 'a click opens messages');
    // A guest has no corner; the buyer writes from the card of the offer.
    await signIn(null);
    await open('#/public');
    assert.equal(await evaluate("document.getElementById('dock').hidden"), true);
    await signIn(buyer);
    await open(`#/requests/${request.id}`);
    await waitFor("(() => { const x = [...document.querySelectorAll('#main button')].find((y) => y.textContent === 'Написать поставщику'); if (!x) return false; x.click(); return true; })()", 'the button on the offer');
    await waitFor("document.querySelector('#dock-text')", 'the conversation');
    assert.equal(await evaluate('document.activeElement.id'), 'dock-text');
    await type('#dock-text', 'Мой номер +7 700 000 00 05');
    await press('.dock-send');
    await has('.dock-err', 'Уберите из текста телефон, почту или ссылку.');
    await type('#dock-text', 'Есть ли сертификаты?');
    await press('.dock-send');
    await has('.dock-log', 'Есть ли сертификаты?');
    assert.equal(await evaluate("document.querySelector('#dock-text').value"), '');
    await evaluate("location.hash = '#/requests'; true");
    await waitFor("document.querySelector('#main h1')?.textContent === 'Закупки'", 'another page');
    assert.match(await text('.dock-log'), /Есть ли сертификаты/, 'the window stays open between pages');
    await evaluate("document.querySelector('#dock-text').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true");
    assert.deepEqual(await evaluate("[document.getElementById('dock-panel').hidden, document.activeElement.dataset.view]"), [true, 'chat']);
    // The supplier sees a number on the button, the message without a name, and answers on a phone.
    await signIn(supplier);
    await open('#/home', { width: 320 });
    await has('[data-view="chat"]', 'Непрочитанных сообщений: 1');
    await press('[data-view="chat"]');
    await press('.dock-thread');
    await has('.dock-log', 'Есть ли сертификаты?');
    assert.equal(await text('#dock-title'), 'Покупатель');
    assert.doesNotMatch(await text('#dock-panel'), /Склад покупатель/);
    const fits = await evaluate("(() => { const b = document.getElementById('dock-panel').getBoundingClientRect(), f = document.querySelector('.dock-foot').getBoundingClientRect(); return [b.left, Math.round(b.right) === innerWidth, Math.round(f.bottom) <= innerHeight, document.documentElement.scrollWidth <= innerWidth]; })()");
    assert.deepEqual(fits, [0, true, true, true], 'the whole width of a phone, nothing cut');
    await type('#dock-text', 'Да, приложим.');
    await press('.dock-send');
    await has('.dock-log', 'Да, приложим.');
    problems099.push(...await runAxe('conversation, 320'));
    await press('.dock-head .dock-x:last-child');
    await waitFor("!document.querySelector('[data-view=\"chat\"] .count')", 'everything is read');
    // The notice leads to the conversation (the buyer has none: it was reading a moment ago).
    await open('#/notifications');
    await waitFor("(() => { const x = [...document.querySelectorAll('#main .card')].find((y) => y.textContent.includes('Новое сообщение')); if (!x) return false; x.querySelector('.notice-open').click(); return true; })()", 'the notice');
    await has('.dock-log', 'Да, приложим.');
    assert.equal(await evaluate('location.hash'), `#/feed/${request.id}`);
    problems099.push(...await runAxe('conversation, 1280'));
    await signIn(buyer);
    // The assistant: the form is checked while it is filled in, a question gets an answer and a way to go.
    await open('#/requests/new');
    await press('[data-view="help"]');
    await type('#main [name="title"]', 'Кабель'); // an empty title is no mistake (TAP-107): the first line names the request
    await has('.dock-advice', 'Название короткое');
    await type('#main [name="title"]', 'Кабель силовой для склада');
    await waitFor("!document.querySelector('.dock-advice').textContent.includes('Название короткое')", 'the advice follows the form');
    for (const [question, answer] of [['Как открыть контакты поставщика?', 'Как открыть контакты'], ['берёте ли вы комиссию', 'Как проходят оплата и доставка'], ['how to compare offers', 'Как сравнить предложения'], ['Сколько процентов берёте со сделки?', 'Как проходят оплата и доставка'], ['обязан ли я купить, если выбрал', 'Обязывает ли выбор'], ['заявка', 'Возможно, вам подойдёт'], ['ыва', 'Я не нашёл ответа']]) {
      await type('#dock-ask', question);
      await press('.dock-ask .dock-send');
      await has('.dock-reply', answer);
    }
    problems099.push(...await runAxe('assistant, 1280'));
    // The figures: values in words and in a table, periods, no sideways scroll.
    for (const [who, title] of [[buyer, 'Опубликовано заявок'], [supplier, 'Отправлено предложений']]) {
      await signIn(who);
      for (const width of [1280, 320]) {
        await open('#/analytics?months=3', { width });
        await has('.figures', title);
        assert.deepEqual(await evaluate("[document.querySelectorAll('.an-group').length, document.querySelectorAll('.an-table tbody tr').length, [...document.querySelectorAll('.an-col')].some((x) => x.offsetHeight > 0), document.documentElement.scrollWidth <= innerWidth]"), [3, 3, true, true]);
        problems099.push(...await runAxe(`figures, ${width}`));
      }
    }
    // A company on both sides: one cabinet at a time, a button between them, a page of the other one switches too.
    const double = await user('double');
    await company(double, 'Обе стороны', { isBuyer: true, isSupplier: true });
    await signIn(double);
    for (const width of [1280, 320]) {
      await evaluate("localStorage.removeItem('klick-side'); true");
      await open('#/home', { width });
      const menu = () => evaluate("[document.querySelector('.cabinet-who .hint').textContent, ...['#/purchases', '#/feed'].map((x) => Boolean(document.querySelector('#nav a[href=\"' + x + '\"]')))]");
      assert.deepEqual(await menu(), ['Кабинет покупателя', true, false]);
      // TAP-182: the switch says in words where it leads; on a phone it stands in the opened menu.
      const lit = () => evaluate("document.querySelector('.side-switch').textContent");
      assert.equal(await lit(), 'Кабинет поставщика');
      if (width === 320) await press('#tabbar [data-more]');
      assert.ok(await evaluate("(() => { const x = document.querySelector('.side-switch').getBoundingClientRect(); return x.height >= 44 && x.left >= 0 && x.right <= innerWidth; })()"), 'large enough for a finger');
      await press('.side-switch');
      await has('.cabinet-who .hint', 'Кабинет поставщика');
      assert.deepEqual(await menu(), ['Кабинет поставщика', false, true]);
      assert.equal(await lit(), 'Кабинет покупателя');
      await evaluate("location.hash = '#/requests'; true");
      await has('.cabinet-who .hint', 'Кабинет покупателя');
      assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
      problems099.push(...await runAxe(`two cabinets, ${width}`));
    }
    // TAP-115: a company that only buys has no switch until it opens the second cabinet on its page.
    const single = await user('single');
    await company(single, 'Одна сторона', { isBuyer: true, isSupplier: false });
    await signIn(single);
    await open('#/company', { width: 1280 });
    assert.equal(await evaluate("Boolean(document.querySelector('.side-switch'))"), false);
    await press('[data-side-add]');
    await waitFor("document.querySelector('.side-switch') && !document.querySelector('[data-side-add]')", 'the second cabinet');
    await press('.side-switch');
    await has('.cabinet-who .hint', 'Кабинет поставщика');
    assert.deepEqual(problems099, [], problems099.join('\n'));
  });

  await check('the team page (M4): members with roles, an invitation link, the BIN form for the owner', async () => {
    await signIn(buyer);
    await open('#/team');
    const view = await evaluate(`(() => ({
      title: document.querySelector('h1').textContent,
      owner: [...document.querySelectorAll('tbody td')].some((td) => td.textContent === 'Владелец'),
      bin: Boolean(document.querySelector('input[name="bin"]')),
      invite: Boolean(document.querySelector('input[name="inviteEmail"]')),
    }))()`);
    assert.deepEqual(view, { title: 'Команда компании', owner: true, bin: true, invite: true });
    await evaluate(`(() => { const f = document.querySelector('input[name="inviteEmail"]').form;
      f.inviteEmail.value = 'colleague-browser@example.test'; f.requestSubmit(); return true; })()`);
    await waitFor("document.getElementById('invite-link')?.value.includes('#/invite/')", 'invitation link');
  });

  // Two viewers, one in each company, added straight to the database (invitations are covered by test:roles).
  const watchers = [];
  for (const [label, id] of [['watcher-buyer', buyerCompany], ['watcher-supplier', supplierCompany]]) {
    const watcher = await user(label);
    await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'viewer')", [id, watcher.id]);
    await owner.query("INSERT INTO service_roles (company_id, user_id, service, role) VALUES ($1, $2, 'rfq', 'viewer')", [id, watcher.id]);
    watchers.push(watcher);
  }
  const [buyerWatcher, supplierWatcher] = watchers;
  await check('roles (P1): the new role is offered in the team; a viewer sees requests, offers and the profile but no actions', async () => {
    await signIn(buyer);
    await open('#/team');
    assert.deepEqual(await evaluate(`[...document.querySelector('select[name="inviteRole"]').options].map((o) => o.textContent)`),
      ['Администратор', 'Закупки и продажи', 'Закупки', 'Продажи', 'Наблюдатель']);
    await open(`#/requests/${request.id}`);
    await waitFor("document.querySelector('#main .select-form')", 'the owner can select');
    await signIn(buyerWatcher);
    await open(`#/requests/${request.id}`);
    await waitFor("document.getElementById('offers-h')", 'the viewer sees the offers');
    const seen = await evaluate(`(() => { const m = document.querySelector('#main'); return { forms: m.querySelectorAll('form').length,
      danger: m.querySelectorAll('.btn-danger').length, note: m.textContent.includes('Ваша роль в компании не позволяет это действие.') }; })()`);
    assert.deepEqual(seen, { forms: 0, danger: 0, note: true });
    await signIn(supplierWatcher);
    await open('#/company');
    await waitFor("document.querySelector('#main input[data-section]')?.disabled", 'the profile is read only');
    assert.ok((await evaluate("document.querySelector('#main').textContent")).includes('Профиль меняют владелец, администратор и сотрудники с ролью продаж.'));
    await open(`#/feed/${request.id}`);
    await waitFor("document.getElementById('my-offer-h')", 'the viewer sees the own offer');
    assert.equal(await evaluate("document.querySelectorAll('#main form, #main .btn-danger').length"), 0);
  });

  const pages = [
    [buyerWatcher, `#/requests/${request.id}`, {}], [supplierWatcher, '#/company', {}], [supplierWatcher, `#/feed/${request.id}`, { lang: 'kk' }],
    [buyer, '#/security', {}], [buyer, '#/security', { lang: 'kk' }],
    [null, '#/public', {}], [null, '#/login', {}], [null, '#/signup', {}], [null, `#/public/${request.publicNo}`, {}],
    [null, '#/public', { lang: 'en' }], [null, '#/login', { lang: 'kk' }],
    [buyer, '#/home', {}], [buyer, '#/home', { lang: 'kk', width: 375 }], [supplier, '#/home', { lang: 'en' }], [buyerWatcher, '#/home', {}], [supplier, '#/saved', {}],
    [buyer, '#/purchases', {}], [buyer, '#/new', {}], [buyer, '#/new', { lang: 'kk', width: 320 }], [buyer, '#/purchases', { lang: 'kk', width: 360 }], [buyer, '#/requests', {}], [buyer, '#/requests/new', {}], [buyer, '#/requests/new', { pasted: true }], [buyer, '#/requests/new', { pasted: true, lang: 'kk', width: 375 }], [buyer, `#/requests/${request.id}`, {}],
    [buyer, `#/requests/${request.id}/repeat`, { lang: 'kk' }], [buyer, '#/requests?status=draft&sort=due', { lang: 'en' }],
    [buyer, `#/requests/${request.id}`, { lang: 'en' }], [buyer, `#/requests/${request.id}`, { lang: 'kk' }],
    [buyer, '#/company', {}], [buyer, '#/notifications', {}], [buyer, '#/reports', {}], [buyer, '#/transfer', {}],
    [supplier, '#/feed', {}], [supplier, '#/feed?q=x', { lang: 'kk' }], [supplier, `#/feed/${request.id}`, {}], [supplier, '#/offers', {}], [supplier, '#/offers?status=wait', { lang: 'kk' }], [supplier, '#/home', { lang: 'en' }], [supplier, '#/company', { lang: 'kk' }],
    [moderator, '#/moderation', {}], [moderator, '#/moderation/companies', {}], [moderator, '#/moderation/reports', {}],
    [moderator, '#/moderation/metrics', {}], [moderator, '#/moderator-factor', {}], [moderator, '#/moderation/matching', { lang: 'kk' }],
    [buyer, '#/team', {}], [buyer, '#/team', { lang: 'kk' }], [supplier, '#/team', { lang: 'en' }],
    [null, `#/invite/${'A'.repeat(43)}`, {}], [moderator, '#/moderation/risk', {}], [moderator, '#/moderation/appeals', {}],
    [buyer, '#/privacy', {}], [null, '#/privacy-request', { lang: 'kk' }], [moderator, '#/moderation/privacy', {}], [moderator, '#/moderation/review-appeals', { lang: 'en' }],
    [supplier, '#/plan', { plans: true }], [supplier, '#/plan', { plans: true, lang: 'kk', width: 375 }], [moderator, '#/moderation/plans', { plans: true }],
    // TAP-139: what no list had yet, and the main pages on the narrowest phone.
    [buyer, '#/research/approvals', {}], [buyer, `#/requests/${request.id}/decision`, {}], [buyer, '#/analytics', { lang: 'kk' }], [supplier, '#/analytics', {}], [buyer, '#/install', { lang: 'en' }], [supplier, '#/feed/invited', {}], [buyer, '#/security', { width: 360 }],
    ...['#/home', '#/company', '#/team', '#/reviews', '#/reports', '#/notifications', '#/research/approvals', '#/analytics', '#/requests/new', `#/requests/${request.id}`, `#/requests/${request.id}/decision`].map((at) => [buyer, at, { lang: 'kk', width: 320 }]),
    ...['#/home', '#/feed', '#/feed/invited', '#/saved', '#/offers', '#/company', `#/feed/${request.id}`].map((at) => [supplier, at, { lang: 'kk', width: 320 }]),
    ...['#/public', '#/login', '#/signup', `#/public/${request.publicNo}`].map((at) => [null, at, { width: 320 }]),
    [buyer, '#/reviews', {}], [supplier, '#/reviews', { lang: 'en' }], [moderator, '#/moderation/reviews', { lang: 'kk' }],
  ];
  await check('plans (TAP-077): the free limit gives way to the plans, a plan is chosen, the operator records a payment', async () => {
    await owner.query('UPDATE plan_settings SET enabled = true, free_offers = 1');
    const other = (await call(buyer, 'POST', requests, { title: `Второй кабель ${runId}`, categoryCode: 'cables', neededBy: aktobeDate(14), offersDueAt: new Date(Date.now() + 3 * day).toISOString(),
      items: [{ name: 'Кабель ВВГнг 3x1,5', qty: '100', unit: 'm' }] })).body;
    assert.equal((await call(buyer, 'POST', `${requests}/${other.id}/publish`)).body.status, 'open');
    await signIn(supplier);
    await open(`#/feed/${other.id}`);
    await waitFor("document.querySelector('#main .notice-warn[data-plan-left=\"0\"] a[href=\"#/plan\"]')", 'the limit is reached');
    assert.equal(await evaluate("Boolean(document.getElementById('offer-form-h'))"), false, 'no form that would be refused');
    // TAP-080: a guest who picked a plan on the front page comes to the sign-up; a supplier sees it marked, and nothing starts by itself.
    await signIn(null);
    await open('#/plan?period=year');
    await waitFor("location.hash === '#/signup' && document.querySelector('#main .notice')?.textContent.includes('«Год»')", 'sign-up names the plan');
    await signIn(buyer);
    await open('#/plan?period=year');
    await waitFor("document.querySelector('#main .panel a[href=\"#/company\"]')", 'a buyer is told that only suppliers need a plan');
    await signIn(supplier);
    await open('#/plan?period=year');
    await waitFor("document.querySelector('.plan.is-picked [data-plan=\"year\"]')", 'the picked plan is marked');
    assert.equal(await evaluate("document.querySelectorAll('.plan details').length"), 3);
    assert.equal((await owner.query('SELECT 1 FROM company_plans WHERE company_id = $1', [supplierCompany])).rowCount, 0, 'the link alone starts nothing');
    await evaluate("document.querySelector('.plan.is-picked summary').click(); true");
    assert.ok((await evaluate("document.querySelector('.plan.is-picked details').innerText")).replace(/\u00a0/g, ' ').includes('19 800 ₸'), 'what the year saves');
    await open('#/plan');
    await waitFor("document.querySelector('[data-plan=\"year\"]')", 'the plans');
    const seen = (await evaluate("document.getElementById('main').textContent")).replace(/\u00a0/g, ' ');
    for (const text of ['9 900 ₸ в месяц', '99 000 ₸ в год', 'Первый месяц бесплатно', 'Первые 3 месяца бесплатно', 'использовано: 1 из 1']) assert.ok(seen.includes(text), text);
    await evaluate("document.querySelector('[data-plan=\"year\"]').click(); true");
    await waitFor("[...document.querySelectorAll('#main .notice')].some((n) => n.textContent === 'Тариф выбран.')", 'the plan is chosen');
    assert.ok((await evaluate("document.getElementById('main').textContent")).includes('бесплатный срок до'));
    await open(`#/feed/${other.id}`);
    await waitFor("document.getElementById('offer-form-h')", 'the form is back');
    await signIn(moderator);
    await open('#/moderation/plans');
    await waitFor("document.querySelector('#main form.decision')", 'the list of plans');
    await evaluate("(() => { window.confirm = () => true; const f = document.querySelector('#main form.decision'); f.reference.value = 'ПП 77 " + runId + "'; f.requestSubmit(); return true; })()");
    await waitFor("[...document.querySelectorAll('#main .notice')].some((n) => n.textContent.startsWith('Оплата записана.'))", 'the payment');
    assert.ok((await evaluate("document.getElementById('main').textContent")).includes('Оплачен'));
    // Off again: other suites work on this database, and the menu has no such section.
    await owner.query('UPDATE plan_settings SET enabled = false, free_offers = 5');
    await signIn(supplier);
    await open('#/plan');
    await waitFor("location.hash === '#/home'", 'no page without plans');
    assert.equal(await evaluate("Boolean(document.querySelector('#nav a[href=\"#/plan\"]'))"), false);
  });


  // TAP-089: two tabs of one supplier at 360 px, one in Russian and one in Kazakh. The buyer changes the request while both
  // forms are being filled in. `tick` sets the consents of a legal release.
  const item = (name, qty, unit, more = {}) => ({ name, qty, unit, ...more });
  const offerTabs = async (title, items, tick, scenario, { buyer, requests }) => {
    const f = "document.querySelector('form:has(.offer-sum)')";
    const form = { title: `${title} ${tick ? 'с согласием ' : ''}${runId}`, categoryCode: 'cables', neededBy: aktobeDate(14), partialAllowed: true,
      offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items };
    const created = await call(buyer, 'POST', requests, form);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.id;
    const ownOffer = `/v1/companies/${supplierCompany}/feed/${id}/offer`;
    assert.equal((await call(buyer, 'POST', `${requests}/${id}/publish`)).body.status, 'open');
    const versions = async () => (await owner.query('SELECT v.version_no AS version, v.request_revision AS revision FROM offer_versions v JOIN offers o ON o.id = v.offer_id WHERE o.request_id = $1 ORDER BY 1', [id])).rows;
    const other = await chrome.newTab();
    await other.send('Page.setBypassCSP', { enabled: true });
    const tabs = [
      { lang: 'ru', channel: send, extra: 0, warning: 'Предложение не отправлено', reload: 'Открыть новую версию заявки', qty: 'Количество изменилось: 10 → 12', title: 'Заполните заново', field: 'Заполните заново: заявка изменилась.' },
      { lang: 'kk', channel: other.send, extra: 1000, warning: 'Ұсыныс жіберілген жоқ', reload: 'Өтінімнің жаңа нұсқасын ашу', qty: 'Саны өзгерді: 10 → 12', title: 'Қайта толтырыңыз', field: 'Қайта толтырыңыз: өтінім өзгерді.' },
    ];
    const ready = (tab, what) => (tick ? waitFor("document.querySelector('form:has(.offer-sum) [name=offerConsent]')", what, 10000, tab.channel) : null);
    const fits = async (tab, what) => assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth', tab.channel), true, `360 px, ${tab.lang}: ${what}`);
    const shoot = async (tab, name) => {
      if (!process.env.SMPL_SHOT_DIR || tick) return;
      const { data } = await tab.channel('Page.captureScreenshot', { format: 'png', captureBeyondViewport: name === 'whole', ...(name === 'whole'
        ? { clip: { x: 0, y: await evaluate("document.getElementById('offer-form-h').getBoundingClientRect().top + scrollY", tab.channel), width: 360, height: 2600, scale: 1 } } : {}) });
      await writeFile(join(process.env.SMPL_SHOT_DIR, `${name}-${tab.lang}.png`), Buffer.from(data, 'base64'));
    };
    // Every field of the form: its value and whether it is marked "fill in again".
    const read = (tab) => evaluate(`(() => {
      const f = ${f};
      const box = (c) => c && [c.value, c.closest('.field').classList.contains('refill') && c.getAttribute('aria-describedby').split(' ').some((x) => document.getElementById(x)?.textContent === ${JSON.stringify(tab.field)})];
      return { lines: [...f.querySelectorAll('[data-line]')].map((b) => ['availability', 'price', 'qty'].map((n) => box(b.querySelector('[name=' + n + ']')))),
        changes: [...f.querySelectorAll('[data-line]')].map((b) => b.dataset.revisionChange ?? null),
        notes: [...f.querySelectorAll('[name=analogNote]')].map((x) => x.value),
        cost: box(f.deliveryCost), lead: box(f.leadDays), valid: box(f.validUntil)[1], comment: f.comment.value,
        todo: f.querySelector('[data-refill]').hidden ? null : f.querySelector('[data-refill]').textContent,
        rows: [...f.querySelectorAll('[data-refill] li')].map((x) => x.querySelectorAll('a').length),
        removed: f.querySelector('.revision-removed')?.textContent ?? '', text: f.textContent,
        ticks: [...f.querySelectorAll('[name=offerConsent], [name=preliminary]')].filter((x) => x.checked).length };
    })()`, tab.channel);
    const submit = (tab, before = '') => evaluate(`(() => { const f = ${f}; ${before} f.requestSubmit(); return true; })()`, tab.channel);
    const reopen = async (tab) => {
      await waitFor("document.querySelector('[data-offer-revision-conflict]')", 'stale offer conflict', 10000, tab.channel);
      assert.ok((await evaluate("document.querySelector('[data-offer-revision-conflict]').textContent", tab.channel)).includes(tab.warning));
      assert.equal(await evaluate('document.activeElement.textContent', tab.channel), tab.reload);
      await fits(tab, 'the conflict');
      await shoot(tab, 'conflict');
      await evaluate("document.querySelector('[data-offer-revision-conflict] button').click(), true", tab.channel);
      await waitFor("document.activeElement.id === 'offer-form-h' && !document.querySelector('[data-offer-revision-conflict]')", 'the latest revision', 10000, tab.channel);
      await ready(tab, 'the text for the latest revision');
    };
    try {
      await signIn(supplier);
      for (const tab of tabs) {
        await open(`#/feed/${id}`, { ...tab, width: 360 });
        await ready(tab, 'the text for this offer');
      }
      await scenario({ f, form, id, ownOffer, versions, tabs, ready, fits, shoot, read, submit, reopen });
    } finally {
      await other.close();
    }
  };
  const mainBuyer = { buyer, requests };
  const offerDraft = (tick = '') => offerTabs('Черновик', [item('Кабель силовой', '300', 'm'), item('Кабель гибкий', '20', 'm', { specs: 'сечение 2,5' }), item('Лоток', '10', 'pcs'),
    item('Труба гофрированная', '50', 'm'), item('Стяжка', '100', 'pcs'), item('Перчатки', '7', 'pcs')], tick,
    async ({ f, form, id, ownOffer, versions, tabs, ready, fits, shoot, read, submit, reopen }) => {
      for (const tab of tabs) {
        await evaluate(`(() => {
          const f = ${f};
          [...f.querySelectorAll('[data-line]')].forEach((b, i) => { b.querySelector('[name=price]').value = String(${tab.extra} + (i + 1) * 100); });
          const first = f.querySelector('[data-line="1"]');
          first.querySelector('[name=availability]').value = 'to_order'; first.querySelector('[name=qty]').value = '250';
          first.querySelector('[name=analog]').checked = true; first.querySelector('[name=analogNote]').value = 'Другой завод';
          f.deliveryCost.value = '5000'; f.leadDays.value = 9; f.comment.value = 'Склад рядом';
          return true;
        })()`, tab.channel);
      }
      // The description, the quantity and the unit of three lines change, one line goes, and the last one moves up.
      const [cable, flexible, tray, pipe, , gloves] = form.items;
      const items = [cable, { ...flexible, specs: 'сечение 4' }, { ...tray, qty: '12' }, { ...pipe, unit: 'pcs' }, gloves];
      assert.equal((await call(buyer, 'POST', `${requests}/${id}/revisions`, { ...form, items })).status, 200);
      for (const tab of tabs) {
        await tab.channel('Page.bringToFront'); // a tab behind another one draws nothing
        const again = ['', true];
        await submit(tab, tick);
        await reopen(tab);
        const shown = await read(tab);
        const price = (n) => [String(tab.extra + n), false];
        assert.deepEqual(shown.lines, [[['to_order', false], price(100), ['250', false]], [again, again, again], [again, again, again], [again, again, again],
          [['in_stock', false], price(600), ['7', false]]], 'only untouched lines keep what was typed');
        assert.deepEqual(shown.changes, [null, 'changed', 'quantity', 'changed', null]);
        assert.deepEqual(shown.notes, ['Другой завод', '', '', '', '']);
        assert.deepEqual([shown.cost, shown.lead, shown.valid, shown.comment], [again, again, false, '']);
        assert.ok(shown.todo.includes(tab.title) && shown.todo.includes('2. Кабель гибкий') && !shown.todo.includes('Перчатки'), shown.todo);
        assert.deepEqual(shown.rows, [3, 3, 3, 2], 'three fields of each changed line, delivery and the lead time');
        assert.ok(shown.removed.includes('Стяжка') && !shown.removed.includes('Перчатки') && shown.text.includes(tab.qty));
        assert.equal(shown.ticks, 0, 'consents are given anew');
        await fits(tab, 'the draft');
        assert.deepEqual(await runAxe(`the draft, ${tab.lang}`, tab.channel), []);
        await shoot(tab, 'draft');
        await shoot(tab, 'whole');
        await evaluate("document.querySelector('[data-refill] a').click(), true", tab.channel);
        assert.equal(await evaluate("document.activeElement.name + document.activeElement.closest('[data-line]').dataset.line", tab.channel), 'availability2');
        // Nothing empty goes through: every such field is named.
        const before = await versions();
        await submit(tab, tick);
        assert.equal(await evaluate(`${f}.querySelectorAll('[aria-invalid=true]').length`, tab.channel), 11);
        await delay(300);
        assert.deepEqual(await versions(), before);
        await evaluate(`(() => {
          const f = ${f};
          const set = (c, value) => { c.value = value; c.dispatchEvent(new Event('change', { bubbles: true })); };
          for (const n of [2, 3, 4]) { const b = f.querySelector('[data-line="' + n + '"]'); set(b.querySelector('[name=availability]'), 'in_stock'); set(b.querySelector('[name=price]'), '900'); set(b.querySelector('[name=qty]'), '5'); }
          set(f.deliveryCost, '7000'); set(f.leadDays, '4');
          return true;
        })()`, tab.channel);
        const filled = await read(tab);
        assert.deepEqual([filled.todo, filled.lines.flat().some(([, mark]) => mark), filled.cost, filled.lead], [null, false, ['7000', false], ['4', false]], 'the marks go');
        await submit(tab, tick);
        await waitFor("document.getElementById('my-offer-h') && !document.querySelector('[data-refill]:not([hidden])')", 'the offer is accepted', 10000, tab.channel);
        for (let i = 0; i < 50 && (await versions()).length === before.length; i += 1) await delay(100); // the offer of the other tab is on the page already
        const sent = (await call(supplier, 'GET', ownOffer)).body;
        assert.deepEqual([sent.version, sent.requestRevision, sent.leadDays, sent.deliveryCostMinor], [before.length + 1, 2, 4, '700000']);
        assert.deepEqual(sent.items.map((x) => [x.lineNo, x.unitPriceMinor, Number(x.qty)]),
          [[1, String((tab.extra + 100) * 100), 250], [2, '90000', 5], [3, '90000', 5], [4, '90000', 5], [5, String((tab.extra + 600) * 100), 7]]);
      }
      assert.deepEqual(await versions(), [{ version: 1, revision: 2 }, { version: 2, revision: 2 }]);
      // Only the date moves: all line entries stay, and the general terms are reviewed again.
      const [tab] = tabs;
      await tab.channel('Page.bringToFront');
      await open(`#/feed/${id}`, { ...tab, width: 360 });
      await ready(tab, 'the text for the update');
      assert.equal((await call(buyer, 'POST', `${requests}/${id}/revisions`, { ...form, items, neededBy: aktobeDate(20) })).status, 200);
      await submit(tab, `f.querySelector('[data-line="2"] [name=price]').value = '950'; ${tick}`);
      await reopen(tab);
      const dated = await read(tab);
      assert.deepEqual([dated.lines[1][1], dated.lines.flat().some(([, mark]) => mark), dated.cost, dated.lead, dated.rows], [['950', false], false, ['', true], ['', true], [2]]);
      const intermediate = [{ ...items[0], qty: '310' }, ...items.slice(1)];
      const revise = async (nextItems, day) => {
        const response = await call(buyer, 'POST', `${requests}/${id}/revisions`, { ...form, items: nextItems, neededBy: aktobeDate(day) });
        assert.equal(response.status, 200, JSON.stringify(response.body));
      };
      const general = "f.deliveryCost.value = '7000'; f.leadDays.value = '5';";
      const fillLine = (number, price) => `{
        const row = f.querySelector('[data-line="${number}"]');
        row.querySelector('[name=availability]').value = 'in_stock';
        row.querySelector('[name=price]').value = '${price}';
        row.querySelector('[name=qty]').value = '5';
      }`;
      // Advance only the Russian tab to revision 4. The Kazakh tab remains on revision 2.
      await revise(intermediate, 21);
      await submit(tab, `${general} ${tick}`);
      await reopen(tab);
      assert.deepEqual((await read(tab)).changes, ['quantity', null, null, null, null]);
      const latest = [items[0], { ...items[1], specs: 'сечение 6' }, ...items.slice(2)];
      await revise(latest, 22);
      for (const current of tabs) {
        await current.channel('Page.bringToFront');
        const skipped = current.lang === 'kk';
        await submit(current, `${general} ${fillLine(1, skipped ? 1520 : 1420)} ${fillLine(3, skipped ? 1530 : 1430)} ${tick}`);
        await reopen(current);
        const restored = await read(current);
        const blank = ['', true];
        assert.deepEqual(restored.changes, [skipped ? null : 'quantity', 'changed', null, null, null], current.lang);
        assert.deepEqual(restored.lines[0][1], skipped ? ['1520', false] : blank, 'compare against the revision open in this tab');
        assert.deepEqual(restored.lines[1], [blank, blank, blank], 'both tabs must re-enter the changed specification');
        assert.deepEqual(restored.lines[2][1], [skipped ? '1530' : '1430', false], 'each tab keeps only its own unchanged price');
        await fits(current, 'the draft after consecutive revisions');
      }
      assert.equal((await versions()).length, 2, 'nothing is written by a refused form');
      // Leaving while the latest revision loads: the draft does not come up on another page.
      await tab.channel('Page.bringToFront');
      await revise(latest, 23);
      await submit(tab, `${general} ${fillLine(1, 1420)} ${fillLine(2, 1450)} ${tick}`);
      await waitFor("document.querySelector('[data-offer-revision-conflict]')", 'the last conflict');
      await evaluate("document.querySelector('[data-offer-revision-conflict] button').click(); location.hash = '#/offers'; true");
      await delay(1500);
      assert.deepEqual(await evaluate("[location.hash, Boolean(document.querySelector('.offer-sum')), Boolean(document.querySelector('#main .cards'))]"), ['#/offers', false, true]);
    }, mainBuyer);
  // TAP-102: the buyer changes the request again and again. Every attempt is compared with the revision open in its own tab,
  // not with the first one, the one of the other tab or the offer already sent.
  const offerChain = (tick = '', from = mainBuyer) => offerTabs('Много редакций', [item('Кабель силовой', '300', 'm'), item('Кабель гибкий', '20', 'm'), item('Лоток', '10', 'pcs'), item('Перчатки', '7', 'pcs')], tick,
    async ({ f, form, id, ownOffer, versions, tabs, ready, fits, shoot, read, submit, reopen }) => {
      const { buyer, requests } = from;
      const [ru, kk] = tabs;
      const [cable, flexible, tray, gloves] = form.items;
      let last = 1;
      const revise = async (lines, more = {}) => {
        const { status, body } = await call(buyer, 'POST', `${requests}/${id}/revisions`, { ...form, ...more, items: lines });
        assert.equal(status, 200, JSON.stringify(body));
        last += 1;
      };
      // Types prices by line number, and the terms of the offer.
      const type = (tab, prices, more = '') => evaluate(`(() => {
        const f = ${f};
        const set = (c, value) => { c.value = value; c.dispatchEvent(new Event('change', { bubbles: true })); };
        for (const [n, price] of Object.entries(${JSON.stringify(prices)})) {
          const b = f.querySelector('[data-line="' + n + '"]');
          if (!b.querySelector('[name=availability]').value) set(b.querySelector('[name=availability]'), 'in_stock');
          set(b.querySelector('[name=price]'), price);
          const qty = b.querySelector('[name=qty]');
          if (qty && !qty.value) set(qty, '5');
        }
        set(f.deliveryCost, '7000'); set(f.leadDays, '4');
        ${more}
        return true;
      })()`, tab.channel);
      const attempt = async (tab) => {
        await tab.channel('Page.bringToFront');
        await submit(tab, tick);
        await reopen(tab);
        await fits(tab, `revision ${last}`);
        assert.deepEqual(await versions(), [], 'a refused form writes nothing');
        const shown = await read(tab);
        assert.deepEqual([shown.cost, shown.lead, shown.ticks], [['', true], ['', true], 0], 'the terms and the consents are given anew');
        // A line: its price and quantity, or "again" when every field of it is empty and marked.
        return { ...shown, brief: shown.lines.map((x) => (x.every(([value, mark]) => value === '' && mark) ? 'again' : x.some(([, mark]) => mark) ? x : `${x[1][0]} x ${x[2][0]}`)) };
      };
      await type(ru, { 1: '101', 2: '102', 3: '103', 4: '104' }, "f.querySelector('[data-line=\"1\"] [name=qty]').value = '250';");
      await type(kk, { 1: '1101', 2: '1102', 3: '1103', 4: '1104' });

      // Revision 2: another quantity of line 2. Only the Russian tab goes on to it.
      await revise([cable, { ...flexible, qty: '30' }, tray, gloves]);
      let seen = await attempt(ru);
      assert.deepEqual([seen.brief, seen.changes], [['101 x 250', 'again', '103 x 10', '104 x 7'], [null, 'quantity', null, null]]);
      await type(ru, { 2: '202' });

      // Revision 3: line 2 is as in revision 1 again, line 3 has another description. For the Russian tab (revision 2) line 2
      // has changed and neither 202 nor the older 102 comes back; for the Kazakh one (revision 1) it never did.
      const wide = { ...tray, specs: 'ширина 200' };
      await revise([cable, flexible, wide, gloves]);
      seen = await attempt(ru);
      assert.deepEqual([seen.brief, seen.changes], [['101 x 250', 'again', 'again', '104 x 7'], [null, 'quantity', 'changed', null]]);
      seen = await attempt(kk);
      assert.deepEqual([seen.brief, seen.changes], [['1101 x 300', '1102 x 20', 'again', '1104 x 7'], [null, null, 'changed', null]]);
      for (const tab of tabs) {
        await tab.channel('Page.bringToFront');
        assert.deepEqual(await runAxe(`the draft after three revisions, ${tab.lang}`, tab.channel), []);
        await shoot(tab, 'chain');
      }
      await type(ru, { 2: '302', 3: '303' });
      await type(kk, { 3: '1303' });

      // Revision 4: the lines move, other goods stand under the number of the gloves. Revision 5 follows while the Kazakh tab still shows the refusal.
      const tie = item('Стяжка', '100', 'pcs');
      await revise([wide, cable, flexible, tie]);
      seen = await attempt(ru);
      assert.deepEqual([seen.brief, seen.changes], [['303 x 5', '101 x 250', '302 x 5', 'again'], [null, null, null, 'changed']]);
      await type(ru, { 4: '404' });
      await kk.channel('Page.bringToFront');
      await submit(kk, tick);
      await waitFor("document.querySelector('[data-offer-revision-conflict]')", 'the refusal in the Kazakh tab', 10000, kk.channel);
      const pieces = { ...cable, unit: 'pcs' };
      const final = [wide, pieces, flexible, tie];
      await revise(final);
      await reopen(kk);
      seen = await read(kk);
      assert.deepEqual([seen.lines.map((x) => x[1]), seen.changes], [[['1303', false], ['', true], ['1102', false], ['', true]], [null, 'changed', null, 'changed']], 'revision 3 against revision 5');
      assert.ok(!seen.removed.includes('Кабель силовой'), 'a line that moved and has another unit is not called removed');
      seen = await attempt(ru);
      assert.deepEqual([seen.brief, seen.changes], [['303 x 5', 'again', '302 x 5', '404 x 5'], [null, 'changed', null, null]]);

      // Both send from the latest revision, each its own figures.
      const sent = [[ru, { 2: '502' }, ['303', '502', '302', '404']], [kk, { 2: '1502', 4: '1504' }, ['1303', '1502', '1102', '1504']]];
      for (const [n, [tab, prices, all]] of sent.entries()) {
        await tab.channel('Page.bringToFront');
        await type(tab, prices);
        await submit(tab, tick);
        if (tick && n) {
          // The consent names the number of the offer, and the other tab has just created it: the text is read and ticked again.
          await waitFor("document.querySelector('form:has(.offer-sum) [name=offerConsent]')?.checked === false && !document.querySelector('form:has(.offer-sum) button[type=submit]').disabled", 'the consent for the offer that exists now', 10000, tab.channel);
          assert.equal((await versions()).length, n, 'no offer without the consent');
          assert.deepEqual((await read(tab)).lines.map((x) => x[1][0]), all, 'the figures stay');
          await submit(tab, tick);
        }
        for (let i = 0; i < 100 && (await versions()).length === n; i += 1) await delay(100);
        const { body } = await call(supplier, 'GET', ownOffer);
        assert.deepEqual([body.version, body.requestRevision, body.items.map((x) => x.unitPriceMinor)], [n + 1, last, all.map((x) => `${x}00`)], tab.lang);
      }

      // Parts of the order are not allowed for a while: the prices stay, and later the whole quantity stands in the field again.
      await ru.channel('Page.bringToFront');
      await open(`#/feed/${id}`, { ...ru, width: 360 });
      await ready(ru, 'the text for the update');
      await type(ru, { 1: '601' });
      const terms = [];
      for (const partialAllowed of [false, true]) {
        await revise(final, { partialAllowed });
        await submit(ru, tick);
        await reopen(ru);
        seen = await read(ru);
        assert.deepEqual(seen.lines.map((x) => x[1]), [['601', false], ['1502', false], ['1102', false], ['1504', false]], 'untouched lines keep the prices');
        terms.push([seen.lines.map((x) => x[2]?.[0] ?? null), seen.cost, seen.lead]);
        await type(ru, {});
      }
      assert.deepEqual(terms, [[[null, null, null, null], ['', true], ['', true]], [['10', '300', '20', '100'], ['', true], ['', true]]], 'whole quantities; no figure of ours stands for the terms of the supplier');
      await submit(ru, tick);
      for (let i = 0; i < 100 && (await versions()).length === 2; i += 1) await delay(100);
      assert.deepEqual(await versions(), [{ version: 1, revision: 5 }, { version: 2, revision: 5 }, { version: 3, revision: 7 }]);
    }, from);
  await check('TAP-089: two supplier tabs at 360 px (ru, kk): a stale form is refused, its draft returns for untouched lines only, the rest is asked for again', () => offerDraft());
  await check('TAP-102: seven revisions in a row, two supplier tabs at 360 px (ru, kk): each attempt is compared with the revision open in its tab', async () => {
    // Another buyer: a company publishes 30 times a day at most, and the main one has its own checks to publish for.
    const second = await user('second-buyer');
    const id = await company(second, 'Второй покупатель');
    await approve(id);
    await offerChain('', { buyer: second, requests: `/v1/companies/${id}/requests` });
  });
  await check('reviews (P1): after the selection both sides leave one, contacts are refused, the operator hides one', async () => {
    const offerId = offer.body.id ?? offer.body.offer?.id;
    assert.equal((await call(buyer, 'POST', `${requests}/${request.id}/selection`, { offerId, consent: true })).status, 200);
    await signIn(buyer);
    await open(`#/requests/${request.id}`);
    await waitFor(`document.getElementById('rev-h') && document.querySelector('#main .review select[name="rating"]')`, 'the review form');
    const axeForm = await runAxe('the review form');
    assert.deepEqual(axeForm, [], axeForm.join('\n'));
    assert.equal(await evaluate(`document.querySelector('#main .review h3').textContent`), `Кабель поставщик ${runId}`, 'the selected side is named');
    await evaluate(`(() => { const f = document.querySelector('#main .review form'); f.rating.value = '5'; f.body.value = 'Пишите на sales@example.test'; f.requestSubmit(); return true; })()`);
    await waitFor(`(document.querySelector('#main .review .error-summary')?.textContent ?? '').includes('Уберите из текста телефон, почту или ссылку.')`, 'contacts refused');
    await evaluate(`(() => { const f = document.querySelector('#main .review form'); f.body.value = 'Привезли кабель вовремя'; f.requestSubmit(); return true; })()`);
    await waitFor(`[...document.querySelectorAll('#main .notice')].some((n) => n.textContent === 'Отзыв сохранён.')`, 'saved');
    await waitFor(`(document.querySelector('#main .review')?.textContent ?? '').includes('Ваша оценка: 5 из 5')`, 'the review is shown');
    assert.equal(await evaluate(`[...document.querySelectorAll('#main .review button')].some((b) => b.textContent === 'Оставить отзыв')`), false, 'no second review');
    assert.equal(await evaluate(`document.querySelector('#main .review details summary').textContent`), 'Исправить отзыв');
    await signIn(supplier);
    await open(`#/feed/${request.id}`);
    await waitFor(`document.querySelector('#main .review select[name="rating"]')`, 'the supplier form');
    await evaluate(`(() => { const f = document.querySelector('#main .review form'); f.rating.value = '4'; f.requestSubmit(); return true; })()`);
    await waitFor(`(document.querySelector('#main .review')?.textContent ?? '').includes('Ваша оценка: 4 из 5')`, 'the supplier review');
    await open('#/reviews');
    await waitFor(`(document.querySelector('#main .panel')?.textContent ?? '').startsWith('Недостаточно данных')`, 'no figure under three reviews');
    assert.ok((await evaluate(`document.querySelector('#main').textContent`)).includes('Привезли кабель вовремя'));
    await signIn(moderator);
    await open('#/moderation/reviews');
    const id = (await owner.query('SELECT id FROM company_reviews WHERE request_id = $1 AND subject_company_id = $2', [request.id, supplierCompany])).rows[0].id;
    await waitFor(`document.getElementById('rv-${id}')`, 'the review card');
    await evaluate(`(() => { const card = document.getElementById('rv-${id}').closest('article'); card.querySelector('details').open = true;
      const f = card.querySelector('form'); f.reason.value = 'Проверка скрытия'; f.requestSubmit(); return true; })()`);
    await waitFor(`[...document.querySelectorAll('#main .notice')].some((n) => n.textContent === 'Отзыв скрыт.')`, 'hidden');
    const { rows } = await owner.query('SELECT hidden_reason FROM company_reviews WHERE id = $1', [id]);
    assert.equal(rows[0].hidden_reason, 'Проверка скрытия');
  });

  await check(`accessibility: axe finds no WCAG 2.1 A/AA violation on ${pages.length} page views and the open menus`, async () => {
    const problems = [];
    let signedAs;
    for (const [who, hash, options] of pages) {
      if (options.plans) await owner.query('UPDATE plan_settings SET enabled = true');
      if (who !== signedAs) { await signIn(who); signedAs = who; }
      await open(hash, options);
      // TAP-076: the preview of a list, with a unit and a quantity to check.
      if (options.pasted) assert.equal(await evaluate("(() => { const p = document.querySelector('.paste'); p.open = true; const a = p.querySelector('textarea'); a.value = 'Кабель\\tм\\t500\\nЛента\\tрулон\\t1,500'; a.dispatchEvent(new Event('input')); return p.querySelectorAll('tbody tr').length; })()"), 2, 'the preview');
      problems.push(...await runAxe(`${hash} ${JSON.stringify(options)}`));
      const wide = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
      if (wide > 0) problems.push(`${hash} ${JSON.stringify(options)}: wider than the screen by ${wide} px`);
      if (options.plans) await owner.query('UPDATE plan_settings SET enabled = false');
    }
    // The open account menu, the open language list and the open catalog.
    await signIn(buyer);
    await open('#/requests');
    await evaluate("document.getElementById('acc-toggle').click(); true");
    await waitFor("!document.getElementById('acc-panel').hidden", 'account menu');
    problems.push(...await runAxe('account menu'));
    await evaluate("document.getElementById('lang-toggle').click(); true");
    await waitFor("!document.getElementById('lang-list').hidden && document.getElementById('acc-panel').hidden", 'language list');
    problems.push(...await runAxe('language list'));
    await evaluate("document.getElementById('lang-toggle').click(); document.getElementById('catalog-toggle').click(); true");
    await waitFor("document.querySelectorAll('#catalog .catalog-group').length > 3", 'catalog for axe');
    problems.push(...await runAxe('catalog'));
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  // Last: a legal release is global. It is a sample one (synthetic operator), and the test retires it at the end.
  const alternative = await user('alternative');
  const alternativeCompany = await company(alternative, 'Второй поставщик для переговоров', { isBuyer: false, isSupplier: true });
  assert.equal((await call(alternative, 'PUT', `/v1/companies/${alternativeCompany}/supplier-profile`, { categories: ['cables'] })).status, 200);
  const problems = [];
  // The message may come before the list is drawn again, so the button is waited for.
  const click = (scope, text) => waitFor(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope)})].find((x) => x.textContent.trim() === ${JSON.stringify(text)});
    if (!b) return false; b.click(); return true; })()`, `the button "${text}"`);
  const says = (text, ms) => waitFor(`document.getElementById('main').textContent.includes(${JSON.stringify(text)})`, text, ms);
  const form = (selector, script) => evaluate(`(() => { const f = document.querySelector(${JSON.stringify(selector)}); if (!f) throw new Error(${JSON.stringify(selector)}); ${script}; f.requestSubmit(); return true; })()`);
  const narrow = async (hash, name) => {
    await open(hash, { width: 375, lang: 'kk' });
    assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), `no sideways scroll on a phone: ${name}`);
  };
  const smsCode = async () => {
    for (let i = 0; i < 50; i += 1) {
      const [file] = (await readdir(smsFolder)).filter((x) => x.endsWith('.json'));
      if (file) {
        const { text } = JSON.parse(await readFile(join(smsFolder, file), 'utf8'));
        await rm(join(smsFolder, file));
        return /\d{6}/.exec(text)[0];
      }
      await delay(100);
    }
    return assert.fail('no SMS');
  };
  let phone = 77050000000 + (parseInt(randomBytes(4).toString('hex'), 16) % 9000000) * 10;
  const confirmPhone = async () => {
    await form('#lg-mine ~ .code-form, #main form:has([name="phone"])', `f.phone.value = '8${String(phone += 1).slice(1)}'`);
    await waitFor("document.querySelector('#main input[name=\"code\"]')", 'the code field');
    await form('#main form:has(input[name="code"])', `f.code.value = '${await smsCode()}'`);
    await says('Номер подтверждён');
    await says('Этот вход подтверждён вторым фактором.');
  };

  const shown = (await call(buyer, 'POST', requests, { title: `Кабель для списка ${runId}`, categoryCode: 'cables', neededBy: aktobeDate(14),
    offersDueAt: new Date(Date.now() + 3 * day).toISOString(), items: [{ name: 'Кабель ВВГнг-LS 3x2,5', qty: '10', unit: 'm' }] })).body;
  assert.equal((await call(buyer, 'POST', `${requests}/${shown.id}/publish`)).body.status, 'open');
  await check('TAP-051: the texts in the browser - the first page, the cookie note, the footer, sign-up with two separate consents', async () => {
    await signIn(null);
    await open('#/signup');
    assert.deepEqual(await evaluate("[document.querySelectorAll('#main .check').length, document.getElementById('foot-docs').hidden]"), [0, true], 'nothing without a release');
    execFileSync(process.execPath, ['dist/legal/legal-cli.js', 'publish', consentVersion, '--sample'], { env: process.env, stdio: 'pipe' });
    // The public list may be cached for a minute: this one was fetched before the release.
    await send('Network.clearBrowserCache');
    await open('#/public');
    assert.ok(!await evaluate("document.getElementById('main').textContent.includes('Найдите поставщика для вашей компании')"), 'the page of suppliers says nothing to buyers');
    await says('Это приглашение представить предварительные условия, а не обязательство купить.');
    assert.equal(await evaluate("document.querySelectorAll('#foot-docs a').length"), 5, 'rules, privacy, prohibited, reviews, requests');
    // TAP-083: the footer names the owner and the contact; the operator's details stand there only when they are real.
    assert.equal(await evaluate("document.getElementById('foot-contact').textContent"), '© 2026, Simpl Labs. По вопросам работы сайта пишите: simplkz@yahoo.com');
    assert.equal(await evaluate("document.getElementById('foot-operator').hidden"), true, 'invented details are not shown');
    assert.match(await evaluate("(async () => { const { state } = await import(document.querySelector('script[type=module]').src); const { renderFooter } = await import(document.querySelector('script[type=module]').src.replace('app.js', 'legal.js')); const e = document.getElementById('foot-operator'); state.legal.sample = false; renderFooter(); const text = e.hidden ? '' : e.textContent; state.legal.sample = true; renderFooter(); return text; })()"), /^Klick · Оператор: /);
    await waitFor("document.querySelectorAll('#main .cards h2').length > 0", 'the public list');
    const cards = await evaluate("[...document.querySelectorAll('#main .cards h2')].map((x) => x.textContent)");
    assert.ok(cards.length && !cards.some((x) => x.includes(runId)), 'a guest sees the category, not the title');
    assert.equal(await evaluate("document.getElementById('cookie-note').hidden"), false);
    problems.push(...await runAxe('the first page with a release'));
    await click('#cookie-note button', 'Понятно');
    await open('#/public');
    assert.equal(await evaluate("document.getElementById('cookie-note').hidden"), true, 'the note is read once');
    await narrow('#/public', 'the first page');

    await open('#/signup');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#main .check input')].map((x) => [x.name, x.checked])"), [['acceptRules', false], ['acceptSignup', false]], 'two boxes, none ticked');
    assert.ok(await evaluate("[...document.querySelectorAll('#main .consent-doc')].every((x) => x.textContent.length > 500 && x.tabIndex === 0)"), 'the whole texts are on the page');
    problems.push(...await runAxe('sign-up'));
    const email = `web-signup-${runId}@example.test`;
    await form('#main form', `f.email.value = '${email}'; f.password.value = '${randomBytes(12).toString('hex')}'`);
    await waitFor("document.querySelectorAll('#main .error-summary li').length === 3", 'the name and both ticks are asked for');
    problems.push(...await runAxe('sign-up errors'));
    await form('#main form', "f.fullName.value = 'Браузерова Тест Тестовна'; f.fullName.dispatchEvent(new Event('change')); for (const x of f.querySelectorAll('.check input')) x.checked = true");
    await waitFor("document.querySelector('#main a[href*=\"token=\"]')", 'the test link');
    await evaluate("document.querySelector('#main a[href*=\"token=\"]').click(); true");
    await waitFor("location.hash === '#/company/new'", 'signed in');
    const { rows } = await owner.query('SELECT c.kind, c.version, c.lang, c.snapshot FROM user_consents c JOIN users u ON u.id = c.user_id WHERE u.email = $1 ORDER BY 1', [email]);
    assert.deepEqual(rows.map((x) => [x.kind, x.version, x.lang]), [['rules', consentVersion, 'ru'], ['signup', consentVersion, 'ru']]);
    assert.match(rows[1].snapshot, /Браузерова Тест Тестовна/);
    // In English the approved Russian text is shown, and that is said.
    await signIn(null);
    await open('#/signup', { lang: 'en' });
    await says('The document is available in Russian and Kazakh.');
    await open('#/docs/rules', { lang: 'kk' });
    assert.ok(await evaluate("document.querySelectorAll('#main .doc h2').length > 5 && document.querySelector('#main .doc').lang === 'kk'"));
    problems.push(...await runAxe('the Rules'));
    await narrow('#/docs/privacy', 'the Policy');
    await narrow('#/signup', 'sign-up');
    // A request about personal data without an account.
    await open('#/privacy-request');
    await form('#main form', "f.message.value = 'Мой ИИН 850101300123, проверьте'; f.replyTo.value = 'guest@example.test'");
    await says('Не указывайте ИИН и номера документов.');
    await form('#main form', "f.message.value = 'Проверьте, есть ли у вас мои данные'");
    await says('Сохраните номер.');
  });

  // The people from the checks above signed up before the release: each accepts the texts, confirms a phone and becomes the contact.
  const ready = async (who, name) => {
    await signIn(who);
    await open('#/');
    await waitFor("location.hash === '#/privacy'", 'the texts come before the work');
    await waitFor("document.querySelector('#main input[name=\"fullName\"]')", 'the page');
    await form('#main form:has([name="fullName"])', `f.fullName.value = '${name}'`);
    for (const left of [2, 1]) {
      await waitFor(`document.querySelectorAll('#main form:has([name="accept"])').length === ${left} && [...document.querySelectorAll('#main input[name="accept"]')].every((x) => !x.checked)`, `${left} texts to accept`);
      if (left === 2) problems.push(...await runAxe('texts to accept'));
      await form('#main form:has([name="accept"])', 'f.accept.checked = true');
    }
    await waitFor("!document.getElementById('lg-accept') && document.getElementById('lg-factor')", 'nothing to accept');
    await confirmPhone();
    await open('#/company');
    await click('#contact-person summary', 'Назначить себя контактом');
    await waitFor("document.querySelector('#contact-person input[name=\"contactConsent\"]')", 'the consent of the contact person');
    problems.push(...await runAxe('becoming the contact person'));
    await form('#contact-person form', 'f.contactConsent.checked = true');
    await says('Вы назначены контактным лицом.');
  };

  await check('TAP-051: people who signed up before accept the texts, confirm a phone by SMS and become contact persons themselves', async () => {
    await ready(supplier, 'Поставщиков Браузер');
    await ready(buyer, 'Покупателев Браузер');
    await ready(alternative, 'Конкурентов Браузер');
    await signIn(buyer);
    await narrow('#/privacy', 'personal data');
    await narrow('#/company', 'the company');
    await open('#/team');
    await says('Создайте одноразовую ссылку');
    assert.equal(await evaluate("Boolean(document.querySelector('[name=\"inviteEmail\"]'))"), false, 'a colleague is never typed in');
    await form('#main form:has([name="asContact"])', 'f.asContact.checked = true');
    await waitFor("document.getElementById('invite-link')?.value.includes('#/invite/')", 'the one-time link');
    problems.push(...await runAxe('the team with an invitation link'));
  });

  await check('TAP-089: the same under a legal release: the consents are given anew', () => offerDraft('f.offerConsent.checked = true; f.preliminary.checked = true;'));
  await check('TAP-102: the same seven revisions under a legal release', () => offerChain('f.offerConsent.checked = true; f.preliminary.checked = true;'));
  await check('TAP-051: two preliminary offers, mobile comparison, contact isolation and withdrawal', async () => {
    await evaluate('window.confirm = () => true; true');
    await signIn(buyer);
    await open('#/requests/new', { lang: 'kk', width: 360 });
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await click('#main form button[type="button"]', 'Позиция қосу');
    const title = `Келіссөзге арналған кабель ${runId}`;
    await evaluate(`(() => {
      const f = document.querySelector('#main form');
      f.title.value = ${JSON.stringify(title)};
      f.categoryCode.value = 'cables';
      for (const [i, item] of [...f.querySelectorAll('[data-item]')].entries()) {
        item.querySelector('[name=name]').value = 'Кабель ВВГнг-LS ' + 'КГ3x4'.repeat(12) + (i + 1);
        item.querySelector('[name=qty]').value = '10';
        item.querySelector('[name=unit]').value = 'm';
      }
      f.querySelector('button[value=publish]').click();
      return true;
    })()`);
    await says('Өтінім жарияланды.');
    const next = (await call(buyer, 'GET', requests)).body.items.find((r) => r.title === title);
    assert.equal(next?.status, 'open');
    await signIn(supplier);
    await open(`#/feed/${next.id}`, { width: 360 });
    await form('#main form:has([name="question"])', "f.question.value = 'Нужна ли резка кабеля на отрезки?'");
    await says('Вопрос отправлен покупателю.');
    const offerSelector = '#offer-form-h ~ .panel form';
    await waitFor(`document.querySelector('${offerSelector} [name="offerConsent"]')`, 'the text for this offer');
    await form(offerSelector, "for (const x of f.querySelectorAll('[name=price]')) x.value = '500'");
    await waitFor(`document.querySelectorAll('${offerSelector} .error-summary li').length === 2`, 'both ticks are asked for');
    problems.push(...await runAxe('the offer form'));
    assert.equal(await evaluate(`document.querySelector('${offerSelector} button[type="submit"]').textContent`), 'Отправить предварительные условия');
    await form(offerSelector, 'f.leadDays.value = 1; f.offerConsent.checked = true; f.preliminary.checked = true');
    await waitFor("document.getElementById('my-offer-h')", 'the offer is sent');

    await signIn(alternative);
    await open(`#/feed/${next.id}`, { lang: 'kk', width: 360 });
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true, 'Kazakh supplier form fits');
    await waitFor(`document.querySelector('${offerSelector} [name="offerConsent"]')`, 'the Kazakh consent');
    await form(offerSelector, `
      const [first, second] = f.querySelectorAll('[data-line]');
      first.querySelector('[name=price]').value = '300';
      first.querySelector('[name=availability]').value = 'to_order';
      second.querySelector('[name=availability]').value = 'unavailable';
      f.leadDays.value = 7; f.offerConsent.checked = true; f.preliminary.checked = true
    `);
    await waitFor("document.getElementById('my-offer-h')", 'the alternative offer is sent');

    await signIn(buyer);
    for (const [lang, orderTotal, orderLead, stock, backorder, unavailable] of [
      ['ru', 'Сначала дешевле', 'Сначала быстрее', 'В наличии', 'Под заказ', 'Недоступно'],
      ['kk', 'Алдымен арзаны', 'Алдымен жылдамы', 'Қоймада бар', 'Тапсырыс бойынша', 'Қолжетімсіз'],
    ]) {
      await open(`#/requests/${next.id}`, { lang, width: 360 });
      await waitFor("document.querySelector('.price-grid tbody')", 'the mobile comparison');
      assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `buyer layout: ${lang}`);
      const buttonOrder = () => evaluate("[...document.querySelectorAll('button[data-talks]')].map((b) => b.dataset.talks)");
      await click('.comparison-sort button', orderTotal);
      assert.deepEqual(await buttonOrder(), ['2', '1'], 'the partial offer costs less');
      await click('.comparison-sort button', orderLead);
      assert.deepEqual(await buttonOrder(), ['1', '2'], 'the complete offer is faster');
      const cells = await evaluate("[...document.querySelectorAll('.price-grid tbody td')].map((x) => x.textContent)");
      assert.ok(cells[0].includes('500') && cells[0].includes(stock));
      assert.ok(cells[1].includes('300') && cells[1].includes(backorder));
      assert.equal(cells[3], unavailable);
    }
    await open(`#/requests/${next.id}`, { width: 360 });
    await form('#main form:has([name="answer"])', "f.answer.value = 'Нет, целыми бухтами.'");
    await says('Ответ отправлен.');
    assert.equal(await evaluate("Boolean(document.querySelector('.select-form, .alloc-form'))"), false, 'no final selection any more');
    await click('#main button[data-talks="1"]', 'Открыть контакты для переговоров');
    await waitFor("document.querySelector('dialog[open] input[name=\"talksConsent\"]')", 'the consent for this supplier');
    const words = await evaluate("document.querySelector('dialog[open]').textContent");
    assert.match(words, /Это не принятие оферты, не оформление заказа и не заключение договора/);
    assert.ok(words.includes(next.publicNo), 'the request is named in the text');
    problems.push(...await runAxe('the dialog before contacts open'));
    // One line only: the text is made anew for it, with an empty checkbox.
    await evaluate("(() => { const f = document.querySelector('dialog[open] form'); f.talksConsent.checked = true; for (const x of f.querySelectorAll('[name=talksLine]')) x.click(); return true; })()");
    await waitFor("!document.querySelector('dialog[open] input[name=talksConsent]')", 'no consent for an empty selection');
    await form('dialog[open] form', '');
    await waitFor("document.querySelectorAll('dialog[open] .error-summary li').length === 1", 'only the missing lines are reported');
    await evaluate("document.querySelector('dialog[open] [name=talksLine]').click(); true");
    await waitFor("document.querySelector('dialog[open] input[name=\"talksConsent\"]')?.checked === false", 'another choice, another text');
    await form('dialog[open] form', 'f.talksConsent.checked = true');
    await says('Контакты открыты. Согласуйте условия напрямую.');
    await click('#talks-h ~ .cards button', 'Показать контакты');
    await says('Поставщиков Браузер');
    problems.push(...await runAxe('open contacts'));
    const disclosures = (await call(buyer, 'GET', `${requests}/${next.id}/disclosures`)).body.items;
    assert.equal(disclosures.length, 1);
    assert.equal(disclosures[0].status, 'CONTACTS_OPENED');
    const otherBase = `/v1/companies/${alternativeCompany}`;
    assert.deepEqual((await call(alternative, 'GET', `${otherBase}/requests/${next.id}/disclosures`)).body.items, []);
    assert.equal((await call(alternative, 'POST', `${otherBase}/disclosures/${disclosures[0].id}/view`)).status, 404);
    await signIn(alternative);
    for (const lang of ['ru', 'kk']) {
      await open(`#/feed/${next.id}`, { lang, width: 360 });
      assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true, `other supplier layout: ${lang}`);
      assert.equal(await evaluate("Boolean(document.querySelector('#talks-h'))"), false);
      assert.doesNotMatch(await evaluate("document.getElementById('main').textContent"), /Покупателев Браузер|Поставщиков Браузер/);
    }
    await signIn(supplier);
    await open(`#/feed/${next.id}`, { lang: 'kk', width: 360 });
    await says('Нет, целыми бухтами.');
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await click('#talks-h ~ .cards button', 'Байланыс деректерін көрсету');
    await says('Покупателев Браузер');
    await narrow(`#/feed/${next.id}`, 'the supplier\'s request');
    // The supplier sees the views and withdraws; the buyer is told and sees no contact.
    await open('#/privacy');
    await says('получатель посмотрел контакт');
    problems.push(...await runAxe('personal data with a history'));
    await evaluate('window.confirm = () => true; true');
    await evaluate(`(() => { const card = [...document.querySelectorAll('#lg-consents ~ .cards > li')].find((x) => x.textContent.includes('${next.publicNo}'));
      [...card.querySelectorAll('button')].find((x) => x.textContent === 'Отозвать согласие').click(); return true; })()`);
    await says('Согласие отозвано.');
    await signIn(buyer);
    await open('#/notifications');
    await says('Согласие на контакты отозвано, прекратите их использовать');
    await open(`#/requests/${next.id}`);
    await says('Раскрытие отозвано');
    assert.equal(await evaluate("[...document.querySelectorAll('#talks-h ~ .cards button')].some((x) => x.textContent === 'Показать контакты')"), false);
    assert.ok(!(await evaluate("document.getElementById('main').textContent")).includes('Поставщиков Браузер'), 'the contact is gone');
    problems.push(...await runAxe('withdrawn contacts'));
    await narrow(`#/requests/${next.id}`, 'the buyer\'s request');
  });

  await check('TAP-051: the person responsible for personal data answers a request; the author sees the answer', async () => {
    await signIn(buyer);
    await open('#/privacy');
    await form('#main form:has([name="kind"])', "f.kind.value = 'access'; f.message.value = 'Пришлите сведения о моих данных'");
    await says('О статусе сообщим в кабинете.');
    await signIn(moderator);
    await open('#/moderation/privacy');
    await says('только ответственному за персональные данные');
    const { rows: [{ email }] } = await owner.query('SELECT email FROM users WHERE id = $1', [moderator.id]);
    execFileSync(process.execPath, ['dist/legal/privacy-cli.js', 'officer', 'grant', email], { env: process.env, stdio: 'pipe' });
    await open('#/moderation/privacy');
    await says('Пришлите сведения о моих данных');
    problems.push(...await runAxe('the privacy queue'));
    await narrow('#/moderation/privacy', 'the privacy queue');
    await open('#/moderation/privacy');
    await evaluate(`(() => { const s = [...document.querySelectorAll('#main section')].find((x) => x.textContent.includes('Пришлите сведения о моих данных'));
      const f = s.querySelector('form'); f.answer.value = 'Сведения показаны в разделе «Персональные данные».'; f.requestSubmit(); return true; })()`);
    await says('Решение сохранено');
    await signIn(buyer);
    await open('#/privacy');
    await says('Сведения показаны в разделе «Персональные данные».');
    for (const [who, hash, options] of [[buyer, '#/privacy', { lang: 'kk' }], [buyer, '#/company', { lang: 'en' }], [supplier, '#/reviews', {}], [moderator, '#/moderation/reports', {}]]) {
      await signIn(who);
      await open(hash, options);
      problems.push(...await runAxe(`${hash} ${JSON.stringify(options)} with a release`));
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });
} finally {
  await chrome?.close();
  api.kill();
  if (ownerConnected) {
    await owner.query('UPDATE consent_editions SET retired_at = now() WHERE version = $1 AND retired_at IS NULL', [consentVersion]).catch(() => {});
    await owner.query('UPDATE legal_releases SET retired_at = now() WHERE version = $1 AND retired_at IS NULL', [consentVersion]).catch(() => {});
  }
  await owner.end().catch(() => {});
  for (const folder of [mailFolder, smsFolder]) await rm(folder, { recursive: true, force: true }).catch(() => {});
}
console.log(`rfq-web in a browser: ${passed} checks passed`);
