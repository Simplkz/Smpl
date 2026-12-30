// Migrations go back in their order. A suite that checks the rollback of an older one first takes 126 back, inside its own transaction that
// ends with ROLLBACK. In CI the suites share a database, so what others left of 126 goes before that.
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
export async function undo126(owner) {
  await owner.query('SET LOCAL session_replication_role = replica');
  await owner.query("DELETE FROM offer_drafts; DELETE FROM supplier_goods; DELETE FROM supplier_papers; DELETE FROM request_openings; UPDATE offer_versions SET files = NULL; DELETE FROM offer_files; UPDATE offer_items SET goods = NULL, deviation = NULL; UPDATE supplier_profiles SET brands = NULL, regions = NULL; UPDATE rfq_messages SET topic = NULL; UPDATE link_answers SET company_id = NULL");
  await owner.query('SET LOCAL session_replication_role = origin');
  await owner.query(read('rollback/126_supplier_workspace.down.sql'));
}
export const redo126 = (owner) => owner.query(read('126_supplier_workspace.sql'));
