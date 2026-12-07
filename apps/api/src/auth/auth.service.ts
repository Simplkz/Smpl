import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Database } from '../database';
import { createToken, sessionLifetimeSeconds, tokenHash } from './auth-tokens';
import type { AuthSession, AuthUser } from './auth.types';
import { PasswordHasher } from './password-hasher';
import { VerificationMail, verificationLocale } from './verification-mail';

@Injectable()
export class AuthService {
  constructor(
    private readonly database: Database,
    private readonly passwords: PasswordHasher,
    private readonly mail: VerificationMail,
  ) {}

  async register(email: string, locale: ReturnType<typeof verificationLocale>): Promise<void> {
    this.mail.requireTransport();
    const token = createToken();
    const result = await this.database.pool.query(
      `INSERT INTO email_verifications (token_hash, email, expires_at)
       SELECT $1, $2, now() + interval '30 minutes'
       WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = $2)`,
      [tokenHash(token), email],
    );
    if (result.rowCount === 1) {
      await this.mail.deliver(email, token, locale);
    }
  }

  async verify(token: string, password: string): Promise<void> {
    const hash = tokenHash(token);
    const active = await this.database.pool.query(
      `SELECT 1 FROM email_verifications
       WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > now()`,
      [hash],
    );
    if (active.rowCount !== 1) {
      throw new BadRequestException('Invalid or expired verification link');
    }

    const passwordHash = await this.passwords.hash(password);
    const result = await this.database.pool.query(
      `WITH invitation AS (
         UPDATE email_verifications SET consumed_at = now()
         WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > now()
         RETURNING email
       )
       INSERT INTO users (email, password_hash)
       SELECT email, $2 FROM invitation
       ON CONFLICT (email) DO NOTHING`,
      [hash, passwordHash],
    );
    if (result.rowCount !== 1) {
      throw new BadRequestException('Invalid or expired verification link');
    }
  }

  async createSession(email: string, password: string, oldToken: string | null) {
    const { rows: [account] } = await this.database.pool.query<AuthUser & { password_hash: string }>(
      'SELECT id, email, password_hash FROM users WHERE email = $1',
      [email],
    );
    const verified = await this.passwords.verify(password, account?.password_hash);
    if (!account || !verified) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const token = createToken();
    await this.database.pool.query(
      `WITH old_session AS (DELETE FROM sessions WHERE token_hash = $4)
       INSERT INTO sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, now() + make_interval(secs => $3))`,
      [tokenHash(token), account.id, sessionLifetimeSeconds, oldToken ? tokenHash(oldToken) : null],
    );
    return { token, user: { id: account.id, email: account.email } };
  }

  async getSession(token: string): Promise<AuthSession | null> {
    const { rows: [account] } = await this.database.pool.query<AuthUser>(
      `SELECT users.id, users.email
       FROM sessions JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = $1 AND sessions.expires_at > now()`,
      [tokenHash(token)],
    );
    return account ? { userId: account.id, email: account.email, token } : null;
  }

  async revokeSession(token: string): Promise<void> {
    await this.database.pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]);
  }
}
