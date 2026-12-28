import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { Database } from '../database';
import { databaseError } from '../database-error';
import { object, one, refuse } from './research-body';

// TAP-127: a price request and the approved preparation it was filled from are one purchase (migration 107). Seen by the company only.
const uuid = new ParseUUIDPipe({ version: '4' });
const id = (value: unknown, field: string) => (typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value) ? value : refuse(field));

@Controller('v1/companies/:companyId/research/links')
@UseGuards(AuthGuard)
export class LinksController {
  constructor(private readonly database: Database) {}

  private async run<T>(request: AuthenticatedRequest, company: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
    try { return await this.database.withCompanyContext(request.auth.userId, company, work); } catch (error) { return databaseError(error); }
  }

  @Get()
  @Header('Cache-Control', 'no-store, private')
  all(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.run(request, company, async (client) => ({ items: await one(client, 'purchase_link_list()', []) }));
  }

  @Post()
  @HttpCode(204)
  add(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const x = object(input, 'body', ['requestId', 'of', 'no']), target = id(x.requestId, 'requestId'), of = id(x.of, 'of');
    const no = Number.isInteger(x.no) && (x.no as number) > 0 && (x.no as number) <= 100 ? x.no : refuse('no');
    return this.run(request, company, async (client) => { await one(client, 'purchase_link($1, $2, $3)', [target, of, no]); });
  }
}
