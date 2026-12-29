// TAP-111: Klick on the screen of a phone, in a real browser (headless Chrome, no extra driver): the browser agrees to install it,
// the "no connection" page opens when the server is gone, and nothing from the cabinet is kept on the device.
// Synthetic data only; local database only. Starts the built API itself. INSTALL_SHOTS=<folder> also saves pictures.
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
const port = Number(process.env.SMPL_INSTALL_TEST_PORT ?? 3052);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.INSTALL_SHOTS;
const web = join(import.meta.dirname, '../../rfq-web');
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
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`install-${randomUUID().slice(0, 8)}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), id]);
  const made = await fetch(apiUrl + '/v1/companies', { method: 'POST', headers: { Origin: origin, Cookie: `smpl_session=${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ legalName: 'Склад на телефоне', businessType: 'TOO', isBuyer: true, isSupplier: false, cityCode: 'aktobe' }) });
  assert.equal(made.status, 201);

  await check('the description, the icons, the worker and its page are served as they are', async () => {
    const get = (name) => fetch(`${apiUrl}/app/${name}`);
    const manifest = await get('manifest.webmanifest');
    assert.match(manifest.headers.get('content-type'), /^application\/manifest\+json/);
    const about = await manifest.json();
    assert.deepEqual([about.name, about.start_url, about.scope, about.display], ['Klick', '/app/', '/', 'standalone']);
    for (const [path, size] of [...about.icons.map((x) => [x.src, Number(x.sizes.split('x')[0])]), ['/app/icon-180.png', 180]]) {
      const response = await fetch(apiUrl + path), bytes = Buffer.from(await response.arrayBuffer());
      assert.deepEqual([response.status, response.headers.get('content-type'), bytes.subarray(1, 4).toString('latin1'), bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [200, 'image/png', 'PNG', size, size], path);
    }
    const worker = await get('sw.js');
    assert.match(worker.headers.get('content-type'), /^text\/javascript/);
    assert.equal(worker.headers.get('cache-control'), 'no-cache', 'a new worker is found at the next visit');
    assert.match((await get('offline.html')).headers.get('content-security-policy'), /default-src 'none'/);
    assert.match((await fetch(apiUrl + '/app')).headers.get('content-security-policy'), /manifest-src 'self'; worker-src 'self'/);
  });

  await check('a changed "no connection" page comes with a new number in the worker', async () => {
    const files = ['offline.html', 'offline.css', 'offline.js'].map((name) => readFileSync(join(web, name), 'utf8').replaceAll('\r\n', '\n')).join('\0');
    const name = /const CACHE = '([^']+)'/.exec(readFileSync(join(web, 'sw.js'), 'utf8'))[1];
    // Changed the page? Raise the number in sw.js and write both here.
    assert.deepEqual([name, createHash('sha256').update(files).digest('hex').slice(0, 16)], ['klick-offline-1', 'b2f65c7b36c6173d']);
  });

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
  // The browser may offer the installation at any moment; the checks below use an offer of their own.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: "addEventListener('beforeinstallprompt', (e) => { if (e.isTrusted) { e.preventDefault(); e.stopImmediatePropagation(); } })" });
  await size(360);

  await check('the browser agrees to install it, with the strict policy on', async () => {
    await open('/app/?lang=ru#/public');
    await waitFor("navigator.serviceWorker.controller?.scriptURL.endsWith('/app/sw.js')", 'the worker takes the page');
    const { errors } = await send('Page.getAppManifest');
    assert.deepEqual(errors, []);
    const { installabilityErrors } = await send('Page.getInstallabilityErrors');
    // The test browser runs as a guest window; every other reason is ours.
    assert.deepEqual(installabilityErrors.map((x) => x.errorId).filter((x) => x !== 'in-incognito'), []);
  });

  await check('one line in the account menu leads to the steps; the button is there when the browser has its own window', async () => {
    await evaluate("document.getElementById('acc-toggle').click()");
    assert.equal(await evaluate(`document.querySelector('#acc-panel a[href="#/install"]').textContent`), 'Klick на телефоне');
    await evaluate(`document.querySelector('#acc-panel a[href="#/install"]').click()`);
    await waitFor("document.querySelectorAll('ol.install-steps').length === 2", 'the steps');
    await evaluate(`(() => { const e = new Event('beforeinstallprompt', { cancelable: true }); window.asked = 0; e.prompt = async () => { window.asked += 1; }; e.userChoice = Promise.resolve({ outcome: 'dismissed' }); dispatchEvent(e); window.stopped = e.defaultPrevented; })()`);
    await waitFor("document.getElementById('install-now')", 'the button');
    assert.equal(await evaluate('window.stopped'), true, 'the browser shows no banner of its own');
    for (const code of ['ru', 'kk', 'en']) {
      await lang(code);
      for (const width of [360, 1280]) {
        await size(width);
        await open('/app/#/install');
        await waitFor(`document.documentElement.lang === '${code}' && document.querySelectorAll('ol.install-steps').length === 2`, 'the page');
        await evaluate(`(() => { const e = new Event('beforeinstallprompt', { cancelable: true }); window.asked = 0; e.prompt = async () => { window.asked += 1; }; e.userChoice = Promise.resolve({ outcome: 'dismissed' }); dispatchEvent(e); })()`);
        await waitFor("document.getElementById('install-now')", 'the button');
        await tidy(`${code} ${width}`);
        await shot(`install-${width}-${code}`);
      }
    }
    await evaluate("document.getElementById('install-now').click()");
    await waitFor("window.asked === 1 && !document.getElementById('install-now')", 'the window was asked for once');
    await size(360);
  });

  await check('opened from the icon it does not offer itself again', async () => {
    await lang('ru');
    // This browser cannot pretend to be a window without a bar, so the page is told the way an iPhone tells it.
    const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(navigator, 'standalone', { value: true })" });
    await open('/app/#/install');
    await waitFor("document.body.innerText.includes('уже установлен')", 'the note');
    assert.equal(await evaluate(`document.querySelectorAll('#acc-panel a[href="#/install"], ol.install-steps').length`), 0);
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  });

  await check('after work in the cabinet the device keeps only the three files of the "no connection" page', async () => {
    await send('Network.setCookie', { name: 'smpl_session', value: token, url: origin, httpOnly: true });
    for (const path of ['#/requests', '#/company', '#/notifications']) {
      await open('/app/' + path);
      await waitFor("document.querySelector('#main h1') && !document.body.classList.contains('is-starting')", path);
    }
    assert.match(await evaluate('document.body.textContent'), /Склад на телефоне/); // in the menu on a phone (TAP-182)
    assert.deepEqual(await evaluate(`(async () => { const all = []; for (const name of await caches.keys()) for (const x of await (await caches.open(name)).keys()) all.push(name + ' ' + new URL(x.url).pathname); return all.sort(); })()`),
      ['klick-offline-1 /app/offline.css', 'klick-offline-1 /app/offline.html', 'klick-offline-1 /app/offline.js']);
  });

  await check('the server is gone: a clear page in three languages, no data of the company, and the way back to the same place', async () => {
    await stopApi();
    for (const [code, words] of [['ru', 'Нет связи'], ['kk', 'Байланыс жоқ'], ['en', 'No connection']]) {
      await lang(code);
      for (const width of [360, 1280]) {
        await size(width);
        await open('/app/#/notifications');
        await waitFor(`document.getElementById('title')?.textContent === '${words}'`, 'the page without a connection');
        assert.doesNotMatch(await evaluate('document.body.textContent'), /Склад/);
        assert.equal(await evaluate("getComputedStyle(document.getElementById('again')).backgroundColor"), 'rgb(223, 245, 50)', 'with its styles');
        await tidy(`offline ${code} ${width}`);
        await shot(`offline-${width}-${code}`);
      }
    }
    await startApi();
    await evaluate("document.getElementById('again').click()");
    await waitFor("location.hash === '#/notifications' && document.querySelector('#main h1') && !document.getElementById('again')", 'back in the cabinet');
  });

  console.log(`Install: ${passed} checks passed`);
} finally {
  await chrome?.close();
  await stopApi();
  await owner.end();
}
