// TAP-121: the company's past purchases in a real browser (headless Chrome): a table from accounting, the list, one goods, joined names,
// a phone, axe-core. Synthetic data only; local database only. Starts the built API itself.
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
const port = Number(process.env.SMPL_RESEARCH_HISTORY_BROWSER_TEST_PORT ?? 3064);
const origin = `http://localhost:${port}`;
const apiUrl = `http://127.0.0.1:${port}`;
const shots = process.env.RESEARCH_SHOTS;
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
  const own = await company(buyer, 'Склад истории', { isBuyer: true, isSupplier: true });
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
  await signIn(buyer);
  const text = () => evaluate("document.getElementById('main').innerText.replace(/[\\u00a0\\u202f]/g, ' ')");
  const table = Buffer.from(['Отчёт по закупкам;;;;;;;', ';;;;;;;', 'Номенклатура;Контрагент;Дата;Кол-во;Ед. изм.;Цена с НДС;НДС;Доставка', 'Кабель ВВГнг-LS 3x2,5;ТОО «ПРИМЕР А»;12.02.2025;500;м;398,00;19%;не включена', 'Кабель ВВГнг-LS 3х2,5;ТОО «ПРИМЕР Б»;20.08.2025 0:00:00;400;м;385,00;;не включена',
    'Кабель ВВГнг-LS 3x2,5;ТОО «ПРИМЕР А»;03.03.2026;600;м;421,5;;не включена', 'Кабель силовой ВВГнг-LS 3x2,5;ТОО «ПРИМЕР В»;01.06.2026;100;м;440;;не включена', 'Автомат 16 А;ТОО «ПРИМЕР Б»;14.04.2026;12;шт;1 250;;не включена', 'Гофра 20 мм;ТОО «ПРИМЕР А»;;300;м;95;;не включена', 'Итого;;;;;;;'].join('\n'));

  await check('an empty history says where it comes from; a table is read, and what is unclear is named', async () => {
    await open('#/home');
    assert.ok(await evaluate("[...document.querySelectorAll('#nav a')].some((x) => x.textContent === 'Цены' && x.getAttribute('href') === '#/research/history')"));
    await open('#/research/history');
    await says('Истории пока нет');
    await look('history-empty-1280-ru');
    await press('Загрузить закупки');
    await waitFor("location.hash === '#/research/history/add' && document.querySelector('[name=purchasesFile]')", 'the form');
    await choose('purchasesFile', [['Закупки.csv', Buffer.from('Товар;Сумма\nКабель;100\n')]]);
    await says('Не найдены столбцы: Поставщик, Дата, Цена за единицу');
    await choose('purchasesFile', [['Закупки.csv', table]]);
    await says('Распознано закупок: 5.');
    await says('Не войдут строки: 1 (№ 9)');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM past_purchases WHERE company_id = $1', [own])).rows[0].n, 0, 'nothing is sent before the button');
    assert.ok((await text()).includes('НДС: Включено в цену'), 'the heading says the price includes VAT');
    await look('history-load-1280-ru');
    await press('Добавить в историю: 5');
    await says('Добавлено закупок: 5.');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM past_purchases WHERE company_id = $1', [own])).rows[0].n, 5);
  });
  await check('the list shows the last price, the change and the lowest one', async () => {
    const seen = await text();
    for (const part of ['Это прошлые цены, а не нынешние предложения.', 'Товаров: 3', '421,50 ₸ / м', '+9,5%', '385 ₸']) assert.ok(seen.includes(part), `${part}: ${seen}`);
    await look('history-1280-ru');
  });
  await check('one goods: who, when, how much; names are joined and separated', async () => {
    await press('Кабель ВВГнг-LS 3x2,5');
    await says('По поставщикам');
    for (const part of ['Самая низкая', 'было 385 ₸ / м, 20 августа 2025 г., ТОО «ПРИМЕР Б»', 'Все закупки: 3']) assert.ok((await text()).includes(part), part + ': ' + await text());
    // TAP-142: the card, filled in by a person.
    await evaluate("[...document.querySelectorAll('#main details summary')].find((x) => x.textContent === 'Заполнить карточку').click(), true");
    await set('gtin', '4006381333932');
    await press('Сохранить');
    await says('Проверьте штрихкод');
    await set('gtin', '4006381333931'); await set('maker', 'ПРИМЕР Завод'); await set('params', 'Сечение: 2,5 мм²'); await set('category', 'cables');
    await press('Сохранить');
    await says('Карточка сохранена.');
    for (const part of ['ПРИМЕР Завод', '4006381333931', '2,5 мм²']) assert.ok((await text()).includes(part), part);
    await look('history-card-1280-ru');
    await evaluate("[...document.querySelectorAll('#main details summary')].at(-1).click(), true");
    await press('Объединить');
    await says('Выберите товар из списка.');
    await evaluate("(() => { const x = document.querySelector('[name=other]'); x.value = [...x.options].find((o) => o.textContent.startsWith('Кабель силовой')).value; })()");
    await press('Объединить');
    await says('Закупки объединены.');
    await says('Все закупки: 4');
    await look('history-goods-1280-ru');
    await press('Отделить');
    await says('Название снова отдельно.');
    await says('Все закупки: 1');
    await open('#/research/history');
    await press('Кабель ВВГнг-LS 3x2,5');
    await says('Все закупки: 3');
  });
  await check('TAP-144 the summary of a period: sums by terms, suppliers, sections; what looks the same is asked about', async () => {
    await open('#/research/history/summary?from=2026-01-01&to=2026-12-01');
    for (const part of ['Сводка закупок', 'По поставщикам', 'По разделам', 'Как изменились цены']) await says(part);
    assert.ok((await text()).includes('252 900 ₸'), await text());
    await look('history-summary-1280-ru');
    await owner.query("INSERT INTO past_purchases (company_id, name, supplier, kind, bought_on, price_minor, unit_code, currency, vat, delivery, mark, created_by) VALUES ($1, 'ВВГнг-LS кабель 3*2,5 мм²', 'ТОО Г', 'own', '2026-07-01', 100, 'm', 'KZT', 'included', 'excluded', decode(repeat('ab', 32), 'hex'), $2)", [own, buyer.id]);
    await open('#/research/history');
    await press('Кабель ВВГнг-LS 3x2,5');
    await says('Похоже, это тот же товар');
    await says('отличается только запись названия');
    await look('history-alike-1280-ru');
    await owner.query("DELETE FROM past_purchases WHERE supplier = 'ТОО Г'");
    await open('#/research/history');
    await press('Кабель ВВГнг-LS 3x2,5');
    await says('Все закупки: 3');
  });
  await check('a purchase is deleted by the second press only', async () => {
    await press('Удалить');
    await press('Точно удалить?');
    await says('Закупка удалена из истории.');
    await says('Все закупки: 2');
  });
  await check('an Excel sample from the page is read back; the same table again adds nothing twice', async () => {
    const back = await evaluate("import('./sheet.js').then(async (s) => { const { parsePurchases } = await import('./purchases.js'); const file = s.writeSheet('x', ['Name', 'Supplier', 'Date', 'Unit price', 'Quantity', 'Unit', 'Currency'].map((title) => ({ title, width: 10 })), [['Cable', 'Example', '45731', '123.4567', '12.345', 'm', 'USD'], ['Cable', 'Example', '2025-03-15', '1,250', '1', 'm', 'USD'], ['Cable', 'Example', '2025-03-15', '5', '-1', 'm', 'USD']]); return parsePurchases(await s.readSheet(file.buffer ?? await new Blob([file]).arrayBuffer()), [{ code: 'm', name: { ru: 'м', kk: 'м', en: 'm' } }], { kind: 'own', unit: '', vat: 'unknown', delivery: 'unknown' }, '2026-12-28'); })");
    assert.deepEqual(back, { rows: [{ name: 'Cable', supplier: 'Example', kind: 'own', date: '2025-03-15', priceMinor: '12346', unit: 'm', vat: 'unknown', delivery: 'unknown', currency: 'USD', qty: '12.345' }], bad: [3, 4], missing: [] });
    await open('#/research/history/add');
    await choose('purchasesFile', [['Закупки.csv', table]]);
    await press('Добавить в историю: 5');
    await says('Добавлено закупок: 1. Уже были в истории: 4.');
  });
  await check('TAP-212: smart purchasing from buyer navigation, five live demo plans without uploads', async () => {
    await open('#/research/history',{ width:360 });
    await evaluate(`document.querySelector('#nav a[href="#/research/smart"]').click(); true`);
    await waitFor("!!document.querySelector('#smart-demo')",'smart purchasing');
    await evaluate("document.querySelector('#smart-demo').click(); true");
    await waitFor("!!document.querySelector('[data-plan-total]')",'demo allocation');
    assert.equal(await evaluate("document.querySelectorAll('[data-scenario]').length"),5);
    assert.equal(await evaluate("!!document.querySelector('#main input[type=file]')"),false);
    assert.ok(await evaluate("!!document.querySelector('[data-risk=Late]') && !!document.querySelector('[data-advice]')"));
    const draft = "document.querySelector('[name=ng-message]')";
    const savings = "document.querySelector('[data-negotiation] [role=status]').textContent.replace(/[^0-9]/g,'')";
    assert.equal(await evaluate(savings),'15000100005000350000');
    assert.ok(await evaluate(draft + ".value.includes('5%')"));
    await evaluate("document.querySelector('[name=ng-free]').click(); true");
    assert.equal(await evaluate(savings),'10000100000355000');
    await evaluate("document.querySelector('[data-scenario=opFast] button').click(); true");
    assert.equal(await evaluate(savings),'75000750000371000');
    await evaluate("document.querySelector('[name=ng-free]').click(); true");
    assert.equal(await evaluate(savings),'860007500011000360000');
    const wa = await evaluate(draft + '.value');
    assert.ok(wa.includes('K-01') && !wa.includes('K-03') && !wa.includes('DEMO-A'));
    await evaluate("const channel = document.querySelector('[name=ng-format]'); channel.value = 'mail'; channel.dispatchEvent(new Event('change')); true");
    assert.ok(await evaluate(draft + ".value.includes('Тема:')"));
    const totals = await evaluate(`Array.from(document.querySelectorAll('[data-scenario] button'),(b) => {
      b.click(); return document.querySelector('[data-plan-total]').textContent.replace(/[^0-9]/g,'');
    })`);
    assert.deepEqual(totals,['365000','417000','446000','405000','372000']);
    await look('smart-demo-360');
    await evaluate(`document.querySelector('#main a[href="#/research/smart"]').click(); true`);
    await waitFor("!!document.querySelector('#px-run')",'back to own files');
    assert.equal(await evaluate("document.querySelectorAll('[data-scenario]').length"),0);
  });
  await check('TAP-202: compare supplier files locally, keep conflicts separate and clear results', async () => {
    await import('./price-lists.mjs');
    await open('#/research/history', { width: 360 });
    await evaluate("document.querySelector('#main a[href=\"#/research/history/prices\"]').click(); true");
    await waitFor("!!document.querySelector('#px-run')", 'price lists');
    const lists = [
      ['a.csv', Buffer.from('Артикул;Наименование;Ед. изм.;Цена\nA;Кабель;м;12\nB;Кабель;м;7')],
      ['b.csv', Buffer.from('SKU;Name;Unit;Price\nA;Кабель;m;10\nB;Кабель;kg;4')],
    ];
    await choose('priceLists', lists);
    await waitFor("document.querySelectorAll('#px-mapping details').length === 2", 'sheet mapping');
    await evaluate("document.querySelector('#px-run').click(); true");
    assert.equal(await evaluate("document.querySelectorAll('[data-price-result]').length"), 0);
    await evaluate("document.querySelector('[name=sameTerms]').click(); document.querySelector('#px-run').click(); true");
    await waitFor("document.querySelectorAll('[data-price-result]').length === 4", 'comparison rows');
    assert.equal(await evaluate("document.querySelector('[data-price-result=pxBest]').textContent.includes('b.csv')"), true);
    assert.equal(await evaluate("document.querySelectorAll('[data-price-result=pxConflict]').length"), 2);
    await look('price-lists-360');
    await evaluate("document.querySelector('#op-panel').open = true; true");
    await choose('demandFile', [['need.csv',Buffer.from('SKU;Unit;Quantity\nA;m;3')]]);
    await waitFor("!document.querySelector('#op-run').disabled", 'demand file');
    await evaluate("document.querySelector('#op-run').click(); true");
    assert.ok(await evaluate("document.querySelector('[data-plan-total]').textContent.includes('30')"));
    await evaluate("(() => { const x = document.querySelectorAll('[name=op-fee]')[1]; x.value='10'; x.dispatchEvent(new Event('input')); document.querySelector('#op-run').click(); return true; })()");
    assert.ok(await evaluate("document.querySelector('[data-plan-total]').textContent.includes('36')"));
    assert.equal(await evaluate("document.querySelector('[data-scenario=opFast] button').disabled"),true);
    await evaluate(`(() => {
      document.querySelectorAll('[name=op-days]').forEach((x,i) => { x.value = i ? '1' : '5'; });
      const pin = document.querySelector('[name=op-pin]');
      pin.value = '1'; pin.dispatchEvent(new Event('change'));
      document.querySelector('#op-run').click();
      document.querySelector('[data-scenario=opManual] button').click();
      return true;
    })()`);
    assert.equal(await evaluate("document.querySelectorAll('[data-scenario]').length"),5);
    assert.ok(await evaluate("document.querySelector('[data-plan-total]').textContent.includes('40')"));
    assert.ok(await evaluate("document.querySelector('[data-risk=Freight]').textContent.includes('10')"));
    assert.ok(await evaluate("document.querySelector('[data-risk=Freight]').textContent.includes('4')"));
    const rationale = await evaluate("document.querySelector('[data-advice] p').textContent");
    assert.match(rationale,/11[,.]1%/);
    assert.match(rationale,/4 /);
    const exported = await evaluate(`import('./sheet.js').then(async ({readSheet}) => {
      const original = URL.createObjectURL;
      let file;
      try {
        URL.createObjectURL = (blob) => { file = blob; return original(blob); };
        document.querySelector('[data-plan-total] ~ button').click();
      } finally { URL.createObjectURL = original; }
      const [sheet] = await readSheet(await file.arrayBuffer());
      const risk = document.querySelector('[data-risk=Freight] strong').textContent;
      return [sheet[1][5],sheet[1][6],sheet.some((row) => row[0]?.includes(risk)),sheet.some((row) => row[0] === document.querySelector('[data-advice] p').textContent)];
    })`);
    assert.deepEqual(exported,['40.00','1',true,true]);
    await evaluate("document.querySelector('[data-scenario=opFast] button').click(); true");
    assert.ok(await evaluate("document.querySelector('[data-plan-total]').textContent.includes('40')"));
    assert.notEqual(await evaluate("document.querySelector('[data-advice] p').textContent"),rationale);
    await evaluate("document.querySelector('[name=op-deadline]').value='2'; document.querySelector('#op-run').click(); true");
    assert.ok(await evaluate("!!document.querySelector('[data-risk=Late]') && !document.querySelector('[data-risk=Freight]')"));
    await look('allocation-360');
    await evaluate("document.querySelector('[name=op-fee]').dispatchEvent(new Event('input')); true");
    assert.equal(await evaluate("document.querySelector('[data-advice],[data-risks]') === null"),true);
    await evaluate("document.querySelector('#op-panel').open = false; true");
    console.log('PASS TAP-208: changing freight changes the selected supplier');
    await evaluate("document.querySelector('#pt-savings').open = true; document.querySelector('[name=quoteQty]').value = '3'; document.querySelector('[name=quoteQty]').dispatchEvent(new Event('input')); true");
    assert.ok(await evaluate("document.querySelector('[data-saving] strong').textContent.startsWith('6')"));
    await evaluate("document.querySelector('#pt-capture').open = true; document.querySelector('[name=quoteTerms]').value = 'Test'; document.querySelector('#pt-save').click(); true");
    await waitFor("!!document.querySelector('#pt-save[data-saved]')", 'saved quotes');
    await evaluate("document.querySelector('#pt-history').open = true; true");
    await waitFor("document.querySelectorAll('[data-series]').length === 4", 'company quotes');
    await evaluate("document.querySelector('[data-series]').open = true; true");
    await waitFor("!!document.querySelector('[data-series] meter')", 'trend chart');
    await look('supplier-trends-360');
    await evaluate("document.querySelector('#pt-history').open = false; true");
    console.log('PASS TAP-207: capture, history chart and savings by quantity');
    await choose('priceLists', [['tiers.csv', Buffer.from('Прайс 2027\nКод товара;Наименование продукции;Ед.изм.;Опт;Розница\nA;Кабель;м;8;15')], lists[1]]);
    await waitFor("document.querySelector('#px-mapping details[open] select[name=map-price]') !== null", 'manual price choice');
    assert.equal(await evaluate("document.querySelector('[name=map-price]').value"), '');
    await look('price-mapping-360');
    for (const [index, winner] of [[3, 'tiers.csv'], [4, 'b.csv']]) {
      await evaluate("(()=>{const p=document.querySelector('[name=map-price]'); p.value='"+index+"'; p.dispatchEvent(new Event('change')); return true;})()");
      assert.equal(await evaluate("document.querySelector('[name=sameTerms]').checked"), false);
      await evaluate("document.querySelector('[name=sameTerms]').click(); document.querySelector('#px-run').click(); true");
      assert.ok(await evaluate("document.querySelector('[data-price-result=pxBest]').textContent.includes('"+winner+"')"));
    }
    console.log('PASS TAP-203: changing the selected price changes the winner');
    await choose('priceLists', [
      ['tools-a.csv', Buffer.from('SKU;Name;Brand;Unit;Price\nT001;УШМ 125 мм 1000 Вт;Alpha;pcs;14900')],
      ['tools-b.csv', Buffer.from('SKU;Name;Brand;Unit;Price\nS002;Angle grinder 125 mm 1 kW;Beta;pcs;12900\nS003;Angle grinder 230 mm 1 kW;Beta;pcs;9000')],
    ]);
    await waitFor("document.querySelectorAll('#px-mapping details').length === 2", 'new files');
    await evaluate("document.querySelector('[name=sameTerms]').click(); document.querySelector('#px-run').click(); true");
    await waitFor("!!document.querySelector('#pm-review')", 'pair review');
    await evaluate("document.querySelector('#pm-review').open = true; true");
    assert.equal(await evaluate("document.querySelectorAll('[data-pair=pmAnalog]').length"), 1);
    assert.equal(await evaluate("document.querySelector('[data-pair]').textContent.includes('S003')"), false);
    assert.equal(await evaluate("document.querySelectorAll('[data-difference], [data-price-result=pxBest]').length"), 0);
    await evaluate("document.querySelector('[data-choice=pmAccept]').click(); true");
    await waitFor("!!document.querySelector('[data-difference]')", 'saved match');
    assert.ok(await evaluate("document.querySelector('[data-difference]').textContent.includes('tools-b.csv')"));
    assert.equal(await evaluate("document.querySelectorAll('[data-price-result=pxBest]').length"), 0);
    await look('pairs-360');
    await choose('priceLists', [
      ['tools-b.csv', Buffer.from('SKU;Name;Brand;Unit;Price\nS002;Angle grinder 125 mm 1 kW;Beta;pcs;19000')],
      ['tools-a.csv', Buffer.from('SKU;Name;Brand;Unit;Price\nT001;УШМ 125 мм 1000 Вт;Alpha;pcs;11000')],
    ]);
    await waitFor("document.querySelectorAll('#px-mapping details').length === 2", 'catalog reload');
    await evaluate("document.querySelector('[name=sameTerms]').click(); document.querySelector('#px-run').click(); document.querySelector('#pm-review').open = true; true");
    assert.ok(await evaluate("document.querySelector('[data-difference]').textContent.includes('tools-a.csv')"));
    assert.equal(await evaluate("document.querySelectorAll('#cm-catalog details').length"), 2);
    console.log('PASS TAP-206: restored alternative uses the latest price');
    await evaluate("document.querySelector('[data-choice=pmUndo]').click(); true");
    await waitFor("!!document.querySelector('[data-choice=pmReject]') && !document.querySelector('#cm-catalog details')", 'forgotten');
    await evaluate("document.querySelector('[data-choice=pmReject]').click(); true");
    assert.equal(await evaluate("document.querySelectorAll('[data-difference]').length"), 0);
    console.log('PASS TAP-205: compare an alternative only after review and undo without merging SKUs');
    await evaluate("document.querySelector('#px-reset').click(); true");
    assert.deepEqual(await evaluate("[document.querySelector('[name=priceLists]').files.length, document.querySelector('#px-results').childElementCount]"), [0,0]);
  });

  await check('a phone, three languages, axe', async () => {
    await open('#/research/history');
    const goods = await evaluate("[...document.querySelectorAll('#main table a')].find((x) => x.textContent.startsWith('Кабель ВВГнг')).getAttribute('href')");
    for (const [hash, name] of [['#/research/history', 'history'], [goods, 'history-goods'], ['#/research/history/summary?from=2025-01-01', 'history-summary'], ['#/research/history/add', 'history-load']]) for (const [width, lang] of [[360, 'ru'], [320, 'kk'], [768, 'en']]) { await open(hash, { width, lang }); await look(`${name}-${width}-${lang}`); }
    assert.deepEqual(problems, []);
  });
} finally {
  await chrome?.close();
  api.kill();
  await owner.query('UPDATE research_settings SET enabled = false').catch(() => {});
  await owner.end().catch(() => {});
}
console.log(`research history in a browser: ${passed} checks passed`);
