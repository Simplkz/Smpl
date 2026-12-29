import { BadRequestException, Body, Controller, Get, Header, HttpCode, Module, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';

// TAP-134, TAP-135 (migration 109, ADR 0013): the buyer asks once for a better price; the supplier learns why it was not chosen.
// The database checks every right and gives a supplier neither the prices nor the names of others.
const uuid = new ParseUUIDPipe({ version: '4' });
const refuse = (field: string): never => { throw new BadRequestException({ message: 'Invalid field', field, statusCode: 400 }); };

function readAsk(input: unknown): { offerId: string; lines: number[] } {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return refuse('body');
  const extra = Object.keys(input).find((key) => !['offerId', 'lines'].includes(key));
  if (extra) refuse(extra);
  const { offerId, lines } = input as Record<string, unknown>;
  if (typeof offerId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(offerId)) return refuse('offerId');
  if (!Array.isArray(lines) || !lines.length || lines.length > 100 || !lines.every((n) => Number.isInteger(n) && n > 0 && n < 1000)) return refuse('lines');
  return { offerId, lines };
}

@Controller('v1/companies/:companyId')
@UseGuards(AuthGuard)
class AnswersController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, call: string, values: unknown[]): Promise<T> {
    try {
      return await this.database.withCompanyContext(request.auth.userId, company, async (client) => (await client.query<{ x: T }>(`SELECT public.${call} AS x`, values)).rows[0].x);
    } catch (error) {
      return databaseError(error);
    }
  }

  @Get('requests/:id/better')
  @Header('Cache-Control', 'no-store, private')
  async board(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return { items: await this.run(request, company, 'better_board($1)', [id]) };
  }

  @Post('requests/:id/better')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async ask(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const { offerId, lines } = readAsk(input);
    await this.run(request, company, 'better_ask($1, $2, $3)', [id, offerId, lines]);
  }

  @Get('feed/:id/feedback')
  @Header('Cache-Control', 'no-store, private')
  feedback(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.run(request, company, 'offer_feedback($1)', [id]);
  }

  // TAP-172 (migration 121): the supplier's own last price for the same goods, for its offer form.
  @Get('feed/:id/earlier-answers')
  @Header('Cache-Control', 'no-store, private')
  async ownPrices(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return { items: await this.run(request, company, 'rfq_own_prices($1)', [id]) };
  }
}

@Module({ imports: [DatabaseModule, AuthModule], controllers: [AnswersController] })
export class AnswersModule {}
