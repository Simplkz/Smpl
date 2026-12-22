// Live build of the landing (B1, only after GATE 0): node apps/landing/build.mjs <config.json> [out-dir]
// The folder itself stays the demo page. The build adds live/intake.js with the approved consent texts,
// lets the page call its own origin (connect-src 'self') and nothing else. The config and its files are kept
// by the operator outside Git; see infra/launch/README.md and infra/launch/landing.example.json.
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [configArg, outArg] = process.argv.slice(2);
if (!configArg) {
  console.error('Usage: node apps/landing/build.mjs <config.json> [out-dir]');
  process.exit(2);
}
const configPath = resolve(configArg);
const out = resolve(outArg ?? join(here, 'dist'));
const fromConfig = (file) => (isAbsolute(file) ? file : resolve(dirname(configPath), file));

function fail(message) {
  console.error('Live build refused: ' + message);
  process.exit(1);
}

let config;
try {
  config = JSON.parse(readFileSync(configPath, 'utf8'));
} catch (error) {
  fail('cannot read config: ' + error.message);
}

// The output folder is wiped first, so it must not be the sources or a folder that contains them.
const sourcesInsideOut = relative(out, here);
if (sourcesInsideOut === '' || (!sourcesInsideOut.startsWith('..') && !isAbsolute(sourcesInsideOut))) {
  fail('the output folder must not contain the landing sources');
}

const contact = typeof config.operatorContact === 'string' ? config.operatorContact.trim() : '';
if (contact.length < 5 || contact.length > 120 || /[<>]/.test(contact)) {
  fail('operatorContact must be 5–120 characters of plain text (a phone, e-mail or messenger of the operator)');
}

// Same normalisation as `npm run pilot -- register-consent`: CRLF to LF, trimmed, then SHA-256.
const consents = {};
const registered = [];
for (const kind of ['buyer', 'supplier']) {
  for (const lang of ['ru', 'kk', 'en']) {
    const entry = config.consents?.[kind]?.[lang];
    if (!entry) continue;
    if (typeof entry.version !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,39}$/.test(entry.version)) {
      fail(`consents.${kind}.${lang}.version must match ^[a-z0-9][a-z0-9.-]{0,39}$`);
    }
    const file = fromConfig(String(entry.file ?? ''));
    if (!existsSync(file)) fail(`consents.${kind}.${lang}.file not found: ${file}`);
    const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim();
    if (text.length < 50) fail(`consents.${kind}.${lang}: the consent text looks empty`);
    (consents[kind] ??= {})[lang] = { version: entry.version, text };
    registered.push({ kind, lang, version: entry.version, file,
      sha256: createHash('sha256').update(text).digest('hex') });
  }
}
if (!registered.length) fail('no consent text: at least one form and language is needed');
const versions = registered.map((r) => r.version);
if (new Set(versions).size !== versions.length) fail('every form and language needs its own consent version');

// Pilot rules: a PDF, HTML or text file per language; Kazakh and English fall back to Russian.
const rules = {};
const copies = [];
for (const lang of ['ru', 'kk', 'en']) {
  const file = config.rules?.[lang];
  if (!file) continue;
  const source = fromConfig(file);
  const ext = extname(source).toLowerCase();
  if (!['.pdf', '.html', '.txt'].includes(ext)) fail(`rules.${lang} must be a .pdf, .html or .txt file`);
  if (!existsSync(source)) fail(`rules.${lang} not found: ${source}`);
  rules[lang] = `pilot-rules-${lang}${ext}`;
  copies.push([source, rules[lang]]);
}
if (!rules.ru) fail('rules.ru is required');
rules.kk ??= rules.ru;
rules.en ??= rules.ru;

let html = readFileSync(join(here, 'index.html'), 'utf8');
function replaceOnce(from, to) {
  const count = html.split(from).length - 1;
  if (count !== 1) fail(`index.html changed: expected one "${from}", found ${count}`);
  html = html.replace(from, to);
}
replaceOnce("connect-src 'none'", "connect-src 'self'");
replaceOnce('<script src="i18n.js"></script>', '<script src="i18n.js"></script>\n  <script src="intake.js"></script>');

const template = readFileSync(join(here, 'live', 'intake.js'), 'utf8');
const marker = '/*TAP_INTAKE_CONFIG*/null';
if (template.split(marker).length !== 2) fail('live/intake.js must contain the config placeholder once');
const payload = JSON.stringify({ consents, operatorContact: contact, rules })
  .replace(/</g, '\\u003c').replace(new RegExp('\\u2028', 'g'), '\\u2028').replace(new RegExp('\\u2029', 'g'), '\\u2029');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'index.html'), html);
writeFileSync(join(out, 'intake.js'), template.replace(marker, payload));
for (const name of ['app.js', 'i18n.js', 'styles.css', 'logo.svg']) copyFileSync(join(here, name), join(out, name));
cpSync(join(here, 'fonts'), join(out, 'fonts'), { recursive: true });
for (const [source, name] of copies) copyFileSync(source, join(out, name));

console.log(`Live landing built in ${out}`);
console.log('Register exactly these texts in the database before opening the forms:');
for (const r of registered) {
  console.log(`  ${r.kind} ${r.lang} ${r.version} sha256 ${r.sha256}`);
  console.log(`    npm run pilot -- register-consent ${r.kind} ${r.lang} ${r.version} "${r.file}"`);
}
const missing = ['buyer:ru', 'buyer:kk', 'buyer:en', 'supplier:ru', 'supplier:kk', 'supplier:en'].filter((key) => {
  const [kind, lang] = key.split(':');
  return !consents[kind]?.[lang];
});
if (missing.length) console.log('Forms stay locked without an approved text: ' + missing.join(', '));
