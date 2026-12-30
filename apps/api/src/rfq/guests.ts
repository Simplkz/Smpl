import { type Comparison, lineTotal, type Offer } from './decide';
import { day, flag, list, object, pick, refuse, text } from '../research/research-body';

// TAP-149: what a supplier without an account says about a request, read strictly, and how it stands beside the offers. What was not said
// stays "not named": a price that was left empty is no zero, a delivery nobody knows is not free.
export const LINE_STATES = ['price', 'none', 'not_supplied', 'on_request', 'unfilled'] as const;
export const DECLINES = ['no_stock', 'not_ours', 'terms', 'time', 'other'] as const;
export const COMPANY_KINDS = ['maker', 'official', 'seller', 'service'] as const;
export const QUESTION_KINDS = ['yes_no', 'number', 'text', 'choice', 'many', 'date'] as const;
export const CONSENT_VERSION = 'guest-contacts-draft-1';
/** Answers by links are numbered from here on: they never mix with the numbers of offers. */
export const GUEST_FROM = 1000;

export interface Question { id: string; kind: (typeof QUESTION_KINDS)[number]; label: string; must: boolean; options?: string[] }
export interface GuestLine { lineNo: number; state: (typeof LINE_STATES)[number]; unitPriceMinor?: string; analog?: string }
export interface GuestBody {
  decline?: { reason: (typeof DECLINES)[number]; note?: string };
  items: GuestLine[]; deliveryMode: 'delivery' | 'pickup' | null; deliveryCostMinor: string | null; vat: 'included' | 'excluded' | null; leadDays: number | null; validUntil: string | null;
  paymentTerms: 'prepay' | 'partial' | 'on_delivery' | 'postpay' | null; prepayPercent: number | null; paymentDays: number | null; warrantyMonths: number | null; comment: string | null; answers: Array<{ id: string; value: string | string[] }>;
}
export interface GuestAnswer { id: string; linkId: string; no: number; version: number; revision: number; contact: { company: string } | null; body: GuestBody | null; sentAt: string; withdrawnAt: string | null }

const whole = (value: unknown, field: string, least: number, most: number): number | null => {
  if (value === undefined || value === null || value === '') return null;
  return typeof value === 'number' && Number.isInteger(value) && value >= least && value <= most ? value : refuse(field);
};
const minor = (value: unknown, field: string, zero: boolean): string => (typeof value === 'string' && /^\d{1,15}$/.test(value) && (zero || !/^0+$/.test(value)) ? value.replace(/^0+(?=\d)/, '') : refuse(field));
const maybe = <T extends string>(value: unknown, field: string, of: readonly T[]): T | null => (value === undefined || value === null || value === '' ? null : pick(value, field, of));

export function readContact(input: unknown) {
  const x = object(input, 'contact', ['company', 'kind', 'bin', 'person', 'phone', 'email']);
  const bin = text(x.bin, 'bin', 12), phone = text(x.phone, 'phone', 30), email = text(x.email, 'email', 200);
  // The fifth digit tells a company from a person: the number of a person is nobody's business here.
  if (bin && !/^\d{4}[456]\d{7}$/.test(bin)) refuse('bin');
  if (phone && !/^\+?[\d\s()-]{10,20}$/.test(phone)) refuse('phone');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) refuse('email');
  if (!phone && !email) refuse('phone');
  return { company: text(x.company, 'company', 200, 2)!, kind: maybe(x.kind, 'kind', COMPANY_KINDS), bin: bin ?? null, person: text(x.person, 'person', 100, 2)!, phone: phone ?? null, email: email ?? null };
}

export function readQuestions(input: unknown): Question[] {
  const items = list(input, 'items', 10).map((row, i) => {
    const at = `items.${i + 1}`, x = object(row, at, ['kind', 'label', 'must', 'options']), kind = pick(x.kind, `${at}.kind`, QUESTION_KINDS), label = text(x.label, `${at}.label`, 200, 2)!, must = flag(x.must, `${at}.must`);
    if (kind !== 'choice' && kind !== 'many') return x.options === undefined ? { id: `q${i + 1}`, kind, label, must } : refuse(`${at}.options`);
    const options = list(x.options, `${at}.options`, 10).map((o) => text(o, `${at}.options`, 100, 1)!);
    if (options.length < 2 || new Set(options).size !== options.length) refuse(`${at}.options`);
    return { id: `q${i + 1}`, kind, label, must, options };
  });
  return items as Question[];
}

/** Lines are answered by the lines of the request, questions by the questions of the buyer. The words a person has typed go to the database to be looked through. */
export function readAnswer(input: unknown, request: { items: Array<{ lineNo: number; analogsAllowed: boolean }>; partialAllowed: boolean; questions: { items: Question[] } | null }, today: string) {
  const x = object(input, 'body', ['decline', 'items', 'deliveryMode', 'deliveryCostMinor', 'vat', 'leadDays', 'validUntil', 'paymentTerms', 'prepayPercent', 'paymentDays', 'warrantyMonths', 'comment', 'answers']);
  const words: Record<string, string> = {}, note = (field: string, value: string | undefined | null) => { if (value) words[field] = value; return value ?? null; };
  const empty: GuestBody = { items: [], deliveryMode: null, deliveryCostMinor: null, vat: null, leadDays: null, validUntil: null, paymentTerms: null, prepayPercent: null, paymentDays: null, warrantyMonths: null, comment: null, answers: [] };
  if (x.decline !== undefined && x.decline !== null) {
    const d = object(x.decline, 'decline', ['reason', 'note']), said = note('decline.note', text(d.note, 'decline.note', 500));
    return { body: { ...empty, decline: { reason: pick(d.reason, 'decline.reason', DECLINES), ...(said ? { note: said } : {}) } }, words };
  }
  const given = new Map<number, GuestLine>();
  list(x.items, 'items', 100).forEach((row, i) => {
    const at = `items.${i + 1}`, y = object(row, at, ['lineNo', 'state', 'unitPriceMinor', 'analog']), line = request.items.find((l) => l.lineNo === y.lineNo), state = pick(y.state, `${at}.state`, LINE_STATES);
    if (!line || given.has(line.lineNo)) return refuse(`${at}.lineNo`);
    if (state !== 'price' && y.unitPriceMinor !== undefined) refuse(`${at}.unitPriceMinor`);
    const analog = note(`${at}.analog`, text(y.analog, `${at}.analog`, 500));
    if (analog && (!line.analogsAllowed || !['price', 'on_request'].includes(state))) refuse(`${at}.analog`);
    given.set(line.lineNo, { lineNo: line.lineNo, state, ...(state === 'price' ? { unitPriceMinor: minor(y.unitPriceMinor, `${at}.unitPriceMinor`, false) } : {}), ...(analog ? { analog } : {}) });
  });
  const items = request.items.map((l) => given.get(l.lineNo) ?? { lineNo: l.lineNo, state: 'unfilled' as const });
  if (!items.some((l) => l.state === 'price' || l.state === 'on_request')) refuse('items');
  const deliveryMode = maybe(x.deliveryMode, 'deliveryMode', ['delivery', 'pickup'] as const), cost = x.deliveryCostMinor === undefined || x.deliveryCostMinor === null ? null : minor(x.deliveryCostMinor, 'deliveryCostMinor', true);
  if (cost !== null && deliveryMode !== 'delivery') refuse('deliveryCostMinor');
  const validUntil = x.validUntil ? day(x.validUntil, 'validUntil', false) : null;
  if (validUntil && validUntil < today) refuse('validUntil');
  const paymentTerms = maybe(x.paymentTerms, 'paymentTerms', ['prepay', 'partial', 'on_delivery', 'postpay'] as const), percent = whole(x.prepayPercent, 'prepayPercent', 1, 99), days = whole(x.paymentDays, 'paymentDays', 1, 365);
  if ((percent !== null) !== (paymentTerms === 'partial')) refuse('prepayPercent');
  if ((days !== null) !== (paymentTerms === 'postpay')) refuse('paymentDays');
  const asked = request.questions?.items ?? [], said = new Map(list(x.answers ?? [], 'answers', 10).map((row) => { const y = object(row, 'answers', ['id', 'value']); return [y.id, y.value] as const; }));
  if ([...said.keys()].some((id) => !asked.some((q) => q.id === id))) refuse('answers');
  const answers = asked.flatMap((q): GuestBody['answers'] => {
    const at = `answers.${q.id}`, value = said.get(q.id);
    if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) return q.must ? refuse(at) : [];
    if (q.kind === 'many') {
      const chosen = list(value, at, 10);
      return chosen.every((v) => q.options!.includes(v as string)) && new Set(chosen).size === chosen.length ? [{ id: q.id, value: chosen as string[] }] : refuse(at);
    }
    const one = text(value, at, 1000, 1)!;
    if (q.kind === 'yes_no' ? !['yes', 'no'].includes(one) : q.kind === 'choice' ? !q.options!.includes(one) : q.kind === 'number' ? !/^-?\d{1,12}(\.\d{1,3})?$/.test(one) : q.kind === 'date' ? !day(one, at, false) : false) refuse(at);
    if (q.kind === 'text') note(at, one);
    return [{ id: q.id, value: one }];
  });
  return { body: { items, deliveryMode, deliveryCostMinor: cost, vat: maybe(x.vat, 'vat', ['included', 'excluded'] as const), leadDays: whole(x.leadDays, 'leadDays', 0, 365), validUntil, paymentTerms, prepayPercent: percent, paymentDays: days,
    warrantyMonths: whole(x.warrantyMonths, 'warrantyMonths', 0, 240), comment: note('comment', text(x.comment, 'comment', 1000)), answers } satisfies GuestBody, words };
}

/** The end of that day in Kazakhstan. */
export const endOf = (date: string | null) => (date ? new Date(`${date}T23:59:59+05:00`).toISOString() : null);
export type Lack = 'lines' | 'delivery' | 'vat' | 'leadDays' | 'validUntil';
/** What the answer does not say. Without the last four no full cost can be counted, so it does not enter a decision. */
export function lacks(body: GuestBody): Lack[] {
  return ([['lines', body.items.some((l) => l.state !== 'price')], ['delivery', !body.deliveryMode || (body.deliveryMode === 'delivery' && body.deliveryCostMinor === null)], ['vat', !body.vat], ['leadDays', body.leadDays === null], ['validUntil', !body.validUntil]] as Array<[Lack, boolean]>)
    .filter(([, yes]) => yes).map(([code]) => code);
}

/** The table of a request with the answers by links beside the offers. The table of the offers themselves is not changed. */
export function withGuests(table: Comparison, guests: GuestAnswer[], now = new Date()): Comparison {
  const live = guests.filter((g) => g.body && !g.withdrawnAt && !g.body.decline);
  if (!live.length) return table;
  const offers = live.map((g): Offer => {
    const b = g.body!, until = endOf(b.validUntil), outdated = g.revision < table.request.revision, incomplete = lacks(b).some((x) => x !== 'lines'), expired = until !== null && new Date(until) <= now;
    return { supplierNo: GUEST_FROM + g.no, supplierVerified: false, version: g.version, incomplete, outdated, status: expired ? 'expired' : 'active', comparable: !outdated && !incomplete && !expired, offeredLines: b.items.filter((l) => l.state === 'price').length,
      deliveryMode: b.deliveryMode ?? 'delivery', deliveryCostMinor: b.deliveryCostMinor ?? '0', vatIncluded: b.vat === 'included', leadDays: b.leadDays ?? 0, validUntil: until ?? '', paymentTerms: b.paymentTerms, prepayPercent: b.prepayPercent, paymentDays: b.paymentDays, warrantyMonths: b.warrantyMonths, submittedAt: g.sentAt };
  });
  return { ...table, offers: [...table.offers, ...offers], lines: table.lines.map((line) => ({ ...line, offers: [...line.offers, ...live.flatMap((g) => {
    const said = g.revision < table.request.revision ? undefined : g.body!.items.find((l) => l.lineNo === line.lineNo);
    return said?.state === 'price' ? [{ supplierNo: GUEST_FROM + g.no, availability: 'in_stock', unitPriceMinor: said.unitPriceMinor!, qty: line.qty, lineTotalMinor: lineTotal(said.unitPriceMinor!, line.qty).toString(), analog: Boolean(said.analog), analogNote: said.analog ?? null, short: false, stockUnknown: true as const, expired: offers.find((o) => o.supplierNo === GUEST_FROM + g.no)!.status === 'expired' }] : [];
  })] })) };
}
