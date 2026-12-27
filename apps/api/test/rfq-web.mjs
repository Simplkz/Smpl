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
const app = readFileSync(join(root, 'app.js'), 'utf8') + readFileSync(join(root, 'invites.js'), 'utf8') + readFileSync(join(root, 'deals.js'), 'utf8') + readFileSync(join(root, 'legal.js'), 'utf8') + readFileSync(join(root, 'cabinet.js'), 'utf8') + readFileSync(join(root, 'service.js'), 'utf8') + readFileSync(join(root, 'paste.js'), 'utf8') + readFileSync(join(root, 'research.js'), 'utf8') + readFileSync(join(root, 'prices.js'), 'utf8') + readFileSync(join(root, 'plans.js'), 'utf8') + readFileSync(join(root, 'dock.js'), 'utf8') + readFileSync(join(root, 'analytics.js'), 'utf8');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const css = readFileSync(join(root, 'app.css'), 'utf8');

await check('every text has Russian, Kazakh and English, with plain hyphens only', async () => {
  assert.deepEqual(LANGS, ['ru', 'kk', 'en']);
  for (const [key, row] of Object.entries(T)) {
    assert.equal(row.length, 3, key);
    for (const text of row) {
      assert.ok(typeof text === 'string' && text.trim(), `${key}: empty text`);
      assert.doesNotMatch(text, /[–—]/, `${key}: a long dash`);
    }
  }
  // Kazakh texts are Kazakh: at least some of them use the letters Russian does not have.
  assert.ok(Object.values(T).filter(([, kk]) => /[әғқңөұүһі]/i.test(kk)).length > 100, 'Kazakh texts');
  for (const label of Object.values(FIELD_LABELS)) assert.ok(T[label], `field label ${label}`);
});

await check('the interface uses only defined texts and builds no markup from strings', async () => {
  const used = new Set([...app.matchAll(/\bt\('([A-Za-z_]+)'/g)].map((m) => m[1]));
  assert.ok(used.size > 150, 'texts are looked up');
  assert.deepEqual([...used].filter((key) => !T[key]), [], 'unknown text keys');
  for (const pattern of [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /\beval\(/, /new Function/]) {
    assert.doesNotMatch(app, pattern, String(pattern));
  }
  for (const match of html.matchAll(/data-t="([A-Za-z]+)"/g)) assert.ok(T[match[1]], match[1]);
  assert.doesNotMatch(html, /<script>(?!\s*<\/script>)|\son[a-z]+=|style=/, 'no inline script, handler or style');
  assert.doesNotMatch(app + html + css, /[–—]/, 'no long dash in the interface files');
  // Accessibility basics fixed in the files: skip link, live region, the account menu (TAP-037), focus outline.
  assert.match(html, /class="skip" href="#main"/);
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, /<div class="acc" id="account"><\/div>/, 'account menu container');
  assert.match(css, /:focus-visible \{ outline: 3px solid var\(--brand\)/);
  assert.doesNotMatch(css, /gradient\(|@keyframes|animation|transition/, 'design v5: flat and still');
  // TAP-091: enough contrast and light weights.
  const colour = Object.fromEntries([...css.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
  const light = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  for (const [a, b, least] of [['ink', 'bg', 7], ['ink-2', 'fill', 4.5], ['muted', 'bg', 4.5], ['muted', 'surface-3', 4.5], ['muted', 'brand-soft', 4.5], ['brand', 'brand-soft', 4.5], ['on-fill', 'fill', 4.5], ['on-fill', 'fill-hover', 4.5],
    ['on-dark', 'dark', 4.5], ['ok', 'ok-bg', 4.5], ['err', 'err-bg', 4.5], ['warn-ink', 'warn-bg', 4.5], ['control', 'bg', 3]]) {
    const [x, y] = [light(colour[a]), light(colour[b])].sort((p, q) => q - p);
    assert.ok((x + 0.05) / (y + 0.05) >= least, `${a} on ${b}`);
  }
  const weights = [...css.replace(/@font-face[^}]*\}/g, '').matchAll(/font-weight:\s*(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(Math.max(...weights) <= 500, 'weights of 500 at most');
});

await check('TAP-104: prices from a table: headings in any order, no guesses, unclear rows are named', async () => {
  const { parsePrices, readDate, readMinor, readQty } = await import(pathToFileURL(join(root, 'prices.js')).href);
  const units = [{ code: 'm', name: { ru: 'м', kk: 'м', en: 'm' } }, { code: 'pcs', name: { ru: 'шт', kk: 'дана', en: 'pcs' } }];
  const usual = { kind: 'offer', unit: 'm', vat: 'unknown', delivery: 'unknown', match: 'unknown' };
  const read = (text) => parsePrices(text, units, usual, '2026-12-27');
  assert.deepEqual(read('Цена;Поставщик;Дата;НДС\n"1 250,50";"ТЕСТ ""А""; склад";01.12.2026;без НДС').rows,
    [{ kind: 'offer', source: 'ТЕСТ "А"; склад', date: '2026-12-01', priceMinor: '125050', qty: '1', unit: 'm', vat: 'excluded', delivery: 'unknown', match: 'unknown' }]);
  assert.deepEqual(read('Прайс\t2026-12-01\t500 ₸\t10\tдана\tдоговор\tвключен\tс доставкой\tаналог\tбухта').rows[0],
    { kind: 'contract', source: 'Прайс', date: '2026-12-01', priceMinor: '50000', qty: '10', unit: 'pcs', vat: 'included', delivery: 'included', match: 'analog', note: 'бухта' });
  // a future date, no such day, no price, a zero, an unknown unit, an unknown word: each is left out
  const wrong = read(['A1\t2026-12-28\t5', 'A2\t31.02.2026\t5', 'A3\t2026-12-01\tпо запросу', 'A4\t2026-12-01\t0', 'A5\t2026-12-01\t5\t1\tрулон', 'A6\t2026-12-01\t5\t1\tм\tслух', '', 'A8\t2026-12-01\t5'].join('\n'));
  assert.deepEqual([wrong.bad, wrong.rows.map((x) => x.source)], [[1, 2, 3, 4, 5, 6], ['A8']]);
  assert.deepEqual(read(''), { rows: [], bad: [] });
  assert.deepEqual([readDate('1.2.2026'), readDate('2026-13-01'), readMinor('12,345'), readMinor('0,5'), readQty('0,125'), readQty('-1')], ['2026-02-01', null, null, '50', '0.125', null]);
});

await check('TAP-076: a list from Excel is read, and what is unclear is left to the buyer', async () => {
  const { parseItems, readQty, splitCells } = await import(pathToFileURL(join(root, 'paste.js')).href);
  const units = [['pcs', 0, 'шт', 'дана'], ['m', 2, 'м', 'м'], ['kg', 3, 'кг', 'кг'], ['pack', 0, 'уп', 'қаптама'], ['job', 0, 'услуга', 'қызмет'], ['hour', 1, 'ч', 'сағ'], ['m2', 2, 'м²', 'м²']]
    .map(([code, scale, ru, kk]) => ({ code, scale, name: { ru, kk, en: code } }));
  const short = (text) => parseItems(text, units).items.map((x) => [x.name, x.qty, x.unit]);
  const full = parseItems('Смета цеха\r\n№ п/п\tНаименование товара\tЕд. изм.\tКол-во\tЦена, тг\tГОСТ\r\n1\t2\t3\t4\t5\t6\r\n\tЭлектрика\t\t\t\t\r\n1\tКабель ВВГнг 3х2,5\tпог. м\t1\u00a0500,50\t520\t31996\r\n2\tАвтомат "С16"\tшт.\t40\t1850\t\r\n3\tЛента\tрулон\t10\t300\t\r\n4\tБолт\tкг\t1,500\t900\t\r\n\tИтого:\t\t\t99999\t\r\n', units);
  assert.deepEqual(full.items.map((x) => [x.name, x.qty, x.unit, x.qtyNote, x.unitNote, x.specs]), [
    ['Кабель ВВГнг 3х2,5', '1500.5', 'm', undefined, undefined, 'ГОСТ 31996'], ['Автомат "С16"', '40', 'pcs', undefined, undefined, undefined],
    ['Лента', '10', '', undefined, 'рулон', undefined], ['Болт', '', 'kg', '1,500', undefined, undefined]]);
  assert.deepEqual(full.ignored, ['Цена, тг'], 'a price is never taken');
  assert.deepEqual(full.skipped, ['Смета цеха', '1 2 3 4 5 6', 'Электрика', 'Итого: 99999']);
  // Without headings: with the number of the line, the unit before or after the quantity, a price beside.
  assert.deepEqual(short('1\tКабель\tм\t500\n2\tРозетка\tшт\t20'), [['Кабель', '500', 'm'], ['Розетка', '20', 'pcs']]);
  assert.deepEqual(short('Кабель\t500\tм\t520\nРозетка\t20\tшт\t900'), [['Кабель', '500', 'm'], ['Розетка', '20', 'pcs']]);
  assert.deepEqual(short('Кабель\t500 м\nРозетка\t20 шт'), [['Кабель', '500', 'm'], ['Розетка', '20', 'pcs']]);
  assert.deepEqual(short('Кабель;500;м\nРозетка;20;шт'), [['Кабель', '500', 'm'], ['Розетка', '20', 'pcs']]);
  assert.deepEqual(short('Атауы\tСаны\tӨлшем бірлігі\nБояу\t12,5\tкг'), [['Бояу', '12.5', 'kg']]);
  assert.deepEqual(short('Кабель\nРозетка'), [['Кабель', '', 'pcs'], ['Розетка', '', 'pcs']], 'names alone');
  assert.deepEqual(short('Розетка\t2,5\tшт'), [['Розетка', '', 'pcs']], 'half a piece is not a quantity');
  assert.deepEqual(splitCells('"Щит\nнастенный 3/4"""\t2'), [['Щит настенный 3/4"', '2']], 'a cell with a line break');
  assert.deepEqual(['0', '-5', 'по запросу', '1.500', '0,125', '40,00', '007', '12 000'].map((x) => readQty(x)), [null, null, null, null, '0.125', '40', '7', '12000']);
  const long = parseItems('Наименование\tКол-во\n' + 'Слово '.repeat(60) + '\t1', units).items[0];
  assert.ok(long.name.length <= 200 && (long.name + ' ' + long.specs).replaceAll(';', '') === 'Слово '.repeat(60).trim(), 'a long name goes on in the specification');
  assert.deepEqual(parseItems('   \n', units).items, []);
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
    const text = await response.text();
    assert.equal(text.replace(/\/app\/v\/[0-9a-f]{12}\//g, '/app/'), html);
    // TAP-103: every file has its fingerprint in the address and is kept for good; the page itself is always asked for anew.
    assert.equal(response.headers.get('cache-control'), 'no-cache');
    const files = [...new Set([...text.matchAll(/"(\/app\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]))];
    assert.ok(files.length >= 10 && files.every((path) => /^\/app\/v\/[0-9a-f]{12}\//.test(path)), files.join());
    for (const path of files) {
      const file = await fetch(origin + path);
      assert.equal(file.headers.get('cache-control'), 'public, max-age=31536000, immutable', path);
      assert.equal(await file.text(), readFileSync(join(root, path.split('/').pop()), 'utf8'), path);
    }
    // Every module the site is made of is asked for at once, none is found only while another loads.
    const modules = new Set([...app.matchAll(/from '\.\/([a-z0-9]+\.js)'/g)].map((m) => m[1]));
    for (const name of modules) assert.ok(files.some((path) => path.endsWith('/' + name)), name + ' is not preloaded');
    const old = await fetch(origin + files[0].replace(/v\/[0-9a-f]{12}/, 'v/000000000000'));
    assert.deepEqual([old.status, old.headers.get('cache-control')], [200, 'no-store'], 'a page opened before an update still works');
    for (const path of ['/app/v/x/app.js', '/app/v/000000000000/index.html']) assert.equal((await fetch(origin + path)).status, 404, path);
    const inside = await (await fetch(origin + '/app', { headers: { Cookie: 'smpl_session=' + 'a'.repeat(43) } })).text();
    assert.match(inside, /<body data-in /); assert.match(inside, /href="\/v1\/companies"/); assert.doesNotMatch(text, /data-in/);
  });

  await check('only the listed files and fonts are served', async () => {
    for (const [name, type] of [['app.js', /^text\/javascript/], ['i18n.js', /^text\/javascript/], ['legal.js', /^text\/javascript/], ['cabinet.js', /^text\/javascript/], ['paste.js', /^text\/javascript/], ['plans.js', /^text\/javascript/], ['app.css', /^text\/css/], ['chevron.svg', /^image\/svg\+xml/]]) {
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
    for (const path of ['/app/index.html', '/app/README.md', '/app/..%2Fapi%2Fpackage.json', '/app/fonts/inter-OFL.txt', '/app/fonts/x.woff2']) {
      assert.equal((await fetch(origin + path)).status, 404, path);
    }
  });

  await check('the old Smpl cabinet is closed: the root leads to the Klick interface', async () => {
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
