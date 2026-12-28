// The best way to buy (TAP-130 on the site), on the invented offers of the mock-ups: every combination of suppliers, the delivery of each
// counted once. The site counts on the server; the rules are those of docs/adr/0012-purchase-decision.md.
import { lineNetMinor, VAT_RATE_BP, type OfferVersion, type RequestItem } from './compare.ts';

export interface Rules { maxDays: number | null; analogs: boolean }
interface Offer { id: string; leadTimeDays: number; version: OfferVersion }
export interface Way<T extends Offer> { totalMinor: number; days: number; shares: Array<{ offer: T; items: Array<{ id: string; sumMinor: number; analog: boolean }>; deliveryMinor: number }> }
export type Kind = 'cheapest' | 'single' | 'fastest';
export const kinds: Kind[] = ['cheapest', 'single', 'fastest'];

export function decide<T extends Offer>(items: RequestItem[], offers: T[], rules: Rules): { ways: Record<Kind, Way<T> | null>; left: T[] } {
  // An unknown delivery is not zero, and a late offer does not count at all.
  const fits = offers.filter((x) => (x.version.deliveryMode === 'pickup' || x.version.deliveryMinor !== null) && (rules.maxDays === null || x.leadTimeDays <= rules.maxDays));
  const cost = (offer: T, item: RequestItem) => {
    const line = offer.version.lines.find((x) => x.itemId === item.id);
    if (!line || line.unit !== item.unit || line.qty !== item.qty || (line.isAnalog && !rules.analogs)) return null;
    const net = lineNetMinor(line);
    return { id: item.id, sumMinor: offer.version.vatStatus === 'payer' ? net + Math.round((net * VAT_RATE_BP) / 10000) : net, analog: line.isAnalog };
  };
  const ways: Way<T>[] = [];
  for (let mask = 1; mask < 1 << fits.length; mask += 1) {
    const group = fits.filter((_, i) => (mask >> i) & 1), shares = group.map((offer) => ({ offer, items: [] as Way<T>['shares'][number]['items'], deliveryMinor: offer.version.deliveryMinor ?? 0 }));
    const whole = items.every((item) => {
      const best = shares.map((share) => ({ share, line: cost(share.offer, item) })).filter((x) => x.line !== null).sort((a, b) => a.line!.sumMinor - b.line!.sumMinor)[0];
      if (!best) return false;
      best.share.items.push(best.line!);
      return true;
    });
    if (!whole || shares.some((x) => !x.items.length)) continue;
    ways.push({ shares, days: Math.max(...group.map((x) => x.leadTimeDays)), totalMinor: shares.reduce((sum, x) => sum + x.deliveryMinor + x.items.reduce((a, y) => a + y.sumMinor, 0), 0) });
  }
  const first = (list: Way<T>[], by: (a: Way<T>, b: Way<T>) => number) => [...list].sort(by)[0] ?? null;
  const cheap = (a: Way<T>, b: Way<T>) => a.totalMinor - b.totalMinor || a.shares.length - b.shares.length;
  return { ways: { cheapest: first(ways, cheap), single: first(ways.filter((x) => x.shares.length === 1), cheap), fastest: first(ways, (a, b) => a.days - b.days || cheap(a, b)) }, left: offers.filter((x) => !fits.includes(x)) };
}
