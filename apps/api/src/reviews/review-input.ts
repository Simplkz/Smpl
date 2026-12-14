import { BadRequestException } from '@nestjs/common';

const word = (pattern: string) => new RegExp('(?<![\\p{L}\\p{N}_])(?:' + pattern + ')(?![\\p{L}\\p{N}_])', 'iu');

// Reviews, replies and seller questions stay on the platform: contact details and off-platform
// channels are rejected with an explanation instead of being silently removed.
const contactPatterns = [
  /(?:\+?\d[\s().-]*){10,}/u,
  /[^\s@]+@[^\s@]+\.[^\s@]{2,}/u,
  /(?:https?:\/\/|www\.)\S/iu,
  word('[a-z0-9-]{2,}\\.(?:kz|ru|com|net|org|info|me|io|shop|store|su|biz|рф|қаз)'),
  /(?:^|[\s(])@[a-z0-9_]{4,}/iu,
  word('whats\\s?app|telegram|viber|instagram|insta|ватсап|вотсап|вацап|уатсап|телеграм|телеграмм|телега|вайбер|инстаграм|инста'),
];

export function containsContactDetails(text: string) {
  return contactPatterns.some((pattern) => pattern.test(text));
}

export function readText(value: unknown, { max, required, label }: { max: number; required: boolean; label: string }) {
  if (value === undefined || value === null) {
    if (required) throw new BadRequestException('Заполните поле «' + label + '».');
    return null;
  }
  if (typeof value !== 'string') throw new BadRequestException('Поле «' + label + '» должно быть текстом.');
  const text = value.replace(/\r\n?/g, '\n').trim();
  if (!text) {
    if (required) throw new BadRequestException('Заполните поле «' + label + '».');
    return null;
  }
  if ([...text].length > max) {
    throw new BadRequestException('Поле «' + label + '» может содержать до ' + max + ' символов.');
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) {
    throw new BadRequestException('Уберите из текста служебные символы.');
  }
  if (containsContactDetails(text)) {
    throw new BadRequestException('Уберите телефоны, адреса почты, ссылки и названия мессенджеров. Общение с продавцом идёт через Smpl.');
  }
  return text;
}

export function readRating(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5) {
    throw new BadRequestException('Оценка — от 1 до 5.');
  }
  return value;
}

export function readObject(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Нужен JSON-объект.');
  }
  return body as Record<string, unknown>;
}

export const cancellationReasons = ['buyer_request', 'no_payment', 'out_of_stock', 'cannot_fulfil', 'other'] as const;
export const reportReasons = ['spam', 'offensive', 'personal_data', 'not_about_product', 'fake', 'other'] as const;
