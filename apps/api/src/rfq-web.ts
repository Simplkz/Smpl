import { Controller, Get, Header, Headers, NotFoundException, Param, Query, Res, StreamableFile } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { readSessionCookie } from './auth/auth-tokens';

// D1 / TAP-031: the request interface (apps/rfq-web) is served by the API itself, so it shares the origin and the
// session cookie and runs in Kazakhstan with the API: no client data reaches the mock-up hosting (Vercel).
// Files are read once at start; only the listed names are served. Strict CSP: scripts, styles and fonts from this
// origin only, requests to this origin only, nothing inline.
const root = join(__dirname, '../../rfq-web');
const fontRoot = join(__dirname, '../../tap-web/public/fonts');
const types: Record<string, string> = {
  'app.js': 'text/javascript; charset=utf-8',
  'language.js': 'text/javascript; charset=utf-8', 'ui.js': 'text/javascript; charset=utf-8',
  'legal.js': 'text/javascript; charset=utf-8',
  'cabinet.js': 'text/javascript; charset=utf-8',
  'early.js': 'text/javascript; charset=utf-8',
  'shared.js': 'text/javascript; charset=utf-8',
  'requests.js': 'text/javascript; charset=utf-8',
  'offers.js': 'text/javascript; charset=utf-8',
  'settings.js': 'text/javascript; charset=utf-8',
  'moderation.js': 'text/javascript; charset=utf-8',
  'agreements.js': 'text/javascript; charset=utf-8',
  'service.js': 'text/javascript; charset=utf-8',
  'paste.js': 'text/javascript; charset=utf-8',
  'plans.js': 'text/javascript; charset=utf-8',
  'dock.js': 'text/javascript; charset=utf-8',
  'analytics.js': 'text/javascript; charset=utf-8',
  'intent.js': 'text/javascript; charset=utf-8',
  'need.js': 'text/javascript; charset=utf-8',
  'search.js': 'text/javascript; charset=utf-8', 'statistics.js': 'text/javascript; charset=utf-8',
  'preparation.js': 'text/javascript; charset=utf-8',
  'research.js': 'text/javascript; charset=utf-8',
  'research-docs.js': 'text/javascript; charset=utf-8',
  'ocr.js': 'text/javascript; charset=utf-8',
  'research-start.js': 'text/javascript; charset=utf-8',
  'speccheck.js': 'text/javascript; charset=utf-8',
  'research-groups.js': 'text/javascript; charset=utf-8',
  'research-history.js': 'text/javascript; charset=utf-8',
  'approvals.js': 'text/javascript; charset=utf-8',
  'price-lists.js': 'text/javascript; charset=utf-8',
  'purchases.js': 'text/javascript; charset=utf-8',
  'answers.js': 'text/javascript; charset=utf-8',
  'guests.js': 'text/javascript; charset=utf-8',
  'decision.js': 'text/javascript; charset=utf-8',
  'compare.js': 'text/javascript; charset=utf-8', 'palette.js': 'text/javascript; charset=utf-8',
  'workflow.js': 'text/javascript; charset=utf-8',
  'ask.js': 'text/javascript; charset=utf-8', 'describe.js': 'text/javascript; charset=utf-8', 'nomenclature.js': 'text/javascript; charset=utf-8', 'goodscheck.js': 'text/javascript; charset=utf-8', 'goods.js': 'text/javascript; charset=utf-8', 'reqcheck.js': 'text/javascript; charset=utf-8', 'requirements.js': 'text/javascript; charset=utf-8',
  'invites.js': 'text/javascript; charset=utf-8',
  'deals.js': 'text/javascript; charset=utf-8',
  'prices.js': 'text/javascript; charset=utf-8',
  'sheet.js': 'text/javascript; charset=utf-8',
  'offerfile.js': 'text/javascript; charset=utf-8',
 'feed.js': 'text/javascript; charset=utf-8',
 'desk.js': 'text/javascript; charset=utf-8',
 'mygoods.js': 'text/javascript; charset=utf-8',
 'papers.js': 'text/javascript; charset=utf-8',
  'categories.js': 'text/javascript; charset=utf-8',
  'unfinished.js': 'text/javascript; charset=utf-8',
  'analogs.js': 'text/javascript; charset=utf-8',
  'specs.js': 'text/javascript; charset=utf-8', 'copilot.js': 'text/javascript; charset=utf-8', 'evidence.js': 'text/javascript; charset=utf-8',
  'install.js': 'text/javascript; charset=utf-8', 'founder.js': 'text/javascript; charset=utf-8', 'benefit.js': 'text/javascript; charset=utf-8',
  'app.css': 'text/css; charset=utf-8',
  'chevron.svg': 'image/svg+xml',
};
const files = new Map(Object.keys(types).map((name) => [name, readFileSync(join(root, name), 'utf8')]));
// TAP-160: i18n.js keeps every text in three languages side by side; a visitor gets a file with one of them, a third of the size.
// TAP-186: and of that language first only what the first page may show, texts<language>.js; the rest, more<language>.js, comes with the first
// later page. What belongs to the first file is read from the code itself: the files app.js imports and every key named or begun in them.
const languages = ['ru', 'kk', 'en'] as const;
function firstTexts(keys: string[]): Set<string> {
  const names = new Set(['app.js']);
  let code = readFileSync(join(root, 'index.html'), 'utf8');
  for (const name of names) {
    const text = readFileSync(join(root, name), 'utf8');
    code += text;
    for (const [, next] of text.matchAll(/from '\.\/([a-z0-9-]+\.js)'/g)) names.add(next);
  }
  const words = new Set(code.match(/[A-Za-z]\w*/g)), begun = [...new Set([...code.matchAll(/`([a-z][A-Za-z]*_?)\$\{/g)].map((m) => m[1]))];
  const ends = [...new Set([...code.matchAll(/`\$\{\w+\}(_?[A-Za-z]+)`/g)].map((m) => m[1]))];
  return new Set(keys.filter((key) => words.has(key) || begun.some((start) => key.startsWith(start))
    || ends.some((end) => key.endsWith(end) && words.has(key.slice(0, -end.length)))));
}
function textFiles(): Array<[string, string]> {
  const source = readFileSync(join(root, 'i18n.js'), 'utf8'), from = source.indexOf('export const T = {');
  const rows = Object.entries(runInNewContext(`(${source.slice(from + 'export const T = '.length).trimEnd().replace(/;$/, '')})`) as Record<string, string[]>);
  const first = firstTexts(rows.map(([key]) => key));
  return languages.flatMap((lang, n) => [true, false].map((early): [string, string] => [`${early ? 'texts' : 'more'}${lang}.js`,
    `export default ${JSON.stringify(Object.fromEntries(rows.filter(([key]) => first.has(key) === early).map(([key, row]) => [key, row[n] ?? row[0]])))};\n`]));
}
for (const [name, body] of textFiles()) { files.set(name, body); types[name] = types['app.js']; }
/** The language the page will most likely open in: the one in the address, else the browser's own, as pickLang in app.js. A wrong guess costs one small file. */
const likely = (asked: unknown, accept: string | undefined) => languages.find((x) => x === asked) ?? languages.find((x) => x === (accept ?? '').slice(0, 2).toLowerCase()) ?? 'ru';
// TAP-111: what a phone needs to keep Klick on its screen: the description, the icons, the worker and the "no connection" page.
// They have plain addresses: the browser comes back to exactly these.
const shellTypes: Record<string, string> = {
  'manifest.webmanifest': 'application/manifest+json; charset=utf-8',
  'sw.js': 'text/javascript; charset=utf-8',
  'offline.html': 'text/html; charset=utf-8',
  'offline.css': 'text/css; charset=utf-8',
  'offline.js': 'text/javascript; charset=utf-8',
  'icon.svg': 'image/svg+xml',
  'icon-180.png': 'image/png',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png',
  'icon-mask-512.png': 'image/png',
};
export const shellFiles = Object.keys(shellTypes);
const shell = new Map(shellFiles.map((name) => [name, readFileSync(join(root, name))]));
// TAP-081: on the closed site the forms for personal data ask for invented details, and the sign-in leads to the ready accounts.
// TAP-171: it also asks for everything in one request, so nothing is asked ahead: that would only start more copies of the server.
const trial = process.env.DEMO_MODE === 'on';
const page = readFileSync(join(root, 'index.html'), 'utf8').replace('<body ', () => (trial ? '<body data-trial ' : '<body '))
  .replace(/ *<link rel="preload" as="fetch"[^>]*>\r?\n/g, (line) => (trial ? '' : line));
// Local interface work: RFQ_WEB_DEV=on re-reads the files on every request (never in production).
const devReload = process.env.RFQ_WEB_DEV === 'on' && process.env.NODE_ENV !== 'production';
const read = (name: string) => (devReload ? new Map(textFiles()).get(name) ?? readFileSync(join(root, name), 'utf8') : name === 'index.html' ? page : files.get(name));
const fonts = new Map(existsSync(fontRoot)
  ? readdirSync(fontRoot).filter((name) => /^inter-[a-z-]+\.woff2$/.test(name)).map((name) => [name, readFileSync(join(fontRoot, name))])
  : []);

// TAP-103: the page asks for its files at an address with their fingerprint, /app/v/<version>/app.js. The browser keeps such a
// file for good and asks for nothing on the next visit; a changed file has a new address. The plain addresses stay as they were.
export const webVersion = createHash('sha256').update([...files].map(([name, body]) => name + '\0' + body).join('\0')).digest('hex').slice(0, 12);
export const webFiles = [...files.keys()];
export const webFile = (name: string) => files.get(name) as string;
const versioned = (html: string) => (devReload ? html : html.replace(/"\/app\/([a-z0-9]+\.(?:js|css))"/g, (whole, name: string) => (files.has(name) ? `"/app/v/${webVersion}/${name}"` : whole)));
const opened = versioned(page);
// A visitor with a session cookie: the page asks for the session, the companies and the rights together, not one after another.
const openedInside = opened.replace('class="is-starting"', 'data-in class="is-starting with-side"')
  .replace('  <script type="module"', (tag) => (trial ? tag : '  <link rel="preload" as="fetch" href="/v1/companies" crossorigin>\n' + tag));

export const rfqWebPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; "
  + "connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

interface HeaderResponse {
  setHeader(name: string, value: string): void;
}

@Controller('app')
export class RfqWebController {
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-cache')
  @Header('Content-Security-Policy', rfqWebPolicy)
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('X-Frame-Options', 'DENY')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  index(@Headers('cookie') cookie: string | undefined, @Headers('accept-language') accept: string | undefined, @Query('lang') lang: unknown) {
    if (devReload) return read('index.html');
    return (readSessionCookie(cookie) ? openedInside : opened).replace('/textsru.js"', `/texts${likely(lang, accept)}.js"`);
  }

  @Get('v/:version/:name')
  @Header('X-Content-Type-Options', 'nosniff')
  versionedAsset(@Param('version') version: string, @Param('name') name: string, @Res({ passthrough: true }) response: HeaderResponse) {
    if (!files.has(name) || !/^[0-9a-f]{12}$/.test(version)) throw new NotFoundException();
    // A page opened before an update may ask for the old address: it gets today's file, but does not keep it under that name.
    response.setHeader('Cache-Control', version === webVersion ? 'public, max-age=31536000, immutable' : 'no-store');
    response.setHeader('Content-Type', types[name]);
    return files.get(name);
  }

  @Get('fonts/:name')
  @Header('Content-Type', 'font/woff2')
  @Header('Cache-Control', 'public, max-age=604800')
  @Header('X-Content-Type-Options', 'nosniff')
  font(@Param('name') name: string) {
    const font = fonts.get(name);
    if (!font) throw new NotFoundException();
    // A plain Buffer would leave as JSON text, which no browser can use as a font.
    return new StreamableFile(font, { type: 'font/woff2', length: font.length });
  }

  @Get(':name')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Content-Type-Options', 'nosniff')
  asset(@Param('name') name: string, @Res({ passthrough: true }) response: HeaderResponse) {
    const kept = shell.get(name);
    if (kept) {
      if (name.endsWith('.png')) response.setHeader('Cache-Control', 'public, max-age=604800');
      if (name.endsWith('.html')) response.setHeader('Content-Security-Policy', rfqWebPolicy);
      return new StreamableFile(kept, { type: shellTypes[name], length: kept.length });
    }
    if (!files.has(name)) throw new NotFoundException();
    const body = read(name);
    response.setHeader('Content-Type', types[name]);
    return body;
  }
}
