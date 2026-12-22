// M2 (ADR-0003): passkeys as the preferred daily sign-in, the list of sessions and the security events of a user.
// Challenges: 32 random bytes, kept only as a hash, five minutes, one use (DELETE … RETURNING), bound to the session
// (registration) or to a short-lived HttpOnly cookie of the browser that asked (sign-in).
import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { Database } from '../database';
import { tokenHash } from './auth-tokens';
import { recordSecurityEvent, startSession } from './auth.service';
import type { AuthSession } from './auth.types';
import { fromBase64url, passkeyAlgorithms, relyingParty, verifyAssertion, verifyRegistration } from './webauthn';

export const passkeyCookieName = 'smpl_passkey';
const challengeSeconds = 300;
const maxPasskeys = 10;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const sha256 = (value: string) => createHash('sha256').update(value).digest();
const failed = () => new UnauthorizedException('Passkey sign-in failed');

function userHandle(userId: string) {
  return Buffer.from(userId.replace(/-/g, ''), 'hex');
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('A passkey answer is required');
  return value as Record<string, unknown>;
}

/** The challenge the browser signed, read from clientDataJSON before the full check (which compares it again). */
function signedChallenge(clientDataJSON: Buffer) {
  try {
    const challenge = JSON.parse(clientDataJSON.toString('utf8')).challenge;
    if (typeof challenge === 'string' && /^[A-Za-z0-9_-]{43}$/.test(challenge)) return challenge;
  } catch {
    // reported below
  }
  throw new BadRequestException('Passkey check failed: no challenge');
}

export function passkeyName(value: unknown): string {
  if (value === undefined || value === null || value === '') return 'Passkey';
  if (typeof value !== 'string') throw new BadRequestException('Passkey name must be text');
  const name = value.replace(/\s+/g, ' ').trim();
  if ([...name].length < 1 || [...name].length > 60 || /[\u0000-\u001f\u007f<>]/.test(name)) {
    throw new BadRequestException('Passkey name must have 1 to 60 characters');
  }
  return name;
}

export function readPasskeyCookie(header: string | undefined): string | null {
  const values = header?.split(';').map(value => value.trim()).filter(value => value.startsWith(`${passkeyCookieName}=`));
  if (!values || values.length !== 1) return null;
  const value = values[0].slice(passkeyCookieName.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

export function passkeyCookie(value: string | null) {
  const secure = process.env.NODE_ENV === 'production' || process.env.APP_ORIGIN?.startsWith('https://');
  return `${passkeyCookieName}=${value ?? ''}; HttpOnly; SameSite=Strict; Path=/v1/auth/passkey; Max-Age=${value ? challengeSeconds : 0}${secure ? '; Secure' : ''}`;
}

@Injectable()
export class PasskeyService {
  private readonly party = relyingParty();

  constructor(private readonly database: Database) {}

  private inContext<T>(userId: string, operation: (client: PoolClient) => Promise<T>) {
    return this.database.withCompanyContext(userId, '', operation);
  }

  private async newChallenge(purpose: 'register' | 'login', userId: string | null, browserSecret: string) {
    const challenge = randomBytes(32).toString('base64url');
    await this.database.pool.query(
      `INSERT INTO passkey_challenges (challenge_hash, purpose, user_id, browser_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
      [sha256(challenge), purpose, userId, sha256(browserSecret), challengeSeconds],
    );
    return challenge;
  }

  private async takeChallenge(challenge: string, purpose: 'register' | 'login', userId: string | null, browserSecret: string) {
    const { rowCount } = await this.database.pool.query(
      `DELETE FROM passkey_challenges
       WHERE challenge_hash = $1 AND purpose = $2 AND user_id IS NOT DISTINCT FROM $3 AND browser_hash = $4 AND expires_at > now()`,
      [sha256(challenge), purpose, userId, sha256(browserSecret)],
    );
    return rowCount === 1;
  }

  // ---------- registration (signed in) ----------
  async registrationOptions(auth: AuthSession) {
    const existing = await this.inContext(auth.userId, async client =>
      (await client.query<{ credential_id: Buffer; transports: string[] }>(
        'SELECT credential_id, transports FROM passkey_credentials WHERE user_id = $1', [auth.userId])).rows);
    if (existing.length >= maxPasskeys) throw new ConflictException(`At most ${maxPasskeys} passkeys`);
    const challenge = await this.newChallenge('register', auth.userId, auth.token);
    return {
      challenge,
      rp: { id: this.party.id, name: 'Proffer' },
      user: { id: userHandle(auth.userId).toString('base64url'), name: auth.email, displayName: auth.email },
      pubKeyCredParams: passkeyAlgorithms.map(alg => ({ type: 'public-key', alg })),
      timeout: challengeSeconds * 1000,
      attestation: 'none',
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      excludeCredentials: existing.map(row => ({ type: 'public-key', id: row.credential_id.toString('base64url'), transports: row.transports })),
    };
  }

  async register(auth: AuthSession, body: unknown, device: string | null) {
    const input = record(body);
    const response = record(input.response);
    if (input.type !== 'public-key') throw new BadRequestException('Passkey check failed: wrong type');
    const clientDataJSON = fromBase64url(response.clientDataJSON, 'clientDataJSON', 4096);
    const attestationObject = fromBase64url(response.attestationObject, 'attestationObject', 8192);
    const rawId = fromBase64url(input.rawId, 'rawId', 1023);
    const name = passkeyName(input.name);
    const transports = Array.isArray(response.transports)
      ? response.transports.filter((item): item is string => typeof item === 'string' && /^[a-z-]{1,16}$/.test(item)).slice(0, 6)
      : [];
    const challenge = signedChallenge(clientDataJSON);
    if (!(await this.takeChallenge(challenge, 'register', auth.userId, auth.token))) {
      throw new BadRequestException('Passkey check failed: the challenge is unknown, used or expired');
    }
    const passkey = verifyRegistration({ clientDataJSON, attestationObject, rawId }, challenge, this.party);
    return this.inContext(auth.userId, async client => {
      const { rows: [{ count }] } = await client.query<{ count: number }>(
        'SELECT count(*)::integer AS count FROM passkey_credentials WHERE user_id = $1', [auth.userId]);
      if (count >= maxPasskeys) throw new ConflictException(`At most ${maxPasskeys} passkeys`);
      const { rows: [created] } = await client.query<{ id: string; created_at: Date }>(
        `INSERT INTO passkey_credentials (user_id, credential_id, public_key, algorithm, sign_count, backed_up, transports, name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (credential_id) DO NOTHING
         RETURNING id, created_at`,
        [auth.userId, passkey.credentialId, passkey.publicKey, passkey.algorithm, passkey.signCount, passkey.backedUp, transports, name],
      );
      if (!created) throw new ConflictException('This passkey is already registered');
      await recordSecurityEvent(client, auth.userId, 'passkey_added', device);
      return { id: created.id, name, createdAt: created.created_at, lastUsedAt: null, backedUp: passkey.backedUp };
    });
  }

  list(auth: AuthSession) {
    return this.inContext(auth.userId, async client => (await client.query(
      `SELECT id, name, created_at AS "createdAt", last_used_at AS "lastUsedAt", backed_up AS "backedUp"
       FROM passkey_credentials WHERE user_id = $1 ORDER BY created_at`, [auth.userId])).rows);
  }

  remove(auth: AuthSession, id: string, device: string | null) {
    if (!uuidPattern.test(id)) throw new NotFoundException();
    return this.inContext(auth.userId, async client => {
      const { rowCount } = await client.query('DELETE FROM passkey_credentials WHERE id = $1 AND user_id = $2', [id, auth.userId]);
      if (!rowCount) throw new NotFoundException();
      await recordSecurityEvent(client, auth.userId, 'passkey_removed', device);
    });
  }

  // ---------- sign-in (public) ----------
  async loginOptions() {
    const browserSecret = randomBytes(32).toString('base64url');
    const challenge = await this.newChallenge('login', null, browserSecret);
    return {
      browserSecret,
      options: { challenge, rpId: this.party.id, timeout: challengeSeconds * 1000, userVerification: 'required', allowCredentials: [] },
    };
  }

  async login(body: unknown, browserSecret: string | null, oldToken: string | null, device: string | null) {
    const input = record(body);
    const response = record(input.response);
    if (input.type !== 'public-key' || !browserSecret) throw failed();
    const clientDataJSON = fromBase64url(response.clientDataJSON, 'clientDataJSON', 4096);
    const authenticatorData = fromBase64url(response.authenticatorData, 'authenticatorData', 4096);
    const signature = fromBase64url(response.signature, 'signature', 1024);
    const rawId = fromBase64url(input.rawId, 'rawId', 1023);
    const handle = response.userHandle === undefined || response.userHandle === null
      ? null : fromBase64url(response.userHandle, 'userHandle', 64);
    const challenge = signedChallenge(clientDataJSON);
    if (!(await this.takeChallenge(challenge, 'login', null, browserSecret))) throw failed();

    const { rows: [stored] } = await this.database.pool.query<{
      id: string; user_id: string; public_key: Buffer; algorithm: number; sign_count: string;
    }>('SELECT id, user_id, public_key, algorithm, sign_count FROM passkey_for_login($1)', [rawId]);
    if (!stored) throw failed();
    if (handle && !handle.equals(userHandle(stored.user_id))) throw failed();

    let result: ReturnType<typeof verifyAssertion>;
    try {
      result = verifyAssertion({ clientDataJSON, authenticatorData, signature }, challenge, this.party,
        { publicKey: stored.public_key, algorithm: stored.algorithm, signCount: Number(stored.sign_count) });
    } catch {
      throw failed();
    }

    return this.inContext(stored.user_id, async client => {
      if (result.cloned) {
        // A counter that did not grow: possibly a copied authenticator. Refuse and tell the owner.
        await recordSecurityEvent(client, stored.user_id, 'passkey_clone_suspected', device);
        return null;
      }
      const updated = await client.query(
        `UPDATE passkey_credentials SET sign_count = $3, backed_up = $4, last_used_at = now()
         WHERE id = $1 AND user_id = $2 AND sign_count = $5`,
        [stored.id, stored.user_id, result.signCount, result.backedUp, stored.sign_count],
      );
      if (!updated.rowCount) throw failed(); // removed or used in parallel meanwhile
      const { rows: [user] } = await client.query<{ id: string; email: string }>('SELECT id, email FROM users WHERE id = $1', [stored.user_id]);
      if (oldToken) await client.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(oldToken)]);
      const token = await startSession(client, stored.user_id, 'passkey', device);
      await recordSecurityEvent(client, stored.user_id, 'login_passkey', device);
      return { token, user };
    }).then(signed => {
      if (!signed) throw failed();
      return signed;
    });
  }

  // ---------- sessions and events (signed in) ----------
  async sessions(auth: AuthSession) {
    const { rows } = await this.database.pool.query(
      `SELECT id, method, device, created_at AS "createdAt", last_seen_at AS "lastSeenAt", (token_hash = $2) AS current
       FROM sessions WHERE user_id = $1 AND expires_at > now() ORDER BY (token_hash = $2) DESC, last_seen_at DESC LIMIT 50`,
      [auth.userId, tokenHash(auth.token)],
    );
    return rows;
  }

  revoke(auth: AuthSession, id: string, device: string | null) {
    if (!uuidPattern.test(id)) throw new NotFoundException();
    if (id === auth.sessionId) throw new BadRequestException('Use sign-out for the current session');
    return this.inContext(auth.userId, async client => {
      const { rowCount } = await client.query('DELETE FROM sessions WHERE id = $1 AND user_id = $2', [id, auth.userId]);
      if (!rowCount) throw new NotFoundException();
      await recordSecurityEvent(client, auth.userId, 'session_revoked', device);
    });
  }

  revokeOthers(auth: AuthSession, device: string | null) {
    return this.inContext(auth.userId, async client => {
      const { rowCount } = await client.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2',
        [auth.userId, tokenHash(auth.token)]);
      if (rowCount) await recordSecurityEvent(client, auth.userId, 'other_sessions_revoked', device);
      return { revoked: rowCount ?? 0 };
    });
  }

  events(auth: AuthSession) {
    return this.inContext(auth.userId, async client => (await client.query(
      `SELECT kind, device, created_at AS "createdAt" FROM security_events
       WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 50`, [auth.userId])).rows);
  }
}
