import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProductCategory } from '../products/product-categories';

export interface PublicSeller {
  slug: string;
  name: string;
  /** Catalog cards only (044): the seller's reputation summary, computed once per seller of the page. */
  reputation?: PublicSellerSummary | null;
}

export interface PublicSellerSummary {
  status: 'insufficient' | 'rated';
  level: number | null;
  ratings: { count: number; average: string | null };
}

export interface PublicProduct {
  ref: string;
  sku: string;
  name: string;
  description: string;
  priceMinor: string;
  inStock: boolean;
  photoUrl?: string;
  /** Product page only (045): every photo URL, main first. */
  photos?: string[];
  /** Product page only (045): seller-defined attributes, when there are any. */
  attributes?: { name: string; value: string }[];
  category?: ProductCategory;
  seller?: PublicSeller;
}

export interface PublicStorefront {
  storefront: PublicSeller;
  items: PublicProduct[];
  nextCursor: string | null;
}

interface RatingSummary {
  count: number;
  average: string | null;
  distribution: Record<'1' | '2' | '3' | '4' | '5', number>;
}

interface Metric {
  count: number;
  total: number;
}

export interface PublicReputation {
  status: 'insufficient' | 'rated';
  level: number | null;
  sales: number;
  windowDays: number;
  handlingDays: number;
  metrics: { cancellations: Metric; lateShipments: Metric; completion: Metric; claims: Metric & { measured: boolean } };
  ratings: RatingSummary;
}

interface PublicReview {
  id: string;
  rating: number;
  text: string | null;
  createdAt: string;
  edited: boolean;
  reply: { text: string; at: string } | null;
}

export interface PublicReviews {
  summary: RatingSummary;
  items: PublicReview[];
  nextCursor: string | null;
}

interface PublicPageOptions {
  currentPage?: '/catalog' | '/cart' | '/favorites' | '/orders' | '/notifications';
  search?: URLSearchParams;
  contentHasTitle?: boolean;
  enableFavorites?: boolean;
  enableReviews?: boolean;
  enableQuestions?: boolean;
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

const shortDate = new Intl.DateTimeFormat('ru-KZ', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Oral' });
const decimal = (value: string) => value.replace('.', ',');

function stars(rating: number) {
  return '<span class="stars" aria-hidden="true">' + '★'.repeat(rating) + '<span class="stars-empty">' +
    '★'.repeat(5 - rating) + '</span></span>';
}

function ratio({ count, total }: Metric) {
  return '<span translate="no">' + count + ' / ' + total + '</span>';
}

function ratingLine(summary: RatingSummary) {
  if (!summary.count || !summary.average) return '<span class="rating-none">Нет отзывов</span>';
  return `<span class="rating-inline">${stars(Math.round(Number(summary.average)))}<strong translate="no">${escape(decimal(summary.average))}</strong>
    <span>Отзывов:</span> <span translate="no">${summary.count}</span></span>`;
}

// Compact seller block for the product page and full block for the storefront. Paid plans and
// promotion are not inputs: the level comes only from orders and verified reviews (ADR-002).
export function renderReputation(reputation: PublicReputation, seller?: PublicSeller) {
  const level = reputation.level;
  const scale = Array.from({ length: 5 }, (_, index) =>
    '<span' + (level !== null && index < level ? ' data-active' : '') + '></span>').join('');
  const { cancellations, lateShipments, claims } = reputation.metrics;
  return `<section class="seller-reputation" aria-labelledby="seller-reputation-title">
    <h2 id="seller-reputation-title">${seller ? 'Продавец' : 'Репутация продавца'}</h2>
    ${seller ? '<p><a translate="no" href="' + storefrontUrl(seller.slug) + '">' + escape(seller.name) + '</a></p>' : ''}
    <div class="level-scale" aria-hidden="true">${scale}</div>
    <p class="reputation-level">${level === null
      ? '<strong>Недостаточно данных для уровня</strong>'
      : '<strong>Уровень продавца</strong> <span translate="no">' + level + ' / 5</span>'}</p>
    <dl class="reputation-metrics">
      <dt>Продаж за 180 дней</dt><dd translate="no">${reputation.sales}</dd>
      <dt>Оценка покупателей</dt><dd>${ratingLine(reputation.ratings)}</dd>
      <dt>Отмены продавцом</dt><dd>${ratio(cancellations)}</dd>
      <dt>Отправка позже срока</dt><dd>${ratio(lateShipments)}</dd>
      <dt>Претензии</dt><dd>${claims.measured ? ratio(claims) : '<span>Учёт начнётся с запуском защиты покупателя</span>'}</dd>
      <dt>Срок отправки после оплаты</dt><dd><span translate="no">${reputation.handlingDays}</span> <span>раб. дн.</span></dd>
    </dl>
    <p class="reputation-note">Уровень рассчитывается по заказам и отзывам. Подписка и реклама на него не влияют.</p>
  </section>`;
}

function renderReviewItem(review: PublicReview) {
  return `<li class="review-item">
    <div class="review-meta">${stars(review.rating)}<span class="visually-hidden">Оценка</span>
      <span class="visually-hidden" translate="no">${review.rating} / 5</span>
      <time datetime="${escape(review.createdAt)}" translate="no">${shortDate.format(new Date(review.createdAt))}</time>
      ${review.edited ? '<span class="review-edited">Изменён</span>' : ''}
      <span class="review-verified">Покупка подтверждена</span></div>
    ${review.text ? '<p class="review-text" translate="no">' + escape(review.text) + '</p>' : ''}
    ${review.reply ? '<div class="seller-reply"><strong>Ответ продавца</strong><p translate="no">' + escape(review.reply.text) + '</p></div>' : ''}
    <details class="review-report"><summary>Пожаловаться</summary>
      <form data-review-report="${escape(review.id)}">
        <label>Причина <select name="reason">
          <option value="spam">Спам или реклама</option>
          <option value="offensive">Оскорбления</option>
          <option value="personal_data">Личные данные</option>
          <option value="not_about_product">Не о товаре</option>
          <option value="fake">Похоже на ненастоящий отзыв</option>
          <option value="other">Другое</option>
        </select></label>
        <button class="secondary" type="submit">Отправить жалобу</button>
        <span class="review-report-status" role="status"></span>
      </form>
    </details>
  </li>`;
}

export function renderReviews(productRef: string, reviews: PublicReviews, paged: boolean) {
  const { summary } = reviews;
  const bars = (['5', '4', '3', '2', '1'] as const).map((stars) => `<li><span translate="no">${stars} ★</span>
    <meter min="0" max="${Math.max(summary.count, 1)}" value="${summary.distribution[stars]}"></meter>
    <span translate="no">${summary.distribution[stars]}</span></li>`).join('');
  const next = reviews.nextCursor
    ? '<nav class="pages" aria-label="Страницы отзывов"><a href="/products/' + encodeURIComponent(productRef) + '?reviews=' +
      encodeURIComponent(reviews.nextCursor) + '#reviews">Ещё отзывы</a></nav>' : '';
  return `<section id="reviews" class="product-reviews" aria-labelledby="reviews-title">
    <h2 id="reviews-title">Отзывы покупателей</h2>
    ${summary.count ? `<div class="rating-summary">
      <p class="rating-average"><strong translate="no">${escape(decimal(summary.average ?? '0'))}</strong>
        ${stars(Math.round(Number(summary.average)))}<span><span>Отзывов:</span> <span translate="no">${summary.count}</span></span></p>
      <ul class="rating-distribution" aria-label="Распределение оценок">${bars}</ul>
    </div>` : '<p class="rating-none">Нет отзывов</p>'}
    <p class="reputation-note">Отзыв может оставить только покупатель, который получил заказ с этим товаром.</p>
    ${paged ? '<p><a href="/products/' + encodeURIComponent(productRef) + '#reviews">К первым отзывам</a></p>' : ''}
    ${reviews.items.length ? '<ol class="review-list">' + reviews.items.map(renderReviewItem).join('') + '</ol>' : ''}
    ${next}
  </section>`;
}

export interface PublicQuestion {
  id: string;
  text: string;
  createdAt: string;
  answer: { text: string; at: string; edited: boolean } | null;
}

export interface PublicQuestions {
  total: number;
  items: PublicQuestion[];
  nextCursor: string | null;
}

function renderQuestionItem(question: PublicQuestion) {
  const answer = question.answer;
  return `<li class="question-item">
    <p class="question-text"><span class="visually-hidden">Вопрос</span><span translate="no">${escape(question.text)}</span></p>
    ${answer ? `<div class="question-answer"><p translate="no">${escape(answer.text)}</p>
      <p class="question-meta"><span>Ответ продавца</span>
        <time datetime="${escape(answer.at)}" translate="no">${shortDate.format(new Date(answer.at))}</time>
        ${answer.edited ? '<span>Изменён</span>' : ''}</p></div>` : ''}
    <details class="review-report"><summary>Пожаловаться</summary>
      <form data-question-report="${escape(question.id)}">
        <label>Причина <select name="reason">
          <option value="spam">Спам или реклама</option>
          <option value="offensive">Оскорбления</option>
          <option value="personal_data">Личные данные</option>
          <option value="not_about_product">Не о товаре</option>
          <option value="other">Другое</option>
        </select></label>
        <button class="secondary" type="submit">Отправить жалобу</button>
        <span class="review-report-status" role="status"></span>
      </form>
    </details>
  </li>`;
}

export function renderQuestions(productRef: string, questions: PublicQuestions, paged: boolean) {
  const base = '/products/' + encodeURIComponent(productRef);
  return `<section id="questions" class="product-questions" aria-labelledby="questions-title" data-product-ref="${escape(productRef)}">
    <h2 id="questions-title">Вопросы и ответы</h2>
    <form class="question-form" data-question-form>
      <label for="question-text">Спросите продавца о товаре</label>
      <textarea id="question-text" name="text" maxlength="500" rows="3" required></textarea>
      <p class="reputation-note">Вопрос и ответ увидят все покупатели. Не указывайте телефоны, почту и ссылки: общение идёт через Smpl.</p>
      <button class="primary" type="submit">Задать вопрос</button>
      <span class="question-status" role="status"></span>
    </form>
    <div class="my-questions" data-my-questions hidden>
      <h3>Ваши вопросы</h3>
      <ol class="question-list" data-my-question-list></ol>
    </div>
    ${questions.total ? '<p class="question-count"><span>Ответов продавца:</span> <span translate="no">' + questions.total + '</span></p>'
      : '<p class="rating-none">Вопросов с ответами пока нет.</p>'}
    ${paged ? '<p><a href="' + base + '#questions">К последним ответам</a></p>' : ''}
    ${questions.items.length ? '<ol class="question-list">' + questions.items.map(renderQuestionItem).join('') + '</ol>' : ''}
    ${questions.nextCursor ? '<nav class="pages" aria-label="Страницы вопросов"><a href="' + base + '?questions=' +
      encodeURIComponent(questions.nextCursor) + '#questions">Ещё вопросы</a></nav>' : ''}
  </section>`;
}

export function renderStorefront({ storefront, items, nextCursor }: PublicStorefront, reputation?: PublicReputation | null) {
  const url = storefrontUrl(storefront.slug);
  return renderPublicPage(storefront.name, `
    <a class="back-link" href="/catalog">← Каталог</a>
    <div class="store-banner"><p>Витрина продавца</p><h1 translate="no">${escape(storefront.name)}</h1></div>
    ${reputation ? renderReputation(reputation) : ''}
    <h2>Товары продавца</h2>
    ${renderProductCards(items)}
    ${nextCursor ? '<nav class="pages" aria-label="Страницы товаров"><a href="' + url + '?after=' +
      encodeURIComponent(nextCursor) + '">Следующая страница</a></nav>' : ''}
  `, { contentHasTitle: true, enableFavorites: items.length > 0, titleIsSellerContent: true });
}

export function renderProductPage(
  item: PublicProduct & { seller: PublicSeller },
  { reputation, reviews, paged = false, questions, questionsPaged = false }: {
    reputation?: PublicReputation | null; reviews?: PublicReviews | null; paged?: boolean;
    questions?: PublicQuestions | null; questionsPaged?: boolean;
  } = {},
) {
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
        ${reviews ? '<p class="product-rating"><a href="#reviews">' + ratingLine(reviews.summary) + '</a></p>' : ''}
        <p class="product-detail-price">${kzt.format(Number(item.priceMinor) / 100)}</p>
        ${item.inStock ? '<div class="product-detail-action">' + addToCartButton(item) + '</div>' : ''}
        ${favoriteButton(item)}
      </div>
      ${item.photoUrl ? '<img class="product-detail-photo" src="' + escape(item.photoUrl) +
        '" width="640" height="560" alt="' + escape(item.name) + '" fetchpriority="high">' : ''}
      ${item.description ? '<section class="product-detail-description"><h2>Описание</h2><p class="description" translate="no">' +
        escape(item.description) + '</p></section>' : ''}
    </article>
    ${reputation || reviews ? '<div class="product-trust">' + (reputation ? renderReputation(reputation, item.seller) : '') +
      (reviews ? renderReviews(item.ref, reviews, paged) : '') + '</div>' : ''}
    ${questions ? renderQuestions(item.ref, questions, questionsPaged) : ''}
  `, {
    contentHasTitle: true, enableFavorites: true, enableReviews: Boolean(reviews?.items.length),
    enableQuestions: Boolean(questions), titleIsSellerContent: true,
  });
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
${options.enableReviews ? '<script src="/assets/review-actions.js" defer></script>' : ''}
${options.enableQuestions ? '<script src="/assets/product-questions.js" defer></script>' : ''}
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
