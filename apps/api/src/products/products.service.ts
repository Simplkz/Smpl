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
  attributes?: ProductAttribute[];
}

export interface ProductAttribute { name: string; value: string }

export type ProductStatus = 'active' | 'archived';
export type ProductChanges = Partial<ProductInput> & { status?: ProductStatus };

// extraPhotos: the gallery after the main photo, in display order (045).
const fields = `id, sku, name, description, price_minor::text AS "priceMinor", stock, status,
  category_slug AS "categorySlug", photo_id IS NOT NULL AS "hasPhoto", attributes,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('id', ph.id) ORDER BY ph.position), '[]'::jsonb)
   FROM product_photos ph WHERE ph.product_id = products.id) AS "extraPhotos",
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
        `INSERT INTO products (company_id, sku, name, description, price_minor, stock, category_slug, attributes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${fields}`,
        [companyId, input.sku, input.name, input.description ?? '', input.priceMinor, input.stock, input.categorySlug ?? null,
          JSON.stringify(input.attributes ?? [])],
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
           category_slug = CASE WHEN $9 THEN $10 ELSE category_slug END,
           attributes = COALESCE($11::jsonb, attributes), updated_at = now()
         WHERE company_id = $1 AND id = $2 RETURNING ${fields}`,
        [companyId, id, changes.sku, changes.name, changes.description, changes.priceMinor, changes.stock, changes.status,
          changes.categorySlug !== undefined, changes.categorySlug ?? null,
          changes.attributes === undefined ? null : JSON.stringify(changes.attributes)],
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

  /** Replaces the main photo, or removes it: then the first gallery photo, if any, becomes the main one. */
  writePhoto(userId: string, companyId: string, id: string, photo: Buffer | null) {
    return this.inCatalog(userId, companyId, true, async (client) => {
      await this.lockProduct(client, companyId, id);
      let content = photo;
      if (!content) {
        const { rows: [next] } = await client.query<{ content: Buffer }>(
          `DELETE FROM product_photos WHERE id = (
             SELECT id FROM product_photos WHERE product_id = $1 AND company_id = $2 ORDER BY position LIMIT 1
           ) RETURNING content`, [id, companyId],
        );
        content = next?.content ?? null;
      }
      return this.setMainPhoto(client, companyId, id, content);
    });
  }

  /** Adds a photo: the main one if the product has none yet, otherwise the next one in the gallery. */
  addPhoto(userId: string, companyId: string, id: string, photo: Buffer) {
    return this.inCatalog(userId, companyId, true, async (client) => {
      const { photo_id: main } = await this.lockProduct(client, companyId, id);
      if (!main) return this.setMainPhoto(client, companyId, id, photo);
      await client.query(
        `INSERT INTO product_photos (product_id, company_id, position, content)
         SELECT $1, $2, coalesce(max(position), 0) + 1, $3 FROM product_photos WHERE product_id = $1`,
        [id, companyId, photo],
      );
      return this.touch(client, companyId, id);
    });
  }

  readGalleryPhoto(userId: string, companyId: string, id: string, photoId: string) {
    return this.inCatalog(userId, companyId, false, async (client) => {
      const { rows } = await client.query<{ content: Buffer }>(
        'SELECT content FROM product_photos WHERE company_id = $1 AND product_id = $2 AND id = $3',
        [companyId, id, photoId],
      );
      if (!rows.length) throw new NotFoundException('Photo not found');
      return rows[0].content;
    });
  }

  removeGalleryPhoto(userId: string, companyId: string, id: string, photoId: string) {
    return this.inCatalog(userId, companyId, true, async (client) => {
      await this.lockProduct(client, companyId, id);
      const removed = await client.query(
        'DELETE FROM product_photos WHERE company_id = $1 AND product_id = $2 AND id = $3', [companyId, id, photoId],
      );
      if (!removed.rowCount) throw new NotFoundException('Photo not found');
      return this.touch(client, companyId, id);
    });
  }

  /** Makes a gallery photo the main one; the previous main photo takes its place in the gallery. */
  makeMainPhoto(userId: string, companyId: string, id: string, photoId: string) {
    return this.inCatalog(userId, companyId, true, async (client) => {
      const { photo_content: previous } = await this.lockProduct(client, companyId, id);
      const { rows: [chosen] } = await client.query<{ content: Buffer; position: number }>(
        'DELETE FROM product_photos WHERE company_id = $1 AND product_id = $2 AND id = $3 RETURNING content, position',
        [companyId, id, photoId],
      );
      if (!chosen) throw new NotFoundException('Photo not found');
      if (previous) await client.query(
        'INSERT INTO product_photos (product_id, company_id, position, content) VALUES ($1, $2, $3, $4)',
        [id, companyId, chosen.position, previous],
      );
      return this.setMainPhoto(client, companyId, id, chosen.content);
    });
  }

  private async lockProduct(client: PoolClient, companyId: string, id: string) {
    const { rows } = await client.query<{ photo_id: string | null; photo_content: Buffer | null }>(
      'SELECT photo_id, photo_content FROM products WHERE company_id = $1 AND id = $2 FOR UPDATE', [companyId, id],
    );
    return this.product(rows);
  }

  // Every new content gets a new id: public photo URLs never show stale bytes.
  private async setMainPhoto(client: PoolClient, companyId: string, id: string, photo: Buffer | null) {
    const { rows } = await client.query(
      `UPDATE products SET photo_content = $3, updated_at = now(),
         photo_id = CASE WHEN $3::bytea IS NULL THEN NULL ELSE gen_random_uuid() END
       WHERE company_id = $1 AND id = $2 RETURNING ${fields}`, [companyId, id, photo],
    );
    return this.product(rows);
  }

  private async touch(client: PoolClient, companyId: string, id: string) {
    const { rows } = await client.query(
      `UPDATE products SET updated_at = now() WHERE company_id = $1 AND id = $2 RETURNING ${fields}`, [companyId, id],
    );
    return this.product(rows);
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
      if (typeof error === 'object' && error && 'code' in error && error.code === 'SM070') {
        throw new ConflictException('У товара может быть до 8 фото. Удалите лишнее, чтобы добавить новое.');
      }
      if (typeof error === 'object' && error && 'code' in error && error.code === 'SM071') {
        throw new ConflictException('Сначала загрузите главное фото.');
      }
      if (typeof error === 'object' && error && 'code' in error && error.code === '23514' &&
          'constraint' in error && error.constraint === 'products_attributes_valid') {
        throw new BadRequestException('Проверьте характеристики: до 20 пар, название до 60 символов, значение до 200.');
      }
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
