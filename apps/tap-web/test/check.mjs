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
import { cities, citiesOf, defaultCity, regions } from '../lib/cities.ts';
import { notices, pushLine } from '../lib/notifications.ts';
import { priceRange, researchModels, researchPrices, researchSpec } from '../lib/research.ts';
import { approvals, guidePrice, listBudget, listItems, offerLines, pastFigures, pastGoods } from '../lib/preparation.ts';
import { decide } from '../lib/decision.ts';
import { build as buildFront } from '../scripts/front.mjs';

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

// Where the service works (TAP-087): all of Kazakhstan. The city choice lists regions and cities, and one note in three
// languages says so; no other text names a city.
for (const lang of LANGS) {
  for (const [key, text] of Object.entries(dictionaries[lang])) {
    if (key === 'regionOnly') continue;
    assert.doesNotMatch(text, /Актоб|Ақтөбе|Aktobe|Актюбинск/, `${lang}.${key}: only the region note names the place`);
  }
}
assert.match(dictionaries.ru.regionOnly, /по всему Казахстану/);
assert.match(dictionaries.kk.regionOnly, /бүкіл Қазақстан/);
assert.match(dictionaries.en.regionOnly, /across Kazakhstan/);
assert.deepEqual([regions.length, cities.length, regions[0].code], [17, 90, 'aktobe_region']);
assert.deepEqual(citiesOf(null).map((city) => city.code), ['astana', 'almaty', 'shymkent']);
assert.ok(regions.every((region) => citiesOf(region.code).length > 1));
assert.equal(defaultCity.code, 'aktobe');

// Ordinary hyphens (TAP-026): no long dash or en dash in any text the site shows.
for (const lang of LANGS) {
  for (const [key, text] of Object.entries(dictionaries[lang])) assert.doesNotMatch(text, /[—–]/, `${lang}.${key}: an ordinary hyphen, not a long dash`);
}
for (const file of ['lib/content.ts', 'lib/data.ts', 'lib/catalog.ts', 'lib/i18n.ts']) {
  assert.doesNotMatch(readFileSync(join(root, file), 'utf8'), /[—–]/, `${file}: no long dashes`);
}
assert.doesNotMatch(dictionaries.ru.eyebrow + dictionaries.kk.eyebrow + dictionaries.en.eyebrow, /бета|beta/i, 'no "beta" in the home eyebrow');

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
// Offers line by line (TAP-177): only what the recommendation counts is "counted"; an answer that is missing is never a match.
{
  const { lineRows } = await import('../lib/offer-lines.ts');
  const rows = lineRows(requests.find((x) => x.id === 'r101').items, offers.filter((x) => x.requestId === 'r101'));
  assert.deepEqual(rows.map((x) => [x.offerId, x.line.itemId, x.fit, x.out]), [
    ['o1', 'i1', 'asked', null], ['o2', 'i1', 'asked', null], ['o3', 'i1', 'asked', null], ['o4', 'i1', 'asked', 'delivery'],
    ['o1', 'i2', 'asked', null], ['o2', 'i2', 'ask', 'analog'], ['o4', 'i2', 'asked', 'delivery']]);
  assert.equal(rows[0].sumMinor, 30_160_000);
  assert.equal(rows[1].sumMinor, 500 * 58_500, 'no VAT is added for a supplier who does not pay it');
}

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

// The research (TAP-116): the median only from five prices on; every line has an answer or says that there is none.
assert.deepEqual(priceRange(researchPrices.map((x) => x.priceMinor)), { count: 5, minMinor: 43_000, maxMinor: 49_000, medianMinor: 45_500 });
assert.equal(priceRange([3, 1, 2]).medianMinor, null);
for (const row of researchSpec) {
  assert.equal(row.answers.length, researchModels.length);
  for (const answer of row.answers) assert.equal(answer.state === 'unknown', !answer.value, `${row.name.en}: no value without an answer`);
}
// The front page and the plans are the site's own (TAP-188): the same words, the same rules.
{
  const made = buildFront(), own = (...path) => readFileSync(join(root, ...path), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(own('lib', 'front.ts'), made.ts, 'lib/front.ts differs from apps/landing: run scripts/front.mjs');
  assert.equal(own('app', 'site.css'), made.css, 'app/site.css differs from apps/landing: run scripts/front.mjs');
  assert.doesNotMatch(made.ts, /data-i18n|\/app\/|https?:|<script|<form|<input/, 'the front page of the mock-ups keeps to the mock-ups');
}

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
// No exceptions: with one light theme (TAP-040) the mock-ups keep nothing in the browser.
for (const path of sources) {
  const text = readFileSync(path, 'utf8');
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
  assert.ok(pages.length >= 114, 'Expected every mock-up page in ru, kk and en, got ' + pages.length);
  for (const lang of LANGS) {
    // Sign-in mock-up: password managers can fill it, and it posts nowhere (checked for every page below).
    const login = readFileSync(join(out, lang, 'login', 'index.html'), 'utf8');
    assert.match(login, /autoComplete="current-password"|autocomplete="current-password"/, `${lang}/login: password autocomplete`);
    assert.match(login, /type="password"/, `${lang}/login: password field`);
    assert.ok(existsSync(join(out, lang, 'login', 'reset', 'index.html')), `${lang}/login/reset is built`);
    // The side menu of a cabinet (TAP-182) says which one is open and leads to notifications, settings, the other cabinet and sign-out.
    for (const cabinet of ['buyer', 'supplier']) {
      assert.match(readFileSync(join(out, lang, cabinet, 'analytics', 'index.html'), 'utf8'), /class="bars"/, `${lang}/${cabinet}/analytics is built`);
      const cabinetHtml = readFileSync(join(out, lang, cabinet, 'index.html'), 'utf8');
      const other = cabinet === 'buyer' ? 'supplier' : 'buyer';
      const start = cabinetHtml.indexOf('class="cabinet-side"');
      assert.ok(start > cabinetHtml.indexOf('</header>'), `${lang}/${cabinet}: the menu of the cabinet follows the header`);
      const bar = cabinetHtml.slice(start, cabinetHtml.indexOf('<h1', start));
      assert.ok(bar.includes(dictionaries[lang][cabinet === 'buyer' ? 'cabBuyer' : 'cabSupplier']), `${lang}/${cabinet}: the open cabinet in the bar`);
      for (const to of [`${cabinet}/notifications/`, `${cabinet}/analytics/`, `${cabinet}/settings/`, `${other}/home/`, `login/?role=${cabinet}`]) {
        assert.ok(bar.includes(`href="/${lang}/${to}"`), `${lang}/${cabinet}: ${to} in the side menu`);
      }
      // The other cabinet is named in words (TAP-182).
      assert.ok(bar.includes(`class="side-switch" href="/${lang}/${other}/home/"`) && bar.includes(dictionaries[lang][other === 'buyer' ? 'cabBuyer' : 'cabSupplier']), `${lang}/${cabinet}: the way to the other cabinet`);
      // The cabinet of /app (TAP-056): sections with the current one marked, the home page with things to do.
      const menuOf = (html) => html.slice(html.indexOf('class="cabinet-menu"'), html.indexOf('</nav>', html.indexOf('class="cabinet-menu"')));
      const first = readFileSync(join(out, lang, cabinet, 'home', 'index.html'), 'utf8');
      for (const to of cabinet === 'buyer' ? ['home/', '', 'suppliers/', 'history/', 'analytics/', 'settings/'] : ['home/', '', 'offers/', 'saved/', 'analytics/', 'settings/']) assert.ok(menuOf(first).includes(`href="/${lang}/${cabinet}/${to}"`), `${lang}/${cabinet}: ${to || 'list'} in the menu`);
      assert.match(menuOf(first), new RegExp(`href="/${lang}/${cabinet}/home/" aria-current="page"`), `${lang}/${cabinet}: home is current`);
      assert.equal(menuOf(first).split('<li').length - 1, 6, `${lang}/${cabinet}: the sections of the site (TAP-177)`);
      assert.equal(menuOf(first).split('aria-current').length, 2, `${lang}/${cabinet}: one current section`);
      assert.match(first, /<li class="todo">/, `${lang}/${cabinet}: something to do`);
      const ntf = readFileSync(join(out, lang, cabinet, 'notifications', 'index.html'), 'utf8');
      assert.match(ntf, /role="switch"/, `${lang}/${cabinet}/notifications: channel switches`);
      assert.ok(ntf.includes(dictionaries[lang].ch_whatsappHint), `${lang}/${cabinet}/notifications: WhatsApp marked for later`);
    }
    for (const path of ['guides', ...guides.map((g) => 'guides/' + g.slug), ...categoryPages.map((p) => 'categories/' + p.code)]) {
      assert.ok(existsSync(join(out, lang, path, 'index.html')), `${lang}/${path} is built`);
    }
    // Design v3: the home page carries the free-for-suppliers banner, leading to the supplier cabinet.
    const home = readFileSync(join(out, lang, 'index.html'), 'utf8');
    // A website first (TAP-026): no app banner, no install button, no Home link (the logo leads home).
    assert.ok(!home.includes('section promo') && !home.includes('app-steps'), `${lang}/: no app banner`);
    assert.ok(!/class="install|install-hint|beforeinstallprompt/.test(home), `${lang}/: no install button`);
    assert.ok(!/<nav[^>]*class="nav[\s\S]*?href="\/${lang}\/"[^>]*>[^<]/.test(home.split('</nav>')[0]), `${lang}/: no Home link in the menu`);
    assert.ok(home.includes(dictionaries[lang].regionOnly), `${lang}/: the footer says where the service works`);
    assert.match(readFileSync(join(out, lang, 'buyer', 'requests', 'r101', 'index.html'), 'utf8'), /aria-current="step"[\s\S]*href="#offers"[\s\S]*id="offers"/, `${lang}: the way of a request leads to the offers`);
    // The site of today (TAP-188): the product window, five steps, two ways in, three requests without titles, the plans.
    const front = home.slice(home.indexOf('class="front"'), home.indexOf('</main>'));
    assert.equal((front.match(/<ol class="process"[\s\S]*?<\/ol>/)?.[0].match(/<li>/g) ?? []).length, 5, `${lang}/: five steps`);
    assert.equal((front.match(/<div class="grid2">[\s\S]*?<\/div>/)?.[0].match(/class="feature"/g) ?? []).length, 2, `${lang}/: two ways in`);
    assert.equal((front.match(/data-now-list>[\s\S]*?<\/section>/)?.[0].match(/class="feature"/g) ?? []).length, 3, `${lang}/: three requests`);
    for (const request of requests) assert.ok(!front.includes(request.title[lang]), `${lang}/: request ${request.id} title is not public`);
    assert.match(front, /data-desk-turn hidden/, `${lang}/: the button of the window waits for scripts`);
    const plans = readFileSync(join(out, lang, 'pricing', 'index.html'), 'utf8');
    assert.equal((plans.match(/<article class="price[ "]/g) ?? []).length, 3, `${lang}/pricing: three plans`);
    const research = readFileSync(join(out, lang, 'buyer', 'research', 'index.html'), 'utf8');
    for (const key of ['rsMedian', 'eq_unconfirmed', 'eq_unknown', 'rsEqNotice']) assert.ok(research.includes(dictionaries[lang][key].replaceAll('"', '&quot;')), `${lang}/buyer/research: ${key}`);
    // The purchase preparation (TAP-125): a list, approvals and the history, each in the menu and on a page of its own.
    for (const key of ['rqPhrase', 'rqMissingWhat', 'rgOpen']) assert.ok(research.includes(dictionaries[lang][key]), `${lang}/buyer/research: ${key}`);
    const listPage = readFileSync(join(out, lang, 'buyer', 'research', 'list', 'index.html'), 'utf8');
    assert.ok(listPage.includes(dictionaries[lang].rgWithout.replace('{x}', listItems[2].name[lang])), `${lang}: an item without prices is named beside the sum`);
    const approvalPage = readFileSync(join(out, lang, 'buyer', 'approvals', 'index.html'), 'utf8');
    for (const key of ['apApprove', 'apReturn', 'apRemarkHint', 'apInside']) assert.ok(approvalPage.includes(dictionaries[lang][key]), `${lang}/buyer/approvals: ${key}`);
    const historyPage = readFileSync(join(out, lang, 'buyer', 'history', 'index.html'), 'utf8');
    for (const key of ['rhPastOnly', 'rhUnknown', 'rhLowest']) assert.ok(historyPage.includes(dictionaries[lang][key]), `${lang}/buyer/history: ${key}`);
    // TAP-137: the preparation and the approvals open from "Purchases", own suppliers from "Company".
    const list = readFileSync(join(out, lang, 'buyer', 'index.html'), 'utf8');
    for (const path of ['research', 'approvals']) assert.ok(list.includes(`href="/${lang}/buyer/${path}/"`), `${lang}: ${path} from the purchases`);
    assert.ok(readFileSync(join(out, lang, 'buyer', 'settings', 'index.html'), 'utf8').includes(`href="/${lang}/buyer/suppliers/"`), `${lang}: own suppliers from the company`);
    for (const path of ['', 'saved', 'offers']) assert.ok(readFileSync(join(out, lang, 'supplier', path, 'index.html'), 'utf8').includes(`href="/${lang}/supplier/${path && path + '/'}" aria-current="page"`), `${lang}/supplier/${path}: its own section of the menu`);
    // Six stages on every page of the way (TAP-177); a request made without a preparation shows the market as skipped.
    for (const [path, at] of [['requests/r101', 3], ['requests/r101/decision', 4], ['research', 2]]) {
      const html = readFileSync(join(out, lang, 'buyer', ...path.split('/'), 'index.html'), 'utf8');
      const track = html.slice(html.indexOf('<ol class="track">'), html.indexOf('</ol>', html.indexOf('<ol class="track">')));
      assert.equal(track.split('<li').length - 1, 6, `${lang}/${path}: six stages`);
      assert.equal(track.slice(0, track.indexOf('aria-current="step"')).split('<li').length - 1, at, `${lang}/${path}: stage ${at}`);
      assert.equal(track.includes(dictionaries[lang].stageSkipped), at > 2, `${lang}/${path}: the market is skipped, not done`);
    }
    const closedPage = readFileSync(join(out, lang, 'buyer', 'requests', 'r103', 'index.html'), 'utf8');
    assert.equal(closedPage.split('class="is-skipped"').length - 1, 4, `${lang}/r103: closed without offers, nothing was chosen or approved`);
    const work = readFileSync(join(out, lang, 'buyer', 'requests', 'r101', 'index.html'), 'utf8');
    for (const key of ['asHead', 'asPerson', 'asAnalogsOut', 'viewSellers', 'viewLines', 'viewPrices', 'lnOut_analog', 'lnOut_delivery']) assert.ok(work.includes(dictionaries[lang][key]), `${lang}/buyer/r101: ${key}`);
    const decisionPage = readFileSync(join(out, lang, 'buyer', 'requests', 'r101', 'decision', 'index.html'), 'utf8');
    for (const key of ['dc_cheapest', 'dc_single', 'dc_fastest', 'dcWhy_cheapest', 'dcRiskMany', 'dcSave']) assert.ok(decisionPage.includes(dictionaries[lang][key]), `${lang}/decision: ${key}`);
    const compared = readFileSync(join(out, lang, 'buyer', 'requests', 'r101', 'index.html'), 'utf8');
    for (const key of ['tmWarranty', 'tmKit', 'tmReturn', 'tmDocuments', 'eqTitle', 'eq_unconfirmed']) assert.ok(compared.includes(dictionaries[lang][key]), `${lang}/buyer/r101: ${key}`);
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
    const inCabinet = /[\\/](buyer|supplier)[\\/]/.test(relative(out, path));
    // Account menu (TAP-037): a closed toggle and a hidden panel in a cabinet; a guest has two plain links instead (TAP-188).
    if (inCabinet) {
      assert.match(html, /class="acc-toggle[^"]*" aria-expanded="false"/, `${relative(out, path)}: account menu toggle`);
      assert.match(html, /class="acc-panel" role="region"[^>]* hidden=""/, `${relative(out, path)}: account menu hidden`);
    } else assert.ok(html.includes('class="acc acc-guest"') && !html.includes('acc-panel'), `${relative(out, path)}: the links of a guest`);
    // "Create a request" in the header only for a signed-in company: in the mock-up, only on cabinet pages.
    // A guest's "Create a request" goes through sign-in, which then opens the form.
    if (!inCabinet) assert.doesNotMatch(html, /href="\/(ru|kk|en)\/buyer\/new\/"/, `${relative(out, path)}: "Create a request" goes through sign-in for a guest`);
    assert.equal(html.includes('header-cta'), inCabinet,`${relative(out, path)}: header "Create a request" ${inCabinet ? 'in a cabinet' : 'hidden from guests'}`);
    for (const other of LANGS) assert.match(html, new RegExp(`hrefLang="${other}"|hreflang="${other}"`), `${relative(out, path)}: link to ${other}`);
    assert.match(html, /http-equiv="Content-Security-Policy"/, `${relative(out, path)}: CSP`);
    assert.match(html, /form-action 'none'/, `${relative(out, path)}: forms post nowhere`);
    assert.match(html, /<meta name="robots" content="noindex, nofollow"/, `${relative(out, path)}: noindex`);
    assert.doesNotMatch(html, /(src|href)="https?:\/\//, `${relative(out, path)}: third-party resource`);
    // A website, not an installable app (TAP-026): no manifest and no home-screen app settings.
    assert.doesNotMatch(html, /rel="manifest"|apple-mobile-web-app|manifest-src/, `${relative(out, path)}: no app manifest`);
    assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon.png"/, `${relative(out, path)}: bookmark icon`);
    assert.doesNotMatch(html, /[\u2014\u2013]/, `${relative(out, path)}: an ordinary hyphen, not a long dash`);
    assert.match(html, /script-src 'self' 'unsafe-inline'; style-src/, `${relative(out, path)}: blob: is allowed for image previews only`);
    assert.match(html, /img-src 'self' data: blob:;/, `${relative(out, path)}: local photo previews`);
  }
  for (const file of ['sw.js', 'start.js', 'icons/icon-192.png', 'icons/apple-touch-icon.png']) assert.ok(existsSync(join(out, file)), `out/${file} is built`);
  for (const file of ['offline.html', 'manifest.webmanifest']) assert.ok(!existsSync(join(out, file)), `out/${file} is gone with the app`);
  console.log(`Built pages checked: ${pages.length}`);
} else {
  console.log('Built pages: NOT CHECKED (run `npm run build` first)');
}

// 7b. The best way to buy (TAP-130): checked by hand on r101. An unknown delivery and an equivalent nobody accepted do not count.
{
  const sums = (rules) => { const { ways } = decide(r101.items, offersFor('r101'), rules); return ['cheapest', 'single', 'fastest'].map((k) => ways[k] && [ways[k].totalMinor, ways[k].days, ways[k].shares.map((x) => x.offer.id).join('+')]); };
  assert.deepEqual(sums({ maxDays: null, analogs: false }), [[381_440_00, 3, 'o1+o3'], [402_440_00, 3, 'o1'], [381_440_00, 3, 'o1+o3']]);
  assert.deepEqual(sums({ maxDays: null, analogs: true }), [[356_600_00, 5, 'o2+o3'], [368_500_00, 5, 'o2'], [381_440_00, 3, 'o1+o3']]);
  assert.deepEqual(sums({ maxDays: 2, analogs: true }), [null, null, null]);
}

// 7a. The rules of the preparation are those of the site (TAP-125).
assert.equal(guidePrice([]), null, 'no price is not zero');
assert.equal(guidePrice([100, 200, 600]), 300, 'under five prices: the average');
assert.equal(guidePrice([1, 2, 3, 4, 1000]), 3, 'five prices: the median');
assert.deepEqual([listBudget(listItems).totalMinor, listBudget(listItems).priced, listBudget(listItems).without.map((x) => x.id)], [45_500 * 600 + 191_000 * 40, 2, ['l3']]);
assert.ok(offerLines.every((x) => !x.guess || listItems.find((item) => item.id === x.guess).unit === x.unit), 'a line is suggested only for the same unit');
assert.deepEqual(pastFigures(pastGoods[0].purchases), { lastMinor: 43_600, lowestMinor: 40_000, meanMinor: 41_533, changePct: 9 }, 'a price on unknown terms is not compared');
assert.equal(approvals.filter((x) => x.outcome === 'returned' && !x.remark).length, 0, 'a return always has a remark');

// 8. Icons and the end of the earlier app (TAP-026).
const pngSize = (file) => { const b = readFileSync(join(root, 'public', file)); assert.equal(b.toString('hex', 1, 4), '504e47', `${file} is a PNG`); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
assert.deepEqual(pngSize('icons/apple-touch-icon.png'), [180, 180]);
assert.deepEqual(pngSize('icons/icon-192.png'), [192, 192]);
{
  const svg = readFileSync(join(root, 'public', 'icons', 'logo.svg'), 'utf8');
  assert.ok(svg.startsWith('<svg') && !/<script|href=|on\w+=/i.test(svg), 'logo.svg: plain SVG');
}
// The service worker left for browsers that installed the earlier app: it deletes every saved copy, unregisters
// itself and reloads open tabs. It handles no requests.
{
  const listeners = {};
  const deleted = [];
  const navigated = [];
  let unregistered = false;
  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting: async () => {},
    registration: { unregister: async () => { unregistered = true; return true; } },
    clients: { matchAll: async () => [{ url: 'https://app.test/ru/', navigate: (url) => navigated.push(url) }] },
  };
  const caches = { keys: async () => ['tap-mockup-v8', 'tap-mockup-v7'], delete: async (key) => { deleted.push(key); return true; } };
  new Function('self', 'caches', readFileSync(join(root, 'public', 'sw.js'), 'utf8'))(self, caches);
  assert.ok(!listeners.fetch && !listeners.push && !listeners.notificationclick, 'the service worker handles no requests');
  let wait;
  listeners.activate({ waitUntil: (p) => { wait = p; } });
  await wait;
  assert.deepEqual(deleted, ['tap-mockup-v8', 'tap-mockup-v7'], 'saved copies are deleted');
  assert.ok(unregistered, 'the service worker unregisters itself');
  assert.deepEqual(navigated, ['https://app.test/ru/'], 'open tabs reload from the site');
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
  // Design v7 (TAP-047): Inter from this site with its licence; flat colour only, the palette of apps/rfq-web; nothing moves or glows.
  assert.ok(existsSync(join(root, 'public', 'fonts', 'inter-OFL.txt')), 'Inter licence');
  for (const subset of ['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext']) {
    assert.ok(existsSync(join(root, 'public', 'fonts', `inter-${subset}.woff2`)), `inter-${subset}`);
  }
  const css = readFileSync(join(root, 'app', 'globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [pattern, what] of [[/gradient\(/, 'gradients'], [/@keyframes|animation\s*:|animation-/, 'animations'], [/transition\s*:/, 'transitions'],
    [/backdrop-filter/, 'glass blur'], [/background-clip:\s*text/, 'gradient text'], [/scroll-behavior:\s*smooth/, 'smooth scrolling']]) {
    assert.doesNotMatch(css, pattern, `design v7: no ${what}`);
  }
  // The same colours as the site (TAP-092): what the mock-ups share with /app has the same value; nothing is heavier than 720.
const tokens = (text) => new Map([...(text.match(/:root\s*\{[^}]*\}/)?.[0] ?? '').matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const siteTokens = tokens(readFileSync(join(root, '..', 'rfq-web', 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''));
const shared = [...tokens(css)].filter(([name]) => siteTokens.has(name) && !['--font', '--shadow-lg'].includes(name));
assert.ok(shared.length > 20, 'the mock-ups and /app share their palette');
for (const [name, value] of shared) assert.equal(value, siteTokens.get(name), `${name}: the same in the mock-ups and in /app`);
assert.doesNotMatch(css.replace(/@font-face\s*\{[^}]*\}/g, ''), /font-weight:\s*(?:7[3-9]\d|[89]\d\d|bold)/, 'no weight above 720 (TAP-182)');
  assert.doesNotMatch(readFileSync(join(root, 'public', 'icons', 'logo.svg'), 'utf8'), /Gradient/, 'flat logo');
  assert.ok(existsSync(join(out, 'favicon.ico')), 'favicon.ico');
  // One light theme (TAP-040): no dark styles, no theme script or choice. The language sits in the header beside
  // the account menu, a link to the same page in each language. Every page carries the Klick logo.
  assert.doesNotMatch(css, /data-theme|theme-card|theme-choice/, 'no dark theme styles');
  for (const lang of ['ru', 'kk', 'en']) {
    const home = readFileSync(join(out, lang, 'index.html'), 'utf8');
    assert.match(home, /<html lang="(ru|kk|en)">/, `${lang}: html lang`);
    assert.ok(!home.includes('tap-theme') && !home.includes('data-theme'), `${lang}: no theme script`);
    assert.match(home, /<meta name="color-scheme" content="light"\/?>/, `${lang}: light colour scheme only`);
    const header = home.slice(home.indexOf('<header'), home.indexOf('</header>'));
    const picker = header.slice(header.indexOf('class="lang-picker"'), header.indexOf('class="acc '));
    assert.ok(header.indexOf('class="lang-picker"') > 0 && header.indexOf('class="lang-picker"') < header.indexOf('class="acc '), `${lang}: language before the account menu`);
    for (const code of ['ru', 'kk', 'en']) assert.match(picker, new RegExp(`href="/${code}/" hrefLang="${code}"`, 'i'), `${lang}: language link ${code}`);
    assert.match(picker, new RegExp(`href="/${lang}/"[^>]*aria-current="true"`, 'i'), `${lang}: current language marked`);
    const menu = home.slice(home.indexOf('class="acc '), home.indexOf('</header>'));
    assert.equal((menu.match(/aria-pressed=|hrefLang=/gi) ?? []).length, 0, `${lang}: no theme or language in the account menu`);
    assert.match(menu, new RegExp(`href="/${lang}/login/"`), `${lang}: sign-in in the header`);
    assert.match(menu, /#no-account"/, `${lang}: sign-up in the header`);
    for (const role of ['buyer', 'supplier']) {
      const settings = readFileSync(join(out, lang, role, 'settings', 'index.html'), 'utf8');
      assert.equal((settings.match(/type="radio"/g) ?? []).length, 0, `${lang}/${role}/settings: no theme choice`);
    }
    assert.match(home, /<a class="logo" href="[^"]*" aria-label="Klick"><svg class="logo-img"[\s\S]{0,420}klick<i>\.<\/i>/, `${lang}: Klick logo`);
    assert.ok(!/offerme/i.test(home), `${lang}: no old name`);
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

console.log(`TAP mock-up checks passed: ${ruKeys.length} text keys in ru, kk and en, comparison rules, no data sending or storage, a website without an app.`);
