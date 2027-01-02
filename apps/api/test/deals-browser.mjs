// TAP-106 in a real browser (headless Chrome, no extra driver): terms in the offer form and in the comparison, a refusal, a refused old
// revision, the outcome from both sides, a narrow phone, three languages and axe-core.
// Synthetic data only; local database only. Starts the built API itself. DEALS_SHOTS=<folder> also saves pictures.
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
const port = Number(process.env.SMPL_DEALS_BROWSER_TEST_PORT ?? 3047);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.DEALS_SHOTS;
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`deals-web-${label}-${randomUUID().slice(0, 8)}@example.test`]);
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
    partialAllowed: true, items: [{ name: 'Кабель ВВГнг 3x1,5', qty, unit: 'm' }] });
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


  const shown = (name) => evaluate(`(() => { const x = document.querySelector('#main [name="${name}"]'); return Boolean(x) && !x.closest('.field').hidden; })()`);
  const send_ = () => evaluate("document.querySelector('#offer-form-h').closest('section').querySelector('button[type=submit]').click(), true");

  await check('switched off: the form, the page and the comparison are as before', async () => {
    await signIn(first);
    await open(`#/feed/${id}`);
    assert.deepEqual([await shown('paymentTerms'), await shown('warrantyMonths'), await shown('kit'), await shown('returnDays')], [false, false, false, false]);
    assert.equal(await evaluate("document.getElementById('main').innerText.includes('Не можем ответить')"), false);
    await owner.query('UPDATE deal_settings SET enabled = true');
  });

  await check('TAP-200: offer expiry and comment share both edges on a phone', async () => {
    for (const [width, lang] of [[320, 'ru'], [360, 'kk'], [390, 'ru'], [430, 'en']]) {
      await open(`#/feed/${id}`, { width, lang });
      await waitFor("document.querySelector('#main input[name=validUntil]')", 'offer expiry');
      const bounds = await evaluate(`(() => {
        const date = document.querySelector('#main input[name=validUntil]');
        const comment = date.form.elements.namedItem('comment');
        const a = date.getBoundingClientRect(), b = comment.getBoundingClientRect();
        return { left: a.left, right: a.right, height: a.height, from: b.left, to: b.right, type: date.type };
      })()`);
      assert.equal(bounds.type, 'date');
      assert.ok(bounds.height >= 44 && bounds.left >= 0 && bounds.right <= width + 1 &&
        Math.abs(bounds.left - bounds.from) <= 1 && Math.abs(bounds.right - bounds.to) <= 1,
        JSON.stringify({ width, lang, bounds }));
    }
  });

  await check('the offer form at 360 px: what the buyer asks for is said, nothing is chosen instead of the supplier', async () => {
    await open(`#/feed/${id}`, { width: 360 });
    await says('Покупатель просит: Отсрочка');
    assert.deepEqual([await evaluate("document.querySelector('#main [name=paymentTerms]').value"), await evaluate("document.querySelector('#main [name=warrantyMonths]').value")], ['none', 'none']);
    assert.deepEqual([await shown('prepayPercent'), await shown('paymentDays')], [false, false]);
    await set('price', '450');
    await set('paymentTerms', 'partial');
    assert.deepEqual([await shown('prepayPercent'), await shown('paymentDays')], [true, false]);
    await send_();
    await says('Аванс, %: ');
    await look('advance-missing-360-ru');
    await set('prepayPercent', '30');
    await set('warrantyMonths', '12');
    assert.equal(await evaluate("document.querySelector('#main [name=kit]').closest('details').open"), false, 'optional things are folded');
    await evaluate("document.querySelector('#main [name=kit]').closest('details').open = true; true");
    assert.deepEqual(await evaluate("[document.querySelector('#main [name=returnDays]').value, document.querySelectorAll('#main [name=documents]:checked').length]"), ['none', 0]);
    await set('kit', 'Кабель и бирка');
    await set('returnDays', '14');
    await evaluate("document.querySelector('#main [name=documents][value=passport]').click(), true");
    await look('form-360-ru');
  });

  await check('the buyer changed the request meanwhile: the chosen terms are asked for again, not lost and not sent', async () => {
    await ask(buyer, ids.buyer, 'POST', `requests/${id}/revisions`, form('120'));
    await send_();
    await press('Открыть новую версию заявки');
    await waitFor("document.querySelector('[data-refill]') && !document.querySelector('[data-refill]').hidden && document.querySelector('#main [name=paymentTerms]')?.value === ''", 'the terms are empty');
    assert.match(await evaluate("document.querySelector('[data-refill]').innerText"), /Условия оплаты, Гарантия, Возврат исправного товара/);
    assert.deepEqual(await evaluate("(() => { const x = document.querySelector('#main [name=kit]'), d = x.closest('details'); return [x.value, d.open, d.innerText.includes('у вас было: Кабель и бирка'), d.innerText.includes('у вас было: Паспорт изделия'), d.querySelectorAll(':checked[type=checkbox]').length]; })()"), ['', true, true, true, 0]);
    await look('again-360-ru');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM offers WHERE request_id = $1', [id])).rows[0].n, 0);
    for (const [name, value] of [['availability', 'in_stock'], ['price', '450'], ['qty', '120'], ['deliveryCost', '0'], ['leadDays', '4'], ['paymentTerms', 'partial'], ['prepayPercent', '30'], ['warrantyMonths', '12'], ['returnDays', '0'], ['kit', 'Кабель в бухте']]) await set(name, value);
    await evaluate("document.querySelectorAll('#main [name=documents]').forEach((x, i) => { if (i < 2) x.click(); }), true");
    await send_();
    await says('Аванс 30%');
    await says('12 мес.');
    const { rows: [v] } = await owner.query('SELECT payment_terms, prepay_percent, warranty_months, kit, return_days, documents FROM offer_versions v JOIN offers o ON o.id = v.offer_id WHERE o.request_id = $1', [id]);
    assert.deepEqual(v, { payment_terms: 'partial', prepay_percent: 30, warranty_months: 12, kit: 'Кабель в бухте', return_days: 0, documents: ['certificate', 'passport'] });
    await waitFor("document.querySelector('#main [name=prepayPercent]')?.value === '30'", 'the next version starts from the sent terms');
  });

  await check('another supplier refuses with a reason, takes it back and refuses again', async () => {
    await signIn(second);
    await open(`#/feed/${id}`, { width: 360 });
    await evaluate("[...document.querySelectorAll('#main summary')].find((x) => x.textContent === 'Не можем ответить на заявку').click(), true");
    await press('Отказаться от заявки');
    await waitFor("document.querySelector('#main .error-summary')", 'the reason is asked for');
    await set('reason', 'no_goods');
    await look('refuse-360-ru');
    await press('Отказаться от заявки');
    await says('Вы отказались: Нет такого товара');
    await look('refused-360-ru');
    await press('Отменить отказ');
    await says('Отказ отменён');
    await evaluate("[...document.querySelectorAll('#main summary')].find((x) => x.textContent === 'Не можем ответить на заявку').click(), true");
    await set('reason', 'deadline');
    await press('Отказаться от заявки');
    await says('Не успеваем к сроку');
    await open('#/feed', { width: 360 });
    await waitFor("[...document.querySelectorAll('#main .card .badge')].some((x) => x.textContent === 'Вы отказались')", 'the mark in the list');
    await look('list-360-ru');
  });

  await check('the buyer compares the terms, sees what differs from the wish and why others refused, without names', async () => {
    await signIn(buyer);
    await open(`#/requests/${id}?part=suppliers`);
    await says('Отказались ответить: 1');
    await says('Не успеваем к сроку: 1');
    await open(`#/requests/${id}`);
    await says('Аванс 30%');
    await open(`#/requests/${id}?part=offers`);
    await says('Вы просили: Отсрочка');
    await open(`#/requests/${id}`);
    assert.equal(await evaluate("document.getElementById('main').innerText.includes('Кабель без товара')"), false);
    await look('compare-1280-ru');
    await signIn(second);
    await open(`#/feed/${id}`);
    await set('price', '430');
    await send_();
    await says('Не указано');
    await signIn(buyer);
    await open(`#/requests/${id}`);
    await waitFor("document.querySelectorAll('#main table[aria-label] tbody tr').length >= 2", 'two offers side by side');
    assert.equal(await evaluate("document.getElementById('main').textContent.includes('Отказались ответить')"), false, 'the offer took the refusal back');
    const rest = "[...document.querySelectorAll('#main [data-completeness] tbody tr')].map((x) => [...x.children].map((y) => y.innerText.trim()))";
    assert.deepEqual(await evaluate(rest), [['Поставщик 1', 'Кабель в бухте', 'Не принимаем', 'Сертификат или декларация соответствия, Паспорт изделия'], ['Поставщик 2', 'Не указано', 'Не указано', 'Не указано']]);
    assert.ok(await evaluate("document.getElementById('main').innerText.includes('Документы Klick не проверял')"));
    await press('Сначала дешевле');
    assert.equal((await evaluate(rest))[0][0], 'Поставщик 2', 'the same order as the terms above');
    const csv = await evaluate("(async () => { let made; const real = URL.createObjectURL; URL.createObjectURL = (b) => { made = b; return real.call(URL, b); }; [...document.querySelectorAll('#main button')].find((x) => x.textContent === 'Скачать сравнение (CSV)').click(); URL.createObjectURL = real; return made.text(); })()");
    assert.ok(csv.includes('"Комплектность";"Возврат исправного товара";"Документы с товаром"') && csv.includes('"Кабель в бухте";"Не принимаем";"Сертификат или декларация соответствия, Паспорт изделия"'), csv.slice(0, 900));
    await look('two-1280-ru');
    await open(`#/requests/${id}`, { width: 360 });
    await look('two-360-ru');
  });

  await check('the outcome: the answers differ, then agree', async () => {
    const { rows: [o] } = await owner.query('SELECT id FROM offers WHERE request_id = $1 AND supplier_company_id = $2', [id, ids.first]);
    await ask(buyer, ids.buyer, 'POST', `requests/${id}/selection`, { offerId: o.id, consent: true });
    await open(`#/requests/${id}`);
    await press('Купили');
    await says('Вторая сторона ещё не ответила');
    await signIn(first);
    await open(`#/feed/${id}`, { width: 360 });
    await says('Состоялась ли покупка?');
    await look('ask-360-ru');
    await press('Не продали');
    await says('Ответы сторон разошлись');
    await look('differs-360-ru');
    await press('Продали');
    await says('Покупку подтвердили обе стороны');
    assert.equal(await evaluate("[...document.querySelectorAll('#main button')].some((x) => /родали/.test(x.textContent))"), false);
    await signIn(buyer);
    await open(`#/requests/${id}`);
    await says('Покупку подтвердили обе стороны');
  });

  await check('three languages, a phone of 360 px and no WCAG 2.1 A/AA violation', async () => {
    const other = (await ask(buyer, ids.buyer, 'POST', 'requests', form('50'))).id;
    await ask(buyer, ids.buyer, 'POST', `requests/${other}/publish`, {});
    for (const [who, at, lang, width, name] of [[first, `#/feed/${other}`, 'kk', 360, 'form-360-kk'], [first, `#/feed/${other}`, 'en', 1280, 'form-1280-en'], [first, `#/feed/${id}`, 'kk', 360, 'deal-360-kk'], [buyer, `#/requests/${id}`, 'kk', 360, 'chosen-360-kk']]) {
      await signIn(who);
      await open(at, { lang, width });
      await evaluate("document.querySelectorAll('#main details').forEach((x) => { x.open = true; }); true");
      assert.equal(await evaluate("(document.getElementById('main').innerText.match(/\\btm[A-Z_]\\w+/g) ?? []).join(' ')"), '', 'a text without a translation');
      await look(name);
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });
  console.log(`deals in a browser: ${passed} checks passed`);
} catch (error) {
  console.error(Buffer.concat(output).toString().slice(-2000));
  throw error;
} finally {
  await chrome?.close();
  api.kill();
  await owner.query('UPDATE deal_settings SET enabled = false').catch(() => {});
  await owner.end();
}
