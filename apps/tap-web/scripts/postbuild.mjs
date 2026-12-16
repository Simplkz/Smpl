// After `next build`: replace the default English Next.js 404 page with our trilingual one.
// The mock-ups have no root layout (each language has its own), so Next cannot render a localized 404 itself.
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'out');
copyFileSync(join(here, '404.html'), join(out, '404.html'));
// Next also writes 404/index.html and _not-found/index.html; nobody links to them.
for (const extra of ['404', '_not-found']) if (existsSync(join(out, extra))) rmSync(join(out, extra), { recursive: true });
console.log('404 page: trilingual');
