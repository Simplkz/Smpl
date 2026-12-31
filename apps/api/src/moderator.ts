import { Client } from 'pg';
import { createToken, tokenHash } from './auth/auth-tokens';

async function main() {
  const [operation, email, ...extra] = process.argv.slice(2);
  const actions = { grant: 'role_grant', revoke: 'role_revoke', enroll: 'mfa_invite',
    'grant-auditor': 'auditor_grant', 'revoke-auditor': 'auditor_revoke' } as const;
  // TAP-192: the founder's panel. Kept in the founder's journal by a trigger (migration 127), not in the moderators' one.
  if ((operation === 'grant-founder' || operation === 'revoke-founder') && email && !extra.length) return founder(email, operation === 'grant-founder');
  if (!Object.hasOwn(actions, operation) || !email || extra.length) {
    throw new Error('Usage: npm run moderator -- grant|revoke|grant-auditor|revoke-auditor|grant-founder|revoke-founder|enroll email');
  }
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required');
  const client = new Client({ connectionString });
  await client.connect();
  const action = actions[operation as keyof typeof actions];
  let userId: string | null = null;
  let denied = false;
  const audit = (outcome: 'succeeded' | 'unchanged' | 'denied' | 'failed') =>
    client.query(`INSERT INTO moderator_audit (actor_db_role, action, target_id, outcome)
      VALUES (session_user, $1, $2, $3)`, [action, userId, outcome]);
  try {
    await client.query('BEGIN');
    const result = await client.query<{ id: string }>('SELECT id FROM users WHERE email = $1 FOR UPDATE', [email.trim().toLowerCase()]);
    if (!result.rowCount) {
      denied = true;
      throw new Error('An account with a confirmed email is required');
    }
    userId = result.rows[0].id;
    const values = [userId];
    const auditor = operation.endsWith('-auditor');
    const table = auditor ? 'platform_auditors' : 'platform_moderators';
    if (operation === 'grant' || operation === 'grant-auditor') {
      const change = await client.query(`INSERT INTO ${table} (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, values);
      if (!change.rowCount) await audit('unchanged');
    } else if (operation === 'revoke' || operation === 'revoke-auditor') {
      const change = await client.query(`DELETE FROM ${table} WHERE user_id = $1`, values);
      if (!change.rowCount) await audit('unchanged');
    } else {
      const token = createToken();
      const role = await client.query(
        'SELECT user_id FROM platform_moderators WHERE user_id = $1 UNION ALL SELECT user_id FROM platform_auditors WHERE user_id = $1',
        values,
      );
      if (!role.rowCount) {
        denied = true;
        throw new Error('Grant moderator or auditor access before issuing an enrollment code');
      }
      await client.query('DELETE FROM moderator_factors WHERE user_id = $1', values);
      await client.query('DELETE FROM sessions WHERE user_id = $1', values);
      await client.query(`INSERT INTO moderator_factors (user_id, enrollment_hash, enrollment_until)
        VALUES ($1, $2, now() + interval '30 minutes')`, [values[0], tokenHash(token)]);
      await audit('succeeded');
      await client.query('COMMIT');
      console.log(token);
      return;
    }
    await client.query('COMMIT');
    console.log(operation.startsWith('grant') ? 'Access granted' : 'Access revoked');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
      await audit(denied ? 'denied' : 'failed');
    } catch {
      console.error('Moderator audit write failed');
    }
    throw error;
  } finally {
    await client.end();
  }
}

async function founder(email: string, given: boolean) {
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required');
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const { rowCount } = await client.query('UPDATE platform_moderators m SET founder = $2 FROM users u WHERE u.id = m.user_id AND u.email = $1', [email.trim().toLowerCase(), given]);
    if (!rowCount) throw new Error('Grant moderator access first');
    console.log(given ? 'Access granted' : 'Access revoked');
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  const detail = error instanceof Error && !('code' in error) ? error.message : 'Database operation failed';
  console.error(detail);
  process.exitCode = 1;
});
