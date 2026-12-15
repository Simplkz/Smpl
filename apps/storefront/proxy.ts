import { NextResponse, type NextRequest } from 'next/server';

// The storefront owns only /ru/..., /kk/..., /sitemap.xml and /robots.txt (and its /_next assets).
// In production the HTTPS gateway sends nothing else here. Locally every other path — the cabinet at /,
// cart, orders, /v1 and /assets — is passed to the NestJS API, so one origin serves both applications
// and session cookies and Origin checks keep working.
const api = process.env.SMPL_API_URL ?? 'http://127.0.0.1:3001';
const storefrontPath = /^\/(?:ru|kk)(?:\/|$)/;
const ownFiles = new Set(['/sitemap.xml', '/robots.txt']);

function securePage(request: NextRequest) {
  // A fresh nonce per request: Next.js reads it from the CSP request header and attaches it
  // to its own scripts and inline styles. Pages are rendered per request (no-store data).
  const nonce = btoa(crypto.randomUUID());
  const development = process.env.NODE_ENV === 'development';
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  const headers = new Headers(request.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (storefrontPath.test(pathname)) return securePage(request);
  if (ownFiles.has(pathname)) return NextResponse.next();
  return NextResponse.rewrite(new URL(pathname + search, api));
}

export const config = {
  matcher: [{ source: '/((?!_next/).*)', missing: [{ type: 'header', key: 'next-router-prefetch' }] }],
};
