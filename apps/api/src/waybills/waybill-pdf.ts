import PDFDocument from 'pdfkit';

export interface WaybillSnapshot {
  number: string;
  issuedAt: string;
  shippedAt: string;
  orderId: string;
  sellerName: string;
  buyerEmail: string;
  items: Array<{ sku: string; name: string; quantity: number }>;
}

const regular = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const bold = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');
const dateFormat = new Intl.DateTimeFormat('ru-KZ', {
  dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Oral',
});
const quantityFormat = new Intl.NumberFormat('ru-KZ');
const title = 'Накладная на отгрузку';
const ink = '#17271e';
const accent = '#215842';
const muted = '#526156';
const line = '#dce2d9';
const shaded = '#edf3ee';

function singleParagraph(value: string) {
  return value.replace(/\s+/gu, ' ').trim();
}

export async function renderWaybill(snapshot: WaybillSnapshot): Promise<Buffer> {
  const issuedAt = new Date(snapshot.issuedAt);
  const doc = new PDFDocument({
    size: 'A4', margin: 44, bufferPages: true,
    info: { Title: title + ' ' + snapshot.number, Author: 'Smpl', CreationDate: issuedAt, ModDate: issuedAt },
  });
  const completed = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });

  const left = 44;
  const right = doc.page.width - left;
  const width = right - left;
  const bottom = doc.page.height - 70;
  const halfWidth = (width - 20) / 2;
  const nameX = left + 45;
  const quantityWidth = 62;
  const quantityX = right - quantityWidth - 10;
  const nameWidth = quantityX - nameX - 12;

  function field(label: string, value: string, x: number, y: number, fieldWidth: number) {
    doc.fillColor(muted).font(bold).fontSize(9).text(label, x, y, { width: fieldWidth });
    doc.fillColor(ink).font(regular).fontSize(10).text(value, x, doc.y + 3, { width: fieldWidth });
    return doc.y;
  }

  function tableHeader(y: number) {
    doc.roundedRect(left, y, width, 24, 4).fill(shaded);
    doc.fillColor(ink).font(bold).fontSize(9);
    doc.text('№', left + 10, y + 6, { lineBreak: false });
    doc.text('Товар / артикул', nameX, y + 6, { lineBreak: false });
    doc.text('Кол-во, шт.', quantityX, y + 6, { width: quantityWidth, align: 'right' });
    return y + 26;
  }

  function continuationPage() {
    doc.addPage();
    doc.fillColor(accent).font(bold).fontSize(13).text(title + ' ' + snapshot.number, left, 44, { width });
    return doc.y + 14;
  }

  doc.fillColor(accent).font(bold).fontSize(15).text('Smpl', left, 44);
  doc.fillColor(ink).font(bold).fontSize(26).text(title, left, doc.y + 11, { width });
  doc.fontSize(14).text('№ ' + snapshot.number, left, doc.y + 3, { width });
  doc.fillColor(muted).font(regular).fontSize(9)
    .text('Заказ ' + snapshot.orderId, left, doc.y + 6, { width });

  const datesY = doc.y + 17;
  const datesBottom = Math.max(
    field('Дата отгрузки', dateFormat.format(new Date(snapshot.shippedAt)), left, datesY, halfWidth),
    field('Дата оформления', dateFormat.format(issuedAt), right - halfWidth, datesY, halfWidth),
  );
  const partiesY = datesBottom + 15;
  const partiesBottom = Math.max(
    field('Продавец', singleParagraph(snapshot.sellerName), left, partiesY, halfWidth),
    field('Покупатель', snapshot.buyerEmail, right - halfWidth, partiesY, halfWidth),
  );

  let y = tableHeader(partiesBottom + 18);
  let units = 0;
  const totalsHeight = 44;
  for (const [index, item] of snapshot.items.entries()) {
    const name = singleParagraph(item.name);
    const nameHeight = doc.font(regular).fontSize(10).heightOfString(name, { width: nameWidth });
    const skuHeight = doc.fontSize(8).heightOfString(item.sku, { width: nameWidth });
    const rowHeight = nameHeight + skuHeight + 15;
    const trailing = index === snapshot.items.length - 1 ? totalsHeight : 0;
    if (y + rowHeight + trailing > bottom) y = tableHeader(continuationPage());

    doc.fillColor(ink).font(regular).fontSize(10);
    doc.text(String(index + 1), left + 10, y + 6, { width: 30 });
    doc.text(name, nameX, y + 6, { width: nameWidth });
    doc.text(quantityFormat.format(item.quantity), quantityX, y + 6, { width: quantityWidth, align: 'right' });
    doc.fillColor(muted).fontSize(8).text(item.sku, nameX, y + 8 + nameHeight, { width: nameWidth });
    y += rowHeight;
    units += item.quantity;
    doc.moveTo(left, y).lineTo(right, y).strokeColor(line).stroke();
  }

  doc.roundedRect(left, y + 12, width, 32, 4).fill(shaded);
  doc.fillColor(ink).font(bold).fontSize(10)
    .text('Позиций · ' + quantityFormat.format(snapshot.items.length), left + 10, y + 22, { width: halfWidth });
  doc.text('Всего · ' + quantityFormat.format(units) + ' шт.', right - halfWidth - 10, y + 22,
    { width: halfWidth, align: 'right' });

  const pages = doc.bufferedPageRange();
  for (let index = pages.start; index < pages.start + pages.count; index++) {
    doc.switchToPage(index);
    doc.fillColor(muted).font(regular).fontSize(8)
      .text(snapshot.number + '  ·  ' + (index - pages.start + 1) + ' / ' + pages.count,
        left, doc.page.height - 54, { width, align: 'right', lineBreak: false });
  }
  doc.end();
  return completed;
}
