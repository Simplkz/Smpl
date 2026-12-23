// The invented companies of the demo (TAP-071). They go through the real interface of the server: sign-up with consents, a code,
// companies, moderation, offers, wholesale requests. Nothing here is about a real person or company.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const require = createRequire(import.meta.url);
const day = 86400_000;
const date = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const moment = (days) => new Date(Date.now() + days * day).toISOString();
/** A weekday at least so many days ahead. */
const weekday = (days) => { for (let n = days; ; n += 1) { const at = new Date(Date.now() + 5 * 3600_000 + n * day); if (![0, 6].includes(at.getUTCDay())) return at.toISOString().slice(0, 10); } };
const gtin = (twelve) => twelve + ((10 - ([...twelve].reduce((sum, digit, n) => sum + Number(digit) * (n % 2 ? 3 : 1), 0) % 10)) % 10);

export async function seed(ownerUrl, appUrl, port = 3071) {
  const { demoEmail, demoFactor, demoSecret } = require('../dist/demo/demo-mode.js');
  const folder = await mkdtemp(join(tmpdir(), 'proffer-demo-'));
  const sms = join(folder, 'sms');
  await mkdir(sms); await mkdir(join(folder, 'mail'));
  const version = 'demo-1';
  const env = { ...process.env, NODE_ENV: 'demo-seed', MIGRATION_DATABASE_URL: ownerUrl, DATABASE_URL: appUrl, DATABASE_CONNECT_TIMEOUT_MS: '8000', PORT: String(port), HOST: '127.0.0.1',
    APP_ORIGIN: `http://127.0.0.1:${port}`, WHOLESALE_ENABLED: 'on', NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', AUTH_MAIL_DIRECTORY: join(folder, 'mail'), SMS_DIRECTORY: sms, MODERATOR_MFA_KEY: demoSecret('mfa').toString('hex') };
  execFileSync(process.execPath, ['dist/legal/legal-cli.js', 'publish', version, '--sample'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  const api = spawn(process.execPath, ['dist/main.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  try {
    for (let n = 0; !(await fetch(`${env.APP_ORIGIN}/health/ready`).then((r) => r.ok, () => false)); n += 1) {
      if (n > 150 || api.exitCode !== null) throw new Error('The server for the invented data did not start');
      await new Promise((done) => setTimeout(done, 200));
    }
    const raw = (who, method, path, body, headers = {}) => fetch(env.APP_ORIGIN + path, { method, signal: AbortSignal.timeout(30000),
      headers: { Origin: env.APP_ORIGIN, Cookie: who?.cookie ?? '', ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const call = async (...args) => {
      const response = await raw(...args);
      const text = await response.text();
      if (!response.ok) throw new Error(`${args[1]} ${args[2]}: ${response.status} ${text}`);
      return text ? JSON.parse(text) : undefined;
    };

    let phone = 77000000100;
    async function person(name, fullName) {
      await owner.query('DELETE FROM auth_rate_limits');
      const email = demoEmail(name), password = demoSecret(`password:${name}`).toString('hex');
      const { testVerificationPath } = await call(null, 'POST', '/v1/auth/register', { email, password, locale: 'ru', fullName, consents: { rules: version, signup: version, lang: 'ru' } });
      const signed = await raw(null, 'POST', '/v1/auth/confirm-email', { token: new URLSearchParams(testVerificationPath.split('#')[1]).get('token') });
      const { user } = await signed.json();
      const who = { id: user.id, cookie: signed.headers.get('set-cookie').split(';')[0] };
      await call(who, 'POST', '/v1/auth/codes', { channel: 'phone', purpose: 'verify', value: `+${phone += 1}` });
      const [file] = await readdir(sms);
      const code = /\d{6}/.exec(JSON.parse(await readFile(join(sms, file), 'utf8')).text)[0];
      await rm(join(sms, file));
      await call(who, 'POST', '/v1/auth/codes/confirm', { channel: 'phone', purpose: 'verify', code });
      return who;
    }
    async function company(name, fullName, legalName, rfq, wholesale, categories) {
      const who = await person(name, fullName);
      const { id } = await call(who, 'POST', '/v1/companies', { legalName, businessType: 'TOO', service: 'rfq', authority: true, rules: true, isBuyer: rfq === 'buys', isSupplier: rfq === 'sells' });
      if (wholesale) await call(who, 'PUT', `/v1/companies/${id}/services/wholesale`, { authority: true, rules: true, isBuyer: wholesale === 'buys', isSupplier: wholesale === 'sells' });
      const { formId } = await call(who, 'POST', '/v1/auth/forms', { kind: 'contact_role', lang: 'ru', companyId: id, email: 'login' });
      await call(who, 'POST', `/v1/companies/${id}/contact-person`, { email: 'login', formId });
      if (categories) await call(who, 'PUT', `/v1/companies/${id}/supplier-profile`, { categories });
      return { ...who, company: id, name: legalName, do: (method, path, body, headers) => call(who, method, `/v1/companies/${id}/${path}`, body, headers) };
    }
    const buyer = await company('buyer', 'Примеров Арман Тестович', 'ТОО «Пример Стройсервис»', 'buys', 'buys');
    const plant = await company('plant', 'Образцова Дина Тестовна', 'ТОО «Пример Завод»', 'buys', null);
    const electro = await company('supplier', 'Демин Олег Тестович', 'ТОО «Пример Электроснаб»', 'sells', 'sells', ['cables', 'electrical', 'lighting']);
    const cable = await company('cable', 'Тестов Ерлан Примерович', 'ТОО «Пример Кабель»', 'sells', null, ['cables', 'electrical']);
    const wear = await company('distributor', 'Примерова Айгуль Тестовна', 'ТОО «Пример Спецодежда»', 'sells', 'sells', ['workwear', 'gloves', 'cleaning']);
    const small = await company('small', 'Образцов Пётр Тестович', 'ТОО «Пример Хозторг»', 'sells', 'sells', ['cleaning', 'gloves']);

    // The moderator: a password and a second factor, like a real one.
    const chief = await person('moderator', 'Модераторов Тест Тестович');
    await owner.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [chief.id]);
    await owner.query('INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, $2, now(), 0)', [chief.id, demoFactor(chief.id)]);
    const token = randomBytes(32).toString('base64url'), hash = createHash('sha256').update(token).digest();
    await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '20 minutes')", [hash, chief.id]);
    await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [hash, chief.id]);
    const moderator = { cookie: `smpl_session=${token}` };

    // ---------- Price requests ----------
    async function request(who, title, categoryCode, items, extra = {}, stop) {
      const { id } = await who.do('POST', 'requests', { title, categoryCode, neededBy: date(25), partialAllowed: true, offersDueAt: moment(14), items: items.map(([name, qty, unit]) => ({ name, qty, unit })), ...extra });
      if (stop === 'draft') return id;
      const { status } = await who.do('POST', `requests/${id}/publish`);
      if (stop !== 'moderation' && status !== 'open') await call(moderator, 'POST', `/v1/moderation/requests/${id}/decision`, { decision: 'approve' });
      return id;
    }
    async function offer(who, id, prices, extra = {}) {
      const { formId } = await call(who, 'POST', '/v1/auth/forms', { kind: 'supplier_contact', lang: 'ru', companyId: who.company, requestId: id });
      await who.do('PUT', `feed/${id}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 3, vatIncluded: true, validUntil: moment(20), preliminary: true, formId,
        items: prices.map((unitPriceMinor, n) => ({ lineNo: n + 1, availability: 'in_stock', unitPriceMinor })), ...extra });
      return (await owner.query('SELECT id FROM offers WHERE request_id = $1 AND supplier_company_id = $2', [id, who.company])).rows[0].id;
    }
    const main = await request(buyer, 'Кабель и автоматы для нового склада', 'cables', [['Кабель ВВГнг-LS 3x2,5', '600', 'm'], ['Кабель ВВГнг-LS 5x6', '120', 'm'], ['Автоматический выключатель 16 А', '40', 'pcs']],
      { description: 'Нужна доставка на склад в Актобе. Аналоги рассмотрим, если марка указана в предложении.' });
    const best = await offer(electro, main, ['41500', '189000', '165000'], { comment: 'Вся продукция на складе, сертификаты приложим к отгрузке.' });
    await offer(cable, main, ['39800', '196000', '172000'], { leadDays: 7, deliveryCostMinor: '1500000' });
    const clothes = await request(buyer, 'Спецодежда для бригады из 25 человек', 'workwear', [['Костюм рабочий летний, размеры 48-56', '25', 'pcs'], ['Перчатки рабочие с покрытием', '200', 'pcs']]);
    await offer(wear, clothes, ['1250000', '29000']);
    await request(buyer, 'Светильники для офиса', 'lighting', [['Светильник светодиодный 600x600', '36', 'pcs']], {}, 'draft');
    await request(plant, 'Освещение производственного цеха', 'lighting', [['Светильник промышленный 150 Вт', '48', 'pcs'], ['Кабель-канал 40x25', '200', 'm']], { offersDueAt: moment(6), description: 'Высота подвеса 8 метров. Монтаж своими силами.' });
    await request(plant, 'Кабель для подключения насосной станции', 'cables', [['Кабель КГ 4x16', '180', 'm']], { offersDueAt: moment(3), neededBy: date(12) });
    await request(plant, 'Хозяйственный инвентарь на квартал', 'cleaning_tools', [['Мешки для мусора 120 л', '1500', 'pcs'], ['Швабра с отжимом', '12', 'pcs']], { offersDueAt: moment(9) });
    await request(plant, 'Розетки и выключатели для бытового корпуса', 'sockets', [['Розетка двойная с заземлением', '90', 'pcs']], {}, 'moderation');
    // Both sides agreed to open their contacts for two lines.
    const { formId } = await call(buyer, 'POST', '/v1/auth/forms', { kind: 'buyer_contact', lang: 'ru', companyId: buyer.company, requestId: main, offerId: best, lines: [1, 3] });
    await buyer.do('POST', `requests/${main}/disclosures`, { offerId: best, lines: [1, 3], negotiation: true, formId });

    // ---------- Wholesale ----------
    const [{ code: city }] = (await call(null, 'GET', '/v1/cities')).items;
    const goods = async (who, terms, list) => {
      await who.do('PUT', 'wholesale/terms', { delivery: true, pickup: true, cityCodes: [city], weekdays: [1, 2, 3, 4, 5], ...terms });
      const ids = [];
      for (const [sku, nameRu, categoryCode, sellUnit, packSize, minQty, basePriceMinor, code] of list) {
        ids.push((await who.do('POST', 'wholesale/listings', { sku, nameRu, categoryCode, sellUnit, packSize, baseUnit: 'pcs', minQty, orderMultiple: '1', basePriceMinor, availability: 'in_stock', vat: 'included', ...(code ? { gtin: gtin(code) } : {}) })).id);
      }
      return ids;
    };
    const glove = '200000000071', bag = '200000000072';
    const wearGoods = await goods(wear, { minTotalMinor: '3000000' }, [
      ['PR-12', 'Перчатки рабочие с покрытием, упаковка 12 пар', 'gloves', 'pack', '12', '1', '348000', glove], ['KL-01', 'Костюм рабочий летний', 'workwear', 'pcs', '1', '1', '1290000'],
      ['KZ-01', 'Костюм рабочий утеплённый', 'workwear', 'pcs', '1', '1', '2450000'], ['ZH-02', 'Жилет сигнальный, упаковка 10 штук', 'workwear', 'pack', '10', '1', '890000'],
      ['PK-50', 'Перчатки нитриловые, короб 50 пар', 'gloves', 'pack', '50', '1', '950000'], ['MM-120', 'Мешки для мусора 120 л, упаковка 100 штук', 'cleaning', 'pack', '100', '1', '620000', bag]]);
    await goods(small, { minTotalMinor: '1500000' }, [
      ['X-60', 'Перчатки рабочие с покрытием, короб 60 пар', 'gloves', 'pack', '60', '1', '1620000', glove], ['X-100', 'Мешки для мусора 120 л, упаковка 100 штук', 'cleaning', 'pack', '100', '2', '585000', bag],
      ['X-SH', 'Швабра с отжимом', 'cleaning', 'pcs', '1', '2', '640000'], ['X-VD', 'Ведро 12 литров', 'cleaning', 'pcs', '1', '5', '145000']]);
    const electroGoods = await goods(electro, { minTotalMinor: '5000000' }, [
      ['AV-16', 'Автоматический выключатель 16 А, упаковка 12 штук', 'electrical', 'pack', '12', '1', '1860000'], ['RZ-2', 'Розетка двойная с заземлением, упаковка 10 штук', 'electrical', 'pack', '10', '1', '1150000'],
      ['SV-36', 'Светильник светодиодный 36 Вт', 'lighting', 'pcs', '1', '4', '980000'], ['LM-10', 'Лампа светодиодная 10 Вт, упаковка 10 штук', 'lighting', 'pack', '10', '1', '420000']]);
    const place = (await buyer.do('POST', 'wholesale/locations', { kind: 'warehouse', name: 'Склад на Примерной', cityCode: city, address: 'улица Примерная, 1' })).id;
    // Own prices for the buyer.
    await buyer.do('POST', `wholesale/sellers/${wear.company}/introduce`);
    const list = (await wear.do('PUT', 'wholesale/price-lists', { kind: 'contract', targetId: buyer.company, vat: 'included' })).id;
    await wear.do('PUT', `wholesale/price-lists/${list}/prices`, { items: [{ listingId: wearGoods[0], tiers: [{ minQty: '1', priceMinor: '319000' }, { minQty: '20', priceMinor: '299000' }] }] });
    const buy = async (seller, lines, key) => {
      for (const [listing, qty] of lines) await buyer.do('PUT', `wholesale/locations/${place}/basket/${listing}`, { qty });
      const part = (await buyer.do('GET', `wholesale/locations/${place}/basket`)).sellers.find((s) => s.seller.id === seller.company);
      return (await buyer.do('POST', 'wholesale/requests', { locationId: place, sellers: [{ sellerId: seller.company, totalMinor: part.totalMinor, desiredDate: weekday(4), deliveryMode: 'delivery' }] }, { 'Idempotency-Key': `demo-seed-${key}` })).ids[0];
    };
    const agreed = await buy(wear, [[wearGoods[0], '10'], [wearGoods[3], '3']], 'one-0001');
    await wear.do('POST', `wholesale/requests/${agreed}/review`, { revision: 1 });
    await wear.do('POST', `wholesale/requests/${agreed}/confirm`, { revision: 1 });
    const changed = await buy(electro, [[electroGoods[0], '3'], [electroGoods[2], '8']], 'two-0002');
    await electro.do('POST', `wholesale/requests/${changed}/review`, { revision: 1 });
    await electro.do('POST', `wholesale/requests/${changed}/propose`, { revision: 1, lines: [{ lineNo: 1, priceMinor: '1910000' }] });
    await buy(wear, [[wearGoods[1], '6'], [wearGoods[5], '4']], 'new-0003');
    // The sessions made here are not needed any more.
    await owner.query('DELETE FROM sessions');
    await owner.query('DELETE FROM auth_rate_limits');
  } finally {
    api.kill();
    await owner.end();
    await rm(folder, { recursive: true, force: true });
  }
}
