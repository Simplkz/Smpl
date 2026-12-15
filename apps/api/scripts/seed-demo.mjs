// Fills a LOCAL database with a small synthetic Aktobe marketplace for demos: three demo stores,
// products with generated pictures, completed orders, verified reviews and seller replies.
// Everything goes through the real API, so business rules and permissions apply as in production.
// Never run it against a shared or production database: the script refuses non-local addresses.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import sharp from 'sharp';

const api = new URL(process.env.SMPL_TEST_API_URL ?? 'http://127.0.0.1:3001');
const origin = process.env.SMPL_TEST_ORIGIN ?? api.origin;
const mailDirectory = process.env.AUTH_MAIL_DIRECTORY;
const accountsFile = process.env.SMPL_DEMO_ACCOUNTS_FILE ?? join(tmpdir(), 'smpl-demo-accounts.json');
const local = (host) => ['127.0.0.1', 'localhost', '[::1]'].includes(host);
assert.ok(local(api.hostname), 'Демо-данные создаются только на локальном API');
assert.ok(process.env.MIGRATION_DATABASE_URL, 'Нужен MIGRATION_DATABASE_URL');
assert.ok(local(new URL(process.env.MIGRATION_DATABASE_URL).hostname), 'Демо-данные создаются только в локальной базе');
assert.ok(mailDirectory && isAbsolute(mailDirectory), 'AUTH_MAIL_DIRECTORY должен быть абсолютным путём');

async function request(method, path, expected, { body, cookie, headers = {} } = {}) {
  const response = await fetch(new URL(path, api), {
    method,
    headers: { Origin: origin, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, expected, method + ' ' + path + ': ' + text.slice(0, 300));
  return { headers: response.headers, body: text && response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
}

async function mailToken(email) {
  for (const deadline = Date.now() + 5000; Date.now() < deadline; await delay(100)) {
    for (const file of await readdir(mailDirectory).catch(() => [])) {
      if (!file.endsWith('.json')) continue;
      const path = join(mailDirectory, file);
      const delivery = JSON.parse(await readFile(path, 'utf8').catch(() => '{}'));
      if (delivery.email === email) {
        await unlink(path);
        return delivery.token;
      }
    }
  }
  throw new Error('Письмо для ' + email + ' не пришло');
}

const accounts = [];
async function account(role, label) {
  const email = 'demo-' + label + '-' + randomUUID().slice(0, 8) + '@example.com';
  const password = randomBytes(12).toString('base64url') + '-Aa1';
  await request('POST', '/v1/auth/register', 202, { body: { email } });
  await request('POST', '/v1/auth/verify-email', 204, { body: { token: await mailToken(email), password } });
  const session = await request('POST', '/v1/auth/sessions', 201, { body: { email, password } });
  const cookie = session.headers.getSetCookie().find((value) => value.startsWith('smpl_session=')).split(';', 1)[0];
  const entry = { role, email, password };
  accounts.push(entry);
  return { cookie, userId: session.body.user.id, entry };
}

function totp(secret) {
  const bits = [...secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(counter).digest();
  return String((hash.readUInt32BE(hash.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function iban(bban) {
  const digits = [...(bban + 'KZ00')].map((c) => /[0-9]/.test(c) ? c : String(c.charCodeAt(0) - 55)).join('');
  return 'KZ' + String(98n - BigInt(digits) % 97n).padStart(2, '0') + bban;
}

const palettes = { electronics: ['#1f4e79', '#4f8fc0'], appliances: ['#2e5e4e', '#6fa58b'], home: ['#7a4b26', '#d39a5c'], auto: ['#3b3b58', '#8888b0'], sports: ['#7d2e3a', '#d3707f'] };
// view 0 is the main photo; views 1–2 are extra gallery shots with a caption and a turned palette.
const views = ['', 'Вид сбоку', 'Комплектация'];
async function picture(name, category, view = 0) {
  const palette = palettes[category] ?? ['#40524c', '#8fa39b'];
  const [from, to] = view % 2 ? [palette[1], palette[0]] : palette;
  const words = name.split(' ');
  const lines = [words.slice(0, 2).join(' '), words.slice(2, 5).join(' ')].filter(Boolean);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
    <rect width="900" height="900" fill="url(#g)"/><circle cx="690" cy="230" r="150" fill="#ffffff" opacity=".12"/>
    <rect x="90" y="560" width="720" height="4" fill="#ffffff" opacity=".5"/>
    ${lines.map((line, index) => `<text x="90" y="${640 + index * 70}" font-family="DejaVu Sans, Arial, sans-serif" font-size="56" font-weight="700" fill="#ffffff">${line.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</text>`).join('')}
    <text x="90" y="170" font-family="DejaVu Sans, Arial, sans-serif" font-size="40" fill="#ffffff" opacity=".8">ДЕМО${view ? ' · ' + views[view] : ''}</text></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

const stores = [
  {
    legalName: 'ТОО «Демо Техника Актобе»', commercialName: 'Демо: Техника Актобе', handlingDays: 1, orders: 14, late: 0, cancelled: 0,
    products: [
      ['DT-PHONE-128', 'Смартфон 6,5" 128 ГБ', 'electronics', 12990000, 'Экран 6,5", память 128 ГБ, две SIM-карты. Гарантия 12 месяцев.'],
      ['DT-BUDS-02', 'Беспроводные наушники с кейсом', 'electronics', 1890000, 'Bluetooth 5.3, до 24 часов с кейсом, USB-C.'],
      ['DT-KETTLE-17', 'Электрочайник 1,7 л стальной', 'appliances', 1450000, 'Мощность 2200 Вт, автоотключение, защита от включения без воды.'],
      ['DT-VAC-ROBOT', 'Робот-пылесос с влажной уборкой', 'appliances', 8990000, 'Карта помещений, работа до 120 минут, контейнер 0,5 л.'],
      ['DT-POWER-20', 'Внешний аккумулятор 20 000 мА·ч', 'electronics', 990000, 'Быстрая зарядка 22,5 Вт, два выхода USB-A и USB-C.'],
    ],
  },
  {
    legalName: 'ИП «Демо Дом и сад»', commercialName: 'Демо: Дом и сад', handlingDays: 2, orders: 4, late: 0, cancelled: 0,
    products: [
      ['DH-PAN-28', 'Сковорода 28 см с антипригарным покрытием', 'home', 890000, 'Подходит для индукционных плит. Толщина дна 5 мм.'],
      ['DH-SET-12', 'Набор посуды на 6 персон, 12 предметов', 'home', 1590000, 'Фарфор, можно мыть в посудомоечной машине.'],
      ['DH-HOSE-20', 'Шланг садовый 20 м с насадкой', 'home', 690000, 'Армированный, 7 режимов распыления.'],
      ['DH-LAMP-LED', 'Настольная LED-лампа с регулировкой', 'home', 790000, '3 режима цветовой температуры, сенсорное управление.'],
    ],
  },
  {
    legalName: 'ТОО «Демо Авто Актобе»', commercialName: 'Демо: Автотовары', handlingDays: 2, orders: 12, late: 3, cancelled: 2,
    products: [
      ['DA-OIL-5W30', 'Моторное масло 5W-30, 4 л', 'auto', 1490000, 'Синтетика, допуски API SP. Для бензиновых двигателей.'],
      ['DA-WIPER-60', 'Щётки стеклоочистителя 60/40 см', 'auto', 590000, 'Бескаркасные, универсальное крепление.'],
      ['DA-COMP-12V', 'Автомобильный компрессор 12 В', 'auto', 1190000, 'Цифровой манометр, автоотключение по давлению.'],
      ['DA-BIKE-26', 'Велосипед горный 26"', 'sports', 9490000, 'Алюминиевая рама, 21 скорость, дисковые тормоза.'],
    ],
  },
];

// Seller-listed attributes for some demo products; the others show how a product without them looks.
const attributesBySku = {
  'DT-PHONE-128': [['Диагональ экрана', '6,5"'], ['Встроенная память', '128 ГБ'], ['SIM-карты', '2 (nano-SIM + eSIM)'], ['Гарантия', '12 месяцев']],
  'DT-BUDS-02': [['Версия Bluetooth', '5.3'], ['Время работы с кейсом', 'до 24 часов'], ['Разъём зарядки', 'USB-C']],
  'DT-KETTLE-17': [['Объём', '1,7 л'], ['Мощность', '2200 Вт'], ['Материал корпуса', 'нержавеющая сталь']],
  'DH-PAN-28': [['Диаметр', '28 см'], ['Покрытие', 'антипригарное'], ['Подходит для плит', 'газовых, электрических, индукционных']],
  'DA-OIL-5W30': [['Вязкость', '5W-30'], ['Объём', '4 л'], ['Тип', 'синтетическое'], ['Допуск', 'API SP']],
  'DA-BIKE-26': [['Диаметр колёс', '26"'], ['Материал рамы', 'алюминий'], ['Количество скоростей', '21'], ['Тормоза', 'дисковые механические']],
};

const reviewTexts = [
  [5, 'Всё пришло вовремя, упаковано хорошо. Товар полностью соответствует описанию.'],
  [5, 'Пользуюсь неделю, всё работает. Продавец быстро подтвердил заказ.'],
  [4, 'Хороший товар за свои деньги. Доставили на день позже, но предупредили заранее.'],
  [5, 'Заказываю здесь второй раз, всё отлично.'],
  [4, 'Качество нормальное, инструкция только на русском, хотелось бы и на казахском.'],
  [3, 'В целом нормально, но коробка была помята. Сам товар целый.'],
  [5, 'Быстро отправили, получил в Актобе через два дня.'],
  [2, 'Ожидал лучшего качества за такую цену.'],
];
const questionSets = [
  [
    ['Есть ли поддержка двух eSIM?', 'Поддерживается одна физическая SIM и одна eSIM.'],
    ['Какой разъём у кейса для зарядки?', 'USB-C, кабель в комплекте.'],
    ['Можно забрать самовывозом в Актобе?', 'Самовывоза пока нет, доставляем курьером по Актобе.'],
    ['Работает ли пылесос на ковре с длинным ворсом?', null],
  ],
  [
    ['Подходит ли сковорода для газовой плиты?', 'Да, подходит для газовых, электрических и индукционных плит.'],
    ['Набор посуды можно греть в микроволновке?', null],
  ],
  [
    ['Подойдёт ли масло для Toyota Camry 2015?', 'Да, допуск API SP подходит. Проверьте рекомендацию в руководстве автомобиля.'],
    ['Какая длина шнура у компрессора?', 'Шнур питания 3 метра, шланг 60 см.'],
    ['На какой рост рассчитан велосипед?', null],
  ],
];
const claimSets = [
  [{ reason: 'incomplete', text: 'В коробке не хватает комплектующих, которые указаны в описании.' }],
  [],
  [
    { reason: 'damaged', text: 'Товар пришёл с трещиной на корпусе, коробка была сильно помята.',
      response: { offer: 'decline', text: 'Товар отправлен целым, повреждение могло случиться при доставке курьером.' } },
    { reason: 'not_as_described', text: 'Полученный товар отличается от описания: другая модель.',
      response: { offer: 'return', text: 'Извините за ошибку, оформили возврат.' } },
  ],
];
const replies = ['Спасибо за отзыв! Рады, что всё понравилось.', 'Спасибо! Учтём замечание по упаковке.', 'Благодарим за покупку, ждём вас снова.'];

const fixture = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
await fixture.connect();
try {
  const moderator = await account('модератор', 'moderator');
  const enrollment = randomBytes(32).toString('base64url');
  await fixture.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [moderator.userId]);
  await fixture.query(`INSERT INTO moderator_factors (user_id, enrollment_hash, enrollment_until)
    VALUES ($1, $2, now() + interval '30 minutes')`, [moderator.userId, createHash('sha256').update(enrollment).digest()]);
  const { body: { secret } } = await request('POST', '/v1/auth/moderator-factor/setup', 200, { cookie: moderator.cookie, body: { code: enrollment } });
  const verified = await request('POST', '/v1/auth/moderator-factor/verify', 200, { cookie: moderator.cookie, body: { code: totp(secret) } });
  moderator.cookie = verified.headers.getSetCookie()[0].split(';', 1)[0];
  moderator.entry.authenticatorSecret = secret;
  moderator.entry.recoveryCodes = verified.body.recoveryCodes;

  const buyers = [];
  for (let index = 1; index <= 6; index++) buyers.push(await account('покупатель', 'buyer' + index));
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Oral' });
  let reviewIndex = 0;

  for (const [storeIndex, store] of stores.entries()) {
    const seller = await account('продавец: ' + store.commercialName, 'seller' + (storeIndex + 1));
    const options = { cookie: seller.cookie };
    const { body: company } = await request('POST', '/v1/companies', 201, { ...options, body: { legalName: store.legalName, businessType: storeIndex === 1 ? 'IP' : 'TOO' } });
    const base = '/v1/companies/' + company.id;
    await request('PATCH', base, 200, { ...options, body: { commercialName: store.commercialName } });
    await request('POST', base + '/verification', 201, { ...options, body: {} });
    await request('PATCH', '/v1/moderation/company-verifications/' + company.id, 200, { cookie: moderator.cookie, body: { decision: 'approved' } });
    await request('POST', base + '/storefront/publish', 201, { ...options, body: {} });
    await request('PUT', base + '/bank-details', 200, { ...options, body: { bankName: 'Демо-банк (не настоящий)', iban: iban('999000000000' + String(storeIndex + 1).padStart(4, '0')), bic: 'TSTAKZ22' } });
    await request('PUT', base + '/shipping-policy', 200, { ...options, body: { handlingDays: store.handlingDays } });

    const refs = [];
    for (const [sku, name, categorySlug, priceMinor, description] of store.products) {
      const attributes = (attributesBySku[sku] ?? []).map(([attributeName, value]) => ({ name: attributeName, value }));
      const { body: product } = await request('POST', base + '/products', 201, { ...options, body: { sku, name, description, categorySlug, priceMinor: String(priceMinor), stock: 200, attributes } });
      // The first product of each store gets a three-photo gallery; the first upload becomes the main photo.
      const photoCount = product.sku === store.products[0][0] ? views.length : 1;
      for (let view = 0; view < photoCount; view++) {
        const form = new FormData();
        form.append('photo', new Blob([await picture(name, categorySlug, view)], { type: 'image/jpeg' }), sku + '-' + view + '.jpg');
        const upload = await fetch(new URL(base + '/products/' + product.id + '/photos', api), { method: 'POST', body: form, headers: { Origin: origin, Cookie: seller.cookie } });
        assert.equal(upload.status, 200, 'Фото ' + sku + ': ' + (await upload.text()).slice(0, 200));
      }
      const { rows: [{ public_ref: ref }] } = await fixture.query('SELECT public_ref FROM products WHERE id = $1', [product.id]);
      refs.push(ref);
    }

    const completedIds = [];
    const completedOrders = [];
    for (let index = 0; index < store.orders + store.cancelled; index++) {
      const buyer = buyers[(index + storeIndex) % buyers.length];
      const ref = refs[index % refs.length];
      await request('POST', '/v1/cart/items', 201, { cookie: buyer.cookie, body: { productRef: ref, quantity: 1 } });
      const { body: cart } = await request('GET', '/v1/cart', 200, { cookie: buyer.cookie });
      const items = cart.groups.flatMap(({ items }) => items.map(({ id, quantity, priceMinor }) => ({ id, quantity, priceMinor })));
      const { body: checkout } = await request('POST', '/v1/cart/checkout', 200, { cookie: buyer.cookie, body: { items }, headers: { 'Idempotency-Key': randomUUID() } });
      const order = checkout.orders[0];
      const path = base + '/orders/' + order.id;
      if (index >= store.orders) {
        await request('PATCH', path, 200, { ...options, body: { status: 'cancelled', cancelReason: 'out_of_stock' } });
        continue;
      }
      await request('PATCH', path, 200, { ...options, body: { status: 'confirmed' } });
      await request('POST', path + '/invoice', 200, { ...options, body: {} });
      const { body: detail } = await request('GET', path, 200, options);
      await request('POST', path + '/payment', 200, { ...options, body: { reference: 'DEMO-' + randomUUID().slice(0, 8).toUpperCase(), amountMinor: detail.totalMinor, receivedOn: today } });
      if (index < store.late) await fixture.query("UPDATE buyer_orders SET ship_by = now() - interval '1 day' WHERE id = $1", [order.id]);
      await request('PATCH', path, 200, { ...options, body: { status: 'shipped', deliveryMethod: 'Курьер по Актобе', trackingNumber: null } });
      await request('POST', '/v1/cart/checkouts/' + checkout.id + '/orders/' + order.id + '/receipt', 200, { cookie: buyer.cookie, body: {} });
      completedIds.push(order.id);
      completedOrders.push({ id: order.id, buyer });
      if (index % 3 === 2) continue;
      const [rating, text] = reviewTexts[reviewIndex++ % reviewTexts.length];
      const { body: reviews } = await request('POST', '/v1/buyer/orders/' + order.id + '/reviews', 201, { cookie: buyer.cookie, body: { productRef: ref, rating, text } });
      const review = reviews.items.find((item) => item.productRef === ref).review;
      if (index % 4 === 0) {
        await request('PUT', base + '/reviews/' + review.id + '/reply', 200, { ...options, body: { text: replies[index % replies.length] } });
      }
    }
    // Questions: most get an answer, the last one stays open for the seller's cabinet.
    for (const [index, [questionText, answerText]] of questionSets[storeIndex].entries()) {
      const asker = buyers[(index + 2) % buyers.length];
      const { body: question } = await request('POST', '/v1/products/' + refs[index % refs.length] + '/questions', 201,
        { cookie: asker.cookie, body: { text: questionText } });
      if (answerText) {
        await request('PUT', base + '/questions/' + question.id + '/answer', 200, { ...options, body: { text: answerText } });
      }
    }
    // Claims on the latest orders: one waiting for the seller, one declined and escalated, one accepted.
    for (const [offset, { reason, text, response }] of claimSets[storeIndex].entries()) {
      const { id, buyer } = completedOrders[completedOrders.length - 1 - offset];
      const claimPath = '/v1/buyer/orders/' + id + '/claim';
      const { body: claim } = await request('POST', claimPath, 201, { cookie: buyer.cookie, body: { reason, text } });
      if (!response) continue;
      await request('PUT', base + '/claims/' + claim.id + '/response', 200, { ...options, body: response });
      if (response.offer === 'decline') {
        await request('POST', claimPath + '/escalate', 200, { cookie: buyer.cookie, body: { note: 'Прошу проверить фото упаковки.' } });
      }
    }
    // Spread the history over the last two months so the mature cohort (older than 30 days) exists.
    await fixture.query(`UPDATE buyer_orders SET created_at = created_at - (interval '1 day' * (35 + (random() * 25)::int))
      WHERE id = ANY($1::uuid[])`, [completedIds.slice(0, Math.ceil(completedIds.length * 0.7))]);
    const { body: reputation } = await request('GET', base + '/reputation', 200, options);
    console.log(store.commercialName + ': продаж ' + reputation.sales + ', уровень ' + (reputation.level ?? 'недостаточно данных') + ', индекс ' + reputation.index);
  }

  await writeFile(accountsFile, JSON.stringify({ note: 'Синтетические демо-аккаунты локальной базы. Не публикуйте.', api: api.origin, accounts }, null, 2), { mode: 0o600 });
  console.log('Демо-данные созданы. Аккаунты записаны в ' + accountsFile);
} finally {
  await fixture.end();
}
