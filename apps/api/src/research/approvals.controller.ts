import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { Database } from '../database';
import { databaseError } from '../database-error';
import { object, one, refuse, text } from './research-body';

// TAP-123: a version of a purchase is sent to a colleague for a decision (migration 106, ADR 0011). The decision itself is made on the
// version, as before; the database closes the question and tells both sides.
const uuid = new ParseUUIDPipe({ version: '4' });
const id = (value: unknown, field: string) => (typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value) ? value : refuse(field));

@Controller('v1/companies/:companyId/research/approvals')
@UseGuards(AuthGuard)
export class ApprovalsController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext(request.auth.userId, company, work); } catch (error) { return databaseError(error); }
  }

  /** What waits for me, what I sent, and what has ended. */
  @Get()
  @Header('Cache-Control', 'no-store, private')
  all(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, (client) => one(client, 'approval_list()', []));
  }

  @Get('waiting')
  @Header('Cache-Control', 'no-store, private')
  waiting(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => ({ waiting: await one<number>(client, 'approval_waiting()', []) }));
  }

  /** Those who may decide, without the person asking. */
  @Get('people')
  @Header('Cache-Control', 'no-store, private')
  people(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => ({ items: await one(client, 'approval_people()', []) }));
  }

  @Get('of/:place/:no')
  @Header('Cache-Control', 'no-store, private')
  of(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('place', uuid) place: string, @Param('no', ParseIntPipe) no: number) {
    return this.run(request, company, (client) => one(client, 'approval_of($1, $2)', [place, no]));
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  send(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const x = object(input, 'body', ['of', 'no', 'to', 'note']), of = id(x.of, 'of'), to = id(x.to, 'to'), note = text(x.note, 'note', 1000) ?? null;
    const no = Number.isInteger(x.no) && (x.no as number) > 0 && (x.no as number) <= 100 ? x.no : refuse('no');
    return this.run(request, company, (client) => one(client, 'approval_send($1, $2, $3, $4)', [of, no, to, note]));
  }

  @Delete(':id')
  @HttpCode(204)
  recall(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) approval: string) {
    return this.run(request, company, async (client) => { await one(client, 'approval_recall($1)', [approval]); });
  }
}
