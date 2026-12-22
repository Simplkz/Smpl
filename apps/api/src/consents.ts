// Operator command for consent texts (TAP-050, migration 072). Runs with the migration role.
// Texts come only from the lawyer, as three UTF-8 files (Russian, Kazakh, English):
//   line 1 - the title; line 2 - the words next to the checkbox; then an empty line and the text.
//   In the text: paragraphs are separated by an empty line, a line starting with "## " is a heading.
// A consent names the operator with an IIN or BIN, so the files must stay outside Git: a path inside a repository is refused.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Client } from 'pg';

const kinds = ['rules', 'privacy', 'signup', 'buyer_contact', 'supplier_contact'];
const usage = `Usage: npm run consents -- <command>
  register <kind> <version> <ru-file> <kk-file> <en-file>   make this text current; people are asked from now on
  retire <kind>                                             stop asking for this kind; given consents stay
  list                                                      editions and how many consents each has
  withdrawn                                                 withdrawn sign-up consents of live accounts (personal data, operator only)
  kinds: ${kinds.join(', ')}`;

function readText(path: string) {
  const file = resolve(path);
  for (let folder = dirname(file); ; folder = dirname(folder)) {
    if (existsSync(join(folder, '.git'))) throw new Error('Keep consent texts outside the Git repository');
    if (dirname(folder) === folder) break;
  }
  if (!existsSync(file)) throw new Error('A text file was not found');
  const [title = '', label = '', gap = '', ...rest] = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim().split('\n');
  const body = rest.join('\n').trim();
  if (title.trim().length < 3 || label.trim().length < 3 || gap.trim() || body.length < 20) {
    throw new Error('A text file needs a title, a checkbox line, an empty line and the text');
  }
  // The proof covers everything the person saw, not only the body.
  const sha = createHash('sha256').update([title.trim(), label.trim(), body].join('\n')).digest();
  return { title: title.trim(), label: label.trim(), body, sha };
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required');
  const client = new Client({ connectionString });
  await client.connect();
  try {
    switch (command) {
      case 'register': {
        const [kind, version, ru, kk, en, ...extra] = args;
        if (!kinds.includes(kind) || !/^[a-z0-9][a-z0-9.-]{0,39}$/.test(version ?? '') || !ru || !kk || !en || extra.length) throw new Error(usage);
        const texts = Object.entries({ ru, kk, en }).map(([lang, path]) => ({ lang, ...readText(path) }));
        await client.query('BEGIN');
        if ((await client.query('SELECT 1 FROM consent_editions WHERE kind = $1 AND version = $2', [kind, version])).rowCount) {
          throw new Error('This version already exists: a changed text needs a new version');
        }
        await client.query('UPDATE consent_editions SET retired_at = now() WHERE kind = $1 AND retired_at IS NULL', [kind]);
        await client.query('INSERT INTO consent_editions (kind, version) VALUES ($1, $2)', [kind, version]);
        for (const t of texts) {
          await client.query('INSERT INTO consent_texts (kind, version, lang, title, label, body, body_sha256) VALUES ($1, $2, $3, $4, $5, $6, $7)',
            [kind, version, t.lang, t.title, t.label, t.body, t.sha]);
        }
        await client.query('COMMIT');
        console.log(`${kind} ${version} is current; sha256 ${texts.map((t) => `${t.lang} ${t.sha.toString('hex').slice(0, 16)}`).join(', ')}`);
        return;
      }
      case 'retire': {
        const [kind, ...extra] = args;
        if (!kinds.includes(kind) || extra.length) throw new Error(usage);
        const change = await client.query('UPDATE consent_editions SET retired_at = now() WHERE kind = $1 AND retired_at IS NULL', [kind]);
        console.log(change.rowCount ? `${kind}: no longer asked` : `${kind}: nothing was current`);
        return;
      }
      case 'list': {
        if (args.length) throw new Error(usage);
        const { rows } = await client.query(
          `SELECT e.kind, e.version, e.registered_at AS registered, e.retired_at AS retired,
             (SELECT count(*)::int FROM user_consents c WHERE c.kind = e.kind AND c.version = e.version) AS given,
             (SELECT count(*)::int FROM user_consents c WHERE c.kind = e.kind AND c.version = e.version AND c.withdrawn_at IS NOT NULL) AS withdrawn
           FROM consent_editions e ORDER BY e.kind, e.registered_at`);
        console.log(JSON.stringify(rows, null, 2));
        return;
      }
      // The law gives the operator 15 working days after a withdrawal (No. 94-V, art. 8): the oldest come first.
      case 'withdrawn': {
        if (args.length) throw new Error(usage);
        const { rows } = await client.query(
          `SELECT u.email, max(c.withdrawn_at) AS withdrawn FROM user_consents c JOIN users u ON u.id = c.user_id
           WHERE c.kind = 'signup' AND u.deleted_at IS NULL GROUP BY u.id, u.email
           HAVING bool_and(c.withdrawn_at IS NOT NULL) ORDER BY 2`);
        console.log(JSON.stringify(rows, null, 2));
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
