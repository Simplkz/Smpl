import { strToU8, zipSync } from 'fflate';
import type { DocumentLanguage } from '../document-language';
import type { Block, Cell, Passport } from './passport';
import { money, texts } from './report';

// TAP-118: the passport as PDF, Excel and Word. All texts are written as texts, so nothing in a research becomes a formula, a field or
// a link. The same version gives the same bytes: no clock and no random numbers inside.
const shown = (cell: Cell) => (typeof cell === 'string' ? cell : money(cell.n));
// eslint-disable-next-line no-control-regex
const xml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]!);
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const OFFICE = 'http://schemas.openxmlformats.org';
const pack = (parts: Record<string, string>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, strToU8(HEAD + text)])), { mtime: new Date(1980, 0, 1) }));
const types = (parts: Array<[string, string]>) => `<Types xmlns="${OFFICE}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>${parts.map(([name, type]) => `<Override PartName="${name}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join('')}</Types>`;
const links = (all: Array<[string, string]>) => `<Relationships xmlns="${OFFICE}/package/2006/relationships">${all.map(([type, to], i) => `<Relationship Id="rId${i + 1}" Type="${OFFICE}/officeDocument/2006/relationships/${type}" Target="${to}"/>`).join('')}</Relationships>`;

export function passportXlsx(x: Passport): Buffer {
  const letter = (i: number) => (i < 26 ? '' : String.fromCharCode(64 + Math.floor(i / 26))) + String.fromCharCode(65 + (i % 26));
  // Styles: 0 text, 1 title, 2 heading, 3 table head, 4 table cell, 5 amount, 6 muted.
  const sheets = x.sheets.map((name, n) => {
    const rows: string[] = [], merged: string[] = [];
    let wide = 6;
    const widths: number[] = [];
    const put = (cells: Cell[], style: number, whole = false) => {
      const r = rows.length + 1;
      if (whole) merged.push(`A${r}:F${r}`);
      const lines = whole ? Math.ceil(shown(cells[0]).length / 105) : 1;
      rows.push(`<row r="${r}"${lines > 1 ? ` ht="${lines * 15}" customHeight="1"` : ''}>${cells.map((cell, i) => (typeof cell === 'string' ? `<c r="${letter(i)}${r}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(cell)}</t></is></c>`
        : `<c r="${letter(i)}${r}" s="5"><v>${(BigInt(cell.n) / 100n).toString()}.${(BigInt(cell.n) % 100n).toString().padStart(2, '0')}</v></c>`)).join('')}</row>`);
    };
    if (!n) { put([x.banner], 6, true); put([`${x.title}: ${x.name}`], 1, true); put([x.about], 6, true); }
    for (const section of x.sections.filter((s) => s.sheet === n)) {
      if (rows.length) put([''], 0);
      put([section.title], 2, true);
      for (const block of section.blocks) {
        if ('p' in block) put([block.p], block.muted ? 6 : 0, true);
        else if ('list' in block) block.list.forEach((y) => put([`- ${y}`], 0, true));
        else if ('pairs' in block) block.pairs.forEach(([a, b]) => put([a, b], 4));
        else { wide = Math.max(wide, block.head.length); block.widths.forEach((w, i) => { widths[i] = Math.max(widths[i] ?? 0, Math.min(46, Math.max(9, w * 1.4))); }); put(block.head, 3); block.rows.forEach((row) => put(row, 4)); }
      }
    }
    if (!n) { put([''], 0); put([x.end], 6, true); }
    const cols = Array.from({ length: wide }, (_, i) => `<col min="${i + 1}" max="${i + 1}" width="${(n ? widths[i] ?? 18 : Math.max(widths[i] ?? 0, i ? 17 : 28)).toFixed(1)}" customWidth="1"/>`).join('');
    return { name, body: `<worksheet xmlns="${OFFICE}/spreadsheetml/2006/main"><cols>${cols}</cols><sheetData>${rows.join('')}</sheetData>${merged.length ? `<mergeCells count="${merged.length}">${merged.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}<pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/></worksheet>`, empty: !rows.length };
  }).filter((s) => !s.empty);
  const font = (size: number, bold: boolean, colour = 'FF0D0F0E') => `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="${colour}"/><name val="Arial"/></font>`;
  const style = (f: number, fill: number, border: number, format = 0) => `<xf numFmtId="${format}" fontId="${f}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>`;
  const line = ['left', 'right', 'top', 'bottom'].map((side) => `<${side} style="thin"><color rgb="FFD9D9D4"/></${side}>`).join('');
  const styles = `<styleSheet xmlns="${OFFICE}/spreadsheetml/2006/main"><fonts count="5">${font(10, false)}${font(15, true)}${font(12, true)}${font(10, true)}${font(10, false, 'FF4C5450')}</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF2F3EF"/></patternFill></fill></fills>`
    + `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${line}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7">${style(0, 0, 0)}${style(1, 0, 0)}${style(2, 0, 0)}${style(3, 2, 1)}${style(0, 0, 1)}${style(0, 0, 1, 4)}${style(4, 0, 0)}</cellXfs></styleSheet>`;
  return pack({
    '[Content_Types].xml': types([['/xl/workbook.xml', 'spreadsheetml.sheet.main'], ['/xl/styles.xml', 'spreadsheetml.styles'], ...sheets.map((_, i): [string, string] => [`/xl/worksheets/sheet${i + 1}.xml`, 'spreadsheetml.worksheet'])]),
    '_rels/.rels': links([['officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<workbook xmlns="${OFFICE}/spreadsheetml/2006/main" xmlns:r="${OFFICE}/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': links([...sheets.map((_, i): [string, string] => ['worksheet', `worksheets/sheet${i + 1}.xml`]), ['styles', 'styles.xml']]),
    'xl/styles.xml': styles,
    ...Object.fromEntries(sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, s.body])),
  });
}

export function passportDocx(x: Passport): Buffer {
  const run = (text: string, { size = 20, bold = false, muted = false } = {}) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>${bold ? '<w:b/>' : ''}<w:color w:val="${muted ? '4C5450' : '0D0F0E'}"/><w:sz w:val="${size}"/></w:rPr>${text.split('\n').map((part) => `<w:t xml:space="preserve">${xml(part)}</w:t>`).join('<w:br/>')}</w:r>`;
  const p = (text: string, look: { size?: number; bold?: boolean; muted?: boolean } = {}, about = '<w:spacing w:after="100"/>') => `<w:p><w:pPr>${about}</w:pPr>${run(text, look)}</w:p>`;
  const WIDTH = 14_000;
  const table = (head: string[] | null, rows: Cell[][], widths: number[]) => {
    const total = widths.reduce((a, b) => a + b, 0), w = widths.map((one) => Math.round((one / total) * WIDTH));
    const cell = (text: string, i: number, bold: boolean, amount = false) => `<w:tc><w:tcPr><w:tcW w:w="${w[i]}" w:type="dxa"/>${bold ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F3EF"/>' : ''}</w:tcPr>${p(text, { size: 17, bold }, `<w:spacing w:before="40" w:after="40"/>${amount ? '<w:jc w:val="right"/>' : ''}`)}</w:tc>`;
    const side = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((name) => `<w:${name} w:val="single" w:sz="4" w:space="0" w:color="D9D9D4"/>`).join('');
    return `<w:tbl><w:tblPr><w:tblW w:w="${WIDTH}" w:type="dxa"/><w:tblBorders>${side}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${w.map((one) => `<w:gridCol w:w="${one}"/>`).join('')}</w:tblGrid>`
      + (head ? `<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${head.map((text, i) => cell(text, i, true)).join('')}</w:tr>` : '')
      + rows.map((row) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${row.map((one, i) => cell(shown(one), i, false, typeof one !== 'string')).join('')}</w:tr>`).join('') + `</w:tbl>${p('', { size: 8 }, '<w:spacing w:after="60"/>')}`;
  };
  const block = (b: Block) => ('p' in b ? p(b.p, { muted: b.muted, bold: b.strong }) : 'list' in b ? b.list.map((one) => p(`- ${one}`, {}, '<w:spacing w:after="60"/><w:ind w:left="240" w:hanging="160"/>')).join('') : 'pairs' in b ? table(null, b.pairs, [30, 70]) : table(b.head, b.rows, b.widths));
  const heading = (text: string, level: number, size: number) => `<w:p><w:pPr><w:pStyle w:val="Heading${level}"/><w:keepNext/><w:spacing w:before="${level === 1 ? 0 : 260}" w:after="100"/></w:pPr>${run(text, { size, bold: true })}</w:p>`;
  const body = p(x.banner, { size: 17, muted: true, bold: true }) + p(x.title, { size: 24, muted: true }) + heading(x.name, 1, 36) + p(x.about, { muted: true })
    + x.sections.map((s) => heading(s.title, 2, 25) + s.blocks.map(block).join('')).join('') + p(x.end, { muted: true }, '<w:spacing w:before="300"/>');
  const W = `xmlns:w="${OFFICE}/wordprocessingml/2006/main" xmlns:r="${OFFICE}/officeDocument/2006/relationships"`;
  const style = (level: number) => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr></w:style>`;
  return pack({
    '[Content_Types].xml': types([['/word/document.xml', 'wordprocessingml.document.main'], ['/word/styles.xml', 'wordprocessingml.styles'], ['/word/footer1.xml', 'wordprocessingml.footer']]),
    '_rels/.rels': links([['officeDocument', 'word/document.xml']]),
    'word/_rels/document.xml.rels': links([['styles', 'styles.xml'], ['footer', 'footer1.xml']]),
    'word/styles.xml': `<w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style(1)}${style(2)}</w:styles>`,
    'word/footer1.xml': `<w:ftr ${W}>${p(x.footer, { size: 15, muted: true })}</w:ftr>`,
    'word/document.xml': `<w:document ${W}><w:body>${body}<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1100" w:right="1400" w:bottom="1000" w:left="1400" w:header="600" w:footer="500" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  });
}

export async function passportPdf(x: Passport, language: DocumentLanguage, createdAt: string): Promise<Buffer> {
  const { default: PDFDocument } = await import('pdfkit');
  const at = new Date(createdAt), MARGIN = 40;
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margins: { top: 44, left: MARGIN, right: MARGIN, bottom: 54 }, bufferPages: true, lang: language, info: { Title: `${x.title}: ${x.name}`, Author: 'Klick', CreationDate: at, ModDate: at } });
  const completed = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });
  const regular = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'), bold = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');
  const ink = '#0d0f0e', muted = '#4c5450', width = doc.page.width - MARGIN * 2, floor = () => doc.page.height - 54;
  const write = (text: string, { size = 9, strong = false, colour = ink } = {}) => { doc.fillColor(colour).font(strong ? bold : regular).fontSize(size).text(text, MARGIN, doc.y, { width, lineGap: 1.5 }); };
  const table = (head: string[] | null, rows: Cell[][], parts: number[]) => {
    const total = parts.reduce((a, b) => a + b, 0), widths = parts.map((one) => (one / total) * width), PAD = 4, size = parts.length > 8 ? 7 : 8;
    const line = (cells: Cell[], strong: boolean) => {
      doc.font(strong ? bold : regular).fontSize(size);
      const all = cells.map(shown), height = Math.min(Math.max(...all.map((text, i) => doc.heightOfString(text || ' ', { width: widths[i] - PAD * 2 }))) + PAD * 2, floor() - 60);
      if (doc.y + height > floor()) { doc.addPage(); if (head && !strong) line(head, true); doc.font(strong ? bold : regular).fontSize(size); }
      const y = doc.y;
      let left = MARGIN;
      all.forEach((text, i) => {
        if (strong) doc.rect(left, y, widths[i], height).fillAndStroke('#f2f3ef', '#d9d9d4'); else doc.rect(left, y, widths[i], height).stroke('#d9d9d4');
        doc.fillColor(ink).text(text, left + PAD, y + PAD, { width: widths[i] - PAD * 2, height: height - PAD, align: typeof cells[i] === 'string' ? 'left' : 'right' });
        left += widths[i];
      });
      doc.x = MARGIN; doc.y = y + height;
    };
    doc.moveDown(0.2);
    if (head) line(head, true);
    rows.forEach((row) => line(row, false));
    doc.moveDown(0.6);
  };
  write(x.banner, { strong: true, colour: muted, size: 8.5 });
  doc.moveDown(0.6); write(x.title, { size: 12, colour: muted }); write(x.name, { size: 18, strong: true }); write(x.about, { colour: muted });
  for (const section of x.sections) {
    if (doc.y > floor() - 90) doc.addPage();
    doc.moveDown(0.9); write(section.title, { size: 12, strong: true }); doc.moveDown(0.3);
    for (const b of section.blocks) {
      if ('p' in b) write(b.p, { strong: b.strong, colour: b.muted ? muted : ink });
      else if ('list' in b) b.list.forEach((one) => write(`- ${one}`));
      else if ('pairs' in b) table(null, b.pairs, [30, 70]);
      else table(b.head, b.rows, b.widths);
    }
  }
  doc.moveDown(1.2); write(x.end, { colour: muted });
  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i += 1) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // the footer stands in the margin and must not open a new page
    doc.fillColor(muted).font(regular).fontSize(7.5).text(`${x.footer} · ${texts[language].page} ${i + 1} / ${count}`, MARGIN, doc.page.height - 32, { width, lineBreak: false });
  }
  doc.end();
  return completed;
}
