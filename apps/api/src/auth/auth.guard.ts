import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { readSessionCookie } from './auth-tokens';
import type { AuthRequest } from './auth.types';

export type { AuthenticatedRequest } from './auth.types';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const token = readSessionCookie(request.headers.cookie);
    const session = token ? await this.auth.getSession(token) : null;
    if (!session) {
      throw new UnauthorizedException();
    }
    request.auth = session;
    return true;
  }
}
