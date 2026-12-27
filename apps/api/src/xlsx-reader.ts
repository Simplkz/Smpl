import { ServiceUnavailableException } from '@nestjs/common';
import type { Readable } from 'node:stream';
import { zipSync } from 'fflate';
import { fromBuffer, type Entry, type ZipFile } from 'yauzl';

// The first sheet of an uploaded XLSX as rows of cells. The archive is checked before it is read: size when unpacked, number of
// entries, no DTD or entities, rows and columns within the limits. Formulas are never evaluated: only stored values are read.
export interface WorkbookLimits { maxExpandedSize: number; maxRows: number; maxColumns: number }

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

/** The XML parts of an archive, each checked: size when unpacked, number and names of entries, no DTD or entities. */
export async function readArchive(buffer: Buffer, maxExpandedSize: number, check?: (name: string, xml: string) => void) {
  const zip = await openZip(buffer);
  try {
    const parts: Record<string, Uint8Array> = Object.create(null);
    const names = new Set<string>();
    let bytes = 0;
    if (zip.entryCount > 400) throw new Error('Too many archive entries');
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
            check?.(entry.fileName, xml);
            parts[entry.fileName] = content;
          } else if (/vbaProject/i.test(entry.fileName)) parts[entry.fileName] = Buffer.alloc(0); // only that it is there
          zip.readEntry();
        })().catch(reject);
      });
      zip.readEntry();
    });
    return parts;
  } finally {
    zip.close();
  }
}

async function checkedZip(buffer: Buffer, limits: WorkbookLimits) {
  const parts = await readArchive(buffer, limits.maxExpandedSize, (name, xml) => {
    if (/^xl\/worksheets\/[^/]+\.xml$/i.test(name)) checkWorksheet(xml, limits);
  });
  if (!parts['xl/workbook.xml'] || !parts['[Content_Types].xml']) throw new Error('Not an XLSX workbook');
  return zipSync(parts, { level: 0 });
}

function checkWorksheet(xml: string, { maxRows, maxColumns }: WorkbookLimits) {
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

/** Every sheet with its name; the same checks as for one. */
export async function readWorkbookSheets(buffer: Buffer, limits: WorkbookLimits): Promise<Array<{ sheet: string; data: unknown[][] }>> {
  if (activeParses >= 2) throw new ServiceUnavailableException('Повторите импорт через несколько секунд.');
  activeParses++;
  try {
    const { default: readFile } = await import('read-excel-file/node');
    return (await readFile(Buffer.from(await checkedZip(buffer, limits)))) as Array<{ sheet: string; data: unknown[][] }>;
  } finally {
    activeParses--;
  }
}

/** Throws a plain Error for a file that cannot be read, and 503 when two files are being read already. */
export async function readWorkbook(buffer: Buffer, limits: WorkbookLimits): Promise<unknown[][]> {
  if (activeParses >= 2) throw new ServiceUnavailableException('Повторите импорт через несколько секунд.');
  activeParses++;
  try {
    const { readSheet } = await import('read-excel-file/node');
    const sanitized = await checkedZip(buffer, limits);
    const sheet: unknown[][] = await readSheet(Buffer.from(sanitized), 1, { trim: false, parseNumber: (number) => number });
    if (sheet.length > limits.maxRows + 1 || sheet.some((row) => row.length > limits.maxColumns)) {
      throw new Error('Worksheet limit exceeded');
    }
    return sheet;
  } finally {
    activeParses--;
  }
}
