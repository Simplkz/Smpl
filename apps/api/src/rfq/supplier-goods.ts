import { day, flag, list, object, pick, refuse, text } from '../research/research-body';

// TAP-190 (ADR 0026): what a page sends as the supplier's own list of goods, as a draft of an offer and as a paper of the company, read strictly.
// Nothing is filled in here: a price, a stock or a time that was not named stays unnamed.
export const MAX_ROWS = 500;
export const PAPERS = ['certificate', 'license', 'official', 'maker', 'other'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const none = (value: unknown) => value === undefined || value === null || value === '';

export interface GoodsRow { id?: string; name: string; maker?: string; model?: string; article?: string; specs?: string; unit: string; priceMinor?: string; vatIncluded?: boolean; stock?: string; leadDays?: number; document?: string; fresh?: boolean }

export function readGoods(input: unknown): GoodsRow[] {
  const rows = list(object(input, 'body', ['items']).items, 'items', MAX_ROWS);
  if (!rows.length) refuse('items');
  return rows.map((row, i) => {
    const at = `items.${i + 1}`, x = object(row, at, ['id', 'name', 'maker', 'model', 'article', 'specs', 'unit', 'priceMinor', 'vatIncluded', 'stock', 'leadDays', 'document', 'fresh']);
    const words = (key: 'maker' | 'model' | 'article' | 'document' | 'specs', most: number) => { const value = text(x[key], `${at}.${key}`, most); return value ? { [key]: value } : {}; };
    if (!none(x.id) && !(typeof x.id === 'string' && UUID.test(x.id))) refuse(`${at}.id`);
    if (typeof x.unit !== 'string' || !/^[a-z0-9_]{1,20}$/.test(x.unit)) refuse(`${at}.unit`);
    if (!none(x.priceMinor) && !(typeof x.priceMinor === 'string' && /^[1-9]\d{0,14}$/.test(x.priceMinor))) refuse(`${at}.priceMinor`);
    if (!none(x.stock) && !(typeof x.stock === 'string' && /^\d{1,12}(\.\d{1,3})?$/.test(x.stock))) refuse(`${at}.stock`);
    if (!none(x.leadDays) && !(Number.isInteger(x.leadDays) && Number(x.leadDays) >= 0 && Number(x.leadDays) <= 365)) refuse(`${at}.leadDays`);
    return { ...(none(x.id) ? {} : { id: x.id as string }), name: text(x.name, `${at}.name`, 300, 1)!, ...words('maker', 120), ...words('model', 120), ...words('article', 120), ...words('specs', 2000), unit: x.unit as string,
      ...(none(x.priceMinor) ? {} : { priceMinor: x.priceMinor as string }), ...(none(x.vatIncluded) ? {} : { vatIncluded: flag(x.vatIncluded, `${at}.vatIncluded`) }), ...(none(x.stock) ? {} : { stock: x.stock as string }),
      ...(none(x.leadDays) ? {} : { leadDays: x.leadDays as number }), ...words('document', 200), ...(none(x.fresh) ? {} : { fresh: flag(x.fresh, `${at}.fresh`) }) };
  });
}

/** An unfinished form as it was typed: text, marks and lists only, no deeper than the form is. What is wrong in it is said when it is sent. */
export function readDraft(input: unknown): { revision: number; body: string } {
  const { revision, body } = object(input, 'body', ['revision', 'body']);
  if (!Number.isInteger(revision) || Number(revision) < 1) refuse('revision');
  const plain = (value: unknown, depth: number): boolean => value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length <= 4000 && !value.includes('\0'))
    || (depth > 0 && typeof value === 'object' && (Array.isArray(value) ? value.length <= 200 && value.every((x) => plain(x, depth - 1)) : Object.entries(value as object).length <= 60 && Object.entries(value as object).every(([key, x]) => key.length <= 40 && plain(x, depth - 1))));
  if (body === null || typeof body !== 'object' || Array.isArray(body) || !plain(body, 5)) refuse('body');
  const written = JSON.stringify(body);
  return Buffer.byteLength(written) > 150_000 ? refuse('body') : { revision: revision as number, body: written };
}

/** A paper: whose goods it speaks for has to be named when it says "official representative" or "maker". */
export function readPaper(input: unknown) {
  const x = object(input ?? {}, 'body', ['kind', 'title', 'brand', 'validUntil']), kind = pick(x.kind, 'kind', PAPERS), brand = text(x.brand, 'brand', 120) ?? null;
  if (!brand && (kind === 'official' || kind === 'maker')) refuse('brand');
  return { kind, title: text(x.title, 'title', 200, 2)!, brand, validUntil: none(x.validUntil) ? null : day(x.validUntil, 'validUntil', false) };
}
