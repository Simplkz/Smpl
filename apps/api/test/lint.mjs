// TAP-191: what a reader would point at without running anything, by the compiler the project already has. The API: unused names. The pages of
// /app have no build, so nobody else notices a name that does not exist: a late file would fail only when somebody opens its page.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url)), web = join(here, '../../rfq-web');
const told = (program, wanted) => ts.getPreEmitDiagnostics(program).filter(wanted).map((d) => `${d.file?.fileName.split(/[\\/]/).slice(-2).join('/')}:${d.file ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
const config = ts.parseJsonConfigFileContent(ts.readConfigFile(join(here, '../tsconfig.json'), ts.sys.readFile).config, ts.sys, join(here, '..'));
assert.deepEqual(told(ts.createProgram(config.fileNames, { ...config.options, noEmit: true, noUnusedLocals: true, noUnusedParameters: true }), () => true), [], 'the API');
const pages = readdirSync(web).filter((x) => x.endsWith('.js')).map((x) => join(web, x));
// Unused, unknown, repeated or missing names; types are not asked of plain scripts.
const names = new Set([6133, 6192, 6196, 6198, 2304, 2305, 2307, 2451, 2552, 2614, 2724, 1117]);
const options = { allowJs: true, checkJs: true, noEmit: true, noUnusedLocals: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [], skipLibCheck: true };
assert.deepEqual(told(ts.createProgram(pages, options), (d) => names.has(d.code) && !/'\/app\/ocr\//.test(ts.flattenDiagnosticMessageText(d.messageText, ' '))), [], 'the pages');
for (const file of pages) assert.ok(!/\b(innerHTML|outerHTML|insertAdjacentHTML|eval)\b|document\.write|new Function/.test(readFileSync(file, 'utf8')), `${file}: text goes into a page only as text`);
// A step of CI with the same key twice is refused by GitHub as a whole file: no suite runs, and nothing here would tell (TAP-192).
const flows = join(here, '../../../.github/workflows');
for (const file of readdirSync(flows)) {
  for (const step of readFileSync(join(flows, file), 'utf8').split(/^ {6}- /m).slice(1)) {
    const keys = [...`        ${step}`.matchAll(/^ {8}([\w-]+):/gm)].map((x) => x[1]);
    assert.equal(new Set(keys).size, keys.length, `${file}: a key twice in the step "${step.split('\n')[0].trim()}"`);
  }
}
console.log(`lint: ${config.fileNames.length} files of the API and ${pages.length} files of the pages`);
