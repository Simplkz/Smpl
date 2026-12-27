// TAP-118: invented offers and data sheets for the tests of the document reader. No real company, person or number.
import { createRequire } from 'node:module';
import { strToU8, zipSync } from 'fflate';

const require = createRequire(import.meta.url);
/** A number of the right build with a right check digit, for nobody: registered in month 00. */
export function madeUpBin(start = '99004000123') {
  const d = [...start].map(Number), sum = (shift) => d.reduce((s, x, i) => s + x * (((i + shift) % 11) + 1), 0) % 11;
  const check = sum(0) === 10 ? sum(2) : sum(0);
  return start + (check === 10 ? 0 : check);
}
export const BIN = madeUpBin();

/** rows: [name, unit, qty, price, sum] */
export const ROWS = [['Кабель ВВГнг-LS 3x2,5', 'м', '600', '415,00', '249 000,00'], ['Гофра 20 мм с протяжкой', 'м', '300', '95,50', '28 650,00'], ['Автомат 16 А, 1 полюс', 'шт', '12', '1 250,00', '15 000,00']];
const HEAD = ['№', 'Наименование', 'Ед. изм.', 'Кол-во', 'Цена с НДС, тенге', 'Сумма, тенге'];

export async function offerPdf({ rows = ROWS, wrap = false, extra = [] } = {}) {
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  const chunks = [];
  const done = new Promise((resolve) => { doc.on('data', (x) => chunks.push(x)); doc.on('end', () => resolve(Buffer.concat(chunks))); });
  doc.font(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf')).fontSize(10);
  doc.text('Поставщик: ТОО «Пример Кабель»').text(`БИН ${BIN}, г. Актобе`).text('Кому: ТОО «Пример Покупатель»').moveDown();
  doc.fontSize(14).text('Коммерческое предложение № 27/12 от 20 декабря 2026 г.').fontSize(10).moveDown();
  const xs = [50, 80, 290, 340, 400, 480];
  const row = (cells, y) => cells.forEach((x, i) => doc.text(x, xs[i], y, { lineBreak: false }));
  let y = doc.y;
  if (wrap) { row(['№', 'Наименование', 'Ед.', 'Кол-во', 'Цена с', 'Сумма,'], y); row(['', '', 'изм.', '', 'НДС', 'тенге'], y + 13); y += 13; } else row(['№', 'Наименование', 'Ед. изм.', 'Кол-во', 'Цена с НДС', 'Сумма'], y);
  rows.forEach(([name, unit, qty, price, sum], i) => { y += 18; row([String(i + 1), name, unit, qty, price, sum], y); });
  doc.text('Итого: 292 650,00 тенге', 50, y + 24);
  for (const x of ['Условия оплаты: 50% предоплата, 50% по факту поставки', 'Срок поставки: 5 рабочих дней', 'Доставка за счет покупателя', 'Гарантия: 12 месяцев', 'Предложение действительно до 20.01.2027', ...extra]) doc.text(x, 50);
  doc.end();
  return done;
}
const xml = (text) => String(text).replace(/[&<>]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[x]);
export function docx(blocks) {
  const p = (x) => `<w:p><w:r><w:t xml:space="preserve">${xml(x)}</w:t></w:r></w:p>`;
  const body = blocks.map((x) => (Array.isArray(x) ? `<w:tbl>${x.map((row) => `<w:tr>${row.map((c) => `<w:tc>${p(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>` : p(x))).join('');
  return Buffer.from(zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': strToU8(`<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`) }));
}
export const offerDocx = (rows = ROWS) => docx(['ТОО «Пример Электро»', `БИН: ${BIN}`, 'Дата: 18.12.2026', [HEAD, ...rows.map((x, i) => [String(i + 1), ...x]), ['', 'Итого', '', '', '', '292 650,00']], 'Срок поставки: 3 дня']);
export const sheetDocx = () => docx(['Паспорт изделия (выдуманный пример)', [['Характеристика', 'Значение', 'Ед. изм.'], ['Число жил', '3', ''], ['Сечение жилы', '2,5', 'мм²'], ['Номинальное напряжение', '660', 'В']], 'Материал жилы: медь']);
export async function offerXlsx() {
  const page = await import('../../rfq-web/sheet.js').catch(() => null);
  if (page) return Buffer.from(page.writeSheet('КП', HEAD.map((title, i) => ({ title, width: 20, number: i > 2 })), ROWS.map((x, i) => [String(i + 1), ...x.map((c, k) => (k > 1 ? c.replace(/\s/g, '').replace(',', '.') : c))])));
  throw new Error('No writer');
}
