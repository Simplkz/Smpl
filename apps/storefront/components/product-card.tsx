import type { Product, SellerSummary } from '@/lib/api';
import { RatingLine } from './reputation';
import { dictionary, type Locale } from '@/lib/i18n';
import { money } from '@/lib/site';

export function ProductGrid({ items, locale, heading = 'h3', label }: {
  items: Product[]; locale: Locale; heading?: 'h2' | 'h3'; label: string;
}) {
  return (
    <ul className="products" aria-label={label}>
      {items.map((item, index) => <ProductCard key={item.ref} item={item} locale={locale} heading={heading} eager={index < 2} />)}
    </ul>
  );
}

function ProductCard({ item, locale, heading: Heading, eager }: { item: Product; locale: Locale; heading: 'h2' | 'h3'; eager: boolean }) {
  const t = dictionary(locale);
  return (
    <li className="product-card">
      {item.photoUrl
        ? <img className="product-photo" src={item.photoUrl} alt="" width={320} height={240}
          loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : 'auto'} decoding="async" />
        : <div className="product-photo placeholder" aria-hidden="true">Smpl</div>}
      <div className="product-body">
        <span className={item.inStock ? 'availability in-stock' : 'availability'}>{item.inStock ? t.inStock : t.outOfStock}</span>
        <Heading><a href={`/${locale}/products/${item.ref}`} translate="no">{item.name}</a></Heading>
        <span className="price">{money(locale, item.priceMinor)}</span>
        {item.seller ? (
          <div className="seller-line">
            <span className="seller-name" translate="no">{item.seller.name}</span>
            {item.seller.reputation !== undefined
              ? <SellerSummaryLine summary={item.seller.reputation} sellerName={item.seller.name} locale={locale} />
              : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}

// Catalog cards: stars and average when buyers have rated the seller, the level once it has enough sales
// (ADR-002), otherwise "new seller". The figures are those of the seller's reputation page.
function SellerSummaryLine({ summary, sellerName, locale }: {
  summary: SellerSummary | null; sellerName: string; locale: Locale;
}) {
  const t = dictionary(locale);
  const level = summary?.status === 'rated' && summary.level ? summary.level : null;
  const rated = Boolean(summary?.ratings.count && summary.ratings.average);
  if (!summary || (!rated && !level)) return <span className="seller-rating new-seller">{t.newSeller}</span>;
  return (
    <span className="seller-rating" role="group" aria-label={t.sellerRatingLabel(sellerName)}>
      {rated ? <RatingLine summary={summary.ratings} locale={locale} /> : null}
      {level ? <span className="seller-level">{t.level(level)}</span> : null}
    </span>
  );
}
