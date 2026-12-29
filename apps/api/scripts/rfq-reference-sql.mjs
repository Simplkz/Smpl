// C1 (TAP-027): prints the seed rows of the RFQ reference tables from the mock-up catalogue, so the site and
// the database list the same categories and units. Used to write migrations/048_rfq_organizations.sql and by
// test/rfq-organizations.mjs to check that the migration still matches the catalogue.
//   node scripts/rfq-reference-sql.mjs > /tmp/seed.sql
import { pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tap-web', 'lib');

// Decimal places a quantity may have in each unit.
export const unitScale = { pcs: 0, m: 2, kg: 3, pack: 0, job: 0, hour: 1, m2: 2, t: 3, m3: 3, l: 3 };

export async function referenceRows() {
  const { catalog } = await import(pathToFileURL(join(web, 'catalog.ts')).href);
  const { units } = await import(pathToFileURL(join(web, 'data.ts')).href);
  const categories = [];
  catalog.forEach((section, s) => {
    categories.push({ code: section.code, parent: null, kind: section.kind, sort: (s + 1) * 100, name: section.name });
    section.items.forEach((item, n) => {
      categories.push({ code: item.code, parent: section.code, kind: section.kind, sort: (s + 1) * 100 + n + 1, name: item.name });
    });
  });
  const codes = new Set();
  for (const category of categories) {
    if (codes.has(category.code)) throw new Error('Duplicate category code ' + category.code);
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(category.code)) throw new Error('Bad category code ' + category.code);
    codes.add(category.code);
  }
  const unitRows = units.map((unit, n) => {
    if (!(unit.code in unitScale)) throw new Error('No scale for unit ' + unit.code);
    return { code: unit.code, scale: unitScale[unit.code], sort: n + 1, name: unit.name };
  });
  return { categories, units: unitRows };
}

const q = (value) => (value === null ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`);

export async function referenceSql() {
  const { categories, units } = await referenceRows();
  const categoryValues = categories.map((c) =>
    `  (${q(c.code)}, ${q(c.parent)}, ${q(c.kind)}, ${c.sort}, ${q(c.name.ru)}, ${q(c.name.kk)}, ${q(c.name.en)})`).join(',\n');
  const unitValues = units.map((u) =>
    `  (${q(u.code)}, ${u.scale}, ${u.sort}, ${q(u.name.ru)}, ${q(u.name.kk)}, ${q(u.name.en)})`).join(',\n');
  return `INSERT INTO rfq_categories (code, parent_code, kind, sort, name_ru, name_kk, name_en) VALUES\n${categoryValues};\n\n` +
    `INSERT INTO rfq_units (code, scale, sort, name_ru, name_kk, name_en) VALUES\n${unitValues};\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(await referenceSql());
