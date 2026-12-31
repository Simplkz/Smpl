// TAP-192 in a real browser (headless Chrome): the founder's page - an empty pilot, adding a company, entries of the journal, taking one back,
// what is not known yet said in words, a plain moderator without the tab, a phone, three languages and axe-core.
// Synthetic data only; local database only. Starts the built API itself. GROWTH_SHOTS=<folder> also saves pictures.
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
const port = Number(process.env.SMPL_GROWTH_BROWSER_TEST_PORT ?? 3103), origin = `http://localhost:${port}`, apiUrl = `http://127.0.0.1:${port}`, shots = process.env.GROWTH_SHOTS;
const run = randomUUID().slice(0, 8).replace(/\d/g, (d) => 'ghijklmnop'[Number(d)]), name = `Склад роста ${run}`;
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(title, body) { await body(); passed += 1; console.log('PASS ' + title); }

const output = [];
await owner.connect();
const pilotBefore = (await owner.query('SELECT company_id, joined_at FROM pilot_companies')).rows;
const api = spawn(process.execPath, ['dist/main.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, RFQ_WEB_DEV: '', NOTIFY_WORKER: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
api.stdout.on('data', (x) => output.push(x)); api.stderr.on('data', (x) => output.push(x));
let chrome;
try {
  for (const until = Date.now() + 15000; !(await fetch(apiUrl + '/health/ready').then((r) => r.ok, () => false)); await delay(200)) if (api.exitCode !== null || Date.now() > until) assert.fail('API did not start: ' + Buffer.concat(output));
  await owner.query('DELETE FROM pilot_companies');
  const person = async (label, founder) => {
    const token = randomBytes(32).toString('base64url'), hash = createHash('sha256').update(token).digest();
    const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`growth-web-${label}-${run}@example.test`]);
    await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [hash, id]);
    if (founder !== undefined) {
      await owner.query('INSERT INTO platform_moderators (user_id, founder) VALUES ($1, $2)', [id, founder]);
      await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [id]);
      await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [hash, id]);
    }
    return { id, token };
  };
  const chief = await person('chief', true), plain = await person('plain', false), buyer = await person('buyer');
  const made = await fetch(apiUrl + '/v1/companies', { method: 'POST', headers: { Origin: origin, Cookie: `smpl_session=${buyer.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ legalName: name, businessType: 'TOO', isBuyer: true, isSupplier: true }) });
  assert.equal(made.status, 201);

  chrome = await launchChrome();
  const { send } = chrome;
  await send('Page.enable'); await send('Network.enable'); await send('Page.setBypassCSP', { enabled: true });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expression, what) => {
    for (const until = Date.now() + 10000; Date.now() < until; await delay(80)) if (await evaluate(expression).catch(() => false)) return;
    assert.fail(`timed out: ${what}; the page says: ${(await evaluate('document.getElementById("main").innerText').catch(() => '')).slice(0, 900)}`);
  };
  const says = (text) => waitFor(`document.getElementById('main').innerText.replace(/\\s/g, ' ').includes(${JSON.stringify(text)})`, text);
  const signIn = async (who) => { await send('Network.clearBrowserCookies'); await send('Network.setCookie', { name: 'smpl_session', value: who.token, url: origin, httpOnly: true, sameSite: 'Strict' }); };
  const open = async (hash, { lang = 'ru', width = 1280 } = {}) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: width < 700 ? 760 : 900, deviceScaleFactor: 1, mobile: width < 700 });
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${origin}/app/?lang=${lang}${hash}` });
    await waitFor("document.querySelector('#main h1') && !document.body.classList.contains('is-starting') && document.getElementById('waiting')?.hidden !== false", `the page ${hash}`);
    await evaluate('window.confirm = () => true');
  };
  const problems = [];
  const look = async (title) => {
    await evaluate(axeSource + '; true');
    problems.push(...(await evaluate("axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }).then((r) => r.violations.map((v) => v.id + ': ' + v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')))")).map((x) => `${title}: ${x}`));
    const wide = await evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
    if (wide > 0) problems.push(`${title}: wider than the screen by ${wide} px`);
    if (shots) writeFileSync(join(shots, `${title}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })).data, 'base64'));
  };
  const set = (field, value) => evaluate(`(() => { const x = document.querySelector('[data-entry] [name="${field}"], #main [role=search] [name="${field}"]'); x.value = ${JSON.stringify(value)}; x.dispatchEvent(new Event(x.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return x.value; })()`);
  const press = async (text) => {
    const found = `[...document.querySelectorAll('#main button')].find((b) => !b.disabled && b.textContent.trim() === ${JSON.stringify(text)})`;
    await waitFor(`Boolean(${found})`, `the button ${text}`); await evaluate(`(${found}).click(), true`);
  };
  const fact = (key) => evaluate(`[...document.querySelectorAll('#main dt')].find((x) => x.textContent.trim() === ${JSON.stringify(key)})?.nextElementSibling.textContent.trim()`);
  const record = async (kind, values, answer) => {
    await evaluate("document.querySelector('[data-entry]').open = true"); await set('kind', kind);
    for (const [field, value] of Object.entries(values)) assert.equal(await set(field, value), value, field);
    await press('Записать'); await says(answer);
    // A second sending is held back for a moment after the first one.
    await delay(1600);
  };

  await check('an empty pilot says so, names the data as invented and does not make up a figure', async () => {
    await signIn(chief); await open('#/moderation/founder');
    await says('Тестовый стенд'); await says('В пилоте пока нет компаний');
    assert.equal(await fact('Доход с клиента за всё время (LTV)'), 'мало истории');
    assert.equal(await fact('Валовая маржа'), 'нет оплат');
    assert.equal(await fact('Цена привлечения (CAC)'), 'расходы не внесены');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-entry] [name=kind] option')].map((x) => x.value)"), ['support', 'cost'], 'nothing to say of a customer yet');
    await look('founder-empty-1280');
  });

  await check('a company is found and added; the page counts it from now', async () => {
    await set('q', name); await press('Найти'); await press('Добавить в пилот');
    await waitFor(`document.querySelector('#fd-clients').parentElement.querySelector('table')?.innerText.includes(${JSON.stringify(name)})`, 'the company in the table');
    assert.equal(await fact('Компании-покупатели'), '1');
    await says('мало данных');
    assert.equal(await evaluate("document.querySelector('[data-health]').dataset.health"), 'New', 'just added, nothing done yet');
  });

  await check('entries: a stage with a reason, time, a price, a cost; contacts are refused beside the field', async () => {
    await evaluate("document.querySelector('[data-entry]').open = true"); await set('kind', 'stage');
    const hidden = () => evaluate("document.querySelector('[data-entry] [name=reason]').closest('.field').hidden");
    assert.equal(await hidden(), true); await set('stage', 'stopped'); assert.equal(await hidden(), false);
    await set('kind', 'support'); await set('note', 'перезвонить +7 701 000 00 02'); await press('Записать');
    await waitFor("document.querySelector('[data-entry] [data-field=note] .error, [data-entry] [name=note][aria-invalid=true]')", 'the note is refused');
    await delay(1600);
    await open('#/moderation/founder');
    await record('stage', { stage: 'started' }, 'Начал первую закупку');
    await record('time', { before: '120', after: '30' }, 'было 120 мин, стало 30 мин');
    await record('price', { plan: 'buyer_pro', amount: '9900', answer: 'agreed' }, 'Согласен на словах');
    await record('cost', { cost: 'marketing', amount: '15000' }, 'Привлечение: 15 000');
    assert.equal(await fact('Цена привлечения (CAC)'), 'нет оплат', 'money was spent, nobody has paid');
    assert.equal(await fact('Время на закупку со слов клиентов'), 'случаев: 1, нужно 5');
    assert.equal(await evaluate("document.querySelector('[data-criterion=fdCrPaid]').innerText.includes('не выполнен')"), true, 'a spoken yes is not a payment');
    await look('founder-full-1280');
  });

  await check('a mistaken entry is taken back and stays readable', async () => {
    const before = await evaluate("document.querySelectorAll('[data-journal] li').length");
    await press('Отменить запись');
    await waitFor(`document.querySelectorAll('[data-journal] li').length === ${before + 1}`, 'one more line');
    await says('отменена'); await says('Отмена записи');
    assert.equal(await fact('Цена привлечения (CAC)'), 'расходы не внесены');
  });

  await check('the period and the choice of companies are in the address', async () => {
    await evaluate("(() => { const x = document.querySelector('#main [name=companies]'); x.value = 'all'; x.dispatchEvent(new Event('change')); })()");
    await waitFor("location.hash.includes('companies=all') && document.querySelector('#main [name=companies]')?.value === 'all'", 'all companies');
  });

  await check('a phone, Kazakh and English', async () => {
    for (const [lang, width] of [['ru', 360], ['kk', 360], ['en', 768], ['kk', 1280]]) { await open('#/moderation/founder', { lang, width }); await waitFor("document.querySelector('[data-journal]')", 'the journal'); await look(`founder-${lang}-${width}`); }
    const missing = await evaluate("[...document.querySelectorAll('#main *')].filter((x) => !x.children.length && /^fd[A-Z]/.test(x.textContent.trim())).map((x) => x.textContent)");
    assert.deepEqual(missing, []);
  });

  await check('a plain moderator has neither the tab nor the page', async () => {
    await signIn(plain); await open('#/moderation/metrics');
    assert.equal(await evaluate("Boolean(document.querySelector('a[href=\"#/moderation/founder\"]'))"), false);
    await open('#/moderation/founder');
    assert.equal(await evaluate("Boolean(document.querySelector('#fd-money'))"), false);
    await signIn(chief); await open('#/moderation/metrics');
    assert.equal(await evaluate("Boolean(document.querySelector('a[href=\"#/moderation/founder\"]'))"), true);
  });

  await check('how a customer goes is said by actions: new, to be called, under way, regular, left', async () => {
    const at = (days) => new Date(Date.UTC(2027, 5, 30) - days * 86400_000).toISOString();
    const said = await evaluate(`import('/app/founder.js').then(({ health }) => ${JSON.stringify([
      { joinedAt: at(3), tasks: 0, useful: 0, answers: 0, lastAt: null }, { joinedAt: at(20), tasks: 0, useful: 0, answers: 0, lastAt: null }, { joinedAt: at(40), tasks: 1, useful: 0, answers: 0, lastAt: at(2) },
      { joinedAt: at(40), tasks: 3, useful: 2, answers: 0, lastAt: at(2) }, { joinedAt: at(40), tasks: 3, useful: 2, answers: 0, lastAt: at(15) }, { joinedAt: at(40), tasks: 0, useful: 0, answers: 2, lastAt: at(1) },
      { joinedAt: at(40), tasks: 3, useful: 2, answers: 0, lastAt: at(1), stage: 'stopped' }])}.map((x) => { const r = health(x, ${Date.UTC(2027, 5, 30)}); return [r.state, r.n]; }))`);
    assert.deepEqual(said, [['New', 0], ['Call', 0], ['Going', 1], ['Steady', 3], ['Call', 2], ['Steady', 3], ['Stopped', 3]]);
  });

  await check('the calculator: expected and measured apart, nothing made up, a loss stays a loss', async () => {
    const full = { count: 10, hour: 3000, nowPrep: 120, newPrep: 60, nowCollect: 180, newCollect: 60, nowCompare: 60, newCompare: 60 };
    const count = (v) => evaluate(`import('/app/benefit.js').then(({ benefit }) => JSON.stringify(benefit(${JSON.stringify(v)}), (k, x) => (x === Infinity ? 'never' : x)))`).then(JSON.parse);
    const free = await count(full); // 180 minutes × 10 = 30 hours × 3 000
    assert.deepEqual([free.expected.hours, free.expected.worth, free.expected.net, free.expected.ratio, free.expected.payback, free.expected.enough], [30, 90000, 90000, null, null, null]);
    assert.deepEqual(free.actual.missing, ['done', 'was', 'became']);
    const paid = (await count({ ...full, plan: 30000, other: 5000, setup: 100000, staff: 2, train: 3 })).expected;
    assert.deepEqual([paid.net, paid.once, paid.year, paid.half, paid.enough], [55000, 118000, 542000, 10000, 4]);
    assert.ok(Math.abs(paid.ratio - 542000 / 538000) < 1e-9 && Math.abs(paid.payback - 118000 / 55000) < 1e-9);
    const worse = (await count({ ...full, newPrep: 400, plan: 1000, setup: 5000 })).expected;
    assert.ok(worse.net < 0 && worse.half <= worse.net && worse.payback === 'never' && worse.enough === 'never', 'more time than before is a loss, and half of a loss is not better');
    assert.equal((await count({ hour: 3000, done: 4, was: 300, became: 100 })).actual.few, true);
    const real = (await count({ hour: 3000, done: 6, was: 300, became: 100, confirmed: 40000, spent: 30000 })).actual;
    assert.deepEqual([real.hours, real.worth, real.net], [20, 60000, 70000]);
    await send('Network.clearBrowserCookies'); await open('#/benefit');
    assert.equal(await evaluate("[...document.querySelectorAll('.bn input')].every((x) => x.value === '')"), true, 'no figure of ours');
    await says('Чтобы посчитать, заполните');
    const type = (values) => evaluate(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(values)})) { const x = document.querySelector('.bn [name=' + k + ']'); x.value = v; x.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
    await type(full); await says('90 000');
    assert.equal(await evaluate("document.querySelector('[data-actual] dl') === null"), true, 'an expectation is not a result');
    await type({ count: 'десять' }); assert.equal(await evaluate("document.querySelector('.bn [name=count]').getAttribute('aria-invalid') + (document.querySelector('[data-expected] dl') === null)"), 'truetrue');
    for (const [lang, width] of [['ru', 360], ['kk', 390], ['en', 768], ['ru', 1280]]) { await open('#/benefit', { lang, width }); await type({ ...full, plan: 30000, setup: 100000, done: 6, was: 300, became: 100 }); await look(`benefit-${lang}-${width}`); }
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#main *')].filter((x) => !x.children.length && /^bn[A-Z_]/.test(x.textContent.trim())).map((x) => x.textContent)"), []);
  });

  await check('no violation of WCAG A and AA and nothing wider than the screen', async () => assert.deepEqual(problems, []));
  console.log(`growth-browser: ${passed} checks passed`);
} finally {
  await chrome?.close?.();
  await owner.query('DELETE FROM pilot_companies').catch(() => {});
  for (const x of pilotBefore) await owner.query('INSERT INTO pilot_companies (company_id, joined_at) VALUES ($1, $2)', [x.company_id, x.joined_at]).catch(() => {});
  api.kill();
  await owner.end();
}
