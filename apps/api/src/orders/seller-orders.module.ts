import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header,
  HttpCode, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';

const orderStatuses = ['reserved', 'confirmed', 'cancelled', 'paid', 'shipped', 'completed'] as const;
type OrderStatus = (typeof orderStatuses)[number];
type OrderAction = 'confirmed' | 'cancelled' | 'shipped';

function readPayment(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Укажите данные перевода.');
  const { reference: raw, amountMinor, receivedOn } = body as Record<string, unknown>;
  const reference = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!/^[A-Z0-9][A-Z0-9._/-]{0,79}$/.test(reference)) {
    throw new BadRequestException('Введите идентификатор перевода из выписки.');
  }
  if (typeof amountMinor !== 'string' || !/^[1-9][0-9]{0,19}$/.test(amountMinor)) {
    throw new BadRequestException('Укажите положительную сумму поступления в тиынах.');
  }
  if (typeof receivedOn !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(receivedOn) || receivedOn.startsWith('0000')) {
    throw new BadRequestException('Укажите дату поступления.');
  }
  const date = new Date(receivedOn + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== receivedOn) {
    throw new BadRequestException('Укажите действительную дату поступления.');
  }
  return { reference, amountMinor, receivedOn };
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

  read(userId: string, company: string, id: string) {
    return this.inCompany(userId, company, (client) => this.order(client, id));
  }

  change(userId: string, company: string, id: string, status: OrderAction) {
    return this.inCompany(userId, company, async (client) => {
      await client.query('SELECT public.change_seller_order($1, $2)', [id, status]);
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

  private async order(client: PoolClient, id: string) {
    const { rows: [{ data }] } = await client.query<{ data: object | null }>(
      'SELECT public.read_seller_order($1) AS data', [id],
    );
    if (!data) throw new NotFoundException('Заказ не найден.');
    const { rows: [{ invoice_number, payment }] } = await client.query<{ invoice_number: string | null; payment: object | null }>(
      "SELECT public.read_order_invoice($1)->>'number' AS invoice_number, public.read_seller_order_payment($1) AS payment", [id],
    );
    return { ...data, invoiceNumber: invoice_number, payment };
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
    if (status !== undefined && (typeof status !== 'string' || !orderStatuses.some((entry) => entry === status))) {
      throw new BadRequestException('Недопустимый статус заказа.');
    }
    return this.orders.list(request.auth.userId, company, (status as OrderStatus | undefined) ?? null, before ?? null);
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
    return this.orders.change(request.auth.userId, company, id, status);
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
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [SellerOrdersController],
  providers: [SellerOrdersService],
})
export class SellerOrdersModule {}
