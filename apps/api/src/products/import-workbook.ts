import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { readWorkbook } from '../xlsx-reader';
import { readPriceInTiyn, readProduct } from './product-input';
import type { ProductInput } from './products.service';

const maxFileSize = 64 * 1024;
const maxExpandedSize = 4 * 1024 * 1024;
const maxRows = 500;
const maxColumns = 32;
const titles = new Map([
  ['sku', 'sku'], ['артикул', 'sku'],
  ['name', 'name'], ['название', 'name'], ['атауы', 'name'],
  ['description', 'description'], ['описание', 'description'], ['сипаттамасы', 'description'],
  ['price', 'price'], ['цена', 'price'], ['цена, ₸', 'price'], ['бағасы', 'price'], ['бағасы, ₸', 'price'],
  ['stock', 'stock'], ['остаток', 'stock'], ['қалдық', 'stock'],
]);

type ImportRow = { row: number; product: ProductInput } | { row: number; error: string };

function mapRows(sheet: unknown[][]): ImportRow[] {
  const [header = [], ...data] = sheet;
  const columns = new Map<string, number>();
  header.forEach((value, index) => {
    const field = typeof value === 'string' && titles.get(value.trim().toLowerCase());
    if (!field) return;
    if (columns.has(field)) throw new BadRequestException('Обнаружен повторяющийся заголовок столбца.');
    columns.set(field, index);
  });
  if (['sku', 'name', 'price', 'stock'].some((field) => !columns.has(field))) {
    throw new BadRequestException('Укажите заголовки «Артикул», «Название», «Цена» и «Остаток» в первой строке.');
  }

  const seen = new Set<string>();
  const rows: ImportRow[] = [];
  data.forEach((cells, index) => {
    if (cells.every((value) => value === null || value === undefined || value === '')) return;
    const row = index + 2;
    const value = (field: string) => cells[columns.get(field) ?? -1];
    try {
      const stock = value('stock');
      if (typeof stock !== 'string' || !/^\d+$/.test(stock.trim()) || Number(stock) > 2147483647) {
        throw new BadRequestException('Остаток должен быть целым числом от 0 до 2 147 483 647.');
      }
      const product = readProduct({
        sku: value('sku'),
        name: value('name'),
        description: value('description') ?? '',
        priceMinor: readPriceInTiyn(value('price')),
        stock: Number(stock),
      });
      if (seen.has(product.sku)) throw new BadRequestException('Артикул повторяется в этом файле.');
      seen.add(product.sku);
      rows.push({ row, product });
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      rows.push({ row, error: error.message });
    }
  });
  if (!rows.length) throw new BadRequestException('В файле нет строк с товарами.');
  return rows;
}

export async function parseImport(value: unknown) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxFileSize / 3) * 4 ||
      value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new BadRequestException('Выберите файл XLSX до 64 КиБ.');
  }
  const buffer = Buffer.from(value, 'base64');
  if (!buffer.length || buffer.length > maxFileSize || buffer.toString('base64') !== value) {
    throw new BadRequestException('Выберите файл XLSX до 64 КиБ.');
  }
  let sheet: unknown[][];
  try {
    sheet = await readWorkbook(buffer, { maxExpandedSize, maxRows, maxColumns });
  } catch (error) {
    if (error instanceof ServiceUnavailableException) throw error;
    throw new BadRequestException('Не удалось прочитать XLSX. Проверьте формат и лимит в 500 строк и 32 столбца.');
  }
  return { digest: createHash('sha256').update(buffer).digest('hex'), rows: mapRows(sheet) };
}
