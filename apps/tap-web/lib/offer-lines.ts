// The offers of a request line by line (TAP-176): does the line fit, is it counted. The same rules as lib/decision.ts and the site:
// an equivalent waits until the buyer accepts it, an unknown delivery is not zero.
import { lineNetMinor, VAT_RATE_BP, type OfferLine, type OfferVersion, type RequestItem } from './compare.ts';

export type LineFit = 'fits' | 'ask' | 'differs' | 'asked';
export type LineOut = 'analog' | 'delivery' | 'qty';
interface Offer { id: string; version: OfferVersion; analogs?: Partial<Record<string, { points?: Array<{ state: string }> }>> }
export interface LineRow { offerId: string; line: OfferLine; sumMinor: number; fit: LineFit; out: LineOut | null }

export function lineRows(items: RequestItem[], offers: Offer[]): LineRow[] {
  return items.flatMap((item) => offers.flatMap((offer) => {
    const line = offer.version.lines.find((x) => x.itemId === item.id);
    if (!line) return [];
    const states = offer.analogs?.[item.id]?.points?.map((x) => x.state) ?? [], net = lineNetMinor(line);
    const fit: LineFit = !line.isAnalog ? 'asked' : states.includes('differs') ? 'differs' : states.length && states.every((x) => x === 'meets') ? 'fits' : 'ask';
    const out: LineOut | null = line.unit !== item.unit || line.qty !== item.qty ? 'qty' : line.isAnalog ? 'analog' : offer.version.deliveryMode !== 'pickup' && offer.version.deliveryMinor === null ? 'delivery' : null;
    return [{ offerId: offer.id, line, sumMinor: offer.version.vatStatus === 'payer' ? net + Math.round((net * VAT_RATE_BP) / 10000) : net, fit, out }];
  }));
}
