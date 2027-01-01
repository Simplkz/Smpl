// D1 / TAP-031: the request interface apps/rfq-web. Checks the files (every text in ru, kk and en, no markup built
// from strings, plain hyphens) and how the API serves them (strict CSP, only listed files, fonts).
// The interface itself was walked through by hand on synthetic data (docs/CURRENT_STATUS.md).
// Starts the built API itself. Needs DATABASE_URL (smpl_app) for the API to start.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '../../rfq-web');
const port = Number(process.env.SMPL_RFQ_WEB_TEST_PORT ?? 3019);
const origin = `http://127.0.0.1:${port}`;
let passed = 0;
async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}

const { T, LANGS, FIELD_LABELS } = await import(pathToFileURL(join(root, 'i18n.js')).href);
const app = readdirSync(root).filter((x) => x.endsWith('.js') && !['sw.js', 'i18n.js', 'offline.js'].includes(x)).map((x) => readFileSync(join(root, x), 'utf8')).join('\n');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const css = readFileSync(join(root, 'app.css'), 'utf8');

await check('every text has Russian, Kazakh and English, with plain hyphens only', async () => {
  assert.deepEqual(LANGS, ['ru', 'kk', 'en']);
  // A second text of the same name silently replaces the first one.
  const written = [...readFileSync(join(root, 'i18n.js'), 'utf8').matchAll(/^ {2}([A-Za-z]\w*): \[/gm)].map((x) => x[1]);
  assert.deepEqual(written.filter((x, i) => written.indexOf(x) !== i), [], 'a name used twice');
  for (const [key, row] of Object.entries(T)) {
    assert.equal(row.length, 3, key);
    for (const text of row) {
      assert.ok(typeof text === 'string' && text.trim(), `${key}: empty text`);
      assert.doesNotMatch(text, /[–—]/, `${key}: a long dash`);
    }
  }
  // Kazakh texts are Kazakh: at least some of them use the letters Russian does not have.
  assert.ok(Object.values(T).filter(([, kk]) => /[әғқңөұүһі]/i.test(kk)).length > 100, 'Kazakh texts');
  for (const label of Object.values(FIELD_LABELS)) assert.ok(T[label], `field label ${label}`);
});

await check('every file of the interface is a module a browser can read', async () => {
  const web = join(process.cwd(), '../rfq-web');
  for (const name of readdirSync(web).filter((x) => x.endsWith('.js') && x !== 'sw.js')) {
    const read = spawnSync(process.execPath, ['--input-type=module', '--check', '-'], { input: readFileSync(join(web, name)) });
    assert.equal(read.status, 0, `${name}: ${read.stderr}`);
  }
});
await check('TAP-184: every name a file of the interface uses is its own or imported', async () => {
  const ts = createRequire(import.meta.url)('typescript'), files = readdirSync(root).filter((x) => x.endsWith('.js') && x !== 'sw.js').map((x) => join(root, x));
  const program = ts.createProgram(files, { allowJs: true, checkJs: true, noEmit: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, lib: ['lib.esnext.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'], types: [] });
  // Only names: no such name, no such export, a name used twice. The types themselves are not checked here.
  const wrong = ts.getPreEmitDiagnostics(program).filter((d) => [2300, 2304, 2305, 2451, 2459, 2552, 2614, 2724, 18004].includes(d.code)).map((d) => `${d.file.fileName.split('/').pop()}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
  assert.deepEqual(wrong, []);
});
await check('the interface uses only defined texts and builds no markup from strings', async () => {
  const used = new Set([...app.matchAll(/\bt\('([A-Za-z_]+)'/g)].map((m) => m[1]));
  assert.ok(used.size > 150, 'texts are looked up');
  assert.deepEqual([...used].filter((key) => !T[key]), [], 'unknown text keys');
  for (const pattern of [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /\beval\(/, /new Function/]) {
    assert.doesNotMatch(app, pattern, String(pattern));
  }
  for (const match of html.matchAll(/data-t="([A-Za-z]+)"/g)) assert.ok(T[match[1]], match[1]);
  assert.doesNotMatch(html, /<script>(?!\s*<\/script>)|\son[a-z]+=|style=/, 'no inline script, handler or style');
  assert.doesNotMatch(app + html + css, /[–—]/, 'no long dash in the interface files');
  // Accessibility basics fixed in the files: skip link, live region, the account menu (TAP-037), focus outline.
  assert.match(html, /class="skip" href="#main"/);
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, /<div class="acc" id="account"><\/div>/, 'account menu container');
  assert.match(css, /:focus-visible \{ outline: 3px solid var\(--focus\)/);
  assert.doesNotMatch(css, /gradient\(/, 'flat colour');
  // TAP-176: movement stands in one block, and those who asked for less of it get none.
  const [still, moving, ...rest] = css.split('@media (prefers-reduced-motion: no-preference) {');
  assert.equal(rest.length, 0, 'one block of movement');
  assert.doesNotMatch(still.replace(/\/\*[\s\S]*?\*\//g, ''), /@keyframes|animation|transition/, 'nothing moves outside it');
  assert.ok([...moving.matchAll(/[\s:](\.\d+)s/g)].every((x) => Number(x[1]) <= 0.2), 'short');
  // TAP-091: enough contrast and light weights.
  const colour = Object.fromEntries([...css.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
  const light = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  for (const [a, b, least] of [['ink', 'bg', 7], ['ink-2', 'fill', 4.5], ['muted', 'bg', 4.5], ['muted', 'surface-3', 4.5], ['muted', 'brand-soft', 4.5], ['brand', 'brand-soft', 4.5], ['on-fill', 'fill', 4.5], ['on-fill', 'fill-hover', 4.5],
    ['on-dark', 'dark', 4.5], ['on-dark', 'brand', 4.5], ['on-dark-muted', 'brand', 4.5], ['fill', 'brand', 4.5], ['ok', 'ok-bg', 4.5], ['err', 'err-bg', 4.5], ['warn-ink', 'warn-bg', 4.5], ['control', 'bg', 3]]) {
    const [x, y] = [light(colour[a]), light(colour[b])].sort((p, q) => q - p);
    assert.ok((x + 0.05) / (y + 0.05) >= least, `${a} on ${b}`);
  }
  const weights = [...css.replace(/@font-face[^}]*\}/g, '').matchAll(/font-weight:\s*(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(Math.max(0, ...weights) <= 720, 'weights of 720 at most (TAP-182)');
  for (const [, name, value] of css.matchAll(/--(w-[a-z]+):\s*(\d+)/g)) assert.ok(Number(value) <= (name === 'w-logo' ? 850 : 720), `${name}: only the word of the logo is heavier (TAP-188)`);
  assert.equal([...css.matchAll(/var\(--w-logo\)/g)].length, 1, 'and nothing else takes its weight');
});

await check('TAP-184: sizes come from the tokens, and the parts of a page from one module', async () => {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, ''), body = plain.replace(/@font-face[^}]*\}/g, '');
  assert.equal([...body.matchAll(/^:root \{/gm)].length, 1, 'one list of tokens');
  const tokens = /^:root \{([\s\S]*?)\n\}/m.exec(body)[1], rules = body.replace(/^:root \{[\s\S]*?\n\}/m, '');
  const names = new Set([...tokens.matchAll(/--([a-z0-9-]+):/g)].map((m) => m[1]));
  for (const group of ['text-base', 'w-strong', 's-4', 'tap', 'radius', 'shadow', 'fast', 'side', 'ok', 'warn-ink', 'err']) assert.ok(names.has(group), group);
  assert.deepEqual([...new Set([...rules.matchAll(/var\(--([a-z0-9-]+)/g)].map((m) => m[1]))].filter((x) => !names.has(x)), [], 'a token nobody defined');
  assert.deepEqual([...rules.matchAll(/font-size: [\d.]+(?:rem|px)/g)].map((m) => m[0]), [], 'text sizes');
  assert.deepEqual([...rules.matchAll(/border(?:-[a-z]+)*-radius: [^;}]*?(?<![\w.])([3-9]|\d\d+)px/g)].map((m) => m[0]), [], 'corners');
  assert.deepEqual([...rules.matchAll(/font-weight: (\d+)/g)].map((m) => m[0]), [], 'weights');
  const widths = [...new Set([...rules.matchAll(/\((min|max)-width: (\d+)px\)/g)].map((m) => Number(m[2]) + (m[1] === 'max' && m[2] !== '400' ? 1 : 0)))];
  assert.deepEqual(widths.filter((n) => ![360, 400, 600, 768, 1000, 1100, 1200, 1240, 1280, 1340, 1440, 1500].includes(n)), [], 'a width nobody agreed on');
  // A page takes a part from ui.js and never writes its markup again.
  const ui = readFileSync(join(root, 'ui.js'), 'utf8'), pages = readdirSync(root).filter((x) => x.endsWith('.js') && !['ui.js', 'sw.js', 'i18n.js'].includes(x)).map((x) => [x, readFileSync(join(root, x), 'utf8')]);
  for (const [name, text] of pages) for (const own of [/class: ['`]badge[ '`]/, /class: ['`]notice[ '`]/, /h\('dialog'/, /h\('li', \{ class: 'tile'/, /class: 'facts'/, /class: 'tabs'/, /class: 'panel aside'/]) assert.ok(!own.test(text), `${name} writes a part by itself: ${own}`);
  assert.doesNotMatch(ui, /app\.js/, 'the parts know nothing about the site');
  for (const part of ['button', 'input', 'select', 'searchField', 'dataTable', 'foldFilter', 'tabBar', 'badge', 'metric', 'modal', 'tip', 'breadcrumbs', 'noteBox', 'emptyBox', 'skeleton', 'failedBox', 'decisionPanel', 'sourceView']) {
    assert.match(ui, new RegExp(`(function|const) ${part}\\b`), part);
    assert.ok(pages.some(([, text]) => new RegExp(`\\b${part}\\(`).test(text)), `${part} is used by a page`);
  }
});

await check('TAP-108: an answer from Excel or CSV: our file comes back in three languages, a foreign one is never guessed', async () => {
  const { askedText, readOffer, readSheet, writeSheet } = await import(pathToFileURL(join(root, 'sheet.js')).href);
  const { deflateRawSync } = await import('node:zlib');
  const units = [{ code: 'm', scale: 3, name: { ru: 'м', kk: 'м', en: 'm' } }, { code: 'pcs', scale: 0, name: { ru: 'шт', kk: 'дана', en: 'pcs' } }];
  const lines = [{ lineNo: 1, name: 'Кабель "А" <3x1,5> & Ко', qty: '100.000', unit: 'm', brand: 'Бренд', specs: '=1+1; 1/2', analogsAllowed: true }, { lineNo: 2, name: 'Автомат 16А', qty: '20.000', unit: 'pcs', analogsAllowed: false },
    { lineNo: 3, name: 'Гофра', qty: '50', unit: 'm', analogsAllowed: true }, { lineNo: 4, name: 'Гофра', qty: '70', unit: 'm', analogsAllowed: true }];
  const buffer = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const csv = (text) => readSheet(buffer(new TextEncoder().encode(text)));
  for (const i of [0, 1, 2]) {
    const s = (key) => T[key][i];
    const columns = [['№'], [s('itemName')], [s('ofAsked')], [s('ofAskedQty'), 1], [s('unit')], [s('availability'), 0, [s('av_in_stock'), s('av_to_order'), s('av_unavailable')]], [s('priceTenge'), 1], [s('ofOffered'), 1], [s('analog')], [s('analogNote')]]
      .map(([title, number, choices]) => ({ title, width: 10, number: Boolean(number), choices, fill: Boolean(choices) }));
    const unit = (item) => units.find((x) => x.code === item.unit).name[['ru', 'kk', 'en'][i]];
    const given = [[s('av_to_order'), '1250.5', '40.5', s('yes'), 'Кабель Б'], [s('av_unavailable'), '', '', '', ''], [s('av_in_stock'), '90', '', s('no'), ''], [s('av_in_stock'), '', '', '', '']];
    const tables = await readSheet(buffer(writeSheet('OM/1', columns, lines.map((x, n) => [String(x.lineNo), x.name, askedText(x), String(Number(x.qty)), unit(x), ...given[n]]))));
    const found = readOffer(tables, lines, units, { partial: true });
    assert.deepEqual(found.ignored, [], LANGS[i]);
    assert.deepEqual(found.rows.map(({ lineNo, take, empty, wrong }) => ({ lineNo, take, empty, wrong })), [
      { lineNo: 1, take: { availability: 'to_order', priceMinor: '125050', qty: '40.5', analog: true, analogNote: 'Кабель Б' }, empty: undefined, wrong: undefined },
      { lineNo: 2, take: { availability: 'unavailable' }, empty: undefined, wrong: undefined },
      { lineNo: 3, take: { availability: 'in_stock', priceMinor: '9000', analog: false }, empty: undefined, wrong: undefined },
      { lineNo: 4, take: undefined, empty: true, wrong: undefined }], LANGS[i]);
  }
  const wrongs = async (text, options) => readOffer(await csv(text), lines, units, options).rows.map((x) => x.wrong ?? x.take ?? 'empty');
  assert.deepEqual(await wrongs('Наша фирма;;\nНаименование;Цена, тг;Кол-во\nавтомат  16а;1 200,50;20\nИтого;24010;'), [{ priceMinor: '120050' }], 'a table of their own, a total is not a line');
  assert.deepEqual(await wrongs('Name,Price\n"Автомат 16А","1200.5"\n'), [{ priceMinor: '120050' }], 'commas of an English Excel');
  assert.deepEqual(await wrongs('Наименование;Цена\nГофра;10\nЛампа;5\nАвтомат 16А;1,200\nАвтомат 16А;0'), ['which', 'unknown', 'twice', 'twice']);
  assert.deepEqual(await wrongs('№;Наименование;Количество;Ед.;Цена;Наличие;Аналог;Предлагаемое количество\n4;Гофра;70;м;10;в наличии;;71\n3;Гофра;50;м;10;;возможно;\n2;Автомат 16А;20;шт;10;;да;', { partial: true }), ['more', 'analog', 'noAnalog']);
  assert.deepEqual(await wrongs('№;Наименование;Количество;Ед.;Цена;Наличие;Предлагаемое количество\n4;Гофра;70;шт;10;;\n3;Гофра;50;м;10;скоро;\n2;Автомат 16А;20;шт;10;;5\n1;Кабель "А" <3x1,5> & Ко;99;м;1;;'), ['differs', 'availability', 'whole', 'differs']);
  assert.deepEqual(await wrongs('Наименование;Характеристики в заявке;Цена\nАвтомат 16А;другое;5'), ['differs'], 'the request has changed since the download');
  assert.deepEqual(await wrongs('Наименование;Цена\nАвтомат 16А;12.345'), ['price']);
  assert.equal(readOffer(await csv('Наименование;Цена, $\nГофра;5'), lines, units).error, 'columns', 'another currency');
  assert.equal(readOffer(await csv('Наименование;Цена за 100 м\nГофра;5'), lines, units).error, 'columns', 'another quantity');
  assert.equal(readOffer(await csv('Наименование;Цена с НДС;Цена без НДС\nГофра;5;4'), lines, units).error, 'prices');
  // A file as Excel writes it: packed, shared texts, a prefix, a formula with its result, a hidden sheet first.
  const zipped = (parts) => {
    const all = [], tail = [];
    let at = 0;
    for (const [name, text] of parts) {
      const title = Buffer.from(name), raw = Buffer.from(text), body = deflateRawSync(raw), head = Buffer.alloc(30), entry = Buffer.alloc(46);
      head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(title.length, 26);
      entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(title.length, 28); entry.writeUInt32LE(at, 42);
      all.push(head, title, body); tail.push(entry, title); at += 30 + title.length + body.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(parts.length, 10); end.writeUInt32LE(at, 16);
    return buffer(new Uint8Array(Buffer.concat([...all, ...tail, end])));
  };
  const book = (sheet) => [['xl/workbook.xml', '<x:workbook><x:sheets><x:sheet name="a" r:id="r1" state="hidden"/><x:sheet name="b" r:id="r2"/></x:sheets></x:workbook>'],
    ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Target="worksheets/no.xml"/><Relationship Id="r2" Target="/xl/worksheets/yes.xml"/></Relationships>'],
    ['xl/sharedStrings.xml', '<sst><si><t>Наименование</t></si><si><r><t>Авто</t></r><r><t>мат 16А</t></r><rPh sb="0" eb="1"><t>x</t></rPh></si><si><t>Цена</t></si></sst>'], ['xl/worksheets/yes.xml', sheet]];
  assert.deepEqual(readOffer(await readSheet(zipped(book('<x:worksheet><x:sheetData><x:row r="1"><x:c r="B1" t="s"><x:v>0</x:v></x:c><x:c r="D1" t="s"><x:v>2</x:v></x:c></x:row><x:row r="2"><x:c r="A2" s="1"/><x:c r="B2" t="s"><x:v>1</x:v></x:c><x:c r="D2"><x:f>1250*1.12</x:f><x:v>1400.0000000000002</x:v></x:c></x:row></x:sheetData></x:worksheet>'))), lines, units).rows,
    [{ row: 2, name: 'Автомат 16А', lineNo: 2, take: { priceMinor: '140000' } }]);
  const refused = (bytes, code) => assert.rejects(readSheet(buffer(new Uint8Array(bytes))), (error) => error.message === code, code);
  await refused([0xd0, 0xcf, 0x11, 0xe0], 'old');
  await refused([0x50, 0x4b, 3, 4, 5], 'broken');
  await refused(new Uint8Array(2_000_001), 'big');
  await assert.rejects(readSheet(zipped(book(' '.repeat(13_000_000)))), (error) => error.message === 'big', 'a small file that unpacks into a huge one');
});

await check('TAP-104: prices from a table: headings in any order, no guesses, unclear rows are named', async () => {
  const { parsePrices, readDate, readMinor, readQty } = await import(pathToFileURL(join(root, 'prices.js')).href);
  const units = [{ code: 'm', name: { ru: 'м', kk: 'м', en: 'm' } }, { code: 'pcs', name: { ru: 'шт', kk: 'дана', en: 'pcs' } }];
  const usual = { kind: 'offer', unit: 'm', vat: 'unknown', delivery: 'unknown', match: 'unknown' };
  const read = (text) => parsePrices(text, units, usual, '2026-12-27');
  assert.deepEqual(read('Цена;Поставщик;Дата;НДС\n"1 250,50";"ТЕСТ ""А""; склад";01.12.2026;без НДС').rows,
    [{ kind: 'offer', source: 'ТЕСТ "А"; склад', date: '2026-12-01', priceMinor: '125050', qty: '1', unit: 'm', vat: 'excluded', delivery: 'unknown', match: 'unknown' }]);
  assert.deepEqual(read('Прайс\t2026-12-01\t500 ₸\t10\tдана\tдоговор\tвключен\tс доставкой\tаналог\tбухта').rows[0],
    { kind: 'contract', source: 'Прайс', date: '2026-12-01', priceMinor: '50000', qty: '10', unit: 'pcs', vat: 'included', delivery: 'included', match: 'analog', note: 'бухта' });
  // a future date, no such day, no price, a zero, an unknown unit, an unknown word: each is left out
  const wrong = read(['A1\t2026-12-28\t5', 'A2\t31.02.2026\t5', 'A3\t2026-12-01\tпо запросу', 'A4\t2026-12-01\t0', 'A5\t2026-12-01\t5\t1\tрулон', 'A6\t2026-12-01\t5\t1\tм\tслух', '', 'A8\t2026-12-01\t5'].join('\n'));
  assert.deepEqual([wrong.bad, wrong.rows.map((x) => x.source)], [[1, 2, 3, 4, 5, 6], ['A8']]);
  assert.deepEqual(read(''), { rows: [], bad: [] });
  assert.deepEqual([readDate('1.2.2026'), readDate('2026-13-01'), readMinor('12,345'), readMinor('0,5'), readQty('0,125'), readQty('-1')], ['2026-02-01', null, null, '50', '0.125', null]);
});

await check('TAP-187: the check before sending points at what is written, by plain rules, and stays silent about good lines', async () => {
  const { clash, remarks } = await import(pathToFileURL(join(root, 'reqcheck.js')).href);
  const soon = (days) => new Date(Date.now() + days * 86400_000).toISOString();
  const r = (items, extra = {}) => ({ neededBy: soon(14).slice(0, 10), offersDueAt: soon(3), deliveryMode: 'to_buyer', items: items.map((i) => ({ qty: '5', unit: 'pcs', analogsAllowed: true, ...i })), ...extra });
  const keys = (body, how) => remarks(body, how).map((i) => i.key);
  assert.deepEqual(keys(r([{ name: 'Кабель ВВГнг 3x2,5', unit: 'm', specs: 'Материал жилы: медь' }])), [], 'nothing to say about a good line');
  for (const [name, unit] of [['Кабельный канал 40x25', 'pcs'], ['Кабель-канал 40x25', 'pcs'], ['Трубка термоусадочная 10 мм', 'pcs'], ['Проводник заземления М8', 'pcs'], ['Бетономешалка 160 л', 'pcs'], ['Пескоструйный аппарат 20 л', 'pcs']]) assert.deepEqual(keys(r([{ name, unit }])), [], name);
  assert.deepEqual(keys(r([{ name: 'Кабель ВВГнг 3x2,5', unit: 'kg' }])), ['bwUnit']);
  assert.deepEqual(keys(r([{ name: 'Стол' }])), ['bwBare']);
  assert.deepEqual(keys(r([{ name: 'Стол качественный 120 см' }])), ['bwVague']);
  assert.deepEqual(keys(r([{ name: 'Обычно-3000 насос' }])), [], 'a name is not a vague word');
  assert.deepEqual(keys(r([{ name: 'Насос 3 кВт или аналог', analogsAllowed: false }])), ['bwAnalogs']);
  assert.deepEqual(keys(r([{ name: 'Насос 3 кВт', brand: 'Марка А', analogsAllowed: false }])), ['bwOneBrand']);
  assert.deepEqual(keys(r([{ name: 'Насос 3 кВт' }, { name: 'насос  3 квт' }])), ['bwRepeat']);
  assert.equal(clash('Длина: не менее 50 м\nДлина: не более 10 м'), 'Длина: не более 10 м');
  assert.equal(clash('Цвет: белый\nЦвет: чёрный'), 'Цвет: чёрный');
  assert.equal(clash('Длина: не менее 10 м\nШирина: не более 5 м\nДлина: не более 50 м'), null);
  assert.deepEqual(remarks(r([{ name: 'Насос 3 кВт' }], { neededBy: soon(1).slice(0, 10) })).map((i) => [i.level, i.key]), [['stop', 'bwLate']], 'a contradiction comes first and holds');
  assert.deepEqual(keys(r([{ name: 'Насос 3 кВт' }], { warrantyMonths: 84, supplierNeeds: 'Опыт от 10 лет', deliveryMode: 'any' }), { detailed: true }), ['bwDelivery', 'bwLongWarranty', 'bwYears', 'bwNoCriteria']);
});

await check('TAP-076: a list from Excel is read, and what is unclear is left to the buyer', async () => {
  const { parseItems, readQty, splitCells } = await import(pathToFileURL(join(root, 'paste.js')).href);
  const units = [['pcs', 0, 'шт', 'дана'], ['m', 2, 'м', 'м'], ['kg', 3, 'кг', 'кг'], ['pack', 0, 'уп', 'қаптама'], ['job', 0, 'услуга', 'қызмет'], ['hour', 1, 'ч', 'сағ'], ['m2', 2, 'м²', 'м²'], ['t', 3, 'т', 'т'], ['m3', 3, 'м³', 'м³'], ['l', 3, 'л', 'л']]
    .map(([code, scale, ru, kk]) => ({ code, scale, name: { ru, kk, en: code } }));
  const short = (text) => parseItems(text, units).items.map((x) => [x.name, x.qty, x.unit]);
  const full = parseItems('Смета цеха\r\n№ п/п\tНаименование товара\tЕд. изм.\tКол-во\tЦена, тг\tГОСТ\r\n1\t2\t3\t4\t5\t6\r\n\tЭлектрика\t\t\t\t\r\n1\tКабель ВВГнг 3х2,5\tпог. м\t1\u00a0500,50\t520\t31996\r\n2\tАвтомат "С16"\tшт.\t40\t1850\t\r\n3\tЛента\tрулон\t10\t300\t\r\n4\tБолт\tкг\t1,500\t900\t\r\n\tИтого:\t\t\t99999\t\r\n', units);
  assert.deepEqual(full.items.map((x) => [x.name, x.qty, x.unit, x.qtyNote, x.unitNote, x.specs]), [
    ['Кабель ВВГнг 3х2,5', '1500.5', 'm', undefined, undefined, 'ГОСТ 31996'], ['Автомат "С16"', '40', 'pcs', undefined, undefined, undefined],
    ['Лента', '10', '', undefined, 'рулон', undefined], ['Болт', '', 'kg', '1,500', undefined, undefined]]);
  assert.deepEqual(full.ignored, ['Цена, тг'], 'a price is never taken');
  assert.deepEqual(full.skipped, ['Смета цеха', '1 2 3 4 5 6', 'Электрика', 'Итого: 99999']);
  // Without headings: with the number of the line, the unit before or after the quantity, a price beside.
  assert.deepEqual(short('1\tКабель\tм\t500\n2\tРозетка\tшт\t20'), [['Кабель', '500', 'm'], ['Розетка', '20', 'pcs']]);
  assert.deepEqual(short('Кабель\t500\tм\t520\nРозетка\t20\tшт\t900'), [['Кабель', '500', 'm'], ['Розетка', '20', 'pcs']]);
  assert.deepEqual(short('Кабель\t500 м\nРозетка\t20 шт'), [['Кабель', '500', 'm'], ['Розетка', '20', 'pcs']]);
  assert.deepEqual(short('Кабель;500;м\nРозетка;20;шт'), [['Кабель', '500', 'm'], ['Розетка', '20', 'pcs']]);
  assert.deepEqual(short('Цемент\t5\tтонн\nБетон\t12,5\tкуб.м\nБензин\t200\tл.\nПесок\t3\tм3'), [['Цемент', '5', 't'], ['Бетон', '12.5', 'm3'], ['Бензин', '200', 'l'], ['Песок', '3', 'm3']], 'TAP-181');
  assert.deepEqual(short('Атауы\tСаны\tӨлшем бірлігі\nБояу\t12,5\tкг'), [['Бояу', '12.5', 'kg']]);
  assert.deepEqual(short('Кабель\nРозетка'), [['Кабель', '', 'pcs'], ['Розетка', '', 'pcs']], 'names alone');
  assert.deepEqual(short('Розетка\t2,5\tшт'), [['Розетка', '', 'pcs']], 'half a piece is not a quantity');
  assert.deepEqual(splitCells('"Щит\nнастенный 3/4"""\t2'), [['Щит настенный 3/4"', '2']], 'a cell with a line break');
  assert.deepEqual(['0', '-5', 'по запросу', '1.500', '0,125', '40,00', '007', '12 000'].map((x) => readQty(x)), [null, null, null, null, '0.125', '40', '7', '12000']);
  const long = parseItems('Наименование\tКол-во\n' + 'Слово '.repeat(60) + '\t1', units).items[0];
  assert.ok(long.name.length <= 200 && (long.name + ' ' + long.specs).replaceAll(';', '') === 'Слово '.repeat(60).trim(), 'a long name goes on in the specification');
  assert.deepEqual(parseItems('   \n', units).items, []);
  // TAP-128: a list written by hand. What can be read two ways stays empty with its own words beside it.
  const hand = (text) => parseItems(text, units).items.map((x) => [x.name, x.qty, x.unit, ...(x.qtyNote ? [x.qtyNote] : [])]);
  assert.deepEqual(hand('Кабель ВВГнг-LS 3×2,5 500 м\nАвтомат 1P C16 40 шт\n1. Гофра 20 мм 300 м\n- Перчатки - 200\n10 шт. розеток\nПровод - 1 200 м\nТруба 20 300 м\nСветильник 36 Вт\nКабель 3×2,5 м\nБояу: 12,5 кг'), [
    ['Кабель ВВГнг-LS 3×2,5', '500', 'm'], ['Автомат 1P C16', '40', 'pcs'], ['Гофра 20 мм', '300', 'm'], ['Перчатки', '200', 'pcs'], ['розеток', '10', 'pcs'], ['Провод', '1200', 'm'], ['Труба', '', 'm', '20 300'],
    ['Светильник 36 Вт', '', 'pcs'], ['Кабель 3×2,5 м', '', 'pcs'], ['Бояу', '12.5', 'kg']]);
  assert.deepEqual(hand('кабель 500 м, автомат 40 шт'), [['кабель', '500', 'm'], ['автомат', '40', 'pcs']], 'one line with commas');
  assert.deepEqual(hand('Кабель медный, гибкий 50 м'), [['Кабель медный, гибкий', '50', 'm']], 'a comma inside a name');
});

await check('TAP-181: tonnes, cubic metres and litres: how much is read, what the goods are is not taken for it', async () => {
  const { parseItems } = await import(pathToFileURL(join(root, 'paste.js')).href), { parseNeed } = await import(pathToFileURL(join(root, 'need.js')).href);
  const units = [['pcs', 0, 'шт', 'дана'], ['m', 2, 'м', 'м'], ['kg', 3, 'кг', 'кг'], ['t', 3, 'т', 'т'], ['m3', 3, 'м³', 'м³'], ['l', 3, 'л', 'л']].map(([code, scale, ru, kk]) => ({ code, scale, name: { ru, kk, en: code } }));
  const need = (text) => { const x = parseNeed(text, { units, cities: [], index: [], templates: {} }); return [x.title, x.qty, x.unit, x.unsureUnit]; };
  assert.deepEqual(['5 тонн цемента М400', 'Нужно 12,5 м3 бетона М300', '10 куб.м песка', '200 литров дизтоплива', 'Щебень 20-40, 15 т', '5 тонна цемент керек', '5 tonnes of cement'].map((x) => need(x).slice(1)),
    [['5', 't', false], ['12.5', 'm3', false], ['10', 'm3', false], ['200', 'l', false], ['15', 't', false], ['5', 't', false], ['5', 't', false]]);
  assert.match(need('5 тонн цемента М400')[0], /^Цемент\p{L}* М400$/u);
  // The load of a jack and the volume of a can.
  assert.deepEqual(need('Домкрат гидравлический 10 т, 2 шт').slice(1), ['2', 'pcs', false]);
  assert.deepEqual(need('3 домкрата 10 т').slice(1), ['3', 'pcs', true]);
  assert.deepEqual(need('Канистра 20 л'), ['Канистра 20 л', '20', 'l', true], 'a proposal to be looked at, and nothing leaves the name');
  const hand = (text) => parseItems(text, units).items.map((x) => [x.name, x.qty, x.unit, x.qtyNote]);
  assert.deepEqual(hand('5 т цемента\nПесок - 10 м3\nКанистра 20 л\nДомкрат 10 т, 2 шт'), [['цемента', '5', 't', undefined], ['Песок', '10', 'm3', undefined], ['Канистра 20 л', '', 'l', '20'], ['Домкрат 10 т', '2', 'pcs', undefined]]);
});

await check('TAP-157: a list of goods: repeats, names alike and unclear rows, each with its row; different goods stay apart', async () => {
  const code = ['paste.js', 'nomenclature.js'].map((x) => readFileSync(join(root, x), 'utf8').replace(/^import .*$/gm, '')).join('\n');
  const { checkList, spelling, tidyName } = await import('data:text/javascript,' + encodeURIComponent(code));
  const server = createRequire(import.meta.url)('../dist/research/history/goods.js').spelling;
  for (const name of ['Кабель ВВГнг-LS 3*2,5 мм²', 'ВВГнг-LS кабель 3х2.5', 'Автомат 1Р С16', 'Ёлка, 2 шт.', 'Труба 20×2,8 мм', 'Лист 1.5мм кв. мм']) assert.equal(spelling(name), server(name), name);
  assert.equal(tidyName('  кабель  ВВГнг-LS 3 х 2,5 ,'), 'Кабель ВВГнг-LS 3×2,5');
  const units = [{ code: 'pcs', scale: 0, name: { ru: 'шт' } }, { code: 'm', scale: 3, name: { ru: 'м' } }];
  const run = (rows) => checkList([rows], units);
  const { rows } = run([['Список склада'], ['№', 'Наименование', 'Кол-во', 'Ед.', 'Производитель'], ['1', 'Кабель ВВГнг-LS 3х2,5', '100', 'м', ''], ['2', 'кабель ВВГнг-LS  3×2,5', '50', 'м', ''], ['3', 'ВВГнг-LS 3*2.5 кабель', '5', 'м', ''], [],
    ['4', 'Кабель ВВГнг-LS 3х2,5', '1', 'шт', ''], ['5', 'Кабель ВВГнг-LS 3х4', '10', 'м', ''], ['6', 'Автомат C16', '4', 'шт', 'Завод А'], ['7', 'Автомат C16', '4', 'шт', 'Завод Б'], ['8', 'Автомат C16', '4', 'шт', ''], ['9', '', '4', 'шт', ''],
    ['10', 'Лампа', 'много', 'шт', ''], ['11', 'Краска', '3', 'ведро', ''], ['Итого', '', '181', '', '']]);
  assert.deepEqual(rows.map((x) => [x.n, x.state, x.why, x.of]), [[3, 'ok', null, null], [4, 'repeat', 'same', 3], [5, 'alike', 'spelling', 3], [7, 'alike', 'units', 3], [8, 'ok', null, null], [9, 'ok', null, null], [10, 'ok', null, null], [11, 'alike', 'part', 9], [12, 'check', 'name', null], [13, 'check', 'qty', null], [14, 'check', 'unit', null]]);
  assert.deepEqual(run([['Болт М10'], ['Болт М10'], ['Гайка М10']]).rows.map((x) => x.state), ['ok', 'repeat', 'ok'], 'a plain column of names');
  assert.deepEqual(run([['Код', 'Наименование', 'Склад'], ['1', 'Болт М10', 'А'], ['2', 'Болт М10', 'Б']]).rows.map((x) => [x.name, x.state]), [['Болт М10', 'ok'], ['Болт М10', 'repeat']], 'the name is the only known heading');
  assert.deepEqual(run([['Материал кровельный'], ['Болт М10']]).rows.length, 2, 'goods, not a heading');
  assert.equal(run([['Болт', '5'], ['Гайка', '6']]).missing, true, 'columns without headings are not guessed');
  const began = Date.now(), many = run([['Наименование'], ...Array.from({ length: 2100 }, (_, i) => [`Товар ${i % 1500}`])]);
  assert.deepEqual([many.rows.length, many.left, many.rows.filter((x) => x.state === 'repeat').length], [2000, 100, 500]);
  assert.ok(Date.now() - began < 1500, 'two thousand rows are checked at once');
});

await check('TAP-129: a question is asked only about what the line does not say', async () => {
  const code = readFileSync(join(root, 'ask.js'), 'utf8').replace(/^import .*$/gm, '').replaceAll('export function', 'function');
  const { nextQuestion } = await import('data:text/javascript,' + encodeURIComponent(`${code}\nexport { nextQuestion };`));
  const all = (name, details) => { const skipped = new Set(), out = []; for (let x; (x = nextQuestion(name, details, skipped)); skipped.add(x.name[0])) out.push(x.name[0]); return out; };
  for (const [name, details, asked] of [['Автомат 1P C16', '', ['Отключающая способность']], ['Автоматический выключатель', '', ['Число полюсов', 'Номинальный ток', 'Отключающая способность']], ['Автомат 1P C16', 'Отключающая способность: 6 кА', []],
    ['Кабель ВВГнг-LS 3×2,5', '', []], ['Кабель', '', ['Сечение', 'Материал жилы']], ['Кабель-канал 40×25', '', []], ['Кабельный ввод', '', []], ['Автоматическая дверь', '', []], ['Светильник LED 36 Вт', '', ['Свет', 'Установка']],
    ['Перчатки', 'размер L', []], ['Болт М10', '', ['Покрытие']], ['Бумага А4', '', []], ['Трубогиб', '', []]]) assert.deepEqual(all(name, details), asked, name);
  for (const row of code.matchAll(/point\(\[([^\]]+)\]/g)) assert.equal(row[1].split("', '").length, 3, row[1]);
  assert.doesNotMatch(code, /[\u2013\u2014]|innerHTML/);
});

const output = [];
const api = spawn(process.execPath, ['dist/main.js'], {
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_ORIGIN: origin, RFQ_WEB_DEV: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
api.stdout.on('data', (chunk) => output.push(chunk));
api.stderr.on('data', (chunk) => output.push(chunk));
try {
  const deadline = Date.now() + 15000;
  while (!(await fetch(origin + '/health/live').then((r) => r.ok, () => false))) {
    if (api.exitCode !== null || Date.now() > deadline) assert.fail('API did not start: ' + Buffer.concat(output).toString());
    await delay(200);
  }

  await check('the API serves the page with a strict policy', async () => {
    const response = await fetch(origin + '/app');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    const policy = response.headers.get('content-security-policy');
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /script-src 'self';/);
    assert.match(policy, /connect-src 'self';/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.doesNotMatch(policy, /unsafe|https?:|\*/, 'nothing inline, no other hosts');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    const text = await response.text();
    assert.equal(text.replace(/\/app\/v\/[0-9a-f]{12}\//g, '/app/'), html);
    // TAP-103: every file has its fingerprint in the address and is kept for good; the page itself is always asked for anew.
    assert.equal(response.headers.get('cache-control'), 'no-cache');
    const files = [...new Set([...text.matchAll(/"(\/app\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]))];
    assert.ok(files.length >= 10 && files.every((path) => /^\/app\/v\/[0-9a-f]{12}\//.test(path)), files.join());
    for (const path of files) {
      const file = await fetch(origin + path);
      assert.equal(file.headers.get('cache-control'), 'public, max-age=31536000, immutable', path);
      if (!/\/texts\w\w\.js$/.test(path)) assert.equal(await file.text(), readFileSync(join(root, path.split('/').pop()), 'utf8'), path);
    }
    // Every module the site is made of is asked for at once, none is found only while another loads.
    const modules = new Set(['app.js']);
    for (const name of modules) for (const [, next] of readFileSync(join(root, name), 'utf8').matchAll(/from '\.\/([a-z0-9-]+\.js)'/g)) modules.add(next);
    // TAP-160: what only a buyer opens is loaded later, and is there when asked for.
    const later = [...app.matchAll(/import\('\.\/([a-z0-9-]+\.js)'\)/g)].map((m) => m[1]);
    assert.ok(later.length >= 8 && later.every((name) => !modules.has(name)), 'the first load does not carry them: ' + later.filter((name) => modules.has(name)));
    for (const name of later) assert.equal((await fetch(`${files[0].startsWith('/') ? origin : ''}${files[0].replace(/[^/]+$/, name)}`)).status, 200, name);
    for (const name of modules) assert.ok(files.some((path) => path.endsWith('/' + name)), name + ' is not preloaded');
    // TAP-186: the first page stays light, and a late file names all it reads, so that everything comes together.
    const carried = [...modules].reduce((sum, name) => sum + readFileSync(join(root, name)).length, 0);
    assert.ok(carried < 190_000, `the first page carries ${carried} bytes of scripts: is a late page imported by an early file?`);
    const reach = (name) => { const got = new Set([name]); for (const one of got) for (const [, next] of readFileSync(join(root, one), 'utf8').matchAll(/from '\.\/([a-z0-9-]+\.js)'/g)) if (!modules.has(next)) got.add(next); got.delete(name); return [...got].map((y) => y.slice(0, -3)).sort(); };
    const main = readFileSync(join(root, 'app.js'), 'utf8'), named = Function(`return {${/const WITH = \{([\s\S]*?)\n\};/.exec(main)[1]}\n}`)();
    for (const [, name] of /const lateFiles = \{([\s\S]*?)\n\};/.exec(main)[1].matchAll(/import\('\.\/([a-z-]+)\.js'\)/g)) assert.deepEqual([...(named[name] ?? [])].sort(), reach(name + '.js'), `WITH.${name} in app.js`);
    const old = await fetch(origin + files[0].replace(/v\/[0-9a-f]{12}/, 'v/000000000000'));
    assert.deepEqual([old.status, old.headers.get('cache-control')], [200, 'no-store'], 'a page opened before an update still works');
    for (const path of ['/app/v/x/app.js', '/app/v/000000000000/index.html']) assert.equal((await fetch(origin + path)).status, 404, path);
    const inside = await (await fetch(origin + '/app', { headers: { Cookie: 'smpl_session=' + 'a'.repeat(43) } })).text();
    assert.match(inside, /<body data-in /); assert.match(inside, /href="\/v1\/companies"/); assert.doesNotMatch(text, /data-in/);
  });

  await check('TAP-160: a visitor loads one language, whole; the page asks for the right one at once', async () => {
    const all = readFileSync(join(root, 'i18n.js')).length;
    for (const [n, lang] of LANGS.entries()) {
      const part = async (name) => { const code = await (await fetch(`${origin}/app/${name}${lang}.js`)).text(); return [(await import('data:text/javascript,' + encodeURIComponent(code))).default, Buffer.byteLength(code)]; };
      const [[first, size], [more]] = await Promise.all([part('texts'), part('more')]);
      assert.deepEqual({ ...more, ...first }, Object.fromEntries(Object.entries(T).map(([key, row]) => [key, row[n]])), lang);
      assert.deepEqual(Object.keys(first).filter((key) => key in more), [], 'a text comes once');
      assert.ok(size < all / 8, `${lang}: the first texts are ${size} of ${all}`); // TAP-186
    }
    for (const [query, accept, lang] of [['', '', 'ru'], ['?lang=kk', 'en-US', 'kk'], ['', 'kk-KZ,ru;q=0.8', 'kk'], ['', 'en-US,en', 'en'], ['', 'de-DE', 'ru'], ['?lang=%22%3E', 'ru', 'ru'], ['?lang=en&lang=kk', 'ru', 'ru']]) {
      const page = await (await fetch(`${origin}/app${query}`, { headers: { 'Accept-Language': accept } })).text();
      assert.deepEqual([...page.matchAll(/texts(\w+)\.js/g)].map((x) => x[1]), [lang], `${query} ${accept}`);
    }
  });

  await check('only the listed files and fonts are served', async () => {
    for (const [name, type] of [['app.js', /^text\/javascript/], ['language.js', /^text\/javascript/], ['legal.js', /^text\/javascript/], ['cabinet.js', /^text\/javascript/], ['paste.js', /^text\/javascript/], ['plans.js', /^text\/javascript/], ['app.css', /^text\/css/], ['chevron.svg', /^image\/svg\+xml/]]) {
      const response = await fetch(`${origin}/app/${name}`);
      assert.equal(response.status, 200, name);
      assert.match(response.headers.get('content-type'), type, name);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    }
    for (const name of ['inter-cyrillic.woff2', 'inter-cyrillic-ext.woff2', 'inter-latin.woff2']) {
      const response = await fetch(`${origin}/app/fonts/${name}`);
      assert.equal(response.status, 200, name);
      assert.match(response.headers.get('content-type'), /^font\/woff2/);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2', `${name} is a font file, not text`);
      assert.ok(bytes.equals(readFileSync(join(root, '..', 'tap-web', 'public', 'fonts', name))), `${name} is served unchanged`);
    }
    for (const path of ['/app/index.html', '/app/i18n.js', '/app/textsde.js', '/app/README.md', '/app/..%2Fapi%2Fpackage.json', '/app/fonts/inter-OFL.txt', '/app/fonts/x.woff2']) {
      assert.equal((await fetch(origin + path)).status, 404, path);
    }
  });

  await check('the old Smpl cabinet is closed: the root leads to the Klick interface', async () => {
    for (const path of ['/', '/?lang=kk']) {
      const response = await fetch(origin + path, { redirect: 'manual' });
      assert.equal(response.status, 302, path);
      assert.equal(response.headers.get('location'), '/app/', path);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(await response.text(), /Кабинет компании|Корзина|Мои заказы/);
    }
    for (const path of ['/catalog', '/cart', '/orders']) assert.equal((await fetch(origin + path, { redirect: 'manual' })).status, 404, path);
  });
} finally {
  api.kill();
}
console.log(`rfq-web: ${passed} checks passed`);
