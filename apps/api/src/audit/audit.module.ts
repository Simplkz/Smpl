import {
  BadRequestException, Controller, ForbiddenException, Get, Header, Module, Query, Req, Res, UseGuards,
} from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { AuthService } from '../auth/auth.service';
import { readSessionCookie } from '../auth/auth-tokens';
import { setPrivilegedSession } from '../auth/moderator-mfa';
import type { AuthRequest, AuthSession } from '../auth/auth.types';
import { Database, DatabaseModule } from '../database';
import { readDate } from '../orders/order-status';
import { escape, renderPublicPage } from '../storefronts/storefront-page';

const actions = {
  role_grant: 'Выдача роли модератора', role_revoke: 'Отзыв роли модератора',
  auditor_grant: 'Выдача роли аудитора', auditor_revoke: 'Отзыв роли аудитора',
  mfa_invite: 'Выдача кода подключения', mfa_setup: 'Открытие настройки 2FA',
  mfa_enrollment_started: 'Начало подключения 2FA', mfa_enrollment_completed: 'Подключение 2FA',
  mfa_recovery_started: 'Начало восстановления 2FA', mfa_recovery_completed: 'Восстановление 2FA',
  mfa_verify: 'Проверка второго фактора', moderation_queue: 'Просмотр очереди',
  company_decision: 'Решение по заявке', company_approve: 'Одобрение компании', company_reject: 'Отклонение компании',
  subscription_payment: 'Сверка оплаты подписки',
  request_queue: 'Очередь заявок', request_approve: 'Одобрение заявки', request_reject: 'Отклонение заявки',
  request_open_list: 'Открытые заявки', request_candidates: 'Подбор поставщиков', request_invite: 'Приглашение поставщика',
  report_queue: 'Очередь жалоб', report_decision: 'Решение по жалобе', company_block: 'Блокировка компании',
  company_unblock: 'Снятие блокировки', offer_view: 'Просмотр предложения по жалобе', metrics_view: 'Счётчики ликвидности',
  risk_queue: 'Очередь сигналов риска', risk_decision: 'Решение по сигналу риска', appeal_queue: 'Очередь обжалований',
  appeal_decision: 'Решение по обжалованию',
};
const outcomes = { succeeded: 'Выполнено', unchanged: 'Без изменений', denied: 'Отказано', failed: 'Ошибка' };
const script = readFileSync(join(__dirname, '../../../web/audit-viewer.js'), 'utf8');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function options(labels: Record<string, string>) {
  return Object.entries(labels).map(([value, label]) => `<option value="${value}">${escape(label)}</option>`).join('');
}

function optionalChoice(value: unknown, labels: Record<string, string>) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !Object.hasOwn(labels, value)) throw new BadRequestException('Недопустимый фильтр аудита.');
  return value;
}

function readFilters(query: Record<string, unknown>) {
  const from = readDate(query.from);
  const to = readDate(query.to);
  if (from && to && from > to) throw new BadRequestException('Дата начала должна быть не позже даты окончания.');
  const actor = query.actor ?? null;
  if (actor !== null && (typeof actor !== 'string' || !actor.trim() || Buffer.byteLength(actor) > 63 || /[\x00-\x1f\x7f]/.test(actor))) {
    throw new BadRequestException('Укажите UUID пользователя или имя роли PostgreSQL.');
  }
  const actorUser = actor && uuid.test(actor) ? actor : null;
  const before = query.before ?? null;
  if (before !== null && (typeof before !== 'string' || !/^[1-9][0-9]{0,18}$/.test(before) || BigInt(before) > 9223372036854775807n)) {
    throw new BadRequestException('Недопустимый указатель страницы.');
  }
  return [from, to, actorUser, actorUser ? null : actor, optionalChoice(query.action, actions),
    optionalChoice(query.outcome, outcomes), before];
}

@Controller()
class AuditController {
  constructor(private readonly database: Database, private readonly auth: AuthService) {}

  @Get('audit')
  @Header('Cache-Control', 'no-store, private')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  async page(@Req() request: AuthRequest, @Res({ passthrough: true }) response: { status(code: number): void }) {
    const token = readSessionCookie(request.headers.cookie);
    const session = token ? await this.auth.getSession(token) : null;
    if (!session || !await this.auditorActive(session)) {
      response.status(session ? 403 : 401);
      const message = session ? 'Журнал доступен только аудитору после подтверждения второго фактора в кабинете.'
        : 'Войдите в кабинет, чтобы открыть журнал аудита.';
      return renderPublicPage('Журнал аудита',
        `<div class="empty-state"><p>${message}</p><a href="/app/#/moderation">Перейти в Offerme</a></div>`);
    }
    return renderPublicPage('Журнал аудита', `
      <section id="audit-feed" aria-label="Журнал аудита">
        <p>Даты отбора и время событий указаны по времени Казахстана.</p>
        <form id="audit-filters" class="filters" method="get">
          <label>Дата с<input type="date" name="from"></label>
          <label>Дата по<input type="date" name="to"></label>
          <label>Исполнитель<input type="text" name="actor" placeholder="UUID или роль PostgreSQL" maxlength="63"></label>
          <label>Действие<select name="action"><option value="">Все действия</option>${options(actions)}</select></label>
          <label>Результат<select name="outcome"><option value="">Все результаты</option>${options(outcomes)}</select></label>
          <button type="submit">Применить</button>
        </form>
        <p id="audit-status" role="status"></p>
        <div id="audit-items"></div>
        <nav class="pages" aria-label="Страницы журнала">
          <button type="button" class="secondary" id="audit-prev" hidden>Предыдущая страница</button>
          <button type="button" class="secondary" id="audit-next" hidden>Следующая страница</button>
        </nav>
      </section>
      <script src="/assets/audit-viewer.js" defer></script>`);
  }

  @Get('assets/audit-viewer.js')
  @Header('Cache-Control', 'no-cache')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('X-Content-Type-Options', 'nosniff')
  asset() {
    return script;
  }

  @Get('v1/audit/events')
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'no-store, private')
  events(@Req() request: AuthenticatedRequest, @Query() query: Record<string, unknown>) {
    return this.read(request.auth, query);
  }

  private auditorActive(auth: AuthSession) {
    return this.database.withCompanyContext(auth.userId, '', async (client) => {
      await setPrivilegedSession(client, auth.token);
      const { rows: [{ allowed }] } = await client.query<{ allowed: boolean }>('SELECT public.auditor_mfa_active() AS allowed');
      return allowed;
    });
  }

  private read(auth: AuthSession, query: Record<string, unknown>) {
    return this.database.withCompanyContext(auth.userId, '', async (client) => {
      await setPrivilegedSession(client, auth.token);
      const { rows: [{ allowed }] } = await client.query<{ allowed: boolean }>('SELECT public.auditor_mfa_active() AS allowed');
      if (!allowed) throw this.accessDenied();
      try {
        const { rows: [{ data }] } = await client.query('SELECT public.read_moderator_audit($1,$2,$3,$4,$5,$6,$7) AS data',
          readFilters(query));
        return data;
      } catch (error) {
        if (typeof error === 'object' && error && 'code' in error && error.code === 'SM088') throw this.accessDenied();
        throw error;
      }
    });
  }

  private accessDenied() {
    return new ForbiddenException('Требуется роль аудитора и подтверждённый второй фактор.');
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [AuditController] })
export class AuditModule {}
