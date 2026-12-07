import { createHash, randomBytes } from 'node:crypto';

export const sessionCookieName = 'smpl_session';
export const sessionLifetimeSeconds = 60 * 60 * 24 * 7;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function createToken(): string {
  return randomBytes(32).toString('base64url');
}

export function isToken(value: unknown): value is string {
  return typeof value === 'string' && tokenPattern.test(value);
}

export function tokenHash(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export function readSessionCookie(header: string | undefined): string | null {
  const values = header?.split(';').map(value => value.trim())
    .filter(value => value.startsWith(`${sessionCookieName}=`));
  if (!values || values.length !== 1) {
    return null;
  }
  const token = values[0].slice(sessionCookieName.length + 1);
  return isToken(token) ? token : null;
}

export function sessionCookie(token: string | null): string {
  const maxAge = token ? sessionLifetimeSeconds : 0;
  const secure = process.env.NODE_ENV === 'production'
    || process.env.APP_ORIGIN?.startsWith('https://');
  return `${sessionCookieName}=${token ?? ''}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
