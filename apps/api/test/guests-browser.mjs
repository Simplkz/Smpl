// TAP-149: an answer by a one-time link without an account in a real browser (headless Chrome, no extra driver): a phone of 360 px, two
// lines of three, an equivalent and a PDF, a request changed meanwhile, what the buyer sees, the decision, taking it back, Kazakh and axe-core.
// Synthetic data only; local database only. Starts the built API itself. GUESTS_SHOTS=<folder> also saves pictures.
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
const port = Number(process.env.SMPL_GUESTS_BROWSER_TEST_PORT ?? 3083), origin = `http://localhost:${port}`, apiUrl = `http://127.0.0.1:${port}`, day = 86400_000;
const shots = process.env.GUESTS_SHOTS;
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
/** The smallest honest PDF: one empty page and a right table of its parts. */
function smallPdf() {
  let text = '%PDF-1.4\n';
  const at = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'].map((body, i) => { const start = text.length; text += `${i + 1} 0 obj\n${body}\nendobj\n`; return start; });
  const table = text.length;
  return Buffer.from(`${text}xref\n0 4\n0000000000 65535 f \n${at.map((x) => `${String(x).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);
}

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
  await owner.query('UPDATE invite_settings SET enabled = true; UPDATE deal_settings SET enabled = true; UPDATE guest_settings SET enabled = true');
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id: person }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`guests-web-${randomUUID().slice(0, 8)}@example.test`]);
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [createHash('sha256').update(token).digest(), person]);
  const call = async (method, path, body) => {
    const response = await fetch(apiUrl + path, { method, headers: { Origin: origin, Cookie: `smpl_session=${token}`, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const read = await response.json().catch(() => null);
    assert.ok(response.ok, `${method} ${path} ${JSON.stringify(read)}`);
    return read;
  };
  const { id: buyer } = await call('POST', '/v1/companies', { legalName: 'ТЕСТ Покупатель гостей', businessType: 'TOO', isBuyer: true, isSupplier: false });
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [buyer]);
  await owner.query('COMMIT');
  const own = (method, path, body) => call(method, `/v1/companies/${buyer}/${path}`, body);
  await own('PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' });
  const form = (qty) => ({ title: 'Электрика для склада', categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 5 * day).toISOString(), partialAllowed: true,
    items: [['Кабель ВВГнг-LS 3x2,5', '600', 'm'], ['Автомат С16', qty, 'pcs'], ['Гофра 20 мм', '100', 'm']].map(([name, amount, unit]) => ({ name, qty: amount, unit, analogsAllowed: true })) });
  const { id } = await own('POST', 'requests', { ...form('24'), visibility: 'invited' });
  await own('POST', `requests/${id}/publish`);
  const link = async () => `#/request-invite/${(await own('POST', `requests/${id}/links`, { note: 'База' })).token}`;

  chrome = await launchChrome();
  const { send } = chrome;
  await send('Page.enable');
  await send('Network.enable');
  await send('Page.setBypassCSP', { enabled: true });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression, what, ms = 10000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) { if (await evaluate(expression).catch(() => false)) return; await delay(80); }
    assert.fail(`timed out: ${what}; the page says: ${(await evaluate('document.getElementById("main").innerText').catch(() => '')).slice(0, 900)}`);
  };
  const says = (text) => waitFor(`document.getElementById('main').innerText.includes(${JSON.stringify(text)})`, text);
  const buyerIn = () => send('Network.setCookie', { name: 'smpl_session', value: token, url: origin, httpOnly: true, sameSite: 'Strict' });
  const guestIn = () => send('Network.clearBrowserCookies');
  const open = async (hash, { lang = 'ru', width = 1280 } = {}) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: width < 700 ? 760 : 900, deviceScaleFactor: 1, mobile: width < 700 });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${origin}/app/?lang=${lang}${hash}` });
    await waitFor("document.querySelector('#main h1') && !document.body.classList.contains('is-starting') && document.getElementById('waiting')?.hidden !== false", `the page ${hash}`);
  };
  const problems = [];
  const look = async (name) => {
    await evaluate(axeSource + '; true');
    problems.push(...(await evaluate("axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }).then((r) => r.violations.map((v) => v.id + ': ' + v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')))")).map((x) => `${name}: ${x}`));
    const wide = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
    if (wide > 0) problems.push(`${name}: wider than the screen by ${wide} px`);
    if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })).data, 'base64'));
  };
  const F = "document.querySelector('[data-guest]')";
  const put = (values) => evaluate(`(() => { const f = ${F}; for (const [n, v] of ${JSON.stringify(Object.entries(values))}) { const x = f.elements[n]; if (x instanceof RadioNodeList) { x.value = v; continue; } if (x.type === 'checkbox') x.checked = v; else x.value = v; x.dispatchEvent(new Event(x.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); } return true; })()`);
  const line = (n, values) => evaluate(`(() => { const row = ${F}.querySelector('[data-line="${n}"]'); for (const [k, v] of ${JSON.stringify(Object.entries(values))}) { const x = row.querySelector('[name=' + k + ']'); x.value = v; x.dispatchEvent(new Event(x.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); } return true; })()`);
  const submit = () => evaluate(`${F}.requestSubmit(), true`);
  const press = async (text) => {
    const found = `[...document.querySelectorAll('#main button, #main a, #main summary')].find((b) => !b.hidden && !b.disabled && b.textContent.trim() === ${JSON.stringify(text)})`;
    await waitFor(`Boolean(${found})`, `the button ${text}`);
    await evaluate(`(${found}).click(), true`);
  };
  const guests = async () => (await own('GET', `requests/${id}/guest-answers`)).items;

  await check('the buyer adds a question from the page of the request', async () => {
    await buyerIn();
    await open(`#/requests/${id}`);
    await press('Добавить вопросы поставщику');
    await evaluate("(() => { const f = document.querySelector('[data-ask] form'); f.qLabel.value = 'Есть сертификат соответствия?'; f.qMust.checked = true; f.requestSubmit(); return true; })()");
    await says('Вопросы сохранены.');
    await says('Вопросы поставщику: 1');
  });

  const hash = await link();
  await check('a phone of 360 px: a guest answers two lines of three, offers an equivalent, adds a PDF, does not know the delivery', async () => {
    await guestIn();
    await open(hash, { width: 360 });
    await says('Регистрация не нужна');
    assert.ok(!(await evaluate("document.getElementById('main').innerText")).includes('ТЕСТ Покупатель гостей'), 'the buyer is not named');
    await look('guest-360-ru');
    await submit();
    await waitFor("document.querySelector('[data-guest] .error-summary') === document.activeElement", 'the summary of mistakes');
    const said = await evaluate("document.querySelector('[data-guest] .error-summary').innerText");
    for (const word of ['цену хотя бы на одну позицию', 'Компания', 'Имя и фамилия', 'достаточно одного']) assert.ok(said.includes(word), `${word}: ${said}`);
    await line(1, { price: '412,50', analog: 'Кабель другой марки, сечение то же' });
    await line(2, { price: '1850' });
    assert.match((await evaluate("document.querySelector('.sa-sum').textContent")).replace(/\s/g, ' '), /291 900.*2 из 3/);
    await put({ company: 'ТЕСТ Поставщик по ссылке', kind: 'seller', person: 'Тестовый человек', phone: '+7 700 000 00 09', consent: true, 'answers.q1': 'yes' });
    await evaluate(`(() => { const bytes = Uint8Array.from(atob('${smallPdf().toString('base64')}'), (c) => c.charCodeAt(0)), d = new DataTransfer(); d.items.add(new File([bytes], 'КП.pdf', { type: 'application/pdf' })); ${F}.files.files = d.files; return true; })()`);
    await submit();
    await says('Ответ отправлен покупателю.');
    await says('КП.pdf');
    assert.equal(await evaluate("document.querySelector('[data-sent]').dataset.sent"), '1');
    await look('guest-sent-360-ru');
  });
  await check('nothing of the answer or its key gets into an address', async () => {
    assert.ok(!(await evaluate('location.href + performance.getEntriesByType("resource").map((x) => x.name).join()')).includes(await evaluate("Object.values(JSON.parse(localStorage.getItem('klick-guest')))[0].key")));
  });
  await check('the buyer sees an incomplete offer, what is missing, the contacts and the file; the decision says why it is not counted', async () => {
    await buyerIn();
    await open(`#/requests/${id}`);
    await says('Неполное КП');
    const card = await evaluate("document.querySelector('[data-guest-answer]').innerText");
    for (const word of ['ТЕСТ Поставщик по ссылке', '+7 700 000 00 09', 'Не провер', 'цены на часть позиций, доставка, НДС', 'Кабель другой марки', 'Не заполнено', 'КП.pdf']) assert.ok(card.includes(word), `${word}: ${card}`);
    await look('guest-buyer-1280-ru');
    await open(`#/requests/${id}/decision`);
    await says('Ответ по ссылке 1 (не названы доставка');
  });
  await check('a request changed while the answer is being changed: nothing is sent, the same lines keep what was typed', async () => {
    await guestIn();
    await open(hash, { width: 360 });
    await press('Изменить ответ');
    await line(1, { price: '400' }); await line(2, { price: '1800' }); await line(3, { price: '90' });
    await put({ deliveryMode: 'delivery', deliveryCostMinor: '0', vat: 'included', leadDays: '3', validUntil: new Date(Date.now() + 9 * day).toISOString().slice(0, 10), paymentTerms: 'on_delivery', consent: true });
    await own('POST', `requests/${id}/revisions`, form('30'));
    await submit();
    await waitFor("document.querySelector('[data-changed]')", 'the notice about the change');
    assert.match(await evaluate("document.querySelector('[data-changed]').innerText"), /2\. Автомат С16/);
    assert.deepEqual(await evaluate(`[...${F}.querySelectorAll('[name=price]')].map((x) => x.value)`), ['400', '', '90']);
    assert.equal(await evaluate(`${F}.company.value + ${F}.leadDays.value + ${F}.consent.checked`), 'ТЕСТ Поставщик по ссылке3false');
    assert.equal((await guests())[0].version, 1);
    await line(2, { price: '1800' }); await put({ consent: true });
    await submit();
    await says('Ответ отправлен покупателю.');
    assert.deepEqual((await guests()).map((g) => [g.version, g.revision, g.lacks]), [[2, 2, []]]);
  });
  await check('a full answer is counted, saved, approved, and the buyer is told to write to the supplier', async () => {
    await buyerIn();
    await open(`#/requests/${id}/decision`);
    await says('Ответ по ссылке 1');
    assert.equal(await evaluate("Boolean(document.querySelector('[data-save]'))"), false, 'an equivalent is not taken until the buyer accepts it');
    await evaluate("document.querySelector('#main [name=analog]').click(), true");
    await press('Сохранить решение');
    await waitFor("location.hash.endsWith('/report')", 'the report');
    await press('Согласовать');
    await waitFor("document.querySelector('[data-guest-next]')", 'what to do next');
    assert.ok((await evaluate("document.querySelector('[data-guest-next]').innerText")).includes('+7 700 000 00 09'));
    await look('guest-next-1280-ru');
  });
  await check('Kazakh at 360 px: a refusal needs a reason and no contacts', async () => {
    await guestIn();
    await open(await link(), { lang: 'kk', width: 360 });
    await says('Тіркелу қажет емес');
    await evaluate("document.querySelector('[data-refuse]').open = true");
    await look('guest-360-kk');
    await evaluate("(() => { const f = document.querySelector('[data-refuse] form'); f.whyNot.value = 'time'; f.requestSubmit(); return true; })()");
    await says('Сіз жауап беруден бас тарттыңыз');
    assert.deepEqual((await guests())[1].contact, {});
  });
  await check('taken back: the page says so, the link is dead, the buyer sees only the number', async () => {
    await open(hash, { width: 360 });
    await evaluate('window.confirm = () => true, true');
    await press('Отозвать ответ');
    await says('Контакты, цены и файлы удалены.');
    await open(hash, { width: 360 });
    await says('Приглашение не найдено');
    await buyerIn();
    await open(`#/requests/${id}`, { width: 360 });
    await says('Поставщик отозвал ответ');
    await look('guest-buyer-360-ru');
  });
  await check('axe-core finds nothing and no page is wider than the screen', async () => assert.deepEqual(problems, []));
  console.log(`${passed} checks passed`);
} finally {
  await owner.query('UPDATE guest_settings SET enabled = false; UPDATE invite_settings SET enabled = false; UPDATE deal_settings SET enabled = false').catch(() => {});
  await chrome?.close?.();
  api.kill();
  await owner.end();
}
