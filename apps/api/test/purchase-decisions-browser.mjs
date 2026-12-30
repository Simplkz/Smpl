// TAP-131, TAP-132 in a real browser (headless Chrome, no extra driver): the ways, the rules, saving, approval, giving out the lines, a narrow
// phone, three languages and axe-core.
// Synthetic data only; local database only. Starts the built API itself. DECISION_SHOTS=<folder> also saves pictures.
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
const port = Number(process.env.SMPL_DECISIONS_BROWSER_TEST_PORT ?? 3072);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.DECISION_SHOTS;
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`decide-web-${label}-${randomUUID().slice(0, 8)}@example.test`]);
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
  const form = (qty) => ({ title: 'Кабель для мастерской', categoryCode: 'cables', neededBy: new Date(Date.now() + 14 * day).toISOString().slice(0, 10), offersDueAt: new Date(Date.now() + 3 * day).toISOString(), paymentTerms: 'postpay',
    partialAllowed: true, items: [{ name: 'Кабель ВВГнг 3x1,5', qty, unit: 'm' }, { name: 'Гофра 20 мм', qty, unit: 'm' }] });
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


  await owner.query('UPDATE deal_settings SET enabled = true');
  const offer = (who, company, prices, delivery, leadDays, paymentTerms) => ask(who, company, 'PUT', `feed/${id}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: delivery, leadDays, vatIncluded: true, paymentTerms, validUntil: new Date(Date.now() + 10 * day).toISOString(), requestRevision: 1,
    items: prices.map((p, i) => ({ lineNo: i + 1, availability: 'in_stock', unitPriceMinor: p })) });
  await offer(first, ids.first, ['50000', '20000'], '0', 5, 'postpay');
  await offer(second, ids.second, ['60000', '10000'], '100000', 1, 'prepay');
  const ways = () => evaluate("[...document.querySelectorAll('.dc-way')].map((x) => x.dataset.kind + ' ' + x.querySelector('.dc-sum').textContent.replace(/\\D/g, '') + (x.getAttribute('aria-pressed') === 'true' ? ' *' : ''))");

  await check('TAP-176: the offers in one table and the recommendation beside them', async () => {
    await signIn(buyer);
    await open(`#/requests/${id}`);
    const sum = () => evaluate("document.querySelector('.aside .dc-sum')?.textContent.replace(/\\D/g, '') ?? null");
    await waitFor("document.querySelector('.aside .dc-sum')", 'the recommendation');
    assert.equal(await sum(), '61000');
    await set('scene', 'single');
    assert.equal(await sum(), '70000', 'one supplier');
    assert.match(await evaluate("document.querySelector('.aside').innerText.replace(/\\s+/g, ' ')"), /Ближайшая альтернатива[^]*61 000[^]*расчёт, а не решение/);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM purchase_decisions WHERE request_id = $1', [id])).rows[0].n, 0, 'the panel saves nothing');
    // The limits recount what has come; the decision opens with the same limits.
    await set('scene', 'cheapest');
    await evaluate("document.querySelector('[name=asAfter]').click(), true");
    await waitFor("document.querySelector('.aside .dc-sum')?.textContent.replace(/\\D/g, '') === '70000'", 'without prepayment');
    assert.equal(await evaluate("document.querySelector('.aside .actions a').getAttribute('href')"), `#/requests/${id}/decision?noPrepay=1`);
    assert.match(await evaluate("document.querySelector('.aside').innerText.replace(/\\s+/g, ' ')"), /Другого варианта нет/, 'what the limits exclude is no alternative');
    await set('asDays', '1');
    await waitFor("document.querySelector('.aside-none')", 'nothing fits');
    assert.equal(await sum(), null, 'and no sum is shown');
    await evaluate("document.querySelector('[name=asAfter]').click(), true");
    await set('asDays', '');
    await waitFor("document.querySelector('.aside .dc-sum')?.textContent.replace(/\\D/g, '') === '61000'", 'back');
    await press('По позициям');
    const rows = () => evaluate("[...document.querySelectorAll('.dt [data-row]')].map((x) => x.dataset.row)");
    assert.deepEqual((await rows()).sort(), ['1-1', '1-2', '2-1', '2-2']);
    await evaluate("document.querySelector('[data-sort=price]').click(), true");
    assert.deepEqual(await rows(), ['2-2', '2-1', '1-1', '1-2'], 'the cheapest first');
    await evaluate("document.querySelector('[data-sort=price]').click(), true");
    assert.deepEqual([await rows(), await evaluate("document.querySelector('[data-sort=price]').parentElement.getAttribute('aria-sort')")], [['1-2', '1-1', '2-1', '2-2'], 'descending']);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.dt-box .chip[data-kind]')].map((x) => x.textContent)"), ['Все 4', 'Как в заявке, со слов поставщика 4', 'В расчёте 4']);
    await set('dtFind', 'гофра');
    assert.deepEqual(await rows(), ['2-1', '2-2'], 'found by the name');
    await evaluate("document.querySelector('.dt [data-row=\"2-2\"] input').click(), true");
    await waitFor("[...document.querySelectorAll('.dt-tools button')].some((x) => x.textContent === 'Скачать выбранные: 1')", 'one line is marked');
    await evaluate("document.querySelector('.dt [data-row=\"2-2\"] .link-btn').click(), true");
    assert.match(await evaluate("document.querySelector('.dt-more:not([hidden])').innerText"), /Предложение в Klick[^]*Klick их не проверял/);
    assert.equal(await evaluate("document.querySelectorAll('.dt .badge-ok').length === document.querySelectorAll('.dt [data-row]').length"), true, 'only the term of the price is green: nobody confirmed the goods');
    await look('lines-1280-ru');
    // TAP-189: by line, and what is different inside a line.
    await evaluate("document.querySelector('[data-flip=cpGroup]').click(), document.querySelector('[name=dtFind]').value = '', document.querySelector('[name=dtFind]').dispatchEvent(new Event('input')), true");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.dt-group')].map((x) => x.textContent)"), ['1. Кабель ВВГнг 3x1,5', '2. Гофра 20 мм']);
    await evaluate("document.querySelector('[data-flip=cpDiffer]').click(), true");
    const apart = await evaluate("[...document.querySelectorAll('.dt [data-row=\"1-1\"] .is-apart')].map((x) => x.dataset.label)");
    assert.ok(apart.includes('Цена за единицу') && !apart.includes('НДС'), apart.join());
    await look('differ-1280-ru');
    await evaluate("document.querySelector('.dt-cols').open = true, document.querySelector('[name=dtColumn][value=vat]').click(), true");
    assert.equal(await evaluate("Boolean(document.querySelector('[data-sort=vat]'))"), false, 'a column is put away');
    await open(`#/requests/${id}`, { lang: 'kk', width: 360 });
    await waitFor("document.querySelector('.dt [data-row]')", 'the view is kept');
    assert.equal(await evaluate("Boolean(document.querySelector('[data-sort=vat]'))"), false, 'and stays away');
    await evaluate("document.querySelector('.aside').open = true, document.querySelector('.dt .link-btn').click(), true");
    await look('lines-360-kk');
    await evaluate("localStorage.removeItem('klick-view'), localStorage.removeItem('klick-columns'), true");
  });
  await check('from the request to the ways: the sums, the chosen one, the rules in the address', async () => {
    await signIn(buyer);
    await open(`#/requests/${id}`);
    await press('Подобрать лучший вариант');
    await waitFor("document.querySelectorAll('.dc-way').length === 3", 'three ways');
    assert.deepEqual(await ways(), ['cheapest 61000 *', 'single 70000', 'fastest 71000']);
    await look('decision-1280-ru');
    await press('Без предоплаты и аванса');
    await waitFor("document.querySelectorAll('.dc-way').length === 1", 'one supplier is left');
    assert.deepEqual([await ways(), await evaluate('location.hash.split("?")[1]')], [['cheapest 70000 *'], 'noPrepay=1']);
    await set('maxDays', '1');
    await says('При этих условиях весь список купить нельзя');
    await press('Снять ограничение срока');
    await waitFor("document.querySelectorAll('.dc-way').length === 1", 'the way is back');
    await press('Без предоплаты и аванса');
    await waitFor("document.querySelectorAll('.dc-way').length === 3", 'three ways again');
    // TAP-143: what the offer has no field for is entered by the buyer, and the count says it is approximate.
    await evaluate("[...document.querySelectorAll('#main details summary')].find((x) => x.textContent === 'Дополнительные расходы и условия').click(), true");
    await set('receiving', 'много');
    await press('Пересчитать');
    await waitFor("document.querySelector('[name=receiving]').getAttribute('aria-invalid') === 'true'", 'the wrong sum is marked');
    await set('receiving', '500');
    await evaluate("(() => { const x = document.querySelector('[name=percent]'); x.value = '50'; return true; })()");
    await press('Пересчитать');
    await waitFor("document.querySelector('[data-approx]')", 'approximate');
    await look('decision-costs-1280-ru');
    await open(`#/requests/${id}/decision?receivingMinor=50000&extras=1:::50`, { width: 360 });
    await waitFor("document.querySelector('[data-approx]')", 'the address keeps the rules');
    await look('decision-costs-360-ru');
    await open(`#/requests/${id}/decision`);
    await waitFor("document.querySelectorAll('.dc-way').length === 3", 'three ways without them');
  });
  await check('TAP-150 weights choose the weighed way and stay in the address; the table of prices; a plan without its source is not saved', async () => {
    await evaluate("[...document.querySelectorAll('#main details summary')].find((x) => x.textContent === 'Взвесить варианты').click(), true");
    await set('w_time', '3');
    await waitFor("location.hash.includes('weights=0%3A3%3A0%3A0') && document.querySelector('.dc-way[aria-pressed=true]')?.dataset.kind === 'fastest'", 'only the time matters: the fastest way');
    await says('Сбалансированный');
    await evaluate("document.querySelector('.dc-matrix').open = true, true");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.dc-matrix tbody tr')].map((r) => [...r.querySelectorAll('td')].map((c) => c.classList.contains('is-chosen')))"), [[false, true], [false, true]]);
    await look('decision-weights-1280-ru');
    await open(`#/requests/${id}/decision?weights=1:1:0:0`, { width: 360 });
    await waitFor("document.querySelector('.dc-way')", 'the ways on a phone');
    await evaluate("document.querySelector('.dc-matrix').open = true, true");
    await look('decision-weights-360-ru');
    await open(`#/requests/${id}/decision`);
    await waitFor("document.querySelector('[name=plan]')", 'the plan');
    await set('plan', '65000');
    await press('Сохранить решение');
    await waitFor("document.querySelector('[name=planSource]').getAttribute('aria-invalid') === 'true'", 'the source is asked for');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM purchase_decisions WHERE request_id = $1', [id])).rows[0].n, 0);
    await set('planSource', 'ТЕСТ Бюджет');
  });
  await check('saved, returned with a remark, saved again and approved; the list of purchases follows', async () => {
    await press('Сохранить решение');
    await says('Решение сохранено, отчёт готов.');
    await press('Вернуть с замечанием');
    await says('Напишите, что исправить');
    await set('remark', 'Проверьте предоплату');
    await press('Вернуть с замечанием');
    await says('Решение возвращено с замечанием.');
    await open('#/purchases');
    await press('Исправить замечания: Кабель для мастерской');
    await waitFor("document.querySelectorAll('.dc-way').length === 3", 'the ways');
    await press('Сохранить решение');
    await says('Решение сохранено, отчёт готов.');
    await open('#/research/approvals');
    await says('Решения по закупкам');
    await look('approvals-1280-ru');
    await press('Рассмотреть: Кабель для мастерской');
    await press('Согласовать');
    await says('Решение согласовано.');
    await set('paid', '62000');
    await press('Сохранить');
    await says('Фактическая сумма сохранена.');
    await waitFor("document.querySelector('[data-plan]').innerText.includes('62 000') || /62\\s000/.test(document.querySelector('[data-plan]').innerText)", 'the paid sum');
    await look('report-1280-ru');
    const pack = await evaluate("Promise.all([...document.querySelectorAll('[data-package] a')].map((x) => fetch(x.href).then(async (r) => [r.status, r.headers.get('content-type').split(';')[0], (await r.arrayBuffer()).byteLength > 3000])))");
    assert.deepEqual(pack.map((x) => [x[0], x[2]]), [[200, true], [200, true], [200, true]], 'three files of the package');
  });
  await check('TAP-158: the plan and the result in the analytics: confirmed and expected stand apart, in three languages', async () => {
    const see = async (options) => { await open('#/analytics', options); await waitFor("document.getElementById('an-plan')", 'the plan and the result'); return evaluate("document.getElementById('an-plan').closest('section').innerText.replace(/\\s+/g, ' ')"); };
    assert.match(await see(), /без плана: 1\. Сравнивать их не с чем\. План записывается/, 'without a plan there are no figures');
    // The plan is written with the decision; here it is put into the saved one, past the guard that keeps decisions as they are.
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query("UPDATE purchase_decisions SET body = jsonb_set(body, '{baseline}', '{\"minor\": \"7000000\", \"source\": \"ТЕСТ Бюджет мастерской\"}') WHERE request_id = $1 AND status = 'approved'", [id]);
    await owner.query('COMMIT');
    assert.match(await see(), /Ниже плана, подтверждено оплатой 8 000[^]*Закупок: 1\.[^]*Ниже плана, ожидается -[^]*ТЕСТ Бюджет мастерской[^]*62 000[^]*ниже на 8 000/);
    await look('plan-1280-ru');
    // TAP-163: one case is a case, not a figure; no saving of time is claimed.
    const time = async () => evaluate("document.getElementById('an-time').closest('section').innerText.replace(/\\s+/g, ' ')");
    assert.match(await time(), /экономия времени не показывается[^]*От заявки до решения -[^]*Завершено: 1 из 1\. Время покажем, когда их будет не меньше пяти/);
    await see({ lang: 'kk', width: 360 });
    await look('plan-360-kk');
    const { rows: [kept] } = await owner.query('DELETE FROM decision_results r USING purchase_decisions d WHERE d.id = r.decision_id AND d.request_id = $1 RETURNING r.*', [id]);
    assert.match(await see(), /подтверждено оплатой -[^]*Это ещё не экономия\.[^]*Не внесено[^]*\(ожидается\)/);
    await see({ lang: 'en', width: 360 });
    await look('plan-360-en');
    await owner.query('INSERT INTO decision_results SELECT * FROM jsonb_populate_record(NULL::decision_results, $1)', [JSON.stringify(kept)]);
    // TAP-174: what the report shows after the approval is asked for before the decision comes.
    await open('#/purchases');
    await evaluate(`performance.clearResourceTimings(), location.hash = '#/requests/${id}/report', true`);
    await waitFor("document.querySelector('#main [name=consent]')", 'the report with its next step');
    const times = await evaluate("Object.fromEntries(performance.getEntriesByType('resource').filter((x) => x.name.includes('/v1/')).map((x) => [x.name.split('/').at(-1), [x.startTime, x.responseEnd]]))");
    for (const part of ['offers', 'allocations']) assert.ok(times[part]?.[0] < times.decision[1], `${part} wait for the decision: ${JSON.stringify(times)}`);
  });
  await check('approval opens nothing; the lines are given out only with the consent', async () => {
    const given = async () => (await owner.query('SELECT line_no FROM request_allocations WHERE request_id = $1 ORDER BY line_no', [id])).rows.map((x) => x.line_no);
    assert.deepEqual(await given(), []);
    await press('Распределить и открыть контакты');
    await says('Подтвердите согласие').catch(() => waitFor("document.querySelector('#main .error-summary')", 'the consent is asked for'));
    assert.deepEqual(await given(), []);
    await evaluate("document.querySelector('#main [name=consent]').click(), true");
    await press('Распределить и открыть контакты');
    await waitFor(`location.hash === '#/requests/${id}'`, 'the page of the request');
    await waitFor("document.getElementById('alloc-h')", 'the lines are given out');
    assert.deepEqual(await given(), [1, 2]);
  });
  await check('a better price: asked for on the card of an offer, seen by the supplier, answered', async () => {
    const other = (await ask(buyer, ids.buyer, 'POST', 'requests', form('10'))).id;
    await ask(buyer, ids.buyer, 'POST', `requests/${other}/publish`, {});
    const answer = (prices) => ask(first, ids.first, 'PUT', `feed/${other}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true, validUntil: new Date(Date.now() + 10 * day).toISOString(), requestRevision: 1, items: prices.map((p, i) => ({ lineNo: i + 1, availability: 'in_stock', unitPriceMinor: p })) });
    await answer(['50000', '20000']);
    await signIn(buyer);
    await open(`#/requests/${other}?part=offers`, { width: 360 });
    await evaluate("document.querySelector('#main .sa-ask').open = true, true");
    await look('ask-360-ru');
    await press('Отправить просьбу');
    await says('Ждём ответа.');
    await signIn(first);
    await open(`#/feed/${other}`, { width: 360 });
    await says('Покупатель просит цену лучше');
    await look('asked-360-ru');
    await answer(['45000', '20000']);
    await signIn(buyer);
    await open(`#/requests/${other}?part=offers`);
    await says('Поставщик обновил предложение после вашей просьбы');
    await ask(buyer, ids.buyer, 'POST', `requests/${id}/close`, { reason: 'supplier_selected' });
    await signIn(second);
    await open(`#/feed/${id}`, { lang: 'kk', width: 360 });
    await says('Неге сіз таңдалмадыңыз');
    await look('why-360-kk');
    await signIn(buyer);
  });
  await check('TAP-138: a finished purchase is repeated with one press: the list goes along, prices and dates do not', async () => {
    await open('#/purchases');
    await press('Повторить закупку: Кабель для мастерской');
    await waitFor(`location.hash === '#/requests/${id}/repeat' && document.querySelector('#main [name=name]')`, 'the form');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#main [name=name]')].map((x) => x.value)"), ['Кабель ВВГнг 3x1,5', 'Гофра 20 мм']);
  });
  await check('TAP-189 the simulator: an unfit cheap offer is out, another requirement and quantity recount at once and explain themselves; a trial is not saved', async () => {
    const need = form('100');
    need.title = 'Автоматы для щита';
    need.items = [{ name: 'Автомат 1P', qty: '100', unit: 'pcs', specs: 'Ток: 16 А; Характеристика: C; Цвет (уточнить)', analogsAllowed: true }];
    const shield = (await ask(buyer, ids.buyer, 'POST', 'requests', need)).id;
    await ask(buyer, ids.buyer, 'POST', `requests/${shield}/publish`, {});
    const put = (who, company, item, more) => ask(who, company, 'PUT', `feed/${shield}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 3, vatIncluded: true, paymentTerms: 'postpay', validUntil: new Date(Date.now() + 10 * day).toISOString(), requestRevision: 1, ...more, items: [{ lineNo: 1, availability: 'in_stock', ...item }] });
    await put(first, ids.first, { unitPriceMinor: '50000', analog: true, analogNote: 'ТЕСТ Другая серия', analogParams: [{ asked: 'Ток: 16 А', meets: true, value: '25 А' }, { asked: 'Характеристика: C', meets: false, value: 'B' }] });
    await put(second, ids.second, { unitPriceMinor: '90000' });
    await signIn(buyer);
    await open(`#/requests/${shield}/decision?analogs=1:1`);
    const text = (at) => evaluate(`document.querySelector('${at}')?.innerText.replace(/\\s+/g, ' ') ?? null`);
    await waitFor("document.querySelector('.dc-way')", 'the way');
    assert.deepEqual(await ways(), ['cheapest 90000 *'], 'the cheaper one does not meet a mandatory requirement');
    assert.match(await text('[data-outs]'), /Поставщик 1[^]*нужно «Характеристика: C», предложено «B»/);
    assert.match(await text('.dc-unfit'), /ТЕСТ Другая серия[^]*Не соответствует/);
    assert.doesNotMatch(await evaluate("document.getElementById('main').innerText"), /\bnull\b|undefined|\{\w+\}/);
    await look('intelligence-1280-ru');
    const change = async (at, value) => { await evaluate(`(() => { const x = ${at}; if (x.type === 'checkbox') x.click(); else { x.value = ${JSON.stringify(value ?? '')}; x.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`); await delay(300); await waitFor("!document.querySelector('.dc-result').hasAttribute('aria-busy')", 'counted'); };
    await evaluate("document.querySelector('[data-sim]').open = true, true");
    await change("document.querySelectorAll('[data-sim] [name=simFree]')[1]");
    assert.match(await text('[data-change]'), /Было Поставщик 2[^]*Стало Поставщик 1[^]*50 000[^]*Снова подходят: Поставщик 1/);
    await change("document.querySelectorAll('[data-sim] [name=simPoint]')[0]", 'не менее 20 А');
    assert.match(await text('[data-change]'), /Поставщик 2[^]*не выполнено обязательное требование/);
    await change("document.querySelector('[data-sim] [name=simQty]')", '200');
    assert.deepEqual([await ways(), await evaluate("document.querySelector('.dc-best [data-open]').innerText.includes('изменены для пробы')"), await evaluate("Boolean(document.querySelector('[data-save]'))"), await evaluate("location.hash.includes('qty')")], [['cheapest 100000 *'], true, false, false]);
    await says('Это проба');
    await look('trial-1280-ru');
    await press('Вернуть условия заявки');
    await waitFor("document.querySelector('[data-save]') && !document.querySelector('[data-trial]')", 'back to the request');
    assert.deepEqual(await ways(), ['cheapest 90000 *']);
    await set('budget', '1000');
    await evaluate("document.querySelector('[name=budget]').dispatchEvent(new Event('change', { bubbles: true })), true");
    await says('В бюджет не укладывается ни один вариант');
    assert.equal(await evaluate("document.querySelector('.dc-best').hidden"), true, 'no recommendation is made up');
    await press('Снять бюджет');
    await waitFor("document.querySelector('.dc-way')", 'the way is back');
    // The assistant and the source it names.
    await evaluate("document.querySelector('[data-q=unfit]').click(), true");
    assert.match(await text('.co-out'), /Факт Поставщик 1, 1\. Автомат 1P: нужно «Характеристика: C», предложено «B»[^]*Рекомендация/);
    await evaluate("(() => { const x = document.querySelector('[name=coAsk]'); x.value = 'что если увеличить количество'; x.closest('form').requestSubmit(); return true; })()");
    await waitFor("document.querySelector('.co-out').innerText.includes('Предположение')", 'a trial with more');
    assert.match(await text('.co-out'), /Расчёт Было 90 000[^]*станет 108 000/);
    await evaluate("(() => { const x = document.querySelector('[name=coAsk]'); x.value = 'какая завтра погода'; x.closest('form').requestSubmit(); return true; })()");
    await waitFor("document.querySelector('.co-out').innerText.includes('Такого ответа')", 'no answer is made up');
    await look('assistant-1280-ru');
    await evaluate("document.querySelector('[data-sources] tbody tr button').click(), true");
    assert.match(await evaluate("document.querySelector('dialog[open]').innerText.replace(/\\s+/g, ' ')"), /Источник: Поставщик 1[^]*Предложение в Klick[^]*Klick их не проверял[^]*25 А/);
    await look('source-1280-ru');
    await evaluate("document.querySelector('dialog[open]').close(), true");
    await open(`#/requests/${shield}?part=history`);
    await waitFor("document.querySelectorAll('.trail > li').length === 2", 'the history');
    assert.match(await text('.trail'), /Поставщик 2: получено предложение, 90 000/);
    await open(`#/requests/${shield}?part=docs`);
    await waitFor("document.querySelectorAll('[data-sources] tbody tr').length === 2", 'the sources of the request');
    await open(`#/requests/${shield}/decision`);
    await press('Сохранить решение');
    await says('Решение сохранено, отчёт готов.');
    await press('Пересчитать и сверить');
    await says('Совпало:');
    for (const [lang, width] of [['kk', 360], ['ru', 620], ['en', 768], ['ru', 1200]]) {
      await open(`#/requests/${shield}/decision?analogs=1:1`, { lang, width });
      await waitFor("document.querySelector('.dc-way')", 'the way');
      await evaluate("document.querySelector('[data-sim]').open = true, document.querySelector('[data-q=risks]').click(), true");
      assert.equal(await evaluate("(document.getElementById('main').innerText.match(/\\b(dc|cp|co|sr|tr|rs)[A-Z_]\\w+/g) ?? []).join(' ')"), '', 'a text without a translation');
      assert.deepEqual(await evaluate("[...document.querySelectorAll('#main .panel > table.stack')].filter((x) => x.getBoundingClientRect().right > x.parentElement.getBoundingClientRect().right).length"), 0, `a table wider than its card at ${width}`);
      assert.ok(await evaluate("(() => { const x = document.querySelector('.dc-aside'); return x.scrollHeight <= x.clientHeight + 1; })()"), 'the conditions above the ways have no scroll of their own');
      await look(`intelligence-${width}-${lang}`);
    }
    await open(`#/requests/${shield}?part=history`, { lang: 'kk', width: 360 });
    await waitFor("document.querySelectorAll('.trail > li').length === 3", 'the history with the decision');
    await look('history-360-kk');
  });
  await check('three languages, a phone of 360 px and no WCAG 2.1 A/AA violation', async () => {
    for (const [at, lang, width, name] of [['decision', 'kk', 360, 'decision-360-kk'], ['decision?maxDays=1&noPrepay=1', 'kk', 360, 'none-360-kk'], ['report', 'kk', 360, 'report-360-kk'], ['decision', 'en', 1280, 'decision-1280-en'], ['report', 'en', 1280, 'report-1280-en']]) {
      await open(`#/requests/${id}/${at}`, { lang, width });
      assert.equal(await evaluate("(document.getElementById('main').innerText.match(/\\bdc[A-Z_]\\w+/g) ?? []).join(' ')"), '', 'a text without a translation');
      await look(name);
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });
  console.log(`decisions in a browser: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-2000));
  throw error;
} finally {
  await chrome?.close();
  api.kill();
  await owner.query('UPDATE deal_settings SET enabled = false').catch(() => {});
  await owner.end();
}
