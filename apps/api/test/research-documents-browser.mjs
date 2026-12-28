// TAP-118: the quick start and the documents of a research in a real browser (headless Chrome): one phrase to fields, an offer read
// and confirmed field by field, a picture entered by hand, the figures with their quality, the passport files, a phone, axe-core.
// Synthetic data only; local database only. Starts the built API itself. RESEARCH_SHOTS=<folder> also saves pictures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import sharp from 'sharp';
import { launchChrome } from './chrome.mjs';
import { offerDocx, offerPdf, offerXlsx, sheetDocx } from './document-samples.mjs';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
assert.ok(ownerUrl && process.env.DATABASE_URL, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, process.env.DATABASE_URL]) assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
const port = Number(process.env.SMPL_RESEARCH_DOCUMENTS_BROWSER_TEST_PORT ?? 3058);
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
  await company(buyer, 'Склад исследователь', { isBuyer: true, isSupplier: false });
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

  /** A person choosing files: the bytes are made here, the page gets them as its own file field would. */
  const choose = (name, files) => evaluate("(() => { const x = document.querySelector('#main [name=" + name + "]'), all = new DataTransfer(); for (const [n, b] of " + JSON.stringify(files.map(([n, b]) => [n, b.toString('base64')])) + ") all.items.add(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], n)); x.files = all.files; x.dispatchEvent(new Event('change', { bubbles: true })); return x.files.length; })()");
  const values = (...names) => evaluate("Object.fromEntries(" + JSON.stringify(names) + ".map((x) => [x, document.querySelector('#main [name=' + x + ']').value]))");
  const docs = "#main a[href*=\"/doc/\"]";
  const count = (n) => "document.querySelectorAll(" + JSON.stringify(docs) + ").length === " + n;
  const hrefs = () => evaluate("Object.fromEntries([...document.querySelectorAll(" + JSON.stringify(docs) + ")].map((x) => [x.textContent, x.getAttribute('href')]))");
  const RESEARCH = "/^#\\/research\\/[0-9a-f-]{36}$/.test(location.hash)";
  await signIn(buyer);

  await check('one phrase becomes fields; what it does not say is named, not made up', async () => {
    await open('#/research/new');
    const { units, cities, categories, templates } = await evaluate("(async () => { const get = (x) => fetch(x).then((r) => r.json()); const [c, u, r, mine] = await Promise.all(['/v1/cities', '/v1/units', '/v1/rfq/categories', '/v1/companies'].map(get)); const list = (x) => (Array.isArray(x) ? x : x.items ?? x.cities ?? x.units ?? x.categories ?? x.companies); return { cities: list(c), units: list(u), categories: list(r), templates: (await get('/v1/companies/' + list(mine)[0].id + '/research/about')).templates }; })()");
    const { parseNeed } = await import('../../rfq-web/need.js'), { categoryIndex } = await import('../../rfq-web/categories.js');
    const read = (text) => { const x = parseNeed(text, { units, cities, index: categoryIndex(categories), templates }); return { ...x, city: cities.find((c) => c.code === x.cityCode)?.name.ru ?? '' }; };
    const a = read('Необходимо закупить 600 метров кабеля ВВГнг-LS 3×2,5 с доставкой в Актобе');
    assert.deepEqual([a.title, a.qty, a.unit, a.city, a.category], ['Кабель ВВГнг-LS 3×2,5', '600', 'm', 'Актобе', 'cables']);
    assert.deepEqual(a.points, [{ name: 'Число жил', value: '3' }, { name: 'Сечение жилы', value: '2,5', unit: 'мм²' }]);
    assert.ok(a.missing.some((x) => x.ru === 'Материал жилы') && !a.missing.some((x) => x.ru === 'Число жил'));
    const b = read('Перчатки рабочие 200 пар');
    assert.deepEqual([b.title, b.qty, b.unit, b.points], ['Перчатки рабочие 200 пар', '', '', []], 'an unknown unit is not guessed');
    const c = read('10 перфораторов в Алматы');
    assert.deepEqual([c.title, c.qty, c.unit, c.unsureUnit, c.city], ['Перфоратор', '10', 'pcs', true, 'Алматы']);
    const d = read('Нужны автоматические выключатели 16 А, 50 шт, поставка в г. Астана');
    assert.deepEqual([d.qty, d.unit, d.city, d.category], ['50', 'pcs', 'Астана', 'breakers']);
    assert.deepEqual(d.points, [{ name: 'Номинальный ток', value: '16', unit: 'А' }]);
    assert.deepEqual([read('').title, read('цемент').qty, read('Кабель на 380 В').qty], ['', '', '']);
  });

  let id;
  await check('the quick start: a phrase, corrected by hand, and one offer that opens for checking', async () => {
    await set('needText', 'Необходимо закупить 600 метров кабеля ВВГнг-LS 3x2,5 с доставкой в Актобе');
    assert.deepEqual(await values('title', 'qty', 'unit', 'place', 'categoryCode'), { title: 'Кабель ВВГнг-LS 3x2,5', qty: '600', unit: 'm', place: 'Актобе', categoryCode: 'cables' });
    await says('Число жил: 3; Сечение жилы: 2,5 мм²');
    await says('Не хватает, можно уточнить позже:');
    await look('start-1280-ru');
    await set('qty', '');
    await press('Начать подготовку');
    await waitFor("document.querySelector('#main .error-summary')?.innerText.includes('Количество')", 'the missing quantity');
    await set('qty', '600');
    await choose('offerFiles', [['КП 27.pdf', await offerPdf()]]);
    await press('Начать подготовку');
    await waitFor("/\\/doc\\//.test(location.hash) && document.querySelector('#main [name=supplier]')", 'the document to check');
    id = (await evaluate('location.hash')).split('/')[2];
    assert.deepEqual(await values('supplier', 'date', 'validUntil', 'currency', 'offerVat', 'region'), { supplier: 'ТОО «Пример Кабель»', date: '2026-12-20', validUntil: '2027-01-20', currency: 'KZT', offerVat: 'included', region: 'Актобе' });
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-item] [name=take]')].map((x) => x.checked)"), [true, false, false], 'only the line that looks like the need is ticked');
    assert.equal((await owner.query("SELECT jsonb_array_length(body->'prices') AS n FROM researches WHERE id = $1", [id])).rows[0].n, 0, 'nothing is in the research before a person confirms');
    await look('document-1280-ru');
  });

  await check('nothing is taken without an answer on what only a person knows; then it is in the research with its place', async () => {
    await press('Подтвердить и добавить');
    await waitFor("document.querySelector('[data-item] [name=match]').getAttribute('aria-invalid') === 'true'", 'what is to be answered');
    await set('match', 'same');
    await set('offerDelivery', 'excluded');
    await press('Подтвердить и добавить');
    await waitFor(RESEARCH + " && document.querySelector('[data-price]')", 'the research');
    const { rows: [{ body }] } = await owner.query('SELECT body FROM researches WHERE id = $1', [id]);
    assert.equal(body.prices.length, 1);
    const [x] = body.prices;
    assert.deepEqual([x.priceMinor, x.qty, x.offered, x.validUntil, x.region, x.checked, x.doc.name, x.doc.page], ['41500', '1', '600', '2027-01-20', 'Актобе', true, 'КП 27.pdf', 1]);
    for (const text of ['По одной цене, это не цена рынка', 'Низкое']) await says(text);
    assert.ok((await evaluate("document.getElementById('main').innerText.replace(/\\u00a0/g, ' ')")).includes('249 000 ₸'));
  });

  await check('Word, Excel and a photo: three more offers; a photo is entered by hand beside its picture', async () => {
    await choose('offerFiles', [['КП Электро.docx', offerDocx()], ['КП таблица.xlsx', await offerXlsx()], ['Фото.jpg', await sharp({ create: { width: 700, height: 500, channels: 3, background: '#ddd' } }).jpeg().toBuffer()], ['Не то.exe', Buffer.from('MZ not a document')]]);
    await waitFor(count(4), 'the documents');
    await says('Не то.exe: такой файл не поддерживается');
    const links = await hrefs();
    for (const [name, supplier] of [['КП Электро.docx', null], ['КП таблица.xlsx', 'ИП «Пример Таблица»']]) {
      await open(links[name]);
      if (supplier) { await set('supplier', supplier); await set('date', '2026-12-19'); await set('currency', 'KZT'); }
      for (const [field, value] of [['offerDelivery', 'excluded'], ['offerVat', 'included'], ['match', 'same']]) await set(field, value);
      await press('Подтвердить и добавить');
      await waitFor(RESEARCH + " && document.querySelector('[data-price]')", 'the research');
    }
    await open(links['Фото.jpg'], { width: 360 });
    await says('Прочитать текст');
    await waitFor("document.querySelector('.doc-image')?.naturalWidth > 0", 'the picture');
    for (const [name, value] of [['supplier', 'ТОО «Пример Фото»'], ['date', '2026-12-21'], ['currency', 'KZT'], ['offerVat', 'included'], ['offerDelivery', 'excluded'], ['itemName', 'Кабель 3x2,5'], ['match', 'same'], ['unit', 'm'], ['price', '430,50']]) await set(name, value);
    await look('photo-360-ru');
    await press('Подтвердить и добавить');
    await waitFor(RESEARCH + " && document.querySelectorAll('[data-price]').length === 4", 'four prices');
    await says('средняя, цен: 4. Для медианы мало');
    await open(links['Фото.jpg']);
    await says('Данные подтверждены');
    assert.equal(await evaluate("Boolean(document.querySelector('#main form'))"), false, 'confirmed once');
  });

  await check('a data sheet fills the specification with its source; a changed value is not from the document any more', async () => {
    await open('#/research/' + id);
    await choose('technicalFiles', [['Паспорт.docx', sheetDocx()]]);
    await waitFor(count(5), 'the data sheet');
    await open((await hrefs())['Паспорт.docx']);
    await press('Подтвердить и добавить');
    await waitFor(RESEARCH + " && document.querySelector('[data-spec]')", 'the research');
    const saved = async () => (await owner.query('SELECT body FROM researches WHERE id = $1', [id])).rows[0].body;
    const voltage = (await saved()).spec.lines.find((x) => x.name === 'Номинальное напряжение');
    assert.deepEqual([voltage.value, voltage.origin, voltage.doc.name], ['660', 'source', 'Паспорт.docx']);
    await evaluate("(() => { const x = [...document.querySelectorAll('[data-spec]')].find((y) => y.querySelector('[name=lineName]').value === 'Номинальное напряжение').querySelector('[name=lineValue]'); x.value = '380'; x.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await press('Сохранить и посчитать');
    await says('Подготовка сохранена');
    const after = await saved();
    assert.deepEqual(after.spec.lines.map((x) => x.name), ['Число жил', 'Сечение жилы', 'Номинальное напряжение'], 'a value that was there already gets its source, not a twin');
    assert.equal(after.spec.lines[0].must, true);
    const changed = after.spec.lines.find((x) => x.name === 'Номинальное напряжение');
    assert.deepEqual([changed.doc, changed.source, changed.checkedOn, changed.origin], [undefined, undefined, undefined, 'unverified'], 'a value changed by hand is not checked any more');
    assert.ok(after.spec.lines.some((x) => x.doc), 'the others keep their place');
    assert.equal(after.prices.every((x) => x.checked && x.doc), true);
  });

  await check('quick shows little, professional shows all: sources with an honest state, the history, earlier prices', async () => {
    await open('#/research/' + id);
    const seen = (selector) => evaluate("Boolean(document.querySelector(" + JSON.stringify(selector) + ")?.getClientRects().length)");
    assert.equal(await seen('#main [name=basisVat]'), false);
    await look('quick-1280-ru');
    await press('Профессионально');
    assert.equal(await seen('#main [name=basisVat]'), true);
    await evaluate("document.querySelectorAll('#main > details').forEach((x) => { x.open = true; }); true");
    for (const text of ['Подтверждены данные документа', 'Договоры госзакупок Нужен ключ доступа', 'Ограничений сейчас нет.']) await says(text);
    await look('professional-1280-ru');
    // An earlier purchase is only compared with.
    await press('Добавить цену');
    await evaluate("(() => { const x = [...document.querySelectorAll('[data-price]')].at(-1); for (const [n, v] of [['kind', 'own'], ['source', 'Договор прошлого года'], ['date', '2025-11-10'], ['price', '380'], ['priceVat', 'included'], ['priceDelivery', 'excluded'], ['match', 'same']]) x.querySelector('[name=' + n + ']').value = v; return true; })()");
    await press('Сохранить и посчитать');
    await says('К прошлым закупкам');
    await says('+10,2%');
    // A new research on the base of this one takes the requirements; earlier prices are added by hand.
    await open('#/research/new');
    await set('fromResearch', id);
    await waitFor("document.querySelector('#main [name=title]').value === 'Кабель ВВГнг-LS 3x2,5'", 'the copy');
    await press('Начать подготовку');
    await waitFor(RESEARCH + " && document.querySelector('[data-spec]')", 'the second research');
    assert.notEqual((await evaluate('location.hash')).split('/')[2], id);
    await press('Прошлые закупки компании');
    await says('Найдено цен: 1');
    await press('Добавить');
    assert.equal(await evaluate("document.querySelectorAll('[data-price]').length"), 1);
    await press('Сохранить и посчитать');
    await says('Подготовка сохранена');
  });

  await check('a list from Excel gives one line to a research', async () => {
    await open('#/research/new');
    await choose('listFile', [['Список.csv', Buffer.from('Наименование;Кол-во;Ед.\nКабель ВВГ 3x1,5;120;м\nПерчатки рабочие;40;шт\n')]]);
    await waitFor("document.querySelectorAll('#main [name=listRow] option').length === 3", 'the lines of the list');
    await set('listRow', '1');
    assert.deepEqual(await values('title', 'qty', 'unit'), { title: 'Перчатки рабочие', qty: '40', unit: 'pcs' });
  });

  await check('the passport downloads as PDF, Word and Excel; a hostile name in a document is only text', async () => {
    await open('#/research/' + id);
    await press('Сформировать отчёт');
    await waitFor("location.hash.endsWith('/v/1') && document.querySelectorAll('#main a[download]').length === 4", 'the version and its files');
    const files = await evaluate("Promise.all([...document.querySelectorAll('#main a[download]')].map((x) => fetch(x.href).then(async (r) => [r.status, (await r.arrayBuffer()).byteLength > 500])))");
    assert.deepEqual(files, [[200, true], [200, true], [200, true], [200, true]], `${JSON.stringify(files)}; the API says: ${Buffer.concat(output).toString().slice(-3000)}`);
    if (shots) {
      const saved = await evaluate("Promise.all([...document.querySelectorAll('#main a[download]')].map((x) => fetch(x.href).then(async (r) => [new URL(x.href).pathname.split('/').pop(), btoa(String.fromCharCode(...new Uint8Array(await r.arrayBuffer()).subarray(0, 120000)))])))");
      for (const [name, data] of saved) writeFileSync(join(shots, name), Buffer.from(data, 'base64'));
    }
    await open('#/research/' + id);
    await choose('offerFiles', [['КП.docx', offerDocx([['<img src=x onerror=window.hit=1> Кабель', 'м', '600', '415,00', '249 000,00']])]]);
    await waitFor(count(6), 'the document');
    await open((await hrefs())['КП.docx']);
    await says('<img src=x onerror=window.hit=1>');
    assert.equal(await evaluate('typeof window.hit'), 'undefined');
  });

  await check('three languages, a phone of 360 px and no WCAG 2.1 A/AA violation', async () => {
    const doc = await evaluate('location.hash');
    for (const [hash, lang, width, name] of [['#/research/new', 'kk', 360, 'start-360-kk'], ['#/research/new', 'en', 768, 'start-768-en'], [doc, 'kk', 360, 'document-360-kk'], [doc, 'en', 1280, 'document-1280-en'], ['#/research/' + id, 'ru', 360, 'research-360-ru'], ['#/research/' + id + '/v/1', 'kk', 360, 'version-360-kk']]) {
      await open(hash, { lang, width });
      await evaluate("document.querySelectorAll('#main details').forEach((x) => { x.open = true; }); true");
      const raw = await evaluate("(document.getElementById('main').innerText.match(/\\b(rs|rd|rq)[A-Z_]\\w+/g) ?? []).join(' ')");
      assert.equal(raw, '', 'a text without a translation');
      await look(name);
    }
    assert.deepEqual(problems, [], problems.join('\n'));
  });
} finally {
  await chrome?.close();
  api.kill();
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await owner.end().catch(() => {});
}
console.log('research documents in a browser: ' + passed + ' checks passed');
