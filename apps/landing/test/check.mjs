// Checks for the landing. Run: node apps/landing/test/check.mjs
// 1. Texts in ru, kk and en. 2. The page collects nothing: no forms, no storage, one GET. 3. Every action leads to a
// real page of /app. 4. Excluded scope. 5. The design of /app. 6. The server gateway serves the page and its files.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...name) => readFileSync(join(root, ...name), 'utf8');
const html = read('index.html');
const appJs = read('app.js');
const i18nJs = read('i18n.js');
const css = read('styles.css');
const site = read('..', 'rfq-web', 'app.js');

const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };

const sandbox = { window: {} };
vm.runInNewContext(i18nJs, sandbox);
const texts = sandbox.window.TAP_I18N;

// 1. Texts
const used = new Set([
  ...[...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]),
  ...[...html.matchAll(/data-i18n-attr="([^"]+)"/g)].flatMap((m) => m[1].split(';').map((p) => p.split(':')[1])),
  ...[...appJs.matchAll(/t\('([a-z]+\.[A-Za-z0-9]+)'\)/g)].map((m) => m[1]),
]);
for (const lang of ['ru', 'kk', 'en']) {
  for (const key of used) check(typeof texts[lang][key] === 'string' && texts[lang][key].trim(), `${lang}: missing text "${key}"`);
  for (const key of Object.keys(texts[lang])) check(used.has(key), `${lang}: unused text "${key}"`);
  for (const key of ['paths.b1', 'footer.free', 'hero.eyebrow']) {
    check((lang === 'en' ? /beta/i : /бета/i).test(texts[lang][key]), `${lang} ${key}: must say the terms hold during the beta`);
  }
}
const cyrillicInEn = Object.keys(texts.en).filter((k) => /[Ѐ-ӿ]/.test(texts.en[k]));
check(cyrillicInEn.length === 0, `English texts contain Cyrillic: ${cyrillicInEn.join(', ')}`);
check(!/[–—]/.test(html + i18nJs), 'texts use a plain hyphen, not a dash (TAP-026)');
check(!/App Store|Google Play|iPhone/.test(html + i18nJs), 'the landing must not promise a mobile app (TAP-026)');
check(/data-lang="en"/.test(html), 'no English language button');
check(/class="lang-toggle" aria-expanded="false" aria-controls="lang-list"/.test(html) && /id="lang-list" class="lang-list" hidden/.test(html),
  'language choice must be a pop-up: a toggle button and a list hidden by default');

// 2. The page collects and keeps nothing (TAP-053)
check(!/<(form|input|select|textarea)\b/i.test(html), 'index.html: the landing has no forms, people sign up in /app');
check(!existsSync(join(root, 'live')) && !existsSync(join(root, 'build.mjs')), 'the pilot intake build is retired');
check(!/\sstyle="/.test(html), "inline style attributes are blocked by the page CSP (style-src 'self')");
for (const [name, source] of [['app.js', appJs], ['i18n.js', i18nJs]]) {
  for (const pattern of [/XMLHttpRequest/, /sendBeacon/, /localStorage/, /sessionStorage/, /document\.cookie/, /WebSocket/, /EventSource/, /indexedDB/, /\bmethod:/]) {
    check(!pattern.test(source), `${name}: forbidden ${pattern}`);
  }
}
check([...(appJs + i18nJs).matchAll(/\bfetch\s*\(/g)].length === 1 && /fetch\('\/v1\/public\/legal', \{ credentials: 'omit' \}\)/.test(appJs),
  'app.js: one request only, GET /v1/public/legal without cookies');
check(/default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'/.test(html),
  'index.html: strict CSP expected');
check(!/(src|href)="(https?:)?\/\//i.test(html), 'index.html: no external scripts, styles or links');
check(/name="robots" content="noindex, nofollow"/.test(html), 'index.html: not indexed until the founder opens the site');

// 3. Links to the working site: the address without scripts, and a route that /app really has
const links = [...html.matchAll(/<a\b[^>]*\bdata-app="([^"]+)"[^>]*>/g)];
check(links.length >= 8, 'index.html: links to /app not found');
for (const [tag, path] of links) {
  check(tag.includes(`href="/app/#/${path}"`), `link ${path}: href must work without scripts`);
  const [first, second] = path.split('/');
  check(site.includes(second ? `/^\\/${first}\\/(` : `/^\\/${first}$/`), `link ${path}: /app has no such page`);
}
const count = (path) => links.filter(([, p]) => p === path).length;
check(count('signup') >= 5 && count('login') >= 1 && count('public') >= 1 && count('privacy-request') >= 1, 'index.html: sign-up, sign-in, open requests and complaints must be linked');
check(/get\('lang'\)/.test(site), '/app must accept the language chosen on the landing');
check(/data-hold hidden/.test(html) && /data-operator hidden/.test(html) && /data-docs hidden/.test(html), 'index.html: hold note and operator details are hidden until the server answers');

// 4. Excluded scope must not appear (section 26)
const excluded = /(оплат(ить|а онлайн)|подписк[аи] на тариф|корзин|тариф[ыа]?\b|subscription|checkout|cart\b)/i;
check(!excluded.test(html), 'index.html: excluded scope wording found');

// 5. Design v7 "Soft" (TAP-052): the palette of /app, flat colour, no motion, fonts from this folder with their licence
const tokens = (source) => Object.fromEntries([...source.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6}|\d+px)/g)].map((m) => [m[1], m[2]]));
const own = tokens(css);
const app = tokens(read('..', 'rfq-web', 'app.css'));
check(Object.keys(own).length > 20, 'styles.css: palette not found');
for (const [name, value] of Object.entries(own)) check(app[name] === value, `styles.css: ${name} is ${value}, /app has ${app[name]}`);
const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
check(!/gradient|animation|transition|@keyframes|backdrop-filter|scroll-behavior/.test(rules), 'styles.css: flat colour only, nothing moves');
check(!/data-theme|tap-theme/.test(html + css + appJs), 'one light theme (TAP-040)');
const fontFiles = [...rules.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]);
check(fontFiles.length === 3 && fontFiles.every((f) => /^fonts\/inter-[a-z-]+\.woff2$/.test(f) && existsSync(join(root, f))), 'styles.css: Inter must come from fonts/');
check(readdirSync(join(root, 'fonts')).includes('inter-OFL.txt'), 'fonts: the Inter licence is missing');

// 6. The server: the gateway gives out the page and exactly the files it needs
const caddy = read('..', '..', 'infra', 'offerme', 'Caddyfile');
const paths = /@landing path ([^\n]+)/.exec(caddy)?.[1].trim().split(/\s+/) ?? [];
const needed = [...html.matchAll(/(?:src|href)="([a-z0-9-]+\.(?:js|css|svg))"/g)].map((m) => '/' + m[1]);
check(needed.length === 4 && JSON.stringify([...needed, '/', '/fonts/*'].sort()) === JSON.stringify([...paths].sort()),
  `infra/offerme/Caddyfile: @landing must list ${[...needed, '/', '/fonts/*'].join(' ')}`);
check(/handle @internal \{\s*respond 404\s*\}/.test(caddy), 'infra/offerme/Caddyfile: /health must be closed in its own handle, a bare respond runs after the other handles');
check(/\.\.\/\.\.\/apps\/landing:\/srv\/landing:ro/.test(read('..', '..', 'infra', 'offerme', 'compose.yaml')), 'infra/offerme/compose.yaml: the landing is not mounted');

if (failures.length) {
  console.error(`Landing checks failed (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`Landing checks passed: ${used.size} text keys in ru, kk and en, ${links.length} links to /app, no forms and no storage.`);
