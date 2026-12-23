import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { RfqWebController } from './rfq-web';
import { RfqPublicModule } from './rfq/rfq-public.module';
import { switchedOnFeatures } from './legal/flags';
import { LegalGate } from './legal/legal-gate';
import { LegalModule } from './legal/legal.module';
import { RfqNotificationsModule, WholesaleNotificationsModule } from './notifications/rfq-notifications.module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ConsoleLogger, Controller, Get, Header, Logger, Module, Res, ServiceUnavailableException,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AuthModule } from './auth/auth.module';
import { CartModule } from './cart/cart.module';
import { CompaniesModule } from './companies/companies.module';
import { Database, DatabaseModule } from './database';
import { InvoicesModule } from './invoices/invoices.module';
import { frozenPaidRoutes, LEGACY_PAID_ROUTES_ENV, legacyPaidRoutesEnabled } from './legacy-paid-routes';
import { OrderNotificationsModule } from './notifications/order-notifications.module';
import { PilotIntakeModule, pilotIntakeEnabled } from './pilot/pilot-intake.module';
import { AuditModule } from './audit/audit.module';
import { BuyerOrdersModule } from './orders/buyer-orders.module';
import { BuyerFavoritesModule } from './favorites/buyer-favorites.module';
import { SellerOrdersModule } from './orders/seller-orders.module';
import { ProductsModule } from './products/products.module';
import { RequestOriginGuard } from './request-origin.guard';
import { RfqReferenceModule } from './rfq/rfq-reference.module';
import { PurchaseRequestsModule } from './rfq/purchase-requests.module';
import { StorefrontsModule } from './storefronts/storefronts.module';
import { VerificationModule } from './verification/verification.module';
import { WaybillsModule } from './waybills/waybills.module';
import { moduleRefusal, wholesaleEnabled } from './modules';
import { WholesaleModule } from './wholesale/wholesale.module';
import { importTypes, maxImportSize } from './wholesale/import-file';

const requiredMigrations = [
  '001_initial.sql', '002_identity.sql', '003_companies.sql', '004_verification.sql', '005_products.sql',
  '006_storefront.sql', '007_public_catalog.sql', '008_cart.sql', '009_checkout.sql', '010_seller_orders.sql',
  '011_order_invoices.sql', '012_company_bank_details.sql', '013_manual_invoice_payments.sql', '014_paid_order_shipment.sql',
  '015_confirm_order_receipt.sql', '016_buyer_order_history.sql', '017_product_photos.sql',
  '018_public_product_page.sql', '019_product_categories.sql',
  '020_public_category_availability.sql',
  '021_catalog_sorting.sql',
  '022_buyer_favorites.sql',
  '023_order_waybills.sql',
  '024_order_notifications.sql',
  '025_free_company_subscriptions.sql',
  '026_company_subscription_periods.sql',
  '027_manual_subscription_payments.sql',
  '028_subscription_grace_period.sql',
  '029_subscription_notifications.sql',
  '030_subscription_payment_history.sql',
  '031_order_delivery.sql',
  '032_seller_order_report.sql',
  '033_order_returns.sql',
  '034_order_return_notifications.sql',
  '035_seller_report_refunds.sql',
  '036_moderator_mfa.sql',
  '037_moderator_audit.sql',
  '038_audit_viewer.sql',
  '042_signup_password.sql',
  '043_password_resets.sql',
  '045_audit_action_check.sql',
  '046_pilot_intake.sql',
  '073_legal_contacts.sql',
  '074_legal_privacy.sql',
];

const cabinet = readFileSync(join(__dirname, '../../web/index.html'), 'utf8');
const localization = readFileSync(join(__dirname, '../../web/localization.js'), 'utf8');
const cabinetScripts = [...cabinet.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(([, script]) => "'sha256-" + createHash('sha256').update(script.replace(/\r\n/g, '\n')).digest('base64') + "'");

/** The little of an Express response that the root page needs (no @types/express in this package). */
interface Response { setHeader(name: string, value: string): void; redirect(status: number, url: string): void; send(body: string): void }

@Controller()
class CabinetController {
  @Get('assets/localization.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Content-Type-Options', 'nosniff')
  localization() {
    return localization;
  }

  // The old Smpl cabinet (catalog, cart, orders, subscriptions) is closed (C8). Everyone goes to the Proffer interface;
  // the fragment of an email link (#token=..., #reset=...) survives the redirect. The old page stays only for the
  // legacy regression tests (SMPL_LEGACY_PAID_ROUTES=on, refused in production); its code is kept, not deleted.
  @Get()
  read(@Res() response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (!legacyPaidRoutesEnabled()) {
      response.redirect(302, '/app/');
      return;
    }
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader('Content-Security-Policy', "default-src 'none'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; script-src 'self' " +
      cabinetScripts.join(' ') + "; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    response.send(cabinet);
  }
}

@Controller('health')
class HealthController {
  constructor(private readonly database: Database) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      const result = await this.database.pool.query(
        'SELECT version FROM smpl_schema_migrations WHERE version = ANY($1::text[])',
        [requiredMigrations],
      );
      if (result.rowCount === requiredMigrations.length) {
        return { status: 'ready' };
      }
    } catch {
      Logger.warn('PostgreSQL readiness check failed', 'Health');
    }

    throw new ServiceUnavailableException('Database is unavailable or requires migration');
  }
}

@Module({
  imports: [
    DatabaseModule, AuthModule, CompaniesModule, VerificationModule, AuditModule, RfqReferenceModule, PurchaseRequestsModule, RfqPublicModule, RfqNotificationsModule, LegalModule,
    // C8: the old marketplace (catalog, storefronts, cart, orders, invoices, waybills, favorites, order
    // notifications) is frozen. Its routes exist only for the legacy regression tests (smoke, load).
    ...(legacyPaidRoutesEnabled() ? [ProductsModule, StorefrontsModule, CartModule, SellerOrdersModule, InvoicesModule,
      BuyerOrdersModule, BuyerFavoritesModule, WaybillsModule, OrderNotificationsModule] : []),
    // Pilot intake routes exist only when switched on (B1, after GATE 0).
    ...(pilotIntakeEnabled() ? [PilotIntakeModule] : []),
    // TAP-058: Wholesale is built on synthetic data only. Without WHOLESALE_ENABLED=on its routes do not exist.
    ...(wholesaleEnabled() ? [WholesaleModule, WholesaleNotificationsModule] : []),
  ],
  controllers: [HealthController, CabinetController, RfqWebController],
  providers: [{ provide: APP_GUARD, useClass: RequestOriginGuard }, { provide: APP_GUARD, useExisting: LegalGate }],
})
class AppModule {}

// Behind a reverse proxy (infra/launch: Caddy) the socket address is the proxy's, so every visitor would share
// one rate limit. TRUST_PROXY=<hops> (1-3) takes the client address from X-Forwarded-For instead; unset, the
// header is ignored, so it cannot be spoofed when the API is reached directly.
function trustedProxyHops(value = process.env.TRUST_PROXY) {
  if (value === undefined || value === '') return undefined;
  if (!/^[1-3]$/.test(value)) throw new Error('TRUST_PROXY must be the number of proxy hops: 1, 2 or 3');
  return Number(value);
}

/** The API with its settings applied, not listening yet. `first` stands before every route. */
export async function createApp(first?: (app: NestExpressApplication) => void) {
  const refusal = moduleRefusal();
  if (refusal) throw new Error(refusal);
  const proxyHops = trustedProxyHops();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new ConsoleLogger({ json: true }),
  });
  try {
    // D5: do not announce the framework in every answer.
    app.disable('x-powered-by');
    if (proxyHops !== undefined) app.set('trust proxy', proxyHops);
    first?.(app);
    if (legacyPaidRoutesEnabled()) {
      Logger.warn('Legacy marketplace and paid routes are enabled for regression tests only', 'Bootstrap');
    } else {
      app.use(frozenPaidRoutes);
    }
    if (wholesaleEnabled()) {
      // A price list is sent as the file itself; every other body keeps the usual limit.
      app.useBodyParser('raw', { type: importTypes, limit: maxImportSize });
      Logger.warn('Wholesale is enabled for synthetic data only', 'Bootstrap');
    }
    await app.get(Database).assertRuntimeRole();
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function bootstrap() {
  try {
    trustedProxyHops();
  } catch (error) {
    new ConsoleLogger({ json: true }).error((error as Error).message, 'Bootstrap');
    process.exitCode = 1;
    return;
  }
  const legacyPaidRoutes = legacyPaidRoutesEnabled();
  if (legacyPaidRoutes && process.env.NODE_ENV === 'production') {
    // Checked before anything else, so no other setting can mask this refusal.
    new ConsoleLogger({ json: true }).error(LEGACY_PAID_ROUTES_ENV + ' must not be enabled in production', 'Bootstrap');
    process.exitCode = 1;
    return;
  }
  const switchedOn = switchedOnFeatures();
  if (switchedOn.length) {
    new ConsoleLogger({ json: true }).error(`These features are not built or approved and must stay off: ${switchedOn.join(', ')}`, 'Bootstrap');
    process.exitCode = 1;
    return;
  }
  const refusal = moduleRefusal();
  if (refusal) {
    new ConsoleLogger({ json: true }).error(refusal, 'Bootstrap');
    process.exitCode = 1;
    return;
  }
  let app: NestExpressApplication | undefined;
  try {
    app = await createApp();
    app.enableShutdownHooks();
    await app.listen(Number(process.env.PORT ?? 3001), process.env.HOST ?? '127.0.0.1');
  } catch {
    Logger.error('API startup failed: check the database role, connection, and listen address', 'Bootstrap');
    await app?.close();
    process.exitCode = 1;
  }
}

if (require.main === module) void bootstrap();
