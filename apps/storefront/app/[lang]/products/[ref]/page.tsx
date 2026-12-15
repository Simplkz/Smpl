import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache, Fragment } from 'react';
import { AddToCart } from '@/components/add-to-cart';
import { QuestionsSection, ReviewsSection } from '@/components/feedback';
import { ProductGallery } from '@/components/product-gallery';
import { RecentlyViewed, TrackView } from '@/components/recently-viewed';
import { RatingLine, ReputationCard } from '@/components/reputation';
import { api } from '@/lib/api';
import { dictionary, isLocale, legacyHref, type Locale } from '@/lib/i18n';
import { localizedMetadata, money } from '@/lib/site';

export const dynamicParams = true;

const loadProduct = cache((ref: string) => api.product(ref));

function cursor(raw: string | string[] | undefined) {
  return typeof raw === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw) ? raw : undefined;
}

export async function generateMetadata({ params, searchParams }: PageProps<'/[lang]/products/[ref]'>): Promise<Metadata> {
  const { lang, ref } = await params;
  const locale: Locale = isLocale(lang) ? lang : 'ru';
  const product = await loadProduct(ref);
  if (!product) return { title: dictionary(locale).productUnavailable, robots: { index: false } };
  const search = await searchParams;
  const description = product.description ? product.description.slice(0, 160) : undefined;
  const metadata = localizedMetadata(locale, `/products/${product.ref}`, product.name, description);
  const paged = cursor(search.reviews) || cursor(search.questions);
  return { ...metadata, ...(paged ? { robots: { index: false, follow: true } } : {}),
    openGraph: { ...metadata.openGraph, type: 'website', ...(product.photoUrl ? { images: [product.photoUrl] } : {}) } };
}

export default async function ProductPage({ params, searchParams }: PageProps<'/[lang]/products/[ref]'>) {
  const { lang, ref } = await params;
  const locale: Locale = isLocale(lang) ? lang : 'ru';
  const t = dictionary(locale);
  const product = await loadProduct(ref);
  if (!product) notFound();
  const search = await searchParams;
  const reviewsBefore = cursor(search.reviews);
  const questionsBefore = cursor(search.questions);
  const [reputation, reviews, questions] = await Promise.all([
    api.reputation(product.seller.slug),
    api.reviews(product.ref, reviewsBefore),
    api.questions(product.ref, questionsBefore),
  ]);

  const path = `/${locale}/products/${product.ref}`;
  const storeHref = `/${locale}/stores/${product.seller.slug}`;
  const categoryName = product.category ? t.categoryNames[product.category.slug] ?? product.category.name : undefined;
  const loginHref = legacyHref(`/?next=${encodeURIComponent(path)}`, locale);
  const photos = product.photos ?? (product.photoUrl ? [product.photoUrl] : []);

  return (
    <>
      <TrackView product={{ ref: product.ref, name: product.name, photoUrl: product.photoUrl }} />
      <nav className="breadcrumbs" aria-label={t.breadcrumbs}>
        <ol>
          <li><a href={`/${locale}`}>{t.home}</a></li>
          <li><a href={`/${locale}/catalog`}>{t.nav.catalog}</a></li>
          {product.category ? <li><a href={`/${locale}/catalog?category=${encodeURIComponent(product.category.slug)}`}>{categoryName}</a></li> : null}
          <li><span aria-current="page" translate="no">{product.name}</span></li>
        </ol>
      </nav>

      <div className="product-layout">
        <ProductGallery photos={photos} name={product.name}
          labels={{ gallery: t.productPhotos, photoOf: photos.map((_, index) => t.photoOf(index + 1, photos.length)) }} />
        <div className="buy-box">
          <h1 translate="no">{product.name}</h1>
          <p><a href="#reviews"><RatingLine summary={reviews.summary} locale={locale} /></a></p>
          <span className={product.inStock ? 'availability in-stock' : 'availability'}>{product.inStock ? t.inStock : t.outOfStock}</span>
          <span className="price">{money(locale, product.priceMinor)}</span>
          {product.inStock ? (
            <AddToCart productRef={product.ref} cartHref={legacyHref('/cart', locale)} loginHref={loginHref} showServerMessage={locale === 'ru'}
              labels={{ addToCart: t.addToCart, added: t.added, goToCart: t.goToCart, loginForCart: t.loginForCart, login: t.login, cartError: t.cartError }} />
          ) : null}
          <p>{t.seller}: <a href={storeHref} translate="no">{product.seller.name}</a></p>
          <section className="protection" aria-labelledby="protection-title">
            <h2 id="protection-title">{t.protectionTitle}</h2>
            <p>{t.protectionText}</p>
          </section>
        </div>
      </div>

      <section className="section card" aria-labelledby="details-title">
        <h2 id="details-title">{t.details}</h2>
        <dl className="specs">
          {product.attributes?.map(({ name, value }) => (
            <Fragment key={name}><dt translate="no">{name}</dt><dd translate="no">{value}</dd></Fragment>
          ))}
          <dt>{t.sku}</dt><dd className="mono" translate="no">{product.sku}</dd>
          {categoryName ? <><dt>{t.category}</dt><dd>{categoryName}</dd></> : null}
          <dt>{t.availability}</dt><dd>{product.inStock ? t.inStock : t.outOfStock}</dd>
          <dt>{t.seller}</dt><dd translate="no">{product.seller.name}</dd>
          <dt>{t.delivery}</dt><dd>{t.deliveryValue}</dd>
        </dl>
        {product.description ? (
          <>
            <h3 className="section">{t.description}</h3>
            <p translate="no">{product.description}</p>
          </>
        ) : null}
      </section>

      {reputation ? (
        <div className="section">
          <ReputationCard reputation={reputation} locale={locale} sellerName={product.seller.name} storeHref={storeHref} />
        </div>
      ) : null}

      <ReviewsSection reviews={reviews} locale={locale}
        moreHref={reviews.nextCursor ? `${path}?reviews=${reviews.nextCursor}#reviews` : null} />
      <QuestionsSection questions={questions} locale={locale} productRef={product.ref}
        moreHref={questions.nextCursor ? `${path}?questions=${questions.nextCursor}#questions` : null} />

      <RecentlyViewed locale={locale} title={t.recent} clearLabel={t.clearRecent} exclude={product.ref} />
    </>
  );
}
