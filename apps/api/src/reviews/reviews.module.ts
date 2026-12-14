import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, HttpCode,
  HttpException, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { ModeratorAudit } from '../auth/moderator-audit';
import { moderatorSessionActive } from '../auth/moderator-mfa';
import type { AuthSession } from '../auth/auth.types';
import { Database, DatabaseModule } from '../database';
import { readObject, readRating, readText, reportReasons } from './review-input';

const errors: Record<string, () => HttpException> = {
  SM020: () => new NotFoundException('Компания не найдена.'),
  SM021: () => new ForbiddenException('Это действие доступно владельцу компании.'),
  SM022: () => new NotFoundException('Заказ не найден.'),
  SM087: () => new ForbiddenException('Требуется двухфакторная аутентификация модератора.'),
  SM100: () => new BadRequestException('Срок отправки — от 1 до 10 рабочих дней.'),
  SM103: () => new ConflictException('Продавец не указывал, что заказ отменён по вашей просьбе.'),
  SM104: () => new ConflictException('Отзыв можно оставить после подтверждения получения заказа.'),
  SM105: () => new ConflictException('Срок для отзыва истёк: 90 дней после получения заказа.'),
  SM106: () => new BadRequestException('Этого товара нет в заказе.'),
  SM107: () => new ForbiddenException('Сотрудники компании не могут оценивать её товары.'),
  SM108: () => new BadRequestException('Оценка — от 1 до 5.'),
  SM109: () => new ConflictException('Вы уже оставили отзыв об этом товаре по этому заказу.'),
  SM110: () => new NotFoundException('Отзыв не найден.'),
  SM111: () => new ConflictException('Отзыв скрыт модератором, изменить его нельзя.'),
  SM112: () => new ConflictException('Отзыв можно изменить в течение 30 дней после публикации.'),
  SM113: () => new BadRequestException('Ответ — от 1 до 1000 символов.'),
  SM114: () => new ConflictException('Нельзя пожаловаться на собственный отзыв.'),
  SM115: () => new BadRequestException('Выберите причину жалобы.'),
  SM116: () => new BadRequestException('Выберите решение: скрыть, оставить или восстановить.'),
  SM117: () => new BadRequestException('Укажите причину решения.'),
  SM118: () => new ForbiddenException('Модератор не принимает решения по своим отзывам и компаниям.'),
  SM119: () => new ConflictException('Отзыв уже в этом состоянии.'),
};

function translateError(error: unknown): never {
  if (typeof error === 'object' && error && 'code' in error && typeof error.code === 'string' && errors[error.code]) {
    throw errors[error.code]();
  }
  throw error;
}

@Injectable()
class ReviewsService {
  constructor(private readonly database: Database) {}

  async inContext<T>(userId: string, companyId: string, task: (client: PoolClient) => Promise<T>) {
    try {
      return await this.database.withCompanyContext(userId, companyId, task);
    } catch (error) {
      translateError(error);
    }
  }

  async value<T>(userId: string, companyId: string, sql: string, params: unknown[]) {
    return this.inContext(userId, companyId, async (client) => (await client.query<{ data: T }>(sql, params)).rows[0]?.data);
  }

  async moderate<T>(auth: AuthSession, task: (client: PoolClient) => Promise<T>) {
    return this.inContext(auth.userId, '', async (client) => {
      if (!await moderatorSessionActive(client, auth.token)) {
        throw new ForbiddenException('Требуется двухфакторная аутентификация модератора.');
      }
      return task(client);
    });
  }
}

@Controller()
class PublicReviewsController {
  constructor(private readonly database: Database) {}

  @Get('v1/products/:ref/reviews')
  @Header('Cache-Control', 'no-store')
  async productReviews(
    @Param('ref', ParseUUIDPipe) ref: string, @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    const { rows: [{ data }] } = await this.database.pool.query(
      'SELECT public.read_public_product_reviews($1, $2) AS data', [ref, before ?? null],
    );
    if (!data) throw new NotFoundException('Товар не найден.');
    return data;
  }

  @Get('v1/storefronts/:slug/reputation')
  @Header('Cache-Control', 'no-store')
  async reputation(@Param('slug') slug: string) {
    if (!/^shop-[0-9a-f]{32}$/.test(slug)) throw new NotFoundException('Storefront not found');
    const { rows: [{ data }] } = await this.database.pool.query(
      'SELECT public.read_public_seller_reputation($1) AS data', [slug],
    );
    if (!data) throw new NotFoundException('Storefront not found');
    return data;
  }
}

@Controller()
@UseGuards(AuthGuard)
class BuyerReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('v1/buyer/orders/:id/reviews')
  @Header('Cache-Control', 'no-store, private')
  async orderReviews(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const data = await this.reviews.value(request.auth.userId, '', 'SELECT public.read_buyer_order_reviews($1) AS data', [id]);
    if (!data) throw new NotFoundException('Отзывы доступны для завершённых заказов.');
    return data;
  }

  @Post('v1/buyer/orders/:id/reviews')
  @Header('Cache-Control', 'no-store, private')
  async create(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const fields = readObject(body);
    const productRef = typeof fields.productRef === 'string' ? fields.productRef : '';
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(productRef)) throw new BadRequestException('Выберите товар из заказа.');
    const rating = readRating(fields.rating);
    const text = readText(fields.text, { max: 2000, required: false, label: 'Отзыв' });
    return this.reviews.inContext(request.auth.userId, '', async (client) => {
      await client.query('SELECT public.submit_product_review($1, $2, $3, $4)', [id, productRef, rating, text]);
      return (await client.query('SELECT public.read_buyer_order_reviews($1) AS data', [id])).rows[0].data;
    });
  }

  @Patch('v1/buyer/reviews/:id')
  @Header('Cache-Control', 'no-store, private')
  async update(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const fields = readObject(body);
    const rating = readRating(fields.rating);
    const text = readText(fields.text, { max: 2000, required: false, label: 'Отзыв' });
    await this.reviews.inContext(request.auth.userId, '', (client) =>
      client.query('SELECT public.update_product_review($1, $2, $3)', [id, rating, text]));
    return { id, rating, text };
  }

  @Post('v1/buyer/orders/:id/cancellation/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  confirmCancellation(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.reviews.inContext(request.auth.userId, '', async (client) => {
      await client.query('SELECT public.confirm_order_cancellation_request($1)', [id]);
      return (await client.query('SELECT public.read_order_service_terms($1) AS data', [id])).rows[0].data;
    });
  }

  @Post('v1/reviews/:id/report')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async report(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason } = readObject(body);
    if (typeof reason !== 'string' || !(reportReasons as readonly string[]).includes(reason)) {
      throw new BadRequestException('Выберите причину жалобы.');
    }
    await this.reviews.inContext(request.auth.userId, '', (client) =>
      client.query('SELECT public.report_product_review($1, $2)', [id, reason]));
    return { status: 'reported' };
  }
}

@Controller('v1/companies/:companyId')
@UseGuards(AuthGuard)
class SellerReputationController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('reputation')
  @Header('Cache-Control', 'no-store, private')
  reputation(@Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string) {
    return this.reviews.value(request.auth.userId, company, 'SELECT public.read_seller_reputation() AS data', []);
  }

  @Put('shipping-policy')
  @Header('Cache-Control', 'no-store, private')
  async shippingPolicy(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string, @Body() body: unknown,
  ) {
    const { handlingDays } = readObject(body);
    if (typeof handlingDays !== 'number' || !Number.isInteger(handlingDays) || handlingDays < 1 || handlingDays > 10) {
      throw new BadRequestException('Срок отправки — от 1 до 10 рабочих дней.');
    }
    const days = await this.reviews.value<number>(request.auth.userId, company,
      'SELECT public.set_company_handling_days($1) AS data', [handlingDays]);
    return { handlingDays: days };
  }

  @Get('reviews')
  @Header('Cache-Control', 'no-store, private')
  list(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return this.reviews.value(request.auth.userId, company, 'SELECT public.list_seller_reviews($1) AS data', [before ?? null]);
  }

  @Put('reviews/:id/reply')
  @Header('Cache-Control', 'no-store, private')
  async reply(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
  ) {
    const text = readText(readObject(body).text, { max: 1000, required: true, label: 'Ответ' });
    await this.reviews.inContext(request.auth.userId, company, (client) =>
      client.query('SELECT public.reply_to_product_review($1, $2)', [id, text]));
    return { id, reply: text };
  }
}

@Controller('v1/moderation/reviews')
@UseGuards(AuthGuard)
class ReviewModerationController {
  constructor(private readonly reviews: ReviewsService, private readonly audit: ModeratorAudit) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  queue(@Req() request: AuthenticatedRequest) {
    return this.audit.recordFailure(request.auth.userId, 'review_queue', null, () =>
      this.reviews.moderate(request.auth, async (client) =>
        (await client.query('SELECT public.list_review_moderation_queue() AS data')).rows[0].data));
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store, private')
  decide(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.audit.recordFailure(request.auth.userId, 'review_decision', id, () => {
      const { decision, reason } = readObject(body);
      if (decision !== 'hide' && decision !== 'keep' && decision !== 'restore') {
        throw new BadRequestException('Выберите решение: скрыть, оставить или восстановить.');
      }
      if (typeof reason !== 'string' || !reason.trim() || [...reason.trim()].length > 1000 || reason.includes('\0')) {
        throw new BadRequestException('Укажите причину решения до 1000 символов.');
      }
      return this.reviews.moderate(request.auth, async (client) =>
        (await client.query('SELECT public.decide_product_review($1, $2, $3) AS data', [id, decision, reason.trim()])).rows[0].data);
    });
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [PublicReviewsController, BuyerReviewsController, SellerReputationController, ReviewModerationController],
  providers: [ReviewsService],
})
export class ReviewsModule {}
