import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Database } from '../database';
import { databaseError } from '../database-error';
import { createToken, sessionLifetimeSeconds, tokenHash } from './auth-tokens';
import type { AuthSession, AuthUser, SessionMethod } from './auth.types';
import { PasswordHasher } from './password-hasher';
import { VerificationMail, verificationLocale } from './verification-mail';

export type SecurityEventKind = 'login_password' | 'login_passkey' | 'passkey_added' | 'passkey_removed'
  | 'passkey_clone_suspected' | 'session_revoked' | 'other_sessions_revoked' | 'password_reset';

/** Opens a session inside a transaction whose smpl.user_id is the user; returns the secret token. */
export async function startSession(client: PoolClient, userId: string, method: SessionMethod, device: string | null) {
  const token = createToken();
  await client.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, method, device)
     VALUES ($1, $2, now() + make_interval(secs => $3), $4, $5)`,
    [tokenHash(token), userId, sessionLifetimeSeconds, method, device],
  );
  return token;
}

/** Writes a security event; the transaction's smpl.user_id must be the user (row-level security). */
export async function recordSecurityEvent(client: PoolClient, userId: string, kind: SecurityEventKind, device: string | null) {
  await client.query('INSERT INTO security_events (user_id, kind, device) VALUES ($1, $2, $3)', [userId, kind, device]);
}

@Injectable()
export class AuthService {
  constructor(
    private readonly database: Database,
    private readonly passwords: PasswordHasher,
    private readonly mail: VerificationMail,
  ) {}

  /**
   * Starts a sign-up. With a password (the standard form) the account is created when the emailed
   * link is opened; without one the password is chosen after opening the link (earlier flow).
   * Returns the verification token only in the local test mail mode, where no email leaves the
   * server, so the interface can show the link instead of an inbox.
   */
  async register(email: string, locale: ReturnType<typeof verificationLocale>, password?: string, consents?: unknown, fullName?: unknown): Promise<string | null> {
    this.mail.requireTransport();
    const agreed = await this.signupConsents(consents, locale, fullName);
    const token = createToken();
    const passwordHash = password === undefined ? null : await this.passwords.hash(password);
    const result = await this.database.pool.query(
      `INSERT INTO email_verifications (token_hash, email, expires_at, password_hash, consents, full_name)
       SELECT $1, $2, now() + interval '30 minutes', $3, $4::jsonb, $5
       WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = $2)`,
      [tokenHash(token), email, passwordHash, agreed.consents === null ? null : JSON.stringify(agreed.consents), agreed.fullName],
    );
    if (result.rowCount !== 1) {
      return null;
    }
    await this.mail.deliver(email, token, locale, passwordHash !== null);
    return this.mail.testLinks && passwordHash !== null ? token : null;
  }

  /**
   * TAP-051: while a legal release is current, a sign-up needs the person's full name and the exact versions of the
   * rules and the consent. Checked before anything else, so the answer does not depend on whether the email is known.
   * The database records the proofs when the account is created (migration 073).
   */
  private async signupConsents(given: unknown, locale: string, fullName: unknown): Promise<{ fullName: string | null; consents: unknown }> {
    try {
      const { rows: [{ agreed }] } = await this.database.pool.query(
        'SELECT public.legal_signup($1::jsonb, $2, $3) AS agreed', [JSON.stringify(given ?? null), locale, typeof fullName === 'string' ? fullName : null]);
      return agreed;
    } catch (error) {
      return databaseError(error);
    }
  }

  /** Opens the emailed link of a standard sign-up: creates the account and signs it in. */
  async confirm(token: string, device: string | null = null) {
    const { rows: [account] } = await this.database.pool.query<AuthUser>(
      `WITH invitation AS (
         UPDATE email_verifications SET consumed_at = now()
         WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > now() AND password_hash IS NOT NULL
         RETURNING email, password_hash
       )
       INSERT INTO users (email, password_hash)
       SELECT email, password_hash FROM invitation
       ON CONFLICT (email) DO NOTHING
       RETURNING id, email`,
      [tokenHash(token)],
    );
    if (!account) {
      throw new BadRequestException('Invalid or expired verification link');
    }
    const session = await this.database.withCompanyContext(account.id, '', client =>
      startSession(client, account.id, 'email_link', device));
    return { token: session, user: { id: account.id, email: account.email } };
  }

  async verify(token: string, password: string): Promise<void> {
    const hash = tokenHash(token);
    const active = await this.database.pool.query(
      `SELECT 1 FROM email_verifications
       WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > now() AND password_hash IS NULL`,
      [hash],
    );
    if (active.rowCount !== 1) {
      throw new BadRequestException('Invalid or expired verification link');
    }

    const passwordHash = await this.passwords.hash(password);
    const result = await this.database.pool.query(
      `WITH invitation AS (
         UPDATE email_verifications SET consumed_at = now()
         WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > now() AND password_hash IS NULL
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

  async requestPasswordReset(email: string, locale: ReturnType<typeof verificationLocale>): Promise<string | null> {
    const token = createToken();
    const result = await this.database.pool.query(
      'INSERT INTO password_resets (token_hash, user_id) SELECT $1, id FROM users WHERE email = $2',
      [tokenHash(token), email],
    );
    if (!result.rowCount) return null;
    const delivery = this.mail.deliverReset(email, token, locale);
    return this.mail.testLinks && await delivery ? token : null;
  }

  async confirmPasswordReset(token: string, password: string, currentToken: string | null, device: string | null = null) {
    const invalid = () => new BadRequestException('Invalid or expired password reset link');
    const hash = tokenHash(token);
    const { rows: [candidate] } = await this.database.pool.query<{ user_id: string }>(
      'SELECT user_id FROM password_resets WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > now()', [hash],
    );
    if (!candidate) throw invalid();
    const passwordHash = await this.passwords.hash(password);
    return this.database.withCompanyContext(candidate.user_id, '', async (client) => {
      const { rows: [account] } = await client.query<AuthUser>('SELECT id, email FROM users WHERE id = $1 FOR UPDATE',
        [candidate.user_id]);
      if (!account) throw invalid();
      if (currentToken) {
        const { rows: [current] } = await client.query<{ user_id: string }>(
          'SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > clock_timestamp()', [tokenHash(currentToken)],
        );
        if (current && current.user_id !== account.id) throw invalid();
      }
      const claimed = await client.query(
        `UPDATE password_resets SET consumed_at = clock_timestamp() WHERE token_hash = $1 AND user_id = $2
         AND consumed_at IS NULL AND expires_at > clock_timestamp()`, [hash, account.id],
      );
      if (!claimed.rowCount) throw invalid();
      await client.query('UPDATE password_resets SET consumed_at = clock_timestamp() WHERE user_id = $1 AND consumed_at IS NULL', [account.id]);
      await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [account.id, passwordHash]);
      await client.query('DELETE FROM sessions WHERE user_id = $1', [account.id]);
      const session = await startSession(client, account.id, 'password_reset', device);
      await recordSecurityEvent(client, account.id, 'password_reset', device);
      return { token: session, user: account };
    });
  }

  async createSession(email: string, password: string, oldToken: string | null, device: string | null = null) {
    const { rows: [account] } = await this.database.pool.query<AuthUser & { password_hash: string }>(
      'SELECT id, email, password_hash FROM users WHERE email = $1',
      [email],
    );
    const verified = await this.passwords.verify(password, account?.password_hash);
    if (!account || !verified) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const token = await this.database.withCompanyContext(account.id, '', async (client) => {
      const current = await client.query('SELECT 1 FROM users WHERE id = $1 AND password_hash = $2 FOR UPDATE',
        [account.id, account.password_hash]);
      if (!current.rowCount) throw new UnauthorizedException('Invalid email or password');
      if (oldToken) await client.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(oldToken)]);
      const session = await startSession(client, account.id, 'password', device);
      await recordSecurityEvent(client, account.id, 'login_password', device);
      return session;
    });
    return { token, user: { id: account.id, email: account.email } };
  }

  async getSession(token: string): Promise<AuthSession | null> {
    // The last activity is written at most every five minutes, so that reading pages does not write on every request.
    const { rows: [account] } = await this.database.pool.query<AuthUser & { session_id: string; signed_in_at: Date }>(
      `WITH touched AS (
         UPDATE sessions SET last_seen_at = now()
         WHERE token_hash = $1 AND expires_at > now() AND last_seen_at < now() - interval '5 minutes'
       )
       SELECT users.id, users.email, sessions.id AS session_id, sessions.created_at AS signed_in_at
       FROM sessions JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = $1 AND sessions.expires_at > now()`,
      [tokenHash(token)],
    );
    return account ? { userId: account.id, email: account.email, token, sessionId: account.session_id, signedInAt: account.signed_in_at } : null;
  }

  async revokeSession(token: string): Promise<void> {
    await this.database.pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]);
  }
}
