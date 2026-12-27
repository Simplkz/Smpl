import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';

// TAP-106: a supplier's refusal with a reason and the outcome from the supplier's side (migration 099). The database checks every right.
const uuid = new ParseUUIDPipe({ version: '4' });
const refuse = (field: string): never => { throw new BadRequestException({ message: 'Invalid field', field, statusCode: 400 }); };
function only(input: unknown, name: string): string {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return refuse(name);
  const extra = Object.keys(input).find((key) => key !== name);
  if (extra) refuse(extra);
  const value = (input as Record<string, unknown>)[name];
  return typeof value === 'string' && value.length <= 40 ? value : refuse(name);
}

@Controller('v1/companies/:companyId')
@UseGuards(AuthGuard)
class DealsController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, call: string, values: unknown[]): Promise<T> {
    try {
      return await this.database.withCompanyContext(request.auth.userId, company, async (client: PoolClient) =>
        (await client.query<{ x: T }>(`SELECT public.${call} AS x`, values)).rows[0].x);
    } catch (error) {
      return databaseError(error);
    }
  }

  @Put('feed/:id/decline')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async decline(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    await this.run(request, company, 'request_decline($1, $2)', [id, only(input, 'reason')]);
  }

  @Delete('feed/:id/decline')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async undo(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    await this.run(request, company, 'request_decline_undo($1)', [id]);
  }

  /** For the buyer: how many refused and why, without names. */
  @Get('requests/:id/declines')
  @Header('Cache-Control', 'no-store, private')
  declines(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.run(request, company, 'decline_summary($1)', [id]);
  }

  @Get('feed/:id/deal')
  @Header('Cache-Control', 'no-store, private')
  async deal(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return { deal: await this.run(request, company, 'deal_mine($1)', [id]) };
  }

  @Post('feed/:id/deal')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async report(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    return { deal: await this.run(request, company, 'deal_report($1, $2)', [id, only(input, 'outcome')]) };
  }
}

@Module({ imports: [DatabaseModule, AuthModule], controllers: [DealsController] })
export class DealsModule {}
