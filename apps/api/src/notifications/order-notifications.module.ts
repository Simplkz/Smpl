import {
  Controller, Get, Header, HttpCode, Injectable, Logger, Module, NotFoundException, Param, ParseUUIDPipe, Put, Query,
  Req, UseGuards, type OnApplicationBootstrap, type OnModuleDestroy,
} from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { renderPublicPage } from '../storefronts/storefront-page';

const script = readFileSync(join(__dirname, '../../../web/order-notifications.js'), 'utf8');
const privateCache = 'no-store, private';

@Injectable()
class SubscriptionNotificationJob implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SubscriptionNotificationJob.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(private readonly database: Database) {}

  onApplicationBootstrap() {
    this.tick();
    this.timer = setInterval(() => this.tick(), 60_000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  private tick() {
    if (this.running) return;
    // Subscription notices and reminders before shipping and claim-response deadlines.
    this.running = this.database.pool.query('SELECT generate_subscription_notifications(), generate_order_reminders()')
      .then(() => undefined)
      .catch(() => this.logger.error('Scheduled notification delivery failed'))
      .finally(() => { this.running = undefined; });
  }
}

@Injectable()
class OrderNotificationsService {
  constructor(private readonly database: Database) {}

  list(userId: string, before: string | null) {
    return this.database.withCompanyContext(userId, '', async (client) => {
      const { rows: [{ data }] } = await client.query(
        `WITH page AS (
           SELECT id, kind, order_id, company_id, order_status, created_at, read_at, subscription_deadline, question_id,
             claim_id
           FROM order_notifications
           WHERE $1::uuid IS NULL OR (created_at, id) < (
             SELECT created_at, id FROM order_notifications WHERE id = $1
           )
           ORDER BY created_at DESC, id DESC LIMIT 51
         ), visible AS (
           SELECT * FROM page ORDER BY created_at DESC, id DESC LIMIT 50
         )
         SELECT jsonb_build_object(
           'items', coalesce((
             SELECT jsonb_agg(jsonb_build_object(
               'id', id, 'kind', kind, 'orderId', order_id, 'companyId', company_id, 'orderStatus', order_status,
               'createdAt', created_at, 'readAt', read_at
             ) || CASE WHEN subscription_deadline IS NOT NULL THEN jsonb_build_object(
               'subscriptionDeadline', subscription_deadline,
               'companyName', (SELECT legal_name FROM companies WHERE id = visible.company_id)
             ) ELSE '{}'::jsonb END || CASE WHEN question_id IS NOT NULL THEN jsonb_build_object(
               'questionId', question_id, 'product', public.question_notification_product(question_id)
             ) ELSE '{}'::jsonb END || CASE WHEN claim_id IS NOT NULL THEN jsonb_build_object(
               'claimId', claim_id
             ) ELSE '{}'::jsonb END
             ORDER BY created_at DESC, id DESC) FROM visible
           ), '[]'::jsonb),
           'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 50 THEN (
             SELECT id FROM visible ORDER BY created_at, id LIMIT 1
           ) ELSE NULL END,
           'unreadCount', (SELECT count(*) FROM order_notifications WHERE read_at IS NULL)
         ) AS data`, [before],
      );
      return data;
    });
  }

  unreadCount(userId: string) {
    return this.database.withCompanyContext(userId, '', async (client) => {
      const { rows: [{ unreadCount }] } = await client.query<{ unreadCount: string }>(
        'SELECT count(*) AS "unreadCount" FROM order_notifications WHERE read_at IS NULL',
      );
      return { unreadCount: Number(unreadCount) };
    });
  }

  markRead(userId: string, id: string) {
    return this.database.withCompanyContext(userId, '', async (client) => {
      const result = await client.query(
        'UPDATE order_notifications SET read_at = coalesce(read_at, statement_timestamp()) WHERE id = $1 RETURNING id',
        [id],
      );
      if (!result.rowCount) throw new NotFoundException('Уведомление не найдено.');
    });
  }
}

@Controller('v1/notifications')
@UseGuards(AuthGuard)
class OrderNotificationsController {
  constructor(private readonly notifications: OrderNotificationsService) {}

  @Get()
  @Header('Cache-Control', privateCache)
  list(@Req() request: AuthenticatedRequest, @Query('before', new ParseUUIDPipe({ optional: true })) before?: string) {
    return this.notifications.list(request.auth.userId, before ?? null);
  }

  @Get('unread-count')
  @Header('Cache-Control', privateCache)
  unreadCount(@Req() request: AuthenticatedRequest) {
    return this.notifications.unreadCount(request.auth.userId);
  }

  @Put(':id/read')
  @HttpCode(204)
  @Header('Cache-Control', privateCache)
  markRead(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.markRead(request.auth.userId, id);
  }
}

@Controller()
class OrderNotificationsPageController {
  @Get('notifications')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', privateCache)
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @Header('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  page() {
    return renderPublicPage('Уведомления', `
      <section id="notification-feed" aria-label="Уведомления">
        <p id="notification-status" role="status">Загружаем уведомления…</p>
        <div id="notification-list"></div>
        <button type="button" class="secondary" id="notification-more" hidden>Показать ещё</button>
      </section>`, { currentPage: '/notifications' });
  }

  @Get('assets/order-notifications.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  script() {
    return script;
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [OrderNotificationsController, OrderNotificationsPageController],
  providers: [OrderNotificationsService, SubscriptionNotificationJob],
})
export class OrderNotificationsModule {}
