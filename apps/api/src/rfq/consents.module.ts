import {
  BadRequestException, Body, Controller, Get, Header, HttpCode, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { databaseError } from './purchase-requests.module';

// TAP-050 (migration 072): the texts people agree to, their versions, and a person's own consents. Until the operator
// registers an approved text (npm run consents) the lists are empty and nothing is asked.
const uuid = new ParseUUIDPipe({ version: '4' });
const kinds = ['rules', 'privacy', 'signup', 'buyer_contact', 'supplier_contact'];
const accountKinds = ['rules', 'privacy', 'signup'];
const versionPattern = /^[a-z0-9][a-z0-9.-]{0,39}$/;

function readLang(value: unknown) {
  if (value === undefined) return 'ru';
  if (value !== 'ru' && value !== 'kk' && value !== 'en') throw new BadRequestException({ message: 'Invalid field', field: 'lang', statusCode: 400 });
  return value;
}

@Controller('v1/public/consents')
class PublicConsentsController {
  constructor(private readonly database: Database) {}

  @Get()
  @Header('Cache-Control', 'no-cache')
  async current(@Query('lang') lang: unknown) {
    const { rows: [{ items }] } = await this.database.pool.query('SELECT public.consent_current($1) AS items', [readLang(lang)]);
    return { items };
  }

  @Get(':kind')
  @Header('Cache-Control', 'no-cache')
  async text(@Param('kind') kind: string, @Query('lang') lang: unknown, @Query('version') version: unknown) {
    if (!kinds.includes(kind) || (version !== undefined && (typeof version !== 'string' || !versionPattern.test(version)))) {
      throw new NotFoundException('Text not found');
    }
    const { rows: [{ item }] } = await this.database.pool.query('SELECT public.consent_text($1, $2, $3) AS item',
      [kind, version ?? null, readLang(lang)]);
    if (!item) throw new NotFoundException('Text not found');
    return item;
  }
}

@Controller('v1/auth/consents')
@UseGuards(AuthGuard)
class ConsentsController {
  constructor(private readonly database: Database) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  list(@Req() request: AuthenticatedRequest, @Query('lang') lang: unknown) {
    return this.run(request, 'SELECT public.consent_list($1) AS result', [readLang(lang)]);
  }

  // Contact consents are given only together with the offer, the selection or the line they belong to.
  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async give(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const value = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    if (typeof value.kind !== 'string' || !accountKinds.includes(value.kind)) {
      throw new BadRequestException({ message: 'Invalid field', field: 'kind', statusCode: 400 });
    }
    if (typeof value.version !== 'string') throw new BadRequestException({ message: 'Invalid field', field: 'consentVersion', statusCode: 400 });
    const lang = readLang(value.lang);
    await this.run(request, 'SELECT public.consent_give($1, $2, $3, NULL, NULL) AS result', [value.kind, value.version, lang]);
    return this.run(request, 'SELECT public.consent_list($1) AS result', [lang]);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  withdraw(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string) {
    return this.run(request, 'SELECT public.consent_withdraw($1) AS result', [id]);
  }

  private async run(request: AuthenticatedRequest, sql: string, params: unknown[]) {
    try {
      return await this.database.withCompanyContext(request.auth.userId, '', async (client) => (await client.query(sql, params)).rows[0].result);
    } catch (error) {
      return databaseError(error);
    }
  }
}

@Module({ imports: [AuthModule, DatabaseModule], controllers: [PublicConsentsController, ConsentsController] })
export class ConsentsModule {}
