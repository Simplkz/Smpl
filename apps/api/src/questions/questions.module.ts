import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode,
  HttpException, HttpStatus, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req,
  UnauthorizedException, UseGuards,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { ModeratorAudit } from '../auth/moderator-audit';
import { moderatorSessionActive } from '../auth/moderator-mfa';
import { Database, DatabaseModule } from '../database';
import { readObject, readText } from '../reviews/review-input';

export const questionReportReasons = ['spam', 'offensive', 'personal_data', 'not_about_product', 'other'] as const;

const errors: Record<string, () => HttpException> = {
  SM020: () => new NotFoundException('Компания не найдена.'),
  SM087: () => new ForbiddenException('Требуется двухфакторная аутентификация модератора.'),
  SM120: () => new UnauthorizedException('Войдите, чтобы задать вопрос.'),
  SM121: () => new NotFoundException('Товар не найден.'),
  SM122: () => new HttpException('Слишком много вопросов подряд. Попробуйте позже.', HttpStatus.TOO_MANY_REQUESTS),
  SM123: () => new ConflictException('Дождитесь ответов на свои вопросы об этом товаре: открытых может быть не больше трёх.'),
  SM124: () => new ForbiddenException('Сотрудники компании не могут задавать вопросы своей компании.'),
  SM125: () => new NotFoundException('Вопрос не найден.'),
  SM126: () => new ConflictException('На вопрос уже ответили, удалить его нельзя.'),
  SM127: () => new ConflictException('Нельзя пожаловаться на собственный вопрос.'),
  SM128: () => new BadRequestException('Выберите причину жалобы.'),
  SM129: () => new BadRequestException('Выберите решение: скрыть, оставить или восстановить.'),
  SM130: () => new BadRequestException('Укажите причину решения.'),
  SM131: () => new ForbiddenException('Модератор не принимает решения по своим вопросам и компаниям.'),
  SM132: () => new ConflictException('Вопрос уже в этом состоянии.'),
  SM133: () => new BadRequestException('Вопрос — от 1 до 500 символов.'),
  SM134: () => new BadRequestException('Неизвестный фильтр вопросов.'),
  SM135: () => new BadRequestException('Ответ — от 1 до 1000 символов.'),
  SM136: () => new ConflictException('Вопрос скрыт модератором, ответить на него нельзя.'),
};

function translateError(error: unknown): never {
  if (typeof error === 'object' && error && 'code' in error && typeof error.code === 'string' && errors[error.code]) {
    throw errors[error.code]();
  }
  throw error;
}

@Injectable()
class QuestionsService {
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
}

@Controller()
class PublicQuestionsController {
  constructor(private readonly questions: QuestionsService) {}

  @Get('v1/products/:ref/questions')
  @Header('Cache-Control', 'no-store')
  async productQuestions(
    @Param('ref', ParseUUIDPipe) ref: string, @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    const { rows: [{ data }] } = await this.questions.database.pool.query(
      'SELECT public.read_public_product_questions($1, $2) AS data', [ref, before ?? null],
    );
    if (!data) throw new NotFoundException('Товар не найден.');
    return data;
  }
}

@Controller()
@UseGuards(AuthGuard)
class AskerQuestionsController {
  constructor(private readonly questions: QuestionsService) {}

  @Get('v1/products/:ref/questions/mine')
  @Header('Cache-Control', 'no-store, private')
  mine(@Req() request: AuthenticatedRequest, @Param('ref', ParseUUIDPipe) ref: string) {
    return this.questions.value(request.auth.userId, '', 'SELECT public.read_my_product_questions($1) AS data', [ref]);
  }

  @Post('v1/products/:ref/questions')
  @Header('Cache-Control', 'no-store, private')
  ask(@Req() request: AuthenticatedRequest, @Param('ref', ParseUUIDPipe) ref: string, @Body() body: unknown) {
    const text = readText(readObject(body).text, { max: 500, required: true, label: 'Вопрос' });
    return this.questions.value(request.auth.userId, '', 'SELECT public.ask_product_question($1, $2) AS data', [ref, text]);
  }

  @Delete('v1/questions/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store, private')
  async withdraw(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    await this.questions.inContext(request.auth.userId, '', (client) =>
      client.query('SELECT public.withdraw_product_question($1)', [id]));
  }

  @Post('v1/questions/:id/report')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async report(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { reason } = readObject(body);
    if (typeof reason !== 'string' || !(questionReportReasons as readonly string[]).includes(reason)) {
      throw new BadRequestException('Выберите причину жалобы.');
    }
    await this.questions.inContext(request.auth.userId, '', (client) =>
      client.query('SELECT public.report_product_question($1, $2)', [id, reason]));
    return { status: 'reported' };
  }
}

@Controller('v1/companies/:companyId/questions')
@UseGuards(AuthGuard)
class SellerQuestionsController {
  constructor(private readonly questions: QuestionsService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Query('state') state?: string, @Query('before', new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return this.questions.value(request.auth.userId, company, 'SELECT public.list_seller_questions($1, $2) AS data',
      [state ?? 'unanswered', before ?? null]);
  }

  @Put(':id/answer')
  @Header('Cache-Control', 'no-store, private')
  answer(
    @Req() request: AuthenticatedRequest, @Param('companyId', ParseUUIDPipe) company: string,
    @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown,
  ) {
    const text = readText(readObject(body).text, { max: 1000, required: true, label: 'Ответ' });
    return this.questions.value(request.auth.userId, company, 'SELECT public.answer_product_question($1, $2) AS data', [id, text]);
  }
}

@Controller('v1/moderation/questions')
@UseGuards(AuthGuard)
class QuestionModerationController {
  constructor(private readonly questions: QuestionsService, private readonly audit: ModeratorAudit) {}

  private moderate<T>(request: AuthenticatedRequest, task: (client: PoolClient) => Promise<T>) {
    return this.questions.inContext(request.auth.userId, '', async (client) => {
      if (!await moderatorSessionActive(client, request.auth.token)) {
        throw new ForbiddenException('Требуется двухфакторная аутентификация модератора.');
      }
      return task(client);
    });
  }

  @Get()
  @Header('Cache-Control', 'no-store, private')
  queue(@Req() request: AuthenticatedRequest) {
    return this.audit.recordFailure(request.auth.userId, 'question_queue', null, () =>
      this.moderate(request, async (client) =>
        (await client.query('SELECT public.list_question_moderation_queue() AS data')).rows[0].data));
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store, private')
  decide(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.audit.recordFailure(request.auth.userId, 'question_decision', id, () => {
      const { decision, reason } = readObject(body);
      if (decision !== 'hide' && decision !== 'keep' && decision !== 'restore') {
        throw new BadRequestException('Выберите решение: скрыть, оставить или восстановить.');
      }
      if (typeof reason !== 'string' || !reason.trim() || [...reason.trim()].length > 1000 || reason.includes('\0')) {
        throw new BadRequestException('Укажите причину решения до 1000 символов.');
      }
      return this.moderate(request, async (client) =>
        (await client.query('SELECT public.decide_product_question($1, $2, $3) AS data', [id, decision, reason.trim()])).rows[0].data);
    });
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [PublicQuestionsController, AskerQuestionsController, SellerQuestionsController, QuestionModerationController],
  providers: [QuestionsService],
})
export class QuestionsModule {}
