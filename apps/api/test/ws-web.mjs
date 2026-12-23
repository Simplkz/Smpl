// TAP-059: the Wholesale screens of /app in a real browser, from a price list to agreed terms, all by hand on the screens:
// the seller uploads a file with a wrong row, fills in the terms and gives one client its own price; the buyer adds a place,
// makes a selection and sends it; the seller proposes other terms, both agree; the buyer repeats the request.
// The other side is told of each step; the buyer complains about goods, a moderator hides them and gives them back.
// Then axe-core on every screen in ru, kk and en, and no sideways scroll at 320, 375 and 1280 px.
// Synthetic data, a local database, Chrome or Edge (CHROME_PATH). WS_SHOTS=<folder> also saves pictures of the screens.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchChrome } from './chrome.mjs';
import { addMember, check, client, count, gtin13, owner, startApi, xlsx } from './ws-fixture.mjs';

const port = Number(process.env.SMPL_WS_WEB_TEST_PORT ?? 3034);
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const folder = await mkdtemp(join(tmpdir(), 'proffer-ws-web-'));
const { child, origin } = await startApi(port, { WHOLESALE_ENABLED: 'true', RFQ_WEB_DEV: '', NOTIFY_WORKER: 'off' });
let chrome;
try {
  await owner.connect();
  const { ok, party, user } = client(origin);
  const seller = await party('склад', { isBuyer: false, isSupplier: true });
  const rival = await party('резерв', { isBuyer: false, isSupplier: true });
  const buyer = await party('магазин', { isBuyer: true, isSupplier: false });
  const viewer = await user('viewer');
  await addMember(seller.company, viewer.id, 'viewer');
  const operator = await user('operator');
  await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [operator.id]);
  await owner.query("INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, '\\x01', now(), 0)", [operator.id]);
  await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [createHash('sha256').update(operator.cookie.split('=')[1]).digest(), operator.id]);
  const code = gtin13(String(Date.now()).padStart(12, '2').slice(-12));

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
  // What a person reads: without the lists inside closed selects.
  const text = () => evaluate("(() => { const m = document.getElementById('main').cloneNode(true); m.querySelectorAll('option').forEach((x) => x.remove()); return m.textContent; })()");
  const waitFor = async (expression, what) => {
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      if (await evaluate(expression).catch(() => false)) return;
      await delay(80);
    }
    assert.fail(`timed out: ${what}\n${(await text().catch(() => '')).slice(0, 1500)}`);
  };
  const says = (words) => waitFor(`document.getElementById('main').innerText.replace(/\\s/g, ' ').includes(${JSON.stringify(words)})`, words);
  const signIn = async (who) => {
    await send('Network.clearBrowserCookies');
    await send('Network.setCookie', { name: 'smpl_session', value: who.cookie.split('=')[1], url: origin, httpOnly: true, sameSite: 'Strict' });
  };
  const open = async (hash, { lang = 'ru', width = 1280 } = {}) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
    await send('Page.navigate', { url: 'about:blank' });
    await waitFor("location.href === 'about:blank'", 'blank page');
    await send('Page.navigate', { url: `${origin}/app/?lang=${lang}${hash}` });
    await waitFor(`document.documentElement.lang === '${lang}' && document.querySelector('#main h1') && !document.querySelector('[aria-busy="true"]')`, hash);
    await delay(200);
  };
  /** Fills the named fields of a form and presses its main button, as a person would. */
  const fill = (selector, values, press = true) => evaluate(`(() => { const f = document.querySelector(${JSON.stringify(selector)}); if (!f) throw new Error('no form ${selector}');
    for (const [name, value] of Object.entries(${JSON.stringify(values)})) { const c = f.elements[name]; c.value = value; c.dispatchEvent(new Event('change', { bubbles: true })); }
    if (${press}) f.querySelector('button[type="submit"]').click(); return true; })()`);
  const click = (words, inside = '#main') => waitFor(`(() => { const b = [...document.querySelectorAll('${inside} button, ${inside} a')].find((x) => x.textContent.startsWith(${JSON.stringify(words)}) && !x.disabled);
    if (!b) return false; b.click(); return true; })()`, `the control "${words}"`);
  const shot = async (name) => {
    if (!process.env.WS_SHOTS) return;
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    await writeFile(join(process.env.WS_SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  };

  await check('the menu shows the section by what the company does; a viewer gets no buttons', async () => {
    await signIn(seller);
    await open('#/wholesale');
    const links = await evaluate("[...document.querySelectorAll('#nav a')].map((a) => a.getAttribute('href'))");
    assert.deepEqual(links, ['#/wholesale', '#/wholesale/notifications', '#/wholesale/incoming', '#/wholesale/goods', '#/wholesale/import', '#/wholesale/prices', '#/wholesale/terms',
      '#/company', '#/team', '#/wholesale/reports']);
    assert.equal(await evaluate("document.querySelector('.top-search').checkVisibility()"), false, 'the search of price requests is not here');
    await says('Первые шаги');
    await signIn(viewer);
    await open('#/wholesale/goods');
    assert.equal(await evaluate("document.querySelectorAll('#main a[href=\"#/wholesale/import\"], #main a[href=\"#/wholesale/goods/new\"]').length"), 0);
    await open('#/wholesale/catalog');
    await says('покупател');
  });

  await check('the seller uploads a price list: columns are matched by hand, a wrong row is explained and left out', async () => {
    const file = join(folder, 'price.xlsx');
    const csv = join(folder, 'price.csv');
    await writeFile(csv, 'Артикул;Наименование;Единица продажи;Цена\r\nCSV-1;Перчатки;пара?;100\r\nCSV-2;Каска;шт;"1 200,50"\r\n');
    await writeFile(file, xlsx([['Артикул', 'Наименование', 'Штрихкод', 'Единица продажи', 'В упаковке', 'Единица внутри', 'Кратность', 'Минимум', 'Стоимость опт'],
      ['CAB-1', 'Кабель ВВГнг-LS 3x2,5', code, 'м', null, null, 10, 20, '450,50'], ['BOX-1', 'Саморезы 4x40', null, 'упак.', 100, 'шт.', 1, 1, 1200], ['BAD-1', 'Без цены', null, 'шт', null, null, null, null, null]]));
    await signIn(seller);
    await open('#/wholesale/import');
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#main input[type="file"]' });
    await send('DOM.setFileInputFiles', { nodeId, files: [csv] });
    await fill('#main form', { vat: 'included', categoryCode: 'cables' });
    await says('Новых товаров: 1. Обновится: 0. Строк с ошибками: 1.');
    await delay(1600);
    await send('DOM.setFileInputFiles', { nodeId, files: [file] });
    await fill('#main form', { vat: 'included', categoryCode: 'cables' });
    await says('Мы не узнали часть колонок');
    await delay(1600);
    await fill('#main form', { 'map-price': '8' });
    await says('Новых товаров: 2. Обновится: 0. Строк с ошибками: 1.');
    await says('Цена, ₸: Заполните это поле');
    await shot('import');
    await click('Записать без ошибочных строк');
    await says('Готово. Новых товаров: 2');
    await says('450,50 ₸');
    await shot('goods');
  });

  await check('terms, a price for a larger quantity, and a mistake shown at the field', async () => {
    await open('#/wholesale/terms');
    await fill('#main form', { minTotalMinor: 'много' });
    await waitFor("document.querySelector('[data-field=minTotalMinor] [aria-invalid]')", 'the wrong field is marked');
    await fill('#main form', { minTotalMinor: '10000', cutoff: '23:59', note: 'Разгрузка силами покупателя' });
    await says('Сохранено');
    assert.equal((await ok(seller, 'GET', seller.at('terms'))).terms.minTotalMinor, '1000000');
    await open('#/wholesale/prices');
    await click('Цены');
    await waitFor("location.hash.startsWith('#/wholesale/prices/')", 'the base price list');
    await waitFor("document.querySelectorAll('#main .cards details form').length === 2", 'the goods of the list');
    await evaluate(`(() => { const card = [...document.querySelectorAll('#main .card')].find((x) => x.textContent.includes('CAB-1')); card.querySelector('details').open = true;
      card.querySelector('form .btn-quiet').click(); const i = card.querySelectorAll('.tier:last-child input'); i[0].value = '100'; i[1].value = '430'; card.querySelector('form button[type=submit]').click(); return true; })()`);
    await says('от 100');
    await shot('prices');
  });

  await check('the buyer adds a place, finds goods, asks for its own prices and gets one from the seller', async () => {
    await signIn(buyer);
    await open('#/wholesale/catalog');
    await says('Сначала нужна точка');
    await open('#/wholesale/places');
    await fill('#main form', { name: 'Магазин на Абая', address: 'пр. Абая, 1' });
    await says('пр. Абая, 1');
    await open('#/wholesale/catalog?q=CAB-1');
    await says('Кабель ВВГнг-LS 3x2,5');
    await click('Кабель');
    await says('Попросить цены для нас');
    await click('Попросить цены для нас');
    await says('Готово. Поставщик увидит');
    await signIn(seller);
    await open('#/wholesale/prices');
    await says('магазин');
    await evaluate(`(() => { const card = [...document.querySelectorAll('#main .card')].find((x) => x.textContent.includes('магазин')); card.querySelector('details').open = true; card.querySelector('details form button[type=submit]').click(); return true; })()`);
    await waitFor("location.hash.startsWith('#/wholesale/prices/')", 'the client price list');
    await says('Цены клиента');
    await evaluate(`(() => { const card = [...document.querySelectorAll('#main .card')].find((x) => x.textContent.includes('CAB-1')); card.querySelector('details').open = true;
      card.querySelectorAll('.tier input')[1].value = '420'; card.querySelector('form button[type=submit]').click(); return true; })()`);
    await says('Сохранено');
    await signIn(buyer);
    await open('#/wholesale/catalog?q=CAB-1');
    await says('Ваша цена');
    await says('420 ₸');
    await shot('catalog');
  });

  let request;
  await check('the selection: rules at the quantity, the missing amount, a changed price, one request per seller', async () => {
    await fill('#main .ws-add', { qty: '25' });
    await says('Не делится на кратность');
    await fill('#main .ws-add', { qty: '20' });
    await says('Добавлено в подборку');
    await open('#/wholesale/selection');
    await says('До минимума поставщика не хватает 1 600 ₸');
    assert.equal(await evaluate("[...document.querySelectorAll('#main button')].some((b) => b.textContent.startsWith('Отправить запрос'))"), false, 'nothing to send yet');
    await evaluate("(() => { const i = document.querySelector('.ws-seller table input'); i.value = '35'; i.form.querySelector('button[type=submit]').click(); return true; })()");
    await says('Кабель ВВГнг-LS 3x2,5: Не делится на кратность');
    await evaluate("(() => { const i = document.querySelector('.ws-seller table input'); i.value = '100'; i.form.querySelector('button[type=submit]').click(); return true; })()");
    await says('42 000 ₸');
    const { items } = await ok(seller, 'GET', seller.at('price-lists'));
    const goods = (await ok(seller, 'GET', seller.at('listings?q=CAB-1'))).items[0];
    await ok(seller, 'PUT', seller.at(`price-lists/${items.find((x) => x.kind === 'contract').id}/prices`), { items: [{ listingId: goods.id, tiers: [{ minQty: '20', priceMinor: '42500' }] }] });
    await click('Отправить запрос');
    await says('Цены или наличие изменились');
    await open('#/wholesale/selection');
    await says('Цена изменилась: было 420 ₸, стало 425 ₸');
    await shot('selection-changed');
    await click('Согласиться с новыми ценами');
    await says('Количество и суммы обновлены.');
    await says('42 500 ₸');
    // An unsaved quantity stops the sending: what is sent is what was shown.
    await evaluate("(() => { document.querySelector('.ws-seller table input').value = '110'; return true; })()");
    await click('Отправить запрос');
    await says('Сначала нажмите «Пересчитать»');
    await evaluate("(() => { document.querySelector('.ws-seller table input').value = '100'; return true; })()");
    await shot('selection');
    await evaluate("(() => { const b = [...document.querySelectorAll('#main button')].find((x) => x.textContent.startsWith('Отправить запрос')); b.click(); b.click(); return true; })()");
    await says('Запрос отправлен');
    const sent = await ok(buyer, 'GET', buyer.at('requests?side=buyer'));
    assert.equal(sent.total, 1, 'a double click makes one request');
    request = sent.items[0];
  });

  await check('the seller takes the request on and proposes less at another price; the buyer sees what changed and agrees', async () => {
    await signIn(seller);
    await open('#/wholesale');
    await says('Ждут вашего ответа');
    await click('Открыть запрос');
    await says('Новый запрос');
    await click('Взять в работу');
    await says('Поставщик рассматривает');
    await evaluate("(() => { const f = document.querySelector('#main input[name=q1]').form; f.closest('details').open = true; f.elements.q1.value = '90'; f.elements.p1.value = '430'; f.elements.deliveryCostMinor.value = '1500'; f.querySelector('button[type=submit]').click(); return true; })()");
    await says('Условия, версия 2');
    await says('Ждём ответа покупателя');
    await signIn(buyer);
    await open(`#/wholesale/sent/${request.id}`);
    for (const words of ['было 100', 'было 425 ₸', '40 200 ₸', 'Предложены изменения']) await says(words);
    await shot('request-buyer');
    await click('Согласиться с изменениями');
    await says('Осталось подтверждение поставщика');
    await signIn(seller);
    await open(`#/wholesale/incoming/${request.id}`);
    await shot('request-seller');
    await click('Подтвердить условия');
    await says('Обе стороны подтвердили условия');
  });

  await check('repeating puts the goods into the selection at today\'s prices and says what changed', async () => {
    await signIn(buyer);
    await open(`#/wholesale/sent/${request.id}`);
    await click('Повторить запрос');
    await says('В подборку добавлено товаров: 1.');
    await says('было 430 ₸, стало 425 ₸');
  });

  await check('favourites and templates: kept from the catalogue and from a request, used at today\'s prices, corrected and deleted', async () => {
    await signIn(buyer);
    await open('#/wholesale/favorites');
    await says('Здесь будут товары');
    await open('#/wholesale/catalog?q=CAB-1');
    await click('В избранное');
    await waitFor("document.querySelector('#main .save-btn')?.getAttribute('aria-pressed') === 'true'", 'the button pressed');
    // The link of the card lies over it: the button must still take the click.
    assert.equal(await evaluate("(() => { const b = document.querySelector('#main .save-btn'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()"), true);
    await open('#/wholesale/favorites');
    await says('Кабель ВВГнг-LS');
    await shot('favorites');
    await open(`#/wholesale/sent/${request.id}`);
    await says('Сохранить как шаблон');
    await evaluate("[...document.querySelectorAll('#main details')].forEach((d) => { d.open = true; }); true");
    const form = '#main form:has([name="templateName"])';
    await fill(form, { templateName: ' ' });
    await waitFor("document.querySelector('#main [aria-invalid=\"true\"]')?.name === 'templateName'", 'the empty name shown at the field');
    await fill(form, { templateName: 'Кабель на месяц' });
    await says('Шаблон сохранён.');
    await says('Сейчас можно взять товаров: 1 из 1.');
    await shot('template');
    await evaluate("document.querySelector('#main [name^=\"qty-\"]').value = 'сто'; true");
    await click('Добавить в подборку');
    await says('Вы изменили шаблон.');
    await click('Сохранить');
    await waitFor("document.querySelector('#main [aria-invalid=\"true\"]')?.name.startsWith('qty-')", 'the mistake at its line');
    await open(await evaluate('location.hash'));
    await click('Добавить в подборку');
    await says('В подборку добавлено товаров: 1.');
    await open('#/wholesale/templates');
    await shot('templates');
    await says('Товаров: 1');
    request.template = await evaluate("document.querySelector('#main a.stretch').hash.split('/').pop()");
    const extra = (await ok(buyer, 'POST', buyer.at('templates'), { name: 'Лишний', requestId: request.id })).id;
    await open(`#/wholesale/templates/${extra}`);
    await evaluate('window.confirm = () => true; true');
    await click('Удалить шаблон');
    await says('Шаблон удалён.');
    await waitFor("location.hash === '#/wholesale/templates'", 'the list after deleting');
  });

  await check('notifications lead to the request; a complaint about goods is decided, the seller sees why they are hidden, the moderator gives them back', async () => {
    await signIn(seller);
    await open('#/wholesale/notifications');
    for (const words of ['Новый запрос на поставку', 'Покупатель просит свои цены', 'пришёл новый запрос на поставку']) await says(words);
    await shot('notices');
    await click(request.publicNo);
    await waitFor(`location.hash === '#/wholesale/incoming/${request.id}'`, 'the request behind the notification');
    const box = (await ok(seller, 'GET', seller.at('listings?q=BOX-1'))).items[0];
    await signIn(buyer);
    await open(`#/wholesale/catalog/${box.id}`);
    await says('Пожаловаться на товар');
    await evaluate("document.querySelector('#main details.report').open = true; true");
    await fill('#main details.report form', { category: 'fake', details: 'мало' });
    await waitFor("document.querySelector('#main [data-field=details] [aria-invalid]')", 'a short text is marked');
    await fill('#main details.report form', { details: 'В описании другой размер' });
    await says('Жалоба отправлена модератору');
    await open('#/wholesale/reports');
    await says('товар: Саморезы 4x40');
    const card = `[...document.querySelectorAll('#main article')].find((x) => x.textContent.includes('В описании другой размер'))`;
    await signIn(operator);
    await open('#/moderation/reports');
    await waitFor(card, 'the complaint in the queue');
    await shot('moderation');
    await evaluate(`(() => { const f = ${card}.querySelector('form.decision'); f.elements.hideOffer.checked = true; f.elements.decisionReason.value = 'Размер в описании неверный'; f.querySelector('button[type=submit]').click(); return true; })()`);
    await waitFor(`!(${card})`, 'the decided complaint leaves the queue');
    await signIn(seller);
    await open('#/wholesale/notifications');
    await says('Модератор скрыл ваш товар');
    await click('BOX-1');
    await says('Причина: Размер в описании неверный');
    await shot('goods-hidden');
    assert.equal(await evaluate("[...document.querySelectorAll('#main button')].filter((b) => b.type !== 'submit').length"), 0, 'no button to put hidden goods back');
    await signIn(operator);
    await open('#/moderation/reports?status=resolved');
    await evaluate(`(() => { const f = [...${card}.querySelectorAll('form')].find((x) => x.elements.reason); f.closest('details').open = true; f.elements.reason.value = 'Описание исправлено'; f.querySelector('button').click(); return true; })()`);
    await says('Товар возвращён');
    // Hidden once more by hand: the page of hidden goods is a screen for the next check too.
    await owner.query("UPDATE ws_listings SET hidden_at = now(), hidden_reason = 'Размер в описании неверный' WHERE id = $1", [box.id]);
    request.box = box.id;
  });

  await check('two services (CR-003): the other cabinet asks to connect it, then a switch appears; roles are given per service; one is switched off', async () => {
    await signIn(rival);
    await open('#/home');
    await says('Подключить «Запросы цен»');
    assert.equal(await evaluate("document.querySelectorAll('.service-switch').length"), 0, 'no switch to a service that is not connected');
    await evaluate("document.querySelector('#main form').requestSubmit(); true");
    await says('Подтвердите полномочия.');
    await evaluate("(() => { const f = document.querySelector('#main form'); f.isBuyer.checked = true; f.isSupplier.checked = false; f.authority.checked = true; f.rules.checked = true; f.requestSubmit(); return true; })()");
    await says('Сервис «Запросы цен» подключён.');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.service-switch a')].map((a) => a.textContent + (a.getAttribute('aria-current') ? '*' : ''))"), ['Запросы цен*', 'Опт']);
    const menu = () => evaluate("[...document.querySelectorAll('#nav ul a')].map((a) => a.getAttribute('href'))");
    assert.ok((await menu()).includes('#/requests') && !(await menu()).some((x) => x.includes('wholesale')), 'price requests have their own menu');
    await shot('rfq-cabinet');
    await click('Опт', '#nav');
    await waitFor("location.hash === '#/wholesale' && document.querySelector('#nav a[href=\"#/wholesale/goods\"]')", 'the wholesale cabinet');
    assert.ok(!(await menu()).includes('#/requests'));
    await open('#/team');
    await says('Доступ к компании');
    await fill('#main form', { inviteEmail: 'switch@example.test', 'invite-wholesale': 'sales', 'invite-rfq': '' });
    await waitFor("document.getElementById('invite-link')", 'an invitation');
    await open('#/team');
    await says('Оптовые закупки и продажи - Продажи');
    await says('Подключён сервис «Запросы цен»');
    await shot('team');
    const colleague = await user('colleague');
    const { rows: [{ email }] } = await owner.query('SELECT email FROM users WHERE id = $1', [colleague.id]);
    const invited = await ok(rival, 'POST', `/v1/companies/${rival.company}/invitations`, { email, role: 'member', services: { rfq: 'viewer', wholesale: 'viewer' } });
    await ok(colleague, 'POST', '/v1/invitations/accept', { token: invited.token });
    await open('#/company');
    await says('Сервисы компании');
    await shot('company');
    await evaluate("window.confirm = () => true; document.querySelector('[aria-label=\"Отключить: Запросы цен\"]').closest('details').open = true; true");
    await evaluate("document.querySelector('[aria-label=\"Отключить: Запросы цен\"]').click(); true");
    await says('Сервис «Запросы цен» отключён.');
    assert.equal(await evaluate("document.querySelectorAll('.service-switch').length"), 0);
    await open('#/wholesale/goods');
    await says('Товары');
    // S3: a colleague is told, and the closed cabinet says what happened.
    await signIn(colleague);
    await open('#/wholesale/notifications');
    await says('Сервис отключён');
    await says('Кабинет сервиса закрыт, данные сохранены.');
    await shot('service-notice');
    await click('Запросы цен. Пример резерв');
    await waitFor("location.hash === '#/company'", 'the company page');
    await open('#/home');
    await says('Компания отключила сервис «Запросы цен».');
    await signIn(rival);
  });

  await check('the seller finds a request, downloads what was found and opens the summary (W12)', async () => {
    await signIn(seller);
    await open('#/wholesale/incoming');
    await fill('#main form[role=search]', { q: request.publicNo.slice(-6) });
    await says('Найдено: 1');
    await says(request.publicNo);
    await evaluate(`(() => { window.saved = null; const make = URL.createObjectURL; URL.createObjectURL = (blob) => { blob.text().then((x) => { window.saved = x; }); return make(blob); }; return true; })()`);
    await click('Скачать найденное');
    await waitFor(`window.saved?.includes(${JSON.stringify(request.publicNo)})`, 'the file');
    await fill('#main form[role=search]', { q: 'нет такого' });
    await says('Ничего не нашлось');
    await fill('#main form[role=search]', { q: '', from: '2026-12-31', to: '2026-12-01' });
    await says('Конец периода раньше начала');
    await open('#/wholesale/incoming');
    await shot('incoming');
    await click('Сводка по запросам');
    await says('Согласовано на сумму');
    await says('По клиентам');
    await shot('summary');
    await click('Пример магазин');
    await says('Найдено:');
  });

  await check('the same goods of two suppliers side by side: the quantity needed is counted, the choice goes to the selection', async () => {
    await ok(rival, 'POST', rival.at('listings'), { sku: 'X-1', nameRu: 'Кабель ВВГнг-LS 3x2,5 ГОСТ', gtin: code, categoryCode: 'cables', sellUnit: 'm', packSize: '1', baseUnit: 'm', minQty: '1', orderMultiple: '1', basePriceMinor: '39000', vat: 'included' });
    await ok(rival, 'PUT', rival.at('terms'), { minTotalMinor: '0', delivery: true, pickup: true, cityCodes: ['aktobe'], weekdays: [1, 2, 3, 4, 5] });
    await signIn(buyer);
    await open('#/wholesale/catalog?q=CAB-1');
    await click('Ещё предложений: 1. Сравнить');
    await says('Сравнение предложений');
    await says('Самая низкая из доступных');
    await fill('#main form', { need: 'сто' });
    await waitFor("document.querySelector('#main [aria-invalid=\"true\"]')?.name === 'need'", 'the mistake at the field');
    await fill('#main form', { need: '55' });
    await says('60 м');
    await waitFor("document.querySelectorAll('.ws-compare tbody tr').length === 2 && document.querySelector('.ws-compare tbody tr').textContent.includes('резерв')", 'the cheaper supplier first');
    await says('21 450 ₸');
    await shot('compare');
    await click('В подборку: ', '.ws-compare tr.is-best');
    await says('Добавлено в подборку: Кабель ВВГнг-LS 3x2,5 ГОСТ');
    await open('#/wholesale/selection');
    await says('ГОСТ');
  });

  let linked;
  await check('W14 and W15: goods of the catalogue start a price request without the price and the supplier; a chosen supplier leads back to its catalogue', async () => {
    const both = { authority: true, rules: true };
    await ok(buyer, 'PUT', `/v1/companies/${buyer.company}/services/rfq`, { ...both, isBuyer: true, isSupplier: false });
    await ok(seller, 'PUT', `/v1/companies/${seller.company}/services/rfq`, { ...both, isBuyer: false, isSupplier: true });
    const contact = (n) => ({ personName: 'Тестовый менеджер', phone: `+7 700 000 00 2${n}`, email: `links-${n}@example.test` });
    for (const [n, who] of [buyer, seller].entries()) await ok(who, 'PUT', `/v1/companies/${who.company}/contact`, contact(n));
    await ok(seller, 'PUT', `/v1/companies/${seller.company}/supplier-profile`, { categories: ['cables'] });
    const goods = (await ok(seller, 'GET', seller.at('listings?q=CAB-1'))).items[0];
    await signIn(buyer);
    await open(`#/wholesale/catalog/${goods.id}`);
    await shot('item');
    await click('Создать заявку');
    await says('Цена и поставщик не перенесены');
    const form = await evaluate("(() => { const f = document.querySelector('#main form'); return [f.title.value, f.categoryCode.value, f.querySelector('[name=name]').value, f.querySelector('[name=qty]').value, f.querySelector('[name=unit]').value, document.getElementById('main').textContent]; })()");
    assert.deepEqual(form.slice(0, 5), ['Кабель ВВГнг-LS 3x2,5', 'cables', 'Кабель ВВГнг-LS 3x2,5', '20', 'm']);
    assert.ok(!form[5].includes('склад') && !/42[05] ₸/.test(form[5]), 'neither the supplier nor its price');
    await shot('request-from-goods');
    assert.equal((await ok(buyer, 'GET', `/v1/companies/${buyer.company}/requests`)).items.length, 0, 'nothing is stored before the button');
    await evaluate("[...document.querySelectorAll('#main form button[type=submit]')].find((x) => x.value === 'draft').click(); true");
    await waitFor("/^#\\/requests\\/[0-9a-f-]{36}$/.test(location.hash)", 'the draft');
    linked = (await evaluate('location.hash')).split('/').at(-1);
    // The way back opens only with the choice; the operator's approval is made by hand here.
    await ok(buyer, 'POST', `/v1/companies/${buyer.company}/requests/${linked}/publish`);
    await owner.query("UPDATE purchase_requests SET status = 'open', published_at = now() WHERE id = $1", [linked]);
    const offer = await ok(seller, 'PUT', `/v1/companies/${seller.company}/feed/${linked}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 2, vatIncluded: true,
      validUntil: new Date(Date.now() + 10 * 86400_000).toISOString(), items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '40000', qty: '20' }] });
    assert.deepEqual((await ok(buyer, 'GET', buyer.at(`from-request/${linked}`))).items, [], 'offers are anonymous before the choice');
    await open(`#/requests/${linked}`);
    assert.equal(await evaluate("Boolean(document.getElementById('shops-h'))"), false);
    await ok(buyer, 'POST', `/v1/companies/${buyer.company}/requests/${linked}/selection`, { offerId: offer.id, consent: true });
    const shops = (await ok(buyer, 'GET', buyer.at(`from-request/${linked}`))).items;
    assert.deepEqual(shops.map((x) => [x.id, x.goods]), [[seller.company, 1]], 'the goods the moderator hid are not counted');
    for (const who of [seller, rival]) {
      const refused = await fetch(origin + who.at(`from-request/${linked}`), { headers: { cookie: who.cookie } });
      assert.equal(refused.ok, false, 'the buyer only');
      assert.match((await refused.json()).message, /not a buyer/);
    }
    await open(`#/requests/${linked}`);
    await says('Каталог поставщика');
    await shot('request-with-shop');
    await click('Открыть каталог');
    await waitFor(`location.hash === '#/wholesale/catalog?seller=${seller.company}'`, 'the catalogue of the supplier');
    await says('Кабель ВВГнг-LS 3x2,5');
    // A supplier who left Wholesale is not shown, whatever was agreed before.
    await owner.query("UPDATE service_enrollments SET status = 'disconnected', disconnected_at = now() WHERE company_id = $1 AND service = 'wholesale'", [seller.company]);
    assert.deepEqual((await ok(buyer, 'GET', buyer.at(`from-request/${linked}`))).items, []);
    await owner.query("UPDATE service_enrollments SET status = 'active', disconnected_at = NULL WHERE company_id = $1 AND service = 'wholesale'", [seller.company]);
  });

  await check('every screen in ru, kk and en: axe finds nothing, nothing scrolls sideways at 320, 375 and 1280 px', async () => {
    const goods = (await ok(seller, 'GET', seller.at('listings?q=CAB-1'))).items[0];
    const { items } = await ok(seller, 'GET', seller.at('price-lists'));
    const screens = [
      [seller, ['wholesale', 'company', 'team', 'home', 'wholesale/goods', 'wholesale/goods/new', `wholesale/goods/${goods.id}`, 'wholesale/import', 'wholesale/prices', `wholesale/prices/${items[0].id}`, 'wholesale/terms', 'wholesale/incoming', 'wholesale/incoming/summary', 'wholesale/incoming/summary?from=2026-01-01&to=2026-01-02', `wholesale/incoming/${request.id}`, `wholesale/goods/${request.box}`, 'wholesale/notifications']],
      [buyer, ['wholesale', 'wholesale/catalog', `wholesale/catalog/${goods.id}`, `wholesale/catalog/${goods.id}/compare`, 'wholesale/selection', 'wholesale/favorites', 'wholesale/templates', `wholesale/templates/${request.template}`, 'wholesale/places', 'wholesale/sent', `wholesale/sent/${request.id}`, 'wholesale/notifications', 'wholesale/reports', 'home', `requests/new?goods=${goods.id}`, `requests/${linked}`]],
      [operator, ['moderation/reports', 'moderation/reports?status=resolved']],
    ];
    const problems = [];
    for (const [who, paths] of screens) {
      await signIn(who);
      for (const path of paths) {
        for (const lang of ['ru', 'kk', 'en']) {
          await open(`#/${path}`, { lang });
          // Folded parts are part of the screen too.
          await evaluate("document.querySelectorAll('#main details').forEach((d) => { d.open = true; }); true");
          await evaluate(axeSource + '; true');
          problems.push(...await evaluate(`axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } }).then((r) => r.violations.flatMap((v) => v.nodes.map((n) => '${path} ${lang}: ' + v.id + ' ' + n.target.join(' '))))`));
          if ((await text()).match(/\bws[A-Z_]\w+/)) problems.push(`${path} ${lang}: a text key is shown`);
          for (const width of [1280, 375, 320]) {
            await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
            await delay(60);
            const wide = await evaluate("document.documentElement.scrollWidth > innerWidth ? [...document.querySelectorAll('#main *')].filter((x) => x.getBoundingClientRect().right > innerWidth + 1).slice(0, 2).map((x) => x.tagName + '.' + x.className).join(', ') || 'yes' : ''");
            if (wide) problems.push(`${path} ${lang} ${width}px: scrolls sideways (${wide})`);
            if (lang === 'ru' && width === 375) await shot(`m-${path.replace(/[/?=]/g, '-').slice(0, 30)}-${who === seller ? 's' : who === buyer ? 'b' : 'm'}`);
          }
        }
      }
    }
    assert.deepEqual([...new Set(problems)], []);
  });
} finally {
  await chrome?.close();
  child.kill();
  await owner.end().catch(() => {});
  await rm(folder, { recursive: true, force: true }).catch(() => {});
}
console.log(`ws-web: ${count()} checks passed`);
