import { Client } from 'pg';

async function main() {
  const [operation, email, ...extra] = process.argv.slice(2);
  if ((operation !== 'grant' && operation !== 'revoke') || !email || extra.length) {
    throw new Error('Usage: npm run moderator -- grant|revoke email');
  }
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required');
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const result = await client.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email.trim().toLowerCase()]);
    if (!result.rowCount) throw new Error('An account with a confirmed email is required');
    const values = [result.rows[0].id];
    if (operation === 'grant') {
      await client.query('INSERT INTO platform_moderators (user_id) VALUES ($1) ON CONFLICT DO NOTHING', values);
    } else {
      await client.query('DELETE FROM platform_moderators WHERE user_id = $1', values);
    }
    console.log(operation === 'grant' ? 'Moderator access granted' : 'Moderator access revoked');
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  const detail = error instanceof Error && !('code' in error) ? error.message : 'Database operation failed';
  console.error(detail);
  process.exitCode = 1;
});
