#!/usr/bin/env node
// GATE 1 / GATE 2 report for the Concierge pilot (roadmap task B3, master prompt section 30).
// Reads pseudonymised CSV tables that the operator keeps next to the pilot journal and prints aggregates only.
//   node tools/gate-report/gate-report.mjs <folder> [--as-of YYYY-MM-DD] [--mature-days N] [--json]
// The schema is strict on purpose: unknown columns, free text, e-mails and phone numbers are refused,
// so names and contacts cannot slip into the report. See docs/GATE_METRICS.md.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

export class InputError extends Error {}
const fail = (message) => { throw new InputError(message); };

const REASONS = ['no_quotes', 'price', 'lead_time', 'out_of_stock', 'not_relevant', 'buyer_cancelled', 'buyer_silent',
  'supplier_silent', 'prohibited', 'not_b2b', 'unclear', 'duplicate', 'other'];
const STATUSES = ['new', 'rejected', 'test', 'duplicate', 'sent', 'closed', 'cancelled'];
const ANSWER = ['yes', 'no', 'unknown'];

const SCHEMA = {
  requests: {
    required: true,
    columns: {
      id: 'id', buyer: 'id', category: 'category', received: 'date', status: STATUSES, sent_at: 'datetime?',
      quotes_due: 'date?', reason: [...REASONS, ''], selected: [...ANSWER, ''], contact: [...ANSWER, ''],
      purchase: ['yes', 'partial', 'no', 'unknown', ''], operator_min: 'minutes?',
    },
  },
  quotes: {
    required: true,
    columns: { request: 'id', supplier: 'id', received_at: 'datetime', relevant: ['yes', 'no'], reason: [...REASONS, ''] },
  },
  suppliers: {
    required: true,
    columns: { id: 'id', categories: 'categories', status: ['ready', 'declined', 'inactive'] },
  },
  interviews: {
    required: false,
    columns: { id: 'id', role: ['buyer', 'supplier'], date: 'date', problem: ['yes', 'partial', 'no'] },
  },
};

// ---------- reading ----------

function parseCsv(text, table) {
  text = text.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delimiter = (firstLine.match(/;/g) ?? []).length > (firstLine.match(/,/g) ?? []).length ? ';' : ',';
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (quoted) fail(`${table}.csv: unclosed quote`);
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;

// Times are the operator's local (Aktobe) wall clock; they are compared with each other only.
function toTime(value, withTime) {
  const m = (withTime ? DATETIME : DATE).exec(value);
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0] = m.slice(1).map(Number);
  const t = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59) return null;
  return t;
}

function checkCell(table, line, column, type, raw) {
  const value = raw.trim();
  const where = `${table} line ${line}, column ${column}`;
  const base0 = typeof type === 'string' ? type.replace('?', '') : '';
  if ((base0 === 'date' || base0 === 'datetime') && /^\d+(\.\d+)?$/.test(value)) {
    const t = fromSerial(Number(value));
    return base0 === 'date' ? t - (t % DAY_MS) : t;
  }
  if (/@/.test(value) || (value.match(/\d/g) ?? []).length >= 7 && !/^\d{4}-\d{2}-\d{2}/.test(value)) {
    fail(`${where}: looks like an e-mail or phone number. Only pseudonyms (B-001, S-001) and codes are allowed`);
  }
  if (Array.isArray(type)) {
    const v = value.toLowerCase();
    if (!type.includes(v)) fail(`${where}: "${value}" is not one of ${type.filter(Boolean).join(', ')}`);
    return v;
  }
  const optional = type.endsWith('?');
  const base = type.replace('?', '');
  if (value === '') {
    if (optional) return null;
    fail(`${where}: empty`);
  }
  switch (base) {
    case 'id':
      if (!/^[A-Za-z]{1,3}-?\d{1,5}$/.test(value)) fail(`${where}: "${value}" must be a pseudonym like B-001`);
      return value.toUpperCase();
    case 'category':
      if (!/^[\p{L}][\p{L}\p{N} .&/-]{0,39}$/u.test(value)) fail(`${where}: a category is a short name (letters, up to 40 characters)`);
      return value;
    case 'categories': {
      const list = value.split('|').map((c) => checkCell(table, line, column, 'category', c));
      return [...new Set(list)];
    }
    case 'date':
    case 'datetime': {
      const t = toTime(value, base === 'datetime');
      if (t === null) fail(`${where}: "${value}" must be ${base === 'date' ? 'YYYY-MM-DD' : 'YYYY-MM-DD HH:MM'}`);
      return t;
    }
    case 'minutes':
      if (!/^\d{1,4}$/.test(value)) fail(`${where}: minutes must be a whole number`);
      return Number(value);
    default:
      throw new Error(`unknown type ${type}`);
  }
}

// ---------- the journal workbook (.xlsx), read without packages ----------

function unzip(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) fail('the workbook is not a valid .xlsx file');
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) fail('the workbook is damaged');
    const method = buffer.readUInt16LE(p + 10);
    const size = buffer.readUInt32LE(p + 20);
    const nameLen = buffer.readUInt16LE(p + 28), extraLen = buffer.readUInt16LE(p + 30), commentLen = buffer.readUInt16LE(p + 32);
    const local = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + size);
    files.set(name, () => (method === 0 ? raw : method === 8 ? inflateRawSync(raw) : fail('unsupported compression in the workbook')).toString('utf8'));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const unxml = (s) => s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e.toLowerCase()]
  ?? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))));
const texts = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unxml(m[1])).join('');
const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

function readWorkbookSheets(file) {
  const files = unzip(readFileSync(file));
  const get = (name) => files.get(name)?.() ?? fail(`the workbook has no ${name}`);
  const shared = files.has('xl/sharedStrings.xml')
    ? [...get('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1])) : [];
  const rels = new Map([...get('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)]
    .map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const sheets = new Map();
  for (const [tag] of get('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)) {
    const target = rels.get(attr(tag, 'r:id')) ?? '';
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    sheets.set(unxml(attr(tag, 'name') ?? ''), () => {
      const rows = [];
      for (const [, body] of get(path).matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
        const row = [];
        for (const [, cAttrs, inner = ''] of (body ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const ref = attr(cAttrs, 'r') ?? '';
          const col = [...ref.replace(/\d+/g, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
          const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
          const type = attr(cAttrs, 't');
          const value = type === 's' ? shared[Number(v)] ?? ''
            : type === 'inlineStr' ? texts(inner)
            : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE')
            : v === undefined ? '' : unxml(v);
          if (col >= 0) row[col] = value;
        }
        rows.push(Array.from(row, (c) => c ?? ''));
      }
      return rows;
    });
  }
  return sheets;
}

// Excel keeps dates as day numbers since 1899-12-30; convert to the same wall-clock time as the CSV text.
const fromSerial = (serial) => Math.round(((serial - 25569) * DAY_MS) / 60000) * 60000;
const DAY_MS = 24 * 3600 * 1000;

function rawTables(source) {
  const raw = {};
  if (/\.xlsx$/i.test(source)) {
    if (!existsSync(source)) fail(`${source} not found`);
    const sheets = readWorkbookSheets(source);
    for (const [name, { required }] of Object.entries(SCHEMA)) {
      const sheet = [...sheets.keys()].find((s) => s.trim().toLowerCase() === name || s.trim().toLowerCase().endsWith(`(${name})`));
      if (!sheet) {
        if (required) fail(`the workbook has no sheet "${name}" (a name like "Заявки (${name})")`);
        raw[name] = null;
      } else {
        raw[name] = sheets.get(sheet)().filter((r) => r.some((c) => c.trim() !== ''));
      }
    }
    return raw;
  }
  for (const [name, { required }] of Object.entries(SCHEMA)) {
    const file = join(source, `${name}.csv`);
    if (!existsSync(file)) {
      if (required) fail(`${name}.csv not found in ${source}`);
      raw[name] = null;
    } else {
      raw[name] = parseCsv(readFileSync(file, 'utf8'), name);
    }
  }
  return raw;
}

// `source` is a folder with the CSV tables or the journal workbook (.xlsx).
export function readTables(source) {
  const tables = {};
  const raw = rawTables(source);
  for (const [name, { columns }] of Object.entries(SCHEMA)) {
    if (raw[name] === null) {
      tables[name] = null;
      continue;
    }
    const [header = [], ...rows] = raw[name];
    const names = header.map((h) => h.trim().toLowerCase());
    while (names.length && names.at(-1) === '') names.pop();
    const unknown = names.filter((h) => !(h in columns));
    if (unknown.length) fail(`${name}: unknown column(s) ${unknown.map((h) => h || '(empty header)').join(', ')}. Personal data columns are not accepted`);
    rows.forEach((cells, i) => {
      if (cells.slice(names.length).some((c) => c.trim() !== '')) fail(`${name} line ${i + 2}: a value outside the named columns`);
      cells.length = Math.min(cells.length, names.length);
    });
    const missing = Object.keys(columns).filter((c) => !names.includes(c));
    if (missing.length) fail(`${name}.csv: missing column(s) ${missing.join(', ')}`);
    tables[name] = rows.map((cells, i) => {
      if (cells.length > names.length) fail(`${name}.csv line ${i + 2}: more cells than columns`);
      const record = {};
      names.forEach((column, j) => { record[column] = checkCell(name, i + 2, column, columns[column], cells[j] ?? ''); });
      return record;
    });
  }
  return tables;
}

// ---------- metrics ----------

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function p90(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.ceil(0.9 * s.length) - 1];
}
const share = (n, d) => (d ? n / d : null);
const countBy = (items, key) => items.reduce((acc, item) => {
  const k = key(item);
  if (k) acc[k] = (acc[k] ?? 0) + 1;
  return acc;
}, {});

export function computeReport(tables, { asOf, matureDays = 3 }) {
  const { requests, quotes, suppliers, interviews } = tables;
  const unique = (list, label) => {
    const seen = new Set();
    for (const id of list) { if (seen.has(id)) fail(`${label}: duplicate id ${id}`); seen.add(id); }
  };
  unique(requests.map((r) => r.id), 'requests.csv');
  unique(suppliers.map((s) => s.id), 'suppliers.csv');
  if (interviews) unique(interviews.map((r) => r.id), 'interviews.csv');

  const byId = new Map(requests.map((r) => [r.id, r]));
  const supplierIds = new Set(suppliers.map((s) => s.id));
  for (const q of quotes) {
    const r = byId.get(q.request);
    if (!r) fail(`quotes.csv: request ${q.request} is not in requests.csv`);
    if (!supplierIds.has(q.supplier)) fail(`quotes.csv: supplier ${q.supplier} is not in suppliers.csv`);
    if (r.sent_at === null) fail(`quotes.csv: request ${q.request} has a quote but no sent_at`);
    if (q.received_at < r.sent_at) fail(`quotes.csv: a quote for ${q.request} is earlier than its sent_at`);
  }
  for (const r of requests) {
    if (['sent', 'closed'].includes(r.status) && r.sent_at === null) fail(`requests.csv: ${r.id} is ${r.status} but has no sent_at`);
    if (r.sent_at !== null && r.sent_at < r.received) fail(`requests.csv: ${r.id} was sent before it was received`);
  }

  // Default report date: today on the operator's computer.
  const now = new Date();
  const asOfTime = asOf ?? Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const lastDate = Math.max(...requests.map((r) => r.received), ...quotes.map((q) => q.received_at), 0);
  if (lastDate >= asOfTime + DAY) fail('the tables have dates after the report date; pass a later --as-of');
  const asOfEnd = asOfTime + DAY;
  const firstDate = requests.length ? Math.min(...requests.map((r) => r.received)) : null;

  const counted = requests.filter((r) => !['test', 'duplicate'].includes(r.status));
  // Qualified = sent to suppliers; cancellations after sending stay in (master prompt 30.1).
  const qualified = counted.filter((r) => ['sent', 'closed', 'cancelled'].includes(r.status) && r.sent_at !== null);
  const isMature = (r) => ['closed', 'cancelled'].includes(r.status)
    || (r.quotes_due !== null && r.quotes_due < asOfTime)
    || r.sent_at + matureDays * DAY <= asOfEnd;
  const mature = qualified.filter(isMature);

  const relevantBy = new Map();
  for (const q of quotes.filter((x) => x.relevant === 'yes')) {
    const entry = relevantBy.get(q.request) ?? { suppliers: new Set(), first: Infinity };
    entry.suppliers.add(q.supplier);
    entry.first = Math.min(entry.first, q.received_at);
    relevantBy.set(q.request, entry);
  }
  const relevantCount = (r) => relevantBy.get(r.id)?.suppliers.size ?? 0;

  const liquid = mature.filter((r) => relevantCount(r) >= 2);
  const notLiquid = mature.filter((r) => relevantCount(r) < 2);
  const responseHours = mature.filter((r) => relevantBy.has(r.id)).map((r) => (relevantBy.get(r.id).first - r.sent_at) / HOUR);
  const noResponse = mature.filter((r) => !relevantBy.has(r.id));

  const answer = (r, field) => r[field] || 'unknown';
  const useful = (r) => r.contact === 'yes' || ['yes', 'partial'].includes(r.purchase);
  const usefulAll = qualified.filter(useful);
  const rate = (field, ok) => ({
    yes: mature.filter((r) => ok.includes(answer(r, field))).length,
    unknown: mature.filter((r) => answer(r, field) === 'unknown').length,
    of: mature.length,
  });

  const ready = suppliers.filter((s) => s.status === 'ready');
  const readyByCategory = {};
  for (const s of ready) for (const c of s.categories) readyByCategory[c] = (readyByCategory[c] ?? 0) + 1;
  for (const c of new Set(qualified.map((r) => r.category))) readyByCategory[c] ??= 0;
  const activeSuppliers = new Set(quotes.filter((q) => q.relevant === 'yes').map((q) => q.supplier));

  const minutes = counted.filter((r) => r.operator_min !== null);
  const qualifiedMinutes = qualified.filter((r) => r.operator_min !== null);

  const report = {
    period: { from: firstDate, asOf: asOfTime, matureDays },
    requests: {
      received: counted.length,
      excluded: requests.length - counted.length,
      qualified: qualified.length,
      buyers: new Set(qualified.map((r) => r.buyer)).size,
      mature: mature.length,
      pending: qualified.length - mature.length,
      notQualifiedYet: counted.filter((r) => r.status === 'new').length,
      rejected: counted.filter((r) => r.status === 'rejected').length,
      rejectedReasons: countBy(counted.filter((r) => r.status === 'rejected'), (r) => r.reason || 'unknown'),
      byCategory: countBy(qualified, (r) => r.category),
    },
    liquidity: {
      liquid: liquid.length, of: mature.length, share: share(liquid.length, mature.length),
      failedReasons: countBy(notLiquid, (r) => r.reason || 'unknown'),
    },
    firstResponse: {
      answered: responseHours.length, medianHours: median(responseHours), p90Hours: p90(responseHours),
      noResponse: noResponse.length, noResponseShare: share(noResponse.length, mature.length),
    },
    outcomes: {
      selected: rate('selected', ['yes']),
      // A confirmed purchase also counts as a useful contact (master prompt, North Star definition).
      contact: { yes: mature.filter(useful).length, unknown: mature.filter((r) => !useful(r) && answer(r, 'contact') === 'unknown').length, of: mature.length },
      purchase: rate('purchase', ['yes', 'partial']),
    },
    usefulContacts: { count: usefulAll.length, buyers: new Set(usefulAll.map((r) => r.buyer)).size },
    quotes: {
      total: quotes.length, relevant: quotes.filter((q) => q.relevant === 'yes').length,
      irrelevantReasons: countBy(quotes.filter((q) => q.relevant === 'no'), (q) => q.reason || 'unknown'),
    },
    suppliers: {
      listed: suppliers.length, ready: ready.length, active: activeSuppliers.size,
      readyByCategory, thinCategories: Object.entries(readyByCategory).filter(([, n]) => n < 3).map(([c]) => c).sort(),
    },
    operator: {
      minutes: minutes.reduce((s, r) => s + r.operator_min, 0), requestsWithMinutes: minutes.length, requestsWithoutMinutes: counted.length - minutes.length,
      perQualified: qualifiedMinutes.length ? qualifiedMinutes.reduce((s, r) => s + r.operator_min, 0) / qualifiedMinutes.length : null,
    },
    interviews: interviews ? {
      buyer: interviews.filter((i) => i.role === 'buyer').length,
      supplier: interviews.filter((i) => i.role === 'supplier').length,
      problemYes: interviews.filter((i) => i.problem === 'yes').length,
      problemPartial: interviews.filter((i) => i.problem === 'partial').length,
    } : null,
  };

  const met = (ok) => (ok ? 'met' : 'not_met');
  report.gate1 = [
    { id: 'interviews', status: 'founder', detail: report.interviews },
    { id: 'real_requests', status: met(qualified.length >= 1), value: qualified.length, target: 1 },
    { id: 'relevant_suppliers', status: met(ready.length >= 10), value: ready.length, target: 10 },
  ];
  report.gate2 = [
    { id: 'qualified_requests', status: met(qualified.length >= 10), value: qualified.length, target: 10 },
    { id: 'independent_buyers', status: met(report.requests.buyers >= 5), value: report.requests.buyers, target: 5 },
    { id: 'liquidity_2plus', status: mature.length ? met(liquid.length / mature.length >= 0.6) : 'not_met', value: report.liquidity.share, target: 0.6 },
    { id: 'useful_contacts', status: met(usefulAll.length >= 3), value: usefulAll.length, target: 3 },
    { id: 'contact_buyers', status: met(report.usefulContacts.buyers >= 2), value: report.usefulContacts.buyers, target: 2 },
  ];
  report.smallSample = mature.length < 10;
  return report;
}

// ---------- text ----------

const REASON_RU = {
  no_quotes: 'нет предложений', price: 'цена', lead_time: 'срок', out_of_stock: 'нет в наличии', not_relevant: 'не подходит',
  buyer_cancelled: 'покупатель отменил', buyer_silent: 'покупатель не отвечает', supplier_silent: 'поставщики не ответили',
  prohibited: 'запрещённая категория', not_b2b: 'не B2B', unclear: 'неясная заявка', duplicate: 'дубль', other: 'другое', unknown: 'причина не указана',
};
const day = (t) => new Date(t).toISOString().slice(0, 10);
const pct = (v) => (v === null ? '—' : `${(v * 100).toFixed(1).replace('.', ',')} %`);
const num = (v, digits = 1) => (v === null ? '—' : Number.isInteger(v) ? String(v) : v.toFixed(digits).replace('.', ','));
const reasons = (obj) => {
  const parts = Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${REASON_RU[k] ?? k} — ${n}`);
  return parts.length ? parts.join('; ') : 'нет';
};
const STATUS_RU = { met: 'выполнено', not_met: 'не выполнено', founder: 'решает основатель' };

export function renderMarkdown(r) {
  const o = r.outcomes;
  const ratio = (x) => `${x.yes} из ${x.of} (${pct(share(x.yes, x.of))}), неизвестно — ${x.unknown}`;
  const lines = [
    '# Отчёт по критериям GATE 1 и GATE 2 (только агрегаты)',
    '',
    `Период: ${r.period.from === null ? '—' : day(r.period.from)} — ${day(r.period.asOf)}. Заявка считается зрелой, когда она закрыта или отменена, наступил срок приёма КП или прошло ${r.period.matureDays} календарных дн. после рассылки [ГИПОТЕЗА, порог задаёт основатель].`,
    '',
    r.smallSample ? `> Малая выборка: зрелых заявок ${r.requests.mature}. Доли неустойчивы, смотрите абсолютные числа.` : null,
    r.smallSample ? '' : null,
    '## Заявки',
    `- Получено: ${r.requests.received} (тестовые и дубли исключены: ${r.requests.excluded}).`,
    `- Квалифицированы и разосланы: ${r.requests.qualified} от ${r.requests.buyers} независимых покупателей; зрелых — ${r.requests.mature}, ещё ждут ответов — ${r.requests.pending}.`,
    `- Ещё не разобраны: ${r.requests.notQualifiedYet}. Отклонены: ${r.requests.rejected} (${reasons(r.requests.rejectedReasons)}).`,
    `- По категориям: ${Object.entries(r.requests.byCategory).map(([c, n]) => `${c} — ${n}`).join('; ') || 'нет'}.`,
    '',
    '## Ликвидность и ответы',
    `- Liquidity 2+: ${r.liquidity.liquid} из ${r.liquidity.of} зрелых (${pct(r.liquidity.share)}). Без двух КП: ${reasons(r.liquidity.failedReasons)}.`,
    `- Первый релевантный ответ (календарные часы, зрелые заявки): медиана ${num(r.firstResponse.medianHours)} ч, P90 ${num(r.firstResponse.p90Hours)} ч, по ${r.firstResponse.answered} заявкам. Без ответа: ${r.firstResponse.noResponse} (${pct(r.firstResponse.noResponseShare)}).`,
    `- КП всего: ${r.quotes.total}, релевантных — ${r.quotes.relevant}. Нерелевантные: ${reasons(r.quotes.irrelevantReasons)}.`,
    '',
    '## Результаты (среди зрелых заявок)',
    `- Выбор поставщика: ${ratio(o.selected)}.`,
    `- Подтверждённый полезный контакт: ${ratio(o.contact)}.`,
    `- Подтверждённая внешняя закупка (полная или частичная): ${ratio(o.purchase)}.`,
    `- Полезных контактов за весь период: ${r.usefulContacts.count} у ${r.usefulContacts.buyers} покупателей.`,
    '',
    '## Поставщики',
    `- В списке: ${r.suppliers.listed}, готовы отвечать: ${r.suppliers.ready}, дали релевантное КП: ${r.suppliers.active}.`,
    `- Готовы отвечать по категориям: ${Object.entries(r.suppliers.readyByCategory).map(([c, n]) => `${c} — ${n}`).join('; ') || 'нет'}.`,
    r.suppliers.thinCategories.length ? `- Меньше трёх поставщиков (риск R1): ${r.suppliers.thinCategories.join(', ')}.` : '- Во всех категориях не меньше трёх поставщиков.',
    '',
    '## Нагрузка оператора',
    `- Минут всего: ${r.operator.minutes} по ${r.operator.requestsWithMinutes} заявкам (без отметки времени: ${r.operator.requestsWithoutMinutes}). В среднем на квалифицированную заявку: ${num(r.operator.perQualified)} мин.`,
    '',
    '## Интервью',
    r.interviews
      ? `- Покупатели: ${r.interviews.buyer} (ориентир 15–20), поставщики: ${r.interviews.supplier} (ориентир 20–30). Проблема подтверждена: да — ${r.interviews.problemYes}, частично — ${r.interviews.problemPartial}.`
      : '- Таблица interviews.csv не передана.',
    '',
    '## GATE 1 — Market Validation',
    `| Критерий | Значение | Порог | Статус |`,
    `|---|---|---|---|`,
    `| Интервью проведены, проблемы подтверждены | ${r.interviews ? `${r.interviews.buyer} + ${r.interviews.supplier}` : '—'} | качественный | ${STATUS_RU.founder} |`,
    `| Первые реальные заявки | ${r.gate1[1].value} | ≥ 1 | ${STATUS_RU[r.gate1[1].status]} |`,
    `| Релевантные поставщики по стартовым категориям | ${r.gate1[2].value} | ≥ 10 | ${STATUS_RU[r.gate1[2].status]} |`,
    '',
    '## GATE 2 — RFQ Validation',
    `| Критерий | Значение | Порог | Статус |`,
    `|---|---|---|---|`,
    `| Квалифицированные заявки | ${r.gate2[0].value} | ≥ 10 | ${STATUS_RU[r.gate2[0].status]} |`,
    `| Независимые покупатели | ${r.gate2[1].value} | ≥ 5 | ${STATUS_RU[r.gate2[1].status]} |`,
    `| Зрелые заявки с двумя независимыми релевантными КП | ${pct(r.gate2[2].value)} | ≥ 60 % | ${STATUS_RU[r.gate2[2].status]} |`,
    `| Подтверждённые полезные контакты | ${r.gate2[3].value} | ≥ 3 | ${STATUS_RU[r.gate2[3].status]} |`,
    `| Покупатели с полезным контактом | ${r.gate2[4].value} | ≥ 2 | ${STATUS_RU[r.gate2[4].status]} |`,
    '',
    r.gate2.every((c) => c.status === 'met')
      ? 'Все числовые критерии GATE 2 выполнены. Решение (GO / CONDITIONAL GO / BLOCKED / PIVOT / NO-GO) принимает основатель и записывает в docs/DECISION_LOG.md вместе с периодом, выборкой и доказательствами.'
      : 'Числовые критерии GATE 2 выполнены не все. Решение о продолжении, смене категорий или оффера принимает основатель (раздел 30.2 мастер-промта).',
    '',
  ];
  return lines.filter((l) => l !== null).join('\n');
}

// ---------- command line ----------

function main(argv) {
  const args = [...argv];
  let folder = null, asOf = null, matureDays = 3, json = false;
  while (args.length) {
    const a = args.shift();
    if (a === '--json') json = true;
    else if (a === '--as-of') {
      asOf = toTime(args.shift() ?? '', false);
      if (asOf === null) fail('--as-of must be YYYY-MM-DD');
    } else if (a === '--mature-days') {
      const v = args.shift() ?? '';
      if (!/^\d{1,2}$/.test(v) || Number(v) < 1) fail('--mature-days must be a whole number from 1 to 99');
      matureDays = Number(v);
    } else if (!folder && !a.startsWith('--')) folder = a;
    else fail(`unknown argument ${a}`);
  }
  if (!folder) fail('Usage: node tools/gate-report/gate-report.mjs <folder> [--as-of YYYY-MM-DD] [--mature-days N] [--json]');
  const dir = resolve(folder);
  // Pilot tables live outside Git (docs/PRIVACY_AND_COMPLIANCE.md, section 4); only the synthetic ones are in the repo.
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const inside = (base) => { const rel = relative(base, dir); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)); };
  const own = ['test', 'template'].some((sub) => inside(resolve(repo, 'tools', 'gate-report', sub)));
  if (inside(repo) && !own) fail('the pilot tables must not be inside the repository folder; keep them in the encrypted pilot folder');
  if (/onedrive|dropbox|google drive/i.test(dir)) {
    console.error('Warning: this folder looks synced to a cloud drive. Pilot tables belong in the encrypted local folder, not in cloud storage.');
  }
  const report = computeReport(readTables(dir), { asOf, matureDays });
  process.stdout.write(json ? JSON.stringify(report, null, 2) + '\n' : renderMarkdown(report));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    console.error('Report refused: ' + error.message);
    process.exitCode = 1;
  }
}
