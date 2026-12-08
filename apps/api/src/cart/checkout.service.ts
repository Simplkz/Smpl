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

  private async receipt(client: PoolClient, id: string) {
    const { rows: [{ data }] } = await client.query<{ data: object | null }>(
      'SELECT public.read_cart_checkout($1) AS data', [id],
    );
    if (!data) throw new NotFoundException('Заказы не найдены.');
    return data;
  }
}
