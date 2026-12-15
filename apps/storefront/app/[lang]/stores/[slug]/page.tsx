import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { ProductGrid } from '@/components/product-card';
import { ReputationCard } from '@/components/reputation';
import { api } from '@/lib/api';
import { dictionary, isLocale, type Locale } from '@/lib/i18n';
import { localizedMetadata } from '@/lib/site';

export const dynamicParams = true;

function after(raw: string | string[] | undefined) {
  return typeof raw === 'string' && /^[A-Z0-9][A-Z0-9._/-]{0,63}$/.test(raw) ? raw : undefined;
}

const loadStore = cache((slug: string, cursor?: string) => api.storefront(slug, cursor));

export async function generateMetadata({ params, searchParams }: PageProps<'/[lang]/stores/[slug]'>): Promise<Metadata> {
  const { lang, slug } = await params;
  const locale: Locale = isLocale(lang) ? lang : 'ru';
  const cursor = after((await searchParams).after);
  const store = await loadStore(slug, cursor);
  if (!store) return { title: dictionary(locale).notFoundTitle, robots: { index: false } };
  return { ...localizedMetadata(locale, `/stores/${slug}`, store.storefront.name), ...(cursor ? { robots: { index: false, follow: true } } : {}) };
}

export default async function StorePage({ params, searchParams }: PageProps<'/[lang]/stores/[slug]'>) {
  const { lang, slug } = await params;
  const locale: Locale = isLocale(lang) ? lang : 'ru';
  const t = dictionary(locale);
  const cursor = after((await searchParams).after);
  const [store, reputation] = await Promise.all([loadStore(slug, cursor), api.reputation(slug)]);
  if (!store) notFound();
  const base = `/${locale}/stores/${slug}`;

  return (
    <>
      <nav className="breadcrumbs" aria-label={t.breadcrumbs}>
        <ol>
          <li><a href={`/${locale}`}>{t.home}</a></li>
          <li><span aria-current="page" translate="no">{store.storefront.name}</span></li>
        </ol>
      </nav>
      <h1 translate="no">{store.storefront.name}</h1>
      {reputation ? <ReputationCard reputation={reputation} locale={locale} /> : null}
      <section className="section" aria-labelledby="store-products">
        <h2 id="store-products">{t.storeProducts}</h2>
        {store.items.length
          ? <ProductGrid items={store.items} locale={locale} label={t.storeProducts} />
          : <p className="empty-state">{t.storeEmpty}</p>}
        {cursor || store.nextCursor ? (
          <nav className="pages" aria-label={t.pages}>
            {cursor ? <a className="button secondary" href={base}>{t.firstPage}</a> : null}
            {store.nextCursor ? <a className="button secondary" href={`${base}?after=${encodeURIComponent(store.nextCursor)}`}>{t.nextPage}</a> : null}
          </nav>
        ) : null}
      </section>
    </>
  );
}
