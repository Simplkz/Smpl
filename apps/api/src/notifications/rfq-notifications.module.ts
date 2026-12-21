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

// D3 / TAP-033: RFQ notifications (migrations/058_rfq_notifications.sql). The database writes a notification in the
// same transaction as its event; this module lists them, keeps each person's settings and sends the emails from the
// outbox. Email uses the same transport as the sign-in letters (AUTH_SMTP_URL or, locally, AUTH_MAIL_DIRECTORY).
// No buyer name, contact, price or supplier name is ever put into an email: only the request number, its title and a link.

type Locale = 'ru' | 'kk' | 'en';
type Kind = 'request_matched' | 'request_invited' | 'offer_received' | 'supplier_selected' | 'lines_allocated'
  | 'request_rejected' | 'report_resolved' | 'request_revised';
interface Claimed {
  id: string; kind: Kind; email: string; locale: Locale; requestId: string; publicNo: string; title: string; offersDueAt: string;
}

const subjects: Record<Kind, Record<Locale, string>> = {
  request_matched: { ru: 'Новая заявка по вашим категориям', kk: 'Санаттарыңыз бойынша жаңа өтінім', en: 'A new request in your categories' },
  request_invited: { ru: 'Вас пригласили ответить на заявку', kk: 'Сізді өтінімге жауап беруге шақырды', en: 'You are invited to answer a request' },
  offer_received: { ru: 'Новое предложение по вашей заявке', kk: 'Өтініміңізге жаңа ұсыныс', en: 'A new offer on your request' },
  supplier_selected: { ru: 'Ваше предложение выбрали', kk: 'Ұсынысыңыз таңдалды', en: 'Your offer was selected' },
  lines_allocated: { ru: 'Вам передали позиции заявки', kk: 'Сізге өтінім позициялары берілді', en: 'Request lines were allocated to you' },
  request_rejected: { ru: 'Заявку вернули на доработку', kk: 'Өтінім пысықтауға қайтарылды', en: 'Your request was returned for changes' },
  report_resolved: { ru: 'По вашей жалобе принято решение', kk: 'Шағымыңыз бойынша шешім қабылданды', en: 'A decision was made on your report' },
  request_revised: { ru: 'Покупатель изменил заявку', kk: 'Сатып алушы өтінімді өзгертті', en: 'The buyer changed a request' },
};
const bodies: Record<Kind, Record<Locale, string>> = {
  request_matched: {
    ru: 'Покупатель из Актюбинской области ищет поставщика. Предложения принимаются до {due}.',
    kk: 'Ақтөбе облысындағы сатып алушы жеткізуші іздеуде. Ұсыныстар {due} дейін қабылданады.',
    en: 'A buyer in Aktobe Region is looking for a supplier. Offers are accepted until {due}.',
  },
  request_invited: {
    ru: 'Покупатель приглашает вашу компанию прислать предложение. Предложения принимаются до {due}.',
    kk: 'Сатып алушы компанияңызды ұсыныс жіберуге шақырады. Ұсыныстар {due} дейін қабылданады.',
    en: 'A buyer invites your company to send an offer. Offers are accepted until {due}.',
  },
  offer_received: {
    ru: 'Поставщик прислал предложение. Сравните предложения в кабинете.',
    kk: 'Жеткізуші ұсыныс жіберді. Ұсыныстарды кабинетте салыстырыңыз.',
    en: 'A supplier sent an offer. Compare the offers in your account.',
  },
  supplier_selected: {
    ru: 'Покупатель выбрал ваше предложение. Контакты покупателя - в кабинете.',
    kk: 'Сатып алушы ұсынысыңызды таңдады. Сатып алушының байланысы - кабинетте.',
    en: 'The buyer selected your offer. The buyer contacts are in your account.',
  },
  lines_allocated: {
    ru: 'Покупатель передал вам часть позиций заявки. Подробности и контакты покупателя - в кабинете.',
    kk: 'Сатып алушы сізге өтінім позицияларының бір бөлігін берді. Толығы және байланыс - кабинетте.',
    en: 'The buyer allocated some request lines to you. Details and the buyer contacts are in your account.',
  },
  request_rejected: {
    ru: 'Модератор вернул заявку в черновик. Причина и кнопка для исправления - в кабинете.',
    kk: 'Модератор өтінімді жобаға қайтарды. Себебі мен түзету батырмасы - кабинетте.',
    en: 'A moderator returned the request to the draft. The reason and the way to fix it are in your account.',
  },
  report_resolved: {
    ru: 'Модератор рассмотрел вашу жалобу по этой заявке. Решение - в списке жалоб компании.',
    kk: 'Модератор осы өтінім бойынша шағымыңызды қарады. Шешім - компанияның шағымдар тізімінде.',
    en: 'A moderator reviewed your report on this request. The decision is in your company report list.',
  },
  request_revised: {
    ru: 'Покупатель изменил заявку, на которую вы ответили. Проверьте, подходит ли ваше предложение. Предложения принимаются до {due}.',
    kk: 'Сатып алушы сіз жауап берген өтінімді өзгертті. Ұсынысыңыз сәйкес келетінін тексеріңіз. Ұсыныстар {due} дейін қабылданады.',
    en: 'The buyer changed a request you answered. Check that your offer still fits. Offers are accepted until {due}.',
  },
};
const footer: Record<Locale, string> = {
  ru: 'Это письмо от Offerme. Настроить уведомления: {settings}',
  kk: 'Бұл хат Offerme жүйесінен. Хабарландыруларды баптау: {settings}',
  en: 'This email is from Offerme. Notification settings: {settings}',
};
const months: Record<Locale, string[]> = {
  ru: ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'],
  kk: ['қаңтар', 'ақпан', 'наурыз', 'сәуір', 'мамыр', 'маусым', 'шілде', 'тамыз', 'қыркүйек', 'қазан', 'қараша', 'желтоқсан'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};

/** Aktobe time (UTC+5, no daylight saving), written out so that every mail client shows the same. */
export function dueText(iso: string, locale: Locale): string {
  const d = new Date(new Date(iso).getTime() + 5 * 3600_000);
  const time = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  const month = months[locale][d.getUTCMonth()];
  if (locale === 'kk') return `${d.getUTCFullYear()} жылғы ${d.getUTCDate()} ${month}, ${time}`;
  if (locale === 'en') return `${month} ${d.getUTCDate()}, ${d.getUTCFullYear()}, ${time}`;
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()}, ${time}`;
}

/** The link in an email: the request page for the side that receives it. */
export function noticeLink(appUrl: string, kind: Kind, requestId: string): string {
  const path = kind === 'offer_received' || kind === 'request_rejected' ? `/requests/${requestId}`
    : kind === 'report_resolved' ? '/reports' : `/feed/${requestId}`;
  return `${appUrl}#${path}`;
}

export function composeEmail(notice: Claimed, appUrl: string) {
  const locale: Locale = ['ru', 'kk', 'en'].includes(notice.locale) ? notice.locale : 'ru';
  const subject = `${subjects[notice.kind][locale]}: ${notice.publicNo}`;
  const text = [
    `${notice.publicNo}. ${notice.title}`,
    bodies[notice.kind][locale].replace('{due}', dueText(notice.offersDueAt, locale)),
    noticeLink(appUrl, notice.kind, notice.requestId),
    '',
    footer[locale].replace('{settings}', `${appUrl}#/notifications`),
  ].join('\n\n');
  return { subject, text };
}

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
    for (let round = 0; round < 10; round += 1) {
      let batch: Claimed[];
      try {
        batch = (await this.database.pool.query('SELECT public.rfq_claim_notification_emails(20) AS batch')).rows[0].batch;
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
          await this.send!(notice.email, subject, text, `<${notice.id}@offerme.notifications>`);
          sent = true;
        } catch (error) {
          failed += 1;
          note = (error as { code?: string }).code?.slice(0, 40) ?? 'send';
        }
        await this.database.pool.query('SELECT public.rfq_finish_notification_email($1, $2, $3)', [notice.id, sent, note])
          .catch(() => this.logger.warn('A notification result was not saved; its lease will run out and it will be retried'));
      }
      if (failed) this.logger.warn(`Notification emails failed: ${failed} of ${batch.length}, will retry`);
    }
  }
}

const uuid = new ParseUUIDPipe({ version: '4' });
const flags = ['emailNewRequests', 'emailOffers', 'emailSelection'] as const;

@Controller('v1/rfq/notifications')
@UseGuards(AuthGuard)
class NotificationsController {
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
      (await client.query('SELECT public.rfq_my_notifications($1::timestamptz) AS result', [before ?? null])).rows[0].result);
  }

  @Post('read')
  @HttpCode(200)
  readAll(@Req() request: AuthenticatedRequest) {
    return this.as(request, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE rfq_notifications SET read_at = now()
         WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND read_at IS NULL`);
      return { marked: rowCount };
    });
  }

  @Post(':id/read')
  @HttpCode(200)
  read(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string) {
    return this.as(request, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE rfq_notifications SET read_at = coalesce(read_at, now())
         WHERE id = $1 AND recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid`, [id]);
      if (!rowCount) throw new NotFoundException('Notification not found');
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
        `INSERT INTO notification_settings (user_id, locale, email_new_requests, email_offers, email_selection)
         VALUES (nullif(current_setting('smpl.user_id', true), '')::uuid, $1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET locale = EXCLUDED.locale, email_new_requests = EXCLUDED.email_new_requests,
           email_offers = EXCLUDED.email_offers, email_selection = EXCLUDED.email_selection, updated_at = now()`,
        [input.locale, input.emailNewRequests, input.emailOffers, input.emailSelection]);
      return this.readSettings(client);
    });
  }

  private async readSettings(client: PoolClient) {
    const { rows: [row] } = await client.query(
      `SELECT locale, email_new_requests AS "emailNewRequests", email_offers AS "emailOffers", email_selection AS "emailSelection"
       FROM notification_settings WHERE user_id = nullif(current_setting('smpl.user_id', true), '')::uuid`);
    return row ?? { locale: 'ru', emailNewRequests: true, emailOffers: true, emailSelection: true };
  }
}

@Module({ imports: [DatabaseModule, AuthModule], controllers: [NotificationsController], providers: [NotificationOutbox] })
export class RfqNotificationsModule {}
