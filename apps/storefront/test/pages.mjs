// HTTP checks for the storefront in front of a running API with published products (npm run seed:demo or smoke data).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const site = new URL(process.env.SMPL_STOREFRONT_URL ?? 'http://127.0.0.1:3020');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(site.hostname), 'Expected a local storefront');

async function get(path, expected = 200) {
  const response = await fetch(new URL(path, site), { redirect: 'manual', signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, expected, `GET ${path}`);
  return { response, text: await response.text() };
}

function nonceOf(response) {
  const policy = response.headers.get('content-security-policy') ?? '';
  const match = policy.match(/'nonce-([^']+)'/);
  assert.ok(match, 'CSP with a nonce');
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /object-src 'none'/);
  return match[1];
}

function assertPage({ response, text }, lang, canonicalPath) {
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(text, new RegExp(`<html lang="${lang}"`));
  const nonce = nonceOf(response);
  for (const [tag] of text.matchAll(/<script\b[^>]*>/g)) {
    if (/type="application\/(ld\+)?json"/.test(tag)) continue;
    assert.ok(tag.includes(`nonce="${nonce}"`), `script without nonce: ${tag}`);
  }
  assert.doesNotMatch(text, /\sstyle="/, 'inline style attributes are blocked by CSP');
  if (canonicalPath) {
    assert.match(text, new RegExp(`<link rel="canonical" href="[^"]*${canonicalPath.replace(/[?]/g, '\\?')}"`));
    assert.match(text, /<link rel="alternate" hrefLang="kk-KZ" href="[^"]*\/kk/);
    assert.match(text, /<link rel="alternate" hrefLang="ru-KZ" href="[^"]*\/ru/);
    assert.match(text, /<link rel="alternate" hrefLang="x-default"/);
  }
}

const catalog = await (await fetch(new URL('/v1/catalog?availability=in-stock', site))).json();
assert.ok(catalog.items.length > 0, 'published products are required');
const product = catalog.items.find((item) => item.seller) ?? catalog.items[0];

// New public JSON endpoints through the gateway origin.
const detail = await (await fetch(new URL(`/v1/products/${product.ref}`, site))).json();
assert.equal(detail.ref, product.ref);
assert.equal(detail.seller.slug, product.seller.slug);
assert.equal((await fetch(new URL(`/v1/products/${randomUUID()}`, site))).status, 404);
assert.equal((await fetch(new URL('/v1/products/not-a-ref', site))).status, 404);
const reputation = await (await fetch(new URL(`/v1/storefronts/${product.seller.slug}/reputation`, site))).json();
assert.ok(['rated', 'insufficient'].includes(reputation.status));
assert.equal((await fetch(new URL(`/v1/storefronts/shop-${'0'.repeat(32)}/reputation`, site))).status, 404);
const availability = await (await fetch(new URL('/v1/categories/availability', site))).json();
assert.ok(Array.isArray(availability) && availability.every((item) => typeof item.availableCount === 'string'));

// Home in both languages.
const home = await get('/ru');
assertPage(home, 'ru', '/ru');
assert.match(home.text, /Всё нужное рядом/);
const homeKk = await get('/kk');
assertPage(homeKk, 'kk', '/kk');
assert.match(homeKk.text, /Қажеттінің бәрі жақын/);
assert.match(homeKk.text, /Санаттар/);

// Catalog: category is indexable, search is not; filters keep working; bad input shows a message, not a crash.
const category = product.category?.slug ?? 'electronics';
const byCategory = await get(`/ru/catalog?category=${category}`);
assertPage(byCategory, 'ru', `/ru/catalog?category=${category}`);
assert.doesNotMatch(byCategory.text, /noindex/);
const search = await get(`/kk/catalog?q=${encodeURIComponent(product.sku)}`);
assert.match(search.text, /noindex/);
assert.ok(search.text.includes(product.ref), 'search by SKU finds the product');
// Catalog cards show the seller's rating (T-002): stars and average, the level once rated, else "new seller".
assert.ok(catalog.items.every((item) => !item.seller || item.seller.reputation), 'every catalog card carries the seller summary');
const ratedCard = catalog.items.find((item) => item.seller?.reputation?.ratings.count > 0);
assert.ok(ratedCard, 'demo data has a seller with ratings');
for (const [locale, intl, levelText, newSeller] of [
  ['ru', 'ru-KZ', (level) => `Уровень ${level} из 5`, 'Новый продавец'],
  ['kk', 'kk-KZ', (level) => `${level}-деңгей, 5-тен`, 'Жаңа сатушы'],
]) {
  const cards = await get(`/${locale}/catalog?q=${encodeURIComponent(ratedCard.sku)}`);
  const summary = ratedCard.seller.reputation;
  const average = Number(summary.ratings.average).toLocaleString(intl);
  assert.match(cards.text, /class="seller-rating"/, `${locale}: card has a rating line`);
  assert.ok(cards.text.includes(locale === 'ru' ? `aria-label="${average} из 5"` : `aria-label="5-тен ${average}"`),
    `${locale}: stars for ${average}`);
  if (summary.status === 'rated' && summary.level) assert.ok(cards.text.includes(levelText(summary.level)), `${locale}: level`);
  assert.ok(!cards.text.includes(newSeller), `${locale}: a rated seller is not "new"`);
}
const bad = await get('/ru/catalog?sort=unknown');
assert.match(bad.text, /Проверьте параметры поиска/);

// Product page: price, seller reputation, reviews, questions, protection; 404 for unknown products.
const page = await get(`/ru/products/${product.ref}`);
assertPage(page, 'ru', `/ru/products/${product.ref}`);
for (const text of ['Репутация продавца', 'Отзывы', 'Вопросы продавцу', 'Защита покупателя', 'Характеристики']) {
  assert.ok(page.text.includes(text), `product page shows ${text}`);
}
const pageKk = await get(`/kk/products/${product.ref}`);
assert.ok(pageKk.text.includes('Сатушы беделі'));

// Gallery and seller attributes (M4): the demo gives the first product of each store three photos and attributes.
const details = await Promise.all(catalog.items.map(async (item) =>
  (await fetch(new URL(`/v1/products/${item.ref}`, site))).json()));
for (const item of details) {
  if (item.photoUrl) assert.equal(item.photos[0], item.photoUrl, 'the main photo comes first');
  else assert.equal(item.photos, undefined);
}
const withGallery = details.find((item) => item.photos?.length > 1 && item.attributes?.length);
assert.ok(withGallery, 'demo data has a product with a gallery and attributes');
const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
for (const [locale, label, photoOf] of [
  ['ru', 'Фото товара', (index, total) => `Фото ${index} из ${total}`],
  ['kk', 'Тауар фотосуреттері', (index, total) => `Фотосурет ${index} / ${total}`],
]) {
  const { text } = await get(`/${locale}/products/${withGallery.ref}`);
  assert.ok(text.includes(`<ul class="gallery-thumbs" aria-label="${label}">`), `${locale}: thumbnail list`);
  withGallery.photos.forEach((url, index) => {
    assert.ok(text.includes(`src="${url}"`), `${locale}: photo ${index + 1} is on the page`);
    assert.ok(text.includes(`aria-label="${photoOf(index + 1, withGallery.photos.length)}"`), `${locale}: thumbnail ${index + 1} label`);
  });
  assert.equal([...text.matchAll(/aria-pressed="true"/g)].length, 1, `${locale}: one photo is selected`);
  for (const { name, value } of withGallery.attributes) {
    assert.ok(text.includes(`<dt translate="no">${escapeHtml(name)}</dt><dd translate="no">${escapeHtml(value)}</dd>`),
      `${locale}: attribute ${name}`);
  }
  const photo = await fetch(new URL(withGallery.photos.at(-1), site));
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/jpeg');
}
const single = details.find((item) => item.photos?.length === 1);
if (single) assert.doesNotMatch((await get(`/ru/products/${single.ref}`)).text, /gallery-thumbs/, 'one photo, no thumbnails');

await get(`/ru/products/${randomUUID()}`, 404);
await get('/ru/products/not-a-ref', 404);

// Store page.
const store = await get(`/ru/stores/${product.seller.slug}`);
assertPage(store, 'ru', `/ru/stores/${product.seller.slug}`);
assert.ok(store.text.includes('Товары магазина'));
await get(`/ru/stores/shop-${'0'.repeat(32)}`, 404);

// Everything outside /ru and /kk still belongs to the existing interface.
const cart = await get('/cart');
assert.doesNotMatch(cart.text, /<html lang="ru"[^>]*>\s*<head><meta charSet/);
assert.match(cart.text, /buyer-cart|Корзина/);
const cabinet = await get('/');
assert.match(cabinet.text, /Кабинет компании/);
await get('/de', 404);

// Sitemap lists published products with hreflang; robots keeps the closed pilot out of search engines.
const sitemap = await get('/sitemap.xml');
assert.ok(sitemap.text.includes(`/ru/products/${product.ref}`));
assert.ok(sitemap.text.includes(`/kk/products/${product.ref}`));
assert.match(sitemap.text, /hreflang="kk-KZ"/);
const robots = await get('/robots.txt');
if (process.env.SMPL_INDEXING !== 'on') assert.match(robots.text, /Disallow: \/\s*$/m);

console.log('Storefront pages passed');
