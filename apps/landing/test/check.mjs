// Checks for the landing. Run: node apps/landing/test/check.mjs
// 1. Texts in ru, kk and en. 2. The page collects nothing: no forms, no storage, one GET. 3. Every action leads to a
// real page of /app. 4. Excluded scope. 5. The design of /app. 6. The server gateway serves the page and its files.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...name) => readFileSync(join(root, ...name), 'utf8').replace(/\r\n/g, '\n');
const pages = Object.fromEntries(['index', 'guides'].map((name) => [name, read(`${name}.html`)]));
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

for (const key of ['faq.acompare', 'price.card', 'guide.b11', 'guide.b20']) {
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
for (const [name, source] of Object.entries(pages)) check(/<nav id="site-nav"[\s\S]*?<a href="\/#sections" data-page data-i18n="nav\.catalog">[\s\S]*?<\/nav>/.test(source) && /id="sections"/.test(pages.index), `${name}.html: the header leads to the catalogue of the front page (TAP-094)`);
check(/data-lang="en"/.test(html), 'no English language button');
check(/class="lang-toggle" aria-expanded="false" aria-controls="lang-list"/.test(html) && /id="lang-list" class="lang-list" hidden/.test(html),
  'language choice must be a pop-up: a toggle button and a list hidden by default');

// 2. The page collects and keeps nothing (TAP-053)
check(!/<(form|select)\b/i.test(html), 'the landing has no forms, people sign up in /app');
// TAP-128: the one text area is the list of goods; it goes to /app after "#", like the words of the search.
check([...html.matchAll(/<textarea\b[^>]*>/gi)].length === 1 && /<textarea id="list"(?![^>]*\bname=)/.test(pages.index) && /#\/requests\/new\?list=' \+ encodeURIComponent/.test(appJs) && /requests\/new\?list=/.test(site), 'the list must open /app after "#"');
// The one field is the search (TAP-072): its words leave only in the address of /app after "#", which browsers do not send to a server.
for (const [name, source] of Object.entries(pages)) {
  check([...source.matchAll(/<input\b[^>]*>/gi)].map((m) => /type="search" id="find"/.test(m[0])).join() === (name === 'index' ? 'true' : ''), `${name}.html: only the search field of the front page`);
}
check(/assign\('\/app\/\?lang=' \+ lang \+ '#\/public'/.test(appJs) && /get\('find'\)/.test(site), 'the search must open /app with the words after "#"');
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
  const [first, second] = path.split('?')[0].split('/');
  check(site.includes(second ? `/^\\/${first}\\/(` : `/^\\/${first}$/`), `link ${path}: /app has no such page`);
}
const count = (path) => links.filter(([, p]) => p.split('?')[0] === path).length;
for (const [name, source] of Object.entries(pages)) {
  check([...source.matchAll(/<h1\b/g)].length === 1, `${name}.html: one main heading`);
}
check(!/consumer|розничн|b2c|wholesale|дистрибьют|оптов|көтерме/i.test(html + i18nJs + appJs), 'price requests only: no platform for distributors, no retail (TAP-074)');
// TAP-107: two ways in, the second one only where the server has it; the example is called an example and its figures are right.
check([...pages.index.matchAll(/<article class="entry[^"]*"/g)].length === 2 && count('research') === 1 && [...pages.index.matchAll(/ data-research>/g)].length === 3 && /legal\.research === false/.test(appJs), 'two ways in: find a supplier and prepare a purchase');
{
  // TAP-176: the example of a comparison is marked as invented and its sums add up.
{
  const desk = /<div class="desk" data-desk>([\s\S]*?)<p class="desk-note"/.exec(pages.index)?.[1] ?? '', num = (x) => Number(x.replace(/\D/g, ''));
  const rows = [...desk.matchAll(/<tr[^>]*><th scope="row">[\s\S]*?<\/tr>/g)].map((m) => m[0]), lines = rows.map((row) => [...row.matchAll(/([\d ]+) ₸/g)].map((m) => num(m[1])));
  // TAP-179: as on the site itself, an equivalent the buyer has not accepted is left out of the count.
  const counted = lines.filter((_, i) => !/desk\.ask/.test(rows[i])), totals = counted.map((x) => x[2]).sort((a, b) => a - b), said = num(/desk-sum">([^<]*)</.exec(desk)?.[1] ?? '');
  check(/prep\.example/.test(desk) && lines.length === 3 && lines.every(([a, b, c]) => a + b === c) && counted.length === 2 && said === totals[0] && totals[1] - totals[0] === 12000 && rows.filter((x) => /is-best/.test(x)).length === 1 && num(/<b>([^<]*)/.exec(rows.find((x) => /is-best/.test(x)))[1]) === said, 'the comparison example must be marked and add up');
  // TAP-185: the example counts itself again, so what it counts from is what it shows; without scripts its buttons are not there.
  const facts = rows.map((row) => [Number(/data-sum="(\d+)"/.exec(row)?.[1]), Number(/data-days="(\d+)"/.exec(row)?.[1]), / data-other>/.test(row)]);
  check(facts.every(([sum, days, other], i) => sum === lines[i][2] && new RegExp(`desk\\.days">[^<]*</span>${days}</td>`).test(rows[i]) && other === /desk\.ask/.test(rows[i])), 'the example counts from the figures it shows');
  check(/class="desk-tools"[^>]* hidden>/.test(desk) && [...desk.matchAll(/<button type="button" data-(?:goal="(?:sum|days)"|take) aria-pressed/g)].length === 3, 'the example has two aims and the equivalent');
  for (const lang of ['ru', 'kk', 'en']) check(['{n}', '{sum}', '{days}'].every((part) => texts[lang]['desk.next'].includes(part)), `${lang}: the next option names the supplier, the sum and the days`);
}
for (const [name, source] of Object.entries(pages)) {
  check(/<meta name="description"[^>]* content="[^"]{40,}"/.test(source) && /property="og:title"/.test(source) && /property="og:description"/.test(source) && new RegExp(`rel="canonical" href="${name === 'index' ? '/' : '/guides'}"`).test(source), `${name}.html: description, the card of a link and its own address (TAP-185)`);
}
const sample = /<div class="sample">([\s\S]*?)<\/dl>/.exec(pages.index)?.[1] ?? '';
  const prices = (/sample-prices">([^<]*)</.exec(sample)?.[1] ?? '').split('·').map((x) => parseInt(x, 10));
  const said = [...sample.matchAll(/<dd>([^<]*)<\/dd>/g)].map((m) => m[1]).join('|');
  check(/prep\.example/.test(sample) && said === `${prices.length}|${Math.min(...prices)}-${Math.max(...prices)} ₸|${[...prices].sort((a, b) => a - b)[2]} ₸`, 'the example must be marked and add up');
}
check([...pages.index.matchAll(/<li class="flow-step flow-at(\d)"><svg class="flow-pic"/g)].map((m) => m[1]).join('') === '12345', 'the banner shows the five steps in their order (TAP-093)');
check(!/бета-тест|class="map|data-by=/i.test(html + i18nJs), 'no map, no beta line and no sorting example on the front page (TAP-093)');
for (const [name, source] of Object.entries(pages)) check(/<a class="logo"[^>]*aria-label="Klick">\s*<svg class="logo-img" viewBox="0 0 122 32"/.test(source) && /<rect width="32"[^>]*fill="#dff532"/.test(/<svg class="logo-img"[\s\S]*?<\/svg>/.exec(source)[0]), `${name}.html: the logo is the mark and the word (TAP-182)`);
check(count('signup') >= 2 && count('requests') >= 1 && count('requests/new') >= 3 && count('login') >= 1 && count('public') >= 1 && count('privacy-request') >= 1, 'index.html: sign-up, sign-in, open requests and complaints must be linked');
// TAP-080: every plan can be chosen and has its description; the choice opens the plan page of /app.
for (const plan of ['free', 'month', 'year']) check(links.filter(([, p]) => p === `plan?period=${plan}`).length === 1, `plan ${plan}: one link to choose it`);
check([...pages.index.matchAll(/data-i18n="price\.more"/g)].length === 3, 'each plan has its description');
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
check(Math.max(...[...css.replace(/@font-face[^}]*\}/g, '').matchAll(/font-weight:\s*(\d+)/g)].map((m) => Number(m[1]))) <= 720, 'styles.css: 720 at most (TAP-182)');
// TAP-091: the landing and /app keep one palette.
const appCss = readFileSync(join(root, '..', 'rfq-web', 'app.css'), 'utf8');
const theirs = Object.fromEntries([...appCss.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6}|\d+px)/g)].map((m) => [m[1], m[2]]));
const shared = [...css.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6}|\d+px)/g)].filter((m) => theirs[m[1]]);
check(shared.length > 20, `styles.css: ${shared.length} colours shared with /app`);
for (const [, name, value] of shared) check(theirs[name] === value, `styles.css: ${name} is ${value}, /app has ${theirs[name]}`);
// TAP-093: the one thing that moves is the banner with the way of a request, and only for people who did not ask for less motion.
const motion = /\/\* flow: motion \*\/\n([\s\S]*?)\/\* flow: end \*\//.exec(css)?.[1] ?? '';
check(/^@media \(prefers-reduced-motion: no-preference\) \{/.test(motion) && [...motion.matchAll(/^\s*([.#a-z][^{}@]*)\{/gm)].every((m) => m[1].split(',').every((x) => /^\.flow|^\.is-(moving|still|away) /.test(x.trim()))), 'styles.css: motion belongs to the banner only');
check(/class="flow-stop" aria-pressed="false"/.test(pages.index) && /prefers-reduced-motion: reduce/.test(appJs), 'the banner needs a stop button and respect for less motion');
const rules = css.replace(motion, '').replace(/\/\*[\s\S]*?\*\//g, '');
check(!/gradient|animation|transition|@keyframes|backdrop-filter|scroll-behavior/.test(rules), 'styles.css: flat colour only, nothing moves');
check(!/data-theme|tap-theme/.test(html + css + appJs), 'one light theme (TAP-040)');
const fontFiles = [...rules.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]);
check(fontFiles.length === 3 && fontFiles.every((f) => /^fonts\/inter-[a-z-]+\.woff2$/.test(f) && existsSync(join(root, f))), 'styles.css: Inter must come from fonts/');
check(readdirSync(join(root, 'fonts')).includes('inter-OFL.txt'), 'fonts: the Inter licence is missing');

// 6. The server: the gateway gives out the page and exactly the files it needs
const caddy = read('..', '..', 'infra', 'klick', 'Caddyfile');
const paths = /@landing path ([^\n]+)/.exec(caddy)?.[1].trim().split(/\s+/) ?? [];
const needed = [...html.matchAll(/(?:src|href)="(\/[a-z0-9-]+\.(?:js|css|svg))"/g)].map((m) => m[1]).filter((x, i, list) => list.indexOf(x) === i);
check(needed.length === 4 && JSON.stringify([...needed, '/', '/guides', '/fonts/*'].sort()) === JSON.stringify([...paths].sort()),
  `infra/klick/Caddyfile: @landing must list ${[...needed, '/', '/guides', '/fonts/*'].join(' ')}`);
check(/rewrite \/guides \/guides\.html/.test(caddy) && !/\/(rfq|wholesale)\b/.test(caddy.replace(/\/v1\/\S+/g, '')), 'infra/klick/Caddyfile: only the front page and the guides are served');
check(/handle @internal \{\s*respond 404\s*\}/.test(caddy), 'infra/klick/Caddyfile: /health must be closed in its own handle, a bare respond runs after the other handles');
check(/\.\.\/\.\.\/apps\/landing:\/srv\/landing:ro/.test(read('..', '..', 'infra', 'klick', 'compose.yaml')), 'infra/klick/compose.yaml: the landing is not mounted');

if (failures.length) {
  console.error(`Landing checks failed (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`Landing checks passed: ${used.size} text keys in ru, kk and en, ${links.length} links to /app, no forms and no storage.`);
