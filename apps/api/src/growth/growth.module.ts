import { BadRequestException, Body, Controller, Get, Header, HttpCode, Module, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { recordModeratorAudit } from '../auth/moderator-audit';
import { setPrivilegedSession } from '../auth/moderator-mfa';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';

// TAP-192 (ADR 0027): the figures of the business for its founder. The database counts them (migration 127) and checks the access: a
// moderator with a second factor whom the owner of the database has named a founder. Offers and decisions cannot be changed from here.

@Controller('v1/public/steps')
class StepsController {
  constructor(private readonly database: Database) {}

  /** The one step only the page knows about: someone began to sign up. A number for the day, nothing about the person. */
  @Post()
  @HttpCode(204)
  async step(@Body() body: unknown) {
    if (body === null || typeof body !== 'object' || (body as { step?: unknown }).step !== 'signup_started') throw new BadRequestException({ message: 'Invalid field', field: 'step', statusCode: 400 });
    await this.database.pool.query("SELECT public.product_count('signup_started')");
  }
}

@Controller('v1/founder')
@UseGuards(AuthGuard)
class FounderController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.database.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', '', true), set_config('smpl.moderation', 'on', true)", [request.auth.userId]);
      await setPrivilegedSession(client, request.auth.token);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => { discard = true; });
      return databaseError(error);
    } finally {
      client.release(discard);
    }
  }

  @Get('report')
  @Header('Cache-Control', 'no-store, private')
  report(@Req() request: AuthenticatedRequest, @Query('days') days: unknown, @Query('companies') companies: unknown) {
    if (companies !== undefined && companies !== 'pilot' && companies !== 'all') throw new BadRequestException({ message: 'Invalid field', field: 'companies', statusCode: 400 });
    const period = days === undefined ? 30 : typeof days === 'string' && /^\d{1,3}$/.test(days) ? Number(days) : null;
    return this.run(request, async (client) => {
      const { rows: [{ report }] } = await client.query<{ report: object }>('SELECT public.growth_report($1, $2) AS report', [period, companies === 'all']);
      await recordModeratorAudit(client, 'metrics_view', 'succeeded', null);
      // Whatever is in the base of a test stand is invented, and the page says so.
      return { ...report, invented: process.env.DEMO_MODE === 'on' || process.env.NODE_ENV !== 'production' };
    });
  }

  @Get('companies')
  @Header('Cache-Control', 'no-store, private')
  companies(@Req() request: AuthenticatedRequest, @Query('q') q: unknown) {
    return this.run(request, async (client) => ({ items: (await client.query<{ items: unknown }>('SELECT public.founder_companies($1) AS items', [typeof q === 'string' ? q : null])).rows[0].items }));
  }

  @Get('journal')
  @Header('Cache-Control', 'no-store, private')
  journal(@Req() request: AuthenticatedRequest) {
    return this.run(request, async (client) => ({ items: (await client.query<{ items: unknown }>('SELECT public.founder_journal_read() AS items')).rows[0].items }));
  }

  @Post('journal')
  @Header('Cache-Control', 'no-store, private')
  write(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Expected an entry object');
    // Everything the database checks is a short text or a number.
    const entry = Object.fromEntries(Object.entries(body).filter(([, x]) => x !== null && x !== ''));
    const odd = Object.entries(entry).find(([key, x]) => !['kind', 'companyId', 'note', 'stage', 'reason', 'before', 'after', 'plan', 'amountMinor', 'answer', 'topic', 'cost'].includes(key) || !['string', 'number'].includes(typeof x));
    if (odd) throw new BadRequestException({ message: 'Invalid field', field: odd[0], statusCode: 400 });
    return this.run(request, async (client) => ({ id: Number((await client.query<{ id: string }>('SELECT public.founder_write($1::jsonb) AS id', [JSON.stringify(entry)])).rows[0].id) }));
  }

  @Post('journal/:id/cancel')
  @Header('Cache-Control', 'no-store, private')
  cancel(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    if (!/^[1-9]\d{0,14}$/.test(id)) throw new NotFoundException('Entry not found');
    return this.run(request, async (client) => ({ id: Number((await client.query<{ id: string }>('SELECT public.founder_cancel($1) AS id', [id])).rows[0].id) }));
  }
}

@Module({ imports: [DatabaseModule, AuthModule], controllers: [StepsController, FounderController] })
export class GrowthModule {}
