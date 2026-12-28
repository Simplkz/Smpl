import { type Line, type Place, placeOf } from './lines';

// TAP-118: what a commercial offer or a technical document says, by rules. No model and no guesses: a value is taken only from
// the words of the document and keeps its place. `sure: false` asks the person to look closer. The text is data: whatever is
// written there runs nothing and goes nowhere.
export type Why = 'no_label' | 'sum' | 'derived' | 'merged' | 'format' | 'several' | 'checksum' | 'iin' | 'counted' | 'lines' | 'discount' | 'ocr';
export interface Fact { value: string; sure: boolean; why?: Why; at: Place; quote: string }
export const FACTS = ['supplier', 'bin', 'number', 'date', 'validUntil', 'currency', 'vat', 'delivery', 'deliveryCost', 'payment', 'leadTime', 'warranty', 'discount', 'total'] as const;
export type FactName = (typeof FACTS)[number];
export interface Item {
  name: string; article?: string; model?: string; maker?: string;
  qty?: string; unit?: string; unitText?: string; priceMinor?: string; sumMinor?: string;
  sure: boolean; why?: Why; at: Place;
}
export interface Point { name: string; value: string; unit?: string; sure: boolean; why?: Why; at: Place }
export interface Found { facts: Partial<Record<FactName, Fact>>; items: Item[]; lines: Point[]; notes: string[];
  /** TAP-141: the sums of the lines added up against the totals of the document; absent when a line has no sum or there is no total. */
  check?: { linesMinor: string; totalMinor: string; same: boolean } }
export interface Unit { code: string; names: string[] }

const MAX_ITEMS = 200, MAX_POINTS = 60;
const low = (text: string) => text.toLowerCase().replaceAll('ё', 'е');
/** Letters only: "Кол-во, шт." -> "кол во шт". */
const head = (text: string) => low(text).replace(/[^\p{L}№#%]+/gu, ' ').trim();

/** 1 234,56; 1,234.56; 1234.5; 12 500 тг -> tiyn. null: not one plain amount. */
export function readMoney(text: string): { minor: string; sure: boolean } | null {
  const clean = text.replace(/[\s\u00a0\u202f']/g, '').replace(/^(kzt|₸|\$|€|₽)|(₸|тг\.?|тенге|теңге|kzt|руб\.?|₽|\$|usd|€|eur)$/gi, '');
  const found = /^(\d[\d.,]*)$/.exec(clean)?.[1];
  if (!found) return null;
  const comma = found.lastIndexOf(','), dot = found.lastIndexOf('.'), last = Math.max(comma, dot);
  let whole = found, part = '', sure = true;
  if (last >= 0) {
    const tail = found.slice(last + 1), both = comma >= 0 && dot >= 0, one = found.split(found[last]).length === 2;
    if (tail.length <= 2 && (both || one)) { whole = found.slice(0, last); part = tail; } else if (tail.length !== 3) return null;
    else if (one && !both) sure = false; // "1,234": a thousand or a small number with thousandths
  }
  whole = whole.replace(/[.,]/g, '');
  if (!/^\d{1,13}$/.test(whole) || !/^\d{0,2}$/.test(part)) return null;
  const minor = (BigInt(whole) * 100n + BigInt((part + '00').slice(0, 2))).toString();
  return minor === '0' ? null : { minor, sure };
}
function readQty(text: string): { qty: string; rest: string } | null {
  const found = /^(\d[\d\s\u00a0\u202f]*(?:[.,]\d{1,3})?)\s*([^\d].*)?$/.exec(text.trim());
  if (!found) return null;
  const qty = found[1].replace(/[\s\u00a0\u202f]/g, '').replace(',', '.').replace(/\.0+$/, '');
  return /^\d{1,12}(\.\d{1,3})?$/.test(qty) && /[1-9]/.test(qty) ? { qty, rest: (found[2] ?? '').trim() } : null;
}
const MONTHS = ['январ|қаңтар', 'феврал|ақпан', 'март|наурыз', 'апрел|сәуір', 'ма[йя]|мамыр', 'июн|маусым', 'июл|шілде', 'август|тамыз', 'сентябр|қыркүйек', 'октябр|қазан', 'ноябр|қараша', 'декабр|желтоқсан'].map((x) => new RegExp(`^(${x})`));
export function readDate(text: string): string | null {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text), dots = /(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})(?!\d)/.exec(text), word = /(\d{1,2})[»"]?\s+([а-яёәіңғүұқөһ]+)\s+(\d{4})/i.exec(text);
  const month = word ? MONTHS.findIndex((x) => x.test(low(word[2]))) + 1 : 0;
  const at = iso ? [iso[1], iso[2], iso[3]] : dots ? [dots[3].length === 2 ? `20${dots[3]}` : dots[3], dots[2], dots[1]] : month ? [word![3], String(month), word![1]] : null;
  if (!at) return null;
  const value = [at[0], at[1].padStart(2, '0'), at[2].padStart(2, '0')].join('-'), day = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value || value < '2000-01-01' || value > '2100-01-01' ? null : value;
}
/** The number of a legal person: the fifth digit tells it from the number of a citizen, the last one checks the rest. */
export function binState(digits: string): 'ok' | 'wrong' | 'person' {
  if (!/^\d{12}$/.test(digits)) return 'wrong';
  if (!/^\d{4}[456]/.test(digits)) return 'person';
  const d = [...digits].map(Number), sum = (shift: number) => d.slice(0, 11).reduce((s, x, i) => s + x * (((i + shift) % 11) + 1), 0) % 11;
  const check = sum(0) === 10 ? sum(2) : sum(0);
  return check === d[11] ? 'ok' : 'wrong';
}
/** The number of a citizen does not leave the file: neither as a value nor inside a quotation. */
const hide = (text: string) => text.replace(/(?<!\d)\d{12}(?!\d)/g, (x) => (binState(x) === 'person' ? '************' : x));
const quoted = (text: string) => hide(text).slice(0, 240);

// ---------- The table of goods ----------
const COLUMNS: Array<[string, RegExp]> = [
  ['skip', /^(сумма ндс|ставка ндс|ндс|в т ч ндс|ққс|vat)( |$)/], ['price', /^(цена|баға|price|unit price|стоимость (за )?ед|бірлік бағасы)/], ['sum', /^(общая (стоимость|сумма)|сумма|стоимость|всего|итого|соманы|сомасы|total|amount)/],
  ['qty', /^(кол во|количество|кол|объем|саны|мөлшері|qty|quantity)( |$)/], ['unit', /^(ед|единица|бірлік|өлшем|unit|uom)( |$)/], ['article', /^(артикул|арт|код|sku|article|part)( |$)/], ['model', /^(модель|марка|үлгісі|model)( |$)/],
  ['maker', /^(производитель|изготовитель|бренд|өндіруші|manufacturer|brand)( |$)/], ['name', /(наименование|номенклатура|^товар|^описание|^продукция|^материал|атауы|^тауар|^name|^description|^item|^product|^goods)/], ['no', /^(№|#|n|no|п п|р с)( |$)/],
];
const columnOf = (text: string) => COLUMNS.find(([, test]) => test.test(head(text)))?.[0];
interface Column { name: string; at: number; span?: [number, number]; text: string }
/** Titles of a column often take two or three lines on a page: the words standing one under another are one title. */
function titles(lines: Line[], from: number, height: number): Column[] | null {
  const rows = lines.slice(from, from + height);
  if (rows.length < height || rows.some((x) => x.page !== rows[0].page || x.sheet !== rows[0].sheet)) return null;
  const made: Array<{ text: string; at: number; span?: [number, number] }> = [];
  for (const row of rows) {
    row.cells.forEach((text, i) => {
      if (!text) return;
      const span = row.spans?.[i];
      const under = made.find((x) => (span && x.span ? Math.min(span[1], x.span[1]) - Math.max(span[0], x.span[0]) > 0 : !span && x.at === i));
      if (under) { under.text += ` ${text}`; if (span && under.span) under.span = [Math.min(span[0], under.span[0]), Math.max(span[1], under.span[1])]; } else made.push({ text, at: i, ...(span ? { span: [...span] as [number, number] } : {}) });
    });
  }
  const used = new Set<string>();
  return made.flatMap(({ text, at, span }) => {
    const name = text.length < 80 ? columnOf(text) : undefined;
    if (!name || (name !== 'skip' && used.has(name))) return [{ name: 'skip', at, span, text }];
    used.add(name);
    return [{ name, at, span, text }];
  });
}
const has = (columns: Column[], ...names: string[]) => names.every((x) => columns.some((c) => c.name === x));
function findTable(lines: Line[], from: number): { columns: Column[]; start: number; next: number } | null {
  for (let i = from; i < lines.length; i += 1) {
    if (!lines[i].cells.some((x) => x && x.length < 80 && columnOf(x))) continue;
    let best: { columns: Column[]; start: number; next: number; score: number } | null = null;
    for (const height of [1, 2, 3]) {
      const columns = titles(lines, i, height);
      if (!columns || !has(columns, 'name') || !(has(columns, 'price') || has(columns, 'qty') || has(columns, 'sum'))) continue;
      const score = columns.filter((x) => x.name !== 'skip').length;
      // A second line without a single digit belongs to the titles too: "Цена с" and under it "НДС".
      const goesOn = height > 1 && !lines[i + height - 1].table && !/\d/.test(lines[i + height - 1].cells.join(''));
      if (!best || score > best.score || (score === best.score && goesOn && best.next === i + height - 1)) best = { columns, start: i, next: i + height, score };
    }
    if (best) return best;
  }
  return null;
}
function cellsBy(line: Line, columns: Column[]): Record<string, string> {
  const out: Record<string, string> = {};
  line.cells.forEach((text, i) => {
    if (!text) return;
    const span = line.spans?.[i];
    let column: Column | undefined;
    if (span) {
      const apart = (c: Column) => (c.span ? Math.max(c.span[0] - span[1], span[0] - c.span[1], 0) : Infinity), over = (c: Column) => (c.span ? Math.min(c.span[1], span[1]) - Math.max(c.span[0], span[0]) : -1);
      column = [...columns].sort((a, b) => apart(a) - apart(b) || over(b) - over(a))[0];
    } else column = columns.find((c) => c.at === i);
    if (column && column.name !== 'skip') out[column.name] = out[column.name] ? `${out[column.name]} ${text}` : text;
  });
  return out;
}
const END = /^(итого|всего|барлығы|жиыны|жалпы сома|total|grand total|в том числе|в т ч|сумма прописью|к оплате)/;
function readItems(lines: Line[], units: Unit[]): { items: Item[]; used: Set<Line>; heads: string[] } {
  const items: Item[] = [], used = new Set<Line>(), heads: string[] = [];
  const unitOf = (text: string) => units.find((u) => u.names.includes(head(text).replaceAll(' ', '') || low(text).trim()) || u.names.includes(low(text).replace(/[.\s]/g, '')))?.code;
  let from = 0;
  for (let tables = 0; tables < 20 && items.length < MAX_ITEMS; tables += 1) {
    const table = findTable(lines, from);
    if (!table) break;
    heads.push(table.columns.map((x) => x.text).join(' | '));
    let i = table.next, lastRow = 0;
    let waiting = null as { text: string; at: Place } | null, last = null as Item | null;
    for (let k = table.start; k < table.next; k += 1) used.add(lines[k]);
    for (; i < lines.length && items.length < MAX_ITEMS; i += 1) {
      const line = lines[i];
      if (line.sheet !== lines[table.next - 1].sheet) break;
      const text = line.cells.join(' ');
      if (END.test(head(text))) break;
      if (line.table === undefined && !line.spans) break; // a paragraph after the table of a Word file
      const x = cellsBy(line, table.columns);
      const price = x.price ? readMoney(x.price) : null, sum = x.sum ? readMoney(x.sum) : null;
      let count = x.qty ? readQty(x.qty) : null;
      if (!price && !sum && !count) {
        const only = Object.keys(x).filter((k) => k !== 'no');
        if (columnOf(x.name ?? '') === 'name') { used.add(line); continue; } // the titles again on the next page
        if (only.length === 1 && only[0] === 'name' && !line.table) { // the name goes on in the next line
          if (last && i === lastRow + 1) { last.name = `${last.name} ${x.name}`.slice(0, 300); last.sure = false; last.why ??= 'merged'; lastRow = i; } else waiting = { text: waiting ? `${waiting.text} ${x.name}` : x.name, at: waiting?.at ?? placeOf(line) };
          used.add(line);
          continue;
        }
        if (!line.table && only.length === 0) continue;
        if (line.table) { waiting = null; continue; } // a heading of a group of goods
        break;
      }
      const name = [waiting?.text, x.name].filter(Boolean).join(' ').trim();
      used.add(line);
      if (name.length < 2) { waiting = null; continue; }
      const unitText = x.unit ?? count?.rest ?? '';
      if (count && !x.unit) count = { ...count, rest: '' };
      const item: Item = { name: hide(name).slice(0, 300), sure: true, at: placeOf(line) };
      for (const key of ['article', 'model', 'maker'] as const) if (/[\p{L}\p{N}]/u.test(x[key] ?? '')) item[key] = hide(x[key]).slice(0, 120);
      if (count) item.qty = count.qty;
      if (unitText) { item.unitText = unitText.slice(0, 30); const code = unitOf(unitText); if (code) item.unit = code; }
      const doubt = (why: Why) => { item.sure = false; item.why ??= why; };
      if (waiting) doubt('merged');
      if (price) { item.priceMinor = price.minor; if (!price.sure) doubt('format'); }
      if (sum) item.sumMinor = sum.minor;
      if (price && sum && count) {
        const [whole, part = ''] = count.qty.split('.');
        const milli = BigInt(whole) * 1000n + BigInt((part + '000').slice(0, 3)), counted = (BigInt(price.minor) * milli + 500n) / 1000n, gap = counted - BigInt(sum.minor);
        if (gap > 100n || gap < -100n) doubt('sum');
      } else if (!price && sum && count) doubt('derived'); // the page shows it as "the sum for the whole quantity"
      items.push(item);
      last = line.table ? null : item; lastRow = i; waiting = null;
    }
    from = Math.max(i, table.next);
  }
  return { items, used, heads };
}

/** The sum of a line as written, or counted from its price and quantity; null when neither is there. */
function lineSum(x: Item): bigint | null {
  if (x.sumMinor) return BigInt(x.sumMinor);
  if (!x.priceMinor || !x.qty) return null;
  const [whole, part = ''] = x.qty.split('.');
  return (BigInt(x.priceMinor) * (BigInt(whole) * 1000n + BigInt((part + '000').slice(0, 3))) + 500n) / 1000n;
}

// ---------- The conditions ----------
const LABELS: Array<[FactName, RegExp]> = [
  ['supplier', /^(?:поставщик|продавец|исполнитель|компания|жеткізуші|сатушы|supplier|seller|vendor)\s*(?:\([^)]*\))?\s*[:-]\s*(.*)$/i],
  ['payment', /^(?:условия и порядок оплаты|порядок оплаты|условия оплаты|условия платежа|форма оплаты|оплата|төлем шарттары|төлем|payment terms|payment)\s*[:-]\s*(.*)$/i],
  ['leadTime', /^(?:сроки? (?:и условия )?(?:поставки|доставки|отгрузки|изготовления|выполнения)|жеткізу мерзімі|delivery time|lead time)(?:\s*\([^)]*\))?\s*[:-]\s*(.*)$/i],
  ['warranty', /^(?:гарантия|гарантийный срок|гарантийные обязательства|срок гарантии|кепілдік|кепілдік мерзімі|warranty)\s*[:-]\s*(.*)$/i],
];
const BUYER = /^(покупатель|заказчик|кому|получатель|грузополучатель|сатып алушы|тапсырыс беруші|buyer|customer|bill to|ship to)(\s|:|$)/i;
const FORM = /(?:^|[\s"«(,])((?:ТОО|ЖШС|АО|АҚ|ИП|ЖК|LLP|LLC|JSC)\s*[«"“][^»"”]{2,100}[»"”]|(?:ТОО|ЖШС|АО|АҚ|ИП|ЖК)\s+[А-ЯЁӘІҢҒҮҰҚӨҺA-Z][^\s,;]*(?:\s+[А-ЯЁӘІҢҒҮҰҚӨҺA-Z][^\s,;]*){0,3})/;
const AMOUNT = '(\\d[\\d\\s\\u00a0\\u202f]*(?:[.,]\\d{1,2})?)\\s*(?:₸|тг|тенге|теңге|kzt)';

export function readFacts(lines: Line[], units: Unit[], kind: 'offer' | 'technical'): Found {
  const { items, used, heads } = readItems(lines, units);
  const facts: Found['facts'] = {};
  const texts = lines.filter((x) => !used.has(x)).map((line, i) => ({ line, i, text: line.cells.filter(Boolean).join(line.cells.length === 2 && !/[:\-]$/.test(line.cells[0]) ? ': ' : ' ').replace(/::/g, ':').trim() })).filter((x) => x.text);
  const put = (name: FactName, value: string, from: { line: Line; text: string }, why?: Why, more: { again?: boolean } = {}) => {
    const clean = hide(value).replace(/\s+/g, ' ').replace(/^[\s:;,.-]+|[\s;,]+$/g, '').slice(0, 300);
    if (!clean) return;
    const known = facts[name];
    if (known && !more.again) { if (known.value !== clean && known.sure && !why) facts[name] = { ...known, sure: false, why: 'several' }; return; }
    facts[name] = { value: clean, sure: !why, ...(why ? { why } : {}), at: placeOf(from.line), quote: quoted(from.text) };
  };
  const totals: string[] = [];
  let buyer = false;
  texts.forEach((x, n) => {
    const { text } = x, next = texts[n + 1];
    if (BUYER.test(text)) buyer = true; else if (/^(поставщик|продавец|исполнитель|жеткізуші|supplier|seller)/i.test(text)) buyer = false;
    if (kind === 'offer') {
      for (const [name, test] of LABELS) {
        const found = test.exec(text);
        if (!found || (name === 'supplier' && buyer)) continue;
        // The value may stand in the next line under its title.
        const value = found[1] || (next && !LABELS.some(([, y]) => y.test(next.text)) ? next.text : '');
        if (name === 'supplier') { const own = FORM.exec(value)?.[1]; put(name, own ?? value.split(/,|\s(?=БИН|ИИН|БСН)/)[0], x); } else put(name, value, x);
      }
      const bin = /(?:БИН|БСН|ЖСН|ИИН|BIN)[^\d]{0,20}(\d{12})(?!\d)/i.exec(text);
      if (bin && !buyer) {
        const is = binState(bin[1]);
        // A sole trader has a citizen's number: it is personal data and is not needed to compare prices.
        if (is === 'person') { if (!facts.bin) facts.bin = { value: '', sure: false, why: 'iin', at: placeOf(x.line), quote: quoted(text) }; } else put('bin', bin[1], x, is === 'wrong' ? 'checksum' : undefined);
      }
      const until = /(?:действительн\p{L}*|действу\p{L}*|срок действия[^:]{0,40}:?|жарамды\p{L}*|valid)\s*(?:до|по|until|through|дейін|:)?\s*(.{0,60})/iu.exec(text);
      if (until && !facts.validUntil) {
        const day = readDate(until[1]);
        if (day) put('validUntil', day, x);
        else { const days = /(\d{1,3})\s*(?:\([^)]*\)\s*)?(рабоч|банковск|календарн|дн|день|күн|days?)/i.exec(until[1]); if (days) facts.validUntil = { value: `+${days[1]}`, sure: false, why: 'counted', at: placeOf(x.line), quote: quoted(text) }; }
      }
      const number = /(?:предложени[ея]|КП|счет|сч[её]т|ұсыныс|quotation|offer|quote)[^\d№#]{0,30}(?:№|#|N|No\.?)\s*([\p{L}\d][\p{L}\d/-]{0,30})/iu.exec(text);
      if (number) put('number', number[1], x);
      if (!facts.date && x.i < 40 && !until) {
        const day = readDate(text);
        if (day) put('date', day, x, /(?:^|\s)(дата|от|күні|date|dated)[\s:]/i.test(text) ? undefined : 'no_label');
      }
      const total = /^(?:итого|всего|барлығы|жиыны|total|к оплате)/i.test(text) && [...text.matchAll(/\d[\d\s\u00a0\u202f.,]*\d|\d/g)].map((y) => readMoney(y[0])).filter((y) => y !== null).at(-1);
      if (total && !/ндс|ққс|vat/i.test(text.replace(/(с|вкл\p{L}*|без)\s+(учетом\s+)?(ндс|ққс)/iu, ''))) { totals.push(total.minor); put('total', total.minor, x, total.sure ? undefined : 'format', { again: true }); }
      // Whether the prices already have it in them the document rarely says: it is shown, never applied by itself.
      const less = /(?:скидк|жеңілдік|discount)[^\d%]{0,40}(\d{1,2}(?:[.,]\d{1,2})?)\s*%/iu.exec(text);
      if (less && Number(less[1].replace(',', '.')) > 0) put('discount', less[1].replace(',', '.'), x, 'discount');
      const cost = new RegExp(`доставк\\p{L}*(?!\\s*включ)[^\\d]{0,40}?${AMOUNT}`, 'iu').exec(text);
      const money = cost && readMoney(cost[1]);
      if (money) put('deliveryCost', money.minor, x);
    }
  });
  if (kind === 'offer') {
    const all = [...texts, ...heads.map((text) => ({ text, line: lines.find((l) => used.has(l))!, i: 0 }))];
    const both = (name: 'vat' | 'delivery', yes: RegExp, no: RegExp) => {
      const out = all.find((x) => no.test(x.text)), inside = all.find((x) => yes.test(x.text.replace(no, ' ')));
      const from = out ?? inside;
      if (from) put(name, out ? 'excluded' : 'included', from, out && inside ? 'several' : undefined);
    };
    both('vat', /(?:с|c|включая|в\s*т\.?\s*ч\.?|в том числе|с уч[её]том)\s*(?:\d+\s*%\s*)?ндс|ндс\s*(?:\d+\s*%\s*)?(?:включ|в том числе)|ққс[^\s]*\s*(?:қосылған|қоса)|incl\p{L}*\.?\s*vat|vat incl/iu, /без\s*(?:уч[её]та\s*)?ндс|ндс\s*не\s*(?:включ|облаг|предусм)|не\s*явля\p{L}*\s*плательщик\p{L}*\s*ндс|ққс-?\s*сыз|excl\p{L}*\.?\s*vat|vat excl/iu);
    both('delivery', /доставка[^.;]{0,30}(?:включена|бесплатн|за\s*сч[её]т\s*(?:поставщик|продавц))|с\s*(?:уч[её]том\s*)?доставк\p{L}*|(?:^|[^A-Z])(?:DDP|DAP)(?:[^A-Z]|$)|жеткізу\s*(?:қосылған|тегін)/iu, /самовывоз|доставка[^.;]{0,30}(?:не\s*включена|отдельно|за\s*сч[её]т\s*(?:покупател|заказчик))|без\s*(?:уч[её]та\s*)?доставк\p{L}*|(?:^|[^A-Z])(?:EXW|FCA)(?:[^A-Z]|$)|өзі алып кету/iu);
    if (facts.deliveryCost && !facts.delivery) facts.delivery = { ...facts.deliveryCost, value: 'excluded', sure: false, why: 'derived' };
    const signs: Array<[string, RegExp]> = [['KZT', /₸|тенге|теңге|(?:^|[\s\d])тг(?:[\s.,)]|$)|kzt/i], ['USD', /\$|usd|доллар/i], ['EUR', /€|eur|евро/i], ['RUB', /₽|rub|(?:^|[\s\d])руб/i], ['CNY', /¥|cny|юан/i]];
    const seen = signs.flatMap(([code, test]) => { const x = [...all, ...lines.filter((l) => used.has(l)).map((line) => ({ line, text: line.cells.join(' '), i: 0 }))].find((y) => test.test(y.text)); return x ? [[code, x] as const] : []; });
    if (seen.length) put('currency', seen[0][0], seen[0][1], seen.length > 1 ? 'several' : undefined);
    if (!facts.supplier) {
      // Without a title: the first company of the letter head, never the one after "To".
      const first = texts.slice(0, 25).find((x) => FORM.test(x.text) && !BUYER.test(x.text) && !/^(для|в адрес|руководител|директор)/i.test(x.text));
      if (first) put('supplier', FORM.exec(first.text)![1], first, 'no_label');
    }
    const until = facts.validUntil;
    if (until?.value.startsWith('+')) {
      if (facts.date) until.value = new Date(Date.parse(facts.date.value) + Number(until.value) * 86400_000).toISOString().slice(0, 10); else delete facts.validUntil;
    }
  }
  let check: Found['check'];
  const sums = items.map(lineSum);
  if (totals.length && sums.length && items.length < MAX_ITEMS && sums.every((x) => x !== null)) {
    const all = sums.reduce<bigint>((a, b) => a + b!, 0n), near = (x: string) => { const gap = BigInt(x) - all; return gap <= 100n && gap >= -100n; };
    const fits = totals.find(near);
    check = { linesMinor: all.toString(), totalMinor: fits ?? totals.at(-1)!, same: fits !== undefined };
    if (!check.same && facts.total) { facts.total.sure = false; facts.total.why = 'lines'; }
  }
  const notes = lines.some((x) => /(ignore|disregard|forget)\s+(all|any|the|previous|prior|above)|system prompt|игнорир\p{L}*\s+(все|предыдущ|инструкц)|ты\s+(теперь\s+)?(ассистент|модель|бот)|act as an? /iu.test(x.cells.join(' '))) ? ['commands'] : [];
  return { facts, items, lines: kind === 'technical' ? readPoints(lines, used) : [], notes, ...(check ? { check } : {}) };
}

// ---------- The characteristics ----------
const NAME_HEAD = /^(характеристик|параметр|показател|наименование (параметр|характеристик|показател)|сипаттама|көрсеткіш|parameter|characteristic|property)/, VALUE_HEAD = /^(значени|величин|требовани|мәні|талап|value|requirement|норма)/, UNIT_HEAD = /^(ед( |$)|единиц|бірлік|unit)/;
function readPoints(lines: Line[], used: Set<Line>): Point[] {
  const out: Point[] = [], seen = new Set<string>();
  const add = (name: string, value: string, unit: string | undefined, sure: boolean, line: Line) => {
    const clean = hide(name).replace(/^[\s\d.)•*-]+(?=\p{L})/u, '').replace(/[\s:]+$/, '').slice(0, 200), what = hide(value).trim().slice(0, 500);
    if (out.length >= MAX_POINTS || clean.length < 2 || !/\p{L}{2}/u.test(clean) || !what || seen.has(low(clean))) return;
    if (/^(тел|факс|e-?mail|адрес|бин|иин|дата|страница|поставщик|директор|телефон|сайт|www|https?)/i.test(clean)) return;
    seen.add(low(clean));
    out.push({ name: clean, value: what, ...(unit?.trim() ? { unit: unit.trim().slice(0, 30) } : {}), sure, at: placeOf(line) });
  };
  let columns: { name: number; value: number; unit: number; spans?: Line['spans'] } | null = null;
  for (const line of lines) {
    const cells = line.cells.map(head), name = cells.findIndex((x) => NAME_HEAD.test(x)), value = cells.findIndex((x) => VALUE_HEAD.test(x));
    if (name >= 0 && value >= 0) { columns = { name, value, unit: cells.findIndex((x) => UNIT_HEAD.test(x)), spans: line.spans }; continue; }
    if (used.has(line)) continue;
    const full = line.cells.filter(Boolean);
    if (columns && full.length >= 2) {
      const heads = columns.spans;
      const at = (i: number) => (i < 0 ? '' : heads && line.spans ? line.cells.filter((_, k) => { const s = line.spans![k]; const near = heads.map((h, j) => [Math.max(h[0] - s[1], s[0] - h[1], 0), j]).sort((a, b) => a[0] - b[0])[0][1]; return near === i; }).join(' ') : line.cells[i] ?? '');
      add(at(columns.name), at(columns.value), at(columns.unit), true, line);
      continue;
    }
    if (full.length === 2 || (full.length === 3 && /^\d+\.?$/.test(full[0]))) { const [a, b] = full.slice(-2); if (a.length < 120) add(a, b, undefined, false, line); continue; }
    const pair = /^([^:]{3,100}):\s*(.{1,300})$/.exec(full.join(' '));
    if (pair) add(pair[1], pair[2], undefined, false, line);
  }
  return out;
}
