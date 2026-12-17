// Fictional data for the mock-ups. Every company, person, address and number here is invented;
// no real client data may be added to this file (AGENTS.md, PRIVACY_AND_COMPLIANCE.md).
import type { DeliveryMode, OfferVersion, RequestItem, Unit, VatStatus } from './compare.ts';

export type Lang = 'ru' | 'kk' | 'en';
export const langs: Lang[] = ['ru', 'kk', 'en'];
export type Text = Record<Lang, string>;

export type RequestStatus = 'draft' | 'open' | 'closed' | 'cancelled' | 'expired';
export type CategoryCode = 'electrical' | 'fasteners' | 'tools';

export const categories: Array<{ code: CategoryCode; name: Text }> = [
  { code: 'electrical', name: { ru: 'Электротехника', kk: 'Электротехника', en: 'Electrical' } },
  { code: 'fasteners', name: { ru: 'Крепёж и расходники', kk: 'Бекіткіштер мен шығын материалдары', en: 'Fasteners and consumables' } },
  { code: 'tools', name: { ru: 'Инструмент', kk: 'Құрал-саймандар', en: 'Tools' } },
];

export const units: Array<{ code: Unit; name: Text }> = [
  { code: 'pcs', name: { ru: 'шт', kk: 'дана', en: 'pcs' } },
  { code: 'm', name: { ru: 'м', kk: 'м', en: 'm' } },
  { code: 'kg', name: { ru: 'кг', kk: 'кг', en: 'kg' } },
  { code: 'pack', name: { ru: 'уп', kk: 'қаптама', en: 'pack' } },
];

export interface DemoRequest {
  id: string;
  publicNo: string;
  title: Text;
  category: string; // a category code from lib/catalog.ts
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
  items: Array<RequestItem & { title: Text; specs: Text; analogsAllowed: boolean; photos?: string[] }>; // photos: how the product should look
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
  // For each line offered as an analog: what exactly is offered instead, and optional photos.
  analogs?: Partial<Record<string, { name: Text; photos: string[] }>>;
}

const aktobe: Text = { ru: 'Актобе', kk: 'Ақтөбе', en: 'Aktobe' };

export const requests: DemoRequest[] = [
  {
    id: 'r101',
    publicNo: 'OFM-2026-000101',
    title: { ru: 'Кабель и автоматические выключатели для цеха', kk: 'Цехқа арналған кабель мен автоматты ажыратқыштар', en: 'Cable and circuit breakers for the workshop' },
    category: 'cables',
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
      en: 'Delivery to a warehouse in the industrial zone. Certificates of conformity required.',
    },
    items: [
      {
        id: 'i1', name: 'cable', qty: 500, unit: 'm', analogsAllowed: false,
        title: { ru: 'Кабель ВВГнг-LS 3×2,5', kk: 'ВВГнг-LS 3×2,5 кабелі', en: 'Cable VVGng-LS 3×2.5' },
        specs: { ru: 'ГОСТ, бухты по 100 м', kk: 'МЕМСТ, 100 м орамдар', en: 'GOST, 100 m coils' },
      },
      {
        id: 'i2', name: 'breaker', qty: 40, unit: 'pcs', analogsAllowed: true,
        title: { ru: 'Автоматический выключатель 1P C16', kk: '1P C16 автоматты ажыратқышы', en: 'Circuit breaker 1P C16' },
        specs: { ru: 'Отключающая способность 4,5 кА', kk: 'Ажырату қабілеті 4,5 кА', en: 'Breaking capacity 4.5 kA' },
        photos: ['/demo/breaker-request.svg'],
      },
    ],
    mine: true,
  },
  {
    id: 'r102',
    publicNo: 'OFM-2026-000102',
    title: { ru: 'Анкерные болты для монтажа стеллажей', kk: 'Сөрелерді орнатуға арналған анкерлік бұрандамалар', en: 'Anchor bolts for installing shelving' },
    category: 'anchors',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-15T03:10:00Z',
    offersDueAt: '2026-12-19T12:00:00Z',
    neededBy: '2026-12-22',
    budgetMinor: null,
    budgetVisible: false,
    deliveryWanted: 'to_buyer',
    vatInvoiceNeeded: false,
    note: { ru: 'Можно частями.', kk: 'Бөліп жеткізуге болады.', en: 'Partial deliveries are fine.' },
    items: [
      {
        id: 'i1', name: 'anchor', qty: 30, unit: 'pack', analogsAllowed: true,
        title: { ru: 'Анкерный болт 10×100, упаковка 50 шт', kk: '10×100 анкерлік бұрандама, 50 дана қаптама', en: 'Anchor bolt 10×100, pack of 50' },
        specs: { ru: 'Оцинкованный', kk: 'Мырышталған', en: 'Galvanised' },
      },
    ],
    mine: true,
  },
  {
    id: 'r103',
    publicNo: 'OFM-2026-000097',
    title: { ru: 'Перфоратор и буры для ремонта', kk: 'Жөндеуге арналған перфоратор мен бұрғылар', en: 'Rotary hammer and drill bits for renovation' },
    category: 'power_tools',
    city: aktobe,
    status: 'closed',
    publishedAt: '2026-12-02T05:00:00Z',
    offersDueAt: '2026-12-06T12:00:00Z',
    neededBy: '2026-12-10',
    budgetMinor: null,
    budgetVisible: false,
    deliveryWanted: 'pickup',
    vatInvoiceNeeded: false,
    note: { ru: 'Самовывоз.', kk: 'Өзі алып кету.', en: 'Pickup.' },
    items: [
      {
        id: 'i1', name: 'hammer', qty: 2, unit: 'pcs', analogsAllowed: true,
        title: { ru: 'Перфоратор SDS-plus 800 Вт', kk: 'SDS-plus 800 Вт перфораторы', en: 'Rotary hammer SDS-plus 800 W' },
        specs: { ru: 'С кейсом', kk: 'Кейсімен', en: 'With case' },
      },
    ],
    mine: true,
  },
  {
    id: 'r201',
    publicNo: 'OFM-2026-000105',
    title: { ru: 'Светодиодные светильники для офиса', kk: 'Кеңсеге арналған жарықдиодты шамдар', en: 'LED light fittings for the office' },
    category: 'lighting',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-15T06:00:00Z',
    offersDueAt: '2026-12-20T12:00:00Z',
    neededBy: '2026-12-28',
    budgetMinor: 45_000_000,
    budgetVisible: true,
    deliveryWanted: 'to_buyer',
    vatInvoiceNeeded: true,
    note: { ru: 'Монтаж не нужен.', kk: 'Орнату қажет емес.', en: 'No installation needed.' },
    items: [
      {
        id: 'i1', name: 'panel', qty: 60, unit: 'pcs', analogsAllowed: true,
        title: { ru: 'Светильник LED 600×600, 36 Вт', kk: 'LED 600×600 шамы, 36 Вт', en: 'LED panel 600×600, 36 W' },
        specs: { ru: '4000 K, IP40', kk: '4000 K, IP40', en: '4000 K, IP40' },
        photos: ['/demo/led-panel-request.svg'],
      },
    ],
    mine: false,
  },
  {
    id: 'r202',
    publicNo: 'OFM-2026-000106',
    title: { ru: 'Саморезы и дюбели для отделки', kk: 'Әрлеуге арналған өздігінен бұралатын шегелер мен дюбельдер', en: 'Screws and wall plugs for finishing work' },
    category: 'screws',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-15T07:20:00Z',
    offersDueAt: '2026-12-19T12:00:00Z',
    neededBy: '2026-12-21',
    budgetMinor: null,
    budgetVisible: false,
    deliveryWanted: 'pickup',
    vatInvoiceNeeded: false,
    note: { ru: 'Заберём сами.', kk: 'Өзіміз алып кетеміз.', en: 'We will collect it ourselves.' },
    items: [
      {
        id: 'i1', name: 'screws', qty: 25, unit: 'kg', analogsAllowed: true,
        title: { ru: 'Саморез по дереву 3,5×35', kk: 'Ағашқа арналған 3,5×35 өздігінен бұралатын шеге', en: 'Wood screw 3.5×35' },
        specs: { ru: 'Жёлтый цинк', kk: 'Сары мырыш', en: 'Yellow zinc' },
      },
    ],
    mine: false,
  },
  {
    id: 'r203',
    publicNo: 'OFM-2026-000107',
    title: { ru: 'Зимняя спецодежда для бригады', kk: 'Бригадаға арналған қысқы арнайы киім', en: 'Winter workwear for a crew' },
    category: 'workwear',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-16T03:00:00Z',
    offersDueAt: '2026-12-21T12:00:00Z',
    neededBy: '2026-12-26',
    budgetMinor: null,
    budgetVisible: false,
    deliveryWanted: 'to_buyer',
    vatInvoiceNeeded: true,
    note: { ru: 'Размеры уточним после выбора поставщика.', kk: 'Өлшемдерді жеткізушіні таңдағаннан кейін нақтылаймыз.', en: 'Sizes will be confirmed after choosing a supplier.' },
    items: [
      {
        id: 'i1', name: 'suit', qty: 20, unit: 'pcs', analogsAllowed: true,
        title: { ru: 'Костюм утеплённый рабочий', kk: 'Жылытылған жұмыс костюмі', en: 'Insulated work suit' },
        specs: { ru: 'Размеры 48–56, светоотражающие полосы', kk: '48–56 өлшемдер, жарық шағылыстыратын жолақтар', en: 'Sizes 48–56, reflective stripes' },
      },
    ],
    mine: false,
  },
  {
    id: 'r204',
    publicNo: 'OFM-2026-000108',
    title: { ru: 'Бумага А4 для офиса', kk: 'Кеңсеге арналған А4 қағазы', en: 'A4 paper for the office' },
    category: 'paper',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-16T04:10:00Z',
    offersDueAt: '2026-12-20T12:00:00Z',
    neededBy: '2026-12-24',
    budgetMinor: null,
    budgetVisible: false,
    deliveryWanted: 'to_buyer',
    vatInvoiceNeeded: false,
    note: { ru: 'Доставка в офис в центре.', kk: 'Орталықтағы кеңсеге жеткізу.', en: 'Delivery to an office in the centre.' },
    items: [
      {
        id: 'i1', name: 'paper', qty: 100, unit: 'pack', analogsAllowed: true,
        title: { ru: 'Бумага А4, пачка 500 листов', kk: 'А4 қағазы, 500 парақ бума', en: 'A4 paper, ream of 500 sheets' },
        specs: { ru: '80 г/м², класс C', kk: '80 г/м², C класы', en: '80 g/m², class C' },
      },
    ],
    mine: false,
  },
  {
    id: 'r205',
    publicNo: 'OFM-2026-000109',
    title: { ru: 'Арматура для фундамента', kk: 'Іргетасқа арналған арматура', en: 'Rebar for a foundation' },
    category: 'rebar',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-16T05:30:00Z',
    offersDueAt: '2026-12-22T12:00:00Z',
    neededBy: '2027-01-10',
    budgetMinor: 450_000_000,
    budgetVisible: true,
    deliveryWanted: 'to_buyer',
    vatInvoiceNeeded: true,
    note: { ru: 'Нужен сертификат качества на партию.', kk: 'Партияға сапа сертификаты қажет.', en: 'A quality certificate for the batch is required.' },
    items: [
      {
        id: 'i1', name: 'rebar', qty: 3000, unit: 'kg', analogsAllowed: false,
        title: { ru: 'Арматура А500С, 12 мм', kk: 'А500С арматурасы, 12 мм', en: 'Rebar A500C, 12 mm' },
        specs: { ru: 'Прутки по 11,7 м', kk: '11,7 м шыбықтар', en: 'Bars of 11.7 m' },
      },
    ],
    mine: false,
  },
  {
    id: 'r206',
    publicNo: 'OFM-2026-000110',
    title: { ru: 'Фильтры для седельных тягачей', kk: 'Ер-тоқымды тартқыштарға арналған сүзгілер', en: 'Filters for tractor units' },
    category: 'truck_parts',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-16T06:15:00Z',
    offersDueAt: '2026-12-21T12:00:00Z',
    neededBy: '2026-12-27',
    budgetMinor: null,
    budgetVisible: false,
    deliveryWanted: 'pickup',
    vatInvoiceNeeded: true,
    note: { ru: 'Можно оригинал или качественный аналог.', kk: 'Түпнұсқа немесе сапалы баламасы болады.', en: 'Original or a good-quality equivalent.' },
    items: [
      {
        id: 'i1', name: 'filters', qty: 6, unit: 'pack', analogsAllowed: true,
        title: { ru: 'Комплект фильтров: масляный, топливный, воздушный', kk: 'Сүзгілер жиынтығы: май, отын, ауа', en: 'Filter set: oil, fuel and air' },
        specs: { ru: 'Для дизельного тягача, модель укажем поставщику', kk: 'Дизельді тартқышқа, үлгісін жеткізушіге айтамыз', en: 'For a diesel tractor unit; the model is given to the supplier' },
      },
    ],
    mine: false,
  },
  {
    id: 'r207',
    publicNo: 'OFM-2026-000111',
    title: { ru: 'Моющие средства для уборки офиса', kk: 'Кеңсені жинауға арналған жуғыш құралдар', en: 'Detergents for office cleaning' },
    category: 'detergents',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-16T07:00:00Z',
    offersDueAt: '2026-12-20T12:00:00Z',
    neededBy: '2026-12-23',
    budgetMinor: null,
    budgetVisible: false,
    deliveryWanted: 'to_buyer',
    vatInvoiceNeeded: false,
    note: { ru: 'Поставка раз в месяц, сейчас — первая партия.', kk: 'Айына бір рет жеткізу, қазір — бірінші партия.', en: 'Monthly supply; this is the first batch.' },
    items: [
      {
        id: 'i1', name: 'floor', qty: 40, unit: 'pcs', analogsAllowed: true,
        title: { ru: 'Средство для мытья полов, канистра 5 л', kk: 'Еден жууға арналған құрал, 5 л канистр', en: 'Floor cleaner, 5 l canister' },
        specs: { ru: 'Концентрат, без резкого запаха', kk: 'Концентрат, өткір иіссіз', en: 'Concentrate, no strong smell' },
      },
    ],
    mine: false,
  },
  {
    id: 'r208',
    publicNo: 'OFM-2026-000112',
    title: { ru: 'Ноутбуки для бухгалтерии', kk: 'Бухгалтерияға арналған ноутбуктер', en: 'Laptops for the accounts team' },
    category: 'computers',
    city: aktobe,
    status: 'open',
    publishedAt: '2026-12-16T08:20:00Z',
    offersDueAt: '2026-12-23T12:00:00Z',
    neededBy: '2027-01-15',
    budgetMinor: 300_000_000,
    budgetVisible: true,
    deliveryWanted: 'to_buyer',
    vatInvoiceNeeded: true,
    note: { ru: 'Гарантия не менее 12 месяцев.', kk: 'Кепілдік кемінде 12 ай.', en: 'Warranty of at least 12 months.' },
    items: [
      {
        id: 'i1', name: 'laptop', qty: 5, unit: 'pcs', analogsAllowed: true,
        title: { ru: 'Ноутбук 15,6", 16 ГБ, SSD 512 ГБ', kk: 'Ноутбук 15,6", 16 ГБ, SSD 512 ГБ', en: 'Laptop 15.6", 16 GB, 512 GB SSD' },
        specs: { ru: 'Процессор не старше 2024 года', kk: 'Процессор 2024 жылдан ескі емес', en: 'Processor from 2024 or newer' },
      },
    ],
    mine: false,
  },
];

const person = (ru: string, kk: string, en: string): Text => ({ ru, kk, en });

export const offers: DemoOffer[] = [
  {
    id: 'o1', requestId: 'r101', versionNo: 2,
    supplier: { ru: 'Поставщик «Альфа» (демо)', kk: '«Альфа» жеткізушісі (демо)', en: 'Supplier “Alfa” (demo)' }, supplierCity: aktobe,
    submittedAt: '2026-12-15T05:40:00Z', validUntil: '2026-12-29', leadTimeDays: 3, inStock: true,
    paymentTerms: { ru: '50 % предоплата, остаток после поставки', kk: '50 % алдын ала төлем, қалғаны жеткізгеннен кейін', en: '50% prepayment, balance after delivery' },
    comment: { ru: 'Сертификаты приложим к поставке.', kk: 'Сертификаттарды жеткізілімге қоса береміз.', en: 'Certificates will come with the delivery.' },
    version: {
      vatStatus: 'payer', deliveryMode: 'to_buyer', deliveryMinor: 1_500_000,
      lines: [
        { itemId: 'i1', qty: 500, unit: 'm', unitPriceMinor: 52_000, isAnalog: false },
        { itemId: 'i2', qty: 40, unit: 'pcs', unitPriceMinor: 185_000, isAnalog: false },
      ],
    },
    contact: { person: person('Айгерим (вымышленное лицо)', 'Айгерім (ойдан шығарылған тұлға)', 'Aigerim (fictional person)'), phone: '+7 700 000 00 01', email: 'alpha@example.invalid' },
  },
  {
    id: 'o2', requestId: 'r101', versionNo: 1,
    supplier: { ru: 'Поставщик «Бета» (демо)', kk: '«Бета» жеткізушісі (демо)', en: 'Supplier “Beta” (demo)' }, supplierCity: aktobe,
    submittedAt: '2026-12-15T07:05:00Z', validUntil: '2026-12-24', leadTimeDays: 5, inStock: true,
    paymentTerms: { ru: 'Оплата по факту поставки', kk: 'Жеткізу фактісі бойынша төлем', en: 'Payment on delivery' },
    comment: { ru: 'Не плательщик НДС. Автоматы — аналог другого бренда.', kk: 'ҚҚС төлеушісі емес. Ажыратқыштар — басқа брендтің баламасы.', en: 'Not a VAT payer. The breakers are an equivalent from another brand.' },
    version: {
      vatStatus: 'non_payer', deliveryMode: 'to_buyer', deliveryMinor: 0,
      lines: [
        { itemId: 'i1', qty: 500, unit: 'm', unitPriceMinor: 58_500, isAnalog: false },
        { itemId: 'i2', qty: 40, unit: 'pcs', unitPriceMinor: 190_000, isAnalog: true },
      ],
    },
    contact: { person: person('Ерлан (вымышленное лицо)', 'Ерлан (ойдан шығарылған тұлға)', 'Yerlan (fictional person)'), phone: '+7 700 000 00 02', email: 'beta@example.invalid' },
    analogs: {
      i2: {
        name: {
          ru: 'Автоматический выключатель 1P C16, 6 кА, другой производитель',
          kk: '1P C16 автоматты ажыратқышы, 6 кА, басқа өндіруші',
          en: 'Circuit breaker 1P C16, 6 kA, another manufacturer',
        },
        photos: ['/demo/breaker-analog.svg'],
      },
    },
  },
  {
    id: 'o3', requestId: 'r101', versionNo: 1,
    supplier: { ru: 'Поставщик «Гамма» (демо)', kk: '«Гамма» жеткізушісі (демо)', en: 'Supplier “Gamma” (demo)' }, supplierCity: aktobe,
    submittedAt: '2026-12-15T08:15:00Z', validUntil: '2026-12-22', leadTimeDays: 2, inStock: true,
    paymentTerms: { ru: '100 % предоплата', kk: '100 % алдын ала төлем', en: '100% prepayment' },
    comment: { ru: 'Есть только кабель.', kk: 'Тек кабель бар.', en: 'Only the cable is available.' },
    version: {
      vatStatus: 'payer', deliveryMode: 'to_buyer', deliveryMinor: 800_000,
      lines: [{ itemId: 'i1', qty: 500, unit: 'm', unitPriceMinor: 47_000, isAnalog: false }],
    },
    contact: { person: person('Марат (вымышленное лицо)', 'Марат (ойдан шығарылған тұлға)', 'Marat (fictional person)'), phone: '+7 700 000 00 03', email: 'gamma@example.invalid' },
  },
  {
    id: 'o4', requestId: 'r101', versionNo: 1,
    supplier: { ru: 'Поставщик «Дельта» (демо)', kk: '«Дельта» жеткізушісі (демо)', en: 'Supplier “Delta” (demo)' }, supplierCity: aktobe,
    submittedAt: '2026-12-15T09:00:00Z', validUntil: '2026-12-25', leadTimeDays: 7, inStock: false,
    paymentTerms: { ru: 'Обсуждается', kk: 'Талқыланады', en: 'Negotiable' },
    comment: { ru: 'Стоимость доставки уточним после расчёта.', kk: 'Жеткізу құнын есептегеннен кейін нақтылаймыз.', en: 'We will confirm the delivery cost once it is calculated.' },
    version: {
      vatStatus: 'payer', deliveryMode: 'to_buyer', deliveryMinor: null,
      lines: [
        { itemId: 'i1', qty: 500, unit: 'm', unitPriceMinor: 49_000, isAnalog: false },
        { itemId: 'i2', qty: 40, unit: 'pcs', unitPriceMinor: 170_000, isAnalog: false },
      ],
    },
    contact: { person: person('Динара (вымышленное лицо)', 'Динара (ойдан шығарылған тұлға)', 'Dinara (fictional person)'), phone: '+7 700 000 00 04', email: 'delta@example.invalid' },
  },
  {
    id: 'o5', requestId: 'r102', versionNo: 1,
    supplier: { ru: 'Поставщик «Альфа» (демо)', kk: '«Альфа» жеткізушісі (демо)', en: 'Supplier “Alfa” (demo)' }, supplierCity: aktobe,
    submittedAt: '2026-12-15T09:30:00Z', validUntil: '2026-12-26', leadTimeDays: 1, inStock: true,
    paymentTerms: { ru: 'Оплата по факту поставки', kk: 'Жеткізу фактісі бойынша төлем', en: 'Payment on delivery' },
    comment: { ru: '', kk: '', en: '' },
    version: {
      vatStatus: 'payer', deliveryMode: 'to_buyer', deliveryMinor: 500_000,
      lines: [{ itemId: 'i1', qty: 30, unit: 'pack', unitPriceMinor: 420_000, isAnalog: false }],
    },
    contact: { person: person('Айгерим (вымышленное лицо)', 'Айгерім (ойдан шығарылған тұлға)', 'Aigerim (fictional person)'), phone: '+7 700 000 00 01', email: 'alpha@example.invalid' },
  },
];

// The demo supplier company "Альфа" sees only its own offers (visibility rule: supplier A never sees B).
export const demoSupplierOfferIds = ['o1', 'o5'];

export const findRequest = (id: string) => requests.find((request) => request.id === id);
export const offersFor = (requestId: string) => offers.filter((offer) => offer.requestId === requestId);
