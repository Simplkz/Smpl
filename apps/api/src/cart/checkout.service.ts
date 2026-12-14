import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Database } from '../database';

export interface CheckoutLine {
  id: string;
  quantity: number;
  priceMinor: string;
}

const conflicts: Record<string, string> = {
  SM010: 'Этот ключ уже использован для другого оформления.',
  SM011: 'Цена или состав корзины изменились. Проверьте корзину и подтвердите заново.',
  SM012: 'Один из товаров больше недоступен.',
  SM013: 'Для одного из товаров недостаточно свободного остатка.',
  SM076: 'Один из продавцов временно приостановил приём новых заказов.',
};

@Injectable()
export class CheckoutService {
  constructor(private readonly database: Database) {}

  async create(buyerId: string, key: string, lines: CheckoutLine[]) {
    try {
      return await this.database.withCompanyContext(buyerId, '', async (client) => {
        const { rows: [{ id }] } = await client.query<{ id: string }>(
          'SELECT public.checkout_cart($1, $2::jsonb) AS id',
          [key, JSON.stringify(lines)],
        );
        return this.receipt(client, id);
      });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && typeof error.code === 'string' &&
          Object.hasOwn(conflicts, error.code)) {
        throw new ConflictException(conflicts[error.code]);
      }
      throw error;
    }
  }

  read(buyerId: string, id: string) {
    return this.database.withCompanyContext(buyerId, '', (client) => this.receipt(client, id));
  }

  async confirmReceipt(buyerId: string, checkoutId: string, orderId: string) {
    try {
      return await this.database.withCompanyContext(buyerId, '', async (client) => {
        await client.query('SELECT public.confirm_order_receipt($1, $2)', [checkoutId, orderId]);
        return this.receipt(client, checkoutId);
      });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error) {
        if (error.code === 'SM022') throw new NotFoundException('Заказ не найден.');
        if (error.code === 'SM050') throw new ConflictException('Подтвердить получение можно после отгрузки.');
        if (error.code === 'SM080') throw new ConflictException('По заказу оформляется возврат.');
      }
      throw error;
    }
  }

  private async receipt(client: PoolClient, id: string) {
    const { rows: [{ data }] } = await client.query<{ data: object | null }>(
      `WITH receipt AS MATERIALIZED (SELECT public.read_cart_checkout($1) AS data)
       SELECT jsonb_set(data, '{orders}', (
         SELECT coalesce(jsonb_agg(
           item || CASE WHEN info IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('returnInfo', info) END
           ORDER BY position
         ), '[]'::jsonb)
         FROM jsonb_array_elements(data->'orders') WITH ORDINALITY AS entry(item, position)
         CROSS JOIN LATERAL (SELECT public.read_order_return((item->>'id')::uuid) AS info) AS returns
       )) AS data FROM receipt`, [id],
    );
    if (!data) throw new NotFoundException('Заказы не найдены.');
    return data;
  }
}
