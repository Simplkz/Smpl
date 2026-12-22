import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { readCsv } from '../csv-reader';
import { readWorkbook } from '../xlsx-reader';

// A seller's price list as an XLSX or CSV file. This only turns cells into the fields of a listing; whether they are right is decided
// by ws_import in the database, by the same rules as for a listing entered by hand.
export const importTypes = ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'];
export const maxImportSize = 512 * 1024;
export const maxImportRows = 1000;

export const importFields = ['sku', 'gtin', 'brand', 'nameRu', 'nameKk', 'categoryCode', 'sellUnit', 'packSize', 'baseUnit',
  'minQty', 'orderMultiple', 'availability', 'price'] as const;
type Field = (typeof importFields)[number];
const required: Field[] = ['sku', 'nameRu', 'sellUnit', 'price'];

const titles = new Map<string, Field>(Object.entries({
  sku: 'sku', 'артикул': 'sku', 'код': 'sku', 'код товара': 'sku',
  gtin: 'gtin', ean: 'gtin', barcode: 'gtin', 'штрихкод': 'gtin', 'штрих-код': 'gtin',
  brand: 'brand', 'бренд': 'brand', 'торговая марка': 'brand',
  name: 'nameRu', 'название': 'nameRu', 'наименование': 'nameRu', 'товар': 'nameRu', 'название (рус)': 'nameRu',
  'атауы': 'nameKk', 'название (каз)': 'nameKk',
  category: 'categoryCode', 'категория': 'categoryCode', 'санаты': 'categoryCode', 'санат': 'categoryCode',
  unit: 'sellUnit', 'единица': 'sellUnit', 'единица продажи': 'sellUnit', 'ед.': 'sellUnit', 'ед. изм.': 'sellUnit', 'өлшем бірлігі': 'sellUnit',
  'pack size': 'packSize', 'в упаковке': 'packSize', 'штук в упаковке': 'packSize', 'қаптамада': 'packSize',
  'base unit': 'baseUnit', 'единица внутри': 'baseUnit',
  'min qty': 'minQty', 'минимум': 'minQty', 'минимальное количество': 'minQty', 'ең аз саны': 'minQty',
  multiple: 'orderMultiple', 'кратность': 'orderMultiple', 'еселік': 'orderMultiple',
  availability: 'availability', 'наличие': 'availability', 'бар-жоғы': 'availability',
  price: 'price', 'цена': 'price', 'цена, ₸': 'price', 'цена, тг': 'price', 'бағасы': 'price', 'бағасы, ₸': 'price',
} satisfies Record<string, Field>));

const availability = new Map(Object.entries({
  in_stock: 'in_stock', 'в наличии': 'in_stock', 'есть': 'in_stock', 'бар': 'in_stock',
  to_order: 'to_order', 'под заказ': 'to_order', 'тапсырыспен': 'to_order',
  unavailable: 'unavailable', 'нет': 'unavailable', 'нет в наличии': 'unavailable', 'жоқ': 'unavailable',
}));

// How units are written in real price lists; the names from the database come first. A dot at the end is ignored.
const unitWords = new Map(Object.entries({
  'штука': 'pcs', 'штук': 'pcs', 'штуки': 'pcs', 'упак': 'pack', 'упаковка': 'pack', 'пачка': 'pack', 'пач': 'pack', 'қап': 'pack',
  'метр': 'm', 'пог. м': 'm', 'п.м': 'm', 'кв.м': 'm2', 'кв. м': 'm2', 'м2': 'm2', 'килограмм': 'kg',
}));

export interface ImportOptions {
  /** Which column holds which field, when the headers are not recognised: {price: 3}. */
  columns?: Record<string, number>;
  category?: string;
}
export interface Dictionaries { categories: Map<string, string>; units: Map<string, string> }
export type ImportRow = { row: number; item: Record<string, string | null> } | { row: number; error: { field: string; reason: string } };

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value).trim());
const key = (value: unknown) => text(value).toLowerCase().replace(/\s+/g, ' ');

/** "1 250,50" as tiyn, or null. Spaces between thousands are how price lists are written here. */
export function priceInTiyn(value: string): string | null {
  const match = /^(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d{1,12})(?:[.,](\d{1,2}))?$/.exec(value.replace(/\s*(?:₸|тг\.?)$/i, ''));
  return match && String(BigInt(match[1].replace(/\D/g, '')) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')));
}

export async function readPriceList(file: unknown, options: ImportOptions, dictionaries: Dictionaries) {
  if (!Buffer.isBuffer(file) || !file.length) throw new BadRequestException({ message: 'Invalid field', field: 'file', reason: 'empty', statusCode: 400 });
  let sheet: unknown[][];
  try {
    // The content decides, not the name: every XLSX is a ZIP archive.
    sheet = file.subarray(0, 2).toString('latin1') === 'PK'
      ? await readWorkbook(file, { maxExpandedSize: 16 * 1024 * 1024, maxRows: maxImportRows, maxColumns: 32 })
      : readCsv(file, { maxRows: maxImportRows, maxColumns: 32 }, (cells) => cells.filter((title) => titles.has(key(title))).length);
  } catch (error) {
    if (error instanceof ServiceUnavailableException) throw error;
    throw new BadRequestException({ message: 'Invalid field', field: 'file', reason: 'unreadable', statusCode: 400 });
  }
  const [header = [], ...data] = sheet;
  const columns = new Map<Field, number>();
  header.forEach((title, index) => {
    const field = titles.get(key(title));
    if (field && !columns.has(field)) columns.set(field, index);
  });
  for (const [field, index] of Object.entries(options.columns ?? {})) columns.set(field as Field, index);
  const missing: string[] = required.filter((field) => !columns.has(field));
  if (!columns.has('categoryCode') && !options.category) missing.push('categoryCode');
  const found = { headers: header.map(text), columns: Object.fromEntries(columns), missing };
  if (missing.length) return { ...found, digest: null, rows: [] as ImportRow[] };

  const seen = new Set<string>();
  const rows: ImportRow[] = [];
  data.forEach((cells, index) => {
    if (cells.every((value) => text(value) === '')) return;
    const row = index + 2;
    const cell = (field: Field) => (columns.has(field) ? text(cells[columns.get(field) as number]) : '');
    const wrong = (field: string, reason: string) => rows.push({ row, error: { field, reason } });
    // A price list says what is on sale now, so its goods become active.
    const item: Record<string, string | null> = { status: 'active' };
    for (const field of ['sku', 'gtin', 'brand', 'nameRu', 'nameKk'] as const) if (columns.has(field)) item[field] = cell(field) || null;
    if (!item.sku) return wrong('sku', 'required');
    if (seen.has(item.sku.toUpperCase())) return wrong('sku', 'repeated');
    seen.add(item.sku.toUpperCase());
    for (const field of ['packSize', 'minQty', 'orderMultiple'] as const) if (cell(field)) item[field] = cell(field).replace(',', '.');
    const category = cell('categoryCode') ? dictionaries.categories.get(key(cell('categoryCode'))) : options.category;
    if (!category) return wrong('categoryCode', cell('categoryCode') ? 'unknown' : 'required');
    item.categoryCode = category;
    for (const field of ['sellUnit', 'baseUnit'] as const) {
      if (!cell(field)) continue;
      const word = key(cell(field)).replace(/\.$/, '');
      const unit = dictionaries.units.get(word) ?? unitWords.get(word);
      if (!unit) return wrong(field, 'unknown');
      item[field] = unit;
    }
    if (!item.sellUnit) return wrong('sellUnit', 'required');
    if (cell('availability')) {
      const state = availability.get(key(cell('availability')));
      if (!state) return wrong('availability', 'unknown');
      item.availability = state;
    }
    item.basePriceMinor = priceInTiyn(cell('price'));
    if (!item.basePriceMinor || item.basePriceMinor === '0') return wrong('price', cell('price') ? 'number' : 'required');
    rows.push({ row, item });
  });
  if (!rows.length) throw new BadRequestException({ message: 'Invalid field', field: 'file', reason: 'empty', statusCode: 400 });
  return { ...found, digest: createHash('sha256').update(file).digest(), rows };
}
