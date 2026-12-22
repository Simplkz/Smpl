import { CanActivate, ExecutionContext, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { Database } from '../database';

// PROD-HOLD: in production nothing that takes in data works until the owner has published an approved release with real
// operator details and named it in PRODUCTION_LEGAL_APPROVAL. It is never lifted by itself.
// Signing in and out, withdrawing a consent, deleting an account and privacy requests always work.
const alwaysOpen = [
  /^\/v1\/auth\/sessions(\/|$)/, /^\/v1\/auth\/password-reset(\/|$)/, /^\/v1\/auth\/moderator-factor\//, /^\/v1\/auth\/passkey\/(options|session)$/,
  /^\/v1\/auth\/consents\/[^/]+\/withdraw$/, /^\/v1\/auth\/account\/delete$/, /^\/v1\/privacy\/requests$/, /^\/v1\/moderation\/privacy(\/|$)/,
  /^\/v1\/public\/privacy-requests$/,
];

export interface LegalStatus { strict: boolean; version?: string; sample?: boolean; effectiveAt?: string; config?: Record<string, unknown> }

@Injectable()
export class LegalGate implements CanActivate {
  private readonly logger = new Logger('LegalGate');
  private cached?: { until: number; reasons: string[] };

  constructor(private readonly database: Database) {}

  async status(): Promise<LegalStatus> {
    return (await this.database.pool.query('SELECT public.legal_status() AS status')).rows[0].status;
  }

  /** What keeps production closed. Empty in development and after the owner's approval. */
  async holdReasons(): Promise<string[]> {
    if (process.env.NODE_ENV !== 'production') return [];
    if (this.cached && this.cached.until > Date.now()) return this.cached.reasons;
    const reasons: string[] = [];
    try {
      const status = await this.status();
      if (!status.version) reasons.push('no legal release is published');
      else {
        if (status.sample) reasons.push('the legal release has synthetic operator details');
        if (!status.strict) reasons.push('the legal release is not in effect yet');
        if (process.env.PRODUCTION_LEGAL_APPROVAL !== status.version) reasons.push('PRODUCTION_LEGAL_APPROVAL does not name the current release');
      }
    } catch {
      reasons.push('the legal release could not be read');
    }
    if (!process.env.AUTH_SMTP_URL) reasons.push('AUTH_SMTP_URL is not set');
    // No SMS provider is contracted, so there is no production adapter yet (docs/legal/PROD_HOLD.md).
    reasons.push('no SMS provider in Kazakhstan is connected');
    if (reasons.join() !== this.cached?.reasons.join()) this.logger.warn(`PROD-HOLD: ${reasons.join('; ')}`);
    this.cached = { until: Date.now() + 10_000, reasons };
    return reasons;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (process.env.NODE_ENV !== 'production') return true;
    const request = context.switchToHttp().getRequest<{ method: string; path: string }>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || !request.path.startsWith('/v1/') || alwaysOpen.some((path) => path.test(request.path))) return true;
    if (!(await this.holdReasons()).length) return true;
    throw new ServiceUnavailableException({ message: 'PROD_HOLD', statusCode: 503 });
  }
}
