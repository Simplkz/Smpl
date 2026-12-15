import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ConsoleLogger, Controller, Get, Header, Logger, Module, ServiceUnavailableException,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { AuthModule } from './auth/auth.module';
import { CartModule } from './cart/cart.module';
import { CompaniesModule } from './companies/companies.module';
import { Database, DatabaseModule } from './database';
import { InvoicesModule } from './invoices/invoices.module';
import { OrderNotificationsModule } from './notifications/order-notifications.module';
import { BuyerOrdersModule } from './orders/buyer-orders.module';
import { BuyerFavoritesModule } from './favorites/buyer-favorites.module';
import { SellerOrdersModule } from './orders/seller-orders.module';
import { ProductsModule } from './products/products.module';
import { RequestOriginGuard } from './request-origin.guard';
import { ReviewsModule } from './reviews/reviews.module';
import { QuestionsModule } from './questions/questions.module';
import { ClaimsModule } from './claims/claims.module';
import { StorefrontsModule } from './storefronts/storefronts.module';
import { VerificationModule } from './verification/verification.module';
import { WaybillsModule } from './waybills/waybills.module';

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
  '039_seller_reputation.sql', '040_product_questions.sql', '041_order_claims.sql', '042_signup_password.sql',
  '043_password_resets.sql',
];

const cabinet = readFileSync(join(__dirname, '../../web/index.html'), 'utf8');
const localization = readFileSync(join(__dirname, '../../web/localization.js'), 'utf8');
const sellerReputation = readFileSync(join(__dirname, '../../web/seller-reputation.js'), 'utf8');
const sellerQuestions = readFileSync(join(__dirname, '../../web/seller-questions.js'), 'utf8');
const sellerClaims = readFileSync(join(__dirname, '../../web/seller-claims.js'), 'utf8');
const cabinetScripts = [...cabinet.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(([, script]) => "'sha256-" + createHash('sha256').update(script.replace(/\r\n/g, '\n')).digest('base64') + "'");

@Controller()
class CabinetController {
  @Get('assets/localization.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Content-Type-Options', 'nosniff')
  localization() {
    return localization;
  }

  @Get('assets/seller-reputation.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Content-Type-Options', 'nosniff')
  sellerReputation() {
    return sellerReputation;
  }

  @Get('assets/seller-questions.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Content-Type-Options', 'nosniff')
  sellerQuestions() {
    return sellerQuestions;
  }

  @Get('assets/seller-claims.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Content-Type-Options', 'nosniff')
  sellerClaims() {
    return sellerClaims;
  }

  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; script-src 'self' " +
    cabinetScripts.join(' ') + "; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  read() {
    return cabinet;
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
    DatabaseModule, AuthModule, CompaniesModule, VerificationModule, ProductsModule,
    StorefrontsModule, CartModule, SellerOrdersModule, InvoicesModule, BuyerOrdersModule, BuyerFavoritesModule, WaybillsModule,
    OrderNotificationsModule, ReviewsModule, QuestionsModule, ClaimsModule,
  ],
  controllers: [HealthController, CabinetController],
  providers: [{ provide: APP_GUARD, useClass: RequestOriginGuard }],
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: new ConsoleLogger({ json: true }),
  });
  try {
    await app.get(Database).assertRuntimeRole();
    app.enableShutdownHooks();
    await app.listen(Number(process.env.PORT ?? 3001), process.env.HOST ?? '127.0.0.1');
  } catch {
    Logger.error('API startup failed: check the database role, connection, and listen address', 'Bootstrap');
    await app.close();
    process.exitCode = 1;
  }
}

void bootstrap();
