import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { compareEquivalents, type Equivalent, equivalentVerdicts, MAX_EQUIVALENTS } from './equivalents';
import { type Basis, countRange, currencies, findWarnings, lineState, type Observation, priceKinds, type SpecLine } from './range';
import { checkSpecification } from './specification';
import { summarize } from './summary';

// TAP-104, TAP-118: the strict readers of what a page sends as a research, and its figures. Used by the research and its documents.
export const contexts = ['commercial', 'state', 'quasi', 'subsoil', 'internal'] as const;
export const MAX_PRICES = 200;
export const MAX_LINES = 60;

type Form = Record<string, unknown>;
export const refuse = (field: string): never => { throw new BadRequestException({ message: 'Invalid field', field, statusCode: 400 }); };
export function object(value: unknown, field: string, keys: string[]): Form {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return refuse(field);
  for (const key of Object.keys(value)) if (!keys.includes(key)) refuse(`${field}.${key}`);
  return value as Form;
}
/** Trimmed text without control characters; undefined when it is empty and may be. */
export function text(value: unknown, field: string, max: number, min = 0): string | undefined {
  if (value === undefined || value === null) return min ? refuse(field) : undefined;
  if (typeof value !== 'string') return refuse(field);
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  if (clean.length > max || clean.length < min) return refuse(field);
  return clean || undefined;
}
export const pick = <T extends string>(value: unknown, field: string, options: readonly T[]): T => (options.includes(value as T) ? (value as T) : refuse(field));
export const flag = (value: unknown, field: string): boolean => (typeof value === 'boolean' ? value : refuse(field));
function quantity(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d{1,12}(\.\d{1,3})?$/.test(value) || !/[1-9]/.test(value)) return refuse(field);
  return value;
}
export const today = () => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10); // Kazakhstan, UTC+5
export function day(value: unknown, field: string, past: boolean): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return refuse(field);
  const at = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value || value < '2000-01-01' || value > '2100-01-01' || (past && value > today())) return refuse(field);
  return value;
}
/** Only what was given: the stored document has no empty names. */
const filled = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, x]) => x !== undefined)) as T;
export function list(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) return refuse(field);
  return value;
}

const amount = (value: unknown, field: string) => (typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value) ? value : refuse(field));
/** Where a value came from. The file itself is looked up when the research is saved: a foreign one is refused. */
function readDoc(value: unknown, field: string): Observation['doc'] {
  if (value === undefined) return undefined;
  const x = object(value, field, ['id', 'name', 'page', 'sheet', 'row']);
  if (typeof x.id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x.id)) refuse(field);
  const no = (n: unknown) => (n === undefined ? undefined : Number.isInteger(n) && Number(n) > 0 && Number(n) < 1e7 ? Number(n) : refuse(field));
  return filled({ id: x.id as string, name: text(x.name, field, 200, 1)!, page: no(x.page), sheet: text(x.sheet, field, 100), row: no(x.row) });
}
/** A percent above zero with up to two digits after the point. */
const percent = (value: unknown, field: string, most: number) => (value === undefined ? undefined : typeof value === 'string' && /^\d{1,2}(\.\d{1,2})?$/.test(value) && Number(value) > 0 && Number(value) <= most ? value : refuse(field));
function readRate(value: unknown, field: string): Observation['rate'] {
  if (value === undefined) return undefined;
  const x = object(value, field, ['value', 'date', 'source']);
  if (typeof x.value !== 'string' || !/^\d{1,6}(\.\d{1,6})?$/.test(x.value) || !/[1-9]/.test(x.value)) refuse(field);
  return { value: x.value as string, date: day(x.date, field, false), source: text(x.source, field, 200, 2)! };
}
export function readLine(row: unknown, at: string): SpecLine {
  const x = object(row, at, ['name', 'value', 'unit', 'must', 'origin', 'source', 'checkedOn', 'doc']);
  return filled({ name: text(x.name, `${at}.name`, 200, 1)!, value: text(x.value, `${at}.value`, 500) ?? '', unit: text(x.unit, `${at}.unit`, 30), must: flag(x.must, `${at}.must`),
    origin: pick(x.origin, `${at}.origin`, ['need', 'system', 'source', 'unverified'] as const), source: text(x.source, `${at}.source`, 500), checkedOn: x.checkedOn ? day(x.checkedOn, `${at}.checkedOn`, true) : undefined, doc: readDoc(x.doc, `${at}.doc`) });
}
export function readPrice(row: unknown, at: string): Observation {
  const x = object(row, at, ['kind', 'source', 'date', 'priceMinor', 'qty', 'unit', 'vat', 'delivery', 'match', 'note', 'skip', 'currency', 'validUntil', 'region', 'offered', 'deliveryMinor', 'checked', 'doc', 'rate', 'vatRate', 'discount', 'party']);
  return filled({ kind: pick(x.kind, `${at}.kind`, priceKinds), source: text(x.source, `${at}.source`, 300, 2)!, date: day(x.date, `${at}.date`, true), priceMinor: amount(x.priceMinor, `${at}.priceMinor`),
    qty: quantity(x.qty, `${at}.qty`), unit: text(x.unit, `${at}.unit`, 20, 1)!, vat: pick(x.vat, `${at}.vat`, ['included', 'excluded', 'unknown'] as const),
    delivery: pick(x.delivery, `${at}.delivery`, ['included', 'excluded', 'unknown'] as const), match: pick(x.match, `${at}.match`, ['same', 'analog', 'unknown'] as const),
    note: text(x.note, `${at}.note`, 500), skip: text(x.skip, `${at}.skip`, 300),
    // Tenge and "not looked at" are what stands without these fields, so an older research stays the same document.
    currency: x.currency === undefined || x.currency === 'KZT' ? undefined : pick(x.currency, `${at}.currency`, currencies), validUntil: x.validUntil ? day(x.validUntil, `${at}.validUntil`, false) : undefined,
    region: text(x.region, `${at}.region`, 100), offered: x.offered === undefined ? undefined : quantity(x.offered, `${at}.offered`), deliveryMinor: x.deliveryMinor === undefined ? undefined : amount(x.deliveryMinor, `${at}.deliveryMinor`),
    checked: x.checked === undefined ? undefined : x.checked === true ? true : refuse(`${at}.checked`), doc: readDoc(x.doc, `${at}.doc`),
    rate: readRate(x.rate, `${at}.rate`), vatRate: percent(x.vatRate, `${at}.vatRate`, 50), discount: percent(x.discount, `${at}.discount`, 99), party: x.party === undefined ? undefined : x.party === true ? true : refuse(`${at}.party`) });
}

export interface ResearchBody {
  need: { purpose?: string; conditions?: string; qty: string; unit: string; neededBy?: string; place?: string };
  spec: { lines: SpecLine[]; delivery?: string; kit?: string; warranty?: string; documents?: string };
  basis: Basis;
  prices: Observation[];
  /** TAP-115: absent when there are none, so a research saved before stays the same document. */
  equivalents?: Equivalent[];
}
function readEquivalents(value: unknown, lines: number): Equivalent[] | undefined {
  if (value === undefined) return undefined;
  const found = list(value, 'equivalents', MAX_EQUIVALENTS).map((row, i) => {
    const at = `equivalents.${i + 1}`;
    const x = object(row, at, ['name', 'source', 'checkedOn', 'answers']);
    const seen = new Set<number>();
    return filled({ name: text(x.name, `${at}.name`, 200, 2)!, source: text(x.source, `${at}.source`, 500), checkedOn: x.checkedOn ? day(x.checkedOn, `${at}.checkedOn`, true) : undefined,
      answers: list(x.answers, `${at}.answers`, MAX_LINES).map((answer) => {
        const a = object(answer, `${at}.answers`, ['line', 'meets', 'value', 'na']);
        const line = Number.isInteger(a.line) && Number(a.line) >= 1 && Number(a.line) <= lines && !seen.has(Number(a.line)) ? Number(a.line) : refuse(`${at}.answers`);
        seen.add(line);
        const meets = flag(a.meets, `${at}.answers`), na = a.na === undefined ? undefined : a.na === true && !meets ? (true as const) : refuse(`${at}.answers`);
        return filled({ line, meets, value: text(a.value, `${at}.answers`, 200, meets || na ? 0 : 1), na }); // "differs" without a word on how helps nobody
      }) });
  });
  return found.length ? found : undefined;
}
export function readResearch(input: unknown, saved: boolean) {
  const form = object(input, 'body', ['title', 'categoryCode', 'context', 'need', 'spec', 'basis', 'prices', 'equivalents', ...(saved ? ['revision'] : [])]);
  const need = object(form.need, 'need', ['purpose', 'conditions', 'qty', 'unit', 'neededBy', 'place']);
  const spec = object(form.spec, 'spec', ['lines', 'delivery', 'kit', 'warranty', 'documents']);
  const basis = object(form.basis, 'basis', ['vat', 'delivery', 'maxAgeDays']);
  if (!Number.isInteger(basis.maxAgeDays) || Number(basis.maxAgeDays) < 1 || Number(basis.maxAgeDays) > 1095) refuse('maxAgeDays');
  const body: ResearchBody = {
    need: filled({ purpose: text(need.purpose, 'purpose', 2000), conditions: text(need.conditions, 'conditions', 2000), qty: quantity(need.qty, 'qty'),
      unit: text(need.unit, 'unit', 20, 1)!, neededBy: need.neededBy ? day(need.neededBy, 'neededBy', false) : undefined, place: text(need.place, 'place', 200) }),
    spec: filled({
      lines: list(spec.lines, 'spec', MAX_LINES).map((row, i) => readLine(row, `spec.${i + 1}`)),
      delivery: text(spec.delivery, 'delivery', 1000), kit: text(spec.kit, 'kit', 1000), warranty: text(spec.warranty, 'warranty', 1000), documents: text(spec.documents, 'documents', 1000),
    }),
    basis: { vat: pick(basis.vat, 'vat', ['included', 'excluded'] as const), delivery: pick(basis.delivery, 'delivery', ['included', 'excluded'] as const), maxAgeDays: Number(basis.maxAgeDays) },
    prices: list(form.prices, 'prices', MAX_PRICES).map((row, i) => readPrice(row, `prices.${i + 1}`)),
  };
  const equivalents = readEquivalents(form.equivalents, body.spec.lines.length);
  if (equivalents) body.equivalents = equivalents;
  return { title: text(form.title, 'title', 200, 3)!, categoryCode: text(form.categoryCode, 'categoryCode', 60, 1)!, context: pick(form.context, 'context', contexts), body,
    revision: saved ? (Number.isInteger(form.revision) ? Number(form.revision) : refuse('revision')) : null };
}
export function count(body: ResearchBody, category: string) {
  const counted = countRange(body.prices, body.basis, body.need, today());
  const equivalents = body.equivalents && compareEquivalents(body.spec.lines, body.equivalents);
  const warnings = [...findWarnings(body), ...checkSpecification(body.spec.lines, category)];
  return { ...counted, summary: summarize(body, counted, today(), warnings), warnings, lines: body.spec.lines.map(lineState),
    ...(equivalents ? { equivalents, verdicts: equivalentVerdicts(body.spec.lines, body.equivalents!, equivalents) } : {}) };
}
export const one = async <T>(client: PoolClient, call: string, values: unknown[]): Promise<T> => (await client.query<{ x: T }>(`SELECT public.${call} AS x`, values)).rows[0].x;
/** A place in a document may only name a document of this research, or one that was named before and has been removed since. */
export async function checkDocuments(client: PoolClient, id: string | null, body: ResearchBody) {
  const named = [...body.prices, ...body.spec.lines].flatMap((x) => (x.doc ? [x.doc.id] : []));
  if (!named.length) return;
  if (!id) refuse('doc');
  const [there, before] = [await one<Array<{ id: string }>>(client, 'research_documents_of($1)', [id]), await one<Saved>(client, 'research_read($1)', [id])];
  const known = new Set([...there.map((x) => x.id), ...[...before.body.prices, ...before.body.spec.lines].flatMap((x) => (x.doc ? [x.doc.id] : []))]);
  if (named.some((x) => !known.has(x))) refuse('doc');
}
export async function readSaved(client: PoolClient, id: string) {
  const found = await one<Saved>(client, 'research_read($1)', [id]);
  return { ...found, result: count(found.body, found.categoryCode), documents: await one<unknown[]>(client, 'research_documents_of($1)', [id]) };
}

export interface Saved { id: string; title: string; categoryCode: string; context: string; body: ResearchBody; revision: number }
