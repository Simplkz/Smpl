import { BadRequestException } from '@nestjs/common';

export const documentLanguages = ['ru', 'kk'] as const;
export type DocumentLanguage = (typeof documentLanguages)[number];

export function readDocumentLanguage(value: unknown): DocumentLanguage {
  if (value === undefined) return 'ru';
  const match = documentLanguages.find((language) => language === value);
  if (!match) throw new BadRequestException('Выберите язык документа: ru или kk.');
  return match;
}

export function documentLocale(language: DocumentLanguage) {
  return language === 'kk' ? 'kk-KZ' : 'ru-KZ';
}
