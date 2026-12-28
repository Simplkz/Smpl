import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Database } from '../database';

const windowSeconds = 15 * 60;

@Injectable()
export class AuthRateLimit {
  private readonly logger = new Logger(AuthRateLimit.name);
  private nextCleanup = 0;

  constructor(private readonly database: Database) {}

  async check(action: 'register' | 'verify' | 'login' | 'moderator-mfa' | 'reset' | 'reset-confirm' | 'pilot-lead' | 'passkey' | 'passkey-login' | 'security' | 'privacy' | 'code' | 'code_check' | 'invite-look' | 'guest-send', ip: string, maxIp: number, email?: string, maxEmail?: number) {
    const key = (kind: string, value: string) => createHash('sha256')
      .update(`${action}:${kind}:${value}`).digest('hex');
    const limits = new Map([[key('ip', ip), maxIp]]);
    if (email !== undefined && maxEmail !== undefined) {
      limits.set(key('email', email), maxEmail);
    }

    const result = await this.database.pool.query<{ identity_hash: string; attempts: number }>(
      `INSERT INTO auth_rate_limits (identity_hash, window_start, attempts)
       SELECT identity_hash, floor(extract(epoch FROM statement_timestamp()) / $2::integer)::bigint, 1
       FROM unnest($1::text[]) AS keys(identity_hash)
       ORDER BY identity_hash
       ON CONFLICT (identity_hash) DO UPDATE
       SET attempts = CASE WHEN auth_rate_limits.window_start = EXCLUDED.window_start
         THEN least(1000, auth_rate_limits.attempts + 1) ELSE 1 END,
         window_start = EXCLUDED.window_start
       RETURNING identity_hash, attempts`,
      [[...limits.keys()], windowSeconds],
    );
    if (Date.now() >= this.nextCleanup) {
      this.nextCleanup = Date.now() + windowSeconds * 1000;
      void this.cleanup();
    }
    if (result.rows.some(row => row.attempts > limits.get(row.identity_hash)!)) {
      throw new HttpException('Too many requests; retry shortly', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private async cleanup(): Promise<void> {
    try {
      await this.database.pool.query(
        `DELETE FROM auth_rate_limits WHERE identity_hash IN (
           SELECT identity_hash FROM auth_rate_limits
           WHERE window_start < floor(extract(epoch FROM statement_timestamp()) / $1::integer) - 96
           ORDER BY window_start LIMIT 1000 FOR UPDATE SKIP LOCKED
         )`, [windowSeconds],
      );
      await this.database.pool.query(
        `DELETE FROM email_verifications WHERE token_hash IN (
           SELECT token_hash FROM email_verifications WHERE expires_at <= now()
           ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED
         )`,
      );
      await this.database.pool.query(
        `DELETE FROM password_resets WHERE token_hash IN (
           SELECT token_hash FROM password_resets WHERE expires_at <= now()
           ORDER BY expires_at LIMIT 1000
         )`,
      );
      await this.database.pool.query('SELECT prune_security_events()');
      await this.database.pool.query('SELECT prune_personal_data()');
      await this.database.pool.query(
        `DELETE FROM passkey_challenges WHERE challenge_hash IN (
           SELECT challenge_hash FROM passkey_challenges WHERE expires_at <= now()
           ORDER BY expires_at LIMIT 1000
         )`,
      );
      await this.database.pool.query(
        `DELETE FROM sessions WHERE token_hash IN (
           SELECT token_hash FROM sessions WHERE expires_at <= now()
           ORDER BY expires_at LIMIT 1000
         )`,
      );
    } catch {
      this.logger.warn('Expired authentication data cleanup failed');
    }
  }
}
