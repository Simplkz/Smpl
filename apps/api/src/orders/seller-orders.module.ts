import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header,
  Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Query, Req, UseGuards,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';

type OrderStatus = 'reserved' | 'confirmed' | 'cancelled';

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

  change(userId: string, company: string, id: string, status: Exclude<OrderStatus, 'reserved'>) {
    return this.inCompany(userId, company, async (client) => {
      await client.query('SELECT public.change_seller_order($1, $2)', [id, status]);
      return this.order(client, id);
    });
  }

  private async order(client: PoolClient, id: string) {
    const { rows: [{ data }] } = await client.query<{ data: object | null }>(
      'SELECT public.read_seller_order($1) AS data', [id],
    );
    if (!data) throw new NotFoundException('Заказ не найден.');
    const invoice = await client.query<{ number: string | null }>(
      "SELECT public.read_order_invoice($1)->>'number' AS number", [id],
    );
    return { ...data, invoiceNumber: invoice.rows[0].number };
  }

  private async inCompany<T>(userId: string, company: string, task: (client: PoolClient) => Promise<T>) {
    try {
      return await this.database.withCompanyContext(userId, company, task);
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error) {
        switch (error.code) {
          case 'SM020': throw new NotFoundException('Компания не найдена.');
          case 'SM021': throw new ForbiddenException('Изменять статус заказа может владелец компании.');
          case 'SM022': throw new NotFoundException('Заказ не найден.');
          case 'SM023': throw new ConflictException('Заказ уже отменён. Статус изменить нельзя.');
          case 'SM024': throw new ConflictException('Невозможно снять резерв. Проверьте товарные остатки.');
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
    if (status !== undefined && status !== 'reserved' && status !== 'confirmed' && status !== 'cancelled') {
      throw new BadRequestException('Недопустимый статус заказа.');
    }
    return this.orders.list(request.auth.userId, company, status ?? null, before ?? null);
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
    if (status !== 'confirmed' && status !== 'cancelled') throw new BadRequestException('Выберите подтверждение или отмену.');
    return this.orders.change(request.auth.userId, company, id, status);
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [SellerOrdersController],
  providers: [SellerOrdersService],
})
export class SellerOrdersModule {}
