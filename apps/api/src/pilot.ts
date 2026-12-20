// Operator command for the pilot intake (B1 / T-004). Runs with the migration role.
// `list` prints personal data for the operator only: never paste its output into Git, chats or AI tools.
// `stats` prints only aggregates and is what goes into weekly pilot reviews (B3).
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';

const usage = `Usage: npm run pilot -- <command>
  register-consent buyer|supplier ru|kk|en <version> <text-file> current consent text for a form
  list [new|accepted|rejected]                                   leads with contacts (operator only)
  set-status P-000001 accepted|rejected
  withdraw P-000001                                              consent withdrawn: clear personal data
  anonymize-expired <months>                                     clear personal data older than N months
  stats                                                          aggregates only
  transfer-invite P-000001 [days]                                one-time token for the lead to move into the platform (C10)
  transfer-revoke P-000001                                       close the lead's open invitation
  transfers                                                      reconciliation: counts and mismatches, no personal data`;

const leadNo = (ref: string | undefined) => {
  const match = /^P-(\d{1,12})$/.exec(ref ?? '');
  if (!match) throw new Error('Lead reference must look like P-000001');
  return match[1];
};

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required');
  const client = new Client({ connectionString });
  await client.connect();
  try {
    switch (command) {
      case 'register-consent': {
        const [kind, lang, version, file, ...extra] = args;
        if (!['buyer', 'supplier'].includes(kind) || !['ru', 'kk', 'en'].includes(lang) || !version || !file || extra.length) {
          throw new Error(usage);
        }
        const digest = createHash('sha256').update(readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim()).digest();
        await client.query('BEGIN');
        await client.query(`UPDATE pilot_consent_texts SET retired_at = now() WHERE kind = $1 AND lang = $2 AND retired_at IS NULL`,
          [kind, lang]);
        await client.query(`INSERT INTO pilot_consent_texts (version, kind, lang, body_sha256) VALUES ($1, $2, $3, $4)`,
          [version, kind, lang, digest]);
        await client.query('COMMIT');
        console.log(`Consent ${version} is current for the ${kind} form in ${lang}; sha256 ${digest.toString('hex')}`);
        return;
      }
      case 'list': {
        const [status, ...extra] = args;
        if (extra.length || (status && !['new', 'accepted', 'rejected'].includes(status))) throw new Error(usage);
        const { rows } = await client.query(
          `SELECT 'P-' || lpad(no::text, 6, '0') AS ref, kind, lang, status,
                  to_char(created_at AT TIME ZONE 'Asia/Aqtobe', 'YYYY-MM-DD HH24:MI') AS received,
                  company, contact_name AS contact, contact_channel AS channel, category, need, qty, unit, need_by,
                  categories, stock
           FROM pilot_leads WHERE anonymized_at IS NULL AND ($1::text IS NULL OR status = $1) ORDER BY no`,
          [status ?? null]);
        console.log(JSON.stringify(rows, null, 2));
        return;
      }
      case 'set-status': {
        const [ref, status, ...extra] = args;
        if (!['accepted', 'rejected'].includes(status) || extra.length) throw new Error(usage);
        const change = await client.query('UPDATE pilot_leads SET status = $2 WHERE no = $1 AND anonymized_at IS NULL',
          [leadNo(ref), status]);
        console.log(change.rowCount ? `${ref}: ${status}` : `${ref}: not found or already anonymized`);
        return;
      }
      case 'withdraw': {
        const [ref, ...extra] = args;
        if (extra.length) throw new Error(usage);
        const { rows } = await client.query<{ cleared: boolean | null }>(
          'SELECT public.anonymize_pilot_lead(id, true) AS cleared FROM pilot_leads WHERE no = $1', [leadNo(ref)]);
        console.log(!rows.length ? `${ref}: not found`
          : rows[0].cleared ? `${ref}: personal data cleared, consent marked withdrawn` : `${ref}: already anonymized; consent marked withdrawn`);
        return;
      }
      case 'anonymize-expired': {
        const [months, ...extra] = args;
        if (!/^\d{1,3}$/.test(months ?? '') || Number(months) < 1 || extra.length) throw new Error(usage);
        const { rows: [{ count }] } = await client.query<{ count: number }>(
          `SELECT count(*) FILTER (WHERE public.anonymize_pilot_lead(id, false))::int AS count FROM pilot_leads
           WHERE anonymized_at IS NULL AND created_at < now() - make_interval(months => $1::int)`, [Number(months)]);
        console.log(`Anonymized ${count} lead(s) older than ${months} month(s)`);
        return;
      }
      case 'stats': {
        if (args.length) throw new Error(usage);
        const { rows: [stats] } = await client.query(
          `SELECT count(*) FILTER (WHERE kind = 'buyer')::int AS buyer_requests,
                  count(*) FILTER (WHERE kind = 'supplier')::int AS supplier_leads,
                  count(*) FILTER (WHERE status = 'accepted')::int AS accepted,
                  count(*) FILTER (WHERE status = 'rejected')::int AS rejected,
                  count(*) FILTER (WHERE anonymized_at IS NOT NULL)::int AS anonymized,
                  (SELECT coalesce(jsonb_object_agg(category, n), '{}') FROM (
                     SELECT category, count(*)::int AS n FROM pilot_leads WHERE kind = 'buyer' GROUP BY 1) per) AS requests_by_category
           FROM pilot_leads`);
        console.log(JSON.stringify(stats, null, 2));
        return;
      }
      // C10: the token is shown once; only its hash is stored. Send it to the lead through its own channel.
      case 'transfer-invite': {
        const [ref, days = '14', ...extra] = args;
        if (extra.length || !/^\d{1,2}$/.test(days)) throw new Error(usage);
        const token = randomBytes(32).toString('base64url');
        const { rows: [{ until }] } = await client.query<{ until: Date }>(
          'SELECT public.pilot_invite_transfer($1, $2, $3) AS until',
          [leadNo(ref), createHash('sha256').update(token).digest(), Number(days)]);
        console.log(`${ref}: invitation valid until ${until.toISOString()}. Token (shown once): ${token}`);
        console.log('The person signs in, checks the preview and confirms the transfer for a company they own.');
        return;
      }
      case 'transfer-revoke': {
        const [ref, ...extra] = args;
        if (extra.length) throw new Error(usage);
        const { rows: [{ revoked }] } = await client.query<{ revoked: number }>(
          'SELECT public.pilot_revoke_transfer($1) AS revoked', [leadNo(ref)]);
        console.log(revoked ? `${ref}: invitation revoked` : `${ref}: no open invitation`);
        return;
      }
      case 'transfers': {
        if (args.length) throw new Error(usage);
        const { rows: [{ report }] } = await client.query('SELECT public.pilot_transfer_reconciliation() AS report');
        console.log(JSON.stringify(report, null, 2));
        if (report.mismatches.length) process.exitCode = 2;
        return;
      }
      default:
        throw new Error(usage);
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  const detail = error instanceof Error && !('code' in error) ? error.message : 'Database operation failed';
  console.error(detail);
  process.exitCode = 1;
});
