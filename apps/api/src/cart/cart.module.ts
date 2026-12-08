import {
  BadRequestException, Body, Controller, Delete, Get, Header, Headers, HttpCode,
  Module, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards,
} from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database';
import { renderPublicPage } from '../storefronts/storefront-page';
import { CartService } from './cart.service';
import { CheckoutService } from './checkout.service';

const actions = readFileSync(join(__dirname, '../../../web/cart-actions.js'), 'utf8');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function quantity(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Укажите количество.');
  const value = (body as Record<string, unknown>).quantity;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 999) {
    throw new BadRequestException('Количество должно быть целым числом от 1 до 999.');
  }
  return value;
}

function checkoutLines(body: unknown) {
  const items = body && typeof body === 'object' && 'items' in body ? body.items : null;
  if (!Array.isArray(items) || items.length < 1 || items.length > 100) {
    throw new BadRequestException('Передайте позиции корзины для оформления.');
  }
  const used = new Set<string>();
  return items.map((item: unknown) => {
    const count = quantity(item);
    const { id, priceMinor } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !uuid.test(id) || typeof priceMinor !== 'string' || !/^(0|[1-9][0-9]{0,13})$/.test(priceMinor)) {
      throw new BadRequestException('Проверьте идентификаторы и цены позиций корзины.');
    }
    const normalized = id.toLowerCase();
    if (used.has(normalized)) throw new BadRequestException('Позиция корзины повторяется.');
    used.add(normalized);
    return { id: normalized, quantity: count, priceMinor };
  }).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

@Controller()
class CartPageController {
  @Get('cart')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  page() {
    return renderPublicPage('Корзина', '<section id="buyer-cart" aria-label="Товары в корзине">' +
      '<p id="buyer-cart-status" role="status">Загружаем корзину…</p><div id="buyer-cart-content"></div></section>',
    { currentPage: '/cart' });
  }

  @Get('assets/cart-actions.js')
  @Header('Content-Type', 'text/javascript; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  script() {
    return actions;
  }
}

@Controller('v1/cart')
@UseGuards(AuthGuard)
class CartController {
  constructor(private readonly cart: CartService, private readonly checkout: CheckoutService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  read(@Req() request: AuthenticatedRequest) {
    return this.cart.read(request.auth.userId);
  }

  @Post('checkout')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  createCheckout(@Req() request: AuthenticatedRequest, @Headers('idempotency-key') key: unknown, @Body() body: unknown) {
    if (typeof key !== 'string' || !uuid.test(key)) throw new BadRequestException('Ожидается UUID в Idempotency-Key.');
    return this.checkout.create(request.auth.userId, key, checkoutLines(body));
  }

  @Get('checkouts/:id')
  @Header('Cache-Control', 'no-store')
  readCheckout(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.checkout.read(request.auth.userId, id);
  }

  @Post('checkouts/:checkoutId/orders/:id/receipt')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  confirmReceipt(
    @Req() request: AuthenticatedRequest, @Param('checkoutId', ParseUUIDPipe) checkoutId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.checkout.confirmReceipt(request.auth.userId, checkoutId, id);
  }

  @Post('items')
  @Header('Cache-Control', 'no-store')
  add(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const count = quantity(body);
    const ref = (body as Record<string, unknown>).productRef;
    if (typeof ref !== 'string' || !uuid.test(ref)) throw new BadRequestException('Укажите товар.');
    return this.cart.add(request.auth.userId, ref, count);
  }

  @Patch('items/:id')
  @Header('Cache-Control', 'no-store')
  update(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.cart.setQuantity(request.auth.userId, id, quantity(body));
  }

  @Delete('items/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  remove(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.cart.remove(request.auth.userId, id);
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [CartController, CartPageController],
  providers: [CartService, CheckoutService],
})
export class CartModule {}
