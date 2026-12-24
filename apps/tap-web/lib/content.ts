// Public content of the mock-up: questions and answers, guides and category pages.
// Our own texts; Kazakh is a draft for native review (GATE 0).
import type { CategoryCode, Text } from './data.ts';

export interface Faq { id: string; q: Text; a: Text }

export const faq: Faq[] = [
  {
    id: 'free',
    q: { ru: 'Сколько это стоит?', kk: 'Бұл қанша тұрады?', en: 'How much does it cost?' },
    a: {
      ru: 'Покупателям - ничего. Поставщик бесплатно отвечает на 5 новых заявок в месяц, без ограничений - по подписке: 9 900 ₸ в месяц или 99 000 ₸ в год. Комиссии со сделок нет.',
      kk: 'Сатып алушыларға - тегін. Жеткізуші айына 5 жаңа өтінімге тегін жауап береді, шектеусіз - жазылыммен: айына 9 900 ₸ немесе жылына 99 000 ₸. Мәміледен комиссия жоқ.',
      en: 'Nothing for buyers. A supplier answers 5 new requests a month for free, and without a limit on a plan: 9,900 ₸ a month or 99,000 ₸ a year. There is no commission on deals.',
    },
  },
  {
    id: 'who',
    q: { ru: 'Кто может участвовать?', kk: 'Кім қатыса алады?', en: 'Who can take part?' },
    a: {
      ru: 'Компании и ИП из городов, где работает Klick (список - в выборе города): покупатели, которым нужны товары для работы, и поставщики, которые эти товары продают. На время пилота участников подключает оператор.',
      kk: 'Klick жұмыс істейтін қалалардың компаниялары мен ЖК (тізімі - қала таңдауында): жұмысқа тауар қажет сатып алушылар және осы тауарларды сататын жеткізушілер. Пилот кезінде қатысушыларды оператор қосады.',
      en: 'Companies and sole proprietors in the cities Klick serves (see the city choice): buyers who need goods for their work and suppliers who sell those goods. During the pilot the operator connects participants.',
    },
  },
  {
    id: 'request',
    q: { ru: 'Как работает заявка?', kk: 'Өтінім қалай жұмыс істейді?', en: 'How does a request work?' },
    a: {
      ru: 'Покупатель описывает позиции, количество, срок и условия доставки и указывает, до какого времени принимает предложения. Заявку видят поставщики подходящих категорий; название и контакты покупателя скрыты.',
      kk: 'Сатып алушы позицияларды, санын, мерзімін және жеткізу шарттарын сипаттап, ұсыныстарды қашанға дейін қабылдайтынын көрсетеді. Өтінімді тиісті санаттағы жеткізушілер көреді; сатып алушының атауы мен байланыстары жасырын.',
      en: 'The buyer describes the items, quantities, deadline and delivery terms and sets until when quotes are accepted. Suppliers in matching categories see the request; the buyer’s name and contacts stay hidden.',
    },
  },
  {
    id: 'offer',
    q: { ru: 'Как поставщик отвечает на заявку?', kk: 'Жеткізуші өтінімге қалай жауап береді?', en: 'How does a supplier respond to a request?' },
    a: {
      ru: 'В форме предложения: цена по каждой позиции, НДС, доставка, срок поставки и срок действия. Можно предложить не все позиции или аналог - покупатель это увидит. Чужие предложения поставщику не видны.',
      kk: 'Ұсыныс формасында: әр позицияның бағасы, ҚҚС, жеткізу, жеткізу мерзімі және қолданылу мерзімі. Барлық позицияны емес немесе баламасын ұсынуға болады - сатып алушы мұны көреді. Басқалардың ұсыныстары жеткізушіге көрінбейді.',
      en: 'In the quote form: a price for each item, VAT, delivery, lead time and validity. A supplier can quote only some items or an equivalent - the buyer will see this. Suppliers cannot see other quotes.',
    },
  },
  {
    id: 'compare',
    q: { ru: 'Как сравниваются предложения?', kk: 'Ұсыныстар қалай салыстырылады?', en: 'How are quotes compared?' },
    a: {
      ru: 'По итогу к оплате: цена с НДС плюс доставка. Метку «минимальная сопоставимая стоимость» получает только полное предложение на те же позиции и количества с известной доставкой. Частичные предложения показаны отдельно.',
      kk: 'Төлеуге жататын қорытынды бойынша: ҚҚС қосылған баға және жеткізу. «Ең төмен салыстырмалы құн» белгісін тек сол позициялар мен саны бойынша, жеткізуі белгілі толық ұсыныс алады. Ішінара ұсыныстар бөлек көрсетіледі.',
      en: 'By the total payable: price with VAT plus delivery. Only a complete quote for the same items and quantities with a known delivery cost can be marked “lowest comparable cost”. Partial quotes are shown separately.',
    },
  },
  {
    id: 'contacts',
    q: { ru: 'Когда открываются контакты?', kk: 'Байланыстар қашан ашылады?', en: 'When are contacts shared?' },
    a: {
      ru: 'Только когда покупатель выбрал поставщика и дал согласие на обмен контактами. До этого стороны не видят телефонов и почты друг друга, а писать их в тексте заявки или предложения нельзя.',
      kk: 'Тек сатып алушы жеткізушіні таңдап, байланыс алмасуға келісім бергенде. Оған дейін тараптар бір-бірінің телефоны мен поштасын көрмейді, ал оларды өтінім немесе ұсыныс мәтініне жазуға болмайды.',
      en: 'Only when the buyer has chosen a supplier and agreed to exchange contacts. Until then neither side sees the other’s phone or e-mail, and they may not be written in a request or a quote.',
    },
  },
  {
    id: 'deal',
    q: { ru: 'Площадка участвует в оплате и доставке?', kk: 'Алаң төлем мен жеткізуге қатыса ма?', en: 'Does the platform take part in payment and delivery?' },
    a: {
      ru: 'Нет. Договор, счёт, оплата, доставка и документы - напрямую между компаниями. Площадка помогает найти поставщика и сравнить условия.',
      kk: 'Жоқ. Шарт, шот, төлем, жеткізу және құжаттар - компаниялар арасында тікелей. Алаң жеткізушіні табуға және шарттарды салыстыруға көмектеседі.',
      en: 'No. Contract, invoice, payment, delivery and documents are handled directly between companies. The platform helps find a supplier and compare terms.',
    },
  },
  {
    id: 'categories',
    q: { ru: 'Какие товары можно запрашивать?', kk: 'Қандай тауарларды сұрауға болады?', en: 'What goods can be requested?' },
    a: {
      ru: 'Любые непродовольственные товары для бизнеса: от стройматериалов и спецодежды до мебели и оргтехники - все разделы есть в каталоге. Не размещаются продукты питания, лекарства и медицинские изделия, корма для животных, а также оружие, взрывчатые вещества и табак.',
      kk: 'Бизнеске арналған кез келген азық-түлік емес тауарлар: құрылыс материалдары мен арнайы киімнен жиһаз бен кеңсе техникасына дейін - барлық бөлімдер каталогта бар. Азық-түлік, дәрі-дәрмектер мен медициналық бұйымдар, жануарларға арналған жем, сондай-ақ қару, жарылғыш заттар және темекі орналастырылмайды.',
      en: 'Any non-food goods for business, from building materials and workwear to furniture and office equipment: every section is in the catalogue. Food, medicines and medical devices, animal feed, weapons, explosives and tobacco are not accepted.',
    },
  },
];

export interface Guide {
  slug: string;
  audience: 'buyer' | 'supplier';
  title: Text;
  summary: Text;
  sections: Array<{ heading: Text; body: Text }>;
}

export const guides: Guide[] = [
  {
    slug: 'write-request',
    audience: 'buyer',
    title: { ru: 'Как составить заявку, на которую ответят', kk: 'Жауап берілетін өтінімді қалай құрастыру керек', en: 'How to write a request that gets answers' },
    summary: {
      ru: 'Что указать в позициях, сроках и доставке, чтобы предложения можно было сравнить.',
      kk: 'Ұсыныстарды салыстыруға болатындай позицияларда, мерзімдерде және жеткізуде нені көрсету керек.',
      en: 'What to state about items, deadlines and delivery so that quotes can be compared.',
    },
    sections: [
      {
        heading: { ru: 'Одна позиция - одна строка', kk: 'Бір позиция - бір жол', en: 'One item per line' },
        body: {
          ru: 'Разбейте закупку на позиции: название, характеристики, количество и единица измерения. «Кабель ВВГнг-LS 3×2,5, 500 м» понятнее, чем «кабель на цех».',
          kk: 'Сатып алуды позицияларға бөліңіз: атауы, сипаттамалары, саны және өлшем бірлігі. «ВВГнг-LS 3×2,5 кабелі, 500 м» «цехқа кабель» дегеннен түсінікті.',
          en: 'Split the purchase into items: name, specifications, quantity and unit. “Cable VVGng-LS 3×2.5, 500 m” is clearer than “cable for the workshop”.',
        },
      },
      {
        heading: { ru: 'Аналоги - заранее', kk: 'Баламалар - алдын ала', en: 'Decide on equivalents up front' },
        body: {
          ru: 'Если подойдёт аналог, отметьте это у позиции. Поставщик пометит аналог в предложении, и вы увидите это при сравнении.',
          kk: 'Баламасы жарайтын болса, позицияда белгілеңіз. Жеткізуші ұсыныста баламаны белгілейді, сіз оны салыстыру кезінде көресіз.',
          en: 'If an equivalent will do, mark it on the item. The supplier will flag the equivalent in the quote, and you will see it when comparing.',
        },
      },
      {
        heading: { ru: 'Два срока', kk: 'Екі мерзім', en: 'Two deadlines' },
        body: {
          ru: 'Срок приёма предложений - когда вы начнёте сравнивать. Срок поставки - когда товар нужен на месте. Первый должен быть раньше второго.',
          kk: 'Ұсыныстарды қабылдау мерзімі - салыстыруды қашан бастайсыз. Жеткізу мерзімі - тауар орнында қашан керек. Біріншісі екіншісінен ерте болуы тиіс.',
          en: 'The quote deadline is when you start comparing. The delivery date is when the goods are needed on site. The first must come before the second.',
        },
      },
      {
        heading: { ru: 'Доставка и НДС', kk: 'Жеткізу және ҚҚС', en: 'Delivery and VAT' },
        body: {
          ru: 'Укажите, нужна ли доставка до вас или подойдёт самовывоз, и нужен ли счёт-фактура с НДС. Без этого итоговые суммы будут несопоставимы.',
          kk: 'Сізге дейін жеткізу керек пе, әлде өзіңіз алып кетесіз бе, және ҚҚС-пен шот-фактура керек пе - көрсетіңіз. Онсыз қорытынды сомаларды салыстыру мүмкін емес.',
          en: 'State whether you need delivery to you or pickup is fine, and whether you need a VAT invoice. Without this the totals cannot be compared.',
        },
      },
    ],
  },
  {
    slug: 'compare-offers',
    audience: 'buyer',
    title: { ru: 'Как сравнивать предложения', kk: 'Ұсыныстарды қалай салыстыру керек', en: 'How to compare quotes' },
    summary: {
      ru: 'Почему самая низкая цена в строке - не всегда самое выгодное предложение.',
      kk: 'Неге жолдағы ең төмен баға әрқашан ең тиімді ұсыныс бола бермейді.',
      en: 'Why the lowest price on a line is not always the best quote.',
    },
    sections: [
      {
        heading: { ru: 'Смотрите на итог к оплате', kk: 'Төлеуге жататын қорытындыға қараңыз', en: 'Look at the total payable' },
        body: {
          ru: 'Итог к оплате включает НДС у плательщиков НДС и доставку. Поставщик без НДС с платной доставкой может оказаться дороже поставщика с НДС и бесплатной доставкой.',
          kk: 'Төлеуге жататын қорытындыға ҚҚС төлеушілердің ҚҚС-ы және жеткізу кіреді. Ақылы жеткізуі бар ҚҚС төлемейтін жеткізуші ҚҚС-пен және тегін жеткізумен ұсынатын жеткізушіден қымбат болуы мүмкін.',
          en: 'The total payable includes VAT for VAT payers and delivery. A supplier without VAT but with paid delivery can cost more than a supplier with VAT and free delivery.',
        },
      },
      {
        heading: { ru: 'Частичное - отдельно', kk: 'Ішінарасы - бөлек', en: 'Treat partial quotes separately' },
        body: {
          ru: 'Предложение не на все позиции дешевле по определению. Сравнивайте его с полными только по тем позициям, которые в нём есть.',
          kk: 'Барлық позицияға емес ұсыныс әрине арзанырақ. Оны толық ұсыныстармен тек өзінде бар позициялар бойынша салыстырыңыз.',
          en: 'A quote that leaves out items is cheaper by definition. Compare it with complete quotes only on the items it covers.',
        },
      },
      {
        heading: { ru: '«Требуется уточнение»', kk: '«Нақтылау қажет»', en: '“Needs clarification”' },
        body: {
          ru: 'Так помечено предложение с неизвестной доставкой, другим количеством или самовывозом. Уточните условия у поставщика после обмена контактами.',
          kk: 'Жеткізуі белгісіз, саны басқа немесе өзі алып кететін ұсыныс осылай белгіленеді. Байланыс алмасқаннан кейін шарттарды жеткізушіден нақтылаңыз.',
          en: 'This marks a quote with an unknown delivery cost, a different quantity or pickup. Clarify the terms with the supplier after exchanging contacts.',
        },
      },
    ],
  },
  {
    slug: 'answer-requests',
    audience: 'supplier',
    title: { ru: 'Как поставщику отвечать на заявки', kk: 'Жеткізуші өтінімдерге қалай жауап беруі керек', en: 'How suppliers should answer requests' },
    summary: {
      ru: 'Что заполнить в предложении, чтобы его сравнили честно и не отложили.',
      kk: 'Ұсынысты әділ салыстырып, кейінге қалдырмауы үшін нені толтыру керек.',
      en: 'What to fill in so that your quote is compared fairly and not set aside.',
    },
    sections: [
      {
        heading: { ru: 'Считайте доставку сразу', kk: 'Жеткізуді бірден есептеңіз', en: 'Price delivery straight away' },
        body: {
          ru: 'Предложение без стоимости доставки до покупателя не получает метку лучшей цены. Если доставка бесплатна - укажите 0.',
          kk: 'Сатып алушыға дейін жеткізу құны жоқ ұсыныс ең жақсы баға белгісін алмайды. Жеткізу тегін болса - 0 көрсетіңіз.',
          en: 'A quote without a delivery cost to the buyer cannot get the best-price mark. If delivery is free, enter 0.',
        },
      },
      {
        heading: { ru: 'Честно про аналоги и наличие', kk: 'Баламалар мен қолда бар туралы шынайы', en: 'Be honest about equivalents and stock' },
        body: {
          ru: 'Отметьте аналог и укажите срок поставки, если товара нет на складе. Покупатель увидит это до выбора.',
          kk: 'Баламаны белгілеп, тауар қоймада болмаса жеткізу мерзімін көрсетіңіз. Сатып алушы мұны таңдауға дейін көреді.',
          en: 'Mark equivalents and state the lead time if the goods are not in stock. The buyer will see this before choosing.',
        },
      },
      {
        heading: { ru: 'Новая версия вместо переписки', kk: 'Хат алмасудың орнына жаңа нұсқа', en: 'A new version instead of back-and-forth' },
        body: {
          ru: 'Условия изменились - отправьте новую версию предложения. Покупатель видит последнюю, прежние сохраняются.',
          kk: 'Шарттар өзгерді - ұсыныстың жаңа нұсқасын жіберіңіз. Сатып алушы соңғысын көреді, бұрынғылары сақталады.',
          en: 'Terms changed? Send a new version of the quote. The buyer sees the latest one; earlier ones are kept.',
        },
      },
    ],
  },
];

export interface CategoryPage { code: CategoryCode; intro: Text; typical: Text[]; specify: Text[] }

export const categoryPages: CategoryPage[] = [
  {
    code: 'electrical',
    intro: {
      ru: 'Кабель, автоматы, щитовое оборудование и освещение для цехов, складов и офисов.',
      kk: 'Цехтарға, қоймаларға және кеңселерге арналған кабель, автоматтар, қалқан жабдығы және жарықтандыру.',
      en: 'Cable, breakers, switchgear and lighting for workshops, warehouses and offices.',
    },
    typical: [
      { ru: 'Кабель и провод', kk: 'Кабель және сым', en: 'Cable and wire' },
      { ru: 'Автоматические выключатели и УЗО', kk: 'Автоматты ажыратқыштар және ҚАҚ', en: 'Circuit breakers and RCDs' },
      { ru: 'Светильники и LED-панели', kk: 'Шамдар және LED-панельдер', en: 'Light fittings and LED panels' },
    ],
    specify: [
      { ru: 'Марку и сечение кабеля, длину в метрах', kk: 'Кабельдің маркасы мен қимасы, метрмен ұзындығы', en: 'Cable type and cross-section, length in metres' },
      { ru: 'Номинальный ток, полюса и характеристику автомата', kk: 'Автоматтың номиналды тогы, полюстері және сипаттамасы', en: 'Rated current, number of poles and trip curve of the breaker' },
      { ru: 'Допустимы ли аналоги другого производителя', kk: 'Басқа өндірушінің баламасы жарай ма', en: 'Whether equivalents from another manufacturer are accepted' },
    ],
  },
  {
    code: 'fasteners',
    intro: {
      ru: 'Анкеры, саморезы, метизы и расходные материалы для монтажа и ремонта.',
      kk: 'Монтаж бен жөндеуге арналған анкерлер, өздігінен бұралатын бұрандалар, метиздер және шығын материалдары.',
      en: 'Anchors, screws, hardware and consumables for installation and repair.',
    },
    typical: [
      { ru: 'Анкеры и дюбели', kk: 'Анкерлер мен дюбельдер', en: 'Anchors and wall plugs' },
      { ru: 'Саморезы и болты', kk: 'Өздігінен бұралатын бұрандалар мен болттар', en: 'Screws and bolts' },
      { ru: 'Хомуты, ленты, клей', kk: 'Қамыттар, таспалар, желім', en: 'Clamps, tapes, adhesive' },
    ],
    specify: [
      { ru: 'Размер и материал, покрытие', kk: 'Өлшемі мен материалы, жабыны', en: 'Size, material and coating' },
      { ru: 'Количество в штуках или упаковках', kk: 'Даналап немесе қаптамамен саны', en: 'Quantity in pieces or packs' },
      { ru: 'Нужна ли доставка или подойдёт самовывоз', kk: 'Жеткізу керек пе, әлде өзі алып кету жарай ма', en: 'Whether delivery is needed or pickup is fine' },
    ],
  },
  {
    code: 'tools',
    intro: {
      ru: 'Электро- и ручной инструмент, оснастка и средства защиты для бригад.',
      kk: 'Бригадаларға арналған электр және қол құралдары, жабдықтар және қорғаныс құралдары.',
      en: 'Power and hand tools, accessories and protective equipment for crews.',
    },
    typical: [
      { ru: 'Перфораторы и дрели', kk: 'Перфораторлар мен бұрғылар', en: 'Rotary hammers and drills' },
      { ru: 'Буры, свёрла, диски', kk: 'Бурлар, бұрғы ұштары, дискілер', en: 'SDS bits, drill bits, discs' },
      { ru: 'Перчатки, очки, каски', kk: 'Қолғаптар, көзілдіріктер, каскалар', en: 'Gloves, safety glasses, helmets' },
    ],
    specify: [
      { ru: 'Мощность, тип патрона, комплектацию', kk: 'Қуаты, патрон түрі, жинақталымы', en: 'Power, chuck type and kit contents' },
      { ru: 'Требования к гарантии', kk: 'Кепілдікке қойылатын талаптар', en: 'Warranty requirements' },
      { ru: 'Срок, к которому инструмент нужен на объекте', kk: 'Құрал нысанда қай мерзімге керек', en: 'The date the tools are needed on site' },
    ],
  },
];

export const findGuide = (slug: string) => guides.find((guide) => guide.slug === slug);
export const findCategoryPage = (code: string) => categoryPages.find((page) => page.code === code);
