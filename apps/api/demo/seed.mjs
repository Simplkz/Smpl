// The invented companies of the demo (TAP-071). They go through the real interface of the server: sign-up with consents, a code,
// companies, moderation, offers. Nothing here is about a real person or company.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { markReady } from './database.mjs';

const require = createRequire(import.meta.url);
const day = 86400_000;
const date = (days) => new Date(Date.now() + 5 * 3600_000 + days * day).toISOString().slice(0, 10);
const moment = (days) => new Date(Date.now() + days * day).toISOString();

/** The version of the legal texts follows their content: changed texts are published anew and agreed to again. */
const legalHash = () => {
  const hash = createHash('sha256');
  for (const lang of ['kk', 'ru']) for (const name of readdirSync(join('legal', lang)).sort()) hash.update(name).update(readFileSync(join('legal', lang, name), 'utf8').replace(/\r\n/g, '\n'));
  return hash.digest('hex').slice(0, 8);
};
const publish = (ownerUrl, version) => execFileSync(process.execPath, ['dist/legal/legal-cli.js', 'publish', version, '--sample'],
  { env: { ...process.env, NODE_ENV: 'demo-seed', MIGRATION_DATABASE_URL: ownerUrl }, stdio: ['ignore', 'ignore', 'inherit'] });

/** TAP-104: market research is on in the demo; the ready buyer gets one invented example, named as an example, if there is none yet. */
async function showResearch(owner, email) {
  await showHistory(owner, email);
  await showList(owner, email);
  await showExample(owner, email);
  await showApproval(owner, email);
  // TAP-118: one invented offer waits to be checked, once: a person who has added or removed documents there is not disturbed.
  const { rows: [at] } = await owner.query(`SELECT r.id, r.company_id, r.created_by FROM researches r JOIN users u ON u.id = r.created_by AND u.email = $1
    WHERE r.title = 'ПРИМЕР: кабель 3x2,5 для нового склада' AND r.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM research_journal j WHERE j.research_id = r.id AND j.action IN ('uploaded', 'removed'))
      AND NOT EXISTS (SELECT 1 FROM research_documents d WHERE d.research_id = r.id) ORDER BY r.created_at LIMIT 1`, [email]);
  if (!at) return;
  const { readDocument } = require('../dist/research/documents/read-document.js'), { readFacts } = require('../dist/research/documents/facts.js');
  const dotted = (iso) => iso.split('-').reverse().join('.');
  const bytes = Buffer.from(`Поставщик: ТОО «ПРИМЕР К» (выдуманная компания);;;;\nКоммерческое предложение № 15 от ${dotted(date(-2))};;;;\nНаименование;Ед. изм.;Кол-во;Цена с НДС, тенге;Сумма, тенге\nКабель ВВГнг-LS 3x2,5;м;600;409,00;245400,00\nГофра 20 мм;м;300;95,50;28650,00\nИтого;;;;274050,00\nСрок поставки: 7 дней;;;;\nДоставка за счет покупателя;;;;\nПредложение действительно до ${dotted(date(28))};;;;\n`);
  const units = (await owner.query('SELECT code, ARRAY[lower(name_ru), lower(name_kk), lower(name_en)] AS names FROM rfq_units')).rows, read = await readDocument(bytes);
  await owner.query("INSERT INTO research_documents (research_id, company_id, kind, name, type, content, sha256, found, created_by) VALUES ($1, $2, 'offer', 'ПРИМЕР: предложение поставщика К.csv', 'csv', $3, $4, $5, $6)",
    [at.id, at.company_id, bytes, createHash('sha256').update(bytes).digest(), JSON.stringify(readFacts(read.lines, units, 'offer')), at.created_by]);
}
/** TAP-121: invented past purchases of the ready buyer, once: a company that has its own rows is not touched. */
async function showHistory(owner, email) {
  const { rows: [buyer] } = await owner.query(`SELECT m.company_id, m.user_id FROM company_members m JOIN users u ON u.id = m.user_id JOIN companies c ON c.id = m.company_id
    WHERE u.email = $1 AND c.is_buyer AND NOT EXISTS (SELECT 1 FROM past_purchases p WHERE p.company_id = c.id) ORDER BY c.created_at LIMIT 1`, [email]);
  if (!buyer) return;
  const { purchaseMark } = require('../dist/research/history/history.js');
  const day = (ago) => new Date(Date.now() - ago * 86400_000).toISOString().slice(0, 10);
  const rows = [['ПРИМЕР: кабель ВВГнг-LS 3x2,5', 'А', 520, '36800', '400', 'm'], ['ПРИМЕР: кабель ВВГнг-LS 3x2,5', 'Б', 390, '35500', '500', 'm'], ['ПРИМЕР: кабель ВВГнг-LS 3x2,5', 'А', 240, '38900', '300', 'm'], ['ПРИМЕР: кабель ВВГнг-LS 3x2,5', 'В', 95, '40200', '450', 'm'],
    ['ПРИМЕР: кабель силовой ВВГнг-LS 3x2,5', 'Г', 150, '39400', '200', 'm'], ['ПРИМЕР: автомат 16 А', 'Б', 300, '118000', '10', 'pcs'], ['ПРИМЕР: автомат 16 А', 'А', 60, '112000', '20', 'pcs']]
    .map(([name, letter, days, priceMinor, qty, unit]) => ({ name, supplier: `ПРИМЕР: выдуманный поставщик ${letter}`, kind: 'own', date: day(days), priceMinor, qty, unit, currency: 'KZT', vat: 'included', delivery: 'excluded' }));
  for (const x of rows) await owner.query(`INSERT INTO past_purchases (company_id, name, supplier, kind, bought_on, price_minor, qty, unit_code, currency, vat, delivery, mark, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, decode($12, 'hex'), $13)`, [buyer.company_id, x.name, x.supplier, x.kind, x.date, x.priceMinor, x.qty, x.unit, x.currency, x.vat, x.delivery, purchaseMark(x), buyer.user_id]);
}
/** TAP-119: one invented purchase of three positions, once; a list put into the archive is not made again. */
async function showList(owner, email) {
  const { rows: [buyer] } = await owner.query(`SELECT m.company_id, m.user_id FROM company_members m JOIN users u ON u.id = m.user_id JOIN companies c ON c.id = m.company_id
    WHERE u.email = $1 AND c.is_buyer AND NOT EXISTS (SELECT 1 FROM research_groups g WHERE g.company_id = c.id) ORDER BY c.created_at LIMIT 1`, [email]);
  if (!buyer) return;
  const price = (letter, days, priceMinor, unit) => ({ kind: 'offer', source: `ПРИМЕР: выдуманный поставщик ${letter}`, date: date(-days), priceMinor, qty: '1', unit, vat: 'included', delivery: 'excluded', match: 'same' });
  const position = (title, category, qty, unit, prices) => [title, category, { need: { qty, unit, place: 'Актобе', neededBy: date(30) }, spec: { lines: [] }, basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 }, prices }];
  const positions = [position('ПРИМЕР: кабель ВВГнг-LS 3x2,5', 'cables', '600', 'm', [price('А', 6, '41500', 'm'), price('Б', 9, '39800', 'm'), price('В', 11, '43000', 'm')]),
    position('ПРИМЕР: автомат 16 А', 'breakers', '12', 'pcs', [price('А', 6, '125000', 'pcs')]), position('ПРИМЕР: гофра 20 мм', 'wiring', '300', 'm', [])];
  const known = (await owner.query('SELECT code FROM rfq_categories WHERE code = ANY($1)', [positions.map((x) => x[1])])).rows.map((x) => x.code);
  await owner.query(`WITH g AS (INSERT INTO research_groups (company_id, title, context, created_by) VALUES ($1, 'ПРИМЕР: электрика для нового склада', 'commercial', $2) RETURNING id)
    INSERT INTO researches (company_id, title, category_code, context, body, created_by, group_id, group_no)
    SELECT $1, x->>0, x->>1, 'commercial', x->2, $2, g.id, n FROM g, jsonb_array_elements($3::jsonb) WITH ORDINALITY AS t(x, n)`, [buyer.company_id, buyer.user_id, JSON.stringify(positions.map(([a, b, c]) => [a, known.includes(b) ? b : 'cables', c]))]);
}
/** TAP-123: an invented colleague, who cannot sign in, has asked the ready buyer to decide about one purchase; once. */
async function showApproval(owner, email) {
  const { rows: [buyer] } = await owner.query(`SELECT m.company_id, m.user_id FROM company_members m JOIN users u ON u.id = m.user_id JOIN companies c ON c.id = m.company_id
    WHERE u.email = $1 AND c.is_buyer AND NOT EXISTS (SELECT 1 FROM research_approvals a WHERE a.company_id = c.id) ORDER BY c.created_at LIMIT 1`, [email]);
  if (!buyer) return;
  const { count } = require('../dist/research/research-body.js'), title = 'ПРИМЕР: автоматы 16 А для мастерской';
  const price = (letter, days, priceMinor) => ({ kind: 'offer', source: `ПРИМЕР: выдуманный поставщик ${letter}`, date: date(-days), priceMinor, qty: '1', unit: 'pcs', vat: 'included', delivery: 'excluded', match: 'same' });
  const body = { need: { qty: '24', unit: 'pcs', place: 'Актобе', neededBy: date(21) }, spec: { lines: [{ name: 'Номинальный ток', value: '16', unit: 'А', must: true, origin: 'need' }] }, basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 }, prices: [price('А', 4, '118000'), price('Б', 7, '112000'), price('В', 9, '124000')] };
  await owner.query('BEGIN');
  try {
    const { rows: [mate] } = await owner.query("INSERT INTO users (email, password_hash) VALUES ('primer.zakupshik@example.test', 'no-login') ON CONFLICT DO NOTHING RETURNING id");
    if (mate) {
      await owner.query("INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'admin')", [buyer.company_id, mate.id]);
      await owner.query("INSERT INTO service_roles (company_id, service, user_id, role) VALUES ($1, 'rfq', $2, 'admin') ON CONFLICT DO NOTHING", [buyer.company_id, mate.id]);
      const { rows: [made] } = await owner.query("INSERT INTO researches (company_id, title, category_code, context, body, created_by) VALUES ($1, $2, (SELECT code FROM rfq_categories WHERE code IN ('breakers', 'cables') ORDER BY code LIMIT 1), 'commercial', $3, $4) RETURNING id, revision, category_code",
        [buyer.company_id, title, JSON.stringify(body), mate.id]);
      await owner.query("INSERT INTO research_versions (research_id, version_no, revision, title, category_code, context, body, result, created_by) VALUES ($1, 1, $2, $3, $4, 'commercial', $5, $6, $7)",
        [made.id, made.revision, title, made.category_code, JSON.stringify(body), JSON.stringify(count(body, made.category_code)), mate.id]);
      await owner.query(`WITH a AS (INSERT INTO research_approvals (company_id, research_id, version_no, sent_by, sent_to, note) VALUES ($1, $2, 1, $3, $4, 'ПРИМЕР: проверьте цену, поставить нужно до конца месяца') RETURNING id)
        INSERT INTO approval_notices (recipient_id, company_id, approval_id, kind) SELECT $4, $1, a.id, 'approval_asked' FROM a`, [buyer.company_id, made.id, mate.id, buyer.user_id]);
    }
    await owner.query('COMMIT');
  } catch (error) { await owner.query('ROLLBACK'); throw error; }
}
async function showExample(owner, email) {
  await owner.query('UPDATE research_settings SET enabled = true');
  const { rows: [buyer] } = await owner.query(`SELECT m.company_id, m.user_id FROM company_members m JOIN users u ON u.id = m.user_id JOIN companies c ON c.id = m.company_id
    WHERE u.email = $1 AND c.is_buyer ORDER BY c.created_at LIMIT 1`, [email]);
  const equivalents = [
    { name: 'ПРИМЕР: кабель марки А', source: 'Паспорт изделия (выдуманный пример)', checkedOn: date(-4), answers: [{ line: 1, meets: true, value: '3' }, { line: 2, meets: true, value: '2,5' }, { line: 3, meets: true, value: 'медь' }] },
    { name: 'ПРИМЕР: кабель марки Б', source: 'Прайс И (выдуманный пример)', answers: [{ line: 1, meets: true, value: '3' }, { line: 2, meets: false, value: '1,5' }] }];
  // TAP-115: an example nobody has changed since it was made shows equivalents too; a changed one is left alone.
  if (buyer) await owner.query(`UPDATE researches SET body = body || jsonb_build_object('equivalents', $2::jsonb), revision = revision + 1, updated_at = now()
    WHERE company_id = $1 AND title = 'ПРИМЕР: кабель 3x2,5 для нового склада' AND revision = 1 AND archived_at IS NULL AND NOT body ? 'equivalents' AND jsonb_array_length(body->'spec'->'lines') = 4`, [buyer.company_id, JSON.stringify(equivalents)]);
  if (!buyer || (await owner.query('SELECT 1 FROM researches WHERE company_id = $1 AND group_id IS NULL LIMIT 1', [buyer.company_id])).rowCount) return;
  const price = (letter, days, priceMinor, more = {}) => ({ kind: 'offer', source: `ПРИМЕР: выдуманный прайс ${letter}`, date: date(-days), priceMinor, qty: '1', unit: 'm', vat: 'included', delivery: 'excluded', match: 'same', ...more });
  const body = {
    need: { purpose: 'Освещение и розетки нового склада (выдуманный пример)', conditions: 'Внутри помещения, прокладка в кабель-канале', qty: '600', unit: 'm', neededBy: date(30), place: 'Актобе' },
    spec: { lines: [
      { name: 'Число жил', value: '3', must: true, origin: 'need' }, { name: 'Сечение жилы', value: '2,5', unit: 'мм²', must: true, origin: 'need' },
      { name: 'Материал жилы', value: 'медь', must: true, origin: 'need' }, { name: 'Требования по пожарной безопасности', value: '', must: true, origin: 'system' }], delivery: 'Бухты по 100 м' },
    basis: { vat: 'included', delivery: 'excluded', maxAgeDays: 180 },
    prices: [price('А', 5, '4150000', { qty: '100' }), price('Б', 9, '39800'), price('В', 12, '43000'), price('Г', 15, '40000'), price('Д', 21, '42000'), price('Е', 8, '61000'),
      price('Ж', 6, '35500', { vat: 'unknown', note: 'НДС не указан' }), price('З', 400, '30000'), price('И', 3, '37000', { match: 'analog' })],
    equivalents,
  };
  await owner.query("INSERT INTO researches (company_id, title, category_code, context, body, created_by) VALUES ($1, 'ПРИМЕР: кабель 3x2,5 для нового склада', 'cables', 'commercial', $2, $3)", [buyer.company_id, JSON.stringify(body), buyer.user_id]);
}

/** TAP-105: closed requests are on in the demo; the ready buyer has one own supplier, the ready supplier company, if the list is empty. */
async function showInvites(owner, buyer, supplier) {
  await owner.query('UPDATE invite_settings SET enabled = true; UPDATE guest_settings SET enabled = true'); // TAP-105, TAP-149
  await owner.query(`INSERT INTO company_suppliers (buyer_company_id, supplier_company_id, request_id, added_by)
    SELECT p.buyer_company_id, s.id, p.id, p.created_by FROM purchase_requests p JOIN users u ON u.id = p.created_by AND u.email = $1
      CROSS JOIN LATERAL (SELECT c.id FROM company_members m JOIN users x ON x.id = m.user_id AND x.email = $2 JOIN companies c ON c.id = m.company_id AND c.is_supplier AND c.id <> p.buyer_company_id ORDER BY c.created_at LIMIT 1) s
    WHERE p.published_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM company_suppliers o WHERE o.buyer_company_id = p.buyer_company_id) ORDER BY p.created_at LIMIT 1`, [buyer, supplier]);
}

/**
 * TAP-166: the ready requests stay open for the next weeks. The date is kept in the request and in its revision, which people see; both
 * change together. Revisions and offers are closed for changes, so their guards are lifted for this one transaction, by the owner of
 * the invented base only. The offers made before TAP-106 and TAP-114 get the terms that the present ones have.
 */
async function keepFresh(owner, demoEmail) {
  const guards = [['request_revisions', 'request_revisions_guard'], ['offer_versions', 'offer_versions_immutable']];
  await owner.query('BEGIN');
  try {
    for (const [table, guard] of guards) await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER ${guard}`);
    const { rows } = await owner.query(`UPDATE purchase_requests SET status = 'open', offers_due_at = date_trunc('hour', now()) + make_interval(days => 18 + 2 * right(public_no, 1)::integer),
        needed_by = greatest(needed_by, current_date + 45)
      WHERE status IN ('open', 'expired') AND offers_due_at < now() + interval '7 days' AND created_by IN (SELECT id FROM users WHERE email = ANY($1))
      RETURNING id`, [[demoEmail('buyer'), demoEmail('plant')]]);
    const ids = rows.map((x) => x.id);
    await owner.query(`UPDATE request_revisions r SET offers_due_at = p.offers_due_at, needed_by = p.needed_by FROM purchase_requests p
      WHERE p.id = r.request_id AND r.revision_no = p.current_revision AND (r.offers_due_at, r.needed_by) IS DISTINCT FROM (p.offers_due_at, p.needed_by)
        AND p.status = 'open' AND p.created_by IN (SELECT id FROM users WHERE email = ANY($1))`, [[demoEmail('buyer'), demoEmail('plant')]]);
    await owner.query(`WITH o AS (UPDATE offers x SET valid_until = p.offers_due_at + interval '14 days' FROM purchase_requests p
        WHERE p.id = x.request_id AND p.id = ANY($1) AND x.status = 'active' AND x.valid_until < p.offers_due_at + interval '14 days'
          AND x.created_by IN (SELECT id FROM users WHERE email = ANY($2)) RETURNING x.id, x.current_version, x.valid_until)
      UPDATE offer_versions v SET valid_until = o.valid_until FROM o WHERE v.offer_id = o.id AND v.version_no = o.current_version`, [ids, ['supplier', 'cable', 'wear'].map(demoEmail)]);
    const terms = (name, set) => owner.query(`UPDATE offer_versions v SET ${set} FROM offers o JOIN purchase_requests p ON p.id = o.request_id
      WHERE v.offer_id = o.id AND v.version_no = 1 AND o.current_version = 1 AND v.payment_terms IS NULL AND v.warranty_months IS NULL
        AND p.title = 'Кабель и автоматы для нового склада' AND o.created_by = (SELECT id FROM users WHERE email = $1)`, [demoEmail(name)]);
    await terms('supplier', "payment_terms = 'on_delivery', warranty_months = 12, kit = 'Кабель в бухтах с бирками, автоматы в заводской упаковке', return_days = 14, documents = ARRAY['certificate', 'passport']");
    await terms('cable', "payment_terms = 'partial', prepay_percent = 30, warranty_months = 24");
    for (const [table, guard] of guards) await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER ${guard}`);
    await owner.query('COMMIT');
  } catch (error) { await owner.query('ROLLBACK'); throw error; }
}

/**
 * TAP-172: one earlier answer of the ready supplier for the same cable, once, so that its offer form has a past price to show. A copy of two
 * ready rows, 20 days older, in a request that is already closed. The guards and notices are for people, so they rest for this transaction.
 */
async function showEarlier(owner, plant, supplier) {
  const title = 'Кабель для крана в цехе', tables = ['purchase_requests', 'request_revisions', 'request_items', 'offers', 'offer_versions', 'offer_items'];
  const { rows: [from] } = await owner.query(`SELECT p.id AS request, p.current_revision AS revision, i.line_no AS line, o.id AS offer, o.current_version AS version
    FROM purchase_requests p JOIN users u ON u.id = p.created_by AND u.email = $1 JOIN request_items i ON i.request_id = p.id AND i.revision_no = p.current_revision AND i.name = 'Кабель КГ 4x16'
      JOIN users x ON x.email = $2 JOIN offers o ON o.created_by = x.id AND EXISTS (SELECT 1 FROM offer_items l WHERE l.offer_id = o.id AND l.version_no = o.current_version AND l.line_no = 1 AND l.unit_price_minor IS NOT NULL AND NOT l.is_analog)
    WHERE p.title = 'Кабель для подключения насосной станции' AND NOT EXISTS (SELECT 1 FROM purchase_requests e WHERE e.created_by = u.id AND e.title = $3) ORDER BY o.created_at LIMIT 1`, [plant, supplier, title]);
  if (!from) return;
  const { rows: [{ request, offer, at, no }] } = await owner.query("SELECT gen_random_uuid() AS request, gen_random_uuid() AS offer, now() - interval '20 days' AS at, 'OM-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('purchase_request_no')::text, 6, '0') AS no");
  const copy = (table, where, values, set) => owner.query(`INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table}, to_jsonb(t) || $1::jsonb)).* FROM ${table} t WHERE ${where}`, [JSON.stringify(set), ...values]);
  const due = new Date(at.getTime() + 10 * day), needed = due.toISOString().slice(0, 10);
  await owner.query('BEGIN');
  try {
    for (const table of tables) await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    await copy('purchase_requests', 't.id = $2', [from.request], { id: request, public_no: no, title, status: 'closed', close_reason: 'not_needed', current_revision: 1, created_at: at, updated_at: due, published_at: at, closed_at: due, offers_due_at: due, needed_by: needed });
    await copy('request_revisions', 't.request_id = $2 AND t.revision_no = $3', [from.request, from.revision], { request_id: request, revision_no: 1, title, created_at: at, submitted_at: at, offers_due_at: due, needed_by: needed });
    await copy('request_items', 't.request_id = $2 AND t.revision_no = $3 AND t.line_no = $4', [from.request, from.revision, from.line], { request_id: request, revision_no: 1, line_no: 1, requested_qty: 90 });
    await copy('offers', 't.id = $2', [from.offer], { id: offer, request_id: request, status: 'active', current_version: 1, valid_until: due, created_at: at, updated_at: at });
    await copy('offer_versions', 't.offer_id = $2 AND t.version_no = $3', [from.offer, from.version], { offer_id: offer, version_no: 1, request_revision: 1, valid_until: due, comment: null, delivery_cost_minor: 0, items_total_minor: 8865000, total_minor: 8865000, created_at: at });
    await copy('offer_items', 't.offer_id = $2 AND t.version_no = $3 AND t.line_no = 1', [from.offer, from.version], { offer_id: offer, version_no: 1, availability: 'in_stock', unit_price_minor: 98500, offered_qty: 90, line_total_minor: 8865000 });
    for (const table of tables) await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    await owner.query('COMMIT');
  } catch (error) { await owner.query('ROLLBACK'); throw error; }
}

/**
 * TAP-175: one finished purchase of the ready buyer, once, so that the approval and the report can be seen at once. The same code that serves
 * people counts and saves it; only the plan and the remark are written here, both marked. The request is a copy of a ready one with its offer:
 * people may have closed or changed the ready one.
 */
async function showDecision(owner, buyer, supplier) {
  const title = 'ПРИМЕР: спецодежда для летней смены', tables = ['purchase_requests', 'request_revisions', 'request_items', 'offers', 'offer_versions', 'offer_items'];
  const { rows: [r] } = await owner.query(`SELECT p.id AS "from", p.current_revision AS revision, o.id AS offer, p.buyer_company_id AS company, u.id AS person, gen_random_uuid() AS id, gen_random_uuid() AS made, now() AS at, now() + interval '20 days' AS due
    FROM purchase_requests p JOIN users u ON u.id = p.created_by AND u.email = $1 JOIN users w ON w.email = $2 JOIN offers o ON o.request_id = p.id AND o.created_by = w.id
      JOIN offer_versions v ON v.offer_id = o.id AND v.version_no = 1 AND v.request_revision = 1
    WHERE p.title = 'Спецодежда для бригады из 25 человек' AND NOT EXISTS (SELECT 1 FROM purchase_requests e WHERE e.created_by = u.id AND e.title = $3) ORDER BY p.created_at LIMIT 1`, [buyer, supplier, title]);
  if (!r) return;
  const copy = (table, where, values, set) => owner.query(`INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table}, to_jsonb(t) || $1::jsonb)).* FROM ${table} t WHERE ${where}`, [JSON.stringify(set), ...values]);
  const { rows: [{ no }] } = await owner.query("SELECT 'OM-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('purchase_request_no')::text, 6, '0') AS no");
  const valid = new Date(r.due.getTime() + 14 * day), needed = new Date(r.due.getTime() + 25 * day).toISOString().slice(0, 10);
  await owner.query('BEGIN');
  try {
    for (const table of tables) await owner.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    await copy('purchase_requests', 't.id = $2', [r.from], { id: r.id, public_no: no, title, status: 'open', close_reason: null, closed_at: null, current_revision: 1, created_at: r.at, updated_at: r.at, published_at: r.at, offers_due_at: r.due, needed_by: needed });
    await copy('request_revisions', 't.request_id = $2 AND t.revision_no = 1', [r.from], { request_id: r.id, title, created_at: r.at, submitted_at: r.at, offers_due_at: r.due, needed_by: needed });
    await copy('request_items', 't.request_id = $2 AND t.revision_no = 1', [r.from], { request_id: r.id });
    await copy('offers', 't.id = $2', [r.offer], { id: r.made, request_id: r.id, status: 'active', current_version: 1, valid_until: valid, created_at: r.at, updated_at: r.at });
    await copy('offer_versions', 't.offer_id = $2 AND t.version_no = 1', [r.offer], { offer_id: r.made, valid_until: valid, payment_terms: 'on_delivery', warranty_months: 6, created_at: r.at });
    await copy('offer_items', 't.offer_id = $2 AND t.version_no = 1', [r.offer], { offer_id: r.made });
    for (const table of tables) await owner.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    await owner.query('COMMIT');
  } catch (error) { await owner.query('ROLLBACK'); throw error; }
  const { DecisionsModule } = require('../dist/rfq/decisions.module.js');
  const [Decisions] = Reflect.getMetadata('controllers', DecisionsModule);
  const decisions = new Decisions({ async withCompanyContext(person, company, work) {
    await owner.query('BEGIN');
    try {
      await owner.query("SELECT set_config('smpl.user_id', $1, true), set_config('smpl.company_id', $2, true)", [person, company]);
      const done = await work(owner);
      await owner.query('COMMIT');
      return done;
    } catch (error) { await owner.query('ROLLBACK'); throw error; }
  } });
  const who = { auth: { userId: r.person } }, { rules, options } = await decisions.options(who, r.company, r.id, {});
  if (!options.cheapest) return; // the offer has been taken back since
  const { decision } = await decisions.save(who, r.company, r.id, { kind: 'cheapest', rules, totalMinor: options.cheapest.totalMinor, baseline: { minor: '40000000', source: 'ПРИМЕР: бюджет на спецодежду' } });
  await decisions.verdict(who, r.company, r.id, decision.no, { verdict: 'approved', remark: 'ПРИМЕР: согласовано, цена ниже бюджета' });
}

/** A later build keeps what people have done here. Only the ready part is looked after: texts, the moderator's key, deadlines. */
export async function refresh(ownerUrl) {
  const { demoEmail, demoFactor } = require('../dist/demo/demo-mode.js');
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  try {
    const { rows: releases } = await owner.query('SELECT version, retired_at IS NULL AS current FROM legal_releases');
    const hash = legalHash();
    if (!releases.some((x) => x.current && x.version.startsWith(`demo-${hash}-`))) publish(ownerUrl, `demo-${hash}-${releases.length + 1}`);
    // The factor is sealed with DEMO_KEY, which may have been changed.
    const { rows: [chief] } = await owner.query('SELECT id FROM users WHERE email = $1', [demoEmail('moderator')]);
    if (chief) await owner.query('UPDATE moderator_factors SET secret = $2 WHERE user_id = $1', [chief.id, demoFactor(chief.id)]);
  // TAP-192: the invented moderator is the founder of the stand too.
  if (chief) await owner.query('UPDATE platform_moderators SET founder = true WHERE user_id = $1 AND NOT founder', [chief.id]);
    await keepFresh(owner, demoEmail);
    await showEarlier(owner, demoEmail('plant'), demoEmail('supplier'));
    await showResearch(owner, demoEmail('buyer'));
    await showInvites(owner, demoEmail('buyer'), demoEmail('supplier'));
    await showDecision(owner, demoEmail('buyer'), demoEmail('wear'));
    await owner.query('UPDATE deal_settings SET enabled = true'); // TAP-106; offers made before say "not stated"
  } finally { await owner.end(); }
}

export async function seed(ownerUrl, appUrl, reset = '', port = 3071) {
  const { demoEmail, demoFactor, demoSecret } = require('../dist/demo/demo-mode.js');
  const folder = await mkdtemp(join(tmpdir(), 'proffer-demo-'));
  const sms = join(folder, 'sms');
  await mkdir(sms); await mkdir(join(folder, 'mail'));
  const version = `demo-${legalHash()}-1`;
  const env = { ...process.env, NODE_ENV: 'demo-seed', MIGRATION_DATABASE_URL: ownerUrl, DATABASE_URL: appUrl, DATABASE_CONNECT_TIMEOUT_MS: '8000', PORT: String(port), HOST: '127.0.0.1',
    APP_ORIGIN: `http://127.0.0.1:${port}`, NOTIFY_WORKER: 'off', RETENTION_WORKER: 'off', AUTH_MAIL_DIRECTORY: join(folder, 'mail'), SMS_DIRECTORY: sms, MODERATOR_MFA_KEY: demoSecret('mfa').toString('hex') };
  publish(ownerUrl, version);
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  const api = spawn(process.execPath, ['dist/main.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  try {
    for (let n = 0; !(await fetch(`${env.APP_ORIGIN}/health/ready`).then((r) => r.ok, () => false)); n += 1) {
      if (n > 150 || api.exitCode !== null) throw new Error('The server for the invented data did not start');
      await new Promise((done) => setTimeout(done, 200));
    }
    const raw = (who, method, path, body, headers = {}) => fetch(env.APP_ORIGIN + path, { method, signal: AbortSignal.timeout(30000),
      headers: { Origin: env.APP_ORIGIN, Cookie: who?.cookie ?? '', ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const call = async (...args) => {
      const response = await raw(...args);
      const text = await response.text();
      if (!response.ok) throw new Error(`${args[1]} ${args[2]}: ${response.status} ${text}`);
      return text ? JSON.parse(text) : undefined;
    };

    let phone = 77000000100;
    async function person(name, fullName) {
      await owner.query('DELETE FROM auth_rate_limits');
      const email = demoEmail(name), password = demoSecret(`password:${name}`).toString('hex');
      const { testVerificationPath } = await call(null, 'POST', '/v1/auth/register', { email, password, locale: 'ru', fullName, consents: { rules: version, signup: version, lang: 'ru' } });
      const signed = await raw(null, 'POST', '/v1/auth/confirm-email', { token: new URLSearchParams(testVerificationPath.split('#')[1]).get('token') });
      const { user } = await signed.json();
      const who = { id: user.id, cookie: signed.headers.get('set-cookie').split(';')[0] };
      await call(who, 'POST', '/v1/auth/codes', { channel: 'phone', purpose: 'verify', value: `+${phone += 1}` });
      const [file] = await readdir(sms);
      const code = /\d{6}/.exec(JSON.parse(await readFile(join(sms, file), 'utf8')).text)[0];
      await rm(join(sms, file));
      await call(who, 'POST', '/v1/auth/codes/confirm', { channel: 'phone', purpose: 'verify', code });
      return who;
    }
    async function company(name, fullName, legalName, side, categories) {
      const who = await person(name, fullName);
      const { id } = await call(who, 'POST', '/v1/companies', { legalName, businessType: 'TOO', service: 'rfq', authority: true, rules: true, isBuyer: side === 'buys', isSupplier: side === 'sells' });
      const { formId } = await call(who, 'POST', '/v1/auth/forms', { kind: 'contact_role', lang: 'ru', companyId: id, email: 'login' });
      await call(who, 'POST', `/v1/companies/${id}/contact-person`, { email: 'login', formId });
      if (categories) await call(who, 'PUT', `/v1/companies/${id}/supplier-profile`, { categories });
      return { ...who, company: id, name: legalName, do: (method, path, body, headers) => call(who, method, `/v1/companies/${id}/${path}`, body, headers) };
    }
    const buyer = await company('buyer', 'Примеров Арман Тестович', 'ТОО «Пример Стройсервис»', 'buys');
    const plant = await company('plant', 'Образцова Дина Тестовна', 'ТОО «Пример Завод»', 'buys');
    const electro = await company('supplier', 'Демин Олег Тестович', 'ТОО «Пример Электроснаб»', 'sells', ['cables', 'electrical', 'lighting']);
    const cable = await company('cable', 'Тестов Ерлан Примерович', 'ТОО «Пример Кабель»', 'sells', ['cables', 'electrical']);
    const wear = await company('wear', 'Примерова Айгуль Тестовна', 'ТОО «Пример Спецодежда»', 'sells', ['workwear', 'gloves', 'cleaning']);
    await company('small', 'Образцов Пётр Тестович', 'ТОО «Пример Хозторг»', 'sells', ['cleaning', 'gloves']);

    // The moderator: a password and a second factor, like a real one.
    const chief = await person('moderator', 'Модераторов Тест Тестович');
    await owner.query('INSERT INTO platform_moderators (user_id, founder) VALUES ($1, true)', [chief.id]);
    await owner.query('INSERT INTO moderator_factors (user_id, secret, enrollment_until, last_step) VALUES ($1, $2, now(), 0)', [chief.id, demoFactor(chief.id)]);
    const token = randomBytes(32).toString('base64url'), hash = createHash('sha256').update(token).digest();
    await owner.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '20 minutes')", [hash, chief.id]);
    await owner.query('INSERT INTO moderator_sessions (token_hash, user_id) VALUES ($1, $2)', [hash, chief.id]);
    const moderator = { cookie: `smpl_session=${token}` };

    // ---------- Price requests ----------
    async function request(who, title, categoryCode, items, extra = {}, stop) {
      const { id } = await who.do('POST', 'requests', { title, categoryCode, neededBy: date(25), partialAllowed: true, offersDueAt: moment(14), items: items.map(([name, qty, unit, specs]) => ({ name, qty, unit, ...(specs ? { specs } : {}) })), ...extra });
      if (stop === 'draft') return id;
      const { status } = await who.do('POST', `requests/${id}/publish`);
      if (stop !== 'moderation' && status !== 'open') await call(moderator, 'POST', `/v1/moderation/requests/${id}/decision`, { decision: 'approve' });
      return id;
    }
    async function offer(who, id, prices, extra = {}) {
      const { formId } = await call(who, 'POST', '/v1/auth/forms', { kind: 'supplier_contact', lang: 'ru', companyId: who.company, requestId: id });
      await who.do('PUT', `feed/${id}/offer`, { deliveryMode: 'delivery', deliveryCostMinor: '0', leadDays: 3, vatIncluded: true, validUntil: moment(20), preliminary: true, formId,
        items: prices.map((unitPriceMinor, n) => ({ lineNo: n + 1, availability: 'in_stock', unitPriceMinor })), ...extra });
      return (await owner.query('SELECT id FROM offers WHERE request_id = $1 AND supplier_company_id = $2', [id, who.company])).rows[0].id;
    }
    await owner.query('UPDATE deal_settings SET enabled = true'); // TAP-106
    const main = await request(buyer, 'Кабель и автоматы для нового склада', 'cables', [['Кабель ВВГнг-LS 3x2,5', '600', 'm'], ['Кабель ВВГнг-LS 5x6', '120', 'm'], ['Автоматический выключатель 16 А', '40', 'pcs', 'номинальный ток: 16 А; число полюсов: 1 шт; напряжение: не менее 230 В; крепление на DIN-рейку; цвет: белый (желательно)']],
      { description: 'Нужна доставка на склад в Актобе. Аналоги рассмотрим, если марка указана в предложении.' });
    const best = await offer(electro, main, ['41500', '189000', '165000'], { comment: 'Вся продукция на складе, сертификаты приложим к отгрузке.', paymentTerms: 'on_delivery', warrantyMonths: 12,
      kit: 'Кабель в бухтах с бирками, автоматы в заводской упаковке', returnDays: 14, documents: ['certificate', 'passport'] });
    await offer(cable, main, ['39800', '196000', '172000'], { leadDays: 7, deliveryCostMinor: '1500000', paymentTerms: 'partial', prepayPercent: 30, warrantyMonths: 24,
      items: ['39800', '196000', '172000'].map((unitPriceMinor, n) => ({ lineNo: n + 1, availability: 'in_stock', unitPriceMinor, ...(n === 2 ? { analog: true, analogNote: 'Выключатель другой марки (пример)', analogDocument: 'Паспорт изделия, 2026 (пример)',
        analogParams: [{ asked: 'номинальный ток: 16 А', meets: true, value: '16 А' }, { asked: 'число полюсов: 1 шт', meets: false, value: '2 шт' }, { asked: 'напряжение: не менее 230 В', meets: true, value: '400 В' }] } : {}) })) });
    // Two conversations (TAP-099): one has an unread message for the buyer.
    await buyer.do('POST', `messages/${best}`, { body: 'Добрый день! Сертификаты на кабель приложите к отгрузке или пришлёте раньше?' });
    await electro.do('POST', `messages/${best}`, { body: 'Здравствуйте! Приложим к отгрузке. Весь кабель уже на складе, отгрузим за три дня.' });
    const clothes = await request(buyer, 'Спецодежда для бригады из 25 человек', 'workwear', [['Костюм рабочий летний, размеры 48-56', '25', 'pcs'], ['Перчатки рабочие с покрытием', '200', 'pcs']]);
    await offer(wear, clothes, ['1250000', '29000']);
    await request(buyer, 'Светильники для офиса', 'lighting', [['Светильник светодиодный 600x600', '36', 'pcs']], {}, 'draft');
    await request(plant, 'Освещение производственного цеха', 'lighting', [['Светильник промышленный 150 Вт', '48', 'pcs'], ['Кабель-канал 40x25', '200', 'm']], { offersDueAt: moment(6), description: 'Высота подвеса 8 метров. Монтаж своими силами.' });
    const earlier = await request(plant, 'Кабель для крана в цехе', 'cables', [['Кабель КГ 4x16', '90', 'm']], { offersDueAt: moment(5) });
  await offer(electro, earlier, ['98500'], { paymentTerms: 'on_delivery', warrantyMonths: 12 });
  await request(plant, 'Кабель для подключения насосной станции', 'cables', [['Кабель КГ 4x16', '180', 'm']], { offersDueAt: moment(3), neededBy: date(12), warrantyMonths: 12, documents: ['certificate', 'passport'], supplierNeeds: 'Доставка на объект в пределах города', criteria: ['lead', 'price', 'warranty'] });
    await request(plant, 'Хозяйственный инвентарь на квартал', 'cleaning_tools', [['Мешки для мусора 120 л', '1500', 'pcs'], ['Швабра с отжимом', '12', 'pcs']], { offersDueAt: moment(9) });
    await request(plant, 'Розетки и выключатели для бытового корпуса', 'sockets', [['Розетка двойная с заземлением', '90', 'pcs']], {}, 'moderation');
    // Both sides agreed to open their contacts for two lines.
    const { formId } = await call(buyer, 'POST', '/v1/auth/forms', { kind: 'buyer_contact', lang: 'ru', companyId: buyer.company, requestId: main, offerId: best, lines: [1, 3] });
    await buyer.do('POST', `requests/${main}/disclosures`, { offerId: best, lines: [1, 3], negotiation: true, formId });

    // TAP-077: plans are on in the demo. The main supplier is on the free plan, two others have chosen paid ones.
    await owner.query('UPDATE plan_settings SET enabled = true');
    await cable.do('PUT', 'plan', { period: 'month' });
    await wear.do('PUT', 'plan', { period: 'year' });

    await showResearch(owner, demoEmail('buyer'));
    await showInvites(owner, demoEmail('buyer'), demoEmail('supplier'));
    await showDecision(owner, demoEmail('buyer'), demoEmail('wear'));

    // The sessions made here are not needed any more.
    await owner.query('DELETE FROM sessions');
    await owner.query('DELETE FROM auth_rate_limits');
    await markReady(owner, reset);
  } finally {
    api.kill();
    await owner.end();
    await rm(folder, { recursive: true, force: true });
  }
}
