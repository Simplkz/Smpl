// node demo/serve.mjs [port]: the built demo on this computer, answering as Vercel would (static files, then the function).
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, resolve } from 'node:path';
const out = resolve(process.env.DEMO_OUTPUT || '.vercel/output');
const { routes } = JSON.parse(readFileSync(join(out, 'config.json'), 'utf8'));
const handler = createRequire(import.meta.url)(join(out, 'functions/api.func/apps/api/dist/demo/handler.js'));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
createServer((request, response) => {
  let { pathname } = new URL(request.url, 'http://x');
  for (const route of routes) {
    if (route.handle) {
      const file = join(out, 'static', pathname === '/' ? 'index.html' : pathname);
      if (file.startsWith(join(out, 'static')) && extname(file) && existsSync(file)) return response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
      continue;
    }
    const found = new RegExp(route.src).exec(pathname);
    if (!found) continue;
    for (const [name, value] of Object.entries(route.headers ?? {})) if (name !== 'Strict-Transport-Security') response.setHeader(name, value);
    if (route.dest === '/api') return handler(request, response);
    if (route.dest) pathname = route.dest.replace('$1', found[1]);
  }
}).listen(Number(process.argv[2] ?? 3070), '127.0.0.1', () => console.log('ready'));
