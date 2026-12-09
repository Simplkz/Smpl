import { BadRequestException } from '@nestjs/common';
import type { Database } from '../database';

export interface ProductCategory {
  slug: string;
  name: string;
}

export function readCategorySlug(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(value)) {
    throw new BadRequestException('Выберите категорию из списка.');
  }
  return value;
}

export async function listProductCategories(database: Database) {
  const { rows } = await database.pool.query<ProductCategory>(
    'SELECT slug, name FROM public.product_categories ORDER BY display_order',
  );
  return rows;
}
