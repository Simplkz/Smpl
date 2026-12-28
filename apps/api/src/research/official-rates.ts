// TAP-146: the only place where the server itself asks anything from outside: the official exchange rates of the National Bank of
// Kazakhstan, once a day, when a buyer first needs them. The question holds a date and nothing else. Off unless OFFICIAL_RATES=on.
// The address is fixed here, a redirect is refused, the answer is limited in time and size and is read strictly as figures.
const FEED = 'https://nationalbank.kz/rss/get_rates.cfm';
const MOST = 200_000, WAIT = 5000;
export const RATE_SOURCE = 'Национальный Банк Республики Казахстан, nationalbank.kz';
export const officialRatesOn = () => process.env.OFFICIAL_RATES === 'on';

/** Tenge for one unit of every currency on that day, or null when the answer is not what was asked for. */
export function readRates(xml: string, day: string): Record<string, string> | null {
  if (!xml.includes(`<date>${day.split('-').reverse().join('.')}</date>`)) return null;
  const rates: Record<string, string> = {};
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const of = (tag: string) => new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`).exec(item)?.[1] ?? '';
    const code = of('title'), price = of('description'), units = of('quant');
    if (!/^[A-Z]{3}$/.test(code) || !/^\d{1,6}(\.\d{1,4})?$/.test(price) || !/^10{0,4}$/.test(units)) continue;
    // "3.78 for 100" is 0.0378 for one: the point is moved, nothing is rounded beyond the sixth digit.
    const one = (Number(price) / Number(units)).toFixed(6).replace(/\.?0+$/, '');
    if (Number(one) > 0) rates[code] = one;
  }
  return rates.USD && rates.EUR ? rates : null;
}

export async function askRates(day: string): Promise<Record<string, string> | null> {
  try {
    const response = await fetch(`${FEED}?fdate=${day.split('-').reverse().join('.')}`, { redirect: 'error', signal: AbortSignal.timeout(WAIT), headers: { 'User-Agent': 'exchange-rate-reader' } });
    if (!response.ok || !response.body) return null;
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body) { size += part.length; if (size > MOST) return null; parts.push(part); }
    return readRates(Buffer.concat(parts).toString('utf8'), day);
  } catch {
    return null; // The bank does not answer: the last known rates stay, with their own day.
  }
}
