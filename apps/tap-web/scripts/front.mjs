// The front page and the plans of the mock-ups are the site's own (TAP-188): this writes lib/front.ts and app/site.css from
// apps/landing. Change the landing first, then run `node scripts/front.mjs`; test/check.mjs compares the result.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const site = (file) => readFileSync(join(root, '..', 'landing', file), 'utf8').replaceAll('\r\n', '\n');
const LANGS = ['ru', 'kk', 'en'];

export function build() {
  const box = { window: {} };
  vm.runInNewContext(site('i18n.js'), box);
  const words = box.window.TAP_I18N;
  const esc = (x) => x.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  const say = (lang, key) => { const x = words[lang][key]; if (typeof x !== 'string') throw new Error(`${lang}: ${key}`); return x; };
  // Where a link of the site leads in the mock-ups: there is no session, so a guest signs in first.
  const to = (lang, app) => `/${lang}/${{ new: 'login/?role=buyer&next=new', 'requests/new': 'login/?role=buyer&next=new', public: 'supplier/', requests: 'buyer/home/', feed: 'supplier/home/', research: 'login/?role=buyer' }[app.split('?')[0]] ?? 'login/'}`;
  const inside = (file) => { const x = site(file); return x.slice(x.indexOf('<div class="wrap">', x.indexOf('<main')) + 18, x.lastIndexOf('</div>', x.indexOf('</main>'))); };
  const page = (html, lang) => html
    .replace(/\s*<!--[\s\S]*?-->/g, '')
    .replace(/\s*<p class="hold"[\s\S]*?<\/p>/g, '')
    .replace(/(<(\w+)[^>]*?) data-i18n="([^"]+)"([^>]*>)[^<]*(<\/\2>)/g, (m, a, tag, key, b, end) => `${a}${b}${esc(say(lang, key))}${end}`)
    .replace(/ data-i18n-attr="aria-label:([^"]+)" aria-label="[^"]*"/g, (m, key) => ` aria-label="${esc(say(lang, key))}"`)
    .replace(/href="[^"]*" data-app="([^"]+)"/g, (m, app) => `href="${to(lang, app).replaceAll('&', '&amp;')}"`)
    .replace(/ data-(research|page)(?=[ >])/g, '').replace(/(data-now) hidden/, '$1').replace(/ data-desk-turn hidden>[^<]*/, ` data-desk-turn hidden>${esc(say(lang, 'desk.byDays'))}`)
    .replace(/data-desk-why>[^<]*/, `data-desk-why>${esc(say(lang, 'desk.why'))}`).replace(/\n\s*/g, '\n').trim();
  const each = (fn) => Object.fromEntries(LANGS.map((lang) => [lang, fn(lang)]));
  const keys = ['nav.buyer', 'nav.supplier', 'nav.market', 'nav.prices', 'nav.guides', 'nav.login', 'nav.signup', 'desk.why', 'desk.whyDays', 'desk.byDays', 'desk.bySum', 'now.open', 'now.until', 'now.items', 'now.go'];
  const ts = `// Written by scripts/front.mjs from apps/landing. Do not edit by hand.\nimport type { Lang } from '@/lib/data.ts';\n\nexport const frontPage: Record<Lang, string> = ${JSON.stringify(each((l) => page(inside('index.html'), l)), null, 2)};\n\nexport const pricesPage: Record<Lang, string> = ${JSON.stringify(each((l) => page(inside('pricing.html'), l)), null, 2)};\n\nexport const frontText = ${JSON.stringify(each((l) => Object.fromEntries(keys.map((k) => [k, say(l, k)]))), null, 2)} as const satisfies Record<Lang, Record<string, string>>;\n`;
  const css = site('styles.css'), cut = (from, end) => { const a = css.indexOf(from), b = css.indexOf(end, a); if (a < 0 || b < 0) throw new Error(from); return css.slice(a, b).trim(); };
  const vars = cut(':root {', '\n}').replace(':root {', '').replace('color-scheme: light;', '').trim();
  const rules = [cut('h1, h2, h3, p, ul', '.wrap {'), cut('.btn {', '/* Header */'), cut('/* The opening', '/* A guide: a sheet').replace('main:has(.faq) { padding-bottom: 44px; }', '')].join('\n\n');
  // Only the widths of the page itself: the header, the bottom bar and the footer of the mock-ups are their own.
  const narrow = cut('@media (max-width: 1239px)', '/* The bottom bar has').replace(/@media \(max-width: 1099px\) \{[\s\S]*?\n\}\n/, '').replace(/^.*\.(wrap|footer-cols|tabbar)[ >].*$/gm, (line) => line.replace(/\.(wrap|header-row|logo|header-tools|header-tools \.btn|footer-cols|footer-brand|site-footer|drawer|tabbar|tabbar [^{]*|site-nav a) \{[^}]*\}/g, '').trimEnd());
  const all = `${rules}\n\n${narrow}`;
  const sheet = `/* Written by scripts/front.mjs from apps/landing/styles.css. Do not edit by hand. */\n.front {\n  ${vars}\n  font: 400 .875rem/1.5 var(--font); color: var(--ink);\n\n${all.split('\n').map((x) => (x ? '  ' + x : x)).join('\n')}\n}\n`;
  return { ts, css: sheet };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { ts, css } = build();
  writeFileSync(join(root, 'lib', 'front.ts'), ts);
  writeFileSync(join(root, 'app', 'site.css'), css);
}