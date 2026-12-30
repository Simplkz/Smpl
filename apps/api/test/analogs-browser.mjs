// TAP-110: an equivalent answered point by point - the rules, the API and the screens in a real browser (headless Chrome, no
// extra driver). A point without an answer is "not stated", a number that does not fit is never a match.
// Synthetic data only; local database only. Starts the built API itself. ANALOGS_SHOTS=<folder> also saves pictures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { axeSource, launchChrome } from './chrome.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
assert.ok(ownerUrl && process.env.DATABASE_URL, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, process.env.DATABASE_URL]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_ANALOGS_TEST_PORT ?? 3051);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.ANALOGS_SHOTS;
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`analogs-${label}-${randomUUID().slice(0, 8)}@example.test`]);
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
  const buyer = await user('buyer'), first = await user('first'), second = await user('second');
  const ids = { buyer: await company(buyer, 'Склад условий', { isBuyer: true, isSupplier: false }), first: await company(first, 'Кабель с гарантией', { isBuyer: false, isSupplier: true }), second: await company(second, 'Кабель без товара', { isBuyer: false, isSupplier: true }) };
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [ids.buyer]);
  await owner.query('COMMIT');
  const ask = async (who, id, method, path, body) => {
    const response = await fetch(`${apiUrl}/v1/companies/${id}/${path}`, { method, headers: { Origin: origin, Cookie: `smpl_session=${who.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const text = await response.text();
    assert.ok(response.ok, text);
    return text ? JSON.parse(text) : null;
  };
  for (const [who, id] of [[buyer, ids.buyer], [first, ids.first], [second, ids.second]]) await ask(who, id, 'PUT', 'contact', { personName: 'Тестовый менеджер', phone: '+7 700 000 00 01', email: 'manager@example.test' });
  for (const [who, id] of [[first, ids.first], [second, ids.second]]) await ask(who, id, 'PUT', 'supplier-profile', { categories: ['cables'] });
  const day = 86400_000;
  const SPECS = 'номинальный ток: 16 А; напряжение: не менее 230 В; число полюсов: 1 шт; крепление на DIN-рейку; цвет: белый (желательно)';
  const form = (qty) => ({ title: 'Кабель для мастерской', categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 3 * day).toISOString(), paymentTerms: 'postpay',
    partialAllowed: true, items: [{ name: 'Автоматический выключатель', qty, unit: 'pcs', brand: 'Марка А', specs: SPECS }, { name: 'Кабель ВВГнг 3x1,5', qty: '100', unit: 'm' }] });
  const { id } = await ask(buyer, ids.buyer, 'POST', 'requests', form('100'));
  await ask(buyer, ids.buyer, 'POST', `requests/${id}/publish`, {});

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



  const { fits, markPoint, pointState, specPoints, tally } = await import(pathToFileURL(join(import.meta.dirname, '../../rfq-web/specs.js')).href);
  const validUntil = new Date(Date.now() + 10 * day).toISOString();
  const offer = async (who, company, request, first, extra = {}) => {
    const response = await fetch(`${apiUrl}/v1/companies/${company}/feed/${request}/offer`, { method: 'PUT', headers: { Origin: origin, Cookie: `smpl_session=${who.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 4, vatIncluded: true, validUntil, requestRevision: 1,
        items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '150000', ...first }, { lineNo: 2, availability: 'in_stock', unitPriceMinor: '45000' }], ...extra }) });
    return { status: response.status, body: await response.json() };
  };
  const analog = (analogParams, more = {}) => ({ analog: true, analogNote: 'Выключатель марки Б', ...(analogParams ? { analogParams } : {}), ...more });
  const cell = async () => (await ask(buyer, ids.buyer, 'GET', `requests/${id}/comparison`)).lines[0].offers;

  await check('points: pieces of the text itself; numbers are compared only when both are plain and in one unit', async () => {
    assert.deepEqual(specPoints(' а: 1 м;\n\nб ; а: 1 м;; - ').map((x) => x.asked), ['а: 1 м', 'б']);
    assert.ok(specPoints(SPECS).every((x) => SPECS.includes(x.asked)));
    assert.equal(specPoints(Array.from({ length: 40 }, (_, i) => `п${i}`).join(';')).length, 30);
    for (const [asked, given, is] of [['ток: 16 А', '16 а', true], ['ток: 16 А', '10 А', false], ['сечение: 1,5 мм²', '1.5 мм2', true], ['напряжение: не менее 230 В', '400 В', true], ['напряжение: не менее 230 В', '220 В', false],
      ['масса: не более 2 кг', '2,5 кг', false], ['масса: не более 2 кг', '1 кг', true], ['масса: 2 кг', '2000 г', null], ['ток: 16 А', '16', null], ['ток: 16 А', 'от 10 до 16 А', null], ['жилы: 3x1,5', '3x2,5', null], ['цвет: белый', 'серый', null],
      ['длина: 1 000 м', '1000 м', true], ['ток: 16 А (желательно)', '10 А', false], ['ток: 16 А', undefined, null]]) assert.equal(fits(asked, given), is, `${asked} / ${given}`);
    assert.deepEqual([pointState('ток: 16 А'), pointState('ток: 16 А', { meets: true }), pointState('ток: 16 А', { meets: true, value: '10 А' }), pointState('ток: 16 А', { meets: false, value: '16 А' })], ['unknown', 'meets', 'check', 'differs']);
    assert.deepEqual(tally(specPoints('а;б;в'), [{ asked: 'а', meets: true }]), { meets: 1, differs: 0, check: 0, unknown: 2 });
  });

  await check('mandatory unless marked: the mark is read in three languages and changes nothing else in the text', async () => {
    const points = (text) => specPoints(text).map((x) => [x.name, x.wish]);
    assert.deepEqual(points('а: 1 м; б (желательно); в (Қалаулы); г (desirable); д (обязательно); е (желательно) белый'),
      [['а: 1 м', false], ['б', true], ['в', true], ['г', true], ['д', false], ['е (желательно) белый', false]]);
    const text = ' ток: 16 А ;\n\nцвет: $& белый (желательно); ток: 16 А';
    const marked = markPoint(text, 'ток: 16 А', 'қалаулы');
    assert.equal(marked, ' ток: 16 А (қалаулы) ;\n\nцвет: $& белый (желательно); ток: 16 А (қалаулы)');
    assert.equal(markPoint(marked, 'ток: 16 А (қалаулы)', null), text);
    assert.equal(markPoint(text, 'цвет: $& белый (желательно)', null), ' ток: 16 А ;\n\nцвет: $& белый; ток: 16 А');
    assert.equal(markPoint(text, 'масса', 'желательно'), text);
    const long = `${'я'.repeat(320)}`, [one] = specPoints(markPoint(long, long.slice(0, 300), 'желательно'));
    assert.deepEqual([one.asked.length, one.wish], [300, true], 'the mark behind the cut is still read');
  });

  await check('switched off: answers are refused, an equivalent works as before', async () => {
    const refused = await offer(first, ids.first, id, analog([{ asked: 'номинальный ток: 16 А', meets: true }]));
    assert.deepEqual([refused.status, refused.body.field], [400, 'items.1.analogParams']);
    assert.deepEqual([(await offer(first, ids.first, id, analog(null, { analogDocument: 'Паспорт' }))).body.field], ['items.1.analogDocument']);
    assert.equal((await offer(first, ids.first, id, analog())).status, 200);
    assert.deepEqual((await cell()).map((x) => [x.analog, x.analogParams, x.analogDocument]), [[true, null, null]]);
    await owner.query('UPDATE deal_settings SET enabled = true');
  });

  await check('the server takes only answers to the words of this line, and nothing without an equivalent', async () => {
    const ok = { asked: 'номинальный ток: 16 А', meets: true, value: '16 А' };
    for (const wrong of [[{ ...ok, asked: 'номинальный ток: 25 А' }], [ok, ok], [{ ...ok, meets: 'yes' }], [{ asked: ok.asked, meets: false }], [{ ...ok, asked: '' }], [{ ...ok, value: 'x'.repeat(201) }], [{ ...ok, value: 'пишите a@example.test' }], ['x'], 'x', { a: 1 },
      Array.from({ length: 31 }, () => ok)]) assert.deepEqual(await offer(first, ids.first, id, analog(wrong)).then((x) => [x.status, x.body.field]), [400, 'items.1.analogParams'], JSON.stringify(wrong).slice(0, 90));
    assert.equal((await offer(first, ids.first, id, { analogParams: [ok] })).body.field, 'items.1.analogParams');
    assert.equal((await offer(first, ids.first, id, { analogDocument: 'Паспорт' })).body.field, 'items.1.analogDocument');
    assert.equal((await offer(first, ids.first, id, analog([ok], { analogDocument: 'https://example.test/pasport' }))).body.field, 'items.1.analogDocument');
    const sent = await offer(first, ids.first, id, analog([ok], { analogDocument: 'Паспорт изделия, 2026' }));
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual([sent.body.items[0].analogParams, sent.body.items[0].analogDocument, sent.body.items[1].analogParams], [[ok], 'Паспорт изделия, 2026', null]);
    assert.equal((await offer(first, ids.first, id, analog([]))).status, 200);
    assert.equal((await cell())[0].analogParams, null);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM offer_items i JOIN offers o ON o.id = i.offer_id WHERE o.request_id = $1 AND i.analog_params IS NOT NULL', [id])).rows[0].n, 1, 'earlier versions stay');
  });

  const at = (n, name) => `document.querySelectorAll('#main [data-param]')[${n}].querySelector('[name=${name}]')`;
  const answer = (n, value, words) => evaluate(`(() => { const a = ${at(n, 'paramAnswer')}; a.value = ${JSON.stringify(value)}; a.dispatchEvent(new Event('change', { bubbles: true })); const b = ${at(n, 'paramValue')}; b.value = ${JSON.stringify(words ?? '')}; b.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const submit = () => evaluate("document.querySelector('#offer-form-h').closest('section').querySelector('button[type=submit]').click(), true");

  await check('the offer form at 360 px: points appear with "Equivalent", nothing is answered instead of the supplier', async () => {
    await signIn(second);
    await open(`#/feed/${id}`, { width: 360 });
    assert.deepEqual(await evaluate("[document.querySelectorAll('#main [data-param]').length, document.querySelector('#main [data-analog]').hidden]"), [5, true]);
    await evaluate("document.querySelector('#main [name=analog]').click(), true");
    assert.equal(await evaluate("document.querySelector('#main [data-analog]').hidden"), false);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#main [name=paramAnswer]')].map((x) => x.value)"), ['', '', '', '', '']);
    await evaluate("document.querySelectorAll('#main [data-line]').forEach((x, i) => { const p = x.querySelector('[name=price]'); p.value = i ? '440' : '1200'; p.dispatchEvent(new Event('input', { bubbles: true })); }), true");
    await answer(0, 'meets', '10 А');
    await answer(1, 'meets', '400 В');
    await answer(2, 'differs');
    await submit();
    await waitFor("document.querySelector('#main .error-summary')", 'the mistakes');
    const told = await evaluate("document.querySelector('#main .error-summary').innerText");
    assert.match(told, /1, Что предлагаете вместо: Заполните/);
    assert.match(told, /1, число полюсов: 1 шт: Заполните/);
    await look('form-errors-360-ru');
    await answer(2, 'differs', '2 шт');
    await set('analogNote', 'Выключатель марки В');
    await set('analogDocument', 'Паспорт изделия, 2026');
    await look('form-360-ru');
  });

  await check('the buyer changed another line meanwhile: the answers of the untouched line stay in the form', async () => {
    const changed = form('10');
    await ask(buyer, ids.buyer, 'POST', `requests/${id}/revisions`, { ...changed, items: [form('100').items[0], { ...changed.items[1], qty: '150' }] });
    await submit();
    await press('Открыть новую версию заявки');
    await waitFor("document.querySelector('[data-refill]') && !document.querySelector('[data-refill]').hidden && document.querySelector('#main [name=analogDocument]')?.value === 'Паспорт изделия, 2026'", 'the typed answers');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#main [data-param]')].map((x) => [x.querySelector('[name=paramAnswer]').value, x.querySelector('[name=paramValue]').value])"),
      [['meets', '10 А'], ['meets', '400 В'], ['differs', '2 шт'], ['', ''], ['', '']]);
    await evaluate("(() => { const x = document.querySelectorAll('#main [data-line]')[1]; for (const [n, v] of [['availability', 'in_stock'], ['price', '440'], ['qty', '150']]) { const c = x.querySelector('[name=' + n + ']'); c.value = v; c.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()");
    for (const [name, value] of [['deliveryCost', '0'], ['leadDays', '4']]) await set(name, value);
    await submit();
    await waitFor("document.querySelector('#main [name=analogNote]')?.value === 'Выключатель марки В' && !document.querySelector('[data-refill]:not([hidden])')", 'the sent offer');
    const { rows: [saved] } = await owner.query("SELECT i.analog_params AS params FROM offer_items i JOIN offers o ON o.id = i.offer_id AND o.current_version = i.version_no WHERE o.request_id = $1 AND o.supplier_company_id = $2 AND i.line_no = 1", [id, ids.second]);
    assert.deepEqual(saved.params.map((x) => [x.asked, x.meets, x.value]), [['номинальный ток: 16 А', true, '10 А'], ['напряжение: не менее 230 В', true, '400 В'], ['число полюсов: 1 шт', false, '2 шт']]);
  });

  await check('the buyer sees every point in words; a number that does not fit and a missing answer are not matches', async () => {
    assert.equal((await offer(first, ids.first, id, analog([{ asked: 'номинальный ток: 16 А', meets: true }]), { requestRevision: 2 })).status, 200);
    await signIn(buyer);
    for (const width of [1280, 360]) {
      await open(`#/requests/${id}`, { width });
      await says('Сравнение аналогов');
      const table = await evaluate("[...document.querySelectorAll('#main [data-analogs] tbody tr')].map((x) => [...x.children].map((y) => y.innerText.replace(/\\s+/g, ' ').trim()))");
      assert.deepEqual(table.slice(0, 8), [['Что предлагают', 'Выключатель марки Б', 'Выключатель марки В'], ['номинальный ток: 16 А обязательно', 'Соответствует', 'Требует уточнения 10 А Поставщик отметил совпадение, но число не подходит'],
        ['напряжение: не менее 230 В обязательно', 'Не подтверждено', 'Соответствует 400 В'], ['число полюсов: 1 шт обязательно', 'Не подтверждено', 'Отличается 2 шт'], ['крепление на DIN-рейку обязательно', 'Не подтверждено', 'Не подтверждено'], ['цвет: белый желательно', 'Не указано', 'Не указано'],
        ['Итого по обязательным', 'Соответствует: 1, Не подтверждено: 3', 'Соответствует: 1, Отличается: 1, Требует уточнения: 1, Не подтверждено: 1'], ['Итого по желательным', 'Не указано: 1', 'Не указано: 1']]);
      assert.equal(await evaluate("document.querySelectorAll('#main [data-analogs]').length"), 1, 'only the line with equivalents');
      assert.ok(await evaluate("document.getElementById('main').innerText.includes('Klick их не проверял')"));
      await look(`compare-${width}-ru`);
      // TAP-176: an equivalent waits for the buyer, as in the calculation of the server; the table and the recommendation say so.
      await waitFor("document.querySelector('.aside [data-left]')", 'the recommendation names the equivalents left out');
      const left = await evaluate("(() => { document.querySelector('[data-view=lines]').click(); const by = (kind) => { document.querySelector(`.dt-box .chip[data-kind=${kind}]`).click(); return [...document.querySelectorAll('.dt-box tbody tr')].map((x) => x.textContent); }; const out = by('out'), count = by('count'); document.querySelector('[data-view=sellers]').click(); return { out, count }; })()");
      assert.equal(left.out.filter((x) => /Аналог/.test(x)).length, 2, JSON.stringify(left));
      assert.ok(left.count.length > 0 && !left.count.some((x) => /Аналог/.test(x)), JSON.stringify(left));
    }
  });

  await check('the CSV has the same answers', async () => {
    const text = await evaluate("(async () => { let made; const real = URL.createObjectURL; URL.createObjectURL = (b) => { made = b; return real.call(URL, b); }; [...document.querySelectorAll('#main button')].find((x) => x.textContent === 'Скачать сравнение (CSV)').click(); URL.createObjectURL = real; return made.text(); })()");
    assert.ok(text.includes('номинальный ток: 16 А (обязательно) - Требует уточнения (10 А)'), text.slice(0, 900));
    assert.ok(text.includes('крепление на DIN-рейку (обязательно) - Не подтверждено') && text.includes('цвет: белый (желательно) - Не указано'));
  });

  await check('the request form at 360 px: a choice puts the mark into the text, the text moves the choices, the draft keeps both', async () => {
    await signIn(buyer);
    await open('#/requests/new', { width: 360 });
    await evaluate("document.querySelector('#main details.more-fields').open = true; true");
    assert.equal(await evaluate("document.querySelector('#main [data-must]').hidden"), true, 'nothing to mark yet');
    await set('specs', 'ток: 16 А; цвет: белый; марка (қалаулы)');
    const ticks = () => evaluate("[...document.querySelectorAll('#main [data-must] .must-row')].map((x) => [x.querySelector('label').textContent, x.querySelector('select').value])");
    assert.deepEqual(await ticks(), [['ток: 16 А', 'must'], ['цвет: белый', 'must'], ['марка', 'wish']]);
    const tick = (n, value) => evaluate(`(() => { const x = document.querySelectorAll('#main [name=specMust]')[${n}]; x.focus(); x.value = '${value}'; x.dispatchEvent(new Event('change', { bubbles: true })); return [document.querySelector('#main [name=specs]').value, document.activeElement === x]; })()`);
    assert.deepEqual(await tick(1, 'wish'), ['ток: 16 А; цвет: белый (желательно); марка (қалаулы)', true]);
    assert.deepEqual(await tick(1, 'must'), ['ток: 16 А; цвет: белый; марка (қалаулы)', true]);
    assert.deepEqual(await tick(1, 'ask'), ['ток: 16 А; цвет: белый (уточнить); марка (қалаулы)', true], 'TAP-189: a point still to be clarified');
    assert.deepEqual(await tick(1, 'wish'), ['ток: 16 А; цвет: белый (желательно); марка (қалаулы)', true]);
    assert.deepEqual(await tick(2, 'must'), ['ток: 16 А; цвет: белый (желательно); марка', true]);
    await look('must-360-ru');
    await delay(700);
    await open('#/requests/new', { width: 360 });
    assert.equal(await evaluate("document.querySelector('#main [name=specs]').value"), 'ток: 16 А; цвет: белый (желательно); марка', 'the unfinished request');
    assert.deepEqual((await ticks()).map((x) => x[1]), ['must', 'wish', 'must']);
    await set('specs', `${'а'.repeat(200)};${'б'.repeat(790)}`);
    assert.equal((await tick(0, 'wish'))[0].length, 991, 'no room for the mark: the text stays');
    assert.ok(await evaluate("document.querySelector('#main [data-must] [role=status]').textContent.includes('1000')"));
    assert.equal((await ticks())[0][1], 'must');
    await set('specs', '');
  });

  await check('one offer, a line without characteristics, three languages and no WCAG 2.1 A/AA violation', async () => {
    const plain = form('5');
    const { id: other } = await ask(buyer, ids.buyer, 'POST', 'requests', { ...plain, items: [{ name: 'Розетка', qty: '5', unit: 'pcs' }, plain.items[1]] });
    await ask(buyer, ids.buyer, 'POST', `requests/${other}/publish`, {});
    assert.equal((await offer(first, ids.first, other, analog())).status, 200);
    await signIn(buyer);
    await open(`#/requests/${other}`);
    await says('В этой позиции нет характеристик');
    for (const [who, hash, lang, width, name] of [[buyer, `#/requests/${id}`, 'kk', 360, 'compare-360-kk'], [buyer, `#/requests/${id}`, 'en', 1280, 'compare-1280-en'], [second, `#/feed/${id}`, 'kk', 360, 'form-360-kk'], [second, `#/feed/${id}`, 'en', 1280, 'form-1280-en'], [buyer, '#/requests/new', 'ru', 360, 'request-360-ru']]) {
      await signIn(who);
      await open(hash, { lang, width });
      await evaluate("document.querySelectorAll('#main details.more-fields').forEach((x) => { x.open = true; }); true");
      assert.equal(await evaluate("(document.getElementById('main').innerText.match(/\\b(eq|must)[A-Z_]\\w+/g) ?? []).join(' ')"), '', 'a text without a translation');
      await look(name);
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });
  console.log(`equivalents: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-2000));
  throw error;
} finally {
  await chrome?.close();
  api.kill();
  await owner.query('UPDATE deal_settings SET enabled = false').catch(() => {});
  await owner.end();
}
