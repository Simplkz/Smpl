import { BadRequestException, Controller, Get, Header, Module, NotFoundException, Param, ParseUUIDPipe, Query, Res, StreamableFile } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database, DatabaseModule } from '../database';
import { listProductCategories, type ProductCategory } from '../products/product-categories';
import { catalogSortLabels, encodeCatalogCursor, readCatalogFilters, type CatalogKey } from './catalog-query';
import {
  escape, renderProductCards, renderProductPage, renderPublicPage, renderStorefront,
  type PublicProduct, type PublicQuestions, type PublicReputation, type PublicReviews, type PublicSeller, type PublicStorefront,
} from './storefront-page';

const publicRef = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface CatalogPage {
  items: PublicProduct[];
  nextCursor: string | null;
}

interface AvailableCategory extends ProductCategory {
  availableCount: string;
}

const marketHero = readFileSync(join(__dirname, '../../../web/market-hero.jpg'));
const reviewActions = readFileSync(join(__dirname, '../../../web/review-actions.js'), 'utf8');
const questionActions = readFileSync(join(__dirname, '../../../web/product-questions.js'), 'utf8');
const countFormat = new Intl.NumberFormat('ru-KZ');

function catalogParams(filters: ReturnType<typeof readCatalogFilters>) {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.minPrice) params.set('minPrice', filters.minPrice);
  if (filters.maxPrice) params.set('maxPrice', filters.maxPrice);
  if (filters.availability !== 'all') params.set('availability', filters.availability);
  if (filters.category) params.set('category', filters.category);
  if (filters.sort !== 'relevance') params.set('sort', filters.sort);
  return params;
}

const categoryIcons: Record<string, string> = {
  electronics: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  appliances: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M5 8h14m-10-3v1"/><circle cx="12" cy="14" r="3"/>',
  home: '<path d="m3 11 9-8 9 8m-16-1v10h14V10m-9 10v-5h4v5"/>',
  fashion: '<path d="m8 4-5 4 3 4 2-1v9h8v-9l2 1 3-4-5-4a4 4 0 0 1-8 0Z"/>',
  beauty: '<rect x="7" y="8" width="10" height="13" rx="2"/><path d="M9 8V4h6v4m-6 5h6m-6 3h6"/>',
  kids: '<path d="M12 3v3m-5 7h.01m9 0h.01m-7 3q3 3 6 0"/><rect x="4" y="6" width="16" height="14" rx="6"/>',
  sports: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3v18M5 6q10 6 14 12M19 6Q9 12 5 18"/>',
  auto: '<path d="m5 10 2-5h10l2 5m-14 0h14a2 2 0 0 1 2 2v5H3v-5a2 2 0 0 1 2-2Zm0 7v3m14-3v3M6 14h2m8 0h2"/>',
  other: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
};

function renderCategoryNavigation(categories: AvailableCategory[]) {
  return `<nav class="category-navigation" aria-labelledby="category-navigation-title">
    <h2 id="category-navigation-title">Категории</h2>
    <ul class="category-grid">
      ${categories.map(({ slug, name, availableCount }) => {
        const params = new URLSearchParams({ category: slug, availability: 'in-stock' });
        return `<li><a href="/catalog?${escape(params.toString())}">
          <span class="category-name"><svg class="category-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">${categoryIcons[slug] ?? categoryIcons.other}</svg><strong>${escape(name)}</strong></span>
          <span>${countFormat.format(BigInt(availableCount))} в наличии</span></a></li>`;
      }).join('')}
    </ul>
  </nav>`;
}

function catalogPage(
  filters: ReturnType<typeof readCatalogFilters>, data: CatalogPage, categories: ProductCategory[],
  { homeCategories, error = '' }: { homeCategories?: AvailableCategory[]; error?: string } = {},
) {
  const params = catalogParams(filters);
  const first = '/catalog' + (params.size ? '?' + params : '');
  const search = new URLSearchParams(params);
  const showHome = homeCategories !== undefined;
  if (data.nextCursor) params.set('cursor', data.nextCursor);
  const links = [
    filters.after ? '<a href="' + escape(first) + '">Первая страница</a>' : '',
    data.nextCursor ? '<a href="/catalog?' + escape(params.toString()) + '">Следующая страница</a>' : '',
  ].join('');
  const selectedCategory = categories.find((category) => category.slug === filters.category);
  const heading = filters.q ? 'Результаты поиска' : (selectedCategory?.name ?? 'Каталог товаров');
  const headingTag = showHome ? 'h2' : 'h1';
  const itemHeadingTag = showHome ? 'h3' : 'h2';
  return renderPublicPage('Каталог', `
    ${showHome ? `<section class="market-hero">
      <img src="/assets/market-hero.jpg" alt="" width="1120" height="747" fetchpriority="high">
      <div class="hero-content">
        <p class="hero-label">Маркетплейс Казахстана</p>
        <h1>Всё нужное<br>рядом<span>.</span></h1>
        <p>Находите товары казахстанских продавцов по категории, цене и наличию.</p>
        <a href="#catalog-results">Смотреть товары <span aria-hidden="true">↘</span></a>
      </div>
    </section>
    ${renderCategoryNavigation(homeCategories)}
    <nav class="quick-search" aria-label="Быстрый поиск">
      <span>Быстрый поиск</span>
      <a href="/catalog?${new URLSearchParams({ q: 'наушники' })}">Наушники</a>
      <a href="/catalog?${new URLSearchParams({ q: 'лампа' })}">Лампы</a>
      <a href="/catalog?${new URLSearchParams({ q: 'текстиль' })}">Текстиль</a>
      <a href="/catalog?availability=in-stock">В наличии</a>
    </nav>` : ''}
    <section id="catalog-results" aria-labelledby="catalog-title">
      <div class="catalog-heading">
        <${headingTag} id="catalog-title">${escape(heading)}</${headingTag}>
        ${filters.q ? '<p>Запрос «' + escape(filters.q) + '»</p>' : ''}
      </div>
      <div class="catalog-layout">
        <details class="filter-panel">
        <summary id="filter-title">Фильтры и сортировка${selectedCategory ? ' · ' + escape(selectedCategory.name) : ''}</summary>
        <form class="filters catalog-filters" action="/catalog" method="get" aria-labelledby="filter-title">
          ${filters.q ? '<input type="hidden" name="q" value="' + escape(filters.q) + '">' : ''}
          <label>Сортировка <select name="sort">
            ${Object.entries(catalogSortLabels).map(([value, label]) => '<option value="' + escape(value) + '"' +
              (value === filters.sort ? ' selected' : '') + '>' + escape(label) + '</option>').join('')}
          </select></label>
          <label>Категория <select name="category">
            <option value="">Все категории</option>
            ${categories.map(({ slug, name }) => '<option value="' + escape(slug) + '"' +
              (slug === filters.category ? ' selected' : '') + '>' + escape(name) + '</option>').join('')}
          </select></label>
          <fieldset>
            <legend>Цена, ₸</legend>
            <div class="price-fields">
              <label>От <input name="minPrice" value="${escape(filters.minPrice)}" inputmode="decimal"></label>
              <label>До <input name="maxPrice" value="${escape(filters.maxPrice)}" inputmode="decimal"></label>
            </div>
          </fieldset>
          <label>Наличие <select name="availability">
            <option value="all">Все товары</option>
            <option value="in-stock"${filters.availability === 'in-stock' ? ' selected' : ''}>В наличии</option>
            <option value="out-of-stock"${filters.availability === 'out-of-stock' ? ' selected' : ''}>Нет в наличии</option>
          </select></label>
          <button class="primary" type="submit">Применить</button>
          ${[...search.keys()].some((key) => key !== 'q') ? '<a class="reset-filters" href="' +
            (filters.q ? '/catalog?' + escape(new URLSearchParams({ q: filters.q }).toString()) : '/catalog') +
            '">Сбросить фильтры</a>' : ''}
        </form>
        </details>
        <div class="catalog-items">
          ${error ? '<p class="empty-state" role="alert">' + escape(error) + '</p>' : data.items.length ? renderProductCards(data.items, itemHeadingTag) : `
            <div class="empty-state">
              <${itemHeadingTag}>${showHome ? 'Товары скоро появятся' : 'Товары не найдены'}</${itemHeadingTag}>
              <p>${showHome ? 'Здесь будут товары с опубликованных витрин Smpl.' : 'Попробуйте изменить запрос или сбросить фильтры.'}</p>
              ${showHome ? '' : '<a href="/catalog">Вернуться в каталог</a>'}
            </div>`}
          ${links ? '<nav class="pages" aria-label="Страницы каталога">' + links + '</nav>' : ''}
        </div>
      </div>
    </section>
  `, { currentPage: '/catalog', search, contentHasTitle: true, enableFavorites: data.items.length > 0 });
}

@Controller()
class StorefrontsController {
  constructor(private readonly database: Database) {}

  @Get('v1/catalog')
  @Header('Cache-Control', 'no-store')
  async readCatalog(@Query() query: Record<string, unknown>) {
    const filters = readCatalogFilters(query);
    if (filters.category) this.validateCategory(filters.category, await listProductCategories(this.database));
    return this.search(filters);
  }

  @Get('v1/categories')
  @Header('Cache-Control', 'no-store')
  categories() {
    return listProductCategories(this.database);
  }

  @Get('v1/categories/availability')
  @Header('Cache-Control', 'no-store')
  async categoryAvailability() {
    const { rows } = await this.database.pool.query<AvailableCategory>(
      'SELECT slug, name, available_count::text AS "availableCount" FROM public.read_public_category_availability()',
    );
    return rows;
  }

  @Get('v1/products/:ref')
  @Header('Cache-Control', 'no-store')
  async readProduct(@Param('ref') ref: string) {
    if (!publicRef.test(ref)) throw new NotFoundException('Product not found');
    const { rows: [{ data }] } = await this.database.pool.query<{ data: (PublicProduct & { seller: PublicSeller }) | null }>(
      'SELECT public.read_public_product($1) AS data', [ref],
    );
    if (!data) throw new NotFoundException('Product not found');
    return data;
  }

  @Get('v1/storefronts/:slug/reputation')
  @Header('Cache-Control', 'no-store')
  async readReputation(@Param('slug') slug: string) {
    if (!/^shop-[0-9a-f]{32}$/.test(slug)) throw new NotFoundException('Storefront not found');
    const data = await this.reputation(slug);
    if (!data) throw new NotFoundException('Storefront not found');
    return data;
  }

  @Get('v1/catalog/photos/:id')
  @Header('Cache-Control', 'no-store')
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  @Header('X-Content-Type-Options', 'nosniff')
  async readPhoto(@Param('id', ParseUUIDPipe) id: string) {
    const { rows: [{ bytes }] } = await this.database.pool.query<{ bytes: Buffer | null }>(
      'SELECT public.read_public_product_photo($1) AS bytes', [id],
    );
    if (!bytes) throw new NotFoundException('Photo not found');
    return new StreamableFile(bytes, { type: 'image/jpeg' });
  }

  @Get('catalog')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  async catalog(
    @Query() query: Record<string, unknown>, @Res({ passthrough: true }) response: { status(code: number): void },
  ) {
    try {
      const filters = readCatalogFilters(query);
      if (!catalogParams(filters).size && !filters.after) {
        const [data, { rows: homeCategories }] = await Promise.all([
          this.search(filters),
          this.database.pool.query<AvailableCategory>(
            'SELECT slug, name, available_count::text AS "availableCount" FROM public.read_public_category_availability()',
          ),
        ]);
        return catalogPage(filters, data, homeCategories, { homeCategories });
      }
      const categories = await listProductCategories(this.database);
      if (filters.category) this.validateCategory(filters.category, categories);
      return catalogPage(filters, await this.search(filters), categories);
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      response.status(400);
      return catalogPage(readCatalogFilters({}), { items: [], nextCursor: null },
        await listProductCategories(this.database), { error: error.message });
    }
  }

  @Get('assets/market-hero.jpg')
  @Header('Cache-Control', 'public, max-age=86400')
  @Header('X-Content-Type-Options', 'nosniff')
  heroImage() {
    return new StreamableFile(marketHero, { type: 'image/jpeg' });
  }

  @Get('v1/storefronts/:slug')
  @Header('Cache-Control', 'no-store')
  read(@Param('slug') slug: string, @Query('after') after?: unknown) {
    return this.find(slug, after);
  }

  @Get('stores/:slug')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  async page(@Param('slug') slug: string, @Query('after') after?: unknown) {
    const storefront = await this.find(slug, after);
    return renderStorefront(storefront, await this.reputation(slug));
  }

  @Get('assets/review-actions.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Content-Type-Options', 'nosniff')
  reviewActions() {
    return reviewActions;
  }

  @Get('assets/product-questions.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Content-Type-Options', 'nosniff')
  questionActions() {
    return questionActions;
  }

  @Get('products/:ref')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  async productPage(
    @Param('ref') ref: string, @Res({ passthrough: true }) response: { status(code: number): void },
    @Query('reviews') reviewsCursor?: unknown, @Query('questions') questionsCursor?: unknown,
  ) {
    if (publicRef.test(ref)) {
      const before = typeof reviewsCursor === 'string' && publicRef.test(reviewsCursor) ? reviewsCursor : null;
      const questionsBefore = typeof questionsCursor === 'string' && publicRef.test(questionsCursor) ? questionsCursor : null;
      const { rows: [{ data, reviews, questions }] } = await this.database.pool.query<{
        data: (PublicProduct & { seller: PublicSeller }) | null; reviews: PublicReviews | null; questions: PublicQuestions | null;
      }>(`SELECT public.read_public_product($1) AS data, public.read_public_product_reviews($1, $2) AS reviews,
        public.read_public_product_questions($1, $3) AS questions`, [ref, before, questionsBefore]);
      if (data) {
        return renderProductPage(data, {
          reputation: await this.reputation(data.seller.slug), reviews, paged: before !== null,
          questions, questionsPaged: questionsBefore !== null,
        });
      }
    }
    response.status(404);
    return renderPublicPage('Товар недоступен', '<a class="back-link" href="/catalog">← Вернуться в каталог</a>');
  }

  private async reputation(slug: string) {
    const { rows: [{ data }] } = await this.database.pool.query<{ data: PublicReputation | null }>(
      'SELECT public.read_public_seller_reputation($1) AS data', [slug],
    );
    return data;
  }

  private async find(slug: string, after: unknown) {
    if (!/^shop-[0-9a-f]{32}$/.test(slug)) throw new NotFoundException('Storefront not found');
    if (after !== undefined && (typeof after !== 'string' || !/^[A-Z0-9][A-Z0-9._/-]{0,63}$/.test(after))) {
      throw new BadRequestException('Invalid storefront cursor');
    }
    const { rows: [result] } = await this.database.pool.query<{ data: PublicStorefront | null }>(
      'SELECT public.read_public_storefront($1, $2) AS data', [slug, after ?? null],
    );
    if (!result?.data) throw new NotFoundException('Storefront not found');
    return result.data;
  }

  private async search(filters: ReturnType<typeof readCatalogFilters>): Promise<CatalogPage> {
    const { q, min, max, inStock, after, category, sort, hash } = filters;
    const { rows: [{ data }] } = await this.database.pool.query<{
      data: { items: PublicProduct[]; next: CatalogKey | null };
    }>('SELECT public.read_public_catalog($1, $2, $3, $4, $5, $6, $7, $8, $9) AS data',
      [q || null, min, max, inStock, after?.value ?? null, after?.sku ?? null, after?.slug ?? null, category, sort]);
    return { items: data.items, nextCursor: data.next ? encodeCatalogCursor(data.next, hash, sort) : null };
  }

  private validateCategory(slug: string, categories: ProductCategory[]) {
    if (!categories.some((category) => category.slug === slug)) {
      throw new BadRequestException('Выберите категорию из списка.');
    }
  }
}

@Module({ imports: [DatabaseModule], controllers: [StorefrontsController] })
export class StorefrontsModule {}
