// TAP-109: a category found by a word with hints from the lines, and a request that is not finished yet, in a real browser (headless
// Chrome, no extra driver). What is typed is kept in the browser only, for one person and one company, and goes with the sign-out.
// Synthetic data only; local database only. Starts the built API itself. UNFINISHED_SHOTS=<folder> also saves pictures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { launchChrome } from './chrome.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
assert.ok(ownerUrl && process.env.DATABASE_URL, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, process.env.DATABASE_URL]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_UNFINISHED_TEST_PORT ?? 3050);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.UNFINISHED_SHOTS;
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`unfinished-${label}-${randomUUID().slice(0, 8)}@example.test`]);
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

  const { categoryIndex, hintCategories, knownCodes, placeAndGoods, searchCategories } = await import(pathToFileURL(join(import.meta.dirname, '../../rfq-web/categories.js')).href);
  const count = async () => (await owner.query('SELECT count(*)::int AS n FROM purchase_requests WHERE buyer_company_id = $1', [ids.buyer])).rows[0].n;

  await check('every category has its words; the search takes endings and three languages, a hint takes whole words', async () => {
    const { rows } = await owner.query('SELECT code, parent_code AS "parentCode", json_build_object(\'ru\', name_ru, \'kk\', name_kk, \'en\', name_en) AS name FROM rfq_categories WHERE active ORDER BY sort');
    const leaves = rows.filter((x) => x.parentCode).map((x) => x.code);
    assert.deepEqual([...knownCodes].sort(), [...leaves].sort());
    const index = categoryIndex(rows), codes = (list) => list.map((x) => x.leaf.code);
    for (const [text, code] of [['каб', 'cables'], ['кабеля', 'cables'], ['қолғап', 'gloves'], ['gloves', 'gloves'], ['МФУ', 'printers'], ['ремонт станка', 'svc_machine_repair']]) assert.equal(codes(searchCategories(index, text))[0], code, text);
    for (const [text, code] of [['Кабель ВВГнг 3x1,5', 'cables'], ['Кресло офисное', 'chairs'], ['Қағаз А4', 'paper'], ['Болт М12x60', 'bolts'], ['Аренда генератора', 'svc_rent_generators']]) assert.equal(codes(hintCategories(index, text))[0], code, text);
    for (const text of ['абракадабра', '']) assert.deepEqual(searchCategories(index, text), [], text);
    // TAP-185: a guest does not see titles, so the words of the search name a section and a city; what was not understood is said.
    const cities = [['aktobe', 'Актобе', 'Ақтөбе', 'Aktobe'], ['oskemen', 'Усть-Каменогорск', 'Өскемен', 'Oskemen']].map(([code, ru, kk, en]) => ({ code, name: { ru, kk, en } }));
    for (const [text, city, category, lost] of [['кабеля Актобе', 'aktobe', 'cables', ''], ['Ақтөбе', 'aktobe', '', ''], ['насос Усть-Каменогорск', 'oskemen', 'pumps', ''], ['электротехника', '', 'electrical', ''], ['абракадабра', '', '', 'абракадабра'], ['по', '', '', 'по'], ['', '', '', '']]) {
      assert.deepEqual(placeAndGoods({ categories: rows, cities }, text), { city, category, lost }, text);
    }
    for (const text of ['абракадабра', '', '16', 'для']) assert.deepEqual(hintCategories(index, text), [], text);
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



  const chips = () => evaluate("[...document.querySelectorAll('.cat-hint')].map((x) => x.dataset.code)");
  const pick = (code) => evaluate(`document.querySelector('.cat-hint[data-code=${code}]').click(), true`);
  const value = (name) => evaluate(`document.querySelector('#main form').elements.namedItem('${name}').value`);
  const find = (text) => evaluate(`(() => { const x = document.getElementById('find-categoryCode'); x.value = ${JSON.stringify(text)}; x.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const kept = () => evaluate("Object.keys(localStorage).filter((x) => x.startsWith('klick-unfinished:'))");
  const saved = () => waitFor("document.querySelector('[data-kept]').textContent", 'what was typed is kept');
  const restored = () => evaluate("document.querySelector('[data-restored]')?.innerText ?? null");
  const submit = (action) => evaluate(`document.querySelector('#main button[value=${action}]').click(), true`);
  const opened = async () => { await waitFor("/^#\\/requests\\/[0-9a-f-]{36}$/.test(location.hash)", 'the saved request'); return (await evaluate('location.hash')).split('/')[2]; };

  await check('360 px: hints follow the line, the person chooses; a search by a word works and Enter sends nothing', async () => {
    await signIn(buyer);
    await open('#/requests/new', { width: 360 });
    assert.deepEqual(await chips(), []);
    await set('name', 'Кабель ВВГнг 3x1,5');
    assert.equal((await chips())[0], 'cables');
    assert.equal(await value('categoryCode'), '', 'nothing is chosen for the person');
    await look('hints-360-ru');
    await find('перчаток');
    assert.deepEqual(await chips(), ['gloves']);
    await evaluate("(() => { const x = document.getElementById('find-categoryCode'); return x.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); })()").then((went) => assert.equal(went, false));
    await find('абракадабра');
    assert.deepEqual(await chips(), []);
    await waitFor("document.querySelector('.cat-find [role=status]').textContent.startsWith('Ничего не нашли')", 'said in words');
    await find('');
    await pick('cables');
    assert.equal(await value('categoryCode'), 'cables');
    assert.equal(await evaluate("document.activeElement.name"), 'categoryCode');
    assert.deepEqual(await chips(), [], 'the hints leave after the choice');
  });

  await check('360 px: an unfinished request comes back after the page is closed; the server knows nothing of it', async () => {
    const before = await count();
    await set('qty', '1');
    await set('qty', '');
    await evaluate("document.querySelector('#main [name=analogsAllowed]').click(), document.querySelector('#main [name=cityCode][value=astana]').click(), true");
    await press('Добавить позицию');
    await evaluate("(() => { const x = document.querySelectorAll('#main [data-item]')[1].querySelector('[name=specs]'); x.value = 'ГОСТ <b>'; x.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await saved();
    await waitFor("Object.values(localStorage).some((x) => x.includes('ГОСТ <b>'))", 'the last change');
    await open('#/requests/new', { width: 360 });
    assert.match(await restored(), /^Вернули то, что вы не закончили: /);
    assert.deepEqual([await value('categoryCode'), await value('cityCode')], ['cables', 'astana']);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#main [data-item]')].map((x) => ['name', 'qty', 'specs'].map((n) => x.querySelector('[name=' + n + ']').value).concat(x.querySelector('[name=analogsAllowed]').checked))"),
      [['Кабель ВВГнг 3x1,5', '', '', false], ['', '', 'ГОСТ <b>', true]]);
    assert.equal(await count(), before, 'nothing was sent');
    await look('restored-360-ru');
  });

  await check('a saved request takes the kept text away; "start again" does it too', async () => {
    await evaluate("(() => { const rows = document.querySelectorAll('#main [data-item]'); rows[1].querySelector('[data-remove]').click(); rows[0].querySelector('[name=qty]').value = '100'; return true; })()");
    await submit('draft');
    const id = await opened();
    assert.equal((await ok(buyer, ids.buyer, 'GET', `requests/${id}`)).status, 'draft', 'kept text is never published by itself');
    await delay(600);
    assert.deepEqual(await kept(), []);
    await open('#/requests/new');
    assert.equal(await restored(), null);
    await set('name', 'Лампа');
    await saved();
    await open('#/requests/new');
    await press('Начать заново');
    await waitFor("!document.querySelector('[data-restored]') && document.querySelector('#main [name=name]')?.value === ''", 'an empty form');
    assert.deepEqual(await kept(), []);
    await set('name', 'Лампа');
    await saved();
    await set('name', '');
    await waitFor("!document.querySelector('[data-kept]').textContent", 'an emptied form is not kept');
    assert.deepEqual(await kept(), []);
  });

  await check('changes to a draft come back too, but not over a draft that was changed elsewhere', async () => {
    const draft = await ok(buyer, ids.buyer, 'POST', 'requests', form());
    await open(`#/requests/${draft.id}/edit`);
    await set('qty', '77');
    await saved();
    await open(`#/requests/${draft.id}/edit`);
    assert.equal(await value('qty'), '77');
    await look('draft-1280-ru');
    await press('Убрать несохранённые правки');
    await waitFor("!document.querySelector('[data-restored]') && document.querySelector('#main [name=qty]')?.value.startsWith('100')", 'the saved draft');
    await set('qty', '78');
    await saved();
    await ok(buyer, ids.buyer, 'PUT', `requests/${draft.id}`, form({ title: 'Изменено в другом месте' }));
    await open(`#/requests/${draft.id}/edit`);
    assert.equal(await restored(), null);
    assert.equal(await value('title'), 'Изменено в другом месте');
    assert.deepEqual(await kept(), []);
  });

  await check('a published request being revised keeps its typing; a passed deadline is replaced and said', async () => {
    const live = await ok(buyer, ids.buyer, 'POST', 'requests', form());
    await ok(buyer, ids.buyer, 'POST', `requests/${live.id}/publish`);
    await open(`#/requests/${live.id}/edit`);
    await set('description', 'Новые подробности');
    await saved();
    await open(`#/requests/${live.id}/edit`);
    assert.equal(await value('description'), 'Новые подробности');
    await submit('revise');
    await waitFor(`location.hash === '#/requests/${live.id}'`, 'the revision');
    assert.equal((await ok(buyer, ids.buyer, 'GET', `requests/${live.id}`)).description, 'Новые подробности');
    await open('#/requests/new');
    await set('name', 'Лампа');
    await saved();
    await evaluate("(() => { const key = Object.keys(localStorage).find((x) => x.startsWith('klick-unfinished:')); const x = JSON.parse(localStorage[key]); x.form.offersDueAt = '2026-01-01T18:00'; localStorage[key] = JSON.stringify(x); return true; })()");
    await open('#/requests/new');
    assert.match(await restored(), /Прежний срок приёма предложений уже не подходит/);
    assert.ok(await value('offersDueAt') > new Date().toISOString().slice(0, 16));
  });

  await check('another person sees nothing, a week removes it, signing out removes everything', async () => {
    const other = await user('other');
    await company(other, 'Другой покупатель', { isBuyer: true, isSupplier: false, cityCode: 'aktobe' });
    await signIn(other);
    await open('#/requests/new');
    assert.equal(await restored(), null);
    assert.equal(await value('name'), '');
    await signIn(buyer);
    await evaluate("(() => { const key = Object.keys(localStorage).find((x) => x.startsWith('klick-unfinished:')); const x = JSON.parse(localStorage[key]); x.at -= 8 * 86400000; localStorage[key] = JSON.stringify(x); localStorage['klick-unfinished:broken'] = '{'; return true; })()");
    await open('#/requests/new');
    assert.equal(await restored(), null);
    assert.deepEqual(await kept(), []);
    await set('name', 'Лампа');
    await saved();
    await evaluate("[...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Выйти').click(), true");
    await waitFor("location.hash === '#/login'", 'signed out');
    await delay(600);
    assert.deepEqual(await kept(), []);
  });

  await check('three languages, a phone of 360 px and no WCAG 2.1 A/AA violation', async () => {
    const again = await user('again');
    await company(again, 'Проверка экранов', { isBuyer: true, isSupplier: false, cityCode: 'aktobe' });
    await signIn(again);
    for (const [lang, width, word] of [['kk', 360, 'құбыр'], ['en', 1280, 'filter'], ['ru', 1280, 'труба']]) {
      await open('#/requests/new', { lang, width });
      await find(word);
      assert.ok((await chips()).length >= 2, word);
      await set('name', 'Лампа');
      await saved();
      await look(`search-${width}-${lang}`);
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });
  console.log(`unfinished request: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-1500));
  throw error;
} finally {
  await chrome?.close();
  api.kill();
  await owner.end();
}
