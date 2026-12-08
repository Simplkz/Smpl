import { BadRequestException, Controller, Get, Header, Module, NotFoundException, Param, Query, Res } from '@nestjs/common';
import { Database, DatabaseModule } from '../database';
import { encodeCatalogCursor, readCatalogFilters, type CatalogKey } from './catalog-query';
import {
  escape, renderProductCards, renderPublicPage, renderStorefront, type PublicProduct, type PublicStorefront,
} from './storefront-page';

interface CatalogPage {
  items: PublicProduct[];
  nextCursor: string | null;
}

function catalogPage(filters: ReturnType<typeof readCatalogFilters>, data: CatalogPage, error = '') {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.minPrice) params.set('minPrice', filters.minPrice);
  if (filters.maxPrice) params.set('maxPrice', filters.maxPrice);
  if (filters.availability !== 'all') params.set('availability', filters.availability);
  const first = '/catalog' + (params.size ? '?' + params : '');
  if (data.nextCursor) params.set('cursor', data.nextCursor);
  const links = [
    filters.after ? '<a href="' + escape(first) + '">Первая страница</a>' : '',
    data.nextCursor ? '<a href="/catalog?' + escape(params.toString()) + '">Следующая страница</a>' : '',
  ].join('');
  return renderPublicPage('Каталог Smpl', `
    <form class="filters" action="/catalog" method="get" aria-label="Фильтры каталога">
      <label class="search">Название или артикул
        <input type="search" name="q" value="${escape(filters.q)}" maxlength="100">
      </label>
      <label>Цена от, ₸
        <input name="minPrice" value="${escape(filters.minPrice)}" inputmode="decimal">
      </label>
      <label>Цена до, ₸
        <input name="maxPrice" value="${escape(filters.maxPrice)}" inputmode="decimal">
      </label>
      <label>Наличие <select name="availability">
        <option value="all">Все товары</option>
        <option value="in-stock"${filters.availability === 'in-stock' ? ' selected' : ''}>В наличии</option>
        <option value="out-of-stock"${filters.availability === 'out-of-stock' ? ' selected' : ''}>Нет в наличии</option>
      </select></label>
      <button type="submit">Найти товары</button>
    </form>
    ${error ? '<p role="alert">' + escape(error) + '</p>' : renderProductCards(data.items)}
    ${links ? '<nav class="pages" aria-label="Страницы каталога">' + links + '</nav>' : ''}
  `);
}

@Controller()
class StorefrontsController {
  constructor(private readonly database: Database) {}

  @Get('v1/catalog')
  @Header('Cache-Control', 'no-store')
  readCatalog(@Query() query: Record<string, unknown>) {
    return this.search(readCatalogFilters(query));
  }

  @Get('catalog')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  async catalog(
    @Query() query: Record<string, unknown>, @Res({ passthrough: true }) response: { status(code: number): void },
  ) {
    try {
      const filters = readCatalogFilters(query);
      return catalogPage(filters, await this.search(filters));
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      response.status(400);
      return catalogPage(readCatalogFilters({}), { items: [], nextCursor: null }, error.message);
    }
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
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'")
  async page(@Param('slug') slug: string, @Query('after') after?: unknown) {
    return renderStorefront(await this.find(slug, after));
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
    const { q, min, max, inStock, after, hash } = filters;
    const { rows: [{ data }] } = await this.database.pool.query<{
      data: { items: PublicProduct[]; next: CatalogKey | null };
    }>('SELECT public.read_public_catalog($1, $2, $3, $4, $5, $6, $7) AS data',
      [q || null, min, max, inStock, after?.rank ?? null, after?.sku ?? null, after?.slug ?? null]);
    return { items: data.items, nextCursor: data.next ? encodeCatalogCursor(data.next, hash) : null };
  }
}

@Module({ imports: [DatabaseModule], controllers: [StorefrontsController] })
export class StorefrontsModule {}
