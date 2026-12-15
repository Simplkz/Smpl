import type { Metadata } from 'next';
import { ProductGrid } from '@/components/product-card';
import { api, ApiError, type Category, type Page, type Product } from '@/lib/api';
import { dictionary, isLocale, type Locale } from '@/lib/i18n';
import { localizedMetadata } from '@/lib/site';

const filterKeys = ['q', 'category', 'minPrice', 'maxPrice', 'availability', 'sort'] as const;
const sorts = ['relevance', 'price-asc', 'price-desc', 'newest'] as const;
type Search = Awaited<PageProps<'/[lang]/catalog'>['searchParams']>;

function value(search: Search, key: string, max: number) {
  const raw = search[key];
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text.length <= max ? text : '';
}

function readFilters(search: Search) {
  const filters = {
    q: value(search, 'q', 100),
    category: value(search, 'category', 32),
    minPrice: value(search, 'minPrice', 16),
    maxPrice: value(search, 'maxPrice', 16),
    availability: value(search, 'availability', 12),
    sort: value(search, 'sort', 12),
  };
  const cursor = value(search, 'cursor', 382);
  return { filters, cursor: /^[A-Za-z0-9_-]+$/.test(cursor) ? cursor : '' };
}

function query(filters: Record<string, string>, extra: Record<string, string> = {}) {
  const params = new URLSearchParams();
  for (const key of filterKeys) {
    const item = filters[key];
    if (item && !(key === 'availability' && item === 'all') && !(key === 'sort' && item === 'relevance')) params.set(key, item);
  }
  for (const [key, item] of Object.entries(extra)) params.set(key, item);
  return params;
}

export async function generateMetadata({ params, searchParams }: PageProps<'/[lang]/catalog'>): Promise<Metadata> {
  const { lang } = await params;
  const locale: Locale = isLocale(lang) ? lang : 'ru';
  const t = dictionary(locale);
  const { filters, cursor } = readFilters(await searchParams);
  const categoryName = filters.category ? t.categoryNames[filters.category] : undefined;
  const indexable = !filters.q && !filters.minPrice && !filters.maxPrice && !cursor
    && (!filters.availability || filters.availability === 'all') && (!filters.sort || filters.sort === 'relevance');
  const path = '/catalog' + (categoryName ? `?category=${encodeURIComponent(filters.category)}` : '');
  return {
    ...localizedMetadata(locale, path, categoryName ?? t.catalogTitle),
    ...(indexable ? {} : { robots: { index: false, follow: true } }),
  };
}

export default async function Catalog({ params, searchParams }: PageProps<'/[lang]/catalog'>) {
  const { lang } = await params;
  const locale: Locale = isLocale(lang) ? lang : 'ru';
  const t = dictionary(locale);
  const { filters, cursor } = readFilters(await searchParams);

  let data: Page<Product> = { items: [], nextCursor: null };
  let error = '';
  const [categories] = await Promise.all([
    api.categories().catch((): Category[] => []),
    api.catalog(query(filters, cursor ? { cursor } : {})).then((result) => { data = result; }).catch((reason: unknown) => {
      if (!(reason instanceof ApiError) || reason.status !== 400) throw reason;
      error = t.catalogError;
    }),
  ]);

  const categoryName = filters.category ? t.categoryNames[filters.category] ?? categories.find((c) => c.slug === filters.category)?.name : undefined;
  const heading = filters.q ? t.searchResults : categoryName ?? t.catalogTitle;
  const base = `/${locale}/catalog`;
  const firstHref = base + (query(filters).size ? `?${query(filters)}` : '');
  const nextHref = data.nextCursor ? `${base}?${query(filters, { cursor: data.nextCursor })}` : null;
  const hasFilters = [...query(filters).keys()].some((key) => key !== 'q');

  return (
    <>
      <nav className="breadcrumbs" aria-label={t.breadcrumbs}>
        <ol>
          <li><a href={`/${locale}`}>{t.home}</a></li>
          <li>{categoryName ? <a href={base}>{t.nav.catalog}</a> : <span aria-current="page">{t.nav.catalog}</span>}</li>
          {categoryName ? <li><span aria-current="page">{categoryName}</span></li> : null}
        </ol>
      </nav>
      <div className="section-heading">
        <h1>{heading}</h1>
        {filters.q ? <p className="muted">{t.queryLabel(filters.q)}</p> : null}
      </div>
      <div className="catalog-layout">
        <details className="filter-panel card" open={hasFilters}>
          <summary id="filter-title">{t.filters}</summary>
          <form className="filters" action={base} method="get" aria-labelledby="filter-title">
            {filters.q ? <input type="hidden" name="q" value={filters.q} /> : null}
            <label>{t.sort}
              <select name="sort" defaultValue={filters.sort || 'relevance'}>
                {sorts.map((sort) => <option key={sort} value={sort}>{t.sortLabels[sort]}</option>)}
              </select>
            </label>
            <label>{t.category}
              <select name="category" defaultValue={filters.category}>
                <option value="">{t.allCategories}</option>
                {categories.map((category) => <option key={category.slug} value={category.slug}>{t.categoryNames[category.slug] ?? category.name}</option>)}
              </select>
            </label>
            <fieldset>
              <legend>{t.price}</legend>
              <div className="price-fields">
                <label>{t.priceFrom}<input name="minPrice" defaultValue={filters.minPrice} inputMode="decimal" /></label>
                <label>{t.priceTo}<input name="maxPrice" defaultValue={filters.maxPrice} inputMode="decimal" /></label>
              </div>
            </fieldset>
            <label>{t.availability}
              <select name="availability" defaultValue={filters.availability || 'all'}>
                <option value="all">{t.availabilityAll}</option>
                <option value="in-stock">{t.inStock}</option>
                <option value="out-of-stock">{t.outOfStock}</option>
              </select>
            </label>
            <button type="submit">{t.apply}</button>
            {hasFilters ? <a href={filters.q ? `${base}?${new URLSearchParams({ q: filters.q })}` : base}>{t.resetFilters}</a> : null}
          </form>
        </details>
        <div>
          {error ? <p className="alert" role="alert">{error}</p> : data.items.length
            ? <ProductGrid items={data.items} locale={locale} heading="h2" label={t.products} />
            : (
              <div className="empty-state">
                <h2>{t.nothingFound}</h2>
                <p>{t.nothingFoundHint}</p>
                <a href={base}>{t.backToCatalog}</a>
              </div>
            )}
          {cursor || nextHref ? (
            <nav className="pages" aria-label={t.pages}>
              {cursor ? <a className="button secondary" href={firstHref}>{t.firstPage}</a> : null}
              {nextHref ? <a className="button secondary" href={nextHref}>{t.nextPage}</a> : null}
            </nav>
          ) : null}
        </div>
      </div>
    </>
  );
}
