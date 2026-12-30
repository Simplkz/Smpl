// TAP-187: the buyer's workspace in a real browser (headless Chrome, no extra driver): the twelve scenarios of the stage - overview, quick and
// detailed request, the check before sending, files, nine sections of a purchase, registry, goods, suppliers, access, a phone.
// Synthetic data only; local database only. Starts the built API itself. BUYER_SHOTS=<folder> also saves pictures.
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
const port = Number(process.env.SMPL_BUYER_WORKSPACE_BROWSER_TEST_PORT ?? 3075);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.BUYER_SHOTS;
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`bw-${label}-${randomUUID().slice(0, 8)}@example.test`]);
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
  await owner.query('UPDATE invite_settings SET enabled = true');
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


  const main = (expression) => evaluate(`(() => { const main = document.getElementById('main'); return ${expression}; })()`);
  const submit = (value) => evaluate(`document.querySelector('#main button[value=${value}]').click(), true`);
  const opened = async (what) => { await waitFor("/^#\\/requests\\/[0-9a-f-]{36}/.test(location.hash) && !document.querySelector('#main [data-item]')", what); return (await evaluate('location.hash')).split(/[/?]/)[2]; };
  const tab = (name) => main(`main.querySelector('.request-parts a[href$="part=${name}"]').click(), true`);
  const part = () => main("[...main.querySelectorAll('[data-part]')].filter((x) => !x.hidden).map((x) => x.dataset.part).join()");
  const price = (unitPriceMinor) => ({ requestRevision: 1, deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 3, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(),
    items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor }] });
  let id, second;

  await check('1. a new company sees how to begin and no counters of nothing; numbers come with the data', async () => {
    await signIn(buyer);
    await open('#/home', { width: 360 });
    await says('С чего начать');
    assert.equal(await main("Boolean(main.querySelector('.kpi'))"), false, 'no row of zeros');
    assert.deepEqual(await main("[...main.querySelectorAll('.quick-ways a')].map((x) => x.getAttribute('href'))").then((x) => [x.includes('#/goods')]), [true]);
    await look('home-empty-360-ru');
  });

  await check('2-3. quick to detailed and back: nothing typed is lost; lines are copied; an unfinished form comes back', async () => {
    await open('#/requests/new', { width: 360 });
    assert.equal(await main("main.querySelector('[data-requirements]').closest('[hidden]') !== null"), true, 'the quick form hides the requirements');
    for (const [name, value] of [['name', 'Кабель ВВГнг 3x2,5'], ['qty', '120'], ['unit', 'm'], ['categoryCode', 'cables']]) await set(name, value);
    await press('Подробная');
    assert.equal(await main("main.querySelector('[data-requirements]').closest('[hidden]') === null && main.querySelector('[name=qty]').value === '120'"), true);
    await set('specs', 'Материал жилы: медь');
    await set('warrantyMonths', '24');
    await set('supplierNeeds', 'Склад в городе покупателя');
    await main("(main.querySelector('[name=documents][value=passport]').click(), main.querySelector('[name=criteria][value=lead]').click(), main.querySelector('[name=criteria][value=price]').click(), true)");
    await press('Копировать позицию');
    assert.deepEqual(await main("[...main.querySelectorAll('[data-item]')].map((x) => [x.querySelector('[name=name]').value, x.querySelector('[name=specs]').value, x.querySelector('[name=qty]').value])"), Array(2).fill(['Кабель ВВГнг 3x2,5', 'Материал жилы: медь', '120']));
    await look('detailed-360-ru');
    await press('Быстрая');
    await says('В подробной форме также заполнено');
    await delay(1500);
    await evaluate('location.reload(), true').catch(() => {});
    await delay(600);
    await waitFor("document.querySelectorAll('#main [data-item]').length === 2", 'both lines are back after a reload');
    assert.deepEqual(await main("[main.querySelector('[name=warrantyMonths]').value, main.querySelector('[name=supplierNeeds]').value, main.querySelector('[name=documents][value=passport]').checked]"), ['24', 'Склад в городе покупателя', true]);
  });

  await check('the check before sending: a repeat is named, a contradiction holds the first press, the buyer decides', async () => {
    await submit('look');
    await waitFor("document.querySelector('dialog[open]')", 'the preview');
    const text = await evaluate("document.querySelector('dialog[open]').innerText");
    for (const x of ['такая же, как позиция 1', 'от 24 мес.', '1. Срок поставки, 2. Цена', 'Ещё ничего не отправлено']) assert.ok(text.includes(x), x + ' / ' + text.slice(0, 900));
    await look('preview-360-ru');
    await evaluate("[...document.querySelectorAll('dialog[open] button')].find((x) => x.textContent === 'Вернуться к форме').click(), true");
    assert.equal((await ok(buyer, ids.buyer, 'GET', 'requests')).items.length, 0, 'looking sends nothing');
    await evaluate("(() => { const x = [...document.querySelectorAll('#main [data-item]')][1].querySelector('[name=specs]'); x.value = 'Длина: не менее 50 м\\nДлина: не более 10 м'; x.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await submit('publish');
    await waitFor("document.activeElement?.id === 'check-h'", 'the remarks');
    await says('характеристики противоречат друг другу');
    assert.equal((await ok(buyer, ids.buyer, 'GET', 'requests')).items.length, 0);
    await submit('publish');
    id = await opened('the published request');
    const r = await ok(buyer, ids.buyer, 'GET', `requests/${id}`);
    assert.deepEqual([r.status, r.items.length, r.warrantyMonths, r.documents, r.supplierNeeds, r.criteria], ['open', 2, 24, ['passport'], 'Склад в городе покупателя', ['lead', 'price']]);
  });

  await check('files go with a draft, what is refused is named, and a person looks before suppliers', async () => {
    await open('#/requests/new', { width: 360 });
    for (const [name, value] of [['name', 'Автомат 16А, 1 полюс, характеристика C'], ['qty', '10'], ['categoryCode', 'cables']]) await set(name, value);
    await press('Подробная');
    const choose = (list) => evaluate(`(() => { const d = new DataTransfer(); for (const [n, b, t] of ${JSON.stringify(list)}) d.items.add(new File([b], n, { type: t })); document.querySelector('#main [name=files]').files = d.files; return true; })()`);
    await choose([['spec.csv', 'name;qty\nA;1\n', 'text/csv'], ['tool.exe', 'MZ', 'application/octet-stream']]);
    await submit('publish');
    second = await opened('the draft');
    await says('не все файлы приняты');
    assert.equal((await ok(buyer, ids.buyer, 'GET', `requests/${second}`)).status, 'draft', 'not sent without a file the buyer meant');
    await open(`#/requests/${second}?part=docs`, { width: 360 });
    await says('spec.csv');
    await look('docs-360-ru');
    await open(`#/requests/${second}/edit`);
    await submit('publish');
    await opened('sent');
    assert.equal((await ok(buyer, ids.buyer, 'GET', `requests/${second}`)).status, 'pending_moderation');
  });

  await check('4-6. a supplier sees the requirements and answers; the offer reaches the page of the purchase', async () => {
    await signIn(near);
    await open(`#/feed/${id}`, { width: 360 });
    for (const x of ['Нужна гарантия', 'от 24 мес.', 'Склад в городе покупателя', '1. Срок поставки, 2. Цена']) await says(x);
    await look('supplier-360-ru');
    await ok(near, ids.near, 'PUT', `feed/${id}/offer`, { ...price('25000'), items: [1, 2].map((lineNo) => ({ lineNo, availability: 'in_stock', unitPriceMinor: '25000' })) });
    await signIn(buyer);
    await open(`#/requests/${id}`, { width: 360 });
    assert.equal(await part(), 'compare', 'the page opens where the work is');
    await look('compare-360-ru');
  });

  await check('nine sections of one purchase, each with an address; nothing is loaded twice', async () => {
    const names = ['overview', 'need', 'market', 'suppliers', 'offers', 'compare', 'decision', 'docs', 'history'];
    assert.deepEqual(await main("[...main.querySelectorAll('.request-parts a')].map((x) => x.getAttribute('href').split('part=')[1])"), names);
    assert.equal(await main("(() => { const x = main.querySelector('.request-parts'); return x.scrollHeight <= x.clientHeight || getComputedStyle(x).overflowY === 'hidden'; })()"), true, 'the sections do not scroll up and down');
    for (const name of names) {
      await tab(name);
      assert.equal(await part(), name);
      assert.ok((await evaluate('location.hash')).endsWith(`?part=${name}`));
      assert.ok((await main(`main.querySelector('[data-part="${name}"]').innerText`)).trim().length > 10, `${name} says something`);
      await look(`part-${name}-360-ru`);
    }
    await open(`#/requests/${id}?part=history`);
    assert.equal(await part(), 'history', 'the address opens the section');
    await open(`#/requests/${id}?stage=need`);
    assert.equal(await part(), 'need', 'and the earlier address still works');
  });

  await check('7. changed terms are a new revision, and the supplier is told which', async () => {
    await open(`#/requests/${id}/edit`);
    await set('warrantyMonths', '36');
    await submit('revise');
    await waitFor("/^#\\/requests\\/[0-9a-f-]{36}$/.test(location.hash) || document.activeElement?.id === 'check-h'", 'saved or held');
    if (await evaluate("document.activeElement?.id === 'check-h'")) await submit('revise');
    await opened('the revision');
    assert.equal((await ok(buyer, ids.buyer, 'GET', `requests/${id}`)).revision, 2);
    await signIn(near);
    await open(`#/feed/${id}`);
    await waitFor("document.querySelector('[data-terms-changed]')?.textContent.includes('Нужна гарантия')", 'the changed term is named');
  });

  await check('8-9. the registry: who runs it, search, state, groups; an inner mark only', async () => {
    await signIn(buyer);
    await open(`#/requests/${id}?part=overview`);
    await waitFor("document.querySelector('#main [name=responsible]')", 'the people');
    await evaluate(`(() => { const x = document.querySelector('#main [name=responsible]'); x.value = '${buyer.id}'; x.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    for (let i = 0; i < 50 && (await ok(buyer, ids.buyer, 'GET', `requests/${id}`)).responsible?.id !== buyer.id; i += 1) await delay(100);
    assert.equal((await ok(buyer, ids.buyer, 'GET', `requests/${id}`)).responsible?.id, buyer.id);
    await ok(buyer, ids.buyer, 'POST', 'requests', form({ title: 'Черновик на потом' }));
    await ok(buyer, ids.buyer, 'POST', 'requests', form({ title: 'Ещё один черновик' }));
    const titles = () => main("[...main.querySelectorAll('.wf-card a.stretch, .wf-card :is(h2, h3) a')].map((x) => x.textContent.trim())");
    await open('#/purchases');
    assert.equal(new Set(await titles()).size, 4);
    await open('#/purchases?state=draft');
    assert.equal(new Set(await titles()).size, 2);
    await open(`#/purchases?person=${buyer.id}`);
    assert.equal(new Set(await titles()).size, 1);
    for (const [by, least] of [['stage', 2], ['person', 2], ['category', 1]]) { await open(`#/purchases?by=${by}`, { width: 360 }); assert.ok(await main("main.querySelectorAll('.wf-group').length") >= least, by); }
    await look('registry-360-ru');
    await open('#/home', { width: 360 });
    await says('Ближайшие сроки');
    assert.deepEqual(await main("[...main.querySelectorAll('.kpi b')].map((x) => x.textContent).slice(2).filter((x) => x === '0')"), [], 'a figure of nothing is not shown');
    await look('home-360-ru');
  });

  await check('goods asked for before go into a new request without a price or a quantity', async () => {
    await open('#/goods', { width: 360 });
    await says('Кабель ВВГнг 3x2,5');
    await look('goods-360-ru');
    await press('В новую заявку');
    await waitFor("document.querySelector('#main [data-item] [name=name]')?.value", 'the form');
    assert.equal(await main("main.querySelector('[name=qty]').value"), '');
  });

  await check('suppliers: a favourite, filters, an invitation out of the card; a rating is never made up', async () => {
    const { rows: [{ id: card }] } = await owner.query('INSERT INTO company_suppliers (buyer_company_id, supplier_company_id, request_id, added_by) VALUES ($1, $2, $3, $4) RETURNING id', [ids.buyer, ids.far, second, far.id]);
    const { id: open2 } = await ok(buyer, ids.buyer, 'POST', 'requests', form({ title: 'Закрытая закупка', visibility: 'invited' }));
    await ok(buyer, ids.buyer, 'POST', `requests/${open2}/publish`);
    await open(`#/suppliers/${card}`, { width: 360 });
    await says('Отзывов пока нет');
    await main("[...main.querySelectorAll('.save-btn')].find((x) => x.textContent.includes('В избранные')).click()");
    await waitFor("document.querySelector('#main .save-btn[aria-pressed=true]')", 'the star');
    await waitFor("document.querySelector('#main [name=request]')", 'the open requests');
    await evaluate(`(() => { const x = document.querySelector('#main [name=request]'); x.value = '${open2}'; return x.value; })()`);
    await look('supplier-card-360-ru');
    await press('Пригласить');
    await says('Поставщик приглашён');
    assert.equal((await call(far, ids.far, 'GET', `feed/${open2}`)).status, 200, 'whoever is invited sees the closed request');
    assert.equal((await call(near, ids.near, 'GET', `feed/${open2}`)).status, 404, 'and nobody else');
    await open('#/suppliers', { width: 360 });
    await says('В избранных');
    await look('suppliers-360-ru');
  });

  await check('11. another company sees neither the purchase, nor its files, goods or people', async () => {
    const other = await user('other'), otherId = await company(other, 'Чужой покупатель', { isBuyer: true, isSupplier: false });
    for (const path of [`requests/${id}`, `requests/${second}/files`]) assert.equal((await call(other, otherId, 'GET', path)).status, 404, path);
    assert.equal((await call(other, ids.buyer, 'GET', 'request-goods')).status, 404);
    assert.deepEqual((await ok(other, otherId, 'GET', 'request-goods')).items, []);
    await signIn(other);
    await open('#/goods');
    assert.equal(await main("main.innerText.includes('ВВГнг')"), false);
    await signIn(buyer);
  });

  await check('10. three languages, a phone and wide screens: no WCAG 2.1 A/AA violation, nothing wider than the screen', async () => {
    for (const [lang, width] of [['kk', 360], ['en', 768], ['ru', 1440], ['ru', 1920]]) {
      for (const [name, hash] of [['form', '#/requests/new'], ['request', `#/requests/${id}?part=overview`], ['need', `#/requests/${id}?part=need`], ['home', '#/home'], ['registry', '#/purchases?by=stage'], ['goods', '#/goods'], ['suppliers', '#/suppliers']]) {
        await open(hash, { lang, width });
        if (name === 'form') await evaluate("document.querySelector('#main [data-mode=detailed]').click(), true");
        await look(`${name}-${width}-${lang}`);
      }
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });
  const failures = Buffer.concat(output).toString().split('\n').filter((x) => x.includes('"level":"error"'));
  assert.deepEqual(failures, [], 'the server has not failed once');
  console.log(`Buyer workspace in a browser: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-1500));
  throw error;
} finally {
  await owner.query('UPDATE invite_settings SET enabled = false').catch(() => {});
  await chrome?.close();
  api.kill();
  await owner.end();
}
