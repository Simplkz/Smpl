import { BadRequestException, Body, Controller, Get, Header, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';

// TAP-099: messages between the sides of an offer and the figures of the cabinet (migration 094). The database decides everything.
const uuid = new ParseUUIDPipe({ version: '4' });
const invalid = (field: string) => new BadRequestException({ message: 'Invalid field', field, statusCode: 400 });

function readForm(input: unknown, keys: string[]) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected an object');
  const form = input as Record<string, unknown>;
  for (const key of [...Object.keys(form), ...keys]) if (!keys.includes(key) || typeof form[key] !== 'string') throw invalid(key);
  return form as Record<string, string>;
}
/** The number of a message: whole and small enough for bigint. */
function messageId(value: unknown, field: string) {
  if (typeof value !== 'string' || !/^\d{1,18}$/.test(value)) throw invalid(field);
  return value;
}

@Controller('v1/companies/:companyId')
@UseGuards(AuthGuard)
class MessagesController {
  constructor(private readonly database: Database) {}

  private async run(request: AuthenticatedRequest, company: string, call: string, values: unknown[]) {
    try {
      return await this.database.withCompanyContext(request.auth.userId, company, async (client) =>
        (await client.query<{ result: unknown }>(`SELECT public.${call} AS result`, values)).rows[0].result);
    } catch (error) {
      return databaseError(error);
    }
  }

  @Get('messages')
  @Header('Cache-Control', 'no-store, private')
  async threads(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query('side') side: unknown) {
    return { items: await this.run(request, company, 'message_threads($1)', [typeof side === 'string' ? side : null]) };
  }

  @Get('messages/:offerId')
  @Header('Cache-Control', 'no-store, private')
  list(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('offerId', uuid) offer: string, @Query('after') after: unknown) {
    return this.run(request, company, 'message_list($1, $2)', [offer, after === undefined ? null : messageId(after, 'after')]);
  }

  @Post('messages/:offerId')
  @Header('Cache-Control', 'no-store, private')
  send(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('offerId', uuid) offer: string, @Body() body: unknown) {
    // TAP-190: a question may name what it is about; the other side then sees that something is waited for.
    const { topic, ...rest } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    if (topic !== undefined && typeof topic !== 'string') throw invalid('topic');
    return this.run(request, company, 'message_send($1, $2, $3)', [offer, readForm(rest, ['body']).body, topic ?? null]);
  }

  @Post('message-reports/:id')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  report(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id') id: string, @Body() body: unknown) {
    const { category, details } = readForm(body, ['category', 'details']);
    return this.run(request, company, 'message_report($1, $2, $3)', [messageId(id, 'id'), category, details]);
  }

  @Get('analytics')
  @Header('Cache-Control', 'no-store, private')
  analytics(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Query('side') side: unknown, @Query('months') months: unknown) {
    if (months !== undefined && (typeof months !== 'string' || !/^\d{1,2}$/.test(months))) throw invalid('months');
    return this.run(request, company, 'rfq_analytics($1, $2)', [typeof side === 'string' ? side : null, Number(months ?? 6)]);
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [MessagesController] })
export class MessagesModule {}
