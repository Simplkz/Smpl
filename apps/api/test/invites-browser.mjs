// TAP-105: closed requests in a real browser (headless Chrome, no extra driver): the choice in the form, a one-time link, a guest who
// signs in, the agreement, inviting again, the way out, a narrow phone, three languages and axe-core.
// Synthetic data only; local database only. Starts the built API itself. INVITES_SHOTS=<folder> also saves pictures.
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
const port = Number(process.env.SMPL_INVITES_BROWSER_TEST_PORT ?? 3045);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.INVITES_SHOTS;
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`invites-web-${label}-${randomUUID().slice(0, 8)}@example.test`]);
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
  const buyer = await user('buyer'), supplier = await user('supplier'), late = await user('late');
  const buyerCompany = await company(buyer, 'Склад закрытый', { isBuyer: true, isSupplier: false });
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [buyerCompany]);
  await owner.query('COMMIT');
  const ask = async (who, id, method, path, body) => assert.ok((await fetch(`${apiUrl}/v1/companies/${id}/${path}`, { method, headers: { Origin: origin, Cookie: `smpl_session=${who.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).ok, path);
  await ask(buyer, buyerCompany, 'PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' });
  await company(supplier, 'Кабель знакомый', { isBuyer: false, isSupplier: true });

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

  const inMenu = (href) => evaluate(`Boolean(document.querySelector('#side a[href="${href}"]'))`);
  const choose = (name, value) => evaluate(`(() => { const x = document.querySelector('#main [name="${name}"][value="${value}"]'); x.click(); return x.checked; })()`);
  const agreeToDialogs = () => evaluate('window.confirm = (text) => { window.asked = text; return true; }; true');

  await check('switched off: neither the choice, nor the list, nor the menu', async () => {
    await signIn(buyer);
    await open('#/requests/new');
    assert.equal(await evaluate("Boolean(document.querySelector('#main [name=visibility]'))"), false);
    assert.equal(await inMenu('#/suppliers'), false);
    await owner.query('UPDATE invite_settings SET enabled = true');
  });

  let id, link;
  await check('a buyer publishes a closed request for a budget at 360 px', async () => {
    await open('#/requests/new', { width: 360 });
    for (const [name, value] of [['title', 'Кабель для подстанции'], ['categoryCode', 'cables'], ['name', 'Кабель ВВГнг 3x1,5'], ['qty', '100'], ['unit', 'm'], ['purpose', 'budget']]) await set(name, value);
    assert.equal(await evaluate("document.querySelector('#main [name=visibility]:checked').value"), 'feed', 'open unless the buyer says otherwise');
    assert.equal(await choose('visibility', 'invited'), true);
    await look('form-360-ru');
    await evaluate("document.querySelector('#main button[value=publish]').click(), true");
    await waitFor("/^#\\/requests\\/[0-9a-f-]{36}$/.test(location.hash)", 'the request');
    id = (await evaluate('location.hash')).split('/')[2];
    await says('Теперь пригласите поставщиков');
    await says('Заявку видят только приглашённые.');
    await says('Её видят только приглашённые вами компании');
    await evaluate("document.querySelector('.track [data-step=\"0\"]').click(), true"); // TAP-176: the terms are the stage "Потребность"
    await says('Оценка бюджета');
    await evaluate("document.querySelector('.track [data-step=\"2\"]').click(), true");
    const { rows: [r] } = await owner.query('SELECT visibility, purpose, status FROM purchase_requests WHERE id = $1', [id]);
    assert.deepEqual(r, { visibility: 'invited', purpose: 'budget', status: 'open' });
  });

  await check('the link: a contact in the note is refused, the link is shown once', async () => {
    await set('note', 'звоните +7 700 000 00 01');
    await press('Создать ссылку');
    await says('Уберите из пометки телефон');
    await look('note-refused-360-ru');
    await set('note', 'Кабельная база');
    await press('Создать ссылку');
    await waitFor("document.querySelector('#main [name=requestLink]')", 'the link');
    link = await evaluate("document.querySelector('#main [name=requestLink]').value");
    assert.match(link, /\/app\/#\/request-invite\/[A-Za-z0-9_-]{43}$/);
    await says('Ждёт ответа');
    assert.equal(await evaluate("document.querySelectorAll('#main .error-text, #main .error-summary').length"), 0, 'the old error is gone');
    await look('link-360-ru');
    await open(`#/requests/${id}`, { width: 360 });
    await says('Кабельная база');
    assert.equal(await evaluate("Boolean(document.querySelector('#main [name=requestLink]'))"), false);
  });
  const hash = () => link.slice(link.indexOf('#'));

  await check('a guest sees the lines and types the prices; they wait through the sign-in and the creation of a company; the buyer is not named', async () => {
    await send('Network.clearBrowserCookies');
    await open(hash(), { width: 360 });
    await says('Кабель для подстанции');
    await waitFor("document.querySelector('#main .sa-rows [name=price]')", 'the prices');
    await set('price', '450,50');
    await set('leadDays', '4');
    await waitFor("document.querySelector('#main .sa-sum').textContent.replace(/\\D/g, '').length > 2", 'the sum');
    await look('guest-360-ru');
    await press('Войти и продолжить');
    await waitFor("location.hash === '#/login'", 'the sign-in');
    await signIn(late);
    await open(hash(), { width: 360, lang: 'kk' });
    await says('жеткізуші компания құрыңыз');
    await evaluate("[...document.querySelectorAll('#main a.btn')].find((x) => x.getAttribute('href') === '#/company/new').click(), true");
    await waitFor("document.querySelector('#main [name=isSupplier]')?.checked", 'the supplier side is chosen');
    await signIn(supplier);
    await open(hash(), { width: 360 });
    await says('Покупатель увидит название «ТОО Кабель знакомый»');
    const text = await evaluate("document.getElementById('main').innerText");
    assert.ok(text.includes('подстанции') && text.includes('Введённые цены сохранены') && !text.includes('Склад закрытый'));
    await look('agree-360-ru');
  });

  await check('the supplier agrees and sees the request with its purpose; the link does not work again', async () => {
    await press('Согласиться и открыть заявку');
    await waitFor(`location.hash === '#/feed/${id}'`, 'the request');
    await says('Кабель для подстанции');
    await says('Покупатель оценивает бюджет');
    await says('Цены, введённые по ссылке, подставлены');
    assert.deepEqual([await evaluate("document.querySelector('#main .item-block [name=price]').value"), await evaluate("document.querySelector('#main [name=leadDays]').value")], ['450.5', '4']);
    await look('request-360-ru');
    await open(hash());
    await says('ссылка уже использована, отозвана или её срок истёк');
  });

  let second, card;
  await check('the buyer has the supplier on the list and calls it to the next request with one button', async () => {
    await signIn(buyer);
    await open('#/suppliers');
    assert.equal(await inMenu('#/suppliers'), true);
    await says('Кабель знакомый');
    await says('Реестры: не проверено');
    await look('suppliers-1280-ru');
    await open('#/suppliers', { width: 360 });
    await evaluate("document.querySelector('#main .card a.stretch').click(), true");
    await waitFor("/^#\\/suppliers\\/[0-9a-f-]{36}$/.test(location.hash)", 'the card');
    card = await evaluate('location.hash');
    await says('Klick реестры не запрашивает');
    await says('Кабель для подстанции');
    await evaluate("document.querySelectorAll('#main details').forEach((x) => { x.open = true; }); true");
    await set('register', 'Выдуманный реестр');
    await set('result', 'not_found');
    await set('registerUrl', 'https://register.example.test/?q=000000000000');
    await press('Добавить');
    await says('Уберите из ссылки БИН или ИИН');
    await look('card-refused-360-ru');
    await set('registerUrl', 'https://register.example.test/');
    await press('Добавить');
    await says('Проверка записана');
    await says('не означает, что поставщик надёжен');
    assert.equal(await evaluate("document.querySelector('#main .card a[target=_blank]').rel"), 'noopener noreferrer');
    await set('cooperation', 'active');
    await set('supplierNote', 'Возит по средам');
    await press('Сохранить');
    await says('Сохранено');
    assert.deepEqual([await evaluate("document.querySelector('#main [name=cooperation]').value"), await evaluate("document.querySelector('#main [name=supplierNote]').value")], ['active', 'Возит по средам']);
    await look('card-360-ru');
    await open(`#/requests/${id}/repeat`);
    assert.equal(await evaluate("document.querySelector('#main [name=visibility]:checked').value"), 'invited', 'a repeated closed request stays closed');
    await evaluate("document.querySelector('#main button[value=publish]').click(), true");
    await waitFor(`/^#\\/requests\\/[0-9a-f-]{36}$/.test(location.hash) && !location.hash.includes('${id}')`, 'the next request');
    second = (await evaluate('location.hash')).split('/')[2];
    await says('Не приглашён');
    await agreeToDialogs();
    await press('Пригласить');
    await waitFor("[...document.querySelectorAll('#main .badge')].some((x) => x.textContent === 'Приглашён')", 'invited');
    assert.match(await evaluate('window.asked'), /Кабель знакомый/);
    await press('Закрыть доступ');
    await says('Не приглашён');
    await press('Пригласить');
    await waitFor("[...document.querySelectorAll('#main .badge')].some((x) => x.textContent === 'Приглашён')", 'invited again');
    await look('buyer-1280-ru');
  });

  await check('a closed request can be opened to everybody, and then there is no way back', async () => {
    await open(`#/requests/${second}/edit`);
    await says('Вернуть её в закрытые потом нельзя');
    assert.equal(await evaluate("Boolean(document.querySelector('#main [name=purpose]'))"), false);
    await choose('visibility', 'feed');
    await evaluate("document.querySelector('#main button[value=revise]').click(), true");
    await waitFor(`location.hash === '#/requests/${second}'`, 'the request');
    await says('Пригласить своих поставщиков');
    // TAP-166: the parts of the page are asked for together, not one after another.
    await open('#/purchases');
    await waitFor(`document.querySelector('#main a[href="#/requests/${second}"]')`, 'the request in the list');
    await evaluate(`performance.clearResourceTimings(), location.hash = '#/requests/${second}', true`);
    await says('Пригласить своих поставщиков');
    const times = await evaluate(`Object.fromEntries(performance.getEntriesByType('resource').filter((x) => x.name.includes('${second}')).map((x) => [x.name.split('/').at(-1), [x.startTime, x.responseEnd]]))`);
    assert.ok(times.invitations && times.questions, JSON.stringify(times));
    // TAP-174: the request is known by now, so its panels are asked for before it comes.
    for (const part of ['questions', 'invitations', 'comparison']) assert.ok(times[part][0] < times[second][1], `${part} wait for the request: ${JSON.stringify(times)}`);
    assert.equal((await owner.query('SELECT visibility FROM purchase_requests WHERE id = $1', [second])).rows[0].visibility, 'feed');
    await open(`#/requests/${second}/edit`);
    assert.equal(await evaluate("Boolean(document.querySelector('#main [name=visibility]'))"), false);
  });

  await check('TAP-153: a short list has no search; a long one is searched by the name and the section and filtered', async () => {
    await open('#/suppliers');
    assert.equal(await evaluate("Boolean(document.querySelector('#main [name=q]'))"), false);
    for (let i = 1; i <= 6; i += 1) {
      const more = await company(await user(`more-${i}`), `Выдуманный склад ${i}`, { isBuyer: false, isSupplier: true });
      if (i === 6) await owner.query("INSERT INTO supplier_categories (company_id, category_code) VALUES ($1, 'breakers')", [more]);
      await owner.query("INSERT INTO company_suppliers (buyer_company_id, supplier_company_id, request_id, added_by, kind) VALUES ($1, $2, $3, $4, $5)", [buyerCompany, more, id, buyer.id, i === 2 ? 'dealer' : null]);
    }
    await open('#/suppliers', { width: 360 });
    const names = () => evaluate("[...document.querySelectorAll('#main .cards .card h2')].map((x) => x.textContent)");
    assert.equal((await names()).length, 7);
    await set('q', 'СКЛАД 3');
    assert.deepEqual(await names(), ['Выдуманный склад 3']);
    const section = (await owner.query("SELECT name_ru AS name FROM rfq_categories WHERE code = 'breakers'")).rows[0].name;
    await set('q', section.split(' ')[0]);
    assert.deepEqual(await names(), ['Выдуманный склад 6']);
    await set('q', '');
    await set('supplierKind', 'dealer');
    assert.deepEqual(await names(), ['Выдуманный склад 2']);
    await set('q', 'такого нет');
    await says('Никого не нашли');
    await look('search-360-ru');
    await open('#/suppliers');
    await look('search-1280-ru');
    await owner.query("DELETE FROM company_suppliers WHERE buyer_company_id = $1 AND supplier_company_id IN (SELECT id FROM companies WHERE legal_name LIKE 'Выдуманный склад%')", [buyerCompany]);
  });

  await check('three languages, a phone of 360 px and no WCAG 2.1 A/AA violation', async () => {
    for (const [who, at, lang, width, name] of [[buyer, `#/requests/${id}`, 'kk', 360, 'buyer-360-kk'], [buyer, `#/requests/${second}`, 'en', 768, 'open-768-en'], [buyer, '#/suppliers', 'kk', 360, 'suppliers-360-kk'], [buyer, card, 'kk', 360, 'card-360-kk'], [buyer, card, 'en', 1280, 'card-1280-en'], [buyer, card, 'ru', 1280, 'card-1280-ru'], [buyer, '#/requests', 'en', 1280, 'list-1280-en'],
      [buyer, '#/requests/new', 'kk', 360, 'form-360-kk'], [supplier, '#/feed/invited', 'kk', 360, 'invited-360-kk'], [supplier, '#/feed/invited', 'en', 1280, 'invited-1280-en'], [supplier, `#/feed/${id}`, 'kk', 360, 'request-360-kk']]) {
      await signIn(who);
      await open(at, { lang, width });
      await evaluate("document.querySelectorAll('#main details').forEach((x) => { x.open = true; }); true");
      assert.equal(await evaluate("(document.getElementById('main').innerText.match(/\\b(iv|sp)[A-Z_]\\w+/g) ?? []).join(' ')"), '', 'a text without a translation');
      await look(name);
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  await check('the supplier opts out: the unanswered request closes', async () => {
    await signIn(supplier);
    await open('#/feed/invited');
    await evaluate("document.querySelectorAll('#main details').forEach((x) => { x.open = true; }); true");
    await agreeToDialogs();
    await press('Больше не приглашать');
    await says('больше не сможет вас приглашать');
    await open(`#/feed/${id}`);
    await says('Не найдено или нет доступа');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM company_suppliers WHERE buyer_company_id = $1', [buyerCompany])).rows[0].n, 0);
  });
} finally {
  await chrome?.close();
  api.kill();
  await owner.query('UPDATE invite_settings SET enabled = false').catch(() => {});
  await owner.end().catch(() => {});
}
console.log(`closed requests in a browser: ${passed} checks passed`);
