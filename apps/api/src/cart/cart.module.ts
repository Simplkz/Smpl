import {
  BadRequestException, Body, Controller, Delete, Get, Header, HttpCode,
  Module, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards,
} from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database';
import { renderPublicPage } from '../storefronts/storefront-page';
import { CartService } from './cart.service';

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

@Controller()
class CartPageController {
  @Get('cart')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
  page() {
    return renderPublicPage('Корзина', '<section id="buyer-cart" aria-label="Товары в корзине">' +
      '<p id="buyer-cart-status" role="status">Загружаем корзину…</p><div id="buyer-cart-content"></div></section>');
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
  constructor(private readonly cart: CartService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  read(@Req() request: AuthenticatedRequest) {
    return this.cart.read(request.auth.userId);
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

@Module({ imports: [AuthModule, DatabaseModule], controllers: [CartController, CartPageController], providers: [CartService] })
export class CartModule {}
