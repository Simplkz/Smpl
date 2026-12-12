import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Database } from '../database';

export interface ProductInput {
  sku: string;
  name: string;
  description?: string;
  priceMinor: string;
  stock: number;
  categorySlug?: string | null;
}

export type ProductStatus = 'active' | 'archived';
export type ProductChanges = Partial<ProductInput> & { status?: ProductStatus };

const fields = `id, sku, name, description, price_minor::text AS "priceMinor", stock, status,
  category_slug AS "categorySlug", photo_id IS NOT NULL AS "hasPhoto",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

@Injectable()
export class ProductsService {
  constructor(private readonly database: Database) {}

  list(userId: string, companyId: string, status: ProductStatus, before: string | null) {
    return this.inCatalog(userId, companyId, false, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `SELECT ${fields} FROM products WHERE company_id = $1 AND status = $2
         AND ($3::uuid IS NULL OR (created_at, id) < (
           SELECT created_at, id FROM products WHERE company_id = $1 AND id = $3
         ))
         ORDER BY created_at DESC, id DESC LIMIT 51`, [companyId, status, before],
      );
      const items = rows.slice(0, 50);
      return { items, nextCursor: rows.length > 50 ? items[items.length - 1].id : null };
    });
  }

  exportCatalog(userId: string, companyId: string) {
    return this.inCatalog(userId, companyId, false, async (client) => {
      const { rows } = await client.query<{
        sku: string; name: string; description: string; price: string; stock: number; reserved_stock: number;
        status: ProductStatus; category_slug: string | null;
      }>(
        `SELECT sku, name, description, (price_minor::numeric / 100)::numeric(21, 2)::text AS price,
                stock, reserved_stock, status, category_slug
         FROM products WHERE company_id = $1 ORDER BY sku`, [companyId],
      );
      const header = 'Артикул,Название,Описание,Цена (KZT),Остаток,Резерв,Статус,Категория';
      const lines = rows.map((row) => [
        row.sku, row.name, row.description, row.price, String(row.stock), String(row.reserved_stock),
        row.status === 'active' ? 'Активен' : 'В архиве', row.category_slug ?? '',
      ].map((value) => {
        // Quote CSV fields and prevent spreadsheet clients from interpreting product text as formulas.
        const safe = /^\s*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
        return '"' + safe.replace(/"/g, '""') + '"';
      }).join(','));
      return Buffer.from('\ufeff' + [header, ...lines].join('\r\n') + '\r\n', 'utf8');
    });
  }

  get(userId: string, companyId: string, id: string) {
    return this.inCatalog(userId, companyId, false, async (client) => {
      const result = await client.query(
        `SELECT ${fields} FROM products WHERE company_id = $1 AND id = $2`, [companyId, id],
      );
      return this.product(result.rows);
    });
  }

  create(userId: string, companyId: string, input: ProductInput) {
    return this.inCatalog(userId, companyId, true, async (client) => {
      const result = await client.query(
        `INSERT INTO products (company_id, sku, name, description, price_minor, stock, category_slug)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${fields}`,
        [companyId, input.sku, input.name, input.description ?? '', input.priceMinor, input.stock, input.categorySlug ?? null],
      );
      return this.product(result.rows);
    });
  }

  update(userId: string, companyId: string, id: string, changes: ProductChanges) {
    return this.inCatalog(userId, companyId, true, async (client) => {
      const result = await client.query(
        `UPDATE products SET sku = COALESCE($3, sku), name = COALESCE($4, name),
           description = COALESCE($5, description), price_minor = COALESCE($6, price_minor),
           stock = COALESCE($7, stock), status = COALESCE($8, status),
           category_slug = CASE WHEN $9 THEN $10 ELSE category_slug END, updated_at = now()
         WHERE company_id = $1 AND id = $2 RETURNING ${fields}`,
        [companyId, id, changes.sku, changes.name, changes.description, changes.priceMinor, changes.stock, changes.status,
          changes.categorySlug !== undefined, changes.categorySlug ?? null],
      );
      return this.product(result.rows);
    });
  }

  assertOwner(userId: string, companyId: string) {
    return this.inCatalog(userId, companyId, true, async () => undefined);
  }

  readPhoto(userId: string, companyId: string, id: string) {
    return this.inCatalog(userId, companyId, false, async (client) => {
      const { rows } = await client.query<{ photo_content: Buffer }>(
        'SELECT photo_content FROM products WHERE company_id = $1 AND id = $2 AND photo_id IS NOT NULL',
        [companyId, id],
      );
      return this.product(rows).photo_content;
    });
  }

  writePhoto(userId: string, companyId: string, id: string, photo: Buffer | null) {
    return this.inCatalog(userId, companyId, true, async (client) => {
      const { rows } = await client.query(
        `UPDATE products SET photo_content = $3, updated_at = now(),
           photo_id = CASE WHEN $3::bytea IS NULL THEN NULL ELSE gen_random_uuid() END
         WHERE company_id = $1 AND id = $2 RETURNING ${fields}`, [companyId, id, photo],
      );
      return this.product(rows);
    });
  }

  existingSkus(userId: string, companyId: string, skus: string[]) {
    return this.inCatalog(userId, companyId, true, async (client) => {
      const { rows } = await client.query<{ sku: string }>(
        'SELECT sku FROM products WHERE company_id = $1 AND sku = ANY($2::text[])', [companyId, skus],
      );
      return new Set(rows.map(({ sku }) => sku));
    });
  }

  importNewProducts(userId: string, companyId: string, products: ProductInput[]) {
    return this.inCatalog(userId, companyId, true, async (client) => {
      const { rows } = await client.query<{ sku: string }>(
        `INSERT INTO products (company_id, sku, name, description, price_minor, stock)
         SELECT $1, sku, name, description, "priceMinor", stock
         FROM jsonb_to_recordset($2::jsonb) AS p(sku text, name text, description text, "priceMinor" bigint, stock integer)
         ORDER BY sku
         ON CONFLICT (company_id, sku) DO NOTHING RETURNING sku`,
        [companyId, JSON.stringify(products)],
      );
      return { created: rows.length, skipped: products.length - rows.length };
    });
  }

  private product<T>(rows: T[]): T {
    if (!rows.length) throw new NotFoundException('Product not found');
    return rows[0];
  }

  private async inCatalog<T>(
    userId: string, companyId: string, ownerOnly: boolean, operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.database.withCompanyContext(userId, companyId, async (client) => {
        const { rows: [membership] } = await client.query<{ role: string }>(
          'SELECT role FROM company_members WHERE company_id = $1 AND user_id = $2',
          [companyId, userId],
        );
        if (!membership) throw new NotFoundException('Company not found');
        if (ownerOnly && membership.role !== 'owner') {
          throw new ForbiddenException('Only company owners may edit products');
        }
        return operation(client);
      });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && error.code === 'SM060') {
        throw new ConflictException('Достигнут лимит активных товаров на текущем тарифе.');
      }
      if (typeof error === 'object' && error && 'code' in error && error.code === '23503' &&
          'constraint' in error && error.constraint === 'products_category_fk') {
        throw new BadRequestException('Выберите категорию из списка.');
      }
      if (typeof error === 'object' && error && 'code' in error && error.code === '23514' &&
          'constraint' in error && error.constraint === 'products_reservations_fit') {
        throw new ConflictException('Остаток не может быть меньше уже зарезервированного количества.');
      }
      if (typeof error === 'object' && error && 'code' in error && error.code === '23505' &&
          'constraint' in error && error.constraint === 'products_company_sku_unique') {
        throw new ConflictException('A product with this SKU already exists in the company');
      }
      throw error;
    }
  }
}
