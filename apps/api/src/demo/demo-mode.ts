import { createCipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// TAP-071: a closed show of the whole site on invented data, outside Kazakhstan (Vercel). It is not production and does not
// touch PROD-HOLD: nobody can sign up, only the prepared invented people can be entered, and only by those who know DEMO_KEY.
// Used by demo/handler.ts alone; the server of the product (main.ts) has no way to switch it on.
export const demoRoles = ['buyer', 'supplier', 'distributor', 'moderator'] as const;
export type DemoRole = (typeof demoRoles)[number];
export const demoEmail = (role: string) => `demo-${role}@example.test`;
const starts: Record<DemoRole, string> = { buyer: '#/home', supplier: '#/home', distributor: '#/wholesale', moderator: '#/moderation' };

/** Everything secret in the demo comes from its one key. */
export function demoSecret(purpose: string, key = process.env.DEMO_KEY ?? ''): Buffer {
  return createHmac('sha256', key).update(`proffer-demo:${purpose}`).digest();
}

/** The settings of the demo, or an error if this place is not fit for it. */
export function demoEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  if (!env.DEMO_KEY) throw new Error('DEMO_KEY is not set for this environment');
  if (env.DEMO_KEY.length < 12) throw new Error(`DEMO_KEY has ${env.DEMO_KEY.length} characters, at least 12 are needed`);
  // Signs of a real installation: a demo never stands beside real mail, SMS or an approval.
  for (const name of ['PRODUCTION_LEGAL_APPROVAL', 'AUTH_SMTP_URL', 'AUTH_MAIL_DIRECTORY', 'SMS_DIRECTORY']) if (env[name]) throw new Error(`${name} must not be set in the demo`);
  const database = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;
  if (!database) throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL is required');
  const url = new URL(database);
  url.username = 'smpl_app';
  url.password = demoSecret('database', env.DEMO_KEY).toString('hex');
  const host = env.DEMO_ORIGIN || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : '');
  if (!host) throw new Error('DEMO_ORIGIN or VERCEL_PROJECT_PRODUCTION_URL is required');
  return {
    NODE_ENV: 'demo', DEMO_MODE: 'on', DATABASE_URL: url.href, APP_ORIGIN: new URL(host).origin, WHOLESALE_ENABLED: 'on',
    NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', TRUST_PROXY: '1', DATABASE_CONNECT_TIMEOUT_MS: '8000',
    MODERATOR_MFA_KEY: demoSecret('mfa', env.DEMO_KEY).toString('hex'),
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
  ru: { title: 'Proffer - демонстрация', note: 'Все компании, люди и заявки вымышленные. Не вводите настоящие данные: сервер находится за пределами Казахстана.', key: 'Ключ доступа', open: 'Открыть', wrong: 'Ключ не подошёл.', many: 'Слишком много попыток. Подождите минуту.', who: 'Под кем войти', enter: 'Войти',
    buyer: 'Покупатель', buyerText: 'Заявки, сравнение предложений, оптовые закупки', supplier: 'Поставщик', supplierText: 'Подходящие заявки, предложения и оптовый каталог', distributor: 'Дистрибьютор', distributorText: 'Прайс, цены для клиентов и входящие запросы', moderator: 'Модератор', moderatorText: 'Проверка заявок и жалобы', site: 'Главная страница сайта' },
  kk: { title: 'Proffer - көрсетілім', note: 'Барлық компаниялар, адамдар мен өтінімдер ойдан шығарылған. Шынайы деректерді енгізбеңіз: сервер Қазақстаннан тыс жерде.', key: 'Кіру кілті', open: 'Ашу', wrong: 'Кілт сәйкес келмеді.', many: 'Әрекет тым көп. Бір минут күтіңіз.', who: 'Кім болып кіру керек', enter: 'Кіру',
    buyer: 'Сатып алушы', buyerText: 'Өтінімдер, ұсыныстарды салыстыру, көтерме сатып алу', supplier: 'Жеткізуші', supplierText: 'Сәйкес өтінімдер, ұсыныстар және көтерме каталог', distributor: 'Дистрибьютор', distributorText: 'Прайс, клиенттерге арналған бағалар және кіріс сұраулар', moderator: 'Модератор', moderatorText: 'Өтінімдерді тексеру және шағымдар', site: 'Сайттың басты беті' },
  en: { title: 'Proffer - demonstration', note: 'All companies, people and requests are invented. Do not enter real data: the server is outside Kazakhstan.', key: 'Access key', open: 'Open', wrong: 'The key did not fit.', many: 'Too many attempts. Wait a minute.', who: 'Who to sign in as', enter: 'Sign in',
    buyer: 'Buyer', buyerText: 'Requests, comparing offers, wholesale purchases', supplier: 'Supplier', supplierText: 'Suitable requests, offers and the wholesale catalogue', distributor: 'Distributor', distributorText: 'Price list, prices for clients and incoming requests', moderator: 'Moderator', moderatorText: 'Checking requests and complaints', site: 'The front page of the site' },
};

// Read from the file: rfq-web.ts must not load before the settings of the demo are in place.
const logo = /<svg class="logo-img"[\s\S]*?<\/svg>/.exec(readFileSync(join(__dirname, '../../../rfq-web/index.html'), 'utf8'))?.[0] ?? '';

function demoPage(lang: Language, opened: boolean, problem?: string) {
  const t = texts[lang];
  const body = opened
    ? `<h2>${t.who}</h2><ul class="demo-roles">${demoRoles.map((role) => `<li class="panel"><form method="post" action="/demo/enter"><h3>${t[role]}</h3><p>${t[role + 'Text']}</p><input type="hidden" name="role" value="${role}"><button class="btn" type="submit" aria-label="${t.enter}: ${t[role]}">${t.enter}</button></form></li>`).join('')}</ul><p><a href="/">${t.site}</a></p>`
    : `<form class="panel" method="post" action="/demo/key?lang=${lang}">${problem ? `<p class="field-error" role="alert">${t[problem]}</p>` : ''}<div class="field"><label for="key">${t.key}</label><input id="key" name="key" type="password" autocomplete="off" required></div><div class="actions"><button class="btn" type="submit">${t.open}</button></div></form>`;
  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${t.title}</title><link rel="stylesheet" href="/app/app.css"></head><body><header class="top"><div class="wrap top-row"><a class="logo" href="/" aria-label="Proffer">${logo}</a></div></header><main class="wrap demo-door"><h1>${t.title}</h1><p class="demo-langs">${languages.map((l) => `<a href="/demo?lang=${l}" lang="${l}"${l === lang ? ' aria-current="page"' : ''}>${{ ru: 'Русский', kk: 'Қазақша', en: 'English' }[l]}</a>`).join(' ')}</p><p>${t.note}</p>${body}</main></body></html>`;
}

/** What could bring real people or real contacts into the demo, or break it for the next visitor. */
const closed: [string, RegExp][] = [
  ['POST', /^\/v1\/auth\/(register|confirm-email|verify-email|password-reset(\/confirm)?|codes(\/confirm)?|account\/delete)$/],
  ['POST', /^\/v1\/public\/privacy-requests$/],
  ['POST', /^\/v1\/privacy\/requests$/],
  ['POST', /^\/v1\/companies\/[^/]+\/invitations$/],
  ['POST', /^\/v1\/auth\/passkeys?(\/|$)/],
];
export const demoClosed = (method: string, path: string) => closed.some(([m, pattern]) => m === method && pattern.test(path.replace(/\/+$/, '').toLowerCase()));

type Request = IncomingMessage & { originalUrl?: string };
async function readForm(request: IncomingMessage) {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const part of request) { size += (part as Buffer).length; if (size > 2000) throw new Error('too long'); parts.push(part as Buffer); }
  return new URLSearchParams(Buffer.concat(parts).toString());
}

export function demoGate(origin: string, enter: (role: DemoRole, device: string | undefined) => Promise<string>) {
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
          return go(`/demo?lang=${lang}`, `${cookieName}=${pass}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`);
        }
        const role = demoRoles.find((x) => x === form.get('role'));
        if (!known(request) || !role) return go('/demo');
        return go(`/app/${starts[role]}`, await enter(role, request.headers['user-agent']));
      }
      // The styles and fonts of the door itself, and what the front page asks for its footer: nothing about anybody.
      const free = (method === 'GET' || method === 'HEAD') && (/^\/app\/(app\.css|chevron\.svg|fonts\/[a-z-]+\.woff2)$/.test(path) || path === '/v1/public/legal');
      if (!free && !known(request)) return method === 'GET' && !path.startsWith('/v1/') ? go('/demo') : answer(401, 'DEMO_KEY');
      if (demoClosed(method, path)) return answer(403, 'DEMO_CLOSED');
      return next();
    } catch (error) {
      return next(error);
    }
  };
}
