// The mock-up has a fixed "today", so the days left never go stale. It is named on the home page of a cabinet.
export const demoNow = '2026-12-17T14:00:00Z';
const DAY = 86_400_000;
export const msLeft = (iso: string) => Date.parse(iso) - Date.parse(demoNow);
export const daysLeft = (iso: string) => Math.floor(msLeft(iso) / DAY);
/** As in /app: a saved request asks for attention in its last two days. */
export const isSoon = (iso: string) => msLeft(iso) > 0 && msLeft(iso) <= 2 * DAY;
