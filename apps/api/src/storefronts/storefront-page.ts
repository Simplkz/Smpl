import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProductCategory } from '../products/product-categories';

export interface PublicSeller {
  slug: string;
  name: string;
}

export interface PublicProduct {
  ref: string;
  sku: string;
  name: string;
  description: string;
  priceMinor: string;
  inStock: boolean;
  photoUrl?: string;
  category?: ProductCategory;
  seller?: PublicSeller;
}

export interface PublicStorefront {
  storefront: PublicSeller;
  items: PublicProduct[];
  nextCursor: string | null;
}

interface PublicPageOptions {
  currentPage?: '/catalog' | '/cart' | '/favorites' | '/orders' | '/notifications';
  search?: URLSearchParams;
  contentHasTitle?: boolean;
  enableFavorites?: boolean;
  titleIsSellerContent?: boolean;
}

const styles = readFileSync(join(__dirname, '../../../web/marketplace.css'), 'utf8');
const kzt = new Intl.NumberFormat('ru-KZ', { style: 'currency', currency: 'KZT' });
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escape(value: string) {
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

function storefrontUrl(slug: string) {
  return '/stores/' + encodeURIComponent(slug);
}

function availabilityLabel(inStock: boolean) {
  return '<span class="availability' + (inStock ? ' available' : '') + '">' +
    (inStock ? 'В наличии' : 'Нет в наличии') + '</span>';
}

function addToCartButton(item: PublicProduct) {
  if (!item.inStock) return '';
  return '<button class="primary" type="button" data-cart-add="' + escape(item.ref) +
    '">В корзину</button><span class="cart-feedback" role="status"></span>';
}

function favoriteButton(item: PublicProduct, saved = false) {
  return '<div class="favorite-action"><button class="secondary" type="button" data-favorite-ref="' + escape(item.ref) +
    '" data-favorite-saved="' + saved + '">' + (saved ? 'Убрать из избранного' : 'В избранное') +
    '</button><span class="favorite-feedback" role="status"></span></div>';
}

export function renderProductCards(items: PublicProduct[], heading: 'h2' | 'h3' = 'h3', saved = false) {
  if (!items.length) return '<p class="empty-state">На этой витрине пока нет товаров.</p>';
  const cards = items.map((item) => `
    <li class="product-card">
      ${item.photoUrl ? '<img class="product-photo" src="' + escape(item.photoUrl) + '" alt="" width="320" height="240" loading="lazy" decoding="async">' : ''}
      <div class="product-meta">
        <span class="sku" translate="no">${escape(item.sku)}</span>
        ${availabilityLabel(item.inStock)}
      </div>
      <${heading}><a class="product-link" translate="no" href="/products/${encodeURIComponent(item.ref)}">${escape(item.name)}</a></${heading}>
      ${item.seller ? '<a class="seller" translate="no" href="' + storefrontUrl(item.seller.slug) + '">' +
        escape(item.seller.name) + '</a>' : ''}
      ${item.description ? '<p class="description" translate="no">' + escape(item.description) + '</p>' : ''}
      <div class="offer"><strong>${kzt.format(Number(item.priceMinor) / 100)}</strong></div>
      ${addToCartButton(item)}
      ${favoriteButton(item, saved)}
    </li>`).join('');
  return '<ul class="products" aria-label="Товары">' + cards + '</ul>';
}

export function renderStorefront({ storefront, items, nextCursor }: PublicStorefront) {
  const url = storefrontUrl(storefront.slug);
  return renderPublicPage(storefront.name, `
    <a class="back-link" href="/catalog">← Каталог</a>
    <div class="store-banner"><p>Витрина продавца</p><h1 translate="no">${escape(storefront.name)}</h1></div>
    <h2>Товары продавца</h2>
    ${renderProductCards(items)}
    ${nextCursor ? '<nav class="pages" aria-label="Страницы товаров"><a href="' + url + '?after=' +
      encodeURIComponent(nextCursor) + '">Следующая страница</a></nav>' : ''}
  `, { contentHasTitle: true, enableFavorites: items.length > 0, titleIsSellerContent: true });
}

export function renderProductPage(item: PublicProduct & { seller: PublicSeller }) {
  return renderPublicPage(item.name, `
    <nav class="product-breadcrumb" aria-label="Путь к товару">
      <a href="/catalog">Каталог</a><span aria-hidden="true">›</span>
      <a translate="no" href="${storefrontUrl(item.seller.slug)}">${escape(item.seller.name)}</a>
    </nav>
    <article class="product-detail">
      <div class="product-detail-summary">
        <div class="product-meta">
          <span class="sku">Артикул ${escape(item.sku)}</span>
          ${item.category ? '<a class="seller" href="/catalog?category=' + encodeURIComponent(item.category.slug) +
            '">' + escape(item.category.name) + '</a>' : ''}
          ${availabilityLabel(item.inStock)}
        </div>
        <h1 translate="no">${escape(item.name)}</h1>
        <p class="product-detail-price">${kzt.format(Number(item.priceMinor) / 100)}</p>
        ${item.inStock ? '<div class="product-detail-action">' + addToCartButton(item) + '</div>' : ''}
        ${favoriteButton(item)}
      </div>
      ${item.photoUrl ? '<img class="product-detail-photo" src="' + escape(item.photoUrl) +
        '" width="640" height="560" alt="' + escape(item.name) + '" fetchpriority="high">' : ''}
      ${item.description ? '<section class="product-detail-description"><h2>Описание</h2><p class="description" translate="no">' +
        escape(item.description) + '</p></section>' : ''}
    </article>
  `, { contentHasTitle: true, enableFavorites: true, titleIsSellerContent: true });
}

export function renderPublicPage(title: string, content: string, options: PublicPageOptions = {}) {
  const name = escape(title);
  const nav = (href: PublicPageOptions['currentPage'], label: string) =>
    `<a href="${href}"${options.currentPage === href ? ' aria-current="page"' : ''}>${label}</a>`;
  const searchParams = new URLSearchParams(options.search);
  const query = searchParams.get('q') ?? '';
  searchParams.delete('q');
  const hiddenFilters = Array.from(searchParams, ([key, value]) =>
    `<input type="hidden" name="${escape(key)}" value="${escape(value)}">`).join('');
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#f4f4ed">
<title${options.titleIsSellerContent ? ' translate="no"' : ''}>${name} · Smpl</title>
<style>${styles}</style>
<script src="/assets/localization.js"></script>
<script src="/assets/cart-actions.js" defer></script>
<script src="/assets/order-notifications.js" defer></script>
${options.enableFavorites ? '<script src="/assets/buyer-favorites.js" defer></script>' : ''}
</head>
<body>
  <a class="skip-link" href="#content">К содержанию</a>
  <header class="masthead">
    <div class="masthead-inner">
      <a class="brand" href="/catalog" aria-label="Smpl — каталог"><span class="brand-mark" aria-hidden="true">s</span>Smpl<span>.</span></a>
      <form class="market-search" action="/catalog" method="get" role="search" aria-label="Поиск товаров">
        <label class="visually-hidden" for="market-query">Название или артикул</label>
        <input id="market-query" type="search" name="q" value="${escape(query)}" maxlength="100" placeholder="Поиск по названию или артикулу">
        ${hiddenFilters}
        <button type="submit"><span class="search-icon" aria-hidden="true"></span>Найти</button>
      </form>
      <nav class="main-nav" aria-label="Основная навигация">
        ${nav('/catalog', 'Каталог')}
        ${nav('/orders', 'Мои заказы')}
        ${nav('/favorites', 'Избранное')}
        <a href="/notifications" data-notification-link${options.currentPage === '/notifications' ? ' aria-current="page"' : ''}>
          Уведомления <span class="notification-count" data-notification-count hidden></span>
        </a>
        ${nav('/cart', 'Корзина')}
        <a class="cabinet" href="/">Кабинет продавца</a>
        <a class="language-switch" data-language-switch href="?lang=kk" lang="kk" hreflang="kk">Қазақша</a>
      </nav>
    </div>
  </header>
  <main id="content">
    ${options.contentHasTitle ? '' : `<h1>${name}</h1>`}
    ${content}
  </main>
  <footer class="site-footer">
    <div class="footer-inner"><span>Smpl · Маркетплейс Казахстана</span><a href="/">Кабинет продавца</a></div>
  </footer>
</body>
</html>`;
}
