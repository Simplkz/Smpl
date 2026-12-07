import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';

async function migrate() {
  if (!process.env.MIGRATION_DATABASE_URL) {
    throw new Error('MIGRATION_DATABASE_URL is required');
  }

  const directory = join(__dirname, '../migrations');
  const files = (await readdir(directory)).filter(
    (file) => /^\d{3}_[a-z0-9_]+\.sql$/.test(file),
  ).sort();
  if (files.length === 0) {
    throw new Error('No SQL migrations found');
  }

  const client = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await client.connect();

  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', ['482059945677760001']);
    await client.query(`
      CREATE TABLE IF NOT EXISTS smpl_schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await client.query('GRANT SELECT ON TABLE smpl_schema_migrations TO smpl_app');
    const applied = await client.query<{ version: string }>(
      'SELECT version FROM smpl_schema_migrations',
    );
    const versions = new Set(applied.rows.map(({ version }) => version));

    for (const file of files) {
      if (versions.has(file)) {
        continue;
      }
      await client.query(await readFile(join(directory, file), 'utf8'));
      await client.query('INSERT INTO smpl_schema_migrations (version) VALUES ($1)', [file]);
      console.log(`Applied ${file}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

migrate().catch((error: unknown) => {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : 'unknown';
  console.error('Migration failed', code);
  process.exitCode = 1;
});
