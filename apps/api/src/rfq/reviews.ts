import { BadRequestException, Body, Controller, Get, Header, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import type { AuthSession } from '../auth/auth.types';
import { recordModeratorAudit } from '../auth/moderator-audit';
import { setPrivilegedSession } from '../auth/moderator-mfa';
import { Database } from '../database';
import { databaseError } from './purchase-requests.module';

// P1 (TAP-042, migration 070): reviews of confirmed participants. The database decides who may write (the sides of
// a selection or an active line allocation), checks the rating and the text, and hides nothing but what a moderator
// hides with a reason.
const uuid = new ParseUUIDPipe({ version: '4' });
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readReview(input: unknown) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected a review object');
  const value = input as Record<string, unknown>;
  const unknown = Object.keys(value).filter((key) => !['subjectCompanyId', 'rating', 'body'].includes(key));
  if (unknown.length) throw new BadRequestException({ message: 'Unknown field', field: unknown[0], statusCode: 400 });
  if (typeof value.subjectCompanyId !== 'string' || !uuidPattern.test(value.subjectCompanyId)) {
    throw new BadRequestException({ message: 'Invalid field', field: 'subjectCompanyId', statusCode: 400 });
  }
  if (!Number.isInteger(value.rating)) throw new BadRequestException({ message: 'Invalid field', field: 'rating', statusCode: 400 });
  if (value.body !== undefined && value.body !== null && typeof value.body !== 'string') {
    throw new BadRequestException({ message: 'Invalid field', field: 'body', statusCode: 400 });
  }
  return { subject: value.subjectCompanyId.toLowerCase(), rating: value.rating as number, body: (value.body as string | null | undefined) ?? null };
}

@Injectable()
export class ReviewsService {
  constructor(private readonly database: Database) {}

  private async company<T>(userId: string, companyId: string, operation: (client: PoolClient) => Promise<T>) {
    try {
      return await this.database.withCompanyContext(userId, companyId, operation);
    } catch (error) {
      return databaseError(error);
    }
  }

  forRequest(userId: string, companyId: string, request: string) {
    return this.company(userId, companyId, async (client) => {
      const { rows: [{ items }] } = await client.query('SELECT public.rfq_request_reviews($1) AS items', [request]);
      return { items };
    });
  }

  leave(userId: string, companyId: string, request: string, input: ReturnType<typeof readReview>) {
    return this.company(userId, companyId, async (client) => {
      const { rows: [{ id }] } = await client.query<{ id: string }>('SELECT public.rfq_review_leave($1, $2, $3, $4) AS id',
        [request, input.subject, input.rating, input.body]);
      const { rows: [{ items }] } = await client.query('SELECT public.rfq_request_reviews($1) AS items', [request]);
      return { id, items };
    });
  }

  aboutCompany(userId: string, companyId: string) {
    return this.company(userId, companyId, async (client) => {
      const { rows: [{ reviews }] } = await client.query('SELECT public.rfq_company_reviews() AS reviews');
      return reviews;
    });
  }

  private async moderator<T>(auth: AuthSession, operation: (client: PoolClient) => Promise<T>) {
    const client = await this.database.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', '', true),
                set_config('smpl.moderation', 'on', true)`, [auth.userId]);
      await setPrivilegedSession(client, auth.token);
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      return databaseError(error);
    } finally {
      client.release(discard);
    }
  }

  queue(auth: AuthSession) {
    return this.moderator(auth, async (client) => {
      const { rows: [{ items }] } = await client.query('SELECT public.rfq_moderation_reviews() AS items');
      await recordModeratorAudit(client, 'review_queue', 'succeeded', null);
      return { items };
    });
  }

  hide(auth: AuthSession, id: string, reason: unknown) {
    if (typeof reason !== 'string') throw new BadRequestException({ message: 'Invalid field', field: 'reason', statusCode: 400 });
    return this.moderator(auth, async (client) => {
      const { rows: [{ result }] } = await client.query<{ result: string }>('SELECT public.rfq_review_hide($1, $2) AS result', [id, reason]);
      await recordModeratorAudit(client, 'review_decision', result === 'hidden' ? 'succeeded' : 'unchanged', id);
      return { id, result };
    });
  }
}

@Controller('v1/companies/:companyId/reviews')
@UseGuards(AuthGuard)
export class CompanyReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  about(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string) {
    return this.reviews.aboutCompany(request.auth.userId, companyId);
  }

  @Get('requests/:requestId')
  @Header('Cache-Control', 'no-store, private')
  forRequest(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('requestId', uuid) requestId: string) {
    return this.reviews.forRequest(request.auth.userId, companyId, requestId);
  }

  @Post('requests/:requestId')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  leave(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('requestId', uuid) requestId: string,
    @Body() input: unknown) {
    return this.reviews.leave(request.auth.userId, companyId, requestId, readReview(input));
  }
}

@Controller('v1/moderation/reviews')
@UseGuards(AuthGuard)
export class ReviewModerationController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  queue(@Req() request: AuthenticatedRequest) {
    return this.reviews.queue(request.auth);
  }

  @Post(':id/hide')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  hide(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    const reason = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).reason : undefined;
    return this.reviews.hide(request.auth, id, reason);
  }
}
