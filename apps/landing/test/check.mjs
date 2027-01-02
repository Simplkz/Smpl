// Checks for the landing. Run: node apps/landing/test/check.mjs
// 1. Texts in ru, kk and en. 2. The page collects nothing: no forms, only a local theme preference, public GETs. 3. Every action leads to a
// real page of /app. 4. Excluded scope. 5. The design of /app. 6. The server gateway serves the page and its files.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...name) => readFileSync(join(root, ...name), 'utf8').replace(/\r\n/g, '\n');
const pages = Object.fromEntries(['index', 'pricing', 'guides'].map((name) => [name, read(`${name}.html`)]));
const html = Object.values(pages).join('\n');
const appJs = read('app.js');
const i18nJs = read('i18n.js');
const css = read('styles.css');
const site = read('..', 'rfq-web', 'app.js');

const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };

const sandbox = { window: {} };
vm.runInNewContext(i18nJs, sandbox);
const texts = sandbox.window.TAP_I18N;

for (const key of ['faq.acompare', 'price.lead', 'guide.b11', 'guide.b20']) {
  const fallback = new RegExp('data-i18n="' + key.replace('.', '\\.') + '">([^<]*)<').exec(html)?.[1];
  check(fallback === texts.ru[key], `Russian fallback differs from the translation for ${key}`);
}

// 1. Texts
const used = new Set([
  ...[...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]),
  ...[...html.matchAll(/data-i18n-attr="([^"]+)"/g)].flatMap((m) => m[1].split(';').map((p) => p.split(':')[1])),
  ...[...appJs.matchAll(/t\('([a-z]+\.[A-Za-z0-9]+)'\)|'(board\.[A-Za-z0-9]+)'/g)].map((m) => m[1] ?? m[2]),
]);
for (const lang of ['ru', 'kk', 'en']) {
  for (const key of used) check(typeof texts[lang][key] === 'string' && texts[lang][key].trim(), `${lang}: missing text "${key}"`);
  for (const key of Object.keys(texts[lang])) check(used.has(key), `${lang}: unused text "${key}"`);
  // TAP-077: buyers pay nothing and there is no commission; only suppliers have plans.
  check((lang === 'ru' ? /Комиссии со сделок нет/ : lang === 'kk' ? /комиссия жоқ/i : /no commission on deals/i).test(texts[lang]['footer.terms'] + texts[lang]['price.lead']), `: no word about the commission`);
}
const cyrillicInEn = Object.keys(texts.en).filter((k) => /[Ѐ-ӿ]/.test(texts.en[k]));
check(cyrillicInEn.length === 0, `English texts contain Cyrillic: ${cyrillicInEn.join(', ')}`);
check(!/[–—]/.test(html + i18nJs), 'texts use a plain hyphen, not a dash (TAP-026)');
check(!/App Store|Google Play|iPhone/.test(html + i18nJs), 'the landing must not promise a mobile app (TAP-026)');
// TAP-188: one header on every page, the five links of the approved prototype.
for (const [name, source] of Object.entries(pages)) {
  const nav = /<nav id="site-nav"[\s\S]*?<\/nav>/.exec(source)?.[0] ?? '';
  check([...nav.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).join(' ') === '/app/#/requests /app/#/public /app/#/public /pricing /guides', `${name}.html: the header leads to buyers, suppliers, requests, pricing and guides`);
}
check(/data-lang="en"/.test(html), 'no English language button');
check(/class="lang-toggle" aria-expanded="false" aria-controls="lang-list"/.test(html) && /id="lang-list" class="lang-list" hidden/.test(html),
  'language choice must be a pop-up: a toggle button and a list hidden by default');

// 2. The pages collect nothing; only the appearance preference is kept (TAP-197): no fields at all since TAP-188
check(!/<(form|select|input|textarea)\b/i.test(html), 'the landing has no forms and no fields, people work in /app');
check(!existsSync(join(root, 'live')) && !existsSync(join(root, 'build.mjs')), 'the pilot intake build is retired');
check(!/\sstyle="/.test(html), "inline style attributes are blocked by the page CSP (style-src 'self')");
for (const [name, source] of [['app.js', appJs], ['i18n.js', i18nJs]]) {
  for (const pattern of [/XMLHttpRequest/, /sendBeacon/, /sessionStorage/, /document\.cookie/, /WebSocket/, /EventSource/, /indexedDB/, /\bmethod:/]) {
    check(!pattern.test(source), `${name}: forbidden ${pattern}`);
  }
}
// It reads only what is public: the operator of the footer and, for three cards on the front page, the list a guest sees (TAP-188). The mark
// "from=home" only adds one to the number of visits of the day (TAP-192).
check([...(appJs + i18nJs).matchAll(/\bfetch\s*\(/g)].length === 2 && /fetch\('\/v1\/public\/legal', \{ credentials: 'omit' \}\)/.test(appJs)
  && /\['\/v1\/public\/requests\?from=home', '\/v1\/rfq\/categories', '\/v1\/cities'\]\.map\(function \(path\) \{\n\s*return fetch\(path\)\.then/.test(appJs) && [...appJs.matchAll(/'\/v1\//g)].length === 4,
  'app.js: only GET requests for what is public');
check(/r\.title \|\| named\(/.test(appJs) && !/innerHTML|insertAdjacentHTML/.test(appJs), 'app.js: the cards show what the server gives a guest, as text');
check(/default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'/.test(html),
  'index.html: strict CSP expected');
check(!/(src|href)="(https?:)?\/\//i.test(html), 'index.html: no external scripts, styles or links');
check(/name="robots" content="noindex, nofollow"/.test(html), 'index.html: not indexed until the founder opens the site');

// 3. Links to the working site: the address without scripts, and a route that /app really has
const links = [...html.matchAll(/<a\b[^>]*\bdata-app="([^"]+)"[^>]*>/g)];
check(links.length >= 8, 'index.html: links to /app not found');
for (const [tag, path] of links) {
  check(tag.includes(`href="/app/#/${path}"`), `link ${path}: href must work without scripts`);
  const [first, second] = path.split('?')[0].split('/');
  check(site.includes(second ? `/^\\/${first}\\/(` : `/^\\/${first}$/`), `link ${path}: /app has no such page`);
}
const count = (path) => links.filter(([, p]) => p.split('?')[0] === path).length;
for (const [name, source] of Object.entries(pages)) {
  check([...source.matchAll(/<h1\b/g)].length === 1, `${name}.html: one main heading`);
}
check(!/consumer|розничн|b2c|wholesale|дистрибьют|оптов|көтерме/i.test(html + i18nJs + appJs), 'price requests only: no platform for distributors, no retail (TAP-074)');
// TAP-107: two ways in, the second one only where the server has it; the example is called an example and its figures are right.
check([...pages.index.matchAll(/<article class="feature"/g)].length === 2 && /<article class="feature" data-research>/.test(pages.index) && /<section[^>]* data-research>/.test(pages.pricing) && /legal\.research === false/.test(appJs), 'two ways in: prepare a purchase and receive offers');
{
  // TAP-188: the window of the product is marked as an example with invented data; the choice is the lowest sum, the difference is right, the button counts it again.
  const desk = /<div class="hero-window" data-desk>([\s\S]*?)<\/section>/.exec(pages.index)?.[1] ?? '', num = (x) => Number(x.replace(/\D/g, ''));
  const rows = [...desk.matchAll(/<li class="mini-line( is-best)?" data-sum="(\d+)" data-days="(\d+)">([\s\S]*?)<\/li>/g)].map(([, best, sum, days, text]) => ({ best: Boolean(best), sum: Number(sum), days: Number(days), text }));
  const sums = rows.map((r) => r.sum).sort((a, b) => a - b);
  check(/desk\.example/.test(desk) && /выдуманы/.test(texts.ru['desk.about']) && /ойдан/.test(texts.kk['desk.about']) && /invented/.test(texts.en['desk.about']) && rows.length === 2
    && rows.every((r) => num(/mini-sum">([^<]*)</.exec(r.text)[1]) === r.sum && new RegExp('desk\\.d' + r.days + '"').test(r.text)), 'the example must be marked, its lines show what it counts from');
  check(rows.filter((r) => r.best).length === 1 && rows.find((r) => r.best).sum === sums[0] && num(/data-desk-sum>([^<]*)</.exec(desk)?.[1] ?? '') === sums[0], 'the example recommends the lowest total');
  for (const lang of ['ru', 'kk', 'en']) for (const key of ['desk.why', 'desk.whyDays']) check(new RegExp(`(^|\\D)${String(sums[1] - sums[0]).replace(/(\d)(?=(\d{3})+$)/, '$1[ ,]')} ₸`).test(texts[lang][key]), `${lang}: ${key} names the difference`);
  check(/<button type="button" class="btn" data-desk-turn hidden>/.test(desk), 'the button of the example works only with scripts');
}
for (const [name, source] of Object.entries(pages)) {
  check(/<meta name="description"[^>]* content="[^"]{40,}"/.test(source) && /property="og:title"/.test(source) && /property="og:description"/.test(source) && new RegExp(`rel="canonical" href="${name === 'index' ? '/' : '/' + name}"`).test(source), `${name}.html: description, the card of a link and its own address (TAP-185)`);
}
check([...pages.index.matchAll(/data-i18n="way\.t(\d)"/g)].map((m) => m[1]).join('') === '12345', 'the five steps of a purchase in their order');
{
  // Every guide has its card and its sheet; the sheet opens by its address, so links from /app go on working.
  const cards = [...pages.guides.matchAll(/href="#(g\d)" data-guide/g)].map((m) => m[1]), sheets = [...pages.guides.matchAll(/<dialog id="(g\d)" class="drawer"/g)].map((m) => m[1]);
  check(cards.length === 6 && cards.join() === sheets.join() && /#g/.test(site) && /hashchange', openSheet/.test(appJs), 'guides.html: a card and a sheet for every guide');
}
check(!/бета-тест|class="map|data-by=/i.test(html + i18nJs), 'no map, no beta line and no sorting example on the front page (TAP-093)');
for (const [name, source] of Object.entries(pages)) check(/<a class="logo"[^>]*aria-label="Klick">\s*<svg class="logo-mark" viewBox="0 0 31 31"[\s\S]*?<rect width="31"[^>]*fill="#dff532"[\s\S]*?<\/svg><span aria-hidden="true">klick<i>\.<\/i><\/span><\/a>/.test(source), `${name}.html: the logo is the mark, the word and the period (TAP-188)`);
check(count('signup') >= 2 && count('requests') >= 1 && count('requests/new') >= 2 && count('login') >= 1 && count('public') >= 1 && count('privacy-request') >= 1, 'index.html: sign-up, sign-in, open requests and complaints must be linked');
// TAP-080: every plan can be chosen and has its description; the choice opens the plan page of /app.
for (const plan of ['free', 'month', 'year']) check(links.filter(([, p]) => p === `plan?period=${plan}`).length === 1, `plan ${plan}: one link to choose it`);
check([...pages.pricing.matchAll(/data-i18n="price\.more"/g)].length === 3, 'each plan has its description');
// TAP-153: what a buyer might pay for the preparation is a guess, so no figure of it is on the site.
check(!/29 ?900|49 ?900/.test(html + i18nJs), 'no price for the preparation of a purchase');
check(/get\('lang'\)/.test(site), '/app must accept the language chosen on the landing');
check(/data-hold hidden/.test(html) && /data-operator hidden/.test(html) && /data-docs hidden/.test(html), 'index.html: hold note and operator details are hidden until the server answers');

// 4. Excluded scope must not appear (section 26)
// The plans of suppliers are in scope since TAP-077; paying on the site, a cart and orders are not.
const excluded = /(оплат(ить|а онлайн)|корзин|checkout|cart\b)/i;
check(!excluded.test(html), 'index.html: excluded scope wording found');

// 5. Design v10 (TAP-090): its own palette with enough contrast, flat colour, no motion, fonts from this folder with their licence
const own = Object.fromEntries([...css.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1].slice(2), m[2]]));
const light = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [light(own[a] ?? '#808080'), light(own[b] ?? '#808080')].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
for (const [a, b, least] of [['ink', 'bg', 7], ['ink-2', 'bg', 4.5], ['ink-2', 'surface-3', 4.5], ['ink-2', 'fill', 4.5], ['muted', 'bg', 4.5], ['muted', 'surface-3', 4.5], ['brand', 'brand-soft', 4.5],
  ['on-fill', 'fill', 4.5], ['on-fill', 'fill-hover', 4.5], ['on-dark', 'dark', 4.5], ['on-dark-muted', 'dark', 4.5], ['warn-ink', 'warn-bg', 4.5], ['control', 'bg', 3], ['control', 'surface-3', 3]]) {
  check(contrast(a, b) >= least, `styles.css: ${a} on ${b} is ${contrast(a, b).toFixed(2)}, needs ${least}`);
}
const usedColours = [...css.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]);
check(usedColours.every((name) => css.includes(`${name}:`)), `styles.css: undefined ${usedColours.filter((name) => !css.includes(`${name}:`)).join(', ')}`);
check(Math.max(...[...css.replace(/@font-face[^}]*\}/g, '').matchAll(/font-weight:\s*(\d+)/g)].map((m) => Number(m[1]))) <= 900, 'styles.css: the weights of Inter');
// TAP-091: the landing and /app keep one palette.
const appCss = readFileSync(join(root, '..', 'rfq-web', 'app.css'), 'utf8');
const theirs = Object.fromEntries([...appCss.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6}|\d+px)/g)].map((m) => [m[1], m[2]]));
const shared = [...css.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6}|\d+px)/g)].filter((m) => theirs[m[1]]);
check(shared.length > 20, `styles.css: ${shared.length} colours shared with /app`);
for (const [, name, value] of shared) check(theirs[name] === value, `styles.css: ${name} is ${value}, /app has ${theirs[name]}`);
// TAP-188: nothing moves on these pages.
const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
check(!/gradient|animation|transition|@keyframes|backdrop-filter|scroll-behavior/.test(rules), 'styles.css: flat colour only, nothing moves');
check((appJs.match(/localStorage\./g) || []).length === 2 && /localStorage\.getItem\('klick-theme'\)/.test(appJs) && /localStorage\.setItem\('klick-theme', theme\)/.test(appJs) && !/localStorage/.test(i18nJs), 'only the non-identifying theme preference is stored');
check(/data-theme-toggle/.test(html) && /html\[data-theme="dark"\]/.test(css), 'light and dark modes (TAP-197)');
for (const [name, source] of Object.entries(pages)) {
  check((source.match(/class="logo-mark"/g) || []).length === 2 && !source.includes('santa-hat'), name + ': standard Klick logo in header and footer');
}
for (const [a,b,least] of [['night-ink','night-bg',7],['night-ink','night-surface',4.5],['night-muted','night-surface',4.5],['night-link','night-brand-soft',4.5],['night-link','night-bg',4.5],['night-ok','night-ok-bg',4.5],['night-err','night-err-bg',4.5],['night-warn-ink','night-warn-bg',4.5],['night-control','night-surface',3],['night-focus','night-surface',3]]) {
  check(contrast(a,b) >= least, `dark: ${a} on ${b} is ${contrast(a,b).toFixed(2)}, needs ${least}`);
}
const fontFiles = [...rules.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]);
check(fontFiles.length === 3 && fontFiles.every((f) => /^fonts\/inter-[a-z-]+\.woff2$/.test(f) && existsSync(join(root, f))), 'styles.css: Inter must come from fonts/');
check(readdirSync(join(root, 'fonts')).includes('inter-OFL.txt'), 'fonts: the Inter licence is missing');

// 6. The server: the gateway gives out the page and exactly the files it needs
const caddy = read('..', '..', 'infra', 'klick', 'Caddyfile');
const paths = /@landing path ([^\n]+)/.exec(caddy)?.[1].trim().split(/\s+/) ?? [];
const needed = [...html.matchAll(/(?:src|href)="(\/[a-z0-9-]+\.(?:js|css|svg))"/g)].map((m) => m[1]).filter((x, i, list) => list.indexOf(x) === i);
check(needed.length === 4 && JSON.stringify([...needed, '/', '/guides', '/pricing', '/fonts/*'].sort()) === JSON.stringify([...paths].sort()),
  `infra/klick/Caddyfile: @landing must list ${[...needed, '/', '/guides', '/pricing', '/fonts/*'].join(' ')}`);
check(/rewrite \/guides \/guides\.html/.test(caddy) && /rewrite \/pricing \/pricing\.html/.test(caddy) && !/\/(rfq|wholesale)\b/.test(caddy.replace(/\/v1\/\S+/g, '')), 'infra/klick/Caddyfile: only the front page, pricing and the guides are served');
check(/handle @internal \{\s*respond 404\s*\}/.test(caddy), 'infra/klick/Caddyfile: /health must be closed in its own handle, a bare respond runs after the other handles');
check(/\.\.\/\.\.\/apps\/landing:\/srv\/landing:ro/.test(read('..', '..', 'infra', 'klick', 'compose.yaml')), 'infra/klick/compose.yaml: the landing is not mounted');

if (failures.length) {
  console.error(`Landing checks failed (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`Landing checks passed: ${used.size} text keys in ru, kk and en, ${links.length} links to /app, no forms; only the local theme preference.`);
