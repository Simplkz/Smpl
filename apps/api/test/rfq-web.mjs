// D1 / TAP-031: the request interface apps/rfq-web. Checks the files (every text in ru, kk and en, no markup built
// from strings, plain hyphens) and how the API serves them (strict CSP, only listed files, fonts).
// The interface itself was walked through by hand on synthetic data (docs/CURRENT_STATUS.md).
// Starts the built API itself. Needs DATABASE_URL (smpl_app) for the API to start.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '../../rfq-web');
const port = Number(process.env.SMPL_RFQ_WEB_TEST_PORT ?? 3019);
const origin = `http://127.0.0.1:${port}`;
let passed = 0;
async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}

const { T, LANGS, FIELD_LABELS } = await import(pathToFileURL(join(root, 'i18n.js')).href);
const app = readFileSync(join(root, 'app.js'), 'utf8') + readFileSync(join(root, 'legal.js'), 'utf8') + readFileSync(join(root, 'cabinet.js'), 'utf8');
const { W, W_FIELDS } = await import(pathToFileURL(join(root, 'wholesale-i18n.js')).href);
const ws = readFileSync(join(root, 'wholesale.js'), 'utf8');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const css = readFileSync(join(root, 'app.css'), 'utf8');

await check('every text has Russian, Kazakh and English, with plain hyphens only', async () => {
  assert.deepEqual(LANGS, ['ru', 'kk', 'en']);
  assert.deepEqual(Object.keys(W).filter((key) => T[key]), [], 'Wholesale texts do not replace the common ones');
  for (const [key, row] of [...Object.entries(T), ...Object.entries(W)]) {
    assert.equal(row.length, 3, key);
    for (const text of row) {
      assert.ok(typeof text === 'string' && text.trim(), `${key}: empty text`);
      assert.doesNotMatch(text, /[–—]/, `${key}: a long dash`);
    }
  }
  // Kazakh texts are Kazakh: at least some of them use the letters Russian does not have.
  assert.ok(Object.values(T).filter(([, kk]) => /[әғқңөұүһі]/i.test(kk)).length > 100, 'Kazakh texts');
  for (const label of Object.values(FIELD_LABELS)) assert.ok(T[label], `field label ${label}`);
  for (const [name, label] of Object.entries(W_FIELDS)) assert.ok(W[label] && !FIELD_LABELS[name], `Wholesale field label ${name}`);
});

await check('the interface uses only defined texts and builds no markup from strings', async () => {
  const used = new Set([...app.matchAll(/\bt\('([A-Za-z_]+)'/g)].map((m) => m[1]));
  assert.ok(used.size > 150, 'texts are looked up');
  assert.deepEqual([...used].filter((key) => !T[key]), [], 'unknown text keys');
  assert.deepEqual([...ws.matchAll(/\bt\('([A-Za-z_]+)'/g)].map((m) => m[1]).filter((key) => !T[key] && !W[key]), [], 'unknown Wholesale text keys');
  for (const pattern of [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /\beval\(/, /new Function/]) {
    assert.doesNotMatch(app + ws, pattern, String(pattern));
  }
  for (const match of html.matchAll(/data-t="([A-Za-z]+)"/g)) assert.ok(T[match[1]], match[1]);
  assert.doesNotMatch(html, /<script>(?!\s*<\/script>)|\son[a-z]+=|style=/, 'no inline script, handler or style');
  assert.doesNotMatch(app + ws + html + css, /[–—]/, 'no long dash in the interface files');
  // Accessibility basics fixed in the files: skip link, live region, the account menu (TAP-037), focus outline.
  assert.match(html, /class="skip" href="#main"/);
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, /<div class="acc" id="account"><\/div>/, 'account menu container');
  assert.match(css, /:focus-visible \{ outline: 3px solid var\(--brand\)/);
  assert.doesNotMatch(css, /gradient\(|@keyframes|animation|transition/, 'design v5: flat and still');
});

const output = [];
const api = spawn(process.execPath, ['dist/main.js'], {
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, RFQ_WEB_DEV: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
api.stdout.on('data', (chunk) => output.push(chunk));
api.stderr.on('data', (chunk) => output.push(chunk));
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(origin + '/health/live').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }

  await check('the API serves the page with a strict policy', async () => {
    const response = await fetch(origin + '/app');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    const policy = response.headers.get('content-security-policy');
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /script-src 'self';/);
    assert.match(policy, /connect-src 'self';/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.doesNotMatch(policy, /unsafe|https?:|\*/, 'nothing inline, no other hosts');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(await response.text(), html);
  });

  await check('only the listed files and fonts are served', async () => {
    for (const [name, type] of [['app.js', /^text\/javascript/], ['i18n.js', /^text\/javascript/], ['legal.js', /^text\/javascript/], ['cabinet.js', /^text\/javascript/], ['app.css', /^text\/css/], ['chevron.svg', /^image\/svg\+xml/]]) {
      const response = await fetch(`${origin}/app/${name}`);
      assert.equal(response.status, 200, name);
      assert.match(response.headers.get('content-type'), type, name);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    }
    for (const name of ['inter-cyrillic.woff2', 'inter-cyrillic-ext.woff2', 'inter-latin.woff2']) {
      const response = await fetch(`${origin}/app/fonts/${name}`);
      assert.equal(response.status, 200, name);
      assert.match(response.headers.get('content-type'), /^font\/woff2/);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2', `${name} is a font file, not text`);
      assert.ok(bytes.equals(readFileSync(join(root, '..', 'tap-web', 'public', 'fonts', name))), `${name} is served unchanged`);
    }
    // TAP-059: this server runs without Wholesale, so its screens are not served and the page is not told about it.
    assert.equal((await (await fetch(`${origin}/v1/public/legal`)).json()).modules, undefined);
    for (const path of ['/app/wholesale.js', '/app/wholesale-i18n.js', '/app/index.html', '/app/README.md', '/app/..%2Fapi%2Fpackage.json', '/app/fonts/inter-OFL.txt', '/app/fonts/x.woff2']) {
      assert.equal((await fetch(origin + path)).status, 404, path);
    }
  });

  await check('the old Smpl cabinet is closed: the root leads to the Proffer interface', async () => {
    for (const path of ['/', '/?lang=kk']) {
      const response = await fetch(origin + path, { redirect: 'manual' });
      assert.equal(response.status, 302, path);
      assert.equal(response.headers.get('location'), '/app/', path);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(await response.text(), /Кабинет компании|Корзина|Мои заказы/);
    }
    for (const path of ['/catalog', '/cart', '/orders']) assert.equal((await fetch(origin + path, { redirect: 'manual' })).status, 404, path);
  });
} finally {
  api.kill();
}
console.log(`rfq-web: ${passed} checks passed`);
