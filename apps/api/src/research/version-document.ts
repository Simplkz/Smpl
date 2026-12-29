import type { PoolClient } from 'pg';
import type { GroupDocument } from './groups/group-passport';
import type { ResearchDocument } from './report';
import { type count, one, type Saved } from './research-body';

// A fixed version with everything its files need: the figures of that version, not of today. Every reading of this kind is one export.
export interface Fixed extends Omit<Saved, 'revision'> { no: number; status: string; result: ReturnType<typeof count>; createdAt: string; remarks: ResearchDocument['remarks'] }
export type GroupVersion = Omit<GroupDocument, 'trial' | 'units' | 'positions'> & { positions: Array<{ id: string; no: number }>; current: boolean };

export async function researchDocument(client: PoolClient, id: string, no: number, format: string): Promise<ResearchDocument> {
  const version = await one<Fixed>(client, 'research_version($1, $2)', [id, no]);
  const { rows: [names] } = await client.query(`SELECT (SELECT jsonb_build_object('ru', name_ru, 'kk', name_kk) FROM rfq_categories WHERE code = $1) AS category,
    (SELECT jsonb_object_agg(code, jsonb_build_object('ru', name_ru, 'kk', name_kk)) FROM rfq_units) AS units`, [version.categoryCode]);
  await one(client, "intelligence_spend('exports')", []);
  await one(client, "research_log($1, 'exported', $2)", [id, format]);
  return { ...version, ...names, trial: process.env.DEMO_MODE === 'on' };
}

export async function groupDocument(client: PoolClient, id: string, no: number, format: string): Promise<GroupDocument> {
  const version = await one<GroupVersion>(client, 'research_group_version($1, $2)', [id, no]), content = await one<Array<ResearchDocument & { categoryCode: string }>>(client, 'research_group_content($1, $2)', [id, no]);
  const { rows: [names] } = await client.query<{ sections: Record<string, { ru: string; kk: string }>; units: ResearchDocument['units'] }>(`SELECT (SELECT jsonb_object_agg(code, jsonb_build_object('ru', name_ru, 'kk', name_kk)) FROM rfq_categories WHERE code = ANY($1)) AS sections,
    (SELECT jsonb_object_agg(code, jsonb_build_object('ru', name_ru, 'kk', name_kk)) FROM rfq_units) AS units`, [content.map((x) => x.categoryCode)]);
  await one(client, "intelligence_spend('exports')", []);
  await one(client, "research_log($1, 'exported', $2)", [id, format]);
  const trial = process.env.DEMO_MODE === 'on';
  return { ...version, trial, units: names.units, positions: content.map((x) => ({ ...x, trial, units: names.units, category: names.sections[x.categoryCode] })) };
}
