import {
  BadRequestException, Body, ConflictException, Controller, Get, Header, HttpCode, HttpStatus, Injectable, NotFoundException,
  Post, Req, Res, UseGuards,
} from '@nestjs/common';
import { Database } from '../database';
import { AuthGuard } from './auth.guard';
import { sessionCookie } from './auth-tokens';
import { AuthRateLimit } from './auth-rate-limit';
import type { AuthenticatedRequest } from './auth.types';
import { requireRecentSignIn } from './recent-sign-in';

// M7 (ADR-0003): a person deletes their own account (migration 066). The page first shows what stops it; the
// deletion needs a recent sign-in and the account email typed again, then ends every session at once.
interface CookieResponse {
  setHeader(name: string, value: string | string[]): void;
}
const ip = (request: AuthenticatedRequest) => request.ip ?? request.socket?.remoteAddress ?? 'unknown';

@Injectable()
export class AccountService {
  constructor(private readonly database: Database) {}

  blockers(userId: string) {
    return this.database.withCompanyContext(userId, '', async (client) => {
      const { rows: [{ blockers }] } = await client.query(`SELECT public.account_deletion_blockers()
        || CASE WHEN public.legal_strict() THEN '{"liveWork": []}'::jsonb ELSE '{}'::jsonb END AS blockers`);
      return blockers;
    });
  }

  async delete(userId: string) {
    try {
      await this.database.withCompanyContext(userId, '', (client) => client.query('SELECT public.account_delete()'));
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
      const message = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : '';
      if (code === 'SM141') throw new ConflictException({ message: 'Account cannot be deleted yet', reason: message, statusCode: 409 });
      if (code === 'SM142') throw new NotFoundException('Account not found');
      throw error;
    }
  }
}

@Controller('v1/auth/account')
@UseGuards(AuthGuard)
export class AccountController {
  constructor(private readonly account: AccountService, private readonly limits: AuthRateLimit) {}

  @Get('deletion')
  @Header('Cache-Control', 'no-store, private')
  blockers(@Req() request: AuthenticatedRequest) {
    return this.account.blockers(request.auth.userId);
  }

  @Post('delete')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  async delete(@Req() request: AuthenticatedRequest, @Body() input: unknown, @Res({ passthrough: true }) response: CookieResponse) {
    const confirm = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).confirmEmail : undefined;
    if (typeof confirm !== 'string' || confirm.trim().toLowerCase() !== request.auth.email) {
      throw new BadRequestException({ message: 'Invalid field', field: 'confirmEmail', statusCode: 400 });
    }
    requireRecentSignIn(request.auth);
    await this.limits.check('security', ip(request), 60, request.auth.email, 30);
    await this.account.delete(request.auth.userId);
    response.setHeader('Set-Cookie', sessionCookie(null));
  }
}
