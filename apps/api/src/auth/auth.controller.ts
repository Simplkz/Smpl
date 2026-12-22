import {
  BadRequestException, Body, Controller, Delete, Get, Header,
  HttpCode, HttpStatus, Post, Req, Res, UseGuards,
} from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { readEmail, readPassword, requestBody } from './auth-input';
import { AuthRateLimit } from './auth-rate-limit';
import { isToken, readSessionCookie, sessionCookie } from './auth-tokens';
import type { AuthenticatedRequest, AuthRequest } from './auth.types';
import { verificationLocale } from './verification-mail';
import { ModeratorMfa } from './moderator-mfa';
import { ModeratorAudit } from './moderator-audit';
import { deviceLabel } from './device';

interface CookieResponse {
  setHeader(name: string, value: string): void;
}

function requestIp(request: AuthRequest): string {
  return request.ip ?? request.socket?.remoteAddress ?? 'unknown';
}

@Controller('v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly limits: AuthRateLimit,
    private readonly mfa: ModeratorMfa, private readonly audit: ModeratorAudit) {}

  @Post('moderator-factor/setup')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  setupModerator(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    return this.audit.recordFailure(request.auth.userId, 'mfa_setup', request.auth.userId, async () => {
      await this.limits.check('moderator-mfa', requestIp(request), 90, request.auth.email, 15);
      return this.mfa.setup(request.auth, requestBody(body).code);
    });
  }

  @Post('moderator-factor/verify')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async verifyModerator(@Body() body: unknown, @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: CookieResponse) {
    const { token, recoveryCodes } = await this.audit.recordFailure(request.auth.userId, 'mfa_verify', request.auth.userId, async () => {
      await this.limits.check('moderator-mfa', requestIp(request), 90, request.auth.email, 15);
      const { code } = requestBody(body);
      if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new BadRequestException('Введите шестизначный код.');
      return this.mfa.verify(request.auth, code);
    });
    response.setHeader('Set-Cookie', sessionCookie(token));
    return recoveryCodes ? { recoveryCodes } : {};
  }

  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  @Header('Cache-Control', 'no-store')
  async register(@Body() body: unknown, @Req() request: AuthRequest) {
    const input = requestBody(body);
    const email = readEmail(input.email);
    const password = input.password === undefined ? undefined : readPassword(input.password);
    await this.limits.check('register', requestIp(request), 15, email, 3);
    const testToken = await this.auth.register(email, verificationLocale(input.locale), password, input.consents, input.fullName);
    // Only without real email delivery (AUTH_MAIL_DIRECTORY, never in production).
    return testToken ? { testVerificationPath: '/#' + new URLSearchParams({ token: testToken }).toString() } : {};
  }

  @Post('confirm-email')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async confirm(@Body() body: unknown, @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: CookieResponse) {
    const { token } = requestBody(body);
    if (!isToken(token)) {
      throw new BadRequestException('Invalid or expired verification link');
    }
    await this.limits.check('verify', requestIp(request), 20);
    const { user, token: session } = await this.auth.confirm(token, deviceLabel(request.headers['user-agent']));
    response.setHeader('Set-Cookie', sessionCookie(session));
    return { user };
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  async verify(@Body() body: unknown, @Req() request: AuthRequest): Promise<void> {
    const { token, password } = requestBody(body);
    if (!isToken(token)) {
      throw new BadRequestException('Invalid or expired verification link');
    }
    await this.limits.check('verify', requestIp(request), 20);
    await this.auth.verify(token, readPassword(password));
  }

  @Post('password-reset')
  @HttpCode(HttpStatus.ACCEPTED)
  @Header('Cache-Control', 'no-store, private')
  async requestPasswordReset(@Body() body: unknown, @Req() request: AuthRequest) {
    const input = requestBody(body);
    const email = readEmail(input.email);
    await this.limits.check('reset', requestIp(request), 15, email, 3);
    const token = await this.auth.requestPasswordReset(email, verificationLocale(input.locale));
    return token ? { testResetPath: '/#' + new URLSearchParams({ reset: token }) } : {};
  }

  @Post('password-reset/confirm')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store, private')
  async confirmPasswordReset(@Body() body: unknown, @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: CookieResponse) {
    await this.limits.check('reset-confirm', requestIp(request), 20);
    const { token, password } = requestBody(body);
    if (!isToken(token)) throw new BadRequestException('Invalid or expired password reset link');
    const { user, token: session } = await this.auth.confirmPasswordReset(
      token, readPassword(password), readSessionCookie(request.headers.cookie), deviceLabel(request.headers['user-agent']),
    );
    response.setHeader('Set-Cookie', sessionCookie(session));
    return { user };
  }

  @Post('sessions')
  @Header('Cache-Control', 'no-store')
  async login(
    @Body() body: unknown,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: CookieResponse,
  ) {
    const input = requestBody(body);
    const email = readEmail(input.email);
    const password = readPassword(input.password);
    await this.limits.check('login', requestIp(request), 30, email, 8);
    const { user, token } = await this.auth.createSession(email, password, readSessionCookie(request.headers.cookie),
      deviceLabel(request.headers['user-agent']));
    response.setHeader('Set-Cookie', sessionCookie(token));
    return { user };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'no-store')
  me(@Req() request: AuthenticatedRequest) {
    return { user: { id: request.auth.userId, email: request.auth.email } };
  }

  @Delete('sessions/current')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  async logout(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<void> {
    await this.auth.revokeSession(request.auth.token);
    response.setHeader('Set-Cookie', sessionCookie(null));
  }
}
