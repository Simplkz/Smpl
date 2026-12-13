import { BadRequestException, Controller, Get, Header, Module, NotFoundException, Param, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { renderPublicPage } from '../storefronts/storefront-page';
import { readOrderStatusFilter } from './order-status';

const buyerOrdersScript = readFileSync(join(__dirname, '../../../web/buyer-orders.js'), 'utf8');

function readDate(value: unknown) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) {
    throw new BadRequestException('Укажите дату в формате YYYY-MM-DD.');
  }
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('Выберите существующую календарную дату.');
  }
  return value;
}

@Controller()
class BuyerOrdersPageController {
  @Get(['orders', 'orders/:id'])
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @Header('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  page(@Param('id') id?: string) {
    return renderPublicPage(id ? 'Заказ' : 'Мои заказы',
      '<section id="buyer-orders" aria-label="Заказы покупателя">' +
      '<p id="buyer-orders-status" role="status">Загружаем заказы…</p><div id="buyer-orders-content"></div>' +
      '</section><script src="/assets/buyer-orders.js" defer></script>',
    { currentPage: id ? undefined : '/orders' });
  }

  @Get('assets/buyer-orders.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cache-Control', 'no-store')
  script() {
    return buyerOrdersScript;
  }
}

@Controller('v1/buyer/orders')
@UseGuards(AuthGuard)
class BuyerOrdersController {
  constructor(private readonly database: Database) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(
    @Req() request: AuthenticatedRequest, @Query('status') rawStatus: unknown,
    @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
    @Query('from') rawFrom?: unknown, @Query('to') rawTo?: unknown,
  ) {
    const status = readOrderStatusFilter(rawStatus);
    const from = readDate(rawFrom);
    const to = readDate(rawTo);
    if (from !== null && to !== null && from > to) throw new BadRequestException('Дата начала должна быть не позже даты окончания.');
    return this.database.withCompanyContext(request.auth.userId, '', async (client) => {
      const { rows: [{ data }] } = await client.query('SELECT public.list_buyer_orders($1, $2, $3, $4) AS data', [
        status, before ?? null, from, to,
      ]);
      return data;
    });
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store, private')
  detail(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.database.withCompanyContext(request.auth.userId, '', async (client) => {
      const { rows: [{ data, delivery }] } = await client.query<{ data: object | null; delivery: object | null }>(
        'SELECT public.read_buyer_order($1) AS data, public.read_buyer_order_delivery($1) AS delivery', [id],
      );
      if (!data) throw new NotFoundException('Заказ не найден.');
      return delivery ? { ...data, delivery } : data;
    });
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [BuyerOrdersController, BuyerOrdersPageController] })
export class BuyerOrdersModule {}
