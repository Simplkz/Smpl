import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Injectable, Param, ParseUUIDPipe, Post, Put,
  Req, UseGuards,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { AuthRateLimit } from '../auth/auth-rate-limit';
import { requireRecentSignIn } from '../auth/recent-sign-in';
import { type InviteRole, VerificationMail, verificationLocale } from '../auth/verification-mail';
import { Database } from '../database';
import { databaseError } from '../database-error';
import { readServiceRoles, serviceRoles as roles, type ServiceName } from './services';

// M4 (ADR-0003): members of a company and their roles, invitations, the BIN and the authority basis (migration 064).
// The database decides who may do what; this layer checks the shape of the input and maps errors to HTTP.
// An invitation is a one-time link: the token is shown once to the inviter, only its SHA-256 is stored, and it travels
// in the body of a request, never in a URL the server sees (the page keeps it in the fragment). When mail is set up,
// the invited person also gets a letter with the link; the inviter sees whether it went.
const uuid = new ParseUUIDPipe({ version: '4' });
type Roles = Partial<Record<ServiceName, string | null>> | undefined;
const ip = (request: AuthenticatedRequest) => request.ip ?? request.socket?.remoteAddress ?? 'unknown';
const tokenHash = (token: string) => createHash('sha256').update(token, 'utf8').digest();

function readToken(input: unknown) {
  const token = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).token : undefined;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new BadRequestException({ message: 'Invalid field', field: 'token', statusCode: 400 });
  }
  return token;
}

function readObject(input: unknown, allowed: string[]) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Expected an object');
  const unknown = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new BadRequestException({ message: 'Unknown field', field: unknown[0], statusCode: 400 });
  return input as Record<string, unknown>;
}

function readRole(value: unknown) {
  if (typeof value !== 'string' || !(roles as readonly string[]).includes(value)) {
    throw new BadRequestException({ message: 'Invalid field', field: 'role', statusCode: 400 });
  }
  return value;
}

@Injectable()
export class TeamService {
  constructor(private readonly database: Database, private readonly mail: VerificationMail) {}

  members(userId: string, companyId: string) {
    return this.inCompany(userId, companyId, async (client) => {
      const { rows: [{ team }] } = await client.query('SELECT public.rfq_company_members() AS team');
      return team;
    });
  }

  // TAP-051: the strict way. A link without an address: nothing about the invited person is kept before they join.
  inviteLink(userId: string, companyId: string, role: string, asContact: boolean, services?: Roles) {
    const token = randomBytes(32).toString('base64url');
    return this.inCompany(userId, companyId, async (client) => {
      const { rows: [{ invitation }] } = await client.query('SELECT public.rfq_invite_link($1, $2, $3) AS invitation', [role, asContact, tokenHash(token)]);
      return { ...invitation, services: await this.grant(client, invitation.id, services), token, emailed: false };
    });
  }

  invite(userId: string, companyId: string, email: unknown, role: string, locale?: unknown, services?: Roles) {
    if (typeof email !== 'string') throw new BadRequestException({ message: 'Invalid field', field: 'email', statusCode: 400 });
    const token = randomBytes(32).toString('base64url');
    return this.inCompany(userId, companyId, async (client) => {
      const { rows: [{ invitation }] } = await client.query('SELECT public.rfq_invite_member($1, $2, $3) AS invitation',
        [email, role, tokenHash(token)]);
      invitation.services = await this.grant(client, invitation.id, services);
      const { rows: [{ name }] } = await client.query<{ name: string }>(
        'SELECT coalesce(commercial_name, legal_name) AS name FROM companies WHERE id = $1', [companyId]);
      return { invitation, name };
    }).then(async ({ invitation, name }) => {
      // Sent after the invitation is stored: a letter never points to an invitation that was rolled back.
      const emailed = await this.mail.deliverInvitation(invitation.email, token, verificationLocale(locale), name, role as InviteRole);
      return { ...invitation, token, emailed };
    });
  }

  /** What the invited person will be able to open (CR-003). */
  private async grant(client: PoolClient, invitation: string, services: Roles) {
    return (await client.query('SELECT public.invitation_services($1, $2) AS services', [invitation, services ?? null])).rows[0].services;
  }

  revokeInvitation(userId: string, companyId: string, id: string) {
    return this.inCompany(userId, companyId, async (client) => {
      await client.query('SELECT public.rfq_revoke_invitation($1)', [id]);
    });
  }

  setRole(userId: string, companyId: string, member: string, role: string | null, services?: Roles) {
    return this.inCompany(userId, companyId, async (client) => {
      await client.query('SELECT public.team_set($1, $2, $3)', [member, role, services ?? null]);
      const { rows: [{ team }] } = await client.query('SELECT public.rfq_company_members() AS team');
      return team;
    });
  }

  // M7: the owner hands the company over to another member before leaving or deleting the account.
  transferOwnership(userId: string, companyId: string, member: string) {
    return this.inCompany(userId, companyId, async (client) => {
      await client.query('SELECT public.rfq_transfer_ownership($1)', [member]);
      const { rows: [{ team }] } = await client.query('SELECT public.rfq_company_members() AS team');
      return team;
    });
  }

  remove(userId: string, companyId: string, member: string) {
    return this.inCompany(userId, companyId, async (client) => {
      await client.query('SELECT public.rfq_remove_member($1)', [member]);
    });
  }

  preview(userId: string, token: string) {
    return this.inCompany(userId, '', async (client) => {
      const { rows: [{ invitation }] } = await client.query('SELECT public.rfq_invitation_preview($1) AS invitation', [tokenHash(token)]);
      return invitation;
    });
  }

  accept(userId: string, token: string) {
    return this.inCompany(userId, '', async (client) => {
      const { rows: [{ company }] } = await client.query<{ company: string }>(
        'SELECT public.rfq_accept_invitation($1) AS company', [tokenHash(token)]);
      return { companyId: company };
    });
  }

  identity(userId: string, companyId: string, bin: unknown, basis: unknown) {
    if (bin !== null && typeof bin !== 'string') throw new BadRequestException({ message: 'Invalid field', field: 'bin', statusCode: 400 });
    if (typeof basis !== 'string') throw new BadRequestException({ message: 'Invalid field', field: 'authorityBasis', statusCode: 400 });
    return this.inCompany(userId, companyId, async (client) => {
      const { rows: [{ identity }] } = await client.query('SELECT public.rfq_set_company_identity($1, $2) AS identity', [bin, basis]);
      return identity;
    });
  }

  // M8: the team journal (migration 067), for the owner and admins.
  events(userId: string, companyId: string) {
    return this.inCompany(userId, companyId, async (client) => {
      const { rows: [{ events }] } = await client.query('SELECT public.rfq_company_team_events() AS events');
      return { events };
    });
  }

  readIdentity(userId: string, companyId: string) {
    return this.inCompany(userId, companyId, async (client) => {
      await client.query(`SELECT public.company_require($1::uuid, 'read')`, [companyId]);
      const { rows: [row] } = await client.query(
        'SELECT bin, authority_basis AS "authorityBasis", business_type AS "businessType" FROM companies WHERE id = $1', [companyId]);
      return row;
    });
  }

  private async inCompany<T>(userId: string, companyId: string, operation: (client: PoolClient) => Promise<T>) {
    try {
      return await this.database.withCompanyContext(userId, companyId, operation);
    } catch (error) {
      return databaseError(error);
    }
  }
}

@Controller('v1')
@UseGuards(AuthGuard)
export class TeamController {
  constructor(private readonly team: TeamService, private readonly limits: AuthRateLimit) {}

  @Get('companies/:companyId/members')
  @Header('Cache-Control', 'no-store, private')
  members(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string) {
    return this.team.members(request.auth.userId, companyId);
  }

  @Post('companies/:companyId/invitations')
  @Header('Cache-Control', 'no-store, private')
  async invite(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Body() input: unknown) {
    const body = readObject(input, ['email', 'role', 'locale', 'asContact', 'services']);
    const services = readServiceRoles(body.services, false);
    await this.limits.check('security', ip(request), 60, request.auth.email, 30);
    if (body.email === undefined || body.email === null) {
      return this.team.inviteLink(request.auth.userId, companyId, readRole(body.role), body.asContact === true, services);
    }
    return this.team.invite(request.auth.userId, companyId, body.email, readRole(body.role), body.locale, services);
  }

  @Post('companies/:companyId/invitations/:id/revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  revoke(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('id', uuid) id: string) {
    return this.team.revokeInvitation(request.auth.userId, companyId, id);
  }

  @Put('companies/:companyId/members/:userId')
  @Header('Cache-Control', 'no-store, private')
  setRole(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string,
    @Param('userId', uuid) member: string, @Body() input: unknown) {
    const body = readObject(input, ['role', 'services']);
    const services = readServiceRoles(body.services, true);
    // Only the services may be named: the role in the company then stays as it is.
    return this.team.setRole(request.auth.userId, companyId, member, body.role === undefined && services ? null : readRole(body.role), services);
  }

  @Post('companies/:companyId/owner')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store, private')
  transfer(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Body() input: unknown) {
    const member = readObject(input, ['userId']).userId;
    if (typeof member !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(member)) {
      throw new BadRequestException({ message: 'Invalid field', field: 'userId', statusCode: 400 });
    }
    requireRecentSignIn(request.auth);
    return this.team.transferOwnership(request.auth.userId, companyId, member.toLowerCase());
  }

  @Delete('companies/:companyId/members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  remove(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Param('userId', uuid) member: string) {
    return this.team.remove(request.auth.userId, companyId, member);
  }

  @Get('companies/:companyId/team-events')
  @Header('Cache-Control', 'no-store, private')
  events(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string) {
    return this.team.events(request.auth.userId, companyId);
  }

  @Get('companies/:companyId/identity')
  @Header('Cache-Control', 'no-store, private')
  readIdentity(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string) {
    return this.team.readIdentity(request.auth.userId, companyId);
  }

  @Put('companies/:companyId/identity')
  @Header('Cache-Control', 'no-store, private')
  identity(@Req() request: AuthenticatedRequest, @Param('companyId', uuid) companyId: string, @Body() input: unknown) {
    const body = readObject(input, ['bin', 'authorityBasis']);
    return this.team.identity(request.auth.userId, companyId, body.bin ?? null, body.authorityBasis);
  }

  @Post('invitations/preview')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store, private')
  async preview(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const token = readToken(input);
    await this.limits.check('security', ip(request), 60, request.auth.email, 30);
    return this.team.preview(request.auth.userId, token);
  }

  @Post('invitations/accept')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store, private')
  async accept(@Req() request: AuthenticatedRequest, @Body() input: unknown) {
    const token = readToken(input);
    await this.limits.check('security', ip(request), 60, request.auth.email, 30);
    return this.team.accept(request.auth.userId, token);
  }
}
