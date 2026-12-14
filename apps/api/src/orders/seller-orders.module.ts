import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header,
  HttpCode, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, StreamableFile, UseGuards,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { readPayment } from '../payment-input';
import { cancellationReasons } from '../reviews/review-input';
import { orderStatuses, readOrderReportPeriod, readOrderStatusFilter, type OrderStatus } from './order-status';

type OrderAction = 'confirmed' | 'cancelled' | 'shipped';
interface OrderReport {
  counts: Partial<Record<OrderStatus, string>>;
  completedTotalMinor: string;
  refundedTotalMinor: string;
  netRevenueMinor: string;
}

function csvAmount(minor: string): string {
  const amount = BigInt(minor);
  const absolute = amount < 0n ? -amount : amount;
  return (amount < 0n ? '-' : '') + (absolute / 100n) + '.' + String(absolute % 100n).padStart(2, '0');
}

@Injectable()
class SellerOrdersService {
  constructor(private readonly database: Database) {}

  list(userId: string, company: string, status: OrderStatus | null, before: string | null) {
    return this.inCompany(userId, company, async (client) => {
      const result = await client.query('SELECT public.list_seller_orders($1, $2) AS data', [status, before]);
      return result.rows[0].data;
    });
  }

  report(userId: string, company: string, from: string, to: string) {
    return this.inCompany(userId, company, async (client) => {
      const { rows: [{ data }] } = await client.query<{ data: OrderReport }>(
        'SELECT public.read_seller_order_report($1, $2) AS data', [from, to],
      );
      return data;
    });
  }

  read(userId: string, company: string, id: string) {
    return this.inCompany(userId, company, (client) => this.order(client, id));
  }

  change(userId: string, company: string, id: string, status: OrderAction,
    delivery?: { method: string; tracking: string | null }, cancelReason?: string) {
    return this.inCompany(userId, company, async (client) => {
      if (delivery) {
        await client.query('SELECT public.ship_seller_order($1, $2, $3)', [id, delivery.method, delivery.tracking]);
      } else if (cancelReason) {
        await client.query('SELECT public.cancel_seller_order($1, $2)', [id, cancelReason]);
      } else {
        await client.query('SELECT public.change_seller_order($1, $2)', [id, status]);
      }
      return this.order(client, id);
    });
  }

  verifyPayment(userId: string, company: string, id: string, payment: ReturnType<typeof readPayment>) {
    return this.inCompany(userId, company, async (client) => {
      await client.query('SELECT public.verify_seller_order_payment($1, $2, $3, $4)', [
        id, payment.reference, payment.amountMinor, payment.receivedOn,
      ]);
      return this.order(client, id);
    });
  }

  updateReturn(userId: string, company: string, id: string, operation: 'receive' | 'refund',
    payment?: ReturnType<typeof readPayment>) {
    return this.inCompany(userId, company, async (client) => {
      await client.query('SELECT public.update_seller_order_return($1, $2, $3, $4, $5)', [
        id, operation, payment?.reference ?? null, payment?.amountMinor ?? null, payment?.receivedOn ?? null,
      ]);
      return this.order(client, id);
    });
  }

  private async order(client: PoolClient, id: string) {
    const { rows: [{ data }] } = await client.query<{ data: object | null }>(
      'SELECT public.read_seller_order($1) AS data', [id],
    );
    if (!data) throw new NotFoundException('Заказ не найден.');
    const { rows: [{ invoice_number, payment, return_info, terms }] } = await client.query<{
      invoice_number: string | null; payment: object | null; return_info: object | null;
      terms: { shipBy: string | null; cancellation: object | null } | null;
    }>(
      "SELECT public.read_order_invoice($1)->>'number' AS invoice_number, public.read_seller_order_payment($1) AS payment, " +
      'public.read_order_return($1) AS return_info, public.read_order_service_terms($1) AS terms', [id],
    );
    return {
      ...data, invoiceNumber: invoice_number, payment, ...(return_info ? { returnInfo: return_info } : {}),
      ...(terms?.shipBy ? { shipBy: terms.shipBy } : {}), ...(terms?.cancellation ? { cancellation: terms.cancellation } : {}),
    };
  }

  private async inCompany<T>(userId: string, company: string, task: (client: PoolClient) => Promise<T>) {
    try {
      return await this.database.withCompanyContext(userId, company, task);
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error) {
        switch (error.code) {
          case 'SM020': throw new NotFoundException('Компания не найдена.');
          case 'SM021': throw new ForbiddenException('Изменять заказ и подтверждать оплату может владелец компании.');
          case 'SM022': throw new NotFoundException('Заказ не найден.');
          case 'SM023': throw new ConflictException('Заказ уже отменён. Статус изменить нельзя.');
          case 'SM024': throw new ConflictException('Невозможно снять резерв. Проверьте товарные остатки.');
          case 'SM031': throw new ConflictException('Для подтверждения оплаты нужен подтверждённый заказ и выставленный счёт.');
          case 'SM032': throw new ConflictException('Поступившая сумма должна совпадать с полной суммой счёта.');
          case 'SM033': throw new ConflictException('По заказу уже зарегистрирован другой перевод.');
          case 'SM034': throw new BadRequestException('Дата поступления не может быть в будущем.');
          case 'SM037': throw new ConflictException('Оплаченный заказ нельзя отменить без возврата.');
          case 'SM040': throw new ConflictException('Отгрузить можно только оплаченный заказ.');
          case 'SM041': throw new ConflictException('Заказ после отгрузки или завершения изменить нельзя.');
          case 'SM077': throw new ConflictException('Данные доставки уже сохранены.');
          case 'SM080': throw new ConflictException('По заказу оформляется возврат.');
          case 'SM082': throw new ConflictException('Покупатель ещё не запросил возврат.');
          case 'SM083': throw new ConflictException('Заказ ещё не отгружался.');
          case 'SM084': throw new ConflictException('Возврат денег уже записан с другими реквизитами.');
          case 'SM085': throw new ConflictException('Сначала подтвердите получение возвращённого товара.');
          case 'SM086': throw new ConflictException('Проверьте дату, реквизиты и полную сумму возврата.');
          case 'SM101': throw new BadRequestException('Выберите причину отмены.');
          case 'SM102': throw new ConflictException('Отмена из-за неоплаты доступна через 3 дня после выставления счёта.');
          case '23505':
            if ('constraint' in error && error.constraint === 'verified_payment_company_reference_unique') {
              throw new ConflictException('Этот перевод уже учтён по другому заказу компании.');
            }
            break;
        }
      }
      throw error;
    }
  }
}

@Controller('v1/companies/:companyId/orders')
@UseGuards(AuthGuard)
class SellerOrdersController {
  constructor(private readonly orders: SellerOrdersService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Query('status') status: unknown, @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return this.orders.list(request.auth.userId, company, readOrderStatusFilter(status), before ?? null);
  }

  @Get('report')
  @Header('Cache-Control', 'no-store, private')
  report(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Query('from') rawFrom: unknown, @Query('to') rawTo: unknown,
  ) {
    const { from, to } = readOrderReportPeriod(rawFrom, rawTo);
    return this.orders.report(request.auth.userId, company, from, to);
  }

  @Get('report.csv')
  @Header('Cache-Control', 'no-store, private')
  @Header('X-Content-Type-Options', 'nosniff')
  async exportReport(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Query('from') rawFrom: unknown, @Query('to') rawTo: unknown,
  ) {
    const { from, to } = readOrderReportPeriod(rawFrom, rawTo);
    const report = await this.orders.report(request.auth.userId, company, from, to);
    const lines = [
      'Дата с,Дата по,Показатель,Статус,Количество,Сумма (KZT)',
      ...orderStatuses.map((status) => [from, to, 'Созданные заказы', status, report.counts[status] ?? '0', ''].join(',')),
      [from, to, 'Завершённые заказы', 'completed', '', csvAmount(report.completedTotalMinor)].join(','),
      [from, to, 'Фактические возвраты', '', '', csvAmount(report.refundedTotalMinor)].join(','),
      [from, to, 'Выручка за вычетом возвратов', '', '', csvAmount(report.netRevenueMinor)].join(','),
    ];
    return new StreamableFile(Buffer.from('\ufeff' + lines.join('\r\n') + '\r\n', 'utf8'), {
      type: 'text/csv; charset=utf-8', disposition: 'attachment; filename="orders-report-' + from + '-' + to + '.csv"',
    });
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  read(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.read(request.auth.userId, company, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  change(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
  ) {
    const status = body && typeof body === 'object' && 'status' in body ? body.status : null;
    if (status !== 'confirmed' && status !== 'cancelled' && status !== 'shipped') {
      throw new BadRequestException('Выберите подтверждение, отмену или отгрузку.');
    }
    const { deliveryMethod, trackingNumber, cancelReason } = body as Record<string, unknown>;
    if (cancelReason !== undefined) {
      if (status !== 'cancelled' || typeof cancelReason !== 'string' ||
          !(cancellationReasons as readonly string[]).includes(cancelReason)) {
        throw new BadRequestException('Выберите причину отмены.');
      }
      return this.orders.change(request.auth.userId, company, id, status, undefined, cancelReason);
    }
    if (deliveryMethod === undefined && trackingNumber === undefined) {
      return this.orders.change(request.auth.userId, company, id, status);
    }
    const method = typeof deliveryMethod === 'string' ? deliveryMethod.trim() : '';
    const tracking = typeof trackingNumber === 'string' ? trackingNumber.trim() : null;
    if (status !== 'shipped' || !method || [...method].length > 80 || /[\x00-\x1f\x7f]/.test(method) ||
        (trackingNumber !== undefined && trackingNumber !== null && (tracking === null ||
          !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/.test(tracking)))) {
      throw new BadRequestException('Укажите способ доставки и корректный трек-номер, если он есть.');
    }
    return this.orders.change(request.auth.userId, company, id, status, { method, tracking });
  }

  @Post(':id/payment')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  verifyPayment(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
  ) {
    return this.orders.verifyPayment(request.auth.userId, company, id, readPayment(body));
  }

  @Post(':id/return/receive')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  receiveReturn(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.orders.updateReturn(request.auth.userId, company, id, 'receive');
  }

  @Post(':id/return/refund')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  recordRefund(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
  ) {
    return this.orders.updateReturn(request.auth.userId, company, id, 'refund', readPayment(body));
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [SellerOrdersController],
  providers: [SellerOrdersService],
})
export class SellerOrdersModule {}
