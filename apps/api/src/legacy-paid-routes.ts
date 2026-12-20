// Minimal Express shapes, so the API needs no extra type package.
type Request = { method: string; path: string; originalUrl: string };
type Response = { status(code: number): { json(body: unknown): void } };
type NextFunction = () => void;

// Offerme is a free RFQ service: subscriptions, bank details, invoices, order
// payments, refunds and waybills are out of scope (founder decision v4.0,
// docs/SMPL_AUDIT.md finding F4), and so is the old Smpl marketplace (catalog,
// storefronts, cart, orders, favorites, order notifications). The code and
// tables stay in place (FREEZE). Without the flag the marketplace modules are
// not loaded at all (main.ts), and the routes below, which live in modules the
// RFQ service still needs, answer exactly like a route that does not exist.
// The check runs before authentication, so it reveals nothing about access rights.
const segment = '[^/]+';
const frozen: ReadonlyArray<{ methods: ReadonlyArray<string>; path: RegExp }> = [
  { methods: ['GET'], path: route(`/v1/companies/${segment}/subscription`) },
  { methods: ['GET'], path: route(`/v1/companies/${segment}/subscription/payments`) },
  { methods: ['POST'], path: route(`/v1/moderation/companies/${segment}/subscription-payments`) },
  { methods: ['GET', 'PUT'], path: route(`/v1/companies/${segment}/bank-details`) },
  { methods: ['GET', 'POST'], path: route(`/v1/companies/${segment}/orders/${segment}/invoice`) },
  { methods: ['GET'], path: route(`/v1/buyer/orders/${segment}/invoice`) },
  { methods: ['POST'], path: route(`/v1/companies/${segment}/orders/${segment}/payment`) },
  { methods: ['POST'], path: route(`/v1/companies/${segment}/orders/${segment}/return/refund`) },
  { methods: ['GET', 'POST'], path: route(`/v1/companies/${segment}/orders/${segment}/waybill`) },
  { methods: ['GET'], path: route(`/v1/buyer/orders/${segment}/waybill`) },
  // C8: publishing a storefront belongs to the frozen marketplace.
  { methods: ['POST'], path: route(`/v1/companies/${segment}/storefront/publish`) },
];

function route(pattern: string) {
  // Express matches routes case-insensitively and accepts one trailing slash.
  return new RegExp(`^${pattern}/?$`, 'i');
}

export const LEGACY_PAID_ROUTES_ENV = 'SMPL_LEGACY_PAID_ROUTES';

export function legacyPaidRoutesEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env[LEGACY_PAID_ROUTES_ENV] === 'on';
}

export function isFrozenPaidRoute(method: string, path: string) {
  const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  return frozen.some((entry) => entry.methods.includes(verb) && entry.path.test(path));
}

export function frozenPaidRoutes(request: Request, response: Response, next: NextFunction) {
  if (!isFrozenPaidRoute(request.method, request.path)) {
    next();
    return;
  }
  response.status(404).json({ message: `Cannot ${request.method} ${request.path}`, error: 'Not Found', statusCode: 404 });
}

export const frozenPaidRouteCount = frozen.reduce((total, entry) => total + entry.methods.length, 0);
