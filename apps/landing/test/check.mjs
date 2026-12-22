// Checks for the landing. Run: node apps/landing/test/check.mjs
// 1. Every text key used in the page exists in ru and kk, and both languages have the same keys.
// 2. Nothing in the demo page can send or store data before GATE 0.
// 4–5. Only the live build (build.mjs, after GATE 0) sends, through live/intake.js, to the same-origin pilot API.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(join(root, name), 'utf8');
const html = read('index.html');
const appJs = read('app.js');
const i18nJs = read('i18n.js');
const css = read('styles.css');

const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };

const sandbox = { window: {} };
vm.runInNewContext(i18nJs, sandbox);
const { ru, kk } = sandbox.window.TAP_I18N;

// 1. Texts
const used = new Set([
  ...[...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]),
  ...[...html.matchAll(/data-i18n-attr="([^"]+)"/g)].flatMap((m) => m[1].split(';').map((p) => p.split(':')[1])),
  ...[...appJs.matchAll(/t\('([a-z]+\.[A-Za-z0-9]+)'\)/g)].map((m) => m[1]),
]);
for (const key of used) {
  check(typeof ru[key] === 'string' && ru[key].trim(), `ru: missing text "${key}"`);
  check(typeof kk[key] === 'string' && kk[key].trim(), `kk: missing text "${key}"`);
}
const ruKeys = Object.keys(ru).sort();
const kkKeys = Object.keys(kk).sort();
check(JSON.stringify(ruKeys) === JSON.stringify(kkKeys),
  `ru and kk keys differ: ${ruKeys.filter((k) => !kk[k]).concat(kkKeys.filter((k) => !ru[k])).join(', ')}`);
for (const prefix of ['cat.', 'unit.', 'stock.']) {
  const values = [...html.matchAll(new RegExp(`data-i18n="${prefix.replace('.', '\\.')}([^"]+)"`, 'g'))].map((m) => m[1]);
  check(values.length > 0, `no ${prefix} options found`);
}
const en = sandbox.window.TAP_I18N.en ?? {};
const enKeys = Object.keys(en).sort();
check(JSON.stringify(ruKeys) === JSON.stringify(enKeys),
  `ru and en keys differ: ${ruKeys.filter((k) => !en[k]).concat(enKeys.filter((k) => !ru[k])).join(', ')}`);
const cyrillicInEn = enKeys.filter((k) => /[Ѐ-ӿ]/.test(en[k]));
check(cyrillicInEn.length === 0, `English texts contain Cyrillic: ${cyrillicInEn.join(', ')}`);
check(/data-lang="en"/.test(html), 'no English language button');
check(/class="lang-toggle" aria-expanded="false" aria-controls="lang-list"/.test(html) && /id="lang-list" class="lang-list" hidden/.test(html),
  'language choice must be a pop-up: a toggle button and a list hidden by default');
// The start is the web site (TAP-026): no promise of a mobile app. Beta terms stay in all languages.
check(!/promo|App Store|Google Play|iPhone/.test(html + i18nJs), 'the landing must not promise a mobile app');
for (const lang of ['ru', 'kk', 'en']) {
  const words = { ru: /бета/i, kk: /бета/i, en: /beta/i }[lang];
  for (const key of ['paths.b1', 'footer.free', 'hero.eyebrow']) {
    check(words.test(sandbox.window.TAP_I18N[lang][key]), `${lang} ${key}: must say the terms hold during the beta`);
  }
}
check(!/[–—]/.test(html + i18nJs), 'texts use a plain hyphen, not a dash (TAP-026)');
check(!/\sstyle="/.test(html), 'inline style attributes are blocked by the page CSP (style-src \'self\')');
for (const lang of ['ru', 'kk', 'en']) {
  for (const kind of ['buyer', 'supplier']) {
    try {
      const ex = JSON.parse(sandbox.window.TAP_I18N[lang][`example.${kind}`]);
      check(!/@(?!example\.com)/.test(ex.phone ?? ''), `${lang} example.${kind}: contact must use example.com`);
    } catch (error) {
      failures.push(`${lang} example.${kind} is not valid JSON: ${error.message}`);
    }
  }
}

// 2. No way to send or store data
const forbidden = [/\bfetch\s*\(/, /XMLHttpRequest/, /sendBeacon/, /localStorage/, /sessionStorage/,
  /document\.cookie/, /WebSocket/, /EventSource/, /indexedDB/, /\.submit\s*\(/];
check(!/theme\.js|data-theme|tap-theme/.test(html + css + appJs), 'one light theme, nothing is kept in the browser (TAP-040)');
for (const [name, source] of [['app.js', appJs], ['i18n.js', i18nJs]]) {
  for (const pattern of forbidden) check(!pattern.test(source), `${name}: forbidden ${pattern}`);
}
check(!/<form[^>]*\baction=/i.test(html), 'index.html: forms must not have action');
check(!/<form[^>]*\bmethod=/i.test(html), 'index.html: forms must not have method');
check(/form-action 'none'/.test(html), "index.html: CSP must contain form-action 'none'");
check(/connect-src 'none'/.test(html), "index.html: CSP must contain connect-src 'none'");
check(!/(src|href)="(https?:)?\/\//i.test(html), 'index.html: no external scripts, styles or links');
check(/name="robots" content="noindex, nofollow"/.test(html), 'index.html: demo must not be indexed');
check(/demo-banner/.test(html), 'index.html: demo banner is required');

// 3. Excluded scope must not appear (section 26)
const excluded = /(оплат(ить|а онлайн)|подписк[аи] на тариф|корзин|тариф[ыа]?\b|subscription|checkout|cart\b)/i;
check(!excluded.test(html.replace(/без подписки и комиссии/g, '')), 'index.html: excluded scope wording found');

// 3a. Design v7 "Soft" (TAP-052): the palette of /app, flat colour, no motion, fonts from this folder with their licence.
const tokens = (source) => Object.fromEntries([...source.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6}|\d+px)/g)].map((m) => [m[1], m[2]]));
const own = tokens(css);
const app = tokens(readFileSync(join(root, '..', 'rfq-web', 'app.css'), 'utf8'));
check(Object.keys(own).length > 25, 'styles.css: palette not found');
for (const [name, value] of Object.entries(own)) check(app[name] === value, `styles.css: ${name} is ${value}, /app has ${app[name]}`);
const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
check(!/gradient|animation|transition|@keyframes|backdrop-filter|scroll-behavior/.test(rules), 'styles.css: flat colour only, nothing moves');
const fontFiles = [...rules.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]);
check(fontFiles.length === 3 && fontFiles.every((f) => /^fonts\/inter-[a-z-]+\.woff2$/.test(f) && existsSync(join(root, f))), 'styles.css: Inter must come from fonts/');
check(existsSync(join(root, 'fonts', 'inter-OFL.txt')), 'fonts: the Inter licence is missing');

// 4. Live intake (B1): only intake.js may send, and only to the same-origin pilot API.
const intakeJs = read('live/intake.js');
const fetchCalls = [...intakeJs.matchAll(/\bfetch\s*\(/g)].length;
const pilotCalls = [...intakeJs.matchAll(/\bfetch\s*\(\s*'(\/v1\/pilot\/(?:consents|leads))'/g)].length;
check(fetchCalls === 2 && pilotCalls === 2, 'live/intake.js: fetch only /v1/pilot/consents and /v1/pilot/leads');
for (const pattern of forbidden.filter((p) => !String(p).includes('fetch'))) {
  check(!pattern.test(intakeJs), `live/intake.js: forbidden ${pattern}`);
}
check(/credentials: 'omit'/.test(intakeJs), "live/intake.js: requests must not carry cookies (credentials: 'omit')");
check(/data-live[^>]*hidden|hidden[^>]*data-live/.test(html), 'index.html: live blocks must be hidden in the demo');
for (const name of ['b-website', 's-website']) {
  check(new RegExp(`id="${name}" name="website"[^>]*tabindex="-1"`).test(html), `index.html: honeypot ${name} missing`);
}

// 5. The live build: run it on synthetic fixtures, then drive the built intake.js with a fake API.
const fixtures = join(root, 'test', 'fixtures');
const out = mkdtempSync(join(tmpdir(), 'tap-landing-'));
try {
  const build = spawnSync(process.execPath, [join(root, 'build.mjs'), join(fixtures, 'live.json'), out], { encoding: 'utf8' });
  check(build.status === 0, 'live build failed: ' + build.stderr);
  if (build.status === 0) {
    const liveHtml = readFileSync(join(out, 'index.html'), 'utf8');
    check(/connect-src 'self'/.test(liveHtml) && !/connect-src 'none'/.test(liveHtml), "live index.html: connect-src 'self' only");
    check(/form-action 'none'/.test(liveHtml), "live index.html: form-action 'none' stays");
    check(/name="robots" content="noindex, nofollow"/.test(liveHtml), 'live index.html: stays out of search engines');
    check(/src="i18n\.js"><\/script>\s*<script src="intake\.js"><\/script>\s*<script src="app\.js">/.test(liveHtml),
      'live index.html: intake.js must load between i18n.js and app.js');
    check(existsSync(join(out, 'pilot-rules-ru.txt')), 'live build: pilot rules not copied');
    for (const f of [...fontFiles, 'fonts/inter-OFL.txt', 'logo.svg', 'styles.css']) check(existsSync(join(out, f)), `live build: ${f} not copied`);
    const consentText = readFileSync(join(fixtures, 'consent-buyer-ru.txt'), 'utf8').replace(/\r\n/g, '\n').trim();
    const digest = createHash('sha256').update(consentText).digest('hex');
    check(build.stdout.includes(`buyer ru test-buyer-ru-1 sha256 ${digest}`),
      'live build: printed hash must match `npm run pilot -- register-consent`');
    check(/buyer:kk, buyer:en, supplier:kk, supplier:en/.test(build.stdout), 'live build: must warn about forms without an approved text');

    const builtIntake = readFileSync(join(out, 'intake.js'), 'utf8');
    check(!builtIntake.includes('/*TAP_INTAKE_CONFIG*/'), 'live intake.js: config placeholder left');
    const calls = [];
    let server = { versions: { 'buyer:ru': 'test-buyer-ru-1' } };
    let reply = { status: 202, body: { status: 'received' } };
    const fakeFetch = async (url, init = {}) => {
      calls.push({ url, init });
      if (url === '/v1/pilot/consents') return { ok: true, status: 200, json: async () => server };
      if (reply === 'offline') throw new TypeError('network');
      return { ok: reply.status < 300, status: reply.status, json: async () => reply.body };
    };
    const load = () => {
      const sandbox = { window: {}, fetch: fakeFetch, Promise, JSON, Object };
      vm.runInNewContext(builtIntake, sandbox);
      return sandbox.window.TAP_INTAKE;
    };
    let intake = load();
    const form = { kind: 'buyer', lang: 'ru', company: 'ТОО «Тест»', elapsedMs: 5000 };
    const sent = await intake.send(form);
    check(sent.status === 'ok', 'live intake: 202 must be ok, got ' + JSON.stringify(sent));
    const post = calls.find((c) => c.url === '/v1/pilot/leads');
    check(post && post.init.method === 'POST' && post.init.credentials === 'omit', 'live intake: POST without cookies');
    check(post && JSON.parse(post.init.body).consentVersion === 'test-buyer-ru-1', 'live intake: consent version must be sent');
    check(!('consentVersion' in form), 'live intake: the caller form object must not be changed');
    check(intake.consents.buyer.ru.text.startsWith('ТЕСТ.'), 'live intake: consent text must be embedded');
    check(intake.rules.kk === 'pilot-rules-ru.txt', 'live intake: Kazakh rules fall back to Russian');
    check((await intake.send({ ...form, lang: 'kk' })).status === 'noConsent', 'live intake: no text in kk → locked');
    for (const [status, body, expected] of [[400, { field: 'need' }, 'field'], [400, { field: 'consent' }, 'consent'],
      [429, {}, 'limit'], [503, {}, 'closed'], [500, {}, 'network']]) {
      reply = { status, body };
      const result = await intake.send(form);
      check(result.status === expected, `live intake: HTTP ${status} must be ${expected}, got ${result.status}`);
    }
    reply = 'offline';
    check((await intake.send(form)).status === 'network', 'live intake: offline must be network');
    server = { versions: { 'buyer:ru': 'test-buyer-ru-2' } };
    calls.length = 0;
    intake = load();
    check((await intake.send(form)).status === 'consent', 'live intake: newer text on the server → ask to reload');
    server = { versions: {} };
    intake = load();
    check((await intake.send(form)).status === 'closed', 'live intake: no text on the server → closed');
    check(!calls.some((c) => c.url === '/v1/pilot/leads'), 'live intake: nothing is posted while texts differ');
  }

  const bad = join(out, 'bad.json');
  writeFileSync(bad, JSON.stringify({ ...JSON.parse(read('test/fixtures/live.json')),
    consents: { buyer: { ru: { version: 'Bad Version', file: join(fixtures, 'consent-buyer-ru.txt') } } } }));
  check(spawnSync(process.execPath, [join(root, 'build.mjs'), bad, join(out, 'x')]).status === 1,
    'live build: an invalid consent version must be refused');
  check(spawnSync(process.execPath, [join(root, 'build.mjs'), join(fixtures, 'live.json'), root]).status === 1,
    'live build: writing into the sources must be refused');
} finally {
  rmSync(out, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`Landing checks failed (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`Landing checks passed: ${used.size} text keys in ru, kk and en, no data sending or storage in the demo, live build and intake.`);
