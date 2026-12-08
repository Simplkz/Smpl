import { BadRequestException } from '@nestjs/common';

const orderStatuses = ['reserved', 'confirmed', 'cancelled', 'paid', 'shipped', 'completed'] as const;
export type OrderStatus = (typeof orderStatuses)[number];

export function readOrderStatusFilter(status: unknown): OrderStatus | null {
  if (status === undefined) return null;
  const match = orderStatuses.find((entry) => entry === status);
  if (!match) throw new BadRequestException('Недопустимый статус заказа.');
  return match;
}
