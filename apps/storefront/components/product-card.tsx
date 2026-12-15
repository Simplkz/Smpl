import type { Product } from '@/lib/api';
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
        {item.seller ? <span className="seller-name" translate="no">{item.seller.name}</span> : null}
      </div>
    </li>
  );
}
