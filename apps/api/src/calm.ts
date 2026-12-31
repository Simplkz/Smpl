import { createHash } from 'node:crypto';

// TAP-191: one visitor may not take the whole server. Sign-in, codes and links have strict limits of their own in the database (auth-rate-limit);
// this one is for everything else: so many questions a minute for one session, twice as many for one address without a session (an office
// comes from one address). It lives in the memory of the process: a second process counts apart, which only makes it milder.
interface Request { path: string; ip?: string; headers: Record<string, string | string[] | undefined> }
interface Response { setHeader(name: string, value: string): void; status(code: number): { json(body: unknown): void } }
const MINUTE = 60_000, MOST_KEPT = 50_000;

export function requestsPerMinute(value = process.env.REQUESTS_PER_MINUTE, production = process.env.NODE_ENV === 'production') {
  if (value === undefined || value === '') return production ? 600 : 0;
  if (!/^\d{1,6}$/.test(value)) throw new Error('REQUESTS_PER_MINUTE must be a number, 0 switches the limit off');
  return Number(value);
}

export function calm(most: number, now = Date.now) {
  let from = now(), seen = new Map<string, number>();
  return (request: Request, response: Response, next: () => void) => {
    if (!request.path.toLowerCase().startsWith('/v1/')) return next();
    if (now() - from >= MINUTE || seen.size > MOST_KEPT) { from = now(); seen = new Map(); }
    const cookie = /(?:^|;\s*)smpl_session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(String(request.headers.cookie ?? ''))?.[1];
    // An invented session must not open a new count: the address is counted always, with room for an office of ten people.
    const address = 'a:' + (request.ip ?? ''), who = cookie ? 's:' + createHash('sha256').update(cookie).digest('base64url').slice(0, 22) : '';
    const count = (key: string) => { const n = (seen.get(key) ?? 0) + 1; seen.set(key, n); return n; };
    if (count(address) > most * (who ? 10 : 2) || (who && count(who) > most)) {
      response.setHeader('Retry-After', String(Math.max(1, Math.ceil((from + MINUTE - now()) / 1000))));
      response.status(429).json({ message: 'Too many requests; retry shortly', statusCode: 429 });
      return;
    }
    next();
  };
}
