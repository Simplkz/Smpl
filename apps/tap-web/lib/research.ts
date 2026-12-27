// One invented market research (TAP-104, TAP-115 on the site). No real makes, suppliers or prices.
import type { Text } from './data.ts';

export interface ResearchPrice { source: Text; date: string; priceMinor: number }
export const researchPrices: ResearchPrice[] = [
  { source: { ru: 'Прайс А (пример)', kk: 'А прайсы (мысал)', en: 'Price list A (example)' }, date: '2026-12-10', priceMinor: 43_000 },
  { source: { ru: 'Прайс Б (пример)', kk: 'Б прайсы (мысал)', en: 'Price list B (example)' }, date: '2026-12-10', priceMinor: 44_000 },
  { source: { ru: 'Предложение В (пример)', kk: 'В ұсынысы (мысал)', en: 'Offer C (example)' }, date: '2026-12-11', priceMinor: 45_500 },
  { source: { ru: 'Прайс Г (пример)', kk: 'Г прайсы (мысал)', en: 'Price list D (example)' }, date: '2026-12-11', priceMinor: 47_000 },
  { source: { ru: 'Предложение Д (пример)', kk: 'Д ұсынысы (мысал)', en: 'Offer E (example)' }, date: '2026-12-12', priceMinor: 49_000 },
];

/** As on the site: under five comparable prices there is no median. */
export function priceRange(prices: number[]) {
  const sorted = [...prices].sort((a, b) => a - b), n = sorted.length, half = Math.floor(n / 2);
  const median = n % 2 ? sorted[half]! : Math.round((sorted[half - 1]! + sorted[half]!) / 2);
  return { count: n, minMinor: sorted[0]!, maxMinor: sorted[n - 1]!, medianMinor: n < 5 ? null : median };
}

/** 'unknown': nobody answered. It is never shown as a match. */
export type Point = 'meets' | 'differs' | 'check' | 'unknown';
export interface Comparison { name: Text; asked: Text; must: boolean; answers: Array<{ state: Point; value?: Text }> }
export const researchModels: Text[] = [
  { ru: 'Кабель марки А (пример)', kk: 'А маркалы кабель (мысал)', en: 'Cable of make A (example)' },
  { ru: 'Кабель марки Б (пример)', kk: 'Б маркалы кабель (мысал)', en: 'Cable of make B (example)' },
];
const same = (text: string): Text => ({ ru: text, kk: text, en: text });
export const researchSpec: Comparison[] = [
  { name: { ru: 'Число жил', kk: 'Өзек саны', en: 'Number of cores' }, asked: same('3'), must: true, answers: [{ state: 'meets', value: same('3') }, { state: 'meets', value: same('3') }] },
  { name: { ru: 'Сечение жилы', kk: 'Өзек қимасы', en: 'Core section' }, asked: { ru: '2,5 мм²', kk: '2,5 мм²', en: '2.5 mm²' }, must: true, answers: [{ state: 'meets', value: { ru: '2,5 мм²', kk: '2,5 мм²', en: '2.5 mm²' } }, { state: 'differs', value: { ru: '1,5 мм²', kk: '1,5 мм²', en: '1.5 mm²' } }] },
  { name: { ru: 'Материал жилы', kk: 'Өзек материалы', en: 'Core material' }, asked: { ru: 'медь', kk: 'мыс', en: 'copper' }, must: true, answers: [{ state: 'meets', value: { ru: 'медь', kk: 'мыс', en: 'copper' } }, { state: 'unknown' }] },
  { name: { ru: 'Цвет оболочки', kk: 'Қабық түсі', en: 'Sheath colour' }, asked: { ru: 'чёрный', kk: 'қара', en: 'black' }, must: false, answers: [{ state: 'unknown' }, { state: 'meets', value: { ru: 'чёрный', kk: 'қара', en: 'black' } }] },
];
