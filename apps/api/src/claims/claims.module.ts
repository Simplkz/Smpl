import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, HttpCode, HttpException,
  Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, StreamableFile,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { PoolClient } from 'pg';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { ModeratorAudit } from '../auth/moderator-audit';
import { moderatorSessionActive } from '../auth/moderator-mfa';
import { Database, DatabaseModule } from '../database';
import { maxPhotoBytes, normalizeProductPhoto } from '../products/product-photo';
import { RequestContentType } from '../request-origin.guard';
import { readObject, readText } from '../reviews/review-input';

export const claimReasons = ['not_received', 'not_as_described', 'damaged', 'incomplete'] as const;

const errors: Record<string, () => HttpException> = {
  SM020: () => new NotFoundException('Компания не найдена.'),
  SM021: () => new ForbiddenException('Отвечать на претензии может только владелец компании.'),
  SM022: () => new NotFoundException('Заказ не найден.'),
  SM087: () => new ForbiddenException('Требуется двухфакторная аутентификация модератора.'),
  SM140: () => new ConflictException('По этому заказу сейчас нельзя открыть претензию.'),
  SM141: () => new ConflictException('По этому заказу уже есть претензия.'),
  SM142: () => new BadRequestException('Выберите причину претензии.'),
  SM143: () => new BadRequestException('Опишите проблему: от 10 до 2000 символов.'),
  SM144: () => new NotFoundException('Претензия не найдена.'),
  SM145: () => new ConflictException('Претензия уже в другом состоянии. Обновите страницу.'),
  SM146: () => new ConflictException('Продавец ещё может ответить. Передать претензию модератору можно после срока ответа.'),
  SM147: () => new BadRequestException('Выберите ответ: принять возврат или отклонить претензию.'),
  SM148: () => new BadRequestException('Объясните ответ: от 1 до 2000 символов.'),
  SM149: () => new ConflictException('Деньги за этот заказ уже возвращены.'),
  SM150: () => new ConflictException('К претензии можно приложить не больше трёх фотографий.'),
  SM151: () => new BadRequestException('Выберите решение: в пользу покупателя или продавца.'),
  SM152: () => new BadRequestException('Укажите обоснование решения.'),
  SM153: () => new ForbiddenException('Модератор не принимает решения по своим заказам и компаниям.'),
  SM154: () => new BadRequestException('Комментарий для модератора — до 1000 символов.'),
  SM155: () => new BadRequestException('Неизвестный фильтр претензий.'),
  SM156: () => new BadRequestException('Неизвестная очередь претензий.'),
};

function translateError(error: unknown): never {
  if (typeof error === 'object' && error && 'code' in error && typeof error.code === 'string' && errors[error.code]) {
    throw errors[error.code]();
  }
  throw error;
}

@Injectable()
class ClaimsService {
  constructor(readonly database: Database) {}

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

  photo(client: PoolClient, claim: string, photo: string) {
    return client.query<{ content: Buffer | null }>('SELECT public.read_order_claim_photo($1, $2) AS content', [claim, photo])
      .then(({ rows: [row] }) => {
        if (!row?.content) throw new NotFoundException('Фотография не найдена.');
        return new StreamableFile(row.content, { type: 'image/jpeg' });
      });
  }
}

const photoHeaders = [
  Header('Cache-Control', 'no-store, private'),
  Header('X-Content-Type-Options', 'nosniff'),
  Header('Cross-Origin-Resource-Policy', 'same-origin'),
  Header('Content-Security-Policy', "default-src 'none'; sandbox"),
];

function applyAll(...decorators: MethodDecorator[]): MethodDecorator {
  return (target, key, descriptor) => {
    for (const decorator of decorators) decorator(target, key, descriptor);
  };
}

@Controller()
@UseGuards(AuthGuard)
class BuyerClaimsController {
  constructor(private readonly claims: ClaimsService) {}

  @Get('v1/buyer/orders/:id/claim')
  @Header('Cache-Control', 'no-store, private')
  async read(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const data = await this.claims.value(request.auth.userId, '', 'SELECT public.read_buyer_order_claim($1) AS data', [id]);
    if (!data) throw new NotFoundException('Заказ не найден.');
    return data;
  }

  @Post('v1/buyer/orders/:id/claim')
  @Header('Cache-Control', 'no-store, private')
  open(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason, text: raw } = readObject(body);
    if (typeof reason !== 'string' || !(claimReasons as readonly string[]).includes(reason)) {
      throw new BadRequestException('Выберите причину претензии.');
    }
    const text = readText(raw, { max: 2000, required: true, label: 'Описание проблемы' });
    if (text && [...text].length < 10) throw new BadRequestException('Опишите проблему: от 10 до 2000 символов.');
    return this.claims.value(request.auth.userId, '', 'SELECT public.open_order_claim($1, $2, $3) AS data', [id, reason, text]);
  }

  @Post('v1/buyer/orders/:id/claim/withdraw')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  withdraw(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.claims.value(request.auth.userId, '', 'SELECT public.withdraw_order_claim($1) AS data', [id]);
  }

  @Post('v1/buyer/orders/:id/claim/escalate')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  escalate(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const note = readText(readObject(body).note, { max: 1000, required: false, label: 'Комментарий для модератора' });
    return this.claims.value(request.auth.userId, '', 'SELECT public.escalate_order_claim($1, $2) AS data', [id, note]);
  }

  @Post('v1/buyer/orders/:id/claim/photos')
  @RequestContentType('multipart/form-data')
  @UseInterceptors(FileInterceptor('photo', { limits: { fileSize: maxPhotoBytes + 1, files: 1, fields: 0 } }))
  @Header('Cache-Control', 'no-store, private')
  async addPhoto(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file?: { buffer: Buffer },
  ) {
    // Re-encoding drops EXIF and other metadata such as the location of the photo.
    const photo = await normalizeProductPhoto(file?.buffer);
    return this.claims.value(request.auth.userId, '', 'SELECT public.add_order_claim_photo($1, $2) AS data', [id, photo]);
  }

  @Get('v1/claims/:claimId/photos/:photoId')
  @applyAll(...photoHeaders)
  photo(
    @Req() request: AuthenticatedRequest, @Param('claimId', ParseUUIDPipe) claim: string,
    @Param('photoId', ParseUUIDPipe) photo: string,
  ) {
    return this.claims.inContext(request.auth.userId, '', (client) => this.claims.photo(client, claim, photo));
  }
}

@Controller('v1/companies/:companyId/claims')
@UseGuards(AuthGuard)
class SellerClaimsController {
  constructor(private readonly claims: ClaimsService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Query('state') state?: string, @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return this.claims.value(request.auth.userId, company, 'SELECT public.list_seller_claims($1, $2) AS data',
      [state ?? 'active', before ?? null]);
  }

  @Put(':id/response')
  @Header('Cache-Control', 'no-store, private')
  respond(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
  ) {
    const { offer, text: raw } = readObject(body);
    if (offer !== 'return' && offer !== 'decline') {
      throw new BadRequestException('Выберите ответ: принять возврат или отклонить претензию.');
    }
    const text = readText(raw, { max: 2000, required: offer === 'decline', label: 'Ответ покупателю' });
    return this.claims.value(request.auth.userId, company, 'SELECT public.respond_order_claim($1, $2, $3) AS data',
      [id, offer, text]);
  }
}

@Controller('v1/moderation/claims')
@UseGuards(AuthGuard)
class ClaimModerationController {
  constructor(private readonly claims: ClaimsService, private readonly audit: ModeratorAudit) {}

  private moderate<T>(request: AuthenticatedRequest, task: (client: PoolClient) => Promise<T>) {
    return this.claims.inContext(request.auth.userId, '', async (client) => {
      if (!await moderatorSessionActive(client, request.auth.token)) {
        throw new ForbiddenException('Требуется двухфакторная аутентификация модератора.');
      }
      return task(client);
    });
  }

  @Get()
  @Header('Cache-Control', 'no-store, private')
  queue(@Req() request: AuthenticatedRequest, @Query('state') state?: string) {
    return this.audit.recordFailure(request.auth.userId, 'claim_queue', null, () =>
      this.moderate(request, async (client) =>
        (await client.query('SELECT public.list_claim_moderation_queue($1) AS data', [state ?? 'escalated'])).rows[0].data));
  }

  @Get(':id/photos/:photoId')
  @applyAll(...photoHeaders)
  photo(
    @Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) claim: string,
    @Param('photoId', ParseUUIDPipe) photo: string,
  ) {
    return this.moderate(request, (client) => this.claims.photo(client, claim, photo));
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store, private')
  decide(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.audit.recordFailure(request.auth.userId, 'claim_decision', id, () => {
      const { decision, reason } = readObject(body);
      if (decision !== 'buyer' && decision !== 'seller') {
        throw new BadRequestException('Выберите решение: в пользу покупателя или продавца.');
      }
      if (typeof reason !== 'string' || !reason.trim() || [...reason.trim()].length > 1000 || reason.includes('\0')) {
        throw new BadRequestException('Укажите обоснование решения до 1000 символов.');
      }
      return this.moderate(request, async (client) =>
        (await client.query('SELECT public.decide_order_claim($1, $2, $3) AS data', [id, decision, reason.trim()])).rows[0].data);
    });
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [BuyerClaimsController, SellerClaimsController, ClaimModerationController],
  providers: [ClaimsService],
})
export class ClaimsModule {}
