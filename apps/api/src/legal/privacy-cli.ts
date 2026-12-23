// Operator command for personal data duties (TAP-051, migration 074). Runs with the migration role; every change is
// written to the operator journal. Output holds numbers and dates, never names or contacts.
import { readFileSync, writeFileSync } from 'node:fs';
import { Client } from 'pg';

const usage = `Usage: npm run privacy -- <command>
  officer grant|revoke <email>                                       who may see and answer privacy requests (a moderator)
  retention [--apply]                                                what has reached its term; without --apply nothing changes
  hold set <user|company|request> <id> <YYYY-MM-DD> <responsible> <fields> <basis>
  hold checked <LH-0001>                                             looked at again; the next check is in 30 days
  hold release <LH-0001>
  tombstones export <file>                                           what has been deleted or withdrawn lately
  tombstones replay <file>                                           after a restore: do it again, then let the site in
  incident open <detected ISO time> <low|medium|high|critical> <responsible> <summary>
  incident notified <IN-0001> <reference>                            the authorised body was told
  incident subjects <IN-0001>                                        the people concerned were told
  incident close <IN-0001> <measures>
  incident list`;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main() {
  const [command, action, ...args] = process.argv.slice(2);
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required');
  const client = new Client({ connectionString });
  await client.connect();
  const audit = (name: string, target: string | null = null) =>
    client.query(`INSERT INTO moderator_audit (actor_db_role, action, target_id, outcome) VALUES (session_user, $1, $2, 'succeeded')`, [name, target]);
  const need = (count: number) => { if (args.length !== count || args.some((value) => !value.trim())) throw new Error(usage); };
  const changed = (count: number | null) => { if (!count) throw new Error('Nothing was found under this number'); };
  try {
    await client.query('BEGIN');
    switch (`${command} ${action ?? ''}`.trim()) {
      case 'officer grant':
      case 'officer revoke': {
        need(1);
        const { rows: [person] } = await client.query(
          `UPDATE platform_moderators m SET privacy_officer = $2 FROM users u WHERE u.id = m.user_id AND u.email = $1 RETURNING m.user_id AS id`,
          [args[0].trim().toLowerCase(), action === 'grant']);
        if (!person) throw new Error('Only a moderator can answer privacy requests: grant that access first');
        await audit(action === 'grant' ? 'officer_grant' : 'officer_revoke', person.id);
        console.log('Done');
        break;
      }
      case 'retention':
      case 'retention --apply': {
        need(0);
        const apply = action === '--apply';
        const { rows: [{ result }] } = await client.query("SELECT public.retention_run($1) || jsonb_build_object('wholesale', public.ws_prune($1), 'serviceNotices', public.service_notices_prune($1)) AS result", [!apply]);
        if (apply) await audit('retention_run');
        console.log(JSON.stringify(result, null, 2));
        break;
      }
      case 'hold set': {
        need(6);
        const [kind, id, until, responsible, fields, basis] = args;
        if (!uuid.test(id) || !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new Error(usage);
        const { rows: [hold] } = await client.query(
          `INSERT INTO legal_holds (subject_kind, subject_id, ends_at, responsible, fields, basis) VALUES ($1, $2, $3, $4, $5, $6) RETURNING no, check_at`,
          [kind, id, until, responsible, fields, basis]);
        await audit('hold_set', id);
        console.log(`${hold.no}, check again by ${hold.check_at.toISOString().slice(0, 10)}`);
        break;
      }
      case 'hold checked':
        need(1);
        changed((await client.query(`UPDATE legal_holds SET check_at = now() + interval '30 days' WHERE no = $1 AND released_at IS NULL`, args)).rowCount);
        console.log('Done');
        break;
      case 'hold release':
        need(1);
        changed((await client.query('UPDATE legal_holds SET released_at = now() WHERE no = $1 AND released_at IS NULL', args)).rowCount);
        await audit('hold_release');
        console.log('Done');
        break;
      case 'tombstones export': {
        need(1);
        const { rows } = await client.query('SELECT subject_kind AS kind, subject_id AS id FROM deletion_tombstones ORDER BY deleted_at');
        writeFileSync(args[0], JSON.stringify(rows), { encoding: 'utf8', mode: 0o600 });
        console.log(`${rows.length} written`);
        break;
      }
      case 'tombstones replay': {
        need(1);
        const rows = JSON.parse(readFileSync(args[0], 'utf8')) as { kind: string; id: string }[];
        let deleted = 0;
        for (const { kind, id } of rows) {
          if (!['user', 'company', 'request', 'contact_role', 'consent', 'disclosure', 'goods_hidden', 'company_block', 'rfq_off', 'wholesale_off'].includes(kind) || !uuid.test(id)) throw new Error('The file is damaged');
          const { rows: [{ again }] } = await client.query('SELECT public.tombstone_replay($1, $2) AS again', [kind, id]);
          if (again) deleted += 1;
        }
        await audit('tombstones_replay');
        // restore.sh has shut the application out of the restored database until this moment.
        await client.query(`DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO smpl_app', current_database()); END $$`);
        console.log(`${rows.length} checked, ${deleted} repeated`);
        break;
      }
      case 'incident open': {
        need(4);
        const [detected, severity, responsible, summary] = args;
        if (Number.isNaN(Date.parse(detected))) throw new Error(usage);
        const { rows: [incident] } = await client.query(
          `INSERT INTO security_incidents (detected_at, due_at, severity, responsible, summary)
           VALUES ($1, public.work_days_after($1, 1), $2, $3, $4) RETURNING no, due_at`, [new Date(detected).toISOString(), severity, responsible, summary]);
        await audit('incident_open');
        console.log(`${incident.no}: tell the authorised body before ${incident.due_at.toISOString()}`);
        break;
      }
      case 'incident notified':
        need(2);
        changed((await client.query('UPDATE security_incidents SET authority_notified_at = now(), authority_ref = $2 WHERE no = $1 AND authority_notified_at IS NULL', args)).rowCount);
        await audit('incident_update');
        console.log('Done');
        break;
      case 'incident subjects':
        need(1);
        changed((await client.query('UPDATE security_incidents SET subjects_notified_at = now() WHERE no = $1 AND subjects_notified_at IS NULL', args)).rowCount);
        await audit('incident_update');
        console.log('Done');
        break;
      case 'incident close':
        need(2);
        changed((await client.query('UPDATE security_incidents SET closed_at = now(), measures = $2 WHERE no = $1 AND closed_at IS NULL', args)).rowCount);
        await audit('incident_update');
        console.log('Done');
        break;
      case 'incident list': {
        need(0);
        const { rows } = await client.query(`SELECT no, severity, detected_at, due_at, authority_notified_at, subjects_notified_at, closed_at,
          authority_notified_at IS NULL AND closed_at IS NULL AND due_at < now() AS overdue FROM security_incidents ORDER BY detected_at DESC`);
        console.log(JSON.stringify(rows, null, 2));
        break;
      }
      default:
        throw new Error(usage);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  const detail = error instanceof Error && !('severity' in error) ? error.message : 'Database operation failed';
  console.error(detail);
  process.exitCode = 1;
});
