import { BadRequestException } from '@nestjs/common';

export function readPayment(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Укажите данные перевода.');
  const { reference: raw, amountMinor, receivedOn } = body as Record<string, unknown>;
  const reference = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!/^[A-Z0-9][A-Z0-9._/-]{0,79}$/.test(reference)) {
    throw new BadRequestException('Введите идентификатор перевода из выписки.');
  }
  if (typeof amountMinor !== 'string' || !/^[1-9][0-9]{0,19}$/.test(amountMinor)) {
    throw new BadRequestException('Укажите положительную сумму поступления в тиынах.');
  }
  if (typeof receivedOn !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(receivedOn) || receivedOn.startsWith('0000')) {
    throw new BadRequestException('Укажите дату поступления.');
  }
  const date = new Date(receivedOn + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== receivedOn) {
    throw new BadRequestException('Укажите действительную дату поступления.');
  }
  return { reference, amountMinor, receivedOn };
}
