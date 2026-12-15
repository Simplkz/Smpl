// Static checks for the demo landing. Run: node apps/landing/test/check.mjs
// 1. Every text key used in the page exists in ru and kk, and both languages have the same keys.
// 2. Nothing in the page can send or store data before GATE 0.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(join(root, name), 'utf8');
const html = read('index.html');
const appJs = read('app.js');
const i18nJs = read('i18n.js');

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
for (const lang of ['ru', 'kk']) {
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

if (failures.length) {
  console.error(`Landing checks failed (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`Landing checks passed: ${used.size} text keys in ru and kk, no data sending or storage.`);
