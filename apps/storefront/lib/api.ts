import 'server-only';

// Server-side client for the public Smpl API. Only public, published data passes through here;
// requests carry no cookies, so nothing private can be rendered or cached by the storefront.
const base = process.env.SMPL_API_URL ?? 'http://127.0.0.1:3001';

export interface Category { slug: string; name: string }
export interface CategoryAvailability extends Category { availableCount: string }
export interface Seller {
  slug: string;
  name: string;
  /** Catalog cards only: the seller's reputation summary, the same figures as the reputation endpoint. */
  reputation?: SellerSummary | null;
}

export interface SellerSummary {
  status: 'insufficient' | 'rated';
  level: number | null;
  ratings: Pick<RatingSummary, 'count' | 'average'>;
}

export interface Product {
  ref: string;
  sku: string;
  name: string;
  description: string;
  priceMinor: string;
  inStock: boolean;
  photoUrl?: string;
  /** Product page only: every photo, main first. */
  photos?: string[];
  /** Product page only: what the seller listed, e.g. «Материал» — «сталь». */
  attributes?: ProductAttribute[];
  category?: Category;
  seller?: Seller;
}

export interface ProductAttribute { name: string; value: string }

export interface Page<T> { items: T[]; nextCursor: string | null }

export interface Storefront extends Page<Product> { storefront: Seller }

interface Metric { count: number; total: number }

export interface RatingSummary {
  count: number;
  average: string | null;
  distribution: Record<'1' | '2' | '3' | '4' | '5', number>;
}

export interface Reputation {
  status: 'insufficient' | 'rated';
  level: number | null;
  sales: number;
  windowDays: number;
  handlingDays: number;
  metrics: { cancellations: Metric; lateShipments: Metric; completion: Metric; claims: Metric & { measured: boolean } };
  ratings: RatingSummary;
}

export interface Review {
  id: string;
  rating: number;
  text: string | null;
  createdAt: string;
  edited: boolean;
  reply: { text: string; at: string } | null;
}

export interface Reviews extends Page<Review> { summary: RatingSummary }

export interface Question {
  id: string;
  text: string;
  createdAt: string;
  answer: { text: string; at: string; edited: boolean } | null;
}

export interface Questions extends Page<Question> { total: number }

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function get<T>(path: string, params?: URLSearchParams): Promise<T> {
  const url = new URL(path, base);
  if (params) url.search = params.toString();
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
  if (!response.ok) throw new ApiError(response.status, `${response.status} ${path}`);
  return response.json() as Promise<T>;
}

/** Returns null for 404 so pages can render "not found" instead of an error. */
async function optional<T>(path: string, params?: URLSearchParams): Promise<T | null> {
  try {
    return await get<T>(path, params);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

const ref = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const storeSlug = /^shop-[0-9a-f]{32}$/;

export const isProductRef = (value: string) => ref.test(value);
export const isStoreSlug = (value: string) => storeSlug.test(value);

export const api = {
  catalog: (params: URLSearchParams) => get<Page<Product>>('/v1/catalog', params),
  categories: () => get<Category[]>('/v1/categories'),
  categoryAvailability: () => get<CategoryAvailability[]>('/v1/categories/availability'),
  product: (productRef: string) => (isProductRef(productRef) ? optional<Product & { seller: Seller }>(`/v1/products/${productRef}`) : null),
  reviews: (productRef: string, before?: string) =>
    get<Reviews>(`/v1/products/${productRef}/reviews`, before && isProductRef(before) ? new URLSearchParams({ before }) : undefined),
  questions: (productRef: string, before?: string) =>
    get<Questions>(`/v1/products/${productRef}/questions`, before && isProductRef(before) ? new URLSearchParams({ before }) : undefined),
  storefront: (slug: string, after?: string) =>
    (isStoreSlug(slug) ? optional<Storefront>(`/v1/storefronts/${slug}`, after ? new URLSearchParams({ after }) : undefined) : null),
  reputation: (slug: string) => (isStoreSlug(slug) ? optional<Reputation>(`/v1/storefronts/${slug}/reputation`) : null),
};
