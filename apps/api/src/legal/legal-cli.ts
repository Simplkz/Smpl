// Operator command for legal releases (TAP-051, migration 073). Runs with the migration role.
// The texts are templates in apps/api/legal; the operator's details come from a JSON file outside Git, because the law
// wants an IIN or BIN in the consent. Every text of one release is published together, in Russian and Kazakh.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Client } from 'pg';

const kinds = ['rules', 'privacy', 'signup', 'contact_role', 'supplier_contact', 'buyer_contact', 'contact_deal', 'pilot_migration', 'reviews', 'restricted'];
const publicKeys = ['OPERATOR_LEGAL_NAME', 'OPERATOR_ID', 'OPERATOR_ADDRESS', 'SUPPORT_EMAIL', 'PRIVACY_EMAIL', 'OPERATOR_PHONE', 'SERVICE_URL',
  'PRIMARY_PROVIDER', 'PRIMARY_DC', 'MAIL_PROVIDER', 'MAIL_LOCATION', 'BACKUP_PROVIDER', 'BACKUP_LOCATION', 'SMS_PROVIDER', 'SMS_LOCATION',
  'APPROVED_LEGAL_VERSION_RU', 'APPROVED_LEGAL_VERSION_KK', 'EFFECTIVE_AT'];
// Needed before a real release, never shown to anyone.
const internalKeys = ['APPROVED_AT', 'APPROVAL_REF', 'RESPONSIBLE_PERSON', 'INCIDENT_CONTACT', 'KK_CHECKED_BY'];
// Filled for one person and one action by the database when the text is shown.
const personal = ['SUBJECT_FULL_NAME', 'COMPANY_NAME', 'CONTACT_VALUES', 'RFQ_ID', 'OFFER_ID', 'POSITIONS', 'BUYER_COMPANY_ID', 'SUPPLIER_ALIAS',
  'SUPPLIER_COMPANY_ID', 'YOUR_COMPANY', 'COUNTERPARTY_ALIAS_OR_NON_PD_NAME', 'COUNTERPARTY_COMPANY_ID', 'TARGET_COMPANY_NAME', 'TARGET_COMPANY_ID',
  'MIGRATION_DATA_MANIFEST'];
const sampleMark = 'ТЕСТ';
const usage = `Usage: npm run legal -- <command>
  check <config.json>               what is still missing before a real release; changes nothing
  publish <version> <config.json>   publish approved texts with real operator details (the file stays outside Git)
  publish <version> --sample        publish with marked synthetic details, for development only
  status                            the current release and the texts in it
  retire                            stop asking for consents (development only)`;

type Config = Record<string, string>;

function sampleConfig(version: string): Config {
  return {
    OPERATOR_LEGAL_NAME: `ИП «${sampleMark} Оператор»`, OPERATOR_ID: `${sampleMark}-000000`, OPERATOR_ADDRESS: `${sampleMark}, г. Актобе, адрес не указан`,
    SUPPORT_EMAIL: 'support@offerme.test', PRIVACY_EMAIL: 'privacy@offerme.test', OPERATOR_PHONE: `${sampleMark}, телефон не указан`, SERVICE_URL: 'http://localhost',
    PRIMARY_PROVIDER: `${sampleMark} Хостинг`, PRIMARY_DC: `${sampleMark}, дата-центр в РК`, MAIL_PROVIDER: `${sampleMark} Почта`, MAIL_LOCATION: `${sampleMark}, почта в РК`,
    BACKUP_PROVIDER: 'не используется', BACKUP_LOCATION: 'не используется', SMS_PROVIDER: `${sampleMark} SMS`, SMS_LOCATION: `${sampleMark}, SMS в РК`,
    APPROVED_LEGAL_VERSION_RU: version, APPROVED_LEGAL_VERSION_KK: version, EFFECTIVE_AT: new Date().toISOString().slice(0, 10),
  };
}

function readConfig(path: string): Config {
  const file = resolve(path);
  for (let folder = dirname(file); ; folder = dirname(folder)) {
    if (existsSync(join(folder, '.git'))) throw new Error('Keep the operator details outside the Git repository');
    if (dirname(folder) === folder) break;
  }
  if (!existsSync(file)) throw new Error('The configuration file was not found');
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('The configuration file is not valid JSON');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('The configuration file must hold one object');
  return Object.fromEntries(Object.entries(value).filter(([key]) => publicKeys.includes(key) || internalKeys.includes(key)).map(([key, v]) => [key, String(v).trim()]));
}

/** Names of keys only: values never go to the console. */
function problems(config: Config): string[] {
  const found = [...publicKeys, ...internalKeys].filter((key) => !config[key]).map((key) => `${key} is missing`);
  for (const [key, value] of Object.entries(config)) {
    if (/тест|\btest\b|\.test\b|example|localhost|\{\{|xxx|todo/i.test(value)) found.push(`${key} looks like a test value`);
  }
  if (config.OPERATOR_ID && !/^\d{12}$/.test(config.OPERATOR_ID)) found.push('OPERATOR_ID must have 12 digits');
  if (config.SERVICE_URL && !/^https:\/\//.test(config.SERVICE_URL)) found.push('SERVICE_URL must be an https address');
  for (const key of ['SUPPORT_EMAIL', 'PRIVACY_EMAIL']) if (config[key] && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(config[key])) found.push(`${key} is not an address`);
  for (const key of ['APPROVED_AT', 'EFFECTIVE_AT']) if (config[key] && !/^\d{4}-\d{2}-\d{2}$/.test(config[key])) found.push(`${key} must be YYYY-MM-DD`);
  if (config.APPROVED_AT > new Date().toISOString().slice(0, 10)) found.push('APPROVED_AT is in the future');
  if (config.EFFECTIVE_AT < config.APPROVED_AT) found.push('EFFECTIVE_AT is before APPROVED_AT');
  return found;
}

function readTexts(version: string, config: Config) {
  const values: Config = { ...config, PRIVACY_VERSION: version, CONSENT_VERSION: version };
  return (['ru', 'kk'] as const).flatMap((lang) => {
    const read = (name: string) => readFileSync(join(__dirname, '../../legal', lang, `${name}.md`), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
    const common = read('common');
    return kinds.map((kind) => {
      const fill = (text: string) => text.replaceAll('{{COMMON}}', common).replace(/\{\{(\w+)\}\}/g, (whole, key: string) => {
        if (personal.includes(key)) return whole;
        if (!values[key]) throw new Error(`${lang}/${kind}: no value for ${key}`);
        return values[key];
      });
      const [title = '', label = '', gap = '', ...rest] = read(kind).split('\n');
      if (!title || !label || gap.trim() || !rest.length) throw new Error(`${lang}/${kind}: wrong format`);
      const text = { lang, kind, title: fill(title), label: fill(label), body: fill(rest.join('\n').trim()) };
      return { ...text, sha: createHash('sha256').update([text.title, text.label, text.body].join('\n')).digest() };
    });
  });
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'check') {
    if (args.length !== 1) throw new Error(usage);
    const found = problems(readConfig(args[0]));
    console.log(found.length ? found.join('\n') : 'Ready to publish');
    if (found.length) process.exitCode = 1;
    return;
  }
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is required');
  const client = new Client({ connectionString });
  await client.connect();
  const audit = (action: 'legal_publish' | 'legal_retire') =>
    client.query(`INSERT INTO moderator_audit (actor_db_role, action, outcome) VALUES (session_user, $1, 'succeeded')`, [action]);
  const retire = async () => {
    await client.query('UPDATE consent_editions SET retired_at = now() WHERE retired_at IS NULL');
    return (await client.query('UPDATE legal_releases SET retired_at = now() WHERE retired_at IS NULL')).rowCount;
  };
  try {
    switch (command) {
      case 'publish': {
        const [version, source, ...extra] = args;
        if (!/^[a-z0-9][a-z0-9.-]{0,39}$/.test(version ?? '') || !source || extra.length) throw new Error(usage);
        const sample = source === '--sample';
        if (sample && process.env.NODE_ENV === 'production') throw new Error('Synthetic operator details are refused in production');
        const config = sample ? sampleConfig(version) : readConfig(source);
        if (!sample) {
          const found = problems(config);
          if (config.APPROVED_LEGAL_VERSION_RU !== version || config.APPROVED_LEGAL_VERSION_KK !== version) found.push('APPROVED_LEGAL_VERSION_RU and _KK must equal the version');
          if (found.length) throw new Error(found.join('\n'));
        }
        const texts = readTexts(version, config);
        const shown = Object.fromEntries(publicKeys.map((key) => [key, config[key]]));
        await client.query('BEGIN');
        if ((await client.query('SELECT 1 FROM legal_releases WHERE version = $1', [version])).rowCount) {
          throw new Error('This version already exists: a changed text needs a new version');
        }
        await retire();
        await client.query(`INSERT INTO legal_releases (version, sample, config, approved_at, approval_ref, effective_at)
          VALUES ($1, $2, $3, $4, $5, CASE WHEN $2 THEN now() ELSE $6::timestamp AT TIME ZONE 'UTC' - interval '5 hours' END)`,
        [version, sample, JSON.stringify(shown), config.APPROVED_AT ?? null, config.APPROVAL_REF ?? null, config.EFFECTIVE_AT]);
        for (const kind of kinds) await client.query('INSERT INTO consent_editions (kind, version) VALUES ($1, $2)', [kind, version]);
        for (const t of texts) {
          await client.query('INSERT INTO consent_texts (kind, version, lang, title, label, body, body_sha256) VALUES ($1, $2, $3, $4, $5, $6, $7)',
            [t.kind, version, t.lang, t.title, t.label, t.body, t.sha]);
        }
        await audit('legal_publish');
        await client.query('COMMIT');
        console.log(`${version} is published${sample ? ' with synthetic details, for development only' : ''}: ${texts.length} texts`);
        return;
      }
      case 'status': {
        if (args.length) throw new Error(usage);
        const { rows } = await client.query(
          `SELECT r.version, r.sample, r.approved_at::text AS approved, r.effective_at AS effective, r.retired_at AS retired,
             (SELECT count(*)::int FROM user_consents c WHERE c.version = r.version) AS consents FROM legal_releases r ORDER BY r.registered_at`);
        console.log(JSON.stringify(rows, null, 2));
        return;
      }
      case 'retire': {
        if (args.length) throw new Error(usage);
        if (process.env.NODE_ENV === 'production') throw new Error('In production publish a new version instead');
        await client.query('BEGIN');
        const count = await retire();
        await audit('legal_retire');
        await client.query('COMMIT');
        console.log(count ? 'No release is current' : 'Nothing was current');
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
  const detail = error instanceof Error && !('severity' in error) ? error.message : 'Database operation failed';
  console.error(detail);
  process.exitCode = 1;
});
