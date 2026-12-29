// TAP-107: the short request form in a real browser (headless Chrome, no extra driver) and the city of a request in the API: one line, a
// category, a city and dates are enough; the rest is folded, never hides a mistake and is open in a filled form.
// Synthetic data only; local database only. Starts the built API itself. QUICK_SHOTS=<folder> also saves pictures.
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
const port = Number(process.env.SMPL_QUICK_REQUEST_TEST_PORT ?? 3048);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.QUICK_SHOTS;
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`quick-${label}-${randomUUID().slice(0, 8)}@example.test`]);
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

  await check('API: without a city a request keeps the city of the company; a city decides who is matched', async () => {
    const plain = await ok(buyer, ids.buyer, 'POST', 'requests', form());
    assert.equal(plain.cityCode, 'aktobe');
    const there = await ok(buyer, ids.buyer, 'POST', 'requests', form({ cityCode: 'astana' }));
    assert.equal(there.cityCode, 'astana');
    for (const { id } of [plain, there]) await ok(buyer, ids.buyer, 'POST', `requests/${id}/publish`);
    assert.deepEqual([(await matching(near, ids.near)).includes(plain.id), (await matching(near, ids.near)).includes(there.id)], [true, false]);
    assert.deepEqual([(await matching(far, ids.far)).includes(plain.id), (await matching(far, ids.far)).includes(there.id)], [false, true]);
    const moved = await call(buyer, ids.buyer, 'POST', `requests/${there.id}/revisions`, form({ cityCode: 'aktobe' }));
    assert.equal(moved.status, 409, 'the city is fixed after publication');
    assert.equal((await ok(buyer, ids.buyer, 'GET', `requests/${there.id}`)).revision, 1, 'and nothing of that attempt is kept');
    assert.equal((await call(buyer, ids.buyer, 'POST', `requests/${there.id}/revisions`, form({ cityCode: 'astana' }))).status, 200);
  });

  await check('API: an unknown city is refused and leaves nothing; a draft can change its city; another company cannot', async () => {
    const count = async () => (await ok(buyer, ids.buyer, 'GET', 'requests')).items.length;
    const before = await count();
    for (const cityCode of ['atlantis', '', 5, null]) {
      const refused = await call(buyer, ids.buyer, 'POST', 'requests', form({ cityCode }));
      assert.deepEqual([refused.status, refused.body.field], [400, 'cityCode'], String(cityCode));
    }
    assert.equal(await count(), before);
    const draft = await ok(buyer, ids.buyer, 'POST', 'requests', form());
    assert.equal((await ok(buyer, ids.buyer, 'PUT', `requests/${draft.id}`, form({ cityCode: 'almaty' }))).cityCode, 'almaty');
    assert.equal((await ok(buyer, ids.buyer, 'PUT', `requests/${draft.id}`, form())).cityCode, 'almaty', 'a form without the city does not move it');
    const other = await user('other');
    const otherId = await company(other, 'Чужой покупатель', { isBuyer: true, isSupplier: false });
    assert.equal((await call(near, ids.near, 'PUT', `requests/${draft.id}`, form({ cityCode: 'astana' }))).status, 409, 'not a buyer');
    assert.equal((await call(other, otherId, 'PUT', `requests/${draft.id}`, form({ cityCode: 'astana' }))).status, 404, 'another buyer');
    assert.equal((await ok(buyer, ids.buyer, 'GET', `requests/${draft.id}`)).cityCode, 'almaty', 'nothing has moved');
  });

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


  const shown = (name) => evaluate(`(() => { const x = document.querySelector('#main [name="${name}"]'); return Boolean(x) && !x.closest('.field').hidden; })()`);
  const send_ = () => evaluate("document.querySelector('#offer-form-h').closest('section').querySelector('button[type=submit]').click(), true");


  const folded = () => evaluate("[...document.querySelectorAll('#main form details.more-fields')].map((x) => x.open)");
  const submit = (value) => evaluate(`document.querySelector('#main button[value=${value}]').click(), true`);
  const opened = async (what) => { await waitFor("/^#\\/requests\\/[0-9a-f-]{36}$/.test(location.hash)", what); return (await evaluate('location.hash')).split('/')[2]; };

  await check('360 px: five answers and a city are enough; the request is called by its first line', async () => {
    await signIn(buyer);
    await open('#/requests/new', { width: 360 });
    assert.deepEqual(await folded(), [false, false], 'the details of the line and of the request are folded');
    await waitFor("document.querySelector('#main form details.panel summary .hint').textContent.includes('Любой вариант')", 'what is chosen inside is said');
    await look('empty-360-ru');
    for (const [name, value] of [['name', 'Кабель ВВГнг 3x1,5'], ['qty', '120'], ['unit', 'm'], ['categoryCode', 'cables']]) await set(name, value);
    await evaluate("(() => { const x = document.querySelector('#main [name=cityCode][value=astana]'); x.click(); return x.checked; })()");
    await look('filled-360-ru');
    await submit('publish');
    const id = await opened('the request');
    const r = await ok(buyer, ids.buyer, 'GET', `requests/${id}`);
    assert.deepEqual([r.title, r.cityCode, r.status, r.deliveryMode, r.paymentTerms, r.vatRequired, r.partialAllowed, r.items.length], ['Кабель ВВГнг 3x1,5', 'astana', 'open', 'any', 'any', false, true, 1]);
    await waitFor("document.querySelector('.track [data-step=\"0\"]')", 'the stages');
    await evaluate("document.querySelector('.track [data-step=\"0\"]').click(), true"); // TAP-176: the terms are the stage "Потребность"
    await says('Астана');
    await look('request-360-ru');
  });

  await check('several lines: the title says how many; a long name still fits', async () => {
    await open('#/requests/new');
    await press('Добавить позицию');
    await evaluate("[...document.querySelectorAll('#main [data-item]')].forEach((x, i) => { x.querySelector('[name=name]').value = i ? 'Автомат 16А' : 'Кабель '.repeat(28).trim(); x.querySelector('[name=qty]').value = '5'; }); true");
    await set('categoryCode', 'cables');
    await submit('draft');
    const { title } = await ok(buyer, ids.buyer, 'GET', `requests/${await opened('the draft')}`);
    assert.ok(title.endsWith(' и ещё 1') && title.length <= 200, title);
  });

  await check('a mistake is never left inside a folded part', async () => {
    await open('#/requests/new', { width: 360 });
    await submit('publish');
    await waitFor("document.querySelector('#main .error-summary')", 'the errors');
    assert.equal(await evaluate("document.querySelector('#main .error-summary').innerText.includes('Название заявки')"), false, 'the title is not asked for');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#main .error-summary li')].map((x) => x.textContent.split(':')[0])"), ['Позиция 1, Наименование', 'Позиция 1, Количество', 'Категория'], 'in the order of the page');
    await look('errors-360-ru');
    for (const [name, value] of [['name', 'Кабель'], ['qty', '5'], ['categoryCode', 'cables'], ['title', 'Звоните +7 700 123 45 67']]) await set(name, value);
    await submit('draft');
    await waitFor("document.querySelector('#main form details.panel.more-fields').open && document.querySelector('#main [name=title]').getAttribute('aria-invalid') === 'true'", 'the refused title is shown');
  });

  await check('a filled form is open, a published request shows its city and does not offer another', async () => {
    const [{ id }] = (await ok(buyer, ids.buyer, 'GET', 'requests')).items.filter((x) => x.status === 'open' && x.title === 'Кабель ВВГнг 3x1,5');
    await open(`#/requests/${id}/repeat`);
    assert.equal((await folded()).at(-1), true);
    assert.equal(await evaluate("document.querySelector('#main [name=cityCode]:checked').value"), 'astana', 'the repeated request keeps its city');
    await open(`#/requests/${id}/edit`);
    assert.equal(await evaluate("Boolean(document.querySelector('#main [name=cityCode]'))"), false);
    await says('Город: Астана');
    await look('edit-1280-ru');
    await submit('revise');
    await waitFor(`location.hash === '#/requests/${id}'`, 'the revision is saved');
  });

  await check('three languages, a phone of 360 px and no WCAG 2.1 A/AA violation', async () => {
    for (const [lang, width, wide] of [['kk', 360, true], ['en', 1280, false], ['ru', 1280, true]]) {
      await open('#/requests/new', { lang, width });
      if (wide) await evaluate("document.querySelectorAll('#main form details.more-fields').forEach((x) => { x.open = true; }); true");
      await look(`form-${width}-${lang}`);
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  await check('the rollback takes back the function only: requests keep their city', async () => {
    const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
    const cities = async () => (await owner.query("SELECT string_agg(city_code, ',' ORDER BY id) AS x FROM purchase_requests")).rows[0].x;
    const before = await cities();
    await owner.query('BEGIN');
    try {
      await owner.query(read('../migrations/rollback/100_request_city.down.sql'));
      assert.equal((await owner.query("SELECT to_regprocedure('rfq_set_request_city(uuid, text)') AS x")).rows[0].x, null);
      assert.equal(await cities(), before);
      await owner.query(read('../migrations/100_request_city.sql'));
    } finally { await owner.query('ROLLBACK'); }
  });
  console.log(`quick request: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-1500));
  throw error;
} finally {
  await chrome?.close();
  api.kill();
  await owner.end();
}
