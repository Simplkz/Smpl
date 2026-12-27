import {
  BadRequestException, Body, Controller, Get, Header, HttpCode, Injectable, Logger, Module, NotFoundException, OnApplicationBootstrap,
  OnApplicationShutdown, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards,
} from '@nestjs/common';
import { Client, type PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { AuthRateLimit } from '../auth/auth-rate-limit';
import { recordModeratorAudit } from '../auth/moderator-audit';
import { setPrivilegedSession } from '../auth/moderator-mfa';
import { Database, DatabaseModule } from '../database';
import { databaseError } from '../database-error';
import { CodeSender } from './codes';
import { LegalGate } from './legal-gate';

// TAP-051 (migrations 073, 074): Offerme_KZ_Legal_Compliance_v1.0. The database decides who may do what, keeps the
// proofs and writes the journals; this layer checks the shape of the input and maps errors to HTTP.
const uuid = new ParseUUIDPipe({ version: '4' });
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const versionPattern = /^[a-z0-9][a-z0-9.-]{0,39}$/;
const kinds = ['rules', 'privacy', 'signup', 'contact_role', 'supplier_contact', 'buyer_contact', 'contact_deal', 'reviews', 'restricted'];
const ip = (request: AuthenticatedRequest) => request.ip ?? request.socket?.remoteAddress ?? 'unknown';

const invalid = (field: string) => new BadRequestException({ message: 'Invalid field', field, statusCode: 400 });
function readObject(input: unknown, allowed: string[]): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected an object');
  const unknown = Object.keys(input).find((key) => !allowed.includes(key));
  if (unknown) throw new BadRequestException({ message: 'Unknown field', field: unknown, statusCode: 400 });
  return input as Record<string, unknown>;
}
function readLang(value: unknown) {
  if (value === undefined) return 'ru';
  if (value !== 'ru' && value !== 'kk' && value !== 'en') throw invalid('lang');
  return value;
}
function readId(value: unknown, field: string, optional = false) {
  if (optional && (value === undefined || value === null)) return null;
  if (typeof value !== 'string' || !uuidPattern.test(value)) throw invalid(field);
  return value.toLowerCase();
}
function readText(value: unknown, field: string, optional = false) {
  if (optional && (value === undefined || value === null)) return null;
  if (typeof value !== 'string' || value.length > 5000) throw invalid(field);
  return value;
}
function readChannel(value: unknown) {
  if (value !== 'phone' && value !== 'email') throw invalid('channel');
  return value;
}
function readPurpose(value: unknown) {
  if (value !== 'verify' && value !== 'second_factor') throw invalid('purpose');
  return value;
}

@Injectable()
class LegalService {
  constructor(private readonly database: Database) {}

  async as<T>(request: AuthenticatedRequest, companyId: string, operation: (client: PoolClient) => Promise<T>): Promise<T> {
    try {
      return await this.database.withCompanyContext(request.auth.userId, companyId, operation);
    } catch (error) {
      return databaseError(error);
    }
  }

  one(request: AuthenticatedRequest, companyId: string, sql: string, params: unknown[] = []) {
    return this.as(request, companyId, async (client) => (await client.query(`SELECT ${sql} AS result`, params)).rows[0].result);
  }

  /** The same for a person who is about to ask or open something: a confirmed phone and a second factor first. */
  publisher<T>(request: AuthenticatedRequest, companyId: string, operation: (client: PoolClient) => Promise<T>) {
    return this.as(request, companyId, async (client) => {
      await client.query('SELECT public.legal_require_publisher($1)', [request.auth.sessionId]);
      return operation(client);
    });
  }

  moderator<T>(request: AuthenticatedRequest, operation: (client: PoolClient) => Promise<T>) {
    return this.as(request, '', async (client) => {
      await client.query(`SELECT set_config('smpl.moderation', 'on', true)`);
      await setPrivilegedSession(client, request.auth.token);
      return operation(client);
    });
  }
}

@Controller('v1/public')
class PublicLegalController {
  constructor(private readonly database: Database, private readonly gate: LegalGate, private readonly limits: AuthRateLimit) {}

  // Operator details are shown by law; they come from the published release, never from the code.
  @Get('legal')
  @Header('Cache-Control', 'no-cache')
  async legal() {
    const { strict, version, sample, effectiveAt, config } = await this.gate.status();
    // The front page offers the preparation of a purchase only where it is switched on (TAP-107).
    const { rows: [{ research }] } = await this.database.pool.query('SELECT public.research_enabled() AS research');
    return { strict, version: version ?? null, sample: sample ?? null, effectiveAt: effectiveAt ?? null, operator: config ?? null,
      hold: (await this.gate.holdReasons()).length > 0, research };
  }

  @Get('consents')
  @Header('Cache-Control', 'no-cache')
  async current(@Query('lang') lang: unknown) {
    const { rows: [{ items }] } = await this.database.pool.query('SELECT public.consent_current($1) AS items', [readLang(lang)]);
    return { items };
  }

  @Get('consents/:kind')
  @Header('Cache-Control', 'no-cache')
  async text(@Param('kind') kind: string, @Query('lang') lang: unknown, @Query('version') version: unknown) {
    if (!kinds.includes(kind) || (version !== undefined && (typeof version !== 'string' || !versionPattern.test(version)))) {
      throw new NotFoundException('Text not found');
    }
    const { rows: [{ item }] } = await this.database.pool.query('SELECT public.consent_text($1, $2, $3) AS item', [kind, version ?? null, readLang(lang)]);
    if (!item) throw new NotFoundException('Text not found');
    return item;
  }

  // For a person without an account, or a former employee. The answer is a number and a date, nothing about the person.
  @Post('privacy-requests')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async request(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const body = readObject(input, ['kind', 'message', 'contact']);
    await this.limits.check('privacy', ip(request), 10);
    try {
      return (await this.database.pool.query('SELECT public.privacy_file($1, $2, $3) AS result',
        [readText(body.kind, 'kind'), readText(body.message, 'message'), readText(body.contact, 'contact')])).rows[0].result;
    } catch (error) {
      return databaseError(error);
    }
  }
}

@Controller('v1/auth')
@UseGuards(AuthGuard)
class PersonController {
  constructor(private readonly legal: LegalService, private readonly codes: CodeSender, private readonly limits: AuthRateLimit) {}

  @Get('person')
  @Header('Cache-Control', 'no-store, private')
  person(@Req() request: AuthenticatedRequest) {
    return this.legal.one(request, '', 'public.legal_person_state($1)', [request.auth.sessionId]);
  }

  @Put('person/name')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async name(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    await this.legal.one(request, '', 'public.legal_set_name($1)', [readText(readObject(input, ['fullName']).fullName, 'fullName')]);
    return this.person(request);
  }

  @Post('codes')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store, private')
  async code(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const body = readObject(input, ['channel', 'purpose', 'value', 'locale']);
    const channel = readChannel(body.channel);
    const purpose = readPurpose(body.purpose);
    this.codes.requireChannel(channel);
    await this.limits.check('code', ip(request), 30, request.auth.email, 10);
    const code = this.codes.create();
    const target = await this.legal.one(request, '', 'public.channel_code_start($1, $2, $3, $4, $5)',
      [channel, purpose, readText(body.value, 'value', true), request.auth.sessionId, this.codes.hash(request.auth.userId, code)]);
    await this.codes.send(channel, target, code, body.locale);
    return { sent: true, expiresInSeconds: 300, ...(this.codes.shown ? { testCode: code } : {}) };
  }

  @Post('codes/confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async confirm(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const body = readObject(input, ['channel', 'purpose', 'code']);
    const channel = readChannel(body.channel);
    const purpose = readPurpose(body.purpose);
    if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) throw invalid('code');
    await this.limits.check('code_check', ip(request), 60, request.auth.email, 20);
    const accepted = await this.legal.one(request, '', 'public.channel_code_check($1, $2, $3, $4)',
      [channel, purpose, request.auth.sessionId, this.codes.hash(request.auth.userId, body.code)]);
    if (!accepted) throw invalid('code');
    return this.person(request);
  }

  // The exact text for one action, with this person's own values, before the checkbox.
  @Post('forms')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  form(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const body = readObject(input, ['kind', 'lang', 'companyId', 'requestId', 'offerId', 'lines', 'disclosureId', 'email']);
    const company = readId(body.companyId, 'companyId', true) ?? '';
    const context = { requestId: readId(body.requestId, 'requestId', true), offerId: readId(body.offerId, 'offerId', true),
      disclosureId: readId(body.disclosureId, 'disclosureId', true), lines: body.lines ?? null, email: readText(body.email, 'email', true) };
    return this.legal.one(request, company, 'public.legal_form_open($1, $2, $3::jsonb)', [readText(body.kind, 'kind'), readLang(body.lang), JSON.stringify(context)]);
  }

  @Get('consents')
  @Header('Cache-Control', 'no-store, private')
  consents(@Req() request: AuthenticatedRequest, @Query('lang') lang: unknown) {
    return this.legal.one(request, '', 'public.consent_list($1)', [readLang(lang)]);
  }

  // The rules and the sign-up consent again: a new version, or after a withdrawal.
  @Post('consents')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  accept(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const body = readObject(input, ['kind', 'formId', 'lang']);
    return this.legal.as(request, '', async (client) => {
      await client.query('SELECT public.legal_accept($1, $2, $3)', [readId(body.formId, 'formId'), readText(body.kind, 'kind'), request.auth.sessionId]);
      return (await client.query('SELECT public.consent_list($1) AS result', [readLang(body.lang)])).rows[0].result;
    });
  }

  @Get('consents/:id')
  @Header('Cache-Control', 'no-store, private')
  proof(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string) {
    return this.legal.one(request, '', 'public.consent_proof($1)', [id]);
  }

  @Post('consents/:id/withdraw')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  withdraw(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string) {
    return this.legal.one(request, '', 'public.consent_withdraw($1, $2)', [id, request.auth.sessionId]);
  }

  // Requests that wait for my own agreement to share my contact.
  @Get('disclosures')
  @Header('Cache-Control', 'no-store, private')
  async inbox(@Req() request: AuthenticatedRequest) {
    return { items: await this.legal.one(request, '', 'public.disclosure_inbox()') };
  }

  @Post('disclosures/:id')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  async answer(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    const body = readObject(input, ['agree', 'formId']);
    if (typeof body.agree !== 'boolean') throw invalid('agree');
    return { status: await this.legal.one(request, '', 'public.disclosure_answer($1, $2, $3, $4)',
      [id, body.agree, body.agree ? readId(body.formId, 'formId') : null, request.auth.sessionId]) };
  }
}

@Controller('v1/privacy')
@UseGuards(AuthGuard)
class PrivacyController {
  constructor(private readonly legal: LegalService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  mine(@Req() request: AuthenticatedRequest) {
    return this.legal.one(request, '', 'public.privacy_mine()');
  }

  @Post('requests')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store, private')
  file(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const body = readObject(input, ['kind', 'message']);
    return this.legal.one(request, '', 'public.privacy_file($1, $2, NULL)', [readText(body.kind, 'kind'), readText(body.message, 'message')]);
  }
}

@Controller('v1/companies/:companyId')
@UseGuards(AuthGuard)
class CompanyLegalController {
  constructor(private readonly legal: LegalService) {}

  @Get('contact-person')
  @Header('Cache-Control', 'no-store, private')
  contact(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return this.legal.one(request, company, 'public.contact_state()');
  }

  // Only the person confirms: their own name, their own confirmed phone, the email they choose.
  @Post('contact-person')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  confirm(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const body = readObject(input, ['email', 'formId']);
    if (body.email !== 'login' && body.email !== 'work') throw invalid('email');
    return this.legal.one(request, company, 'public.contact_confirm($1, $2, $3)', [body.email, readId(body.formId, 'formId'), request.auth.sessionId]);
  }

  @Post('contact-person/offers')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  offer(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Body() input: unknown) {
    const member = readId(readObject(input, ['userId']).userId, 'userId');
    return this.legal.as(request, company, async (client) => {
      await client.query('SELECT public.contact_offer($1)', [member]);
      return (await client.query('SELECT public.contact_state() AS result')).rows[0].result;
    });
  }

  @Post('contact-person/:id/end')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  end(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.legal.one(request, company, 'public.contact_leave($1)', [id]);
  }

  @Get('requests/:requestId/disclosures')
  @Header('Cache-Control', 'no-store, private')
  async disclosures(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('requestId', uuid) id: string) {
    return { items: await this.legal.one(request, company, 'public.disclosure_list($1)', [id]) };
  }

  @Post('requests/:requestId/disclosures')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  ask(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('requestId', uuid) id: string, @Body() input: unknown) {
    const body = readObject(input, ['offerId', 'lines', 'negotiation', 'formId']);
    const offer = readId(body.offerId, 'offerId');
    const form = readId(body.formId, 'formId', true);
    return this.legal.publisher(request, company, async (client) => {
      const { rows: [{ made }] } = await client.query('SELECT public.disclosure_request($1, $2, $3::jsonb, $4, $5, $6) AS made',
        [id, offer, body.lines === undefined || body.lines === null ? null : JSON.stringify(body.lines), body.negotiation === true, form, request.auth.sessionId]);
      const { rows: [{ items }] } = await client.query('SELECT public.disclosure_list($1) AS items', [id]);
      return { id: made, items };
    });
  }

  // POST: every look is written down, so it is not something a browser repeats or caches.
  @Post('disclosures/:id/view')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  view(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string) {
    return this.legal.one(request, company, 'public.disclosure_view($1)', [id]);
  }

  @Post('disclosures/:id/finish')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async finish(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const body = readObject(input, ['outcome', 'end']);
    await this.legal.one(request, company, 'public.disclosure_finish($1, $2, $3)', [id, readText(body.outcome, 'outcome', true), body.end === true]);
  }

  @Get('requests/:requestId/questions')
  @Header('Cache-Control', 'no-store, private')
  async questions(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('requestId', uuid) id: string) {
    return { items: await this.legal.one(request, company, 'public.question_list($1)', [id]) };
  }

  @Post('requests/:requestId/questions')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store, private')
  question(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('requestId', uuid) id: string, @Body() input: unknown) {
    const text = readText(readObject(input, ['question']).question, 'question');
    return this.legal.publisher(request, company, async (client) => (await client.query('SELECT public.question_ask($1, $2) AS result', [id, text])).rows[0].result);
  }

  @Post('questions/:id/answer')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async reply(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const text = readText(readObject(input, ['answer']).answer, 'answer');
    await this.legal.publisher(request, company, (client) => client.query('SELECT public.question_answer($1, $2)', [id, text]));
  }

  @Put('reviews/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async edit(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    const body = readObject(input, ['rating', 'body']);
    if (!Number.isInteger(body.rating)) throw invalid('rating');
    await this.legal.one(request, company, 'public.review_edit($1, $2, $3)', [id, body.rating, readText(body.body, 'body', true)]);
  }

  @Post('reviews/:id/reply')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async answerReview(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    await this.legal.one(request, company, 'public.review_reply($1, $2)', [id, readText(readObject(input, ['reply']).reply, 'reply')]);
  }

  @Post('reviews/:id/appeal')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async appeal(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string, @Param('id', uuid) id: string, @Body() input: unknown) {
    return { id: await this.legal.one(request, company, 'public.review_appeal($1, $2)', [id, readText(readObject(input, ['text']).text, 'text')]) };
  }

  @Get('risk')
  @Header('Cache-Control', 'no-store, private')
  async risk(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) company: string) {
    return { items: await this.legal.one(request, company, 'public.risk_explain()') };
  }
}

@Controller('v1/moderation')
@UseGuards(AuthGuard)
class LegalModerationController {
  constructor(private readonly legal: LegalService) {}

  @Get('privacy')
  @Header('Cache-Control', 'no-store, private')
  queue(@Req() request: AuthenticatedRequest, @Query('status') status: unknown) {
    return this.legal.moderator(request, async (client) => {
      const { rows: [{ result }] } = await client.query('SELECT public.privacy_queue($1) AS result', [status === 'decided' ? 'decided' : 'open']);
      await recordModeratorAudit(client, 'privacy_queue', 'succeeded', null);
      return result;
    });
  }

  @Post('privacy/:id')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  decide(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    const body = readObject(input, ['decision', 'answer', 'legalBasis']);
    return this.legal.moderator(request, async (client) => {
      const { rows: [{ status }] } = await client.query('SELECT public.privacy_decide($1, $2, $3, $4) AS status',
        [id, readText(body.decision, 'decision'), readText(body.answer, 'answer', true), readText(body.legalBasis, 'legalBasis', true)]);
      await recordModeratorAudit(client, 'privacy_decision', 'succeeded', id);
      return { id, status };
    });
  }

  @Get('review-appeals')
  @Header('Cache-Control', 'no-store, private')
  appeals(@Req() request: AuthenticatedRequest) {
    return this.legal.moderator(request, async (client) => {
      const { rows: [{ items }] } = await client.query('SELECT public.review_appeals_queue() AS items');
      await recordModeratorAudit(client, 'appeal_queue', 'succeeded', null);
      return { items };
    });
  }

  @Post('review-appeals/:id')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  decideAppeal(@Req() request: AuthenticatedRequest, @Param('id', uuid) id: string, @Body() input: unknown) {
    const body = readObject(input, ['changed', 'reason']);
    if (typeof body.changed !== 'boolean') throw invalid('changed');
    return this.legal.moderator(request, async (client) => {
      const { rows: [{ status }] } = await client.query('SELECT public.review_appeal_decide($1, $2, $3) AS status', [id, body.changed, readText(body.reason, 'reason')]);
      await recordModeratorAudit(client, 'appeal_decision', 'succeeded', id);
      return { id, status };
    });
  }
}

// Terms are checked every day. The same function answers `npm run privacy -- retention` as a dry run.
@Injectable()
class RetentionJob implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Retention');
  private timers: NodeJS.Timeout[] = [];

  onApplicationBootstrap() {
    if (process.env.RETENTION_WORKER === 'off') return;
    this.timers = [setTimeout(() => void this.run(), 60_000), setInterval(() => void this.run(), 24 * 3600_000)];
    for (const timer of this.timers) timer.unref();
  }

  onApplicationShutdown() {
    for (const timer of this.timers) clearTimeout(timer);
  }

  private async run() {
    const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, options: '-c statement_timeout=120000' });
    try {
      await client.connect();
      const { rows: [{ result }] } = await client.query("SELECT public.retention_run(false) || jsonb_build_object('serviceNotices', public.service_notices_prune(false)) AS result");
      const { attention } = result;
      if (attention.privacyOverdue || attention.incidentsOverdue || attention.holdsToCheck || attention.inactiveAccounts) {
        this.logger.warn(`Needs a person: ${JSON.stringify(attention)}`);
      }
    } catch {
      this.logger.error('The retention run failed');
    } finally {
      await client.end().catch(() => undefined);
    }
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [PublicLegalController, PersonController, PrivacyController, CompanyLegalController, LegalModerationController],
  providers: [LegalService, LegalGate, CodeSender, RetentionJob],
  exports: [LegalGate],
})
export class LegalModule {}
