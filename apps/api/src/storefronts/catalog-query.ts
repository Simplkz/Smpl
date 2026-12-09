import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { readCategorySlug } from '../products/product-categories';
import { readPriceInTiyn } from '../products/product-input';

export interface CatalogKey {
  value: string;
  sku: string;
  slug: string;
}

export const catalogSortLabels = {
  relevance: 'По релевантности',
  'price-asc': 'Сначала дешевле',
  'price-desc': 'Сначала дороже',
  newest: 'Сначала новые',
} as const;

type CatalogSort = keyof typeof catalogSortLabels;

function field(value: unknown, max: number) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value) ||
      Buffer.from(value).toString() !== value) {
    throw new BadRequestException('Проверьте параметры поиска.');
  }
  return value.trim();
}

export function readCatalogFilters(query: Record<string, unknown>) {
  const q = field(query.q, 100);
  const categoryInput = field(query.category, 32);
  const category = categoryInput ? readCategorySlug(categoryInput) : null;
  const minPrice = field(query.minPrice, 16);
  const maxPrice = field(query.maxPrice, 16);
  const availability = field(query.availability, 12) || 'all';
  const sortInput = field(query.sort, 12) || 'relevance';
  if (!Object.hasOwn(catalogSortLabels, sortInput)) {
    throw new BadRequestException('Выберите поддерживаемый порядок сортировки.');
  }
  const sort = sortInput as CatalogSort;
  if (!['all', 'in-stock', 'out-of-stock'].includes(availability)) {
    throw new BadRequestException('Выберите поддерживаемый фильтр наличия.');
  }
  const min = minPrice ? readPriceInTiyn(minPrice) : null;
  const max = maxPrice ? readPriceInTiyn(maxPrice) : null;
  if (min !== null && max !== null && BigInt(min) > BigInt(max)) {
    throw new BadRequestException('Минимальная цена не может превышать максимальную.');
  }
  const inStock = availability === 'all' ? null : availability === 'in-stock';
  const scope = [q.toLowerCase(), min, max, inStock];
  if (category) scope.push(category);
  const hash = createHash('sha256').update(JSON.stringify(sort === 'relevance' ? scope : [...scope, { sort }]))
    .digest('base64url');
  return {
    q, min, max, minPrice, maxPrice, availability, inStock, category, sort, hash,
    after: readCursor(field(query.cursor, 382), hash, sort),
  };
}

function readCursor(value: string, hash: string, sort: CatalogSort): CatalogKey | null {
  if (!value) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new BadRequestException('Курсор каталога повреждён.');
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw new BadRequestException('Курсор каталога повреждён.');
  }
  if (!Array.isArray(parts) || parts.length !== 4 || parts[3] !== hash) {
    throw new BadRequestException('Откройте первую страницу с выбранными фильтрами и сортировкой.');
  }
  const [sortValue, sku, slug] = parts;
  const validSortValue = sort === 'relevance'
    ? sortValue === 0 || sortValue === 1
    : typeof sortValue === 'string' && /^(?:0|-?[1-9][0-9]{0,19})$/.test(sortValue);
  if (!validSortValue || typeof sku !== 'string' || !/^[A-Z0-9][A-Z0-9._/-]{0,63}$/.test(sku) ||
      typeof slug !== 'string' || !/^shop-[0-9a-f]{32}$/.test(slug)) {
    throw new BadRequestException('Курсор каталога повреждён.');
  }
  return { value: String(sortValue), sku, slug };
}

export function encodeCatalogCursor(key: CatalogKey, hash: string, sort: CatalogSort) {
  return Buffer.from(JSON.stringify([sort === 'relevance' ? Number(key.value) : key.value, key.sku, key.slug, hash]))
    .toString('base64url');
}
