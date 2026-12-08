import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { zipSync } from 'fflate';
import { fromBuffer, type Entry, type ZipFile } from 'yauzl';
import { readProduct } from './product-input';
import type { ProductInput } from './products.service';

const maxFileSize = 64 * 1024;
const maxExpandedSize = 4 * 1024 * 1024;
const maxRows = 500;
const maxColumns = 32;
const titles = new Map([
  ['sku', 'sku'], ['артикул', 'sku'],
  ['name', 'name'], ['название', 'name'],
  ['description', 'description'], ['описание', 'description'],
  ['price', 'price'], ['цена', 'price'], ['цена, ₸', 'price'],
  ['stock', 'stock'], ['остаток', 'stock'],
]);

type ImportRow = { row: number; product: ProductInput } | { row: number; error: string };
let activeParses = 0;

function openZip(buffer: Buffer): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (error, zip) => {
      if (error) reject(error);
      else resolve(zip);
    });
  });
}

function readEntry(zip: ZipFile, entry: Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error) reject(error);
      else resolve(stream);
    });
  });
}

async function checkedZip(buffer: Buffer) {
  const zip = await openZip(buffer);
  try {
    const parts: Record<string, Uint8Array> = Object.create(null);
    const names = new Set<string>();
    let bytes = 0;
    if (zip.entryCount > 128) throw new Error('Too many archive entries');
    await new Promise<void>((resolve, reject) => {
      zip.once('end', resolve);
      zip.once('error', reject);
      zip.on('entry', (entry: Entry) => {
        void (async () => {
          if (names.has(entry.fileName)) throw new Error('Duplicate archive entry');
          names.add(entry.fileName);
          bytes += entry.uncompressedSize;
          if (bytes > maxExpandedSize) throw new Error('Archive is too large');
          if (/\.(xml|rels)$/i.test(entry.fileName)) {
            const stream = await readEntry(zip, entry);
            const chunks: Buffer[] = [];
            for await (const chunk of stream) chunks.push(Buffer.from(chunk));
            const content = Buffer.concat(chunks);
            const xml = content.toString('utf8');
            if (xml.includes('\0') || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
              throw new Error('Unsupported XML');
            }
            if (/^xl\/worksheets\/[^/]+\.xml$/i.test(entry.fileName)) {
              checkWorksheet(xml);
            }
            parts[entry.fileName] = content;
          }
          zip.readEntry();
        })().catch(reject);
      });
      zip.readEntry();
    });
    if (!parts['xl/workbook.xml'] || !parts['[Content_Types].xml']) throw new Error('Not an XLSX workbook');
    return zipSync(parts, { level: 0 });
  } finally {
    zip.close();
  }
}

function checkWorksheet(xml: string) {
  let rows = 0;
  let cells = 0;
  for (const [, tag, attrs] of xml.matchAll(/<(?:[\w.-]+:)?(row|c|dimension)(?=[\s/>])([^>]*?)>/g)) {
    if (tag === 'row' && ++rows > maxRows + 1) throw new Error('Too many rows');
    if (tag === 'c' && ++cells > (maxRows + 1) * maxColumns) throw new Error('Too many cells');
    const reference = /(?:^|\s)(?:r|ref)\s*=\s*(['"])(.*?)\1/.exec(attrs)?.[2];
    if (!reference) continue;
    for (const value of reference.split(':')) {
      const match = /^(?:([A-Z]+))?([1-9]\d*)$/.exec(value);
      if (!match || Number(match[2]) > maxRows + 1) throw new Error('Unsupported row reference');
      const column = [...(match[1] ?? '')].reduce((index, char) => index * 26 + char.charCodeAt(0) - 64, 0);
      if (column > maxColumns) throw new Error('Too many columns');
    }
  }
}

function priceInTiyn(value: unknown) {
  const decimal = typeof value === 'string' && /^(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!decimal) throw new BadRequestException('Цена должна быть в тенге с точностью до двух знаков.');
  return String(BigInt(decimal[1]) * 100n + BigInt((decimal[2] ?? '').padEnd(2, '0')));
}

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
        priceMinor: priceInTiyn(value('price')),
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
  if (activeParses >= 2) throw new ServiceUnavailableException('Повторите импорт через несколько секунд.');
  activeParses++;
  let sheet: unknown[][];
  try {
    const { readSheet } = await import('read-excel-file/node');
    const sanitized = await checkedZip(buffer);
    sheet = await readSheet(Buffer.from(sanitized), 1, { trim: false, parseNumber: (number) => number });
    if (sheet.length > maxRows + 1 || sheet.some((row) => row.length > maxColumns)) {
      throw new Error('Worksheet limit exceeded');
    }
  } catch {
    throw new BadRequestException('Не удалось прочитать XLSX. Проверьте формат и лимит в 500 строк и 32 столбца.');
  } finally {
    activeParses--;
  }
  return { digest: createHash('sha256').update(buffer).digest('hex'), rows: mapRows(sheet) };
}
