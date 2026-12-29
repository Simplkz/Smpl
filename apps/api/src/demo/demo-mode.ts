import { createCipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// TAP-071, TAP-081: the whole site behind one key, on invented data, outside Kazakhstan (Vercel). It is not production and does
// not touch PROD-HOLD. Those who know DEMO_KEY use it as usual: sign-up, sign-in, companies. No mail or SMS leaves it: the link
// and the codes come back in the answer. Used by demo/handler.ts alone; main.ts has no way to switch it on.
export const demoRoles = ['buyer', 'supplier', 'moderator'] as const;
export type DemoRole = (typeof demoRoles)[number];
export const demoEmail = (role: string) => `demo-${role}@example.test`;
const starts: Record<DemoRole, string> = { buyer: '#/home', supplier: '#/home', moderator: '#/moderation' };

/** Everything secret in the demo comes from its one key. */
export function demoSecret(purpose: string, key = process.env.DEMO_KEY ?? ''): Buffer {
  return createHmac('sha256', key).update(`proffer-demo:${purpose}`).digest();
}

/** The settings of the demo, or an error if this place is not fit for it. */
export function demoEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  if (!env.DEMO_KEY) throw new Error('DEMO_KEY is not set for this environment');
  if (env.DEMO_KEY.length < 12) throw new Error(`DEMO_KEY has ${env.DEMO_KEY.length} characters, at least 12 are needed`);
  // Signs of a real installation: a demo never stands beside real mail, SMS or an approval.
  const own: Record<string, string> = { AUTH_MAIL_DIRECTORY: join(tmpdir(), 'klick-mail'), SMS_DIRECTORY: join(tmpdir(), 'klick-sms') };
  for (const name of ['PRODUCTION_LEGAL_APPROVAL', 'AUTH_SMTP_URL', 'AUTH_MAIL_DIRECTORY', 'SMS_DIRECTORY']) if (env[name] && env[name] !== own[name]) throw new Error(`${name} must not be set in the demo`);
  const database = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;
  if (!database) throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL is required');
  const url = new URL(database);
  url.username = 'smpl_app';
  url.password = demoSecret('database', env.DEMO_KEY).toString('hex');
  const host = env.DEMO_ORIGIN || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : '');
  if (!host) throw new Error('DEMO_ORIGIN or VERCEL_PROJECT_PRODUCTION_URL is required');
  return {
    NODE_ENV: 'demo', DEMO_MODE: 'on', DATABASE_URL: url.href, APP_ORIGIN: new URL(host).origin,
    NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', OFFICIAL_RATES: 'on', OFFICIAL_PRICES: 'on', TRUST_PROXY: '1', DATABASE_CONNECT_TIMEOUT_MS: '8000',
    // TAP-167: a few connections that stay warm between pages; closed before the cloud database falls asleep after five minutes.
    DATABASE_POOL_MAX: env.DATABASE_POOL_MAX || '4', DATABASE_IDLE_TIMEOUT_MS: env.DATABASE_IDLE_TIMEOUT_MS || '240000',
    MODERATOR_MFA_KEY: demoSecret('mfa', env.DEMO_KEY).toString('hex'),
    // Requests may meet different copies of the function: they share the key of the one-time codes.
    DEMO_CODE_KEY: demoSecret('codes', env.DEMO_KEY).toString('hex'), ...own,
  };
}

// ---------- The second factor of the invented moderator ----------
export function demoFactor(userId: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', demoSecret('mfa'), nonce);
  cipher.setAAD(Buffer.from(userId));
  const sealed = Buffer.concat([cipher.update(demoSecret('totp').subarray(0, 20)), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), sealed]);
}
/** The codes the server would accept now: each works once, so a second entry within half a minute takes the next one. */
export function demoCodes(now = Date.now()): string[] {
  return [-1, 0, 1].map((shift) => {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000) + shift));
    const hash = createHmac('sha1', demoSecret('totp').subarray(0, 20)).update(counter).digest();
    return String((hash.readUInt32BE(hash[hash.length - 1] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
  });
}

// ---------- The door ----------
const cookieName = 'proffer_demo';
const languages = ['ru', 'kk', 'en'] as const;
type Language = (typeof languages)[number];
const texts: Record<Language, Record<string, string>> = {
  ru: { title: 'Klick - закрытый доступ', note: 'Сайт ещё не открыт для всех. Здесь можно работать только с вымышленными данными: не вводите настоящие имена, телефоны и компании, сервер находится за пределами Казахстана.', key: 'Ключ доступа', open: 'Открыть', wrong: 'Ключ не подошёл.', many: 'Слишком много попыток. Подождите минуту.', who: 'Готовые учётные записи', whoText: 'Вымышленные компании с заявками и предложениями. Свои компании входят обычным способом, по почте и паролю.', enter: 'Войти', gone: 'Эту учётную запись удалили. Выберите другую или войдите в свою.', own: 'Войти в свою или зарегистрироваться', buyer: 'Покупатель', buyerText: 'Заявки, сравнение предложений и открытие контактов', supplier: 'Поставщик', supplierText: 'Подходящие заявки и свои предложения', moderator: 'Модератор', moderatorText: 'Проверяет новые заявки, компании, жалобы и оплату тарифов' },
  kk: { title: 'Klick - жабық кіру', note: 'Сайт әлі барлығына ашылған жоқ. Мұнда тек ойдан шығарылған деректермен жұмыс істеуге болады: шынайы аты-жөнді, телефонды және компанияны енгізбеңіз, сервер Қазақстаннан тыс жерде.', key: 'Кіру кілті', open: 'Ашу', wrong: 'Кілт сәйкес келмеді.', many: 'Әрекет тым көп. Бір минут күтіңіз.', who: 'Дайын тіркелгілер', whoText: 'Өтінімдері мен ұсыныстары бар ойдан шығарылған компаниялар. Өз компанияңызға әдеттегідей, пошта мен құпиясөз арқылы кіресіз.', enter: 'Кіру', gone: 'Бұл тіркелгі жойылған. Басқасын таңдаңыз немесе өзіңіздікіне кіріңіз.', own: 'Өз тіркелгіме кіру немесе тіркелу', buyer: 'Сатып алушы', buyerText: 'Өтінімдер, ұсыныстарды салыстыру және байланысты ашу', supplier: 'Жеткізуші', supplierText: 'Сәйкес өтінімдер және өз ұсыныстары', moderator: 'Модератор', moderatorText: 'Жаңа өтінімдерді, компанияларды, шағымдарды және тариф төлемін тексереді' },
  en: { title: 'Klick - closed access', note: 'The site is not open to everyone yet. Only invented data may be used here: do not enter real names, phones or companies, the server is outside Kazakhstan.', key: 'Access key', open: 'Open', wrong: 'The key did not fit.', many: 'Too many attempts. Wait a minute.', who: 'Ready accounts', whoText: 'Invented companies with requests and offers. Your own company signs in as usual, with an email and a password.', enter: 'Sign in', gone: 'This account was deleted. Choose another or sign in to your own.', own: 'Sign in to my own or sign up', buyer: 'Buyer', buyerText: 'Requests, comparing offers and opening contacts', supplier: 'Supplier', supplierText: 'Suitable requests and own offers', moderator: 'Moderator', moderatorText: 'Checks new requests, companies, complaints and plan payments' },
};

// Read from the file: rfq-web.ts must not load before the settings of the demo are in place.
const logo = /<svg class="logo-img"[\s\S]*?<\/svg>/.exec(readFileSync(join(__dirname, '../../../rfq-web/index.html'), 'utf8'))?.[0] ?? '';

function demoPage(lang: Language, opened: boolean, problem?: string) {
  const t = texts[lang];
  const body = opened
    ? `${problem ? `<p class="notice notice-warn" role="alert">${t[problem]}</p>` : ''}<p>${t.whoText}</p><ul class="demo-roles">${demoRoles.map((role) => `<li class="panel"><form method="post" action="/demo/enter"><h3>${t[role]}</h3><p>${t[role + 'Text']}</p><input type="hidden" name="role" value="${role}"><button class="btn" type="submit" aria-label="${t.enter}: ${t[role]}">${t.enter}</button></form></li>`).join('')}</ul><p><a href="/app/?lang=${lang}#/login">${t.own}</a></p>`
    : `<form class="panel" method="post" action="/demo/key?lang=${lang}">${problem ? `<p class="field-error" role="alert">${t[problem]}</p>` : ''}<div class="field"><label for="key">${t.key}</label><input id="key" name="key" type="password" autocomplete="off" required></div><div class="actions"><button class="btn" type="submit">${t.open}</button></div></form>`;
  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${opened ? t.who : t.title}</title><link rel="stylesheet" href="/app/app.css"></head><body><header class="top"><div class="wrap top-row"><a class="logo" href="/" aria-label="Klick">${logo}</a></div></header><main class="wrap demo-door"><h1>${opened ? t.who : t.title}</h1><p class="demo-langs">${languages.map((l) => `<a href="/demo?lang=${l}" lang="${l}"${l === lang ? ' aria-current="page"' : ''}>${{ ru: 'Русский', kk: 'Қазақша', en: 'English' }[l]}</a>`).join(' ')}</p>${opened ? '' : `<p>${t.note}</p>`}${body}</main></body></html>`;
}

type Request = IncomingMessage & { originalUrl?: string };
async function readForm(request: IncomingMessage) {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const part of request) { size += (part as Buffer).length; if (size > 2000) throw new Error('too long'); parts.push(part as Buffer); }
  return new URLSearchParams(Buffer.concat(parts).toString());
}

export function demoGate(origin: string, enter: (role: DemoRole, device: string | undefined) => Promise<string | null>) {
  const pass = demoSecret('visitor').toString('hex');
  const secure = origin.startsWith('https:') ? '; Secure' : '';
  let failures: number[] = [];
  const known = (request: IncomingMessage) => (request.headers.cookie ?? '').split(';').some((x) => {
    const [name, value = ''] = x.trim().split('=');
    return name === cookieName && value.length === pass.length && timingSafeEqual(Buffer.from(value), Buffer.from(pass));
  });
  return async (request: Request, response: ServerResponse, next: (error?: unknown) => void) => {
    try {
      const url = new URL(request.url ?? '/', 'http://demo');
      const path = url.pathname;
      const method = request.method ?? 'GET';
      const lang = languages.find((l) => l === url.searchParams.get('lang')) ?? 'ru';
      const page = (status: number, html: string) => {
        response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
          'Content-Security-Policy': "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" }).end(html);
      };
      const go = (to: string, cookie?: string) => response.writeHead(303, { Location: to, 'Cache-Control': 'no-store', ...(cookie ? { 'Set-Cookie': cookie } : {}) }).end();
      const answer = (status: number, message: string) => response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ message, statusCode: status }));

      if (path === '/demo' && (method === 'GET' || method === 'HEAD')) return page(200, demoPage(lang, known(request)));
      if (method === 'POST' && (path === '/demo/key' || path === '/demo/enter')) {
        if (request.headers.origin !== origin) return answer(403, 'Request origin is not allowed');
        const form = await readForm(request);
        if (path === '/demo/key') {
          failures = failures.filter((at) => at > Date.now() - 60_000);
          if (failures.length >= 10) return page(429, demoPage(lang, false, 'many'));
          const given = createHmac('sha256', pass).update(form.get('key') ?? '').digest();
          const right = createHmac('sha256', pass).update(process.env.DEMO_KEY ?? '').digest();
          if (!timingSafeEqual(given, right)) { failures.push(Date.now()); return page(403, demoPage(lang, false, 'wrong')); }
          return go(`/app/?lang=${lang}`, `${cookieName}=${pass}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`);
        }
        const role = demoRoles.find((x) => x === form.get('role'));
        if (!known(request) || !role) return go('/demo');
        const session = await enter(role, request.headers['user-agent']);
        return session ? go(`/app/${starts[role]}`, session) : page(410, demoPage(lang, true, 'gone'));
      }
      // The styles and fonts of the door itself, and what the front page asks for its footer: nothing about anybody.
      const free = (method === 'GET' || method === 'HEAD') && (/^\/app\/(app\.css|chevron\.svg|fonts\/[a-z-]+\.woff2)$/.test(path) || path === '/v1/public/legal');
      if (!free && !known(request)) return method === 'GET' && !path.startsWith('/v1/') ? go('/demo') : answer(401, 'DEMO_KEY');
      return next();
    } catch (error) {
      return next(error);
    }
  };
}
