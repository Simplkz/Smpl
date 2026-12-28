// Invented data of the purchase preparation (TAP-125): a list of items, approvals inside a company, past purchases.
// No real suppliers, people or prices. The rules are those of the site.
import type { Unit } from './compare.ts';
import type { Text } from './data.ts';
import { priceRange, researchPrices } from './research.ts';

const text = (ru: string, kk: string, en: string): Text => ({ ru, kk, en });

export interface ListItem { id: string; name: Text; qty: number; unit: Unit; prices: number[] }
export const listTitle = text('Электрика для склада', 'Қойманың электр жабдығы', 'Electrics for a warehouse');
export const listItems: ListItem[] = [
  { id: 'l1', name: text('Кабель ВВГнг-LS 3x2,5', 'ВВГнг-LS 3x2,5 кабелі', 'Cable VVGng-LS 3x2.5'), qty: 600, unit: 'm', prices: researchPrices.map((x) => x.priceMinor) },
  { id: 'l2', name: text('Автоматический выключатель 16 А', '16 А автоматты ажыратқыш', 'Circuit breaker 16 A'), qty: 40, unit: 'pcs', prices: [185_000, 190_000, 198_000] },
  { id: 'l3', name: text('Лоток кабельный 100x50', '100x50 кабель науасы', 'Cable tray 100x50'), qty: 120, unit: 'm', prices: [] },
];

/** The median of five and more prices, the average of fewer, nothing without a price. */
export function guidePrice(prices: number[]): number | null {
  if (!prices.length) return null;
  return priceRange(prices).medianMinor ?? Math.round(prices.reduce((sum, x) => sum + x, 0) / prices.length);
}
/** Only items with a price are summed; the others are named, never hidden. */
export function listBudget(items: ListItem[]) {
  const without = items.filter((x) => !x.prices.length);
  return { totalMinor: items.reduce((sum, x) => sum + (guidePrice(x.prices) ?? 0) * x.qty, 0), priced: items.length - without.length, without };
}

/** The lines Klick read from one offer, with the item it suggests; '' - none. */
export const offerFrom = text('Предложение Е (пример)', 'Е ұсынысы (мысал)', 'Offer F (example)');
export const offerLines: Array<{ id: string; line: Text; priceMinor: number; unit: Unit; guess: string }> = [
  { id: 'f1', line: text('Каб. ВВГнг(А)-LS 3х2.5', 'ВВГнг(А)-LS 3х2.5 каб.', 'Cab. VVGng(A)-LS 3x2.5'), priceMinor: 44_600, unit: 'm', guess: 'l1' },
  { id: 'f2', line: text('Лоток перфорированный 100х50', 'Перфорацияланған науа 100х50', 'Perforated tray 100x50'), priceMinor: 162_000, unit: 'm', guess: 'l3' },
  { id: 'f3', line: text('Стяжка кабельная, упаковка', 'Кабель қысқышы, қаптама', 'Cable ties, a pack'), priceMinor: 95_000, unit: 'pack', guess: '' },
];

export type Outcome = 'approved' | 'returned' | 'recalled';
export interface Approval { id: string; what: Text; no: number; side: 'waiting' | 'sent'; who: Text; at: string; note?: Text; path?: string; outcome?: Outcome; remark?: Text }
const buyerColleague = text('сотрудник закупок (пример)', 'сатып алу қызметкері (мысал)', 'a purchasing colleague (example)');
const owner = text('владелец компании (пример)', 'компания иесі (мысал)', 'the owner of the company (example)');
export const approvals: Approval[] = [
  { id: 'a1', what: listTitle, no: 1, side: 'waiting', who: buyerColleague, at: '2026-12-16', note: text('Без лотка: по нему ещё нет цен.', 'Науасыз: ол бойынша әзірге баға жоқ.', 'Without the tray: it has no prices yet.'), path: 'buyer/research/list' },
  { id: 'a2', what: text('Спецодежда для монтажников (пример)', 'Монтаждаушыларға арналған арнайы киім (мысал)', 'Workwear for fitters (example)'), no: 2, side: 'sent', who: owner, at: '2026-12-15' },
  { id: 'a3', what: text('Кабель для мастерской (пример)', 'Шеберханаға арналған кабель (мысал)', 'Cable for the workshop (example)'), no: 1, side: 'waiting', who: buyerColleague, at: '2026-12-09', outcome: 'returned', remark: text('Добавьте ещё две цены.', 'Тағы екі баға қосыңыз.', 'Add two more prices.') },
];

/** same: VAT and delivery are known and equal, so the prices may be compared. */
export interface PastPurchase { at: string; supplier: Text; priceMinor: number; same: boolean }
const supA = text('Поставщик А (пример)', 'А жеткізушісі (мысал)', 'Supplier A (example)');
const supB = text('Поставщик Б (пример)', 'Б жеткізушісі (мысал)', 'Supplier B (example)');
export const pastGoods: Array<{ id: string; name: Text; unit: Unit; purchases: PastPurchase[] }> = [
  { id: 'h1', name: text('Кабель ВВГнг-LS 3x2,5', 'ВВГнг-LS 3x2,5 кабелі', 'Cable VVGng-LS 3x2.5'), unit: 'm', purchases: [
    { at: '2026-11-05', supplier: supA, priceMinor: 43_600, same: true },
    { at: '2026-07-20', supplier: supB, priceMinor: 40_000, same: true },
    { at: '2026-03-12', supplier: supA, priceMinor: 41_000, same: true },
    { at: '2025-12-02', supplier: supB, priceMinor: 36_500, same: false },
  ] },
  { id: 'h2', name: text('Автоматический выключатель 16 А', '16 А автоматты ажыратқыш', 'Circuit breaker 16 A'), unit: 'pcs', purchases: [
    { at: '2026-10-14', supplier: supB, priceMinor: 184_000, same: true },
    { at: '2026-05-18', supplier: supA, priceMinor: 192_000, same: true },
  ] },
];
/** Newest first. Purchases on unknown terms stay in the table and out of the figures. */
export function pastFigures(purchases: PastPurchase[]) {
  const prices = [...purchases].filter((x) => x.same).sort((a, b) => b.at.localeCompare(a.at)).map((x) => x.priceMinor);
  if (!prices.length) return null;
  return { lastMinor: prices[0]!, lowestMinor: Math.min(...prices), meanMinor: Math.round(prices.reduce((sum, x) => sum + x, 0) / prices.length),
    changePct: prices.length > 1 ? Math.round((prices[0]! / prices[1]! - 1) * 1000) / 10 : null };
}
