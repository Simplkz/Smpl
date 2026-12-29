// Offer arithmetic and comparison rules (ARCHITECTURE.md, section 6).
// Mock-ups only: in P0-core the server computes the same in the transaction that stores an offer version.
// Money is in whole tiyn (1 ₸ = 100 tiyn). Plain TypeScript without runtime features,
// so `node test/check.mjs` can import it directly.

export type Unit = 'pcs' | 'm' | 'kg' | 'pack' | 'job' | 'hour' | 'm2' | 't' | 'm3' | 'l';
export type VatStatus = 'payer' | 'non_payer';
export type DeliveryMode = 'to_buyer' | 'pickup';

export interface RequestItem {
  id: string;
  name: string;
  qty: number;
  unit: Unit;
}

export interface OfferLine {
  itemId: string;
  qty: number;
  unit: Unit;
  unitPriceMinor: number; // without VAT
  isAnalog: boolean;
}

export interface OfferVersion {
  lines: OfferLine[];
  vatStatus: VatStatus;
  deliveryMode: DeliveryMode;
  deliveryMinor: number | null; // null: cost not known yet
}

export interface OfferTotals {
  netMinor: number;
  vatMinor: number;
  grossMinor: number;
  deliveryMinor: number | null;
  payableMinor: number | null; // gross + delivery; null when delivery is unknown
}

export type Coverage = 'full' | 'partial';
export type Verdict = 'comparable' | 'needs_clarification' | 'partial';

export interface Assessment extends OfferTotals {
  coverage: Coverage;
  verdict: Verdict;
  reasons: string[];
  hasAnalogs: boolean;
  cheapest: boolean;
}

// VAT rate in basis points. [ФАКТ из мастер-промта, проверить заново: 16 % с 01.01.2026.]
// In P0-core the rate comes from the vat_rates table by the date of the offer version.
export const VAT_RATE_BP = 1600;

export function lineNetMinor(line: OfferLine): number {
  // Quantities may have three decimals (kilograms); round each line to a whole tiyn.
  return Math.round(line.unitPriceMinor * line.qty);
}

export function offerTotals(version: OfferVersion, rateBp: number = VAT_RATE_BP): OfferTotals {
  const netMinor = version.lines.reduce((sum, line) => sum + lineNetMinor(line), 0);
  const vatMinor = version.vatStatus === 'payer' ? Math.round((netMinor * rateBp) / 10000) : 0;
  const grossMinor = netMinor + vatMinor;
  const deliveryMinor = version.deliveryMode === 'pickup' ? 0 : version.deliveryMinor;
  return {
    netMinor,
    vatMinor,
    grossMinor,
    deliveryMinor,
    payableMinor: deliveryMinor === null ? null : grossMinor + deliveryMinor,
  };
}

export function assessOffer(items: RequestItem[], version: OfferVersion, rateBp: number = VAT_RATE_BP): Assessment {
  const totals = offerTotals(version, rateBp);
  const reasons: string[] = [];
  const byItem = new Map(version.lines.map((line) => [line.itemId, line]));
  const missing = items.filter((item) => !byItem.has(item.id));
  const coverage: Coverage = missing.length === 0 ? 'full' : 'partial';
  if (coverage === 'partial') reasons.push('missing_items');
  for (const item of items) {
    const line = byItem.get(item.id);
    if (!line) continue;
    if (line.unit !== item.unit) reasons.push('unit_differs');
    else if (line.qty !== item.qty) reasons.push('qty_differs');
  }
  if (version.deliveryMode === 'pickup') reasons.push('pickup');
  if (totals.deliveryMinor === null) reasons.push('delivery_unknown');
  const verdict: Verdict = coverage === 'partial' ? 'partial' : reasons.length ? 'needs_clarification' : 'comparable';
  return {
    ...totals,
    coverage,
    verdict,
    reasons: [...new Set(reasons)],
    hasAnalogs: version.lines.some((line) => line.isAnalog),
    cheapest: false,
  };
}

// Labels the lowest payable sum among comparable offers only. Partial offers and offers
// that need clarification never get the label. Ties label every offer with that sum.
export function compareOffers<T extends { version: OfferVersion }>(items: RequestItem[], offers: T[],
  rateBp: number = VAT_RATE_BP): Array<T & { assessment: Assessment }> {
  const assessed = offers.map((offer) => ({ ...offer, assessment: assessOffer(items, offer.version, rateBp) }));
  const comparable = assessed.filter((offer) => offer.assessment.verdict === 'comparable');
  if (comparable.length >= 2) {
    const min = Math.min(...comparable.map((offer) => offer.assessment.payableMinor as number));
    for (const offer of comparable) offer.assessment.cheapest = offer.assessment.payableMinor === min;
  }
  const rank = { comparable: 0, needs_clarification: 1, partial: 2 } as const;
  return assessed.sort((a, b) => rank[a.assessment.verdict] - rank[b.assessment.verdict] ||
    (a.assessment.payableMinor ?? Number.MAX_SAFE_INTEGER) - (b.assessment.payableMinor ?? Number.MAX_SAFE_INTEGER));
}

// Parses a tenge amount typed by a person ("12 500,50") into tiyn; null if it is not a valid sum.
export function parseTenge(text: string): number | null {
  const match = /^(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(text.replace(/[\s ]/g, ''));
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}
