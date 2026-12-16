// Checks for the GATE report: numbers on synthetic tables, and refusal of anything that looks like personal data.
//   node tools/gate-report/test/check.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeReport, InputError, readTables, renderMarkdown } from '../gate-report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures');
const template = join(here, '..', 'template');
const script = join(here, '..', 'gate-report.mjs');
const asOf = Date.UTC(2026, 11, 20);

// 1. Numbers, worked out by hand from the fixtures.
const r = computeReport(readTables(fixtures), { asOf, matureDays: 3 });
assert.equal(r.requests.received, 9, 'test rows are excluded');
assert.equal(r.requests.qualified, 7, 'sent, closed and cancelled-after-sending are qualified');
assert.equal(r.requests.buyers, 5);
assert.equal(r.requests.mature, 6, 'R-007 sent a day ago is not mature yet');
assert.deepEqual(r.requests.rejectedReasons, { prohibited: 1 });
assert.equal(r.liquidity.liquid, 4, 'a supplier quoting twice counts once');
assert.deepEqual(r.liquidity.failedReasons, { buyer_cancelled: 1, no_quotes: 1 });
assert.equal(r.firstResponse.medianHours, 8);
assert.equal(r.firstResponse.p90Hours, 24);
assert.equal(r.firstResponse.noResponse, 1);
assert.deepEqual(r.outcomes.selected, { yes: 3, unknown: 0, of: 6 });
assert.deepEqual(r.outcomes.contact, { yes: 3, unknown: 0, of: 6 }, 'a partial purchase counts as a useful contact');
assert.deepEqual(r.outcomes.purchase, { yes: 2, unknown: 1, of: 6 });
assert.deepEqual(r.usefulContacts, { count: 3, buyers: 3 });
assert.equal(r.suppliers.ready, 5);
assert.equal(r.suppliers.active, 5);
assert.deepEqual(r.suppliers.thinCategories, ['Спецодежда', 'Хозтовары']);
assert.equal(r.operator.minutes, 180);
assert.equal(r.operator.perQualified, 25);
assert.deepEqual(r.interviews, { buyer: 2, supplier: 2, problemYes: 2, problemPartial: 1 });
assert.deepEqual(r.gate1.map((c) => c.status), ['founder', 'met', 'not_met']);
assert.deepEqual(r.gate2.map((c) => c.status), ['not_met', 'met', 'met', 'met', 'met']);
assert.equal(r.smallSample, true);

// A later date makes R-007 mature; its single quote leaves it below two.
const later = computeReport(readTables(fixtures), { asOf: Date.UTC(2026, 11, 25), matureDays: 3 });
assert.equal(later.requests.mature, 7);
assert.equal(later.liquidity.liquid, 4);

// 2. The text report has both GATE tables and never says GO by itself.
const text = renderMarkdown(r);
for (const part of ['## GATE 1 — Market Validation', '## GATE 2 — RFQ Validation', 'Liquidity 2+: 4 из 6', 'решает основатель']) {
  assert.ok(text.includes(part), `report text has "${part}"`);
}
assert.ok(!/\bGO\b(?! \/)/.test(text.replace('GO / CONDITIONAL GO / BLOCKED / PIVOT / NO-GO', '')), 'no GO verdict of its own');

// 3. The command line works on the fixtures and on the empty templates.
const cli = execFileSync(process.execPath, [script, fixtures, '--as-of', '2026-12-20', '--json'], { encoding: 'utf8' });
assert.equal(JSON.parse(cli).liquidity.liquid, 4);
const insideRepo = (() => {
  try { execFileSync(process.execPath, [script, join(here, '..', '..', '..', 'docs')], { encoding: 'utf8', stdio: 'pipe' }); return null; }
  catch (e) { return e.stderr; }
})();
assert.match(insideRepo ?? '', /must not be inside the repository/, 'real tables are refused inside the repository');
const empty = computeReport(readTables(template), { asOf, matureDays: 3 });
assert.equal(empty.requests.qualified, 0);
assert.ok(renderMarkdown(empty).includes('не выполнено'));

// The journal workbook gives the same numbers as the CSV tables (Excel day numbers, shared strings),
// and its private sheets, which hold a made-up e-mail and phone, are not read at all.
const fromXlsx = computeReport(readTables(join(fixtures, 'journal.xlsx')), { asOf, matureDays: 3 });
assert.deepEqual(fromXlsx, r, 'xlsx journal = CSV tables');
const emptyJournal = computeReport(readTables(join(template, 'pilot-journal.xlsx')), { asOf, matureDays: 3 });
assert.equal(emptyJournal.requests.received, 0, 'the empty journal template reads as no data');
assert.throws(() => readTables(join(fixtures, 'requests.csv.xlsx')), InputError, 'a missing workbook is refused');

// 4. Refusals: personal data, unknown columns and inconsistent rows stop the report.
const work = mkdtempSync(join(tmpdir(), 'gate-report-'));
function refused(file, edit, pattern, label) {
  rmSync(work, { recursive: true, force: true });
  cpSync(fixtures, work, { recursive: true });
  const path = join(work, file);
  writeFileSync(path, edit(readFileSync(path, 'utf8')));
  assert.throws(() => computeReport(readTables(work), { asOf, matureDays: 3 }),
    (e) => e instanceof InputError && pattern.test(e.message), label);
}
try {
  refused('requests.csv', (t) => t.replace('R-001,B-001,Стройматериалы', 'R-001,B-001,info@example.kz'), /e-mail or phone/, 'e-mail');
  refused('requests.csv', (t) => t.replace('R-001,B-001,Стройматериалы', 'R-001,B-001,87001234567'), /e-mail or phone/, 'phone');
  refused('requests.csv', (t) => t.replace('R-001,B-001,', 'R-001,ТОО Ромашка,'), /pseudonym/, 'company name as buyer id');
  refused('suppliers.csv', (t) => t.replace('id,categories,status', 'id,categories,status,name').replace('S-001,Стройматериалы,ready', 'S-001,Стройматериалы,ready,Иван'),
    /unknown column/, 'extra name column');
  refused('quotes.csv', (t) => t.replace('R-001;S-001;2026-12-01 14:00', 'R-001;S-001;2026-12-01 08:00'), /earlier than its sent_at/, 'quote before sending');
  refused('quotes.csv', (t) => t.replace('R-004;S-004', 'R-004;S-999'), /not in suppliers/, 'unknown supplier');
  refused('requests.csv', (t) => t.replace(',closed,2026-12-03 12:00,,price', ',done,2026-12-03 12:00,,price'), /not one of/, 'bad status');
  refused('requests.csv', (t) => t.replace('2026-12-02,closed', '2026-02-30,closed'), /YYYY-MM-DD/, 'impossible date');
  refused('requests.csv', (t) => t + 'R-001,B-009,Хозтовары,2026-12-15,new,,,,,,,\n', /duplicate id/, 'duplicate request id');
  refused('requests.csv', (t) => t.replace(',price,', ',звонил Ивану,'), /not one of/, 'free text in reason');
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log('GATE report checks passed: metrics on synthetic tables, GATE 1/2 statuses, Excel journal = CSV, empty templates, 11 refusals of personal, misplaced or broken data.');
