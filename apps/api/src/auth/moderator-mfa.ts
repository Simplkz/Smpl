import {
  ConflictException, ForbiddenException, Injectable, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { Database } from '../database';
import { createToken, isToken, tokenHash } from './auth-tokens';
import type { AuthSession } from './auth.types';
import { recordModeratorAudit } from './moderator-audit';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
interface Factor {
  secret: Buffer | null;
  enrollment_hash: Buffer | null;
  setup_session_hash: Buffer | null;
  setup_source: 'enrollment' | 'recovery' | null;
  enrollment_open: boolean;
  last_step: string | null;
}

function encryptionKey() {
  const key = process.env.MODERATOR_MFA_KEY;
  if (!key || !/^[0-9a-f]{64}$/i.test(key)) {
    throw new ServiceUnavailableException('Двухфакторная аутентификация временно недоступна.');
  }
  return Buffer.from(key, 'hex');
}

function seal(secret: Buffer, userId: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce);
  cipher.setAAD(Buffer.from(userId));
  const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}

function unseal(data: Buffer, userId: string) {
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), data.subarray(0, 12));
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
}

function base32(secret: Buffer) {
  let value = 0;
  let bits = 0;
  let result = '';
  for (const byte of secret) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}

function matchingStep(secret: Buffer, code: string, previous: number) {
  const current = Math.floor(Date.now() / 30_000);
  const supplied = Buffer.from(code);
  for (const step of [current - 1, current, current + 1]) {
    if (step <= previous) continue;
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const hash = createHmac('sha1', secret).update(counter).digest();
    const offset = hash[hash.length - 1] & 15;
    const number = (hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
    if (timingSafeEqual(supplied, Buffer.from(String(number).padStart(6, '0')))) return step;
  }
  throw new UnauthorizedException('Код недействителен или уже использован.');
}

export async function setPrivilegedSession(client: PoolClient, token: string) {
  await client.query("SELECT set_config('smpl.moderator_session', $1, true)", [tokenHash(token).toString('hex')]);
}

export async function moderatorSessionActive(client: PoolClient, token: string) {
  await setPrivilegedSession(client, token);
  const { rows: [{ verified }] } = await client.query<{ verified: boolean }>('SELECT public.moderator_mfa_active() AS verified');
  return verified;
}

async function privilegedRoles(client: PoolClient) {
  const { rows: [roles] } = await client.query<{ moderator: boolean; auditor: boolean; founder: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM platform_moderators) AS moderator,
            EXISTS (SELECT 1 FROM platform_moderators WHERE founder) AS founder,
            EXISTS (SELECT 1 FROM platform_auditors) AS auditor`,
  );
  return roles;
}

@Injectable()
export class ModeratorMfa {
  constructor(private readonly database: Database) {}

  status(auth: AuthSession) {
    return this.database.withCompanyContext(auth.userId, '', async (client) => {
      const { moderator, auditor, founder } = await privilegedRoles(client);
      if (!moderator && !auditor) return { canModerate: false };
      await setPrivilegedSession(client, auth.token);
      const { rows: [{ verified }] } = await client.query<{ verified: boolean }>('SELECT public.privileged_mfa_active() AS verified');
      const access = { canModerate: moderator && verified, ...(auditor ? { canAudit: verified } : {}), ...(founder ? { founder: verified } : {}) };
      if (verified) return { ...access, mfa: 'verified' };
      const { rows: [factor] } = await client.query<Factor>(
        `SELECT last_step, setup_session_hash, enrollment_hash, enrollment_until > now() AS enrollment_open
         FROM moderator_factors WHERE user_id = $1`, [auth.userId],
      );
      const mfa = factor?.last_step != null ? 'verify'
        : factor?.enrollment_open && factor.setup_session_hash?.equals(tokenHash(auth.token)) ? 'confirm' : 'setup';
      return { ...access, mfa };
    });
  }

  setup(auth: AuthSession, code: unknown) {
    return this.database.withCompanyContext(auth.userId, '', async (client) => {
      const factor = await this.lockFactor(client, auth);
      const session = tokenHash(auth.token);
      if (factor.enrollment_open && factor.setup_session_hash?.equals(session) && factor.secret) {
        await recordModeratorAudit(client, 'mfa_setup', 'unchanged', auth.userId);
        return { secret: base32(unseal(factor.secret, auth.userId)) };
      }
      if (!isToken(code)) throw new UnauthorizedException('Недействительный код подключения или восстановления.');
      const hash = tokenHash(code);
      if (factor.last_step !== null) {
        const consumed = await client.query('DELETE FROM moderator_recovery_codes WHERE user_id = $1 AND code_hash = $2',
          [auth.userId, hash]);
        if (!consumed.rowCount) throw new UnauthorizedException('Недействительный код подключения или восстановления.');
        await client.query('DELETE FROM moderator_recovery_codes WHERE user_id = $1', [auth.userId]);
        await client.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [auth.userId, session]);
        await client.query('DELETE FROM moderator_sessions WHERE user_id = $1', [auth.userId]);
      } else if (!factor.enrollment_open || !factor.enrollment_hash || !timingSafeEqual(hash, factor.enrollment_hash)) {
        throw new UnauthorizedException('Недействительный код подключения или восстановления.');
      }

      const secret = randomBytes(20);
      const source = factor.last_step === null ? 'enrollment' : 'recovery';
      await client.query(
        `UPDATE moderator_factors SET secret = $2, enrollment_hash = NULL, last_step = NULL,
           enrollment_until = now() + interval '30 minutes', setup_session_hash = $3, setup_source = $4 WHERE user_id = $1`,
        [auth.userId, seal(secret, auth.userId), session, source],
      );
      await recordModeratorAudit(client, source === 'enrollment' ? 'mfa_enrollment_started' : 'mfa_recovery_started',
        'succeeded', auth.userId);
      return { secret: base32(secret) };
    });
  }

  verify(auth: AuthSession, code: string) {
    return this.database.withCompanyContext(auth.userId, '', async (client) => {
      const factor = await this.lockFactor(client, auth);
      const initial = factor.last_step === null;
      if (!factor.secret || (initial &&
          (!factor.enrollment_open || !factor.setup_session_hash?.equals(tokenHash(auth.token))))) {
        throw new ConflictException('Сначала подключите приложение-аутентификатор.');
      }
      const step = matchingStep(unseal(factor.secret, auth.userId), code, initial ? -1 : Number(factor.last_step));
      const token = createToken();
      const hash = tokenHash(token);
      const rotated = await client.query(
        `WITH old_session AS (
           DELETE FROM sessions WHERE token_hash = $1 AND user_id = $2 AND expires_at > now()
           RETURNING expires_at, created_at, method, device
         )
         INSERT INTO sessions (token_hash, user_id, expires_at, created_at, method, device)
         SELECT $3, $2, expires_at, created_at, method, device FROM old_session`,
        [tokenHash(auth.token), auth.userId, hash],
      );
      if (!rotated.rowCount) throw new UnauthorizedException();
      await client.query('UPDATE moderator_factors SET last_step = $2, setup_session_hash = NULL, setup_source = NULL WHERE user_id = $1',
        [auth.userId, step]);
      await client.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [hash, auth.userId]);
      const recoveryCodes = initial ? Array.from({ length: 8 }, createToken) : undefined;
      if (recoveryCodes) {
        await client.query(
          'INSERT INTO moderator_recovery_codes (user_id, code_hash) SELECT $1, unnest($2::bytea[])',
          [auth.userId, recoveryCodes.map(tokenHash)],
        );
      }
      const completion = initial && factor.setup_source === 'enrollment' ? 'mfa_enrollment_completed'
        : initial && factor.setup_source === 'recovery' ? 'mfa_recovery_completed' : 'mfa_verify';
      await recordModeratorAudit(client, completion, 'succeeded', auth.userId);
      return { token, recoveryCodes };
    });
  }

  private async lockFactor(client: PoolClient, auth: AuthSession) {
    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [auth.userId]);
    const { moderator, auditor } = await privilegedRoles(client);
    if (!moderator && !auditor) throw new ForbiddenException('Privileged access is required');
    const { rows: [factor] } = await client.query<Factor>(
      `SELECT secret, enrollment_hash, setup_session_hash, setup_source, last_step, enrollment_until > now() AS enrollment_open
       FROM moderator_factors WHERE user_id = $1 FOR UPDATE`, [auth.userId],
    );
    if (!factor) throw new ConflictException('Запросите код подключения у администратора.');
    const active = await client.query('SELECT 1 FROM sessions WHERE token_hash = $1 AND user_id = $2 AND expires_at > now()',
      [tokenHash(auth.token), auth.userId]);
    if (!active.rowCount) throw new UnauthorizedException();
    return factor;
  }
}
