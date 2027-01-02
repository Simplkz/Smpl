// Acceptance test 7 (C8, TAP-027): Klick is free and the old Smpl marketplace is closed.
// - the API without the legacy flag maps only reviewed routes, none of them paid or marketplace ones;
// - every route that exists only with the legacy flag, and every frozen route, answers like a route that never existed;
// - the whole RFQ path works for companies that have no subscription at all, and nothing in it talks about money owed;
// - no RFQ database function or table depends on a subscription, payment or marketplace table.
// Synthetic data only; local database only. Starts the built API itself, twice (legacy off and on).
// Needs MIGRATION_DATABASE_URL (owner role), DATABASE_URL (smpl_app) and MODERATOR_MFA_KEY.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
assert.ok(ownerUrl && process.env.DATABASE_URL, 'MIGRATION_DATABASE_URL and DATABASE_URL are required');
for (const url of [ownerUrl, process.env.DATABASE_URL]) {
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname), 'Expected a local test database');
}
const port = Number(process.env.SMPL_FREE_ACCESS_TEST_PORT ?? 3022);
const origin = `http://127.0.0.1:${port}`;
// Letters only: a run id of digits (12345678) reads as a phone number and the contact filter refuses the text.
const runId = randomUUID().slice(0, 8).replace(/\d/g, (digit) => 'ghijklmnop'[Number(digit)]);
const owner = new pg.Client({ connectionString: ownerUrl });
let passed = 0;

async function check(name, body) {
  await body();
  passed += 1;
  console.log('PASS ' + name);
}

// Starts the API and returns the routes Nest mapped, read from its own start-up log.
async function startApi(apiPort, legacy) {
  const env = { ...process.env, PORT: String(apiPort), HOST: '127.0.0.1', APP_ORIGIN: `http://127.0.0.1:${apiPort}` };
  delete env.NODE_ENV;
  if (legacy) env.SMPL_LEGACY_PAID_ROUTES = 'on'; else delete env.SMPL_LEGACY_PAID_ROUTES;
  const output = [];
  const child = spawn(process.execPath, ['dist/main.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) assert.fail('API exited: ' + Buffer.concat(output).toString());
    if (await fetch(`http://127.0.0.1:${apiPort}/health/ready`).then((r) => r.ok, () => false)) {
      const routes = [...Buffer.concat(output).toString().matchAll(/Mapped \{([^,]+), (\w+)\} route/g)].map(([, path, method]) => `${method} ${path}`);
      return { child, routes };
    }
    await delay(200);
  }
  child.kill();
  assert.fail('API did not become ready');
}

async function user(label) {
  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await owner.query(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'synthetic-no-login') RETURNING id",
    [`free-access-${label}-${runId}@example.test`],
  );
  await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')",
    [createHash('sha256').update(token).digest(), id]);
  return { id, cookie: `smpl_session=${token}` };
}

const statuses = [];
const bodies = [];
async function call(who, method, path, body) {
  if (body === undefined && !['GET', 'HEAD'].includes(method)) body = {};
  const response = await fetch(origin + path, {
    method,
    headers: { Origin: origin, Cookie: who?.cookie ?? '', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await response.text();
  const parsed = text && method !== 'HEAD' && response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
  statuses.push(`${response.status} ${method} ${path}`);
  bodies.push(parsed);
  return { status: response.status, body: parsed };
}

async function approve(companyId) {
  await owner.query('BEGIN');
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("UPDATE companies SET verification_status = 'approved', submitted_at = now(), decided_at = now() WHERE id = $1", [companyId]);
  await owner.query('COMMIT');
}

// Every route the RFQ service maps, reviewed. A new route fails this test until it is added here on purpose.
const allowed = `
GET /health/live|GET /health/ready|GET /assets/localization.js|GET /|GET /app|GET /app/fonts/:name|GET /app/ocr/:name|GET /app/v/:version/:name|GET /app/:name|GET /v1/public/requests|GET /v1/public/requests/:publicNo|GET /v1/rfq/notifications|POST /v1/rfq/notifications/read|POST /v1/rfq/notifications/:id/read|GET /v1/rfq/notifications/settings|PUT /v1/rfq/notifications/settings|GET /audit|GET /assets/audit-viewer.js|GET /v1/audit/events
POST /v1/auth/moderator-factor/setup|POST /v1/auth/moderator-factor/verify|POST /v1/auth/register|POST /v1/auth/confirm-email
POST /v1/auth/verify-email|POST /v1/auth/password-reset|POST /v1/auth/password-reset/confirm|POST /v1/auth/sessions
GET /v1/auth/me|DELETE /v1/auth/sessions/current
POST /v1/auth/passkeys/options|POST /v1/auth/passkeys|GET /v1/auth/passkeys|DELETE /v1/auth/passkeys/:id
POST /v1/auth/passkey/options|POST /v1/auth/passkey/session|GET /v1/auth/sessions|POST /v1/auth/sessions/:id/revoke
POST /v1/auth/sessions/revoke-others|GET /v1/auth/security-events
GET /v1/companies|POST /v1/companies|GET /v1/companies/:id|PATCH /v1/companies/:id|POST /v1/companies/:id/intent
GET /v1/companies/:companyId/supplier-profile|PUT /v1/companies/:companyId/supplier-profile
GET /v1/companies/:id/verification|POST /v1/companies/:id/verification
GET /v1/moderation/access|GET /v1/moderation/company-verifications|PATCH /v1/moderation/company-verifications/:id
GET /v1/cities|GET /v1/rfq/categories|GET /v1/units
GET /v1/companies/:companyId/suppliers|GET /v1/companies/:companyId/suppliers/:id|PUT /v1/companies/:companyId/suppliers/:id|POST /v1/companies/:companyId/suppliers/:id/checks|DELETE /v1/companies/:companyId/suppliers/:id/checks/:checkId|DELETE /v1/companies/:companyId/suppliers/:id|GET /v1/companies/:companyId/requests/:requestId/invitations
POST /v1/companies/:companyId/requests/:requestId/links|DELETE /v1/companies/:companyId/request-links/:id|PUT /v1/companies/:companyId/requests/:requestId/invitations/:id
DELETE /v1/companies/:companyId/requests/:requestId/invitations/:id|POST /v1/companies/:companyId/request-links/accept|POST /v1/request-links/look
PUT /v1/companies/:companyId/feed/:id/decline|DELETE /v1/companies/:companyId/feed/:id/decline|GET /v1/companies/:companyId/requests/:id/declines
GET /v1/companies/:companyId/feed/:id/deal|POST /v1/companies/:companyId/feed/:id/deal
GET /v1/companies/:companyId/inviting-buyers|DELETE /v1/companies/:companyId/inviting-buyers/:id
GET /v1/companies/:companyId/research|POST /v1/companies/:companyId/research|GET /v1/companies/:companyId/research/:id|PUT /v1/companies/:companyId/research/:id
PUT /v1/companies/:companyId/research/:id/archive|POST /v1/companies/:companyId/research/:id/versions|GET /v1/companies/:companyId/research/:id/versions/:no
POST /v1/companies/:companyId/research/:id/versions/:no/remarks|GET /v1/companies/:companyId/research/:id/versions/:no/table.csv|GET /v1/companies/:companyId/research/:id/versions/:no/report.pdf
GET /v1/companies/:companyId/research/groups|POST /v1/companies/:companyId/research/groups|GET /v1/companies/:companyId/research/groups/:id|PUT /v1/companies/:companyId/research/groups/:id|POST /v1/companies/:companyId/research/groups/:id/positions|POST /v1/companies/:companyId/research/groups/:id/documents/:document/confirm|POST /v1/companies/:companyId/research/groups/:id/versions|GET /v1/companies/:companyId/research/groups/:id/versions/:no
POST /v1/companies/:companyId/research/groups/:id/versions/:no/remarks|POST /v1/companies/:companyId/research/groups/:id/versions/:no/carry|GET /v1/companies/:companyId/research/groups/:id/versions/:no/report.pdf|GET /v1/companies/:companyId/research/groups/:id/versions/:no/passport.xlsx|GET /v1/companies/:companyId/research/groups/:id/versions/:no/passport.docx
GET /v1/companies/:companyId/research/links|POST /v1/companies/:companyId/research/links|GET /v1/companies/:companyId/research/history|GET /v1/companies/:companyId/research/history/report|GET /v1/companies/:companyId/research/history/matches|GET /v1/companies/:companyId/research/history/trends|PUT /v1/companies/:companyId/research/history/trends|DELETE /v1/companies/:companyId/research/history/trends/:id|PUT /v1/companies/:companyId/research/history/matches|DELETE /v1/companies/:companyId/research/history/matches/:id|POST /v1/companies/:companyId/research/history/pdf-preview|PUT /v1/companies/:companyId/research/history/:goods/card|POST /v1/companies/:companyId/research/history|GET /v1/companies/:companyId/research/history/:goods|PUT /v1/companies/:companyId/research/history/:goods/same|DELETE /v1/companies/:companyId/research/history/records/:id|GET /v1/companies/:companyId/research/approvals|POST /v1/companies/:companyId/research/approvals|GET /v1/companies/:companyId/research/approvals/waiting|GET /v1/companies/:companyId/research/approvals/people|GET /v1/companies/:companyId/research/approvals/of/:place/:no|DELETE /v1/companies/:companyId/research/approvals/:id
GET /v1/companies/:companyId/research/about|POST /v1/companies/:companyId/research/describe|GET /v1/companies/:companyId/research/:id/journal|GET /v1/companies/:companyId/research/:id/past|POST /v1/companies/:companyId/research/:id/versions/:no/carry|GET /v1/companies/:companyId/research/:id/versions/:no/passport.xlsx|GET /v1/companies/:companyId/research/:id/versions/:no/passport.docx
POST /v1/companies/:companyId/research/:id/documents|GET /v1/companies/:companyId/research/:id/documents/:document|DELETE /v1/companies/:companyId/research/:id/documents/:document|GET /v1/companies/:companyId/research/:id/documents/:document/file|GET /v1/companies/:companyId/research/:id/documents/:document/pages/:page|POST /v1/companies/:companyId/research/:id/documents/:document/text|POST /v1/companies/:companyId/research/:id/documents/:document/confirm
GET /v1/companies/:companyId/supplier-counts|GET /v1/companies/:companyId/supplier-figures|GET /v1/companies/:companyId/open-requests|POST /v1/companies/:companyId/open-requests/:id|GET /v1/companies/:companyId/feed/:id/desk|GET /v1/companies/:companyId/offer-drafts|PUT /v1/companies/:companyId/feed/:id/draft|DELETE /v1/companies/:companyId/feed/:id/draft|GET /v1/companies/:companyId/feed/:id/offer/versions
POST /v1/companies/:companyId/feed/:id/files|POST /v1/companies/:companyId/feed/:id/files/paper|DELETE /v1/companies/:companyId/feed/:id/files/:file|GET /v1/companies/:companyId/requests/:id/offer-files/:file|GET /v1/companies/:companyId/supplier-goods|POST /v1/companies/:companyId/supplier-goods|DELETE /v1/companies/:companyId/supplier-goods/:id
GET /v1/companies/:companyId/papers|POST /v1/companies/:companyId/papers|DELETE /v1/companies/:companyId/papers/:id|GET /v1/companies/:companyId/papers/:id/file|POST /v1/companies/:companyId/request-links/bind
GET /v1/companies/:companyId/request-goods|GET /v1/companies/:companyId/request-people|PUT /v1/companies/:companyId/requests/:id/responsible|PUT /v1/companies/:companyId/suppliers/:id/favourite|GET /v1/companies/:companyId/requests/:id/files|POST /v1/companies/:companyId/requests/:id/files|DELETE /v1/companies/:companyId/requests/:id/files/:file|GET /v1/companies/:companyId/requests/:id/files/:file|GET /v1/moderation/requests/:id/files/:file
GET /v1/companies/:companyId/requests|POST /v1/companies/:companyId/requests|GET /v1/companies/:companyId/requests/:id
PUT /v1/companies/:companyId/requests/:id|POST /v1/companies/:companyId/requests/:id/publish
POST /v1/companies/:companyId/requests/:id/revisions|POST /v1/companies/:companyId/requests/:id/cancel
POST /v1/companies/:companyId/requests/:id/close|GET /v1/companies/:companyId/requests/:id/offers
GET /v1/companies/:companyId/requests/:id/allocations|POST /v1/companies/:companyId/requests/:id/allocations
POST /v1/companies/:companyId/requests/:id/allocations/:allocationId/cancel|GET /v1/companies/:companyId/requests/:id/comparison|GET /v1/companies/:companyId/requests/:id/selection
POST /v1/companies/:companyId/requests/:id/selection|POST /v1/companies/:companyId/requests/:id/selection/outcome
GET /v1/moderation/requests|GET /v1/moderation/requests/:id/suppliers|POST /v1/moderation/requests/:id/invitations
POST /v1/moderation/requests/:id/decision
GET /v1/companies/:companyId/home|PUT /v1/companies/:companyId/feed/:id/saved|DELETE /v1/companies/:companyId/feed/:id/saved
GET /v1/companies/:companyId/feed|GET /v1/companies/:companyId/feed/:id|GET /v1/companies/:companyId/feed/:id/offer
PUT /v1/companies/:companyId/feed/:id/offer|GET /v1/companies/:companyId/feed/:id/offer/contacts
POST /v1/companies/:companyId/feed/:id/offer/withdraw|GET /v1/companies/:companyId/feed/:id/earlier-answers|GET /v1/companies/:companyId/offers
GET /v1/companies/:companyId/contact|PUT /v1/companies/:companyId/contact
GET /v1/companies/:companyId/reports|POST /v1/companies/:companyId/reports
POST /v1/pilot-transfers/preview|POST /v1/companies/:companyId/pilot-transfers/claim
GET /v1/moderation/reports|POST /v1/moderation/reports/:id/decision|POST /v1/moderation/companies/:id/block
POST /v1/moderation/companies/:id/unblock|POST /v1/moderation/offers/:id/access|GET /v1/moderation/metrics|GET /v1/moderation/pilot|POST /v1/public/steps|GET /v1/founder/report|GET /v1/founder/companies|GET /v1/founder/journal|POST /v1/founder/journal|POST /v1/founder/journal/:id/cancel|GET /v1/companies/:companyId/research/rates|GET /v1/companies/:companyId/research/statistics|GET /v1/companies/:companyId/research/search|POST /v1/companies/:companyId/research/search|DELETE /v1/companies/:companyId/research/search/:id
GET /v1/companies/:companyId/plan|PUT /v1/companies/:companyId/plan|GET /v1/moderation/plans|POST /v1/moderation/plans/:companyId
GET /v1/companies/:companyId/services|PUT /v1/companies/:companyId/services/:service|DELETE /v1/companies/:companyId/services/:service
GET /v1/companies/:companyId/members|POST /v1/companies/:companyId/invitations|POST /v1/companies/:companyId/invitations/:id/revoke
PUT /v1/companies/:companyId/members/:userId|DELETE /v1/companies/:companyId/members/:userId
GET /v1/companies/:companyId/identity|PUT /v1/companies/:companyId/identity|POST /v1/invitations/preview|POST /v1/invitations/accept
POST /v1/companies/:companyId/owner|GET /v1/companies/:companyId/team-events|GET /v1/companies/:companyId/requests/:id/reach|GET /v1/companies/:companyId/reviews|GET /v1/companies/:companyId/reviews/requests/:requestId|POST /v1/companies/:companyId/reviews/requests/:requestId|GET /v1/moderation/reviews|POST /v1/moderation/reviews/:id/hide|GET /v1/auth/account/deletion|POST /v1/auth/account/delete
GET /v1/public/consents|GET /v1/public/consents/:kind|GET /v1/auth/consents|POST /v1/auth/consents|POST /v1/auth/consents/:id/withdraw
GET /v1/public/legal|POST /v1/public/privacy-requests|GET /v1/auth/consents/:id|GET /v1/auth/person|PUT /v1/auth/person/name
POST /v1/auth/codes|POST /v1/auth/codes/confirm|POST /v1/auth/forms|GET /v1/auth/disclosures|POST /v1/auth/disclosures/:id
GET /v1/privacy|POST /v1/privacy/requests|GET /v1/moderation/privacy|POST /v1/moderation/privacy/:id
GET /v1/companies/:companyId/contact-person|POST /v1/companies/:companyId/contact-person
POST /v1/companies/:companyId/contact-person/offers|POST /v1/companies/:companyId/contact-person/:id/end
GET /v1/companies/:companyId/requests/:requestId/disclosures|POST /v1/companies/:companyId/requests/:requestId/disclosures
POST /v1/companies/:companyId/disclosures/:id/view|POST /v1/companies/:companyId/disclosures/:id/finish
POST /v1/public/request-links/look|POST /v1/public/guest-answers/look|POST /v1/public/guest-answers/send|POST /v1/public/guest-answers/withdraw|POST /v1/public/guest-answers/files|POST /v1/public/guest-answers/files/drop|GET /v1/companies/:companyId/requests/:id/guest-answers|GET /v1/companies/:companyId/requests/:id/guest-answers/files/:file|PUT /v1/companies/:companyId/requests/:id/questions|GET /v1/companies/:companyId/requests/:id/better|POST /v1/companies/:companyId/requests/:id/better|GET /v1/companies/:companyId/feed/:id/feedback
GET /v1/companies/:companyId/decisions|GET /v1/companies/:companyId/requests/:id/decision|POST /v1/companies/:companyId/requests/:id/decision|GET /v1/companies/:companyId/requests/:id/decision/options|POST /v1/companies/:companyId/requests/:id/decision/options|GET /v1/companies/:companyId/requests/:id/decision/:no/recount|GET /v1/companies/:companyId/requests/:id/trail
POST /v1/companies/:companyId/requests/:id/decision/:no/verdict|POST /v1/companies/:companyId/requests/:id/decision/:no/paid|GET /v1/companies/:companyId/requests/:id/decision/:no/report.pdf|GET /v1/companies/:companyId/requests/:id/decision/:no/report.xlsx|GET /v1/companies/:companyId/requests/:id/decision/:no/report.docx|GET /v1/companies/:companyId/requests/:id/decision/:no/package/:format
GET /v1/companies/:companyId/requests/:requestId/questions|POST /v1/companies/:companyId/requests/:requestId/questions
POST /v1/companies/:companyId/questions/:id/answer|GET /v1/companies/:companyId/risk
PUT /v1/companies/:companyId/reviews/:id|POST /v1/companies/:companyId/reviews/:id/reply|POST /v1/companies/:companyId/reviews/:id/appeal
GET /v1/moderation/review-appeals|POST /v1/moderation/review-appeals/:id
GET /v1/companies/:companyId/block|POST /v1/companies/:companyId/block/appeal
GET /v1/companies/:companyId/messages|GET /v1/companies/:companyId/messages/:offerId|POST /v1/companies/:companyId/messages/:offerId
POST /v1/companies/:companyId/message-reports/:id|GET /v1/companies/:companyId/analytics|GET /v1/companies/:companyId/plan-results|GET /v1/companies/:companyId/preparation-times
GET /v1/moderation/risk|POST /v1/moderation/risk/:id/decision|GET /v1/moderation/appeals|POST /v1/moderation/appeals/:id/decision
`.trim().split(/[|\n]/);
// Mapped because their modules serve the RFQ service too, but closed before authentication (legacy-paid-routes.ts).
const frozenInsideLiveModules = [
  'GET /v1/companies/:id/subscription', 'GET /v1/companies/:id/subscription/payments',
  'GET /v1/companies/:companyId/bank-details', 'PUT /v1/companies/:companyId/bank-details',
  'POST /v1/companies/:id/storefront/publish', 'POST /v1/moderation/companies/:id/subscription-payments',
];
const pilotRoutes = /^\w+ \/v1\/pilot\//; // B1 pilot intake, mapped only when switched on; checked by test:pilot.
const moneyWords = /subscri|tariff|billing|invoice|payment|pay\b|refund|commission|premium|trial|paywall|bank|cart|checkout|order|waybill|storefront|catalog|product|favorit|price/i;
const moneyKeys = /subscri|tariff|billing|invoice|payment|commission|premium|trial|quota|paywall|^plan|Plan$|^fee$|Fee$|^paid|Paid$/;
const legacyTables = ['buyer_favorites', 'buyer_order_items', 'buyer_orders', 'cart_checkouts', 'cart_items', 'company_bank_details',
  'company_invoice_counters', 'company_subscription_periods', 'company_subscriptions', 'company_waybill_counters', 'order_invoices',
  'order_notifications', 'order_returns', 'order_waybills', 'product_categories', 'products', 'seller_order_events',
  'subscription_plans', 'verified_order_payments', 'verified_subscription_payments'];
const rfqTables = ['purchase_requests', 'request_items', 'request_revisions', 'request_events', 'request_invitations', 'offers',
  'offer_versions', 'offer_items', 'request_selections', 'contact_disclosures', 'company_rfq_contacts', 'supplier_profiles',
  'supplier_categories', 'rfq_categories', 'rfq_units', 'cities', 'abuse_reports', 'company_blocks', 'offer_access_log',
  'request_allocations'];

function keysOf(value, found = new Set()) {
  if (Array.isArray(value)) value.forEach((item) => keysOf(item, found));
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { found.add(key); keysOf(item, found); }
  return found;
}

await owner.connect();
const legacyApi = await startApi(port + 1, true);
const legacyRoutes = legacyApi.routes;
legacyApi.child.kill();
const { child: api, routes } = await startApi(port, false);
try {
  await check('the API maps only reviewed RFQ routes; paid and marketplace words appear only on frozen ones', async () => {
    assert.ok(routes.length > 50 && legacyRoutes.length > routes.length, `${routes.length} / ${legacyRoutes.length}`);
    const unreviewed = routes.filter((r) => !allowed.includes(r) && !frozenInsideLiveModules.includes(r) && !pilotRoutes.test(r));
    assert.deepEqual(unreviewed, [], 'routes nobody reviewed for C8');
    assert.deepEqual(allowed.filter((r) => !routes.includes(r)), [], 'the allowlist names only real routes');
    assert.deepEqual(allowed.filter((r) => moneyWords.test(r)), [], 'no paid or marketplace route is open');
    assert.deepEqual(frozenInsideLiveModules.filter((r) => !routes.includes(r)), []);
  });

  const unknown = await call(undefined, 'GET', '/v1/route-that-does-not-exist');
  const ownerUser = await user('owner');
  const own = await call(ownerUser, 'POST', '/v1/companies', { legalName: `Проверка доступа ${runId}`, businessType: 'TOO' });
  assert.equal(own.status, 201);

  await check('task parsing needs a session and no subscription or public action', async () => {
    const path = `/v1/companies/${own.body.id}/intent`;
    const input = { text: '50 дана автомат керек' };
    assert.equal((await call(undefined, 'POST', path, input)).status, 401);
    const result = await call(ownerUser, 'POST', path, input);
    assert.equal(result.status, 200);
    assert.equal(result.body.lines[0].fields.qty.value, '50');
  });

  await check('every legacy marketplace and paid route answers exactly like a route that never existed', async () => {
    const closed = [...new Set([...legacyRoutes.filter((r) => !routes.includes(r)), ...frozenInsideLiveModules])];
    assert.ok(closed.length >= 60, `closed routes: ${closed.length}`);
    for (const route of closed) {
      const [method, pattern] = route.split(' ');
      const path = pattern.replace(/:companyId|:id(?=\/|$)/g, own.body.id).replace(/:\w+/g, randomUUID());
      for (const who of [undefined, ownerUser]) {
        const result = await call(who, method, path);
        assert.equal(result.status, 404, `${route} as ${who ? 'owner' : 'guest'}: ${path}`);
        assert.deepEqual(Object.keys(result.body).sort(), Object.keys(unknown.body).sort(), `${route} body shape`);
        assert.equal(result.body.error, 'Not Found');
      }
    }
    console.log(`  ${closed.length} closed routes checked for guests and owners`);
  });

  await check('the whole RFQ path works for companies without any subscription, with no money owed anywhere', async () => {
    const buyer = ownerUser;
    const buyerCompany = own.body.id;
    const supplier = await user('supplier');
    const supplierCompany = (await call(supplier, 'POST', '/v1/companies',
      { legalName: `Поставщик доступа ${runId}`, businessType: 'TOO', isBuyer: false, isSupplier: true })).body.id;
    await approve(buyerCompany);
    // Remove the legacy FREE plan rows: nothing in the RFQ path may need them.
    await owner.query('BEGIN');
    await owner.query('SET LOCAL session_replication_role = replica');
    await owner.query('DELETE FROM company_subscription_periods WHERE company_id = ANY($1)', [[buyerCompany, supplierCompany]]);
    await owner.query('DELETE FROM company_subscriptions WHERE company_id = ANY($1)', [[buyerCompany, supplierCompany]]);
    await owner.query('COMMIT');
    const contact = { personName: 'Тестовый менеджер', phone: '+7 700 000 00 02', email: 'free-access@example.test' };
    const companies = `/v1/companies/${buyerCompany}`;
    const supplierPath = `/v1/companies/${supplierCompany}`;
    assert.equal((await call(buyer, 'PUT', `${companies}/contact`, contact)).status, 200);
    assert.equal((await call(supplier, 'PUT', `${supplierPath}/supplier-profile`, { categories: ['cables'] })).status, 200);
    assert.equal((await call(supplier, 'PUT', `${supplierPath}/contact`, contact)).status, 200);
    const draft = await call(buyer, 'POST', `${companies}/requests`, {
      title: 'Кабель для проверки доступа', categoryCode: 'cables',
      neededBy: new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10),
      offersDueAt: new Date(Date.now() + 3 * 86400_000).toISOString(),
      items: [{ name: 'Кабель ВВГнг 3x2,5', qty: '50', unit: 'm' }],
    });
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    const request = (await call(buyer, 'POST', `${companies}/requests/${draft.body.id}/publish`)).body.id;
    assert.ok((await call(supplier, 'GET', `${supplierPath}/feed`)).body.items.some((r) => r.id === request));
    assert.equal((await call(supplier, 'GET', `${supplierPath}/feed/${request}`)).status, 200);
    const offer = await call(supplier, 'PUT', `${supplierPath}/feed/${request}/offer`, {
      deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 3, vatIncluded: true,
      validUntil: new Date(Date.now() + 10 * 86400_000).toISOString(),
      items: [{ lineNo: 1, availability: 'in_stock', unitPriceMinor: '50000' }],
    });
    assert.equal(offer.status, 200, JSON.stringify(offer.body));
    assert.equal((await call(buyer, 'GET', `${companies}/requests/${request}/offers`)).status, 200);
    assert.equal((await call(buyer, 'GET', `${companies}/requests/${request}/comparison`)).status, 200);
    const selected = await call(buyer, 'POST', `${companies}/requests/${request}/selection`, { offerId: offer.body.id, consent: true });
    assert.equal(selected.status, 200, JSON.stringify(selected.body));
    assert.ok(JSON.stringify((await call(buyer, 'GET', `${companies}/requests/${request}/selection`)).body).includes(contact.email));
    assert.equal((await call(supplier, 'GET', `${supplierPath}/feed/${request}/offer/contacts`)).status, 200);
    const { rows: [{ count }] } = await owner.query(
      'SELECT count(*)::int FROM company_subscriptions WHERE company_id = ANY($1)', [[buyerCompany, supplierCompany]]);
    assert.equal(count, 0, 'the path did not need or create a subscription');
    assert.deepEqual(statuses.filter((s) => s.startsWith('402 ')), [], 'no payment required, ever');
    // paymentTerms and paymentDays (deferral, TAP-106): the terms for paying the supplier, agreed between them; the platform takes nothing.
    const keys = [...keysOf(bodies)].filter((key) => moneyKeys.test(key) && !['paymentTerms', 'paymentDays'].includes(key));
    assert.deepEqual(keys, [], 'no subscription, plan, fee or payment field in any answer');
  });

  await check('no RFQ database function, trigger or table depends on a paid or marketplace table', async () => {
    const tables = legacyTables.join('|');
    const { rows: functions } = await owner.query(`
      SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND (p.proname LIKE 'rfq\\_%' OR p.oid IN (
        SELECT t.tgfoid FROM pg_trigger t WHERE t.tgrelid = ANY($1::regclass[])))
        AND p.prosrc ~* ('\\m(' || $2 || ')\\M')`, [rfqTables, tables]);
    assert.deepEqual(functions, []);
    const { rows: [{ total }] } = await owner.query(`SELECT count(*)::int AS total FROM pg_proc WHERE proname LIKE 'rfq\\_%'`);
    assert.ok(total > 30, 'the check saw the RFQ functions');
    const { rows: links } = await owner.query(`
      SELECT conrelid::regclass::text AS source, confrelid::regclass::text AS target FROM pg_constraint
      WHERE contype = 'f' AND conrelid = ANY($1::regclass[]) AND confrelid = ANY($2::regclass[])`, [rfqTables, legacyTables]);
    assert.deepEqual(links, []);
  });

  console.log(`Free access checks passed: ${passed} (acceptance test 7).`);
} finally {
  api.kill();
  await owner.end();
}
