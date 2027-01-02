// Builds the closed demo for Vercel (TAP-071): the database with invented data, then one function and the front page as files
// (Build Output API). Run by vercel.json; locally: see docs/DEMO_VERCEL.md.
import { execSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { prepareDatabase } from './database.mjs';
import { refresh, seed } from './seed.mjs';

execSync('npm run build', { stdio: 'inherit' });
const require = createRequire(import.meta.url);
const { demoEnvironment, demoSecret } = require('../dist/demo/demo-mode.js');
const settings = demoEnvironment(process.env);
const ownerUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
const reset = (process.env.DEMO_RESET ?? '').slice(0, 60);
const { kept, added } = await prepareDatabase(ownerUrl, demoSecret('database').toString('hex'), reset);
console.log(`Migrations added: ${added}`);
if (kept) await refresh(ownerUrl); else await seed(ownerUrl, settings.DATABASE_URL, reset);
console.log(kept ? 'The data is kept' : 'Invented data is ready');

const root = resolve('../..');
const out = resolve(process.env.DEMO_OUTPUT || '.vercel/output');
rmSync(out, { recursive: true, force: true });
const site = join(out, 'functions/api.func');
mkdirSync(site, { recursive: true });
for (const path of ['apps/api/dist', 'apps/api/migrations', 'apps/api/package.json', 'apps/web', 'apps/rfq-web', 'apps/tap-web/public/fonts']) cpSync(join(root, path), join(site, path), { recursive: true });
// Only what the server needs at run time.
const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'));
for (const [path, about] of Object.entries(packages)) {
  // Optional parts for other systems are listed too, but not installed.
  if (!path.startsWith('node_modules/') || about.dev || !existsSync(path)) continue;
  if (/^node_modules\/(pdfjs-dist|tesseract\.js|@tesseract\.js-data)/.test(path)) continue; // 60 MB that only the browser needs: files, below
  cpSync(path, join(site, 'apps/api', path), { recursive: true, filter: (from) => !relative(path, from).split(/[\\/]/).includes('node_modules') });
}
writeFileSync(join(site, '.vc-config.json'), JSON.stringify({ runtime: 'nodejs24.x', handler: 'apps/api/dist/demo/handler.js', launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 30, regions: ['iad1'] }));

const landing = join(root, 'apps/landing');
mkdirSync(join(out, 'static'), { recursive: true });
for (const name of readdirSync(landing)) if (/\.(html|css|js|svg)$/.test(name) || name === 'fonts') cpSync(join(landing, name), join(out, 'static', name), { recursive: true });
// TAP-103: the files of the site at the addresses with their fingerprint, and the fonts, come from the nearest point of the network,
// not from the function in Washington. They are the same for everyone and public in the repository; the page and all data stay behind the key.
const { rfqWebPolicy, shellFiles, webFile, webVersion, webFiles } = require('../dist/rfq-web.js');
mkdirSync(join(out, 'static/app/v', webVersion), { recursive: true });
for (const name of webFiles) writeFileSync(join(out, 'static/app/v', webVersion, name), webFile(name));
// TAP-111: the browser asks for the description of the app and its icons without the cookie, so they are files too, in front of the key.
for (const name of shellFiles) cpSync(join(root, 'apps/rfq-web', name), join(out, 'static/app', name));
// TAP-141: the recogniser of pictures, open and the same for everyone.
const { ocrFiles, ocrWorkerPolicy } = require('../dist/ocr-files.js');
for (const [name, from] of ocrFiles()) cpSync(from, join(out, 'static/app/ocr', name));
const fonts = join(root, 'apps/tap-web/public/fonts');
for (const name of readdirSync(fonts)) if (/^inter-[a-z-]+\.woff2$/.test(name)) cpSync(join(fonts, name), join(out, 'static/app/fonts', name));
cpSync(join(root, 'apps/rfq-web/chevron.svg'), join(out, 'static/app/chevron.svg'));
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
writeFileSync(join(out, 'config.json'), JSON.stringify({ version: 3, routes: [
  { src: '^/.*$', headers: { 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'X-Content-Type-Options': 'nosniff', 'Strict-Transport-Security': 'max-age=31536000', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()' }, continue: true },
  { src: `^/app/v/${webVersion}/.*$`, headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
  { src: '^/app/(fonts/.*|chevron\\.svg)$', headers: { 'Cache-Control': 'public, max-age=604800' }, continue: true },
  { src: '^/app/ocr/.*$', headers: { 'Cache-Control': 'public, max-age=604800' }, continue: true },
  { src: '^/app/ocr/worker[.]js$', headers: { 'Content-Security-Policy': ocrWorkerPolicy }, continue: true },
  { src: '^/app/(sw|offline|manifest)[.][a-z]+$', headers: { 'Cache-Control': 'no-cache' }, continue: true },
  { src: '^/app/offline[.]html$', headers: { 'Content-Security-Policy': rfqWebPolicy, 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' }, continue: true },
  { src: '^/(guides|pricing)?$', headers: { 'Content-Security-Policy': policy, 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' }, continue: true },
  { src: '^/(guides|pricing)$', dest: '/$1.html' },
  { handle: 'filesystem' },
  { src: '^/.*$', dest: '/api' },
] }, null, 2));
console.log('The demo is built');

// A build that does not start is not published: the version before it stays on the site.
const probe = spawn(process.execPath, ['--no-experimental-require-module', 'demo/serve.mjs', '3079'], { stdio: ['ignore', 'pipe', 'inherit'] });
try {
  await new Promise((done, fail) => { probe.stdout.once('data', done); probe.once('exit', () => fail(new Error('The built site stopped at once'))); });
  for (const path of ['/', '/pricing', '/guides', '/demo', '/app/sw.js', '/app/manifest.webmanifest', '/app/icon-192.png', '/app/offline.html', '/app/app.css', '/app/ocr/worker.js', '/app/ocr/pdf-5-4-624.js', '/app/ocr/pdf-worker-5-4-624.js', '/app/ocr/rus.traineddata.gz', `/app/v/${webVersion}/app.js`, `/app/v/${webVersion}/textskk.js`]) {
    const { status } = await fetch('http://127.0.0.1:3079' + path, { signal: AbortSignal.timeout(30000) });
    if (status !== 200) throw new Error(`The built site answers ${status} to ${path}`);
  }
  console.log('The built site answers');
} finally { probe.kill(); }
