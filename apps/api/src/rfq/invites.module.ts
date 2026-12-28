import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { AuthRateLimit } from '../auth/auth-rate-limit';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';

// TAP-105: closed requests (migration 098). The buyer's own suppliers and one-time links; the database checks every right.
const uuid = new ParseUUIDPipe({ version: '4' });
const refuse = (field: string): never => { throw new BadRequestException({ message: 'Invalid field', field, statusCode: 400 }); };
function only(input: unknown, name: string): string {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return refuse(name);
  const extra = Object.keys(input).find((key) => key !== name);
  if (extra) refuse(extra);
  const value = (input as Record<string, unknown>)[name];
  return typeof value === 'string' && value.length <= 1000 ? value : refuse(name);
}
/** Only the fingerprint is kept: the link itself is shown once. A malformed one is an unknown one. */
const fingerprint = (token: string) => createHash('sha256').update(token).digest();

@Controller('v1/companies/:companyId')
@UseGuards(AuthGuard)
class InvitesController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, call: string, values: unknown[] = []): Promise<T> {
    try {
      return await this.database.withCompanyContext(request.auth.userId, company, async (client: PoolClient) =>
        (await client.query<{ x: T }>(`SELECT public.${call} AS x`, values)).rows[0].x);
    } catch (error) {
      return databaseError(error);
    }
  }

  // ---------- The buyer ----------
  @Get('suppliers')
  @Header('Cache-Control', 'no-store, private')
  async suppliers(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { items: await this.run(request, company, 'supplier_list()') };
  }

  @Delete('suppliers/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async remove(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.run(request, company, 'supplier_remove($1)', [id]);
  }

  @Get('requests/:requestId/invitations')
  @Header('Cache-Control', 'no-store, private')
  board(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('requestId', uuid) id: string) {
    return this.run(request, company, 'invite_board($1)', [id]);
  }

  @Post('requests/:requestId/links')
  @Header('Cache-Control', 'no-store, private')
  async link(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('requestId', uuid) id: string, @Body() input: unknown) {
    const note = only(input, 'note');
    const token = randomBytes(32).toString('base64url');
    return { ...await this.run<object>(request, company, 'invite_link($1, $2, $3)', [id, note, fingerprint(token)]), token };
  }

  @Delete('request-links/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async revoke(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.run(request, company, 'invite_link_revoke($1)', [id]);
  }

  @Put('requests/:requestId/invitations/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async invite(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('requestId', uuid) id: string, @Param('id', uuid) supplier: string) {
    await this.run(request, company, 'invite_own($1, $2, true)', [id, supplier]);
  }

  @Delete('requests/:requestId/invitations/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async withdraw(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('requestId', uuid) id: string, @Param('id', uuid) supplier: string) {
    await this.run(request, company, 'invite_own($1, $2, false)', [id, supplier]);
  }

  // ---------- The supplier ----------
  @Post('request-links/accept')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async accept(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    return { requestId: await this.run<string>(request, company, 'invite_accept($1)', [fingerprint(only(input, 'token'))]) };
  }

  @Get('inviting-buyers')
  @Header('Cache-Control', 'no-store, private')
  async buyers(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { items: await this.run(request, company, 'invite_buyers()') };
  }

  @Delete('inviting-buyers/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async leave(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.run(request, company, 'invite_leave($1)', [id]);
  }
}

/** Before the person has a company: what the link is about, for a signed-in user only. */
@Controller('v1/request-links')
@UseGuards(AuthGuard)
class LinkController {
  constructor(private readonly database: Database) {}

  @Post('look')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async look(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const token = fingerprint(only(input, 'token'));
    try {
      return await this.database.withCompanyContext(request.auth.userId, '', async (client: PoolClient) => (await client.query('SELECT public.invite_look($1) AS x', [token])).rows[0].x);
    } catch (error) {
      return databaseError(error);
    }
  }
}

/** TAP-133: whoever holds the link sees what is asked for and can work out the prices before an account. It is read here and not used up. */
@Controller('v1/public/request-links')
class PublicLinkController {
  constructor(private readonly database: Database, private readonly limits: AuthRateLimit) {}

  @Post('look')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async look(@Req() request: { ip?: string }, @Body() input: unknown) {
    const token = fingerprint(only(input, 'token'));
    await this.limits.check('invite-look', request.ip ?? 'unknown', 120);
    const { rows: [{ x }] } = await this.database.pool.query('SELECT public.invite_peek($1) AS x', [token]);
    if (!x) throw new NotFoundException('Invitation not found');
    return x;
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [InvitesController, LinkController, PublicLinkController] })
export class InvitesModule {}
