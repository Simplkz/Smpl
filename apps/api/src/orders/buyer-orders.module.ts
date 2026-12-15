import { BadRequestException, ConflictException, Controller, Get, Header, HttpCode, Module,
  NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { renderPublicPage } from '../storefronts/storefront-page';
import { readDate, readOrderStatusFilter } from './order-status';

const buyerOrdersScript = readFileSync(join(__dirname, '../../../web/buyer-orders.js'), 'utf8');
const orderClaimsScript = readFileSync(join(__dirname, '../../../web/order-claims.js'), 'utf8');

@Controller()
class BuyerOrdersPageController {
  @Get(['orders', 'orders/:id'])
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @Header('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  page(@Param('id') id?: string) {
    return renderPublicPage(id ? 'Заказ' : 'Мои заказы',
      '<section id="buyer-orders" aria-label="Заказы покупателя">' +
      '<p id="buyer-orders-status" role="status">Загружаем заказы…</p><div id="buyer-orders-content"></div>' +
      '</section><script src="/assets/order-claims.js" defer></script><script src="/assets/buyer-orders.js" defer></script>',
    { currentPage: id ? undefined : '/orders' });
  }

  @Get('assets/order-claims.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cache-Control', 'no-store')
  claimsScript() {
    return orderClaimsScript;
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
      const { rows: [{ data, delivery, return_info, terms }] } = await client.query<{
        data: object | null; delivery: object | null; return_info: object | null;
        terms: { shipBy: string | null; cancellation: object | null } | null;
      }>(
        'SELECT public.read_buyer_order($1) AS data, public.read_buyer_order_delivery($1) AS delivery, ' +
        'public.read_order_return($1) AS return_info, public.read_order_service_terms($1) AS terms', [id],
      );
      if (!data) throw new NotFoundException('Заказ не найден.');
      return {
        ...data, ...(delivery ? { delivery } : {}), ...(return_info ? { returnInfo: return_info } : {}),
        ...(terms?.shipBy ? { shipBy: terms.shipBy } : {}), ...(terms?.cancellation ? { cancellation: terms.cancellation } : {}),
      };
    });
  }

  @Post(':id/return')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async requestReturn(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    try {
      return await this.database.withCompanyContext(request.auth.userId, '', async (client) => {
        await client.query('SELECT public.request_buyer_order_return($1)', [id]);
        const { rows: [{ data }] } = await client.query('SELECT public.read_order_return($1) AS data', [id]);
        return data;
      });
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error) {
        if (error.code === 'SM022') throw new NotFoundException('Заказ не найден.');
        if (error.code === 'SM081') throw new ConflictException('Можно вернуть только оплаченный заказ.');
      }
      throw error;
    }
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [BuyerOrdersController, BuyerOrdersPageController] })
export class BuyerOrdersModule {}
