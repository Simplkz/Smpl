import { BadRequestException, Body, Controller, Get, Header, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { recordModeratorAudit } from '../auth/moderator-audit';
import { setPrivilegedSession } from '../auth/moderator-mfa';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';

// TAP-077: the plans of suppliers (migration 090). The database decides everything; with plan_settings.enabled off the answer is {enabled: false}.
const uuid = new ParseUUIDPipe({ version: '4' });

function readForm(input: unknown, keys: string[]) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected an object');
  const form = input as Record<string, unknown>;
  for (const key of [...Object.keys(form), ...keys]) {
    if (!keys.includes(key) || typeof form[key] !== 'string') throw new BadRequestException({ message: 'Invalid field', field: key, statusCode: 400 });
  }
  return form as Record<string, string>;
}

@Controller('v1/companies/:companyId/plan')
@UseGuards(AuthGuard)
class PlanController {
  constructor(private readonly database: Database) {}

  private async run(request: AuthenticatedRequest, company: string, call: string, values: unknown[]) {
    try {
      return await this.database.withCompanyContext(request.auth.userId, company, async (client) =>
        (await client.query<{ plan: unknown }>(`SELECT public.${call} AS plan`, values)).rows[0].plan);
    } catch (error) {
      return databaseError(error);
    }
  }

  @Get()
  @Header('Cache-Control', 'no-store, private')
  async state(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query('from') from: unknown) {
    const state = await this.run(request, company, 'plan_state()', []);
    // TAP-192: the page of the plan was opened, and not the cabinet that reads the plan for its own header.
    if (from === 'page') await this.run(request, company, "product_mark('plan_seen')", []);
    return state;
  }

  @Put()
  @Header('Cache-Control', 'no-store, private')
  choose(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown) {
    return this.run(request, company, 'plan_choose($1)', [readForm(body, ['period']).period]);
  }
}

/** The operator, with a confirmed second factor, sees the plans and records the money that has come. */
@Controller('v1/moderation/plans')
@UseGuards(AuthGuard)
class PlanModerationController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, work: (client: PoolClient) => Promise<T>) {
    try {
      return await this.database.withCompanyContext(request.auth.userId, '', async (client) => {
        await client.query("SELECT set_config('smpl.moderation', 'on', true)");
        await setPrivilegedSession(client, request.auth.token);
        return work(client);
      });
    } catch (error) {
      return databaseError(error);
    }
  }

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(@Req() request: AuthenticatedRequest) {
    return this.run(request, async (client) => {
      const { rows: [{ queue }] } = await client.query<{ queue: unknown }>('SELECT public.plan_queue() AS queue');
      await recordModeratorAudit(client, 'plan_queue', 'succeeded', null);
      return queue;
    });
  }

  @Post(':companyId')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  record(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() body: unknown) {
    const { period, reference } = readForm(body, ['period', 'reference']);
    return this.run(request, async (client) => {
      const { rows: [{ result }] } = await client.query<{ result: unknown }>('SELECT public.plan_record_payment($1, $2, $3) AS result', [company, period, reference]);
      await recordModeratorAudit(client, 'subscription_payment', 'succeeded', company);
      return result;
    });
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [PlanController, PlanModerationController] })
export class PlansModule {}
