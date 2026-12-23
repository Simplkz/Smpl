// Migration compatibility check (T-003): the current migrator must bring every known database state
// to the same schema without losing audit rows.
//
//   clean   — empty database, current migrations.
//   <name>  — every legacy set from SMPL_LEGACY_SETS ("name=dir;name=dir"): the database is first
//             migrated with that directory's files (as an older branch would have), seeded with
//             audit rows, then migrated with the current files.
//
// Needs `npm run build` first. MIGRATION_DATABASE_URL and DATABASE_URL point at the server; the
// database name in them is replaced by a throwaway one per scenario. SMPL_COMPAT_KEEP=1 keeps the
// databases for further checks (for example the smoke test against an upgraded one).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

const migrationUrl = new URL(process.env.MIGRATION_DATABASE_URL ?? '');
const appUrl = new URL(process.env.DATABASE_URL ?? '');
const legacySets = (process.env.SMPL_LEGACY_SETS ?? '').split(';').filter(Boolean).map((entry) => {
  const [name, dir] = entry.split('=');
  assert.match(name, /^[a-z0-9_]+$/, 'legacy set name');
  return { name, dir };
});
const withDb = (url, db) => Object.assign(new URL(url), { pathname: '/' + db }).toString();
const sqlFiles = (dir) => readdirSync(dir).filter((file) => /^\d{3}_[a-z0-9_]+\.sql$/.test(file)).sort();

// The owner has another name on a server (smpl_owner, infra/proffer): a migration says CURRENT_USER, never the local name.
for (const file of sqlFiles('migrations')) assert.doesNotMatch(readFileSync(join('migrations', file), 'utf8'), /\bTO smpl\b(?!_)/, `${file} names the local owner role`);

async function withClient(url, work) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { return await work(client); } finally { await client.end(); }
}

async function recreate(db) {
  await withClient(withDb(migrationUrl, 'postgres'), async (admin) => {
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${db}`);
  });
}

function runMigrator(db) {
  return execFileSync(process.execPath, ['dist/migrate.js'], {
    env: { ...process.env, MIGRATION_DATABASE_URL: withDb(migrationUrl, db) }, encoding: 'utf8',
  });
}

// What the migrator of an older branch did: same table, same order, one transaction.
async function applyLegacy(db, dir) {
  await withClient(withDb(migrationUrl, db), async (client) => {
    await client.query('BEGIN');
    await client.query('CREATE TABLE smpl_schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    await client.query('GRANT SELECT ON TABLE smpl_schema_migrations TO smpl_app');
    for (const file of sqlFiles(dir)) {
      await client.query(readFileSync(join(dir, file), 'utf8'));
      await client.query('INSERT INTO smpl_schema_migrations (version) VALUES ($1)', [file]);
    }
    await client.query('COMMIT');
  });
}

const auditRows = (client) => client.query(
  `SELECT id, occurred_at, actor_user_id, actor_db_role, action, target_id, outcome FROM moderator_audit ORDER BY id`,
).then(({ rows }) => JSON.stringify(rows));

const actionChecks = (client) => client.query(
  `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
   WHERE conrelid = 'moderator_audit'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%mfa_invite%'`,
).then(({ rows }) => rows);

// Rows any older database may hold: role changes by the migration role and, where the table allows
// it, decisions written by the marketplace functions (039-041).
async function seed(db) {
  await withClient(withDb(migrationUrl, db), async (client) => {
    await client.query('BEGIN');
    const { rows: [user] } = await client.query(
      `INSERT INTO users (email, password_hash) VALUES ('compat-moderator@example.invalid', 'not-a-hash') RETURNING id`);
    await client.query('INSERT INTO platform_moderators (user_id) VALUES ($1)', [user.id]);
    await client.query('DELETE FROM platform_moderators WHERE user_id = $1', [user.id]);
    for (const action of ['review_decision', 'question_decision', 'claim_decision']) {
      await client.query('SAVEPOINT legacy_action');
      try {
        await client.query(`INSERT INTO moderator_audit (actor_user_id, action, outcome) VALUES ($1, $2, 'succeeded')`, [user.id, action]);
        await client.query('RELEASE SAVEPOINT legacy_action');
      } catch (error) {
        if (error.code !== '23514') throw error;
        await client.query('ROLLBACK TO SAVEPOINT legacy_action');
      }
    }
    await client.query('COMMIT');
  });
}

async function checkUpgraded(db, before) {
  const url = withDb(migrationUrl, db);
  const result = await withClient(url, async (client) => {
    const kept = await auditRows(client);
    if (before) assert.equal(kept, before, `${db}: audit rows changed by the migration`);
    const checks = await actionChecks(client);
    assert.equal(checks.length, 1, `${db}: exactly one action check`);
    assert.equal(checks[0].conname, 'moderator_audit_action_check');
    const applied = (await client.query('SELECT version FROM smpl_schema_migrations')).rows.map(({ version }) => version);
    for (const file of sqlFiles('migrations')) assert.ok(applied.includes(file), `${db}: ${file} applied`);
    const { rows: [{ id }] } = await client.query(
      `INSERT INTO users (email, password_hash) VALUES ('compat-auditor@example.invalid', 'not-a-hash') RETURNING id`);
    return { definition: checks[0].def, auditorId: id };
  });

  // Granting and revoking the auditor role through the operator command writes both audit events.
  const env = { ...process.env, MIGRATION_DATABASE_URL: url };
  for (const operation of ['grant-auditor', 'revoke-auditor']) {
    execFileSync(process.execPath, ['dist/moderator.js', operation, 'compat-auditor@example.invalid'], { env, stdio: 'pipe' });
  }
  await withClient(url, async (client) => {
    const { rows } = await client.query(
      `SELECT action FROM moderator_audit WHERE target_id = $1 AND actor_db_role IS NOT NULL ORDER BY id`, [result.auditorId]);
    assert.deepEqual(rows.map(({ action }) => action), ['auditor_grant', 'auditor_revoke'], `${db}: auditor role audit`);
    assert.equal((await client.query('SELECT count(*)::int AS n FROM platform_auditors')).rows[0].n, 0);
  });

  // Decisions on reviews, questions and claims are written by the API role through write_moderator_audit.
  await withClient(withDb(appUrl, db), async (client) => {
    await client.query(`SELECT set_config('smpl.user_id', $1, false)`, [result.auditorId]);
    for (const action of ['review_decision', 'question_decision', 'claim_decision', 'company_decision']) {
      await client.query(`SELECT public.write_moderator_audit($1, 'succeeded', NULL)`, [action]);
    }
    await assert.rejects(client.query(`SELECT public.write_moderator_audit('order_refund', 'succeeded', NULL)`), { code: '23514' });
  });

  // A second run applies nothing and succeeds.
  assert.equal(runMigrator(db).trim(), '', `${db}: second migrator run must apply nothing`);
  return result.definition;
}

const definitions = new Map();
const keep = process.env.SMPL_COMPAT_KEEP === '1';
const databases = [];

const clean = 'smpl_compat_clean';
databases.push(clean);
await recreate(clean);
runMigrator(clean);
definitions.set('clean', await checkUpgraded(clean, null));

for (const { name, dir } of legacySets) {
  const db = `smpl_compat_${name}`;
  databases.push(db);
  await recreate(db);
  await applyLegacy(db, dir);
  await seed(db);
  const before = await withClient(withDb(migrationUrl, db), auditRows);
  const applied = runMigrator(db);
  definitions.set(name, await checkUpgraded(db, before));
  console.log(`${name}: ${JSON.parse(before).length} audit rows kept; ${applied.trim().split('\n').join(', ') || 'nothing new'}`);
}

const [first, ...rest] = [...definitions.values()];
for (const [name, definition] of definitions) assert.equal(definition, first, `${name}: action check differs from clean`);
if (!keep) {
  await withClient(withDb(migrationUrl, 'postgres'), async (admin) => {
    for (const db of databases) await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
  });
}
console.log(`Migration compatibility passed: ${[...definitions.keys()].join(', ')}; ${rest.length + 1} states share one audit action check.`);
