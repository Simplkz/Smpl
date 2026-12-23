import type { BankDetails } from '../companies/company-bank-details';
import { documentLocale, type DocumentLanguage } from '../document-language';

export interface InvoiceSnapshot {
  number: string;
  issuedAt: string;
  orderId: string;
  sellerName: string;
  buyerEmail: string;
  bankDetails?: BankDetails | null;
  totalMinor: string;
  items: Array<{ sku: string; name: string; priceMinor: string; quantity: number }>;
}

const regular = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const bold = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');
const moneyFormat = new Intl.NumberFormat('ru-KZ');

const texts = {
  ru: {
    title: 'Счёт на оплату', currency: 'Валюта KZT', order: 'Заказ', seller: 'Продавец', buyer: 'Покупатель',
    bankDetails: 'Банковские реквизиты продавца', bank: 'Банк', iban: 'ИИК (IBAN)', bic: 'БИК (BIC)',
    item: 'Наименование / артикул', quantity: 'Кол-во', price: 'Цена, ₸', amount: 'Сумма, ₸', total: 'К оплате',
    noBankDetails: 'Запросите банковские реквизиты у продавца перед оплатой.',
  },
  kk: {
    title: 'Төлемге арналған шот', currency: 'Валюта KZT', order: 'Тапсырыс', seller: 'Сатушы', buyer: 'Сатып алушы',
    bankDetails: 'Сатушының банк деректемелері', bank: 'Банк', iban: 'ЖСК (IBAN)', bic: 'БСК (BIC)',
    item: 'Атауы / артикулы', quantity: 'Саны', price: 'Бағасы, ₸', amount: 'Сомасы, ₸', total: 'Төлеуге',
    noBankDetails: 'Төлем алдында сатушыдан банк деректемелерін сұраңыз.',
  },
} satisfies Record<DocumentLanguage, Record<string, string>>;

function money(amount: string | bigint) {
  const minor = BigInt(amount);
  return moneyFormat.format(minor / 100n) + ',' + String(minor % 100n).padStart(2, '0');
}

export async function renderInvoice(snapshot: InvoiceSnapshot, language: DocumentLanguage = 'ru'): Promise<Buffer> {
  const text = texts[language];
  const issueDateFormat = new Intl.DateTimeFormat(documentLocale(language), { dateStyle: 'long', timeZone: 'Asia/Oral' });
  const issueDate = new Date(snapshot.issuedAt);
  // Loaded when a document is drawn: the library needs require() of ES modules, which some hosts switch off.
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({
    size: 'A4', margin: 44, bufferPages: true, lang: language,
    info: { Title: text.title + ' ' + snapshot.number, Author: 'Smpl', CreationDate: issueDate, ModDate: issueDate },
  });
  const completed = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });

  const left = 44;
  const width = doc.page.width - left * 2;
  const right = left + width;
  const bottom = doc.page.height - 68;
  const ink = '#172435';
  const muted = '#4e5e71';
  const accent = '#203e95';
  const line = '#dce3ec';
  const columns = [
    { x: left + 6, width: 22, title: '№' },
    { x: left + 32, width: width - 276, title: text.item },
    { x: right - 230, width: 36, title: text.quantity },
    { x: right - 189, width: 85, title: text.price },
    { x: right - 99, width: 93, title: text.amount },
  ];

  const tableHeader = (y: number) => {
    doc.roundedRect(left, y, width, 24, 3).fill('#edf2f8');
    doc.fillColor(ink).font(bold).fontSize(8);
    for (const [index, column] of columns.entries()) {
      doc.text(column.title, column.x, y + 6, { width: column.width, align: index < 2 ? 'left' : 'right', lineBreak: false });
    }
    return y + 26;
  };

  const newPage = () => {
    doc.addPage();
    doc.fillColor(accent).font(bold).fontSize(14).text(text.title + ' ' + snapshot.number, left, 44, { width });
    return 74;
  };

  doc.fillColor(accent).font(bold).fontSize(14).text('Smpl', left, 45);
  doc.fillColor(ink).font(bold).fontSize(25).text(text.title, left, 73, { width });
  doc.font(bold).fontSize(13).text(snapshot.number, left, doc.y + 4, { width });
  doc.fillColor(muted).font(regular).fontSize(9)
    .text(issueDateFormat.format(issueDate) + '  ·  ' + text.currency, left, doc.y + 4, { width });
  doc.text(text.order + ' ' + snapshot.orderId, left, doc.y + 4, { width });
  for (const [label, value] of [[text.seller, snapshot.sellerName], [text.buyer, snapshot.buyerEmail]]) {
    doc.fillColor(muted).font(bold).fontSize(8.5).text(label, left, doc.y + 12, { width });
    doc.fillColor(ink).font(regular).fontSize(10).text(value, left, doc.y + 2, { width });
  }
  if (snapshot.bankDetails) {
    const { bankName, iban, bic } = snapshot.bankDetails;
    doc.fillColor(muted).font(bold).fontSize(8.5).text(text.bankDetails, left, doc.y + 12, { width });
    for (const [label, value] of [
      [text.bank, bankName], [text.iban, iban.replace(/(.{4})(?=.)/g, '$1 ')], [text.bic, bic],
    ]) {
      const position = doc.y + 3;
      doc.fillColor(muted).font(regular).fontSize(9).text(label, left, position, { width: 82 });
      doc.fillColor(ink).font(regular).fontSize(9).text(value, left + 88, position, { width: width - 88 });
    }
  }

  let y = tableHeader(doc.y + 18);
  const totalSpace = snapshot.bankDetails ? 56 : 76;
  for (const [index, item] of snapshot.items.entries()) {
    doc.font(regular).fontSize(9);
    const nameHeight = doc.heightOfString(item.name, { width: columns[1].width });
    doc.fontSize(8);
    const skuHeight = doc.heightOfString(item.sku, { width: columns[1].width });
    const height = 13 + nameHeight + skuHeight;
    const trailing = index === snapshot.items.length - 1 ? totalSpace : 0;
    if (y + height + trailing > bottom) y = tableHeader(newPage());

    doc.font(regular).fontSize(9).fillColor(ink);
    doc.text(String(index + 1), columns[0].x, y + 6, { width: columns[0].width });
    doc.text(item.name, columns[1].x, y + 6, { width: columns[1].width });
    doc.fontSize(8).fillColor(muted).text(item.sku, columns[1].x, y + 7 + nameHeight, { width: columns[1].width });
    const amounts = [String(item.quantity), money(item.priceMinor), money(BigInt(item.priceMinor) * BigInt(item.quantity))];
    doc.fillColor(ink);
    amounts.forEach((amount, index) => {
      const column = columns[index + 2];
      const available = column.width - 2;
      doc.fontSize(9);
      const used = doc.widthOfString(amount);
      doc.fontSize(used <= available ? 9 : 8.8 * available / used);
      doc.text(amount, column.x, y + 6, { width: available, align: 'right' });
    });
    y += height;
    doc.moveTo(left, y).lineTo(right, y).strokeColor(line).stroke();
  }

  if (y + totalSpace > bottom) y = newPage();
  doc.roundedRect(right - 254, y + 14, 254, 33, 4).fill('#edf2f8');
  doc.fillColor(ink).font(bold).fontSize(11).text(text.total, right - 242, y + 24, { width: 60, lineBreak: false });
  doc.text(money(snapshot.totalMinor) + ' ₸', right - 179, y + 24, { width: 167, align: 'right' });
  if (!snapshot.bankDetails) {
    doc.fillColor(muted).font(regular).fontSize(9)
      .text(text.noBankDetails, left, y + 60, { width });
  }

  const pages = doc.bufferedPageRange();
  for (let page = pages.start; page < pages.start + pages.count; page++) {
    doc.switchToPage(page);
    doc.fillColor(muted).font(regular).fontSize(8)
      .text(snapshot.number + '  ·  ' + (page + 1) + ' / ' + pages.count, left, doc.page.height - 62,
        { width, align: 'right', lineBreak: false });
  }
  doc.end();
  return completed;
}
