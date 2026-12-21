import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { readSessionCookie, sessionCookie } from './auth-tokens';
import { AuthRateLimit } from './auth-rate-limit';
import type { AuthenticatedRequest, AuthRequest } from './auth.types';
import { deviceLabel } from './device';
import { requireRecentSignIn } from './recent-sign-in';
import { PasskeyService, passkeyCookie, readPasskeyCookie } from './passkey.service';

interface CookieResponse {
  setHeader(name: string, value: string | string[]): void;
}

const ip = (request: AuthRequest) => request.ip ?? request.socket?.remoteAddress ?? 'unknown';
const device = (request: AuthRequest) => deviceLabel(request.headers['user-agent']);

@Controller('v1/auth')
export class PasskeyController {
  constructor(private readonly passkeys: PasskeyService, private readonly limits: AuthRateLimit) {}

  @Post('passkeys/options')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async registrationOptions(@Req() request: AuthenticatedRequest) {
    requireRecentSignIn(request.auth);
    await this.limits.check('passkey', ip(request), 120, request.auth.email, 40);
    return this.passkeys.registrationOptions(request.auth);
  }

  @Post('passkeys')
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'no-store')
  async register(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    requireRecentSignIn(request.auth);
    await this.limits.check('passkey', ip(request), 120, request.auth.email, 40);
    return this.passkeys.register(request.auth, body, device(request));
  }

  @Get('passkeys')
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'no-store, private')
  async list(@Req() request: AuthenticatedRequest) {
    return { passkeys: await this.passkeys.list(request.auth) };
  }

  @Delete('passkeys/:id')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  async remove(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    requireRecentSignIn(request.auth);
    await this.limits.check('security', ip(request), 60, request.auth.email, 30);
    await this.passkeys.remove(request.auth, id, device(request));
  }

  @Post('passkey/options')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async loginOptions(@Req() request: AuthRequest, @Res({ passthrough: true }) response: CookieResponse) {
    await this.limits.check('passkey-login', ip(request), 120);
    const { browserSecret, options } = await this.passkeys.loginOptions();
    response.setHeader('Set-Cookie', passkeyCookie(browserSecret));
    return options;
  }

  @Post('passkey/session')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async login(@Body() body: unknown, @Req() request: AuthRequest, @Res({ passthrough: true }) response: CookieResponse) {
    await this.limits.check('passkey-login', ip(request), 60);
    const cookie = request.headers.cookie;
    const { token, user } = await this.passkeys.login(body, readPasskeyCookie(cookie), readSessionCookie(cookie), device(request));
    response.setHeader('Set-Cookie', [sessionCookie(token), passkeyCookie(null)]);
    return { user };
  }

  @Get('sessions')
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'no-store, private')
  async sessions(@Req() request: AuthenticatedRequest) {
    return { sessions: await this.passkeys.sessions(request.auth) };
  }

  @Post('sessions/:id/revoke')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header('Cache-Control', 'no-store')
  async revoke(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    await this.limits.check('security', ip(request), 60, request.auth.email, 30);
    await this.passkeys.revoke(request.auth, id, device(request));
  }

  @Post('sessions/revoke-others')
  @UseGuards(AuthGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async revokeOthers(@Req() request: AuthenticatedRequest) {
    await this.limits.check('security', ip(request), 60, request.auth.email, 30);
    return this.passkeys.revokeOthers(request.auth, device(request));
  }

  @Get('security-events')
  @UseGuards(AuthGuard)
  @Header('Cache-Control', 'no-store, private')
  async events(@Req() request: AuthenticatedRequest) {
    return { events: await this.passkeys.events(request.auth) };
  }
}
