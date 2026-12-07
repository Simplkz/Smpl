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

interface CookieResponse {
  setHeader(name: string, value: string): void;
}

function requestIp(request: AuthRequest): string {
  return request.ip ?? request.socket?.remoteAddress ?? 'unknown';
}

@Controller('v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly limits: AuthRateLimit) {}

  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  @Header('Cache-Control', 'no-store')
  async register(@Body() body: unknown, @Req() request: AuthRequest): Promise<void> {
    const input = requestBody(body);
    const email = readEmail(input.email);
    await this.limits.check('register', requestIp(request), 15, email, 3);
    await this.auth.register(email, verificationLocale(input.locale));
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
    const { user, token } = await this.auth.createSession(email, password, readSessionCookie(request.headers.cookie));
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
