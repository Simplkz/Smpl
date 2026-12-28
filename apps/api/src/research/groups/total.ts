import type { ResearchBody, count } from '../research-body';

// TAP-119: the sum of a list of positions. Only what is counted alike is added: positions on different terms of VAT or delivery get
// sums of their own, and a position without a price is named, never taken for zero. The rules for people: docs/research/METHOD.md.
export interface Position { id: string; no: number; title: string; categoryCode: string; context: string; body: ResearchBody; revision: number; archived: boolean }
export interface Row {
  id: string; no: number; title: string; qty: string; unit: string; prices: number; used: number; warnings: number; level: 'high' | 'medium' | 'low';
  basis: { vat: 'included' | 'excluded'; delivery: 'included' | 'excluded' };
  estimate: ReturnType<typeof count>['summary']['estimate'];
}
export interface Sum { vat: 'included' | 'excluded'; delivery: 'included' | 'excluded'; count: number; minMinor: string; midMinor: string; maxMinor: string }
export interface Total { sums: Sum[]; positions: number; priced: number; /** the numbers of positions without a budget */ without: number[]; /** a budget on one price only */ single: number[]; /** price lists only, no offers */ catalog: number[] }

export const row = (x: Position, counted: ReturnType<typeof count>): Row => ({
  id: x.id, no: x.no, title: x.title, qty: x.body.need.qty, unit: x.body.need.unit, prices: x.body.prices.length, used: counted.rows.filter((y) => y.used).length, warnings: counted.warnings.length,
  level: counted.summary.quality.level, basis: { vat: x.body.basis.vat, delivery: x.body.basis.delivery }, estimate: counted.summary.estimate,
});

export function total(rows: Row[]): Total {
  const sums = new Map<string, Sum>();
  for (const { basis, estimate } of rows) {
    if (!estimate) continue;
    const key = `${basis.vat} ${basis.delivery}`, sum = sums.get(key) ?? { ...basis, count: 0, minMinor: '0', midMinor: '0', maxMinor: '0' };
    sum.count += 1;
    for (const part of ['minMinor', 'midMinor', 'maxMinor'] as const) sum[part] = (BigInt(sum[part]) + BigInt(estimate[part])).toString();
    sums.set(key, sum);
  }
  const numbers = (of: (x: Row) => boolean) => rows.filter(of).map((x) => x.no);
  return { sums: [...sums.values()].sort((a, b) => b.count - a.count), positions: rows.length, priced: rows.filter((x) => x.estimate).length, without: numbers((x) => !x.estimate),
    single: numbers((x) => x.estimate?.count === 1), catalog: numbers((x) => x.estimate?.kind === 'catalog') };
}
