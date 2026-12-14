import { BadRequestException } from '@nestjs/common';

export const orderStatuses = ['reserved', 'confirmed', 'cancelled', 'paid', 'shipped', 'completed'] as const;
export type OrderStatus = (typeof orderStatuses)[number];

export function readOrderStatusFilter(status: unknown): OrderStatus | null {
  if (status === undefined) return null;
  const match = orderStatuses.find((entry) => entry === status);
  if (!match) throw new BadRequestException('Недопустимый статус заказа.');
  return match;
}

export function readDate(value: unknown) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) {
    throw new BadRequestException('Укажите дату в формате YYYY-MM-DD.');
  }
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('Выберите существующую календарную дату.');
  }
  return value;
}

export function readOrderReportPeriod(rawFrom: unknown, rawTo: unknown) {
  const from = readDate(rawFrom);
  const to = readDate(rawTo);
  if (!from || !to || from > to) {
    throw new BadRequestException('Укажите начало и окончание периода в правильном порядке.');
  }
  return { from, to };
}
