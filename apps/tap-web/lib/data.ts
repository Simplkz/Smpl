// Fictional data for the mock-ups. Every company, person, address and number here is invented;
// no real client data may be added to this file (AGENTS.md, PRIVACY_AND_COMPLIANCE.md).
import type { DeliveryMode, OfferVersion, RequestItem, Unit, VatStatus } from './compare.ts';

export type Lang = 'ru' | 'kk';
export const langs: Lang[] = ['ru', 'kk'];
export type Text = Record<Lang, string>;

export type RequestStatus = 'draft' | 'open' | 'closed' | 'cancelled' | 'expired';
export type CategoryCode = 'electrical' | 'fasteners' | 'tools';

export const categories: Array<{ code: CategoryCode; name: Text }> = [
  { code: 'electrical', name: { ru: 'Электротехника', kk: 'Электротехника' } },
  { code: 'fasteners', name: { ru: 'Крепёж и расходники', kk: 'Бекіткіштер мен шығын материалдары' } },
  { code: 'tools', name: { ru: 'Инструмент', kk: 'Құрал-саймандар' } },
];

export const units: Array<{ code: Unit; name: Text }> = [
  { code: 'pcs', name: { ru: 'шт', kk: 'дана' } },
  { code: 'm', name: { ru: 'м', kk: 'м' } },
  { code: 'kg', name: { ru: 'кг', kk: 'кг' } },
  { code: 'pack', name: { ru: 'уп', kk: 'қаптама' } },
];

export interface DemoRequest {
  id: string;
  publicNo: string;
  title: Text;
  category: CategoryCode;
  city: Text;
  status: RequestStatus;
  publishedAt: string; // ISO, shown in Asia/Aqtobe
  offersDueAt: string;
  neededBy: string;
  budgetMinor: number | null;
  budgetVisible: boolean;
  deliveryWanted: DeliveryMode;
  vatInvoiceNeeded: boolean;
  note: Text;
  items: Array<RequestItem & { title: Text; specs: Text; analogsAllowed: boolean }>;
  mine: boolean; // belongs to the demo buyer company
}

export interface DemoOffer {
  id: string;
  requestId: string;
  supplier: Text; // fictional supplier name, visible to the buyer only
  supplierCity: Text;
  submittedAt: string;
  versionNo: number;
  validUntil: string;
  leadTimeDays: number;
  inStock: boolean;
  paymentTerms: Text; // informational: payment happens outside the platform
  comment: Text;
  version: OfferVersion & { vatStatus: VatStatus };
  contact: { person: Text; phone: string; email: string };
}

const aktobe: Text = { ru: 'Актобе', kk: 'Ақтөбе' };

export const requests: DemoRequest[] = [
  {
    id: 'r101',
    publicNo: 'TAP-2026-000101',
    title: { ru: 'Кабель и автоматические выключатели для цеха', kk: 'Цехқа арналған кабель мен автоматты ажыратқыштар' },
    category: 'electrical',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-14T04:30:00Z',
    offersDueAt: '2026-12-18T12:00:00Z',
    neededBy: '2026-12-25',
    budgetMinor: 120_000_000,
    budgetVisible: false,
    deliveryWanted: 'to_buyer',
    vatInvoiceNeeded: true,
    note: {
      ru: 'Доставка до склада в промзоне. Нужны сертификаты соответствия.',
      kk: 'Өнеркәсіптік аймақтағы қоймаға дейін жеткізу. Сәйкестік сертификаттары қажет.',
    },
    items: [
      {
        id: 'i1', name: 'cable', qty: 500, unit: 'm', analogsAllowed: false,
        title: { ru: 'Кабель ВВГнг-LS 3×2,5', kk: 'ВВГнг-LS 3×2,5 кабелі' },
        specs: { ru: 'ГОСТ, бухты по 100 м', kk: 'МЕМСТ, 100 м орамдар' },
      },
      {
        id: 'i2', name: 'breaker', qty: 40, unit: 'pcs', analogsAllowed: true,
        title: { ru: 'Автоматический выключатель 1P C16', kk: '1P C16 автоматты ажыратқышы' },
        specs: { ru: 'Отключающая способность 4,5 кА', kk: 'Ажырату қабілеті 4,5 кА' },
      },
    ],
    mine: true,
  },
  {
    id: 'r102',
    publicNo: 'TAP-2026-000102',
    title: { ru: 'Анкерные болты для монтажа стеллажей', kk: 'Сөрелерді орнатуға арналған анкерлік бұрандамалар' },
    category: 'fasteners',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-15T03:10:00Z',
    offersDueAt: '2026-12-19T12:00:00Z',
    neededBy: '2026-12-22',
    budgetMinor: null,
    budgetVisible: false,
    deliveryWanted: 'to_buyer',
    vatInvoiceNeeded: false,
    note: { ru: 'Можно частями.', kk: 'Бөліп жеткізуге болады.' },
    items: [
      {
        id: 'i1', name: 'anchor', qty: 30, unit: 'pack', analogsAllowed: true,
        title: { ru: 'Анкерный болт 10×100, упаковка 50 шт', kk: '10×100 анкерлік бұрандама, 50 дана қаптама' },
        specs: { ru: 'Оцинкованный', kk: 'Мырышталған' },
      },
    ],
    mine: true,
  },
  {
    id: 'r103',
    publicNo: 'TAP-2026-000097',
    title: { ru: 'Перфоратор и буры для ремонта', kk: 'Жөндеуге арналған перфоратор мен бұрғылар' },
    category: 'tools',
    city: aktobe,
    status: 'closed',
    publishedAt: '2026-12-02T05:00:00Z',
    offersDueAt: '2026-12-06T12:00:00Z',
    neededBy: '2026-12-10',
    budgetMinor: null,
    budgetVisible: false,
    deliveryWanted: 'pickup',
    vatInvoiceNeeded: false,
    note: { ru: 'Самовывоз.', kk: 'Өзі алып кету.' },
    items: [
      {
        id: 'i1', name: 'hammer', qty: 2, unit: 'pcs', analogsAllowed: true,
        title: { ru: 'Перфоратор SDS-plus 800 Вт', kk: 'SDS-plus 800 Вт перфораторы' },
        specs: { ru: 'С кейсом', kk: 'Кейсімен' },
      },
    ],
    mine: true,
  },
  {
    id: 'r201',
    publicNo: 'TAP-2026-000105',
    title: { ru: 'Светодиодные светильники для офиса', kk: 'Кеңсеге арналған жарықдиодты шамдар' },
    category: 'electrical',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-15T06:00:00Z',
    offersDueAt: '2026-12-20T12:00:00Z',
    neededBy: '2026-12-28',
    budgetMinor: 45_000_000,
    budgetVisible: true,
    deliveryWanted: 'to_buyer',
    vatInvoiceNeeded: true,
    note: { ru: 'Монтаж не нужен.', kk: 'Орнату қажет емес.' },
    items: [
      {
        id: 'i1', name: 'panel', qty: 60, unit: 'pcs', analogsAllowed: true,
        title: { ru: 'Светильник LED 600×600, 36 Вт', kk: 'LED 600×600 шамы, 36 Вт' },
        specs: { ru: '4000 K, IP40', kk: '4000 K, IP40' },
      },
    ],
    mine: false,
  },
  {
    id: 'r202',
    publicNo: 'TAP-2026-000106',
    title: { ru: 'Саморезы и дюбели для отделки', kk: 'Әрлеуге арналған өздігінен бұралатын шегелер мен дюбельдер' },
    category: 'fasteners',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-15T07:20:00Z',
    offersDueAt: '2026-12-19T12:00:00Z',
    neededBy: '2026-12-21',
    budgetMinor: null,
    budgetVisible: false,
    deliveryWanted: 'pickup',
    vatInvoiceNeeded: false,
    note: { ru: 'Заберём сами.', kk: 'Өзіміз алып кетеміз.' },
    items: [
      {
        id: 'i1', name: 'screws', qty: 25, unit: 'kg', analogsAllowed: true,
        title: { ru: 'Саморез по дереву 3,5×35', kk: 'Ағашқа арналған 3,5×35 өздігінен бұралатын шеге' },
        specs: { ru: 'Жёлтый цинк', kk: 'Сары мырыш' },
      },
    ],
    mine: false,
  },
];

const person = (ru: string, kk: string): Text => ({ ru, kk });

export const offers: DemoOffer[] = [
  {
    id: 'o1', requestId: 'r101', versionNo: 2,
    supplier: { ru: 'Поставщик «Альфа» (демо)', kk: '«Альфа» жеткізушісі (демо)' }, supplierCity: aktobe,
    submittedAt: '2026-12-15T05:40:00Z', validUntil: '2026-12-29', leadTimeDays: 3, inStock: true,
    paymentTerms: { ru: '50 % предоплата, остаток после поставки', kk: '50 % алдын ала төлем, қалғаны жеткізгеннен кейін' },
    comment: { ru: 'Сертификаты приложим к поставке.', kk: 'Сертификаттарды жеткізілімге қоса береміз.' },
    version: {
      vatStatus: 'payer', deliveryMode: 'to_buyer', deliveryMinor: 1_500_000,
      lines: [
        { itemId: 'i1', qty: 500, unit: 'm', unitPriceMinor: 52_000, isAnalog: false },
        { itemId: 'i2', qty: 40, unit: 'pcs', unitPriceMinor: 185_000, isAnalog: false },
      ],
    },
    contact: { person: person('Айгерим (вымышленное лицо)', 'Айгерім (ойдан шығарылған тұлға)'), phone: '+7 700 000 00 01', email: 'alpha@example.invalid' },
  },
  {
    id: 'o2', requestId: 'r101', versionNo: 1,
    supplier: { ru: 'Поставщик «Бета» (демо)', kk: '«Бета» жеткізушісі (демо)' }, supplierCity: aktobe,
    submittedAt: '2026-12-15T07:05:00Z', validUntil: '2026-12-24', leadTimeDays: 5, inStock: true,
    paymentTerms: { ru: 'Оплата по факту поставки', kk: 'Жеткізу фактісі бойынша төлем' },
    comment: { ru: 'Не плательщик НДС. Автоматы — аналог другого бренда.', kk: 'ҚҚС төлеушісі емес. Ажыратқыштар — басқа брендтің баламасы.' },
    version: {
      vatStatus: 'non_payer', deliveryMode: 'to_buyer', deliveryMinor: 0,
      lines: [
        { itemId: 'i1', qty: 500, unit: 'm', unitPriceMinor: 58_500, isAnalog: false },
        { itemId: 'i2', qty: 40, unit: 'pcs', unitPriceMinor: 190_000, isAnalog: true },
      ],
    },
    contact: { person: person('Ерлан (вымышленное лицо)', 'Ерлан (ойдан шығарылған тұлға)'), phone: '+7 700 000 00 02', email: 'beta@example.invalid' },
  },
  {
    id: 'o3', requestId: 'r101', versionNo: 1,
    supplier: { ru: 'Поставщик «Гамма» (демо)', kk: '«Гамма» жеткізушісі (демо)' }, supplierCity: aktobe,
    submittedAt: '2026-12-15T08:15:00Z', validUntil: '2026-12-22', leadTimeDays: 2, inStock: true,
    paymentTerms: { ru: '100 % предоплата', kk: '100 % алдын ала төлем' },
    comment: { ru: 'Есть только кабель.', kk: 'Тек кабель бар.' },
    version: {
      vatStatus: 'payer', deliveryMode: 'to_buyer', deliveryMinor: 800_000,
      lines: [{ itemId: 'i1', qty: 500, unit: 'm', unitPriceMinor: 47_000, isAnalog: false }],
    },
    contact: { person: person('Марат (вымышленное лицо)', 'Марат (ойдан шығарылған тұлға)'), phone: '+7 700 000 00 03', email: 'gamma@example.invalid' },
  },
  {
    id: 'o4', requestId: 'r101', versionNo: 1,
    supplier: { ru: 'Поставщик «Дельта» (демо)', kk: '«Дельта» жеткізушісі (демо)' }, supplierCity: aktobe,
    submittedAt: '2026-12-15T09:00:00Z', validUntil: '2026-12-25', leadTimeDays: 7, inStock: false,
    paymentTerms: { ru: 'Обсуждается', kk: 'Талқыланады' },
    comment: { ru: 'Стоимость доставки уточним после расчёта.', kk: 'Жеткізу құнын есептегеннен кейін нақтылаймыз.' },
    version: {
      vatStatus: 'payer', deliveryMode: 'to_buyer', deliveryMinor: null,
      lines: [
        { itemId: 'i1', qty: 500, unit: 'm', unitPriceMinor: 49_000, isAnalog: false },
        { itemId: 'i2', qty: 40, unit: 'pcs', unitPriceMinor: 170_000, isAnalog: false },
      ],
    },
    contact: { person: person('Динара (вымышленное лицо)', 'Динара (ойдан шығарылған тұлға)'), phone: '+7 700 000 00 04', email: 'delta@example.invalid' },
  },
  {
    id: 'o5', requestId: 'r102', versionNo: 1,
    supplier: { ru: 'Поставщик «Альфа» (демо)', kk: '«Альфа» жеткізушісі (демо)' }, supplierCity: aktobe,
    submittedAt: '2026-12-15T09:30:00Z', validUntil: '2026-12-26', leadTimeDays: 1, inStock: true,
    paymentTerms: { ru: 'Оплата по факту поставки', kk: 'Жеткізу фактісі бойынша төлем' },
    comment: { ru: '', kk: '' },
    version: {
      vatStatus: 'payer', deliveryMode: 'to_buyer', deliveryMinor: 500_000,
      lines: [{ itemId: 'i1', qty: 30, unit: 'pack', unitPriceMinor: 420_000, isAnalog: false }],
    },
    contact: { person: person('Айгерим (вымышленное лицо)', 'Айгерім (ойдан шығарылған тұлға)'), phone: '+7 700 000 00 01', email: 'alpha@example.invalid' },
  },
];

// The demo supplier company "Альфа" sees only its own offers (visibility rule: supplier A never sees B).
export const demoSupplierOfferIds = ['o1', 'o5'];

export const findRequest = (id: string) => requests.find((request) => request.id === id);
export const offersFor = (requestId: string) => offers.filter((offer) => offer.requestId === requestId);
