// Checks for the TAP B2B mock-ups: comparison rules, texts in ru, kk and en, and that nothing
// is sent or stored. Runs after `next build`; uses Node's built-in TypeScript type stripping.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessOffer, compareOffers, offerTotals, parseTenge } from '../lib/compare.ts';
import { offers, offersFor, requests, findRequest, demoSupplierOfferIds } from '../lib/data.ts';
import { dictionaries, formatDate, formatMoney, formatQty } from '../lib/i18n.ts';
import { checkPhoto, containsContacts } from '../lib/validate.ts';
import { categoryPages, faq, guides } from '../lib/content.ts';
import { catalog, catalogItemCount, catalogOf, findCatalogItem, findSection, isService } from '../lib/catalog.ts';
import { cities, citiesFor, defaultCity } from '../lib/cities.ts';
import { notices, pushLine } from '../lib/notifications.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// 1. Texts: the same keys in every language, nothing empty, Kazakh and English are not copies of Russian.
const ruKeys = Object.keys(dictionaries.ru).sort();
const LANGS = ['ru', 'kk', 'en'];
const cyrillic = /[Ѐ-ӿ]/;
for (const lang of LANGS) assert.deepEqual(Object.keys(dictionaries[lang]).sort(), ruKeys, `ru and ${lang} must have the same keys`);
for (const lang of LANGS) {
  for (const key of ruKeys) assert.ok(dictionaries[lang][key].trim(), `${lang}.${key} is empty`);
}
const same = ruKeys.filter((key) => dictionaries.ru[key] === dictionaries.kk[key] && !/^(appName|appAndroidTitle|ch_telegram|ch_whatsapp)$/.test(key)); // product names stay as they are
assert.ok(same.length <= 3, 'Too many untranslated kk texts: ' + same.join(', '));
const russianInEn = ruKeys.filter((key) => cyrillic.test(dictionaries.en[key]));
assert.deepEqual(russianInEn, [], 'English texts must not contain Cyrillic');
for (const request of requests) {
  for (const text of [request.title, request.note, ...request.items.flatMap((item) => [item.title, item.specs])]) {
    assert.ok(text.ru && text.kk && text.en, `${request.id}: every request text needs ru, kk and en`);
    assert.doesNotMatch(text.en, cyrillic, `${request.id}: English text in Cyrillic: ${text.en}`);
  }
}

// Public content (FAQ, guides, category pages): every text in both languages and translated.
const contentTexts = [
  ...faq.flatMap((item) => [item.q, item.a]),
  ...guides.flatMap((guide) => [guide.title, guide.summary, ...guide.sections.flatMap((s) => [s.heading, s.body])]),
  ...categoryPages.flatMap((page) => [page.intro, ...page.typical, ...page.specify]),
];
for (const text of contentTexts) {
  assert.ok(text.ru?.trim() && text.kk?.trim() && text.en?.trim(), 'Every public text needs ru, kk and en: ' + JSON.stringify(text));
  assert.notEqual(text.ru, text.kk, 'Kazakh text is a copy of Russian: ' + text.ru);
  assert.doesNotMatch(text.en, cyrillic, 'English text in Cyrillic: ' + text.en);
  assert.equal(LANGS.some((lang) => containsContacts(text[lang])), false, 'No contacts in public texts: ' + text.ru);
}
assert.deepEqual(categoryPages.map((page) => page.code).sort(), ['electrical', 'fasteners', 'tools'], 'A page per pilot category');

// Catalogue (TAP-022): unique codes, three languages, no food, medicines or banned goods; every request in a category.
const catalogCodes = catalog.flatMap((section) => [section.code, ...section.items.map((item) => item.code)]);
assert.equal(new Set(catalogCodes).size, catalogCodes.length, 'catalogue codes are unique');
assert.equal(catalogItemCount, catalog.reduce((sum, section) => sum + section.items.length, 0));
assert.ok(catalogOf('goods').length >= 20, 'the catalogue covers all non-food goods');
assert.ok(catalogOf('services').length >= 10 && catalogOf('services').every((section) => section.items.length >= 5), 'the catalogue covers services for business (TAP-025)');
assert.ok(catalogItemCount >= 180);
for (const section of catalog) {
  assert.ok(['goods', 'services'].includes(section.kind), `${section.code}: goods or services`);
  assert.equal(section.kind === 'services', section.code.startsWith('svc_'), `${section.code}: service codes start with svc_`);
  for (const item of section.items) assert.equal(isService(item.code), section.kind === 'services', `${item.code}: kind follows its section`);
}
assert.deepEqual(catalog.map((section) => section.kind), [...catalogOf('goods'), ...catalogOf('services')].map((section) => section.kind), 'goods come first, then services');
// Service requests use service units and allow no analogs; goods requests use goods units.
for (const request of requests) for (const item of request.items) {
  const service = isService(request.category);
  assert.ok((service ? ['job', 'hour', 'm2', 'm', 'pcs'] : ['pcs', 'm', 'kg', 'pack']).includes(item.unit), `${request.id}: unit ${item.unit} fits a ${service ? 'service' : 'goods'} request`);
  if (service) assert.equal(item.analogsAllowed, false, `${request.id}: no analogs for a service`);
}
assert.ok(requests.filter((request) => isService(request.category) && request.status === 'open').length >= 3, 'the demo has open service requests');
for (const page of categoryPages) assert.ok(findSection(page.code), `pilot page ${page.code} has a catalogue section`);
for (const entry of catalog.flatMap((section) => [section, ...section.items])) {
  assert.ok(entry.name.ru && entry.name.kk && entry.name.en, `${entry.code}: name in ru, kk and en`);
  assert.doesNotMatch(entry.name.en, cyrillic, `${entry.code}: English name in Cyrillic`);
  assert.doesNotMatch(entry.name.ru, /питани|продовольств|напит|алкогол|лекарств|медикамент|медицин|аптек|корм|оружи|боеприпас|взрывчат|табак|кредит|страхование|страховые услуги|займ|кейтеринг/i,
    `${entry.code}: food, medicines, banned goods, financial and medical services are not in the catalogue`);
}
for (const request of requests) assert.ok(findCatalogItem(request.category), `${request.id}: category ${request.category} is in the catalogue`);

// Cities (TAP-023): the interface texts name no city; the city comes from the city choice, where only Aktobe is served.
for (const lang of LANGS) {
  for (const [key, text] of Object.entries(dictionaries[lang])) {
    assert.doesNotMatch(text, /Актоб|Ақтөбе|Aktobe|Актюбинск/, `${lang}.${key}: the interface text names no city`);
  }
}
assert.equal(new Set(cities.map((city) => city.code)).size, cities.length, 'city codes are unique');
assert.ok(cities.length >= 20, 'the cities of republican significance and the regional centres');
assert.deepEqual(cities.filter((city) => city.served).map((city) => city.code), ['aktobe'], 'only Aktobe is served during the pilot');
assert.equal(defaultCity.code, 'aktobe');
for (const city of cities) assert.ok(city.name.ru && city.name.kk && city.name.en && !cyrillic.test(city.name.en), `${city.code}: name in ru, kk and en`);
assert.equal(citiesFor('kk')[0].code, 'aktobe', 'the served city is listed first');

// 2. Arithmetic: whole tiyn, VAT only for payers, delivery added only when known.
assert.equal(parseTenge('520'), 52000);
assert.equal(parseTenge('12 500,5'), 1250050);
assert.equal(parseTenge('0,07'), 7);
for (const bad of ['', '1,234', '-5', 'abc', '1.2.3']) assert.equal(parseTenge(bad), null, bad);
const line = { itemId: 'i1', qty: 3, unit: 'pcs', unitPriceMinor: 100_00, isAnalog: false };
assert.deepEqual(offerTotals({ lines: [line], vatStatus: 'payer', deliveryMode: 'to_buyer', deliveryMinor: 5_00 }),
  { netMinor: 300_00, vatMinor: 48_00, grossMinor: 348_00, deliveryMinor: 5_00, payableMinor: 353_00 });
assert.equal(offerTotals({ lines: [line], vatStatus: 'non_payer', deliveryMode: 'to_buyer', deliveryMinor: 0 }).payableMinor, 300_00);
assert.equal(offerTotals({ lines: [line], vatStatus: 'payer', deliveryMode: 'to_buyer', deliveryMinor: null }).payableMinor, null);

// Formatting is hand-made so build (Node) and browser render the same text.
assert.equal(formatMoney('ru', 120_000_000), '1 200 000 ₸');
assert.equal(formatMoney('kk', 1_250_050), '12 500,50 ₸');
assert.equal(formatMoney('ru', 7), '0,07 ₸');
assert.equal(formatQty('ru', 1234.5), '1 234,5');
assert.equal(formatDate('ru', '2026-12-14T04:30:00Z', true), '14.12.2026, 09:30');
assert.equal(formatDate('kk', '2026-12-31T20:00:00Z', true), '01.01.2027, 01:00');
assert.equal(formatDate('ru', '2026-12-25'), '25.12.2026');
assert.equal(formatMoney('en', 1_250_050), '12,500.50' + String.fromCharCode(0xa0) + '₸');
assert.equal(formatQty('en', 1234.5), '1,234.5');
assert.equal(formatDate('en', '2026-12-31T20:00:00Z', true), '1 Jan 2027, 01:00');
assert.equal(formatDate('en', '2026-12-25'), '25 Dec 2026');

// 3. Comparison rules on the demo request r101.
const r101 = findRequest('r101');
const ranked = compareOffers(r101.items, offersFor('r101'));
const verdict = Object.fromEntries(ranked.map((offer) => [offer.id, offer.assessment]));
assert.equal(verdict.o1.verdict, 'comparable');
assert.equal(verdict.o2.verdict, 'comparable');
assert.equal(verdict.o3.verdict, 'partial');
assert.equal(verdict.o4.verdict, 'needs_clarification');
assert.ok(verdict.o4.reasons.includes('delivery_unknown'));
assert.deepEqual(ranked.filter((offer) => offer.assessment.cheapest).map((offer) => offer.id), ['o2'],
  'Only the lowest comparable full offer is labelled');
assert.ok(verdict.o3.payableMinor < verdict.o2.payableMinor, 'Fixture: the partial offer is cheaper on paper');
assert.equal(verdict.o3.cheapest, false, 'A partial offer never gets the label');
assert.ok(verdict.o2.hasAnalogs, 'Analogs are flagged');
assert.equal(ranked.at(-1).id, 'o3', 'Partial offers are ranked after full ones');
// Other quantity → needs clarification, no label even if cheaper.
const fewer = assessOffer(r101.items, { ...offersFor('r101')[0].version,
  lines: offersFor('r101')[0].version.lines.map((l) => ({ ...l, qty: l.qty - 1 })) });
assert.equal(fewer.verdict, 'needs_clarification');
assert.ok(fewer.reasons.includes('qty_differs'));
// A single comparable offer is not labelled "cheapest": there is nothing to compare with.
assert.equal(compareOffers(r101.items, [offersFor('r101')[0]])[0].assessment.cheapest, false);

// 4. Visibility in the fixture: the demo supplier sees only its own offers; contacts are fictional.
for (const id of demoSupplierOfferIds) assert.match(offers.find((offer) => offer.id === id).supplier.ru, /Альфа/);
for (const offer of offers) {
  assert.match(offer.contact.email, /@example\.invalid$/, 'Demo e-mails must use a reserved domain');
  assert.match(offer.contact.phone, /^\+7 700 000 00 \d\d$/, 'Demo phones must be obviously fictional');
}

// Notifications carry only the event, the request number and the category: no company, person, phone or price.
for (const notice of notices) {
  assert.ok(findRequest(notice.requestId), `${notice.id}: request exists`);
  for (const lang of LANGS) {
    const line = pushLine(lang, notice, (key) => dictionaries[lang][key]);
    const text = line.title + ' ' + line.body;
    assert.ok(line.title.trim() && line.body.includes(findRequest(notice.requestId).publicNo), `${notice.id} ${lang}: event and request number`);
    for (const offer of offers) assert.ok(!text.includes(offer.supplier[lang]) && !text.includes(offer.contact.phone), `${notice.id} ${lang}: no supplier or contact`);
    // The request number looks like digits to the contact check, so it is taken out first.
    assert.equal(containsContacts(text.replace(findRequest(notice.requestId).publicNo, '')), false, `${notice.id} ${lang}: no contacts`);
    assert.doesNotMatch(text, /₸/, `${notice.id} ${lang}: no prices`);
  }
}

// Photos: only JPG, PNG and WebP up to 10 MB; demo photos exist; every analog line says what is offered instead.
assert.equal(checkPhoto('image/jpeg', 1024), null);
assert.equal(checkPhoto('image/webp', 10 * 1024 * 1024), null);
assert.equal(checkPhoto('image/png', 10 * 1024 * 1024 + 1), 'errPhotoSize');
for (const type of ['image/svg+xml', 'application/pdf', 'text/html', '']) assert.equal(checkPhoto(type, 10), 'errPhotoType', type);
const demoPhotos = [...requests.flatMap((r) => r.items.flatMap((i) => i.photos ?? [])),
  ...offers.flatMap((o) => Object.values(o.analogs ?? {}).flatMap((a) => a.photos))];
assert.ok(demoPhotos.length >= 3, 'demo photos are used');
for (const src of demoPhotos) assert.ok(existsSync(join(root, 'public', src)), `${src} exists`);
for (const offer of offers) {
  for (const line of offer.version.lines.filter((l) => l.isAnalog)) {
    const analog = offer.analogs?.[line.itemId];
    assert.ok(analog, `${offer.id}/${line.itemId}: an analog line names what is offered instead`);
    for (const lang of LANGS) {
      assert.ok(analog.name[lang].trim(), `${offer.id}/${line.itemId}: analog name in ${lang}`);
      assert.equal(containsContacts(analog.name[lang]), false, `${offer.id}/${line.itemId}: no contacts in the analog name`);
    }
  }
}

// 5. Contacts in free text are refused.
for (const text of ['звоните +7 701 123 45 67', 'mail me a@b.kz', 'www.example.kz', 'сайт shop.kz', 'tg @supplier_kz', 'пишите в вотсап', 'Telegram: alfa_snab', 't.me/alfa', 'alfa собака mail точка kz', 'info (at) shop (dot) kz']) {
  assert.ok(containsContacts(text), text);
}
for (const text of ['Кабель ВВГнг-LS 3×2,5, 500 м', 'ГОСТ 31996-2012', 'Автомат 1P C16 4,5 кА', 'Анкер 10×100, 50 шт', 'Дата поставки — 20.12.2026', 'Оплата по факту, без предоплаты', 'Кабельные каналы 25×16 мм', 'Цена за штуку']) {
  assert.equal(containsContacts(text), false, text);
}

// 6. Source: no network calls, browser storage, cookies or third-party resources.
const sources = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(tsx?|css|mjs|html)$/.test(name)) sources.push(path);
  }
};
for (const dir of ['app', 'components', 'lib', 'public']) walk(join(root, dir));
const forbidden = [/\bfetch\s*\(/, /XMLHttpRequest/, /localStorage/, /sessionStorage/, /document\.cookie/, /sendBeacon/,
  /next\/font\/google/, /https?:\/\/(?!localhost)/];
// The one exception: the theme choice, only under the key 'tap-theme' and only in components/Theme.tsx.
const themeStorage = /localStorage\.(getItem\('tap-theme'\)|setItem\('tap-theme', next\))/g;
for (const path of sources) {
  let text = readFileSync(path, 'utf8');
  if (relative(root, path).replace(/\\/g, '/') === 'components/Theme.tsx') text = text.replace(themeStorage, 'THEME_CHOICE');
  for (const pattern of forbidden) assert.doesNotMatch(text, pattern, `${relative(root, path)}: ${pattern}`);
}

// 7. Built pages (if `next build` ran): both languages, policy and noindex on every page.
const out = join(root, 'out');
if (existsSync(out)) {
  const pages = [];
  const collect = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) collect(path);
      else if (name === 'index.html' && path !== join(out, 'index.html')) pages.push(path);
    }
  };
  collect(out);
  assert.ok(pages.length >= 63, 'Expected every mock-up page in ru, kk and en, got ' + pages.length);
  for (const lang of LANGS) {
    // Sign-in mock-up: password managers can fill it, and it posts nowhere (checked for every page below).
    const login = readFileSync(join(out, lang, 'login', 'index.html'), 'utf8');
    assert.match(login, /autoComplete="current-password"|autocomplete="current-password"/, `${lang}/login: password autocomplete`);
    assert.match(login, /type="password"/, `${lang}/login: password field`);
    assert.ok(existsSync(join(out, lang, 'login', 'reset', 'index.html')), `${lang}/login/reset is built`);
    // Cabinets show which cabinet is open and a sign-out link.
    for (const cabinet of ['buyer', 'supplier']) {
      const cabinetHtml = readFileSync(join(out, lang, cabinet, 'index.html'), 'utf8');
      assert.match(cabinetHtml, /class="cabinet-bar"/, `${lang}/${cabinet}: cabinet bar`);
      assert.ok(cabinetHtml.includes(`href="/${lang}/${cabinet}/notifications/"`), `${lang}/${cabinet}: the bell leads to the notifications`);
      const ntf = readFileSync(join(out, lang, cabinet, 'notifications', 'index.html'), 'utf8');
      assert.match(ntf, /role="switch"/, `${lang}/${cabinet}/notifications: channel switches`);
      assert.ok(ntf.includes(dictionaries[lang].ch_whatsappHint), `${lang}/${cabinet}/notifications: WhatsApp marked for later`);
    }
    for (const path of ['guides', ...guides.map((g) => 'guides/' + g.slug), ...categoryPages.map((p) => 'categories/' + p.code)]) {
      assert.ok(existsSync(join(out, lang, path, 'index.html')), `${lang}/${path} is built`);
    }
    // Design v3: the home page carries the free-for-suppliers banner, leading to the supplier cabinet.
    const home = readFileSync(join(out, lang, 'index.html'), 'utf8');
    assert.match(home, /class="section promo reveal"/, `${lang}/: promo banner`);
    assert.ok(home.includes(dictionaries[lang].appTitle.replace(/'/g, '&#x27;')) || home.includes(dictionaries[lang].appTitle), `${lang}/: app banner title`);
    assert.match(home, /id="app-steps"[\s\S]*data-os="ios"[\s\S]*data-os="android"/, `${lang}/: app banner has install steps for iOS and Android`);
  assert.ok(home.includes(dictionaries[lang].appPoint3), `${lang}/: app banner states the beta terms`);
  assert.match(home, /href="#app-steps"/, `${lang}/: app banner button leads to the install steps`);
    // Photos and analogs on the built pages.
    const buyerR101 = readFileSync(join(out, lang, 'buyer', 'requests', 'r101', 'index.html'), 'utf8');
    assert.ok(buyerR101.includes('/demo/breaker-request.svg') && buyerR101.includes('/demo/breaker-analog.svg'), `${lang}/buyer/r101: buyer photo and analog photo`);
    assert.ok(buyerR101.includes(offers.find((o) => o.id === 'o2').analogs.i2.name[lang]), `${lang}/buyer/r101: the analog name is shown`);
    assert.ok(readFileSync(join(out, lang, 'supplier', 'requests', 'r201', 'index.html'), 'utf8').includes('/demo/led-panel-request.svg'), `${lang}/supplier/r201: the supplier sees the buyer's photo`);
    assert.match(readFileSync(join(out, lang, 'buyer', 'new', 'index.html'), 'utf8'), /type="file" accept="image\/jpeg,image\/png,image\/webp"/, `${lang}/buyer/new: photo input`);
    // Public pages show only totals: no request titles, buyers or budgets.
    for (const path of ['', 'guides', ...categoryPages.map((p) => 'categories/' + p.code)]) {
      const html = readFileSync(join(out, lang, path, 'index.html'), 'utf8');
      for (const request of requests) {
        assert.ok(!html.includes(request.title[lang]), `${lang}/${path}: request title ${request.id} on a public page`);
      }
    }
  }
  for (const path of pages) {
    const html = readFileSync(path, 'utf8');
    const lang = relative(out, path).split(/[\\/]/)[0];
    assert.doesNotMatch(html, /(src|href)="https?:\/\//, `${relative(out, path)}: third-party resource`);
    if (!LANGS.includes(lang)) continue; // Next.js default 404 page
    assert.match(html, new RegExp(`<html lang="${lang}"`), `${relative(out, path)}: lang`);
    // Language choice is a pop-up: a closed toggle and a hidden list linking to the page in all three languages.
    assert.match(html, /class="lang-toggle" aria-expanded="false"/, `${relative(out, path)}: language toggle`);
    assert.match(html, /class="lang-list" hidden=""/, `${relative(out, path)}: language list hidden`);
    for (const other of LANGS) assert.match(html, new RegExp(`hrefLang="${other}"|hreflang="${other}"`), `${relative(out, path)}: link to ${other}`);
    assert.match(html, /http-equiv="Content-Security-Policy"/, `${relative(out, path)}: CSP`);
    assert.match(html, /form-action 'none'/, `${relative(out, path)}: forms post nowhere`);
    assert.match(html, /<meta name="robots" content="noindex, nofollow"/, `${relative(out, path)}: noindex`);
    assert.doesNotMatch(html, /(src|href)="https?:\/\//, `${relative(out, path)}: third-party resource`);
    // Installable app: every page links the manifest and the iPhone icon, the policy allows the service worker.
    assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest"/, `${relative(out, path)}: manifest`);
    assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon.png"/, `${relative(out, path)}: apple icon`);
    assert.match(html, /worker-src 'self'; manifest-src 'self'/, `${relative(out, path)}: CSP for the app`);
    assert.match(html, /script-src 'self' 'unsafe-inline'; style-src/, `${relative(out, path)}: blob: is allowed for image previews only`);
    assert.match(html, /img-src 'self' data: blob:;/, `${relative(out, path)}: local photo previews`);
    assert.match(html, /viewport-fit=cover/, `${relative(out, path)}: viewport under the notch`);
  }
  for (const file of ['sw.js', 'start.js', 'offline.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png']) {
    assert.ok(existsSync(join(out, file)), `out/${file} is built`);
  }
  console.log(`Built pages checked: ${pages.length}`);
} else {
  console.log('Built pages: NOT CHECKED (run `npm run build` first)');
}

// 8. Installable app (PWA): manifest, icons and what the service worker caches.
const manifest = JSON.parse(readFileSync(join(root, 'public', 'manifest.webmanifest'), 'utf8'));
assert.equal(manifest.display, 'standalone');
assert.equal(manifest.scope, '/');
assert.ok(manifest.start_url.startsWith('/'), 'start_url is on this site');
const pngSize = (file) => { const b = readFileSync(join(root, 'public', file)); assert.equal(b.toString('hex', 1, 4), '504e47', `${file} is a PNG`); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
for (const icon of manifest.icons) {
  if (icon.type === 'image/svg+xml') {
    // The scalable logo: a plain drawing, no scripts and no links to other sites.
    const svg = readFileSync(join(root, 'public', icon.src.slice(1)), 'utf8');
    assert.ok(svg.startsWith('<svg') && !/<script|href=|on\w+=/i.test(svg), `${icon.src}: plain SVG`);
    continue;
  }
  const [w, h] = pngSize(icon.src.slice(1));
  assert.equal(`${w}x${h}`, icon.sizes, `${icon.src}: size`);
}
// Product name and default theme: Offerme, light first (a theme chosen in the profile settings switches it).
assert.equal(manifest.short_name, 'Offerme');
assert.equal(manifest.theme_color, '#f4f7fb');
assert.doesNotMatch(JSON.stringify(manifest), /Р[ -¿Ђ-Џђ-џ]|вЂ/, 'manifest text is not double-encoded');
assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'), 'maskable 512 icon');
assert.ok(manifest.icons.some((i) => i.sizes === '192x192' && i.purpose === 'any'), '192 icon');
assert.deepEqual(pngSize('icons/apple-touch-icon.png'), [180, 180]);

// The service worker on stand-ins for the browser: it caches only this site's GET responses,
// never form data or other hosts, serves the saved copy without a network and the offline page for unknown pages.
{
  const store = new Map();
  const cache = { put: async (req, res) => store.set(typeof req === 'string' ? req : req.url, res), addAll: async (urls) => urls.forEach((u) => store.set('https://app.test' + u, ok('shell ' + u))) };
  const ok = (body) => ({ ok: true, type: 'basic', body, clone() { return this; } });
  let online = true;
  const listeners = {};
  const opened = [];
  const self = { location: { origin: 'https://app.test' }, addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [], openWindow: async (url) => { opened.push(url); } } };
  const caches = {
    open: async () => cache, keys: async () => ['old', 'tap-mockup-v8'], delete: async (key) => { assert.equal(key, 'old'); return true; },
    match: async (req, opts) => { const url = typeof req === 'string' ? 'https://app.test' + req : req.url; return store.get(opts?.ignoreSearch ? url.split('?')[0] : url); },
  };
  const fetch = async (req) => { if (!online) throw new TypeError('offline'); return ok('net ' + req.url); };
  new Function('self', 'caches', 'fetch', 'Response', readFileSync(join(root, 'public', 'sw.js'), 'utf8'))(self, caches, fetch, { error: () => 'error' });
  const run = async (type, extra = {}) => { let result; let wait; listeners[type]({ ...extra, waitUntil: (p) => { wait = p; }, respondWith: (p) => { result = p; } }); await wait; return result && (await result); };
  await run('install');
  assert.ok(store.has('https://app.test/offline.html') && store.has('https://app.test/ru/'), 'install saves the start pages and the offline page');
  await run('activate');
  const req = (url, method = 'GET', mode = 'navigate') => ({ url, method, mode });
  assert.equal(await run('fetch', { request: req('https://app.test/ru/buyer/', 'POST') }), undefined, 'POST is not handled');
  assert.equal(await run('fetch', { request: req('https://other.test/x.js') }), undefined, 'other hosts are not handled');
  assert.equal((await run('fetch', { request: req('https://app.test/ru/guides/') })).body, 'net https://app.test/ru/guides/', 'network first');
  online = false;
  assert.equal((await run('fetch', { request: req('https://app.test/ru/guides/?x=1') })).body, 'net https://app.test/ru/guides/', 'saved copy without a network');
  assert.equal((await run('fetch', { request: req('https://app.test/kk/buyer/') })).body, 'shell /offline.html', 'offline page for a page never opened');
  assert.equal(await run('fetch', { request: req('https://app.test/data.txt', 'GET', 'no-cors') }), 'error', 'a missing file fails as usual');
  assert.ok(![...store.keys()].some((k) => !k.startsWith('https://app.test/')), 'nothing from other hosts is saved');
  // A tap on a notification opens only a page of this site.
  const tap = (url) => run('notificationclick', { notification: { close() {}, data: { url } } });
  await tap('/ru/supplier/requests/r101/');
  await tap('https://evil.test/x');
  await tap('//evil.test/x');
  assert.deepEqual(opened, ['https://app.test/ru/supplier/requests/r101/', 'https://app.test/', 'https://app.test/'], 'notification taps stay on this site');
}

// 9. Preview on Vercel: security headers, closed to search engines, mock-ups only.
{
  const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  const all = vercel.headers.find((rule) => rule.source === '/(.*)').headers;
  const header = (key) => all.find((h) => h.key === key)?.value ?? '';
  assert.match(header('Content-Security-Policy'), /default-src 'self'.*img-src 'self' data: blob:.*connect-src 'self'.*frame-ancestors 'none'/, 'CSP header');
  assert.doesNotMatch(header('Content-Security-Policy'), /https?:|\*/, 'CSP allows no other hosts');
  assert.match(header('X-Robots-Tag'), /noindex/, 'preview is not indexed');
  for (const key of ['Referrer-Policy', 'X-Content-Type-Options', 'X-Frame-Options', 'Permissions-Policy', 'Strict-Transport-Security']) assert.ok(header(key), key);
  assert.match(header('Permissions-Policy'), /geolocation=\(\)/, 'no geolocation');
  assert.match(vercel.buildCommand, /npm test/, 'Vercel publishes only after the tests pass');
  assert.match(readFileSync(join(root, 'public', 'robots.txt'), 'utf8'), /Disallow: \//, 'robots.txt closes the preview');
  // The trilingual 404 page replaces the default English one.
  const notFound = readFileSync(join(out, '404.html'), 'utf8');
  for (const text of ['Страница не найдена', 'Бет табылмады', 'Page not found']) assert.ok(notFound.includes(text), `404: ${text}`);
  assert.ok(!notFound.includes('This page could not be found'), '404: not the default Next.js page');
  // Fonts come from this site, with their licence; Kazakh headings use Inter (Unbounded has no Kazakh letters).
  for (const face of ['inter', 'unbounded']) {
    assert.ok(existsSync(join(root, 'public', 'fonts', `${face}-OFL.txt`)), `${face} licence`);
    for (const subset of ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext']) assert.ok(existsSync(join(root, 'public', 'fonts', `${face}-${subset}.woff2`)), `${face}-${subset}`);
  }
  const css = readFileSync(join(root, 'app', 'globals.css'), 'utf8');
  assert.match(css, /:root:lang\(kk\) \{ --font-display: "TAP Inter"/, 'Kazakh headings in Inter');
  assert.ok(existsSync(join(out, 'favicon.ico')), 'favicon.ico');
  // Every page starts in the light theme, has no theme button in the header and carries the Offerme logo.
  for (const lang of ['ru', 'kk', 'en']) {
    const home = readFileSync(join(out, lang, 'index.html'), 'utf8');
    assert.match(home, /<html lang="(ru|kk|en)">/, `${lang}: light by default`);
    assert.ok(!home.includes('theme-toggle'), `${lang}: the theme is chosen in the profile settings, not in the header`);
    for (const role of ['buyer', 'supplier']) {
      const settings = readFileSync(join(out, lang, role, 'settings', 'index.html'), 'utf8');
      assert.equal((settings.match(/type="radio"/g) ?? []).length, 3, `${lang}/${role}/settings: light, dark and device themes`);
    }
    assert.match(home, /class="logo-word">Offer<span class="logo-me">me<\/span>/, `${lang}: Offerme logo`);
    assert.ok(!home.includes('TAP B2B'), `${lang}: no old product name`);
    // The public catalogue lists every section and only counts of open requests, never their titles.
    const catalogPage = readFileSync(join(out, lang, 'catalog', 'index.html'), 'utf8');
    assert.equal((catalogPage.match(/role="tab"/g) ?? []).length, catalog.length, `${lang}/catalog: a tab per section`);
    assert.equal((catalogPage.match(/role="tabpanel"/g) ?? []).length, catalog.length, `${lang}/catalog: a panel per section, in the page without scripts`);
    assert.equal((catalogPage.match(/class="cat-tile( has-open)?"/g) ?? []).length, catalogItemCount, `${lang}/catalog: a tile per category`);
    for (const request of requests) assert.ok(!catalogPage.includes(request.title[lang]), `${lang}/catalog: request ${request.id} title is not public`);
    assert.ok(catalogPage.includes(`/${lang}/supplier/?cat=cables`), `${lang}/catalog: categories link to the filtered supplier feed`);
    assert.ok(catalogPage.includes(`/${lang}/supplier/?cat=svc_freight`), `${lang}/catalog: service categories link to the feed too`);
    assert.equal((catalogPage.match(/class="kind-switch"/g) ?? []).length, 1, `${lang}/catalog: a goods / services switch`);
  }
}

console.log(`TAP mock-up checks passed: ${ruKeys.length} text keys in ru, kk and en, comparison rules, no data sending or storage, installable app.`);
