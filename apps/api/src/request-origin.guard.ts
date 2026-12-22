import {
  BadRequestException, CanActivate, ExecutionContext, ForbiddenException, Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

export const RequestContentType = Reflector.createDecorator<string | string[]>();

interface IncomingRequest {
  method: string;
  headers: Record<string, string | string[] | undefined>;
}

@Injectable()
export class RequestOriginGuard implements CanActivate {
  private readonly origin: string;

  constructor(private readonly reflector: Reflector) {
    const isProduction = process.env.NODE_ENV === 'production';
    const configured = process.env.APP_ORIGIN ?? (isProduction ? '' : 'http://127.0.0.1:3001');
    const url = URL.canParse(configured) ? new URL(configured) : undefined;
    if (!url || url.origin !== configured ||
        !(url.protocol === 'https:' || (!isProduction && url.protocol === 'http:'))) {
      throw new Error('APP_ORIGIN must be a canonical origin and use HTTPS in production');
    }
    this.origin = url.origin;
  }

  canActivate(context: ExecutionContext) {
    const { method, headers } = context.switchToHttp().getRequest<IncomingRequest>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      return true;
    }

    const origin = headers.origin;
    const fetchSite = headers['sec-fetch-site'];
    if ((origin !== undefined && origin !== this.origin) ||
        (origin === undefined && fetchSite !== undefined && fetchSite !== 'same-origin')) {
      throw new ForbiddenException('Request origin is not allowed');
    }

    const contentType = headers['content-type'];
    const expected = [this.reflector.get(RequestContentType, context.getHandler()) ?? 'application/json'].flat();
    if (['POST', 'PUT', 'PATCH'].includes(method) &&
        (typeof contentType !== 'string' ||
          !expected.includes(contentType.split(';', 1)[0].trim().toLowerCase()))) {
      throw new BadRequestException('Content-Type must be ' + expected.join(' or '));
    }
    return true;
  }
}
