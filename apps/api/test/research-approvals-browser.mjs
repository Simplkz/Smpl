// TAP-123: approval inside the company in a real browser (headless Chrome): send, the notice, the decision, take back, a phone, axe-core.
// Synthetic data only; local database only. Starts the built API itself.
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
const port = Number(process.env.SMPL_RESEARCH_APPROVALS_BROWSER_TEST_PORT ?? 3066);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.RESEARCH_SHOTS;
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }
async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id", [`research-web-${label}-${randomUUID().slice(0, 8)}@example.test`]);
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
  const buyer = await user('buyer');
  const own = await company(buyer, 'Склад согласования', { isBuyer: true, isSupplier: true });
  await owner.query('UPDATE research_settings SET enabled = true');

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

  await signIn(buyer);
  const text = () => evaluate("document.getElementById('main').innerText.replace(/[\\u00a0\\u202f]/g, ' ')");
  const boss = await user('boss');
  await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'admin')", [own, boss.id]);
  await owner.query("INSERT INTO service_roles (company_id, service, user_id, role) VALUES ($1, 'rfq', $2, 'admin') ON CONFLICT DO NOTHING", [own, boss.id]);
  const make = async (title) => {
    const post = async (path, body) => { const r = await fetch(apiUrl + '/v1/companies/' + own + '/research' + path, { method: 'POST', headers: { Origin: origin, Cookie: 'smpl_session=' + buyer.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const x = await r.json(); assert.ok(r.ok, JSON.stringify(x)); return x; };
    const x = await post('', { title, categoryCode: 'cables', context: 'commercial', need: { qty: '600', unit: 'm' }, spec: { lines: [] }, basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 },
      prices: [{ kind: 'offer', source: 'ПРИМЕР А', date: new Date(Date.now() - 86400_000).toISOString().slice(0, 10), priceMinor: '41000', qty: '1', unit: 'm', vat: 'included', delivery: 'excluded', match: 'same' }] });
    await post('/' + x.id + '/versions', { revision: x.revision });
    return '#/research/' + x.id + '/v/1';
  };
  const cable = await make('Кабель для цеха');
  // For the owner, who may decide alone, the form is folded.
  const unfold = () => evaluate("(() => { const x = [...document.querySelectorAll('#main summary')].find((y) => y.textContent === 'Отправить на согласование'); x.click(); return x.parentElement.open; })()").then((x) => assert.equal(x, true));

  await check('the way there is in "Purchases"; empty, it says how to begin', async () => {
    await open('#/purchases');
    await press('Согласование');
    await waitFor("location.hash === '#/research/approvals'", 'the approvals');
    assert.equal(await evaluate("document.querySelector('#nav [aria-current=page]').getAttribute('href')"), '#/purchases', 'a page of this section');
    await says('Согласований пока нет.');
    await look('approvals-empty-1280-ru');
  });
  await check('a version is sent from its page; the only colleague is chosen already', async () => {
    await open(cable);
    await unfold();
    await says('или отправить его коллеге');
    await look('approvals-send-1280-ru');
    await evaluate("(() => { const x = document.querySelector('#main [name=to]'); window.was = x.value; x.value = ''; })()");
    await press('Отправить на согласование');
    await says('Выберите, кто примет решение.');
    await evaluate("(() => { document.querySelector('#main [name=to]').value = window.was; })()");
    await set('note', 'Нужно до пятницы');
    await press('Отправить на согласование');
    await says('Отправлено на согласование.');
    await says('На согласовании');
    await look('approvals-sent-1280-ru');
    await open('#/research/approvals');
    await says('Отправлено вами');
  });
  await check('the person asked sees it in the menu, on the overview and among the notices, and returns it with a remark', async () => {
    await signIn(boss);
    await open('#/home');
    await says('Ждут вашего решения: 1');
    await waitFor("document.querySelector('#nav a[href=\"#/purchases\"] .count')?.textContent === '1'", 'the number in the menu');
    await look('approvals-home-1280-ru');
    await open('#/notifications');
    await says('Закупка ждёт вашего решения');
    await press('Кабель для цеха');
    await says('Нужно ваше решение');
    assert.ok((await text()).includes('Нужно до пятницы'));
    const order = await evaluate("[...document.querySelectorAll('#main h2')].map((x) => x.textContent)");
    assert.equal(order.indexOf('Решение по отчёту'), order.indexOf('Нужно ваше решение') + 1, 'the decision stands beside the question: ' + order.join(' | '));
    await look('approvals-decide-1280-ru');
    await press('Вернуть на доработку');
    await waitFor("document.querySelector('#main .error-summary')", 'a remark is asked for');
    await set('remark', 'Нужны ещё цены');
    await press('Вернуть на доработку');
    await says('Возвращено');
    await open('#/research/approvals');
    await says('Сейчас ничего не ждёт вашего решения.');
  });
  await check('the sender learns the outcome; another one is taken back', async () => {
    await signIn(buyer);
    await open('#/notifications');
    await says('Закупку вернули на доработку');
    await open(await make('Щит для цеха'));
    await unfold();
    await press('Отправить на согласование');
    await says('На согласовании');
    await press('Отозвать');
    await says('Согласование отозвано.');
    await says('Отозвано');
    await open('#/research/approvals');
    await says('Решённые');
  });
  await check('a phone, three languages, axe', async () => {
    const page = await make('Лоток для цеха');
    await open(page);
    await unfold();
    await press('Отправить на согласование');
    await says('На согласовании');
    await signIn(boss);
    for (const [hash, name] of [['#/research/approvals', 'approvals'], [page, 'approvals-decide'], [cable, 'approvals-past'], ['#/home', 'approvals-home']]) for (const [width, lang] of [[360, 'ru'], [320, 'kk'], [768, 'en']]) { await open(hash, { width, lang }); await look(name + '-' + width + '-' + lang); }
    assert.deepEqual(problems, []);
  });
} finally {
  await chrome?.close();
  api.kill();
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await owner.end().catch(() => {});
}
console.log(`research approvals in a browser: ${passed} checks passed`);
