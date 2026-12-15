import type { Metadata } from 'next';
import { ProductGrid } from '@/components/product-card';
import { RecentlyViewed } from '@/components/recently-viewed';
import { api, type CategoryAvailability, type Page, type Product } from '@/lib/api';
import { dictionary, isLocale, type Locale } from '@/lib/i18n';
import { count, localizedMetadata } from '@/lib/site';

const homeProducts = 12;

export async function generateMetadata({ params }: PageProps<'/[lang]'>): Promise<Metadata> {
  const { lang } = await params;
  const locale: Locale = isLocale(lang) ? lang : 'ru';
  const t = dictionary(locale);
  return { ...localizedMetadata(locale, '', `Smpl — ${t.tagline}`, t.heroLead), title: { absolute: `Smpl — ${t.tagline}` } };
}

export default async function Home({ params }: PageProps<'/[lang]'>) {
  const { lang } = await params;
  const locale: Locale = isLocale(lang) ? lang : 'ru';
  const t = dictionary(locale);
  const [categories, catalog] = await Promise.all([
    api.categoryAvailability().catch((): CategoryAvailability[] => []),
    api.catalog(new URLSearchParams({ availability: 'in-stock', sort: 'newest' })).catch((): Page<Product> => ({ items: [], nextCursor: null })),
  ]);

  return (
    <>
      <section className="hero" aria-labelledby="hero-title">
        <h1 id="hero-title">{t.heroTitle}</h1>
        <p>{t.heroLead}</p>
        <a className="button" href={`/${locale}/catalog`}>{t.heroAction}</a>
      </section>

      {categories.length ? (
        <nav className="section" aria-labelledby="categories-title">
          <h2 id="categories-title">{t.categories}</h2>
          <ul className="category-grid">
            {categories.map((category) => (
              <li key={category.slug}>
                <a href={`/${locale}/catalog?category=${encodeURIComponent(category.slug)}&availability=in-stock`}>
                  <strong>{t.categoryNames[category.slug] ?? category.name}</strong>
                  <span>{t.inStockCount(count(locale, category.availableCount))}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      <section className="section" aria-labelledby="products-title">
        <div className="section-heading">
          <h2 id="products-title">{t.newProducts}</h2>
          <a href={`/${locale}/catalog`}>{t.showAll}</a>
        </div>
        {catalog.items.length
          ? <ProductGrid items={catalog.items.slice(0, homeProducts)} locale={locale} label={t.newProducts} />
          : <div className="empty-state"><h3>{t.noProductsYet}</h3></div>}
      </section>

      <RecentlyViewed locale={locale} title={t.recent} clearLabel={t.clearRecent} />
    </>
  );
}
