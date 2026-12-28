import { ServiceUnavailableException } from '@nestjs/common';
import sharp from 'sharp';
import { readArchive, readWorkbookSheets } from '../../xlsx-reader';
import { DocumentError, type Line } from './lines';
import { pdfPages, pdfPicture, readPdf } from './pdf-text';

// TAP-118: an uploaded file to lines of text. The type is taken from the bytes, never from the name or from what the browser says.
export const MAX_FILE = 4 * 1024 * 1024; // the hosting of the demo takes no more in one request
const MAX_LINES = 5000, MAX_CELL = 1000;
export type DocumentType = 'pdf' | 'xlsx' | 'csv' | 'docx' | 'image';
export interface ReadDocument {
  type: DocumentType;
  /** What is kept: the file as it came, or the picture written anew without the data of the camera. */
  content: Buffer;
  lines: Line[];
  /** 'scan': no text inside, a person has to look; 'cut': only the beginning was read. */
  notes: Array<'scan' | 'cut' | 'unreadable'>;
  /** How many pages of a scan can be shown as pictures and recognised in the browser. */
  pages?: number;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const plain = (text: string) => text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|amp|quot|apos));/gi, (_, hex: string, dec: string, name: string) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = hex ? parseInt(hex, 16) : Number(dec);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

/** The body of a Word file: paragraphs, and tables row by row. Deleted text, comments and fields are not text of the document. */
export function docxLines(xml: string): Line[] {
  const lines: Line[] = [];
  let paragraph = '', cell: string[] = [], row: string[] = [], depth = 0, no = 0;
  const push = (cells: string[], table: boolean) => { no += 1; if (cells.some(Boolean)) lines.push({ row: no, cells, ...(table ? { table } : {}) }); };
  for (const [, end, tag, , text] of xml.matchAll(/<(\/?)w:(p|tr|tc|tbl|tab|br|cr|t)(?=[\s/>])([^>]*)>([^<]*)/g)) {
    if (tag === 't') { if (!end) paragraph += plain(text); } else if (tag === 'tab' || tag === 'br' || tag === 'cr') paragraph += tag === 'tab' ? '\t' : ' ';
    else if (tag === 'tbl') depth += end ? -1 : 1;
    else if (tag === 'p' && end) {
      const clean = paragraph.trim();
      if (depth > 0) { if (clean) cell.push(clean.replace(/\s+/g, ' ')); } else push(clean.split('\t').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean), false);
      paragraph = '';
    } else if (depth === 1 && tag === 'tc' && end) { row.push(cell.join(' ')); cell = []; } else if (depth === 1 && tag === 'tr' && end) { push(row, true); row = []; }
  }
  return lines;
}

/** Cells of a CSV file: the separator is the one its first lines use most; quotes may hold a separator and a new line. */
export function csvLines(bytes: Buffer): Line[] {
  let source: string;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) source = new TextDecoder('utf-16le').decode(bytes);
  else try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { source = new TextDecoder('windows-1251').decode(bytes); }
  source = source.replace(/^\ufeff/, '');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000e-\u001f]/.test(source)) throw new DocumentError('type');
  const start = source.slice(0, 4000);
  const separator = ([';', '\t', ','] as const).map((x) => [x, start.split(x).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [[]];
  let cell = '', quoted = false;
  const close = () => { rows.at(-1)!.push(cell.replace(/\s+/g, ' ').trim()); cell = ''; };
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (quoted) { if (c !== '"') cell += c; else if (source[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; } else if (c === separator) close();
    else if (c === '\n') { close(); if (rows.length > MAX_LINES) break; rows.push([]); } else cell += c;
  }
  close();
  return rows.map((cells, i) => ({ row: i + 1, cells, table: true }));
}
const cellText = (value: unknown) => (value instanceof Date ? value.toISOString().slice(0, 10) : value === null || value === undefined ? ''
  : typeof value === 'number' ? String(Number(value.toPrecision(15))) : String(value)).replace(/\s+/g, ' ').trim();

/** One page of a scanned PDF as a picture of our own making; null when it cannot be shown. */
export async function scannedPage(buffer: Buffer, page: number): Promise<Buffer | null> {
  const found = pdfPicture(buffer, page);
  if (!found) return null;
  const { jpeg, dots, turn } = found;
  try {
    return await sharp(jpeg ?? dots!.data, { limitInputPixels: 40_000_000, ...(dots ? { raw: { width: dots.width, height: dots.height, channels: dots.channels } } : {}) }).rotate(turn)
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).toColourspace('srgb').jpeg({ quality: 85 }).toBuffer();
  } catch { return null; }
}

let busy = 0;
export async function readDocument(buffer: Buffer): Promise<ReadDocument> {
  if (buffer.length > MAX_FILE) throw new DocumentError('big');
  if (busy >= 3) throw new ServiceUnavailableException('Documents are being read');
  busy += 1;
  try {
    const found = await open(buffer);
    const cut = found.lines.length > MAX_LINES;
    const lines = found.lines.slice(0, MAX_LINES).map((x) => ({ ...x, cells: x.cells.slice(0, 60).map((c) => c.slice(0, MAX_CELL)) }));
    return { ...found, lines, notes: cut && !found.notes.includes('cut') ? [...found.notes, 'cut'] : found.notes };
  } finally { busy -= 1; }
}
async function open(buffer: Buffer): Promise<ReadDocument> {
  const starts = (...bytes: number[]) => bytes.every((x, i) => buffer[i] === x);
  if (buffer.subarray(0, 1024).includes('%PDF-')) {
    const { lines, cut, unreadable } = readPdf(buffer);
    const letters = lines.reduce((sum, x) => sum + x.cells.join('').length, 0);
    const blind = unreadable || letters < 20, pages = blind && pdfPicture(buffer, 1) ? Math.min(pdfPages(buffer), 20) : 0;
    return { type: 'pdf', content: buffer, ...(pages ? { pages } : {}), lines: unreadable ? [] : lines, notes: [...(unreadable ? ['unreadable' as const] : letters < 20 ? ['scan' as const] : []), ...(cut ? ['cut' as const] : [])] };
  }
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) throw new DocumentError('old'); // .doc and .xls, or a file under a password
  if (/^ftyp(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(buffer.toString('latin1', 4, 12))) throw new DocumentError('heic');
  if (starts(0x50, 0x4b)) return archive(buffer);
  if (starts(0xff, 0xd8, 0xff) || starts(0x89, 0x50, 0x4e, 0x47) || (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP')) {
    try {
      const picture = sharp(buffer, { limitInputPixels: 40_000_000, failOn: 'warning' });
      if (((await picture.metadata()).pages ?? 1) > 1) throw new Error('Animated');
      const content = await picture.autoOrient().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer();
      return { type: 'image', content, lines: [], notes: ['scan'] };
    } catch { throw new DocumentError('broken'); }
  }
  if (buffer.subarray(0, 4096).includes(0) && !starts(0xff, 0xfe)) throw new DocumentError('type');
  const lines = csvLines(buffer);
  // A page, a script or a letter is not a table: something has to stand in columns.
  if (lines.filter((x) => x.cells.length > 1).length < 2 || /^\s*<(!doctype|html|\?xml|svg|script)/i.test(buffer.toString('latin1', 0, 200))) throw new DocumentError('type');
  return { type: 'csv', content: buffer, lines: lines.filter((x) => x.cells.some(Boolean)), notes: [] };
}
async function archive(buffer: Buffer): Promise<ReadDocument> {
  let parts: Record<string, Uint8Array>;
  try { parts = await readArchive(buffer, 25_000_000); } catch { throw new DocumentError('broken'); }
  if (Object.keys(parts).some((x) => /vbaProject/i.test(x))) throw new DocumentError('type'); // a macro has nothing to do in an offer
  if (parts['word/document.xml']) return { type: 'docx', content: buffer, lines: docxLines(Buffer.from(parts['word/document.xml']).toString('utf8')), notes: [] };
  if (!parts['xl/workbook.xml']) throw new DocumentError('type');
  try {
    const sheets = await readWorkbookSheets(buffer, { maxExpandedSize: 25_000_000, maxRows: 3000, maxColumns: 60 });
    return { type: 'xlsx', content: buffer, notes: sheets.length > 5 ? ['cut'] : [], lines: sheets.slice(0, 5).flatMap(({ sheet, data }) => data.map((row, i) => ({ sheet, row: i + 1, cells: row.map(cellText), table: true })).filter((x) => x.cells.some(Boolean))) };
  } catch (error) {
    if (error instanceof ServiceUnavailableException) throw error;
    throw new DocumentError('broken');
  }
}
