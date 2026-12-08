import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Database } from '../database';

interface Offer {
  ref: string;
  sku: string;
  name: string;
  price_minor: string;
  stock_quantity: number;
  seller_slug: string;
  seller_name: string;
}

interface LineRecord {
  id: string;
  product_ref: string;
  quantity: number;
  price_at_addition: string;
  sku: string;
  name: string;
  seller_slug: string;
  seller_name: string;
  price_minor: string | null;
  stock_quantity: number | null;
}

interface LineView {
  id: string;
  productRef: string;
  sku: string;
  name: string;
  quantity: number;
  status: 'available' | 'insufficient_stock' | 'unavailable';
  priceMinor: string | null;
  addedPriceMinor: string;
  priceChanged: boolean;
  lineTotalMinor: string | null;
}

@Injectable()
export class CartService {
  constructor(private readonly database: Database) {}

  read(userId: string) {
    return this.database.withCompanyContext(userId, '', async (client) => {
      const { rows } = await client.query<LineRecord>(
        `WITH lines AS (SELECT * FROM cart_items WHERE user_id = $1)
         SELECT l.id, l.product_ref, l.quantity, l.price_at_addition,
                COALESCE(p.sku, l.product_sku) AS sku,
                COALESCE(p.name, l.product_name) AS name,
                COALESCE(p.seller_slug, l.seller_slug) AS seller_slug,
                COALESCE(p.seller_name, l.seller_name) AS seller_name,
                p.price_minor, p.stock_quantity
         FROM lines l
         LEFT JOIN read_cart_offers(ARRAY(SELECT product_ref FROM lines)) p ON p.ref = l.product_ref
         ORDER BY l.added_at, l.id`, [userId],
      );
      const groups = new Map<string, { seller: { slug: string; name: string }; items: LineView[]; subtotal: bigint }>();
      let total = 0n;
      let blockedItems = 0;
      for (const row of rows) {
        const status = row.stock_quantity === null ? 'unavailable'
          : row.stock_quantity < row.quantity ? 'insufficient_stock' : 'available';
        const price = row.price_minor;
        const lineTotal = status === 'available' && price !== null ? BigInt(price) * BigInt(row.quantity) : null;
        if (lineTotal === null) blockedItems++;
        const view: LineView = {
          id: row.id, productRef: row.product_ref, sku: row.sku, name: row.name, quantity: row.quantity, status,
          priceMinor: price, addedPriceMinor: row.price_at_addition,
          priceChanged: price !== null && price !== row.price_at_addition,
          lineTotalMinor: lineTotal === null ? null : String(lineTotal),
        };
        let group = groups.get(row.seller_slug);
        if (!group) {
          group = { seller: { slug: row.seller_slug, name: row.seller_name }, items: [], subtotal: 0n };
          groups.set(row.seller_slug, group);
        }
        group.items.push(view);
        group.subtotal += lineTotal ?? 0n;
        total += lineTotal ?? 0n;
      }
      return {
        currency: 'KZT',
        groups: [...groups.values()].map(({ seller, items, subtotal }) => ({ seller, items, subtotalMinor: String(subtotal) })),
        totalMinor: String(total), blockedItems,
      };
    });
  }

  add(userId: string, ref: string, count: number) {
    return this.change(userId, async (client) => {
      const result = await client.query<{ id: string; quantity: number }>(
        'SELECT id, quantity FROM cart_items WHERE user_id = $1 AND product_ref = $2', [userId, ref],
      );
      const existing = result.rows[0];
      if (!existing) {
        const { rows: [{ full }] } = await client.query<{ full: boolean }>(
          'SELECT count(*) >= 100 AS full FROM cart_items WHERE user_id = $1', [userId],
        );
        if (full) throw new ConflictException('В корзине может быть до 100 разных товаров.');
      }
      const quantity = (existing?.quantity ?? 0) + count;
      const product = await this.requireAvailable(client, ref, quantity);
      if (existing) return this.updateQuantity(client, userId, existing.id, quantity);
      const { rows } = await client.query<{ id: string; quantity: number }>(
        `INSERT INTO cart_items (user_id, product_ref, quantity, price_at_addition,
            product_name, product_sku, seller_slug, seller_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, quantity`,
        [userId, ref, quantity, product.price_minor, product.name, product.sku, product.seller_slug, product.seller_name],
      );
      return rows[0];
    });
  }

  setQuantity(userId: string, id: string, quantity: number) {
    return this.change(userId, async (client) => {
      const { rows: [item] } = await client.query<{ product_ref: string }>(
        'SELECT product_ref FROM cart_items WHERE user_id = $1 AND id = $2', [userId, id],
      );
      if (!item) throw new NotFoundException('Позиция корзины не найдена.');
      await this.requireAvailable(client, item.product_ref, quantity);
      return this.updateQuantity(client, userId, id, quantity);
    });
  }

  remove(userId: string, id: string) {
    return this.change(userId, async (client) => {
      const result = await client.query('DELETE FROM cart_items WHERE user_id = $1 AND id = $2', [userId, id]);
      if (!result.rowCount) throw new NotFoundException('Позиция корзины не найдена.');
    });
  }

  private async requireAvailable(client: PoolClient, ref: string, quantity: number) {
    const { rows: [offer] } = await client.query<Offer>('SELECT * FROM read_cart_offers($1::uuid[])', [[ref]]);
    if (!offer) throw new ConflictException('Товар больше недоступен.');
    if (quantity > 999 || quantity > offer.stock_quantity) {
      throw new ConflictException('Выбранное количество недоступно.');
    }
    return offer;
  }

  private async updateQuantity(client: PoolClient, userId: string, id: string, quantity: number) {
    const { rows } = await client.query<{ id: string; quantity: number }>(
      'UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND id = $2 RETURNING id, quantity',
      [userId, id, quantity],
    );
    return rows[0];
  }

  private change<T>(userId: string, task: (client: PoolClient) => Promise<T>) {
    return this.database.withCompanyContext(userId, '', async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 817423))', [userId]);
      return task(client);
    });
  }
}
