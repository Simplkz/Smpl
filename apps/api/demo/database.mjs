// The database of the closed demo (TAP-071): emptied, all migrations, invented data only.
// Cloud services give no superuser, and only a superuser may bind a setting (SET smpl.x) to a function. The owner there has
// BYPASSRLS instead, which is what those settings are for, so they are left out here. The product keeps them.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

const mark = 'proffer-demo: invented data, emptied by every build';
export const withoutBoundSettings = (sql) => sql.replace(/\sSET (?:smpl\.\w+ =|"smpl\.\w+" TO) '[^']*'(?!;)/g, '');

export async function prepareDatabase(ownerUrl, appPassword) {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const { rows: [state] } = await client.query("SELECT obj_description(to_regnamespace('public')) AS mark, (SELECT count(*)::int FROM pg_class WHERE relnamespace = to_regnamespace('public') AND relkind IN ('r', 'p', 'v')) AS tables");
    if (state.tables && state.mark !== mark) throw new Error('This database has tables and is not the demo: nothing was touched');
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    await client.query(`COMMENT ON SCHEMA public IS '${mark}'`);
    if (!/^[0-9a-f]{64}$/.test(appPassword)) throw new Error('password');
    const known = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'smpl_app'")).rowCount;
    await client.query(`${known ? 'ALTER' : 'CREATE'} ROLE smpl_app LOGIN PASSWORD '${appPassword}'`);
    await client.query('GRANT USAGE ON SCHEMA public TO smpl_app');
    await client.query('BEGIN');
    await client.query('CREATE TABLE smpl_schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    await client.query('GRANT SELECT ON TABLE smpl_schema_migrations TO smpl_app');
    const files = readdirSync('migrations').filter((file) => /^\d{3}_[a-z0-9_]+\.sql$/.test(file)).sort();
    for (const file of files) {
      try { await client.query(withoutBoundSettings(readFileSync(join('migrations', file), 'utf8'))); } catch (error) { throw new Error(`${file}: ${error.message}`); }
      await client.query('INSERT INTO smpl_schema_migrations (version) VALUES ($1)', [file]);
    }
    await client.query('COMMIT');
    return files.length;
  } finally { await client.end(); }
}
