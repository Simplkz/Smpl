import type { MetadataRoute } from 'next';
import { api, type Category, type Product } from '@/lib/api';
import { locales } from '@/lib/i18n';
import { absolute } from '@/lib/site';

// Built per request from the public API, so it lists only what is published right now.
export const dynamic = 'force-dynamic';

const maxCatalogPages = 40;

function entry(path: string, priority: number): MetadataRoute.Sitemap[number] {
  return {
    url: absolute(`/ru${path}`),
    changeFrequency: 'daily',
    priority,
    alternates: { languages: Object.fromEntries(locales.map((code) => [code === 'kk' ? 'kk-KZ' : 'ru-KZ', absolute(`/${code}${path}`)])) },
  };
}

async function publishedProducts() {
  const products: Product[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxCatalogPages; page++) {
    const params = new URLSearchParams(cursor ? { cursor } : {});
    const result = await api.catalog(params);
    products.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return products;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [categories, products] = await Promise.all([api.categories().catch((): Category[] => []), publishedProducts()]);
  const stores = [...new Set(products.flatMap((product) => (product.seller ? [product.seller.slug] : [])))];
  return [
    entry('', 1),
    entry('/catalog', 0.9),
    ...categories.map((category) => entry(`/catalog?category=${encodeURIComponent(category.slug)}`, 0.8)),
    ...stores.map((slug) => entry(`/stores/${slug}`, 0.6)),
    ...products.map((product) => entry(`/products/${product.ref}`, 0.7)),
  ];
}
