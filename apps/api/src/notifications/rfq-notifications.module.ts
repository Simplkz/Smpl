import {
  BadRequestException, Body, Controller, Get, HttpCode, Injectable, Logger, Module, NotFoundException, OnApplicationBootstrap,
  OnApplicationShutdown, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import nodemailer from 'nodemailer';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { wholesaleEnabled } from '../modules';

// D3 / TAP-033: RFQ notifications (migrations/058_rfq_notifications.sql). The database writes a notification in the
// same transaction as its event; this module lists them, keeps each person's settings and sends the emails from the
// outbox. Email uses the same transport as the sign-in letters (AUTH_SMTP_URL or, locally, AUTH_MAIL_DIRECTORY).
// With Wholesale on (migration 080) its notifications join the same list and the same letters; off, they are not touched.
// An email is always neutral: no request number, title, name, contact or price, only a link to the account.

type Locale = 'ru' | 'kk' | 'en';
interface Claimed { id: string; email: string; locale: Locale }

// TAP-051: every letter says the same. A title may hold a name or a secret, so nothing about the request is in it.
const letters: Record<Locale, { subject: string; text: string; settings: string }> = {
  ru: { subject: 'Обновление в Proffer', text: 'В Proffer есть обновление по вашей заявке. Войдите в личный кабинет: {link}', settings: 'Необязательные уведомления можно отключить в кабинете.' },
  kk: { subject: 'Proffer жүйесіндегі жаңарту', text: 'Proffer жүйесінде өтініміңіз бойынша жаңарту бар. Жеке кабинетке кіріңіз: {link}', settings: 'Міндетті емес хабарландыруларды кабинетте өшіруге болады.' },
  en: { subject: 'An update in Proffer', text: 'There is an update on your request in Proffer. Sign in to your account: {link}', settings: 'Optional notifications can be switched off in your account.' },
};

export function composeEmail(notice: { locale: string }, appUrl: string) {
  const { subject, text, settings } = letters[notice.locale as Locale] ?? letters.ru;
  return { subject, text: `${text.replace('{link}', `${appUrl}#/notifications`)}\n\n${settings}` };
}

/** Where letters wait: a function that claims a batch and one that saves the result. */
const outboxes = () => [
  { claim: 'rfq_claim_notification_emails', finish: 'rfq_finish_notification_email' },
  ...(wholesaleEnabled() ? [{ claim: 'ws_claim_emails', finish: 'ws_finish_email' }] : []),
];

type Send = (to: string, subject: string, text: string, messageId: string) => Promise<void>;

/** The same transport rules as the sign-in letters: SMTP with TLS, or a local directory outside production. */
function transport(): Send | null {
  const directory = process.env.AUTH_MAIL_DIRECTORY;
  const smtpUrl = process.env.AUTH_SMTP_URL;
  if (directory && !smtpUrl && process.env.NODE_ENV !== 'production' && isAbsolute(directory)) {
    const folder = join(directory, 'notifications');
    return async (to, subject, text, messageId) => {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const destination = join(folder, `${randomUUID()}.json`);
      const temporary = `${destination}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ to, subject, text, messageId }), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        await rename(temporary, destination);
      } finally {
        await rm(temporary, { force: true });
      }
    };
  }
  if (!smtpUrl) return null;
  const from = process.env.AUTH_EMAIL_FROM;
  const smtp = new URL(smtpUrl);
  const secure = smtp.protocol === 'smtps:';
  if (!from || !smtp.hostname || (!secure && smtp.protocol !== 'smtp:')) throw new Error('Invalid SMTP configuration');
  const mailer = nodemailer.createTransport({
    host: smtp.hostname,
    port: smtp.port ? Number(smtp.port) : secure ? 465 : 587,
    secure,
    requireTLS: !secure,
    auth: smtp.username ? { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  return async (to, subject, text, messageId) => {
    await mailer.sendMail({ from, to: [{ address: to, name: '' }], subject, text, messageId });
  };
}

/** Where the links in emails lead: NOTIFY_APP_URL, or the interface on this API (APP_ORIGIN + /app/). */
function appUrl(): string {
  const value = process.env.NOTIFY_APP_URL ?? `${process.env.APP_ORIGIN ?? 'http://127.0.0.1:3000'}/app/`;
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')) {
    throw new Error('NOTIFY_APP_URL must be an https URL');
  }
  return url.href;
}

@Injectable()
export class NotificationOutbox implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('NotificationOutbox');
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private readonly send = transport();
  private readonly link = appUrl();

  constructor(private readonly database: Database) {}

  onApplicationBootstrap() {
    if (process.env.NOTIFY_WORKER === 'off') return;
    if (!this.send) {
      this.logger.warn('Email is not configured: notifications stay in the interface and wait in the outbox');
      return;
    }
    const every = Math.max(500, Number(process.env.NOTIFY_INTERVAL_MS ?? 15000));
    this.timer = setInterval(() => { this.running ??= this.drain().finally(() => { this.running = undefined; }); }, every);
    this.timer.unref();
  }

  async onApplicationShutdown() {
    clearInterval(this.timer);
    await this.running;
  }

  /** Sends what is due, in batches of 20, until nothing is due. Errors are counted, never logged with addresses. */
  async drain() {
    for (const box of outboxes()) await this.empty(box);
  }

  private async empty({ claim, finish }: { claim: string; finish: string }) {
    for (let round = 0; round < 10; round += 1) {
      let batch: Claimed[];
      try {
        batch = (await this.database.pool.query(`SELECT public.${claim}(20) AS batch`)).rows[0].batch;
      } catch {
        this.logger.warn('Notification outbox is unavailable');
        return;
      }
      if (!batch.length) return;
      let failed = 0;
      for (const notice of batch) {
        let sent = false;
        let note: string | null = null;
        try {
          const { subject, text } = composeEmail(notice, this.link);
          await this.send!(notice.email, subject, text, `<${notice.id}@proffer.notifications>`);
          sent = true;
        } catch (error) {
          failed += 1;
          note = (error as { code?: string }).code?.slice(0, 40) ?? 'send';
        }
        await this.database.pool.query(`SELECT public.${finish}($1, $2, $3)`, [notice.id, sent, note])
          .catch(() => this.logger.warn('A notification result was not saved; its lease will run out and it will be retried'));
      }
      if (failed) this.logger.warn(`Notification emails failed: ${failed} of ${batch.length}, will retry`);
    }
  }
}

const uuid = new ParseUUIDPipe({ version: '4' });
const flags = ['emailNewRequests', 'emailOffers', 'emailSelection'] as const;

// CR-003: each service has its own notifications and its own switches; only the language of the letters is shared.
interface Box { list: string; mail: string; read(client: PoolClient, id: string | null): Promise<number> }
const rfqBox: Box = {
  list: 'rfq_my_notifications', mail: 'email_',
  read: async (client, id) => (await client.query(`UPDATE rfq_notifications SET read_at = coalesce(read_at, now())
    WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND (id = $1 OR $1::uuid IS NULL AND read_at IS NULL)`, [id])).rowCount ?? 0,
};
const wholesaleBox: Box = {
  list: 'ws_my_notices', mail: 'ws_email_',
  read: async (client, id) => (await client.query<{ n: number }>('SELECT public.ws_notices_read($1) AS n', [id])).rows[0].n,
};

@Controller('v1/rfq/notifications')
@UseGuards(AuthGuard)
class NotificationsController {
  protected readonly box: Box = rfqBox;
  constructor(private readonly database: Database) {}

  private as<T>(request: AuthenticatedRequest, operation: (client: PoolClient) => Promise<T>) {
    return this.database.withCompanyContext(request.auth.userId, '', operation);
  }

  @Get()
  list(@Req() request: AuthenticatedRequest, @Query('before') before: unknown) {
    if (before !== undefined && (typeof before !== 'string' || before.length > 40 || Number.isNaN(Date.parse(before)))) {
      throw new BadRequestException({ message: 'Invalid field', field: 'before', statusCode: 400 });
    }
    return this.as(request, async (client) =>
      (await client.query(`SELECT public.${this.box.list}($1::timestamptz) AS result`, [before ?? null])).rows[0].result);
  }

  // A notice about a service itself stands in both lists and is read in both at once (088).
  private async mark(client: PoolClient, id: string | null) {
    const { rows: [{ n }] } = await client.query<{ n: number }>('SELECT public.service_notices_read($1) AS n', [id]);
    return n + await this.box.read(client, id);
  }

  @Post('read')
  @HttpCode(200)
  readAll(@Req() request: AuthenticatedRequest) {
    return this.as(request, async (client) => ({ marked: await this.mark(client, null) }));
  }

  @Post(':id/read')
  @HttpCode(200)
  read(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string) {
    return this.as(request, async (client) => {
      if (!await this.mark(client, id)) throw new NotFoundException('Notification not found');
      return { id, read: true };
    });
  }

  @Get('settings')
  settings(@Req() request: AuthenticatedRequest) {
    return this.as(request, (client) => this.readSettings(client));
  }

  @Put('settings')
  update(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    if (!['ru', 'kk', 'en'].includes(input.locale as string)) {
      throw new BadRequestException({ message: 'Invalid field', field: 'locale', statusCode: 400 });
    }
    for (const flag of flags) {
      if (typeof input[flag] !== 'boolean') throw new BadRequestException({ message: 'Invalid field', field: flag, statusCode: 400 });
    }
    return this.as(request, async (client) => {
      await client.query(
        `INSERT INTO notification_settings (user_id, locale, ${this.box.mail}new_requests, ${this.box.mail}offers, ${this.box.mail}selection)
         VALUES (nullif(current_setting('smpl.user_id', true), '')::uuid, $1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET locale = EXCLUDED.locale, ${this.box.mail}new_requests = EXCLUDED.${this.box.mail}new_requests,
           ${this.box.mail}offers = EXCLUDED.${this.box.mail}offers, ${this.box.mail}selection = EXCLUDED.${this.box.mail}selection, updated_at = now()`,
        [input.locale, input.emailNewRequests, input.emailOffers, input.emailSelection]);
      return this.readSettings(client);
    });
  }

  private async readSettings(client: PoolClient) {
    const { rows: [row] } = await client.query(
      `SELECT locale, ${this.box.mail}new_requests AS "emailNewRequests", ${this.box.mail}offers AS "emailOffers", ${this.box.mail}selection AS "emailSelection"
       FROM notification_settings WHERE user_id = nullif(current_setting('smpl.user_id', true), '')::uuid`);
    return row ?? { locale: 'ru', emailNewRequests: true, emailOffers: true, emailSelection: true };
  }
}

@Controller('v1/wholesale/notifications')
@UseGuards(AuthGuard)
class WholesaleNotificationsController extends NotificationsController {
  protected override readonly box: Box = wholesaleBox;
  constructor(database: Database) { super(database); }
}
/** Loaded together with Wholesale only (main.ts). */
@Module({ imports: [DatabaseModule, AuthModule], controllers: [WholesaleNotificationsController] })
export class WholesaleNotificationsModule {}

@Module({ imports: [DatabaseModule, AuthModule], controllers: [NotificationsController], providers: [NotificationOutbox] })
export class RfqNotificationsModule {}
