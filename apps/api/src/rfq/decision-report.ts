import type { DocumentLanguage } from '../document-language';
import type { Block, Cell, Passport } from '../research/passport';
import { fill, numbered } from '../research/passport';
import { dated, money, number } from '../research/report';
import type { Colour, LineFit } from './compliance';
import { specPoints } from './compliance';
import { type Comparison, type Decision, type Kind, type Option, type Reason, type Rules, type SupplierRisk, type Weights, WEIGHTS } from './decide';
import { GUEST_FROM } from './guests';

// TAP-132: the page a manager reads in a minute - what to buy, from whom, for how much, why and what can go wrong. Suppliers have numbers
// and no names, as on the page of a request. TAP-189: fourteen parts, from the need to who answers for the decision. Written from the saved decision, never from today's prices.
export interface Savings { compared: number; of: number; nowMinor: string; pastMinor: string; lines: Array<{ lineNo: number; pastUnitMinor: string; date: string }> }
export interface Other { kind: Kind; totalMinor: string; leadDays: number; suppliers: number[] }
export interface Baseline { minor: string; source: string }
/** The request of that revision, as the report and the package need it. */
export interface Needed {
  publicNo: string; title: string; revision: number; description: string | null; neededBy: string; paymentTerms: string; vatRequired: boolean; deliveryMode: string; partialAllowed: boolean; budgetMinor: string | null; warrantyMonths?: number | null;
  items: Array<{ lineNo: number; name: string; brand: string | null; model: string | null; specs: string | null; qty: string; unit: string; analogsAllowed: boolean }>;
}
export interface DecisionBody {
  /** TAP-189: what the count was made of, so that it can be made again; a decision saved before has none of these. */
  input?: Comparison; countedAt?: string; fits?: LineFit[]; left?: Decision['left']; risks?: SupplierRisk[]; vatMixed?: boolean; /** set for the page in the place of the input */ repeatable?: true;
  baseline?: Baseline;
  request: { publicNo: string; title: string }; rules: Rules; answers: number; considered: number; limited: number; approx?: boolean; option: Option; others: Other[]; savings: Savings | null;
  excluded: Array<{ supplierNo: number; reason: Reason }>; prices: Array<{ lineNo: number; name: string; offers: Array<{ supplierNo: number; unitPriceMinor: string; analog: boolean; short: boolean }> }>;
}
export interface Saved {
  id: string; requestId: string; no: number; revision: number; kind: Kind; totalMinor: string; body: DecisionBody; status: 'review' | 'approved' | 'returned'; createdAt: string; by: { name: string | null } | null;
  decidedAt: string | null; decidedBy: { name: string | null } | null; remark: string | null; current: boolean; last: boolean;
  paid?: { minor: string; at: string; by: { name: string | null } | null } | null;
}

const ru = {
  title: 'Отчёт о закупке', inside: 'Внутренний документ компании', trial: 'ДЕМОНСТРАЦИОННЫЕ ДАННЫЕ', about: 'Решение {n}, {status}. Составлено {date}', page: 'Решение {n}',
  review: 'на согласовании', approved: 'согласовано', returned: 'возвращено', sheets: ['Решение', 'Позиции', 'Цены'],
  s: ['Предмет закупки', 'Исходная потребность', 'Техническая спецификация', 'Методология исследования рынка', 'Список источников', 'Сравнение поставщиков', 'Проверка технического соответствия', 'Расчёт стоимости', 'Оценка рисков', 'Рассмотренные альтернативы', 'Рекомендованное решение', 'Обоснование выбора', 'Ограничения анализа', 'Дата, версия и ответственный'],
  safest: 'Наименьший риск',
  why_safest: 'Меньше всего отметок риска и неизвестного у поставщиков, при равном числе самая низкая сумма. Каждая отметка весит одинаково, это не оценка надёжности.',
  subject: 'Что закупается',
  count: 'Позиций',
  by: 'Нужно к',
  way2: 'Получение',
  payAsked: 'Условия оплаты в заявке',
  vatAsked: 'НДС в заявке',
  needVat: 'цены с НДС',
  anyVat: 'не обязательно',
  partial: 'Часть списка',
  yes: 'допускается',
  no: 'не допускается',
  budget: 'Бюджет в заявке',
  descr: 'Описание',
  warrantyAsked: 'Гарантия не меньше, месяцев',
  ap_prepay: 'предоплата',
  ap_postpay: 'после поставки',
  ap_on_delivery: 'при получении',
  ap_any: 'любые условия',
  d_to_buyer: 'доставка',
  d_pickup: 'самовывоз',
  d_any: 'доставка или самовывоз',
  specHead: ['№', 'Позиция', 'Требование', 'Важность'],
  must: 'обязательно',
  wish: 'желательно',
  ask: 'требует уточнения',
  bare: 'Требования не заданы у позиций: {n}. Соответствие по ним проверить нельзя.',
  m: ['Источник цен - предложения, полученные по этой заявке. Цены каталогов, статистика и прошлые закупки в сумму не входят.', 'Сначала исключены предложения, которые не выполняют обязательные требования и условия покупателя, затем остальные сочетания сравнены между собой. Низкая цена несоответствие не перекрывает.', 'Проверены все сочетания подходящих поставщиков, для каждой позиции взята наименьшая подходящая цена.'],
  split: 'Количество позиции разрешено делить между поставщиками.',
  budgetRule: 'сумма не больше {n}',
  vatRule: 'только цены с НДС',
  srcHead: ['Источник', 'Вид', 'Версия', 'Получено', 'Действует до', 'Документы'],
  offer: 'предложение в Klick',
  link: 'ответ по ссылке',
  none: 'не указаны',
  named: 'названы',
  pastSrc: 'Прошлые закупки компании: сравнено позиций {n}.',
  oldSrc: 'Решение сохранено до версии 3.2: показаны только выбранные предложения.',
  cmpHead: ['Поставщик', 'Доставка', 'Срок, дней', 'Оплата', 'Гарантия, мес.', 'НДС', 'Проверка'],
  checked: 'проверен',
  unchecked: 'не проверен',
  fitHead: ['№', 'Поставщик', 'Требование', 'Ответ', 'Итог'],
  f_ok: 'соответствует',
  f_ask: 'требуется уточнение',
  f_no: 'не соответствует',
  f_none: 'недостаточно данных',
  exact: 'предложен тот же товар, по слову поставщика',
  noFit: 'Проверка в этом решении не записана.',
  k_equivalent: 'подтверждённый эквивалент',
  k_potential: 'потенциальный аналог',
  k_unfit: 'неподходящий товар',
  notSaid: 'не указано',
  noAnalogs: 'Аналогов нет: все поставщики предложили запрошенный товар. Это их слово, отдельно оно не подтверждено.',
  formula: 'Итого = товар - скидка + доставка + приём поставок + прочие расходы. Сумма позиции = цена за единицу x количество, до тиына.',
  costs: 'Прочие расходы',
  own: 'Стоимость с эксплуатацией',
  riskHead: ['Поставщик', 'Подтверждённые риски', 'Неизвестно, нужно спросить'],
  unknownNote: 'Неизвестное не означает ненадёжность поставщика: этих сведений просто нет.',
  n: { prepay: 'предоплата или аванс', no_warranty: 'без гарантии', to_order: 'товар под заказ', no_vat: 'цена без НДС', pickup: 'только самовывоз', soon_over: 'предложение скоро истекает', after_need: 'срок позже нужной даты', outdated: 'ответ на прежнюю редакцию', expired: 'срок предложения истёк', unverified: 'компания не проверена', payment_unknown: 'условия оплаты', warranty_unknown: 'гарантия', documents_unknown: 'документы', stock_unknown: 'наличие', fit_unknown: 'соответствие аналога', incomplete: 'доставка, НДС или сроки' },
  outHead: ['Поставщик', 'Позиция', 'Причина'],
  l: { unavailable: 'нет в наличии', short: 'предложено меньше нужного: {n}', unfit: 'не выполнено обязательное требование: {n}', waits: 'аналог не принят покупателем' },
  whole: 'всё предложение',
  noOut: 'Исключённых предложений нет.',
  limits: 'Цены, наличие, сроки и характеристики указаны поставщиками. Подтвердите их до заказа.',
  legal: 'Отчёт не является юридическим заключением и не подтверждает соблюдение закупочного законодательства.',
  vatMixed: 'Есть цены с НДС и без НДС: их суммы напрямую не сопоставимы.',
  o: { pickup: 'расходы на самовывоз не известны', no_vat: 'НДС сверх цены не учтён', assumed: 'условия изменены для пробы', cost_gap: 'прочие расходы названы не у всех поставщиков' },
  notFinal: 'Сумма не окончательная: {n}.',
  version: 'Версия решения',
  revision: 'Редакция заявки',
  repeat: 'Повтор расчёта',
  repeatable: 'исходные данные сохранены вместе с решением',
  notRepeatable: 'исходные данные не сохранены',
  pastIs: 'Сравнение с прошлыми закупками',
  planIs: 'План и факт',
  balanced: 'Сбалансированный', why_balanced: 'Наименьшее отставание от лучших значений с учётом весов покупателя: {w}. При равенстве ниже сумма.', far: 'Отставание от лучшего варианта: {w}. 0 - лучший, 100 - худший из показанных.', w_price: 'сумма', w_time: 'срок', w_payment: 'оплата до получения', w_suppliers: 'число поставщиков',
  prosAre: 'Плюсы: {list}.', pro: { low: 'самая низкая сумма', soon: 'самый короткий срок', one: 'один поставщик', after: 'оплата после получения', checked: 'все компании проверены' } as Record<string, string>,
  plan: 'План', planFrom: 'Откуда план', expected: 'Ожидаемая разница с планом', paid: 'Оплачено фактически', real: 'Фактическая разница с планом', toDecision: 'Разница с решением', noPlan: 'План не указан.', noPaid: 'Фактическая сумма ещё не внесена: ожидаемая разница не является полученной экономией.',
  way: 'Вариант', cheapest: 'Самый выгодный', single: 'Всё у одного поставщика', fastest: 'Самый быстрый', request: 'Заявка', total: 'Итого с доставкой', goods: 'Товар', delivery: 'Доставка', days: 'Срок', inDays: 'дней: {n}', who: 'Поставщики', supplier: 'Поставщик {n}', guest: 'Ответ по ссылке {n}', incomplete: 'не названы доставка, НДС, срок поставки или срок действия',
  why_cheapest: 'Самая низкая сумма с доставкой среди всех подходящих сочетаний предложений.', why_single: 'Самая низкая сумма с доставкой, если покупать всё у одного поставщика.', why_fastest: 'Самый короткий срок поставки всего списка, а при равном сроке самая низкая сумма.',
  fewest: 'Меньше всего поставщиков', terms: 'Лучшие условия оплаты', why_fewest: 'Наименьшее число поставщиков, а при равном числе самая низкая сумма.', why_terms: 'Меньше всего денег до получения товара, затем самая длинная отсрочка. Неуказанные условия считаются полной предоплатой.',
  approx: 'Учтены минимальная сумма отгрузки или скидка, внесённые покупателем. Расчёт приближённый: лучшее сочетание не гарантируется.', minWarranty: 'гарантия не меньше, месяцев: {n}', needDocuments: 'документы на товар указаны', warranty: 'гарантия меньше нужной или не указана', documents: 'документы не указаны', receivingRule: 'приём одной поставки стоит {n}', leastRule: '{s}: отгрузка от {n}', cutRule: '{s}: скидка {p}% от {n}', receiving: 'Приём поставок', cut: 'Скидка', upfront: 'Оплата до получения',
  answers: 'Предложений получено: {n}. Участвовало в расчёте: {m}.', limited: 'Предложений слишком много: {n} с наименьшим покрытием списка в перебор не вошли.', rules: 'Условия покупателя',
  verified: 'только проверенные компании', noPrepay: 'без предоплаты и аванса', maxDays: 'поставка не дольше, дней: {n}', pickup: 'самовывоз допускается', noPickup: 'самовывоз не рассматривается', left: 'Не вошли: {list}',
  outdated: 'ответ на прежнюю версию заявки', expired: 'срок предложения истёк', unverified: 'компания не проверена', prepay: 'нужна предоплата', payment_unknown: 'условия оплаты не указаны', noDelivery: 'только самовывоз', late: 'срок больше заданного',
  pay: 'Оплата', p_prepay: 'предоплата 100%', p_partial: 'аванс {n}%', p_on_delivery: 'при получении', p_postpay: 'отсрочка, дней: {n}', p_none: 'не указана', valid: 'Предложение действует до', vat: 'НДС', withVat: 'включён в цену', noVat: 'не включён в цену', ownWay: 'самовывоз',
  head: ['№', 'Товар', 'Количество', 'Поставщик', 'Цена за единицу', 'Сумма'], whoHead: ['Поставщик', 'Товар', 'Доставка', 'Итого', 'Срок, дней', 'Оплата', 'НДС', 'Действует до'], otherHead: ['Вариант', 'Итого с доставкой', 'Разница', 'Срок, дней', 'Поставщиков'], allHead: ['№', 'Товар', 'Поставщик', 'Цена за единицу', 'Пометка'],
  r: { prepay: 'Есть предоплата или аванс: деньги уходят до получения товара.', payment_unknown: 'Условия оплаты указаны не у всех: уточните до заказа.', unverified: 'Есть поставщик, которого Klick не проверил: запросите документы.', many: 'Поставщиков несколько: будет несколько поставок и несколько договоров.',
    part: 'У поставщика берётся часть его предложения: подтвердите, что цена и доставка сохранятся.', no_vat: 'Есть предложение без НДС в цене: проверьте полную стоимость для компании.', pickup: 'Есть самовывоз: расходы на дорогу в сумму не входят.', analog: 'Есть аналог: сверьте характеристики.', to_order: 'Есть товар под заказ: срок зависит от поставки.', analog_unconfirmed: 'Есть аналог с неподтверждёнными обязательными характеристиками: запросите подтверждение.', line_split: 'Количество позиции разделено между поставщиками: проверьте одинаковость партий.', vat_mixed: 'Часть цен с НДС, часть без: сравните полную стоимость.', after_need: 'Поставка придёт позже нужной даты.' } as Record<string, string>,
  noRisks: 'По данным предложений замечаний нет.', noOthers: 'Других вариантов при этих условиях нет.', more: 'дороже на {n}', less: 'дешевле на {n}', same: 'столько же',
  noPast: 'Не с чем сравнить: прошлых закупок этих товаров на тех же условиях по НДС и доставке нет.', past: 'Сравнено позиций: {n} из {m}. По последним прошлым ценам они стоили бы {was}, сейчас {now}.', saved: 'Дешевле на {n}.', over: 'Дороже на {n}.', equal: 'Сумма не изменилась.',
  pastNote: 'Сравниваются только те же товары в тенге с теми же условиями по НДС и доставке. Разница с другими предложениями экономией не считается.', analog: 'аналог', short: 'неполное количество', chosen: 'выбрано',
  made: 'Составил', decided: 'Ответил', remark: 'Замечание', waiting: 'Решение ещё не согласовано.', unknown: 'не указан', end: 'Расчёт по предложениям, которые внесли поставщики. Решение принимает человек. Klick не продаёт товар и не является стороной сделки. Цену, наличие и срок подтвердите у поставщика до заказа.',
};
const kk: typeof ru = {
  title: 'Сатып алу туралы есеп', inside: 'Компанияның ішкі құжаты', trial: 'КӨРСЕТІЛІМ ДЕРЕКТЕРІ', about: '{n}-шешім, {status}. Жасалған күні {date}', page: '{n}-шешім',
  review: 'келісуде', approved: 'келісілді', returned: 'қайтарылды', sheets: ['Шешім', 'Позициялар', 'Бағалар'],
  s: ['Сатып алу мәні', 'Бастапқы қажеттілік', 'Техникалық ерекшелік', 'Нарықты зерттеу әдістемесі', 'Дереккөздер тізімі', 'Жеткізушілерді салыстыру', 'Техникалық сәйкестікті тексеру', 'Құнын есептеу', 'Тәуекелдерді бағалау', 'Қаралған баламалар', 'Ұсынылған шешім', 'Таңдау негіздемесі', 'Талдау шектеулері', 'Күні, нұсқасы және жауапты адам'],
  safest: 'Тәуекелі ең аз',
  why_safest: 'Жеткізушілерде тәуекел мен белгісіз белгілері ең аз, саны тең болса, ең төмен сома. Әр белгінің салмағы бірдей, бұл сенімділік бағасы емес.',
  subject: 'Не сатып алынады',
  count: 'Позиция саны',
  by: 'Қажет күні',
  way2: 'Алу тәсілі',
  payAsked: 'Өтінімдегі төлем шарты',
  vatAsked: 'Өтінімдегі ҚҚС',
  needVat: 'бағалар ҚҚС-пен',
  anyVat: 'міндетті емес',
  partial: 'Тізімнің бір бөлігі',
  yes: 'рұқсат етіледі',
  no: 'рұқсат етілмейді',
  budget: 'Өтінімдегі бюджет',
  descr: 'Сипаттама',
  warrantyAsked: 'Кепілдік кемінде, ай',
  ap_prepay: 'алдын ала төлем',
  ap_postpay: 'жеткізілгеннен кейін',
  ap_on_delivery: 'алған кезде',
  ap_any: 'кез келген шарт',
  d_to_buyer: 'жеткізу',
  d_pickup: 'өзі алып кету',
  d_any: 'жеткізу немесе өзі алып кету',
  specHead: ['№', 'Позиция', 'Талап', 'Маңызы'],
  must: 'міндетті',
  wish: 'қалаулы',
  ask: 'нақтылауды қажет етеді',
  bare: 'Талаптары берілмеген позициялар: {n}. Олардың сәйкестігін тексеру мүмкін емес.',
  m: ['Баға дереккөзі - осы өтінім бойынша алынған ұсыныстар. Каталог бағалары, статистика және бұрынғы сатып алулар сомаға кірмейді.', 'Алдымен міндетті талаптар мен сатып алушының шарттарын орындамайтын ұсыныстар шығарылды, содан кейін қалған үйлесімдер салыстырылды. Төмен баға сәйкессіздікті жаппайды.', 'Сәйкес жеткізушілердің барлық үйлесімі тексерілді, әр позицияға ең төмен сәйкес баға алынды.'],
  split: 'Позиция санын жеткізушілер арасында бөлуге рұқсат берілген.',
  budgetRule: 'сома {n} аспайды',
  vatRule: 'тек ҚҚС қосылған бағалар',
  srcHead: ['Дереккөз', 'Түрі', 'Нұсқасы', 'Алынған күні', 'Дейін жарамды', 'Құжаттар'],
  offer: 'Klick ұсынысы',
  link: 'сілтеме бойынша жауап',
  none: 'көрсетілмеген',
  named: 'аталған',
  pastSrc: 'Компанияның бұрынғы сатып алулары: салыстырылған позиция {n}.',
  oldSrc: 'Шешім 3.2 нұсқасына дейін сақталған: тек таңдалған ұсыныстар көрсетілді.',
  cmpHead: ['Жеткізуші', 'Жеткізу', 'Мерзімі, күн', 'Төлем', 'Кепілдік, ай', 'ҚҚС', 'Тексеру'],
  checked: 'тексерілген',
  unchecked: 'тексерілмеген',
  fitHead: ['№', 'Жеткізуші', 'Талап', 'Жауап', 'Қорытынды'],
  f_ok: 'сәйкес',
  f_ask: 'нақтылау қажет',
  f_no: 'сәйкес емес',
  f_none: 'дерек жеткіліксіз',
  exact: 'дәл сол тауар ұсынылған, жеткізушінің сөзі',
  noFit: 'Бұл шешімде тексеру жазылмаған.',
  k_equivalent: 'расталған балама',
  k_potential: 'ықтимал балама',
  k_unfit: 'сәйкес емес тауар',
  notSaid: 'көрсетілмеген',
  noAnalogs: 'Балама жоқ: барлық жеткізуші сұралған тауарды ұсынды. Бұл - олардың сөзі, бөлек расталмаған.',
  formula: 'Барлығы = тауар - жеңілдік + жеткізу + жеткізуді қабылдау + басқа шығындар. Позиция сомасы = бірлік бағасы x саны, тиынға дейін.',
  costs: 'Басқа шығындар',
  own: 'Пайдалану шығынымен қосқандағы құны',
  riskHead: ['Жеткізуші', 'Расталған тәуекелдер', 'Белгісіз, сұрау керек'],
  unknownNote: 'Белгісіз дерек жеткізушінің сенімсіздігін білдірмейді: бұл мәлімет жоқ.',
  n: { prepay: 'алдын ала төлем немесе аванс', no_warranty: 'кепілдік жоқ', to_order: 'тапсырыспен келетін тауар', no_vat: 'баға ҚҚС-сыз', pickup: 'тек өзі алып кету', soon_over: 'ұсыныс мерзімі жақында бітеді', after_need: 'мерзімі қажет күннен кеш', outdated: 'бұрынғы редакцияға жауап', expired: 'ұсыныс мерзімі өткен', unverified: 'компания тексерілмеген', payment_unknown: 'төлем шарттары', warranty_unknown: 'кепілдік', documents_unknown: 'құжаттар', stock_unknown: 'қолда бары', fit_unknown: 'баламаның сәйкестігі', incomplete: 'жеткізу, ҚҚС немесе мерзімдер' },
  outHead: ['Жеткізуші', 'Позиция', 'Себебі'],
  l: { unavailable: 'қолда жоқ', short: 'қажеттіден аз ұсынылған: {n}', unfit: 'міндетті талап орындалмаған: {n}', waits: 'баламаны сатып алушы қабылдамаған' },
  whole: 'бүкіл ұсыныс',
  noOut: 'Шығарылған ұсыныс жоқ.',
  limits: 'Баға, қолда бары, мерзім және сипаттамаларды жеткізушілер көрсеткен. Тапсырысқа дейін растатыңыз.',
  legal: 'Есеп заңдық қорытынды емес және сатып алу заңнамасының сақталуын растамайды.',
  vatMixed: 'ҚҚС-пен және ҚҚС-сыз бағалар бар: олардың сомалары тікелей салыстырылмайды.',
  o: { pickup: 'өзі алып кету шығыны белгісіз', no_vat: 'бағадан тыс ҚҚС есептелмеген', assumed: 'шарттар сынақ үшін өзгертілген', cost_gap: 'басқа шығындар барлық жеткізушіде аталмаған' },
  notFinal: 'Сома түпкілікті емес: {n}.',
  version: 'Шешім нұсқасы',
  revision: 'Өтінім редакциясы',
  repeat: 'Есепті қайталау',
  repeatable: 'бастапқы деректер шешіммен бірге сақталған',
  notRepeatable: 'бастапқы деректер сақталмаған',
  pastIs: 'Бұрынғы сатып алулармен салыстыру',
  planIs: 'Жоспар және нақты төлем',
  balanced: 'Теңгерілген', why_balanced: 'Сатып алушының салмақтары бойынша ең жақсы мәндерден ең аз қалыс нұсқа: {w}. Тең болса, сомасы төмені.', far: 'Ең жақсы нұсқадан қалыстығы: {w}. 0 - ең жақсы, 100 - көрсетілгендердің ең нашары.', w_price: 'сома', w_time: 'мерзім', w_payment: 'алғанға дейінгі төлем', w_suppliers: 'жеткізуші саны',
  prosAre: 'Артықшылығы: {list}.', pro: { low: 'ең төмен сома', soon: 'ең қысқа мерзім', one: 'бір жеткізуші', after: 'төлем алғаннан кейін', checked: 'барлық компания тексерілген' },
  plan: 'Жоспар', planFrom: 'Жоспар қайдан алынды', expected: 'Жоспармен күтілетін айырма', paid: 'Нақты төленді', real: 'Жоспармен нақты айырма', toDecision: 'Шешіммен айырма', noPlan: 'Жоспар көрсетілмеген.', noPaid: 'Нақты сома әлі енгізілмеген: күтілетін айырма алынған үнем емес.',
  way: 'Нұсқа', cheapest: 'Ең тиімді', single: 'Барлығы бір жеткізушіден', fastest: 'Ең жылдам', request: 'Өтінім', total: 'Жеткізумен барлығы', goods: 'Тауар', delivery: 'Жеткізу', days: 'Мерзімі', inDays: 'күн: {n}', who: 'Жеткізушілер', supplier: '{n}-жеткізуші', guest: 'Сілтеме бойынша {n}-жауап', incomplete: 'жеткізу, ҚҚС, жеткізу мерзімі немесе жарамдылық мерзімі көрсетілмеген',
  why_cheapest: 'Сәйкес келетін барлық ұсыныс үйлесімінің ішінде жеткізумен қосқандағы ең төмен сома.', why_single: 'Барлығын бір жеткізушіден алғанда жеткізумен қосқандағы ең төмен сома.', why_fastest: 'Бүкіл тізімді жеткізудің ең қысқа мерзімі, мерзім бірдей болса, ең төмен сома.',
  fewest: 'Жеткізуші саны ең аз', terms: 'Төлем шарттары ең тиімді', why_fewest: 'Жеткізушілер саны ең аз, саны бірдей болса, ең төмен сома.', why_terms: 'Тауарды алғанға дейінгі төлем ең аз, содан кейін ең ұзақ кейінге қалдыру. Көрсетілмеген шарт толық алдын ала төлем деп саналады.',
  approx: 'Сатып алушы енгізген ең аз жөнелту сомасы немесе жеңілдік ескерілді. Есеп шамамен: ең жақсы үйлесімге кепілдік жоқ.', minWarranty: 'кепілдік кемінде, ай: {n}', needDocuments: 'тауар құжаттары көрсетілген', warranty: 'кепілдік қажеттіден аз немесе көрсетілмеген', documents: 'құжаттар көрсетілмеген', receivingRule: 'бір жеткізуді қабылдау құны {n}', leastRule: '{s}: жөнелту {n} бастап', cutRule: '{s}: {n} бастап {p}% жеңілдік', receiving: 'Жеткізулерді қабылдау', cut: 'Жеңілдік', upfront: 'Алғанға дейінгі төлем',
  answers: 'Алынған ұсыныстар: {n}. Есепке қатысқаны: {m}.', limited: 'Ұсыныстар тым көп: тізімді ең аз қамтитын {n} ұсыныс есепке кірмеді.', rules: 'Сатып алушының шарттары',
  verified: 'тек тексерілген компаниялар', noPrepay: 'алдын ала төлемсіз және авансыз', maxDays: 'жеткізу мерзімі ең көп күн: {n}', pickup: 'өзі алып кетуге болады', noPickup: 'өзі алып кету қарастырылмайды', left: 'Кірмегендер: {list}',
  outdated: 'өтінімнің бұрынғы нұсқасына жауап', expired: 'ұсыныстың мерзімі өтті', unverified: 'компания тексерілмеген', prepay: 'алдын ала төлем қажет', payment_unknown: 'төлем шарттары көрсетілмеген', noDelivery: 'тек өзі алып кету', late: 'мерзімі берілгеннен ұзақ',
  pay: 'Төлем', p_prepay: '100% алдын ала төлем', p_partial: 'аванс {n}%', p_on_delivery: 'алған кезде', p_postpay: 'кейінге қалдыру, күн: {n}', p_none: 'көрсетілмеген', valid: 'Ұсыныс мына күнге дейін жарамды', vat: 'ҚҚС', withVat: 'бағаға кіреді', noVat: 'бағаға кірмейді', ownWay: 'өзі алып кету',
  head: ['№', 'Тауар', 'Саны', 'Жеткізуші', 'Бірлік бағасы', 'Сомасы'], whoHead: ['Жеткізуші', 'Тауар', 'Жеткізу', 'Барлығы', 'Мерзімі, күн', 'Төлем', 'ҚҚС', 'Дейін жарамды'], otherHead: ['Нұсқа', 'Жеткізумен барлығы', 'Айырма', 'Мерзімі, күн', 'Жеткізушілер саны'], allHead: ['№', 'Тауар', 'Жеткізуші', 'Бірлік бағасы', 'Белгі'],
  r: { prepay: 'Алдын ала төлем немесе аванс бар: ақша тауарды алғанға дейін кетеді.', payment_unknown: 'Төлем шарттары барлығында көрсетілмеген: тапсырысқа дейін нақтылаңыз.', unverified: 'Klick тексермеген жеткізуші бар: құжаттарын сұраңыз.', many: 'Жеткізуші бірнешеу: бірнеше жеткізу және бірнеше шарт болады.',
    part: 'Жеткізушінің ұсынысының бір бөлігі алынады: баға мен жеткізу сақталатынын растатыңыз.', no_vat: 'Бағасына ҚҚС кірмейтін ұсыныс бар: компания үшін толық құнын тексеріңіз.', pickup: 'Өзі алып кету бар: жол шығыны сомаға кірмейді.', analog: 'Балама бар: сипаттамаларын салыстырыңыз.', to_order: 'Тапсырыспен келетін тауар бар: мерзім жеткізілімге байланысты.', analog_unconfirmed: 'Міндетті сипаттамалары расталмаған балама бар: растауын сұраңыз.', line_split: 'Позиция саны жеткізушілер арасында бөлінген: партиялардың бірдейлігін тексеріңіз.', vat_mixed: 'Бағалардың бір бөлігі ҚҚС-пен, бір бөлігі онсыз: толық құнын салыстырыңыз.', after_need: 'Жеткізу қажет күннен кеш келеді.' },
  noRisks: 'Ұсыныс деректері бойынша ескерту жоқ.', noOthers: 'Бұл шарттарда басқа нұсқа жоқ.', more: '{n} қымбат', less: '{n} арзан', same: 'бірдей',
  noPast: 'Салыстыратын дерек жоқ: ҚҚС пен жеткізу шарттары бірдей бұрынғы сатып алулар табылмады.', past: 'Салыстырылған позициялар: {m} ішінен {n}. Соңғы бұрынғы бағамен олар {was} болар еді, қазір {now}.', saved: '{n} арзан.', over: '{n} қымбат.', equal: 'Сома өзгерген жоқ.',
  pastNote: 'Тек теңгедегі, ҚҚС пен жеткізу шарттары бірдей сол тауарлар салыстырылады. Басқа ұсыныстармен айырма үнем болып саналмайды.', analog: 'балама', short: 'саны толық емес', chosen: 'таңдалды',
  made: 'Жасаған', decided: 'Жауап берген', remark: 'Ескерту', waiting: 'Шешім әлі келісілген жоқ.', unknown: 'көрсетілмеген', end: 'Жеткізушілер енгізген ұсыныстар бойынша есеп. Шешімді адам қабылдайды. Klick тауар сатпайды және мәміле тарапы емес. Баға, қолда бары және мерзімді тапсырысқа дейін жеткізушіден растатыңыз.',
};
const texts = { ru, kk };

export function decisionReport(x: Saved, units: Record<string, { ru: string; kk: string }>, language: DocumentLanguage, trial: boolean, need: Needed, inPackage = false): Passport {
  const w = texts[language], { option, rules, savings } = x.body, who = (n: number) => (n > GUEST_FROM ? fill(w.guest, { n: n - GUEST_FROM }) : fill(w.supplier, { n })), sum = (n: string): Cell => ({ n });
  const terms = (s: Option['suppliers'][number]) => (s.paymentTerms ? fill(w[`p_${s.paymentTerms}` as 'p_prepay'], { n: s.paymentTerms === 'partial' ? s.prepayPercent ?? '?' : s.paymentDays ?? '?' }) : w.p_none);
  const apart = (other: string, own: string) => { const d = BigInt(other) - BigInt(own); return d === 0n ? w.same : fill(d > 0n ? w.more : w.less, { n: money((d > 0n ? d : -d).toString()) }); };
  const asked = [rules.verified && w.verified, rules.noPrepay && w.noPrepay, rules.maxDays !== null && fill(w.maxDays, { n: rules.maxDays }), rules.pickup ? w.pickup : w.noPickup, rules.minWarranty && fill(w.minWarranty, { n: rules.minWarranty }), rules.documents && w.needDocuments, rules.vatOnly && w.vatRule, rules.budgetMinor && fill(w.budgetRule, { n: money(rules.budgetMinor) }), rules.receivingMinor && fill(w.receivingRule, { n: money(rules.receivingMinor) }),
    ...(rules.extras ?? []).flatMap((e) => [e.minMinor && fill(w.leastRule, { s: who(e.supplierNo), n: money(e.minMinor) }), e.percent && fill(w.cutRule, { s: who(e.supplierNo), n: money(e.fromMinor ?? '0'), p: e.percent })])].filter(Boolean).join('; ');
  const reasonOf = (reason: Reason) => (reason === 'pickup' ? w.noDelivery : reason === 'no_vat' ? w.noVat : w[reason]);
  const left = x.body.excluded.map((e) => `${who(e.supplierNo)} (${reasonOf(e.reason)})`).join(', ');
  const marks = (y: Weights) => WEIGHTS.map((name) => `${w[`w_${name}`]} ${y[name]}`).join(', '), { baseline } = x.body;
  const why = [x.kind === 'balanced' && rules.weights ? fill(w.why_balanced, { w: marks(rules.weights) }) : w[`why_${x.kind}`], option.points ? fill(w.far, { w: marks(option.points) }) : '', option.pros?.length ? fill(w.prosAre, { list: option.pros.map((p) => w.pro[p]).join(', ') }) : '', fill(w.answers, { n: x.body.answers, m: x.body.considered }), x.body.limited ? fill(w.limited, { n: x.body.limited }) : '', x.body.approx ? w.approx : '', `${w.rules}: ${asked}.`, left ? `${fill(w.left, { list: left })}.` : ''].filter(Boolean);
  const chosen = new Map(option.suppliers.flatMap((s) => s.lines.map((line) => [line.lineNo, s.supplierNo] as const)));
  const lines = option.suppliers.flatMap((s) => s.lines.map((line) => ({ ...line, supplierNo: s.supplierNo }))).sort((a, b) => a.lineNo - b.lineNo);
  const past: Block[] = [];
  if (savings?.compared) {
    const d = BigInt(savings.pastMinor) - BigInt(savings.nowMinor);
    past.push({ p: `${fill(w.past, { n: savings.compared, m: savings.of, was: money(savings.pastMinor), now: money(savings.nowMinor) })} ${d === 0n ? w.equal : fill(d > 0n ? w.saved : w.over, { n: money((d > 0n ? d : -d).toString()) })}` }, { p: w.pastNote, muted: true });
  } else past.push({ p: w.noPast });
  const person = (p: { name: string | null } | null) => p?.name ?? w.unknown;
  const { body } = x, input = body.input, names = new Map(need.items.map((i) => [i.lineNo, [i.name, i.brand, i.model].filter(Boolean).join(' ')])), pay = (o: { paymentTerms: string | null; prepayPercent: number | null; paymentDays: number | null }) => terms(o as Option['suppliers'][number]);
  const size = (qty: string, unit: string) => `${number(qty.includes('.') ? qty.replace(/\.?0+$/, '') : qty)} ${units[unit]?.[language] ?? unit}`, unitOf = (no: number) => need.items.find((i) => i.lineNo === no)?.unit ?? '';
  const points = need.items.flatMap((i) => specPoints(i.specs).map((p) => [String(i.lineNo), names.get(i.lineNo)!, p.name, w[p.weight]])), bare = need.items.filter((i) => !i.specs).map((i) => i.lineNo);
  const colour = (state: Colour) => w[`f_${state}`], pointColour: Record<string, Colour> = { meets: 'ok', differs: 'no', check: 'ask', unknown: 'ask', said: 'none' };
  const fitRows = (body.fits ?? []).filter((f) => f.kind !== 'exact').flatMap((f): Cell[][] => [[String(f.lineNo), who(f.supplierNo), w[`k_${f.kind as 'potential'}`], f.document ?? w.notSaid, colour(f.state)], ...f.points.map((p): Cell[] => [String(f.lineNo), who(f.supplierNo), `${p.name} (${w[p.weight]})`, p.given ?? w.notSaid, colour(pointColour[p.state])])]);
  const same = new Map<number, number[]>();
  for (const f of body.fits ?? []) if (f.kind === 'exact') same.set(f.supplierNo, [...(same.get(f.supplierNo) ?? []), f.lineNo]);
  const outs: Cell[][] = [...body.excluded.map((e): Cell[] => [who(e.supplierNo), w.whole, reasonOf(e.reason)]), ...(body.left ?? []).map((e): Cell[] => [who(e.supplierNo), `${e.lineNo}. ${names.get(e.lineNo) ?? ''}`,
    fill(w.l[e.reason], { n: e.reason === 'short' ? size(e.qty ?? '0', unitOf(e.lineNo)) : (body.fits ?? []).find((f) => f.lineNo === e.lineNo && f.supplierNo === e.supplierNo)?.points.filter((p) => p.weight === 'must' && p.state === 'differs').map((p) => `${p.name}${p.given ? ` / ${p.given}` : ''}`).join(', ') ?? '' })])];
  const notes = (list: string[]) => list.map((code) => (w.n as Record<string, string>)[code]).join(', ') || '-';
  const pairs = (list: Array<[string, string] | null | false | undefined | '' | 0>): Block => ({ pairs: list.filter((p): p is [string, string] => Boolean(p)) });
  const planned: Block[] = [pairs([baseline && [w.plan, money(baseline.minor)], baseline && [w.planFrom, baseline.source], baseline && [w.expected, apart(option.totalMinor, baseline.minor)], x.paid && [w.paid, money(x.paid.minor)], x.paid && [baseline ? w.real : w.toDecision, apart(x.paid.minor, baseline?.minor ?? option.totalMinor)]]),
    { p: [baseline ? '' : w.noPlan, x.paid ? '' : w.noPaid].filter(Boolean).join(' '), muted: true }];
  const open = option.open?.length ? fill(w.notFinal, { n: option.open.map((code) => w.o[code]).join('; ') }) : '';
  const parts: Array<[number, Block[]] | null> = [
    [0, [pairs([[w.request, body.request.publicNo], [w.subject, need.title], [w.count, String(need.items.length)], [w.way, w[x.kind]], [w.total, money(option.totalMinor)], [w.days, fill(w.inDays, { n: option.leadDays })], [w.who, option.suppliers.map((s) => who(s.supplierNo)).join(', ')]])]],
    [0, [pairs([[w.by, dated(need.neededBy)], [w.way2, w[`d_${need.deliveryMode}` as 'd_any']], [w.payAsked, w[`ap_${need.paymentTerms}` as 'ap_any']], [w.vatAsked, need.vatRequired ? w.needVat : w.anyVat], [w.partial, need.partialAllowed ? w.yes : w.no], need.budgetMinor && [w.budget, money(need.budgetMinor)], need.warrantyMonths && [w.warrantyAsked, String(need.warrantyMonths)], need.description && [w.descr, need.description]])]],
    [0, [points.length ? { head: w.specHead, widths: [5, 35, 42, 18], rows: points } : null, bare.length ? { p: fill(w.bare, { n: bare.join(', ') }), muted: true } : null].filter((b) => b !== null) as Block[]],
    [0, [{ list: [...w.m, rules.split ? w.split : '', fill(w.answers, { n: body.answers, m: body.considered }), body.limited ? fill(w.limited, { n: body.limited }) : ''].filter(Boolean) }]],
    [1, [{ head: w.srcHead, widths: [18, 20, 9, 16, 16, 21], rows: (input?.offers ?? option.suppliers.map((s) => ({ supplierNo: s.supplierNo, version: s.offerVersion, submittedAt: undefined, validUntil: s.validUntil, documents: undefined }))).map((o) => [who(o.supplierNo), o.supplierNo > GUEST_FROM ? w.link : w.offer, String(o.version), o.submittedAt ? dated(o.submittedAt) : '-', o.validUntil ? dated(o.validUntil) : '-', typeof o.documents === 'string' && o.documents ? o.documents : (Array.isArray(o.documents) ? o.documents.length : o.documents) ? w.named : w.none]) },
      ...(input ? [] : [{ p: w.oldSrc, muted: true as const }]), ...(savings?.compared ? [{ p: fill(w.pastSrc, { n: savings.compared }), muted: true as const }] : [])]],
    [2, [...(input ? [{ head: w.cmpHead, widths: [16, 14, 11, 19, 13, 13, 14], rows: input.offers.map((o): Cell[] => [who(o.supplierNo), o.incomplete ? w.notSaid : o.deliveryMode === 'pickup' ? w.ownWay : sum(o.deliveryCostMinor), o.incomplete ? w.notSaid : String(o.leadDays), pay(o), o.warrantyMonths === null || o.warrantyMonths === undefined ? w.notSaid : String(o.warrantyMonths), o.incomplete ? w.notSaid : o.vatIncluded ? w.withVat : w.noVat, o.supplierVerified ? w.checked : w.unchecked]) }] : []),
      { head: w.allHead, widths: [5, 45, 16, 17, 17], rows: body.prices.flatMap((line) => line.offers.map((o) => [String(line.lineNo), line.name, who(o.supplierNo), sum(o.unitPriceMinor), [chosen.get(line.lineNo) === o.supplierNo && w.chosen, o.analog && w.analog, o.short && w.short].filter(Boolean).join(', ')])) }]],
    [1, body.fits ? [...(fitRows.length ? [{ head: w.fitHead, widths: [5, 16, 37, 23, 19], rows: fitRows }] : [{ p: w.noAnalogs }]), ...(fitRows.length && same.size ? [{ list: [...same].map(([no, list]) => `${who(no)}, № ${list.join(', ')}: ${w.exact}`) }] : [])] as Block[] : [{ p: w.noFit, muted: true }]],
    [0, [pairs([[w.goods, money(option.itemsMinor)], option.discountMinor && [w.cut, `-${money(option.discountMinor)}`], [w.delivery, money(option.deliveryMinor)], option.receivingMinor && [w.receiving, money(option.receivingMinor)], option.costsMinor && [w.costs, money(option.costsMinor)], [w.total, money(option.totalMinor)], option.ownMinor && [w.own, money(option.ownMinor)], option.upfrontMinor && [w.upfront, money(option.upfrontMinor)]]), { p: w.formula, muted: true }, ...(open ? [{ p: open, strong: true as const }] : [])]],
    [0, [option.risks.length ? { list: option.risks.map((r) => w.r[r]) } : { p: w.noRisks }, ...(body.risks ? [{ head: w.riskHead, widths: [20, 40, 40], rows: body.risks.map((r): Cell[] => [who(r.supplierNo), notes(r.known), notes(r.unknown)]) }, { p: w.unknownNote, muted: true as const }] : [])]],
    [0, [body.others.length ? { head: w.otherHead, widths: [30, 20, 24, 12, 14], rows: body.others.map((o) => [w[o.kind], sum(o.totalMinor), apart(o.totalMinor, option.totalMinor), String(o.leadDays), String(o.suppliers.length)]) } : { p: w.noOthers }, outs.length ? { head: w.outHead, widths: [20, 38, 42], rows: outs } : { p: w.noOut }]],
    [1, [{ head: w.whoHead, widths: [13, 14, 12, 14, 8, 15, 12, 12], rows: option.suppliers.map((s) => [who(s.supplierNo), sum(s.itemsMinor), s.deliveryMode === 'pickup' ? w.ownWay : sum(s.deliveryCostMinor), sum(s.totalMinor), String(s.leadDays), terms(s), s.vatIncluded ? w.withVat : w.noVat, dated(s.validUntil)]) },
      { head: w.head, widths: [5, 38, 13, 14, 15, 15], rows: lines.map((y) => [String(y.lineNo), y.analog ? `${y.name} (${w.analog}${y.analogNote ? `: ${y.analogNote}` : ''})` : y.name, size(y.qty, y.unit), who(y.supplierNo), sum(y.unitPriceMinor), sum(y.lineTotalMinor)]) }]],
    [0, [{ list: why }, { p: w.pastIs, strong: true }, ...past]],
    [0, [{ list: [w.limits, open, body.vatMixed ? w.vatMixed : '', body.approx ? w.approx : '', w.legal].filter(Boolean) }]],
    [0, [pairs([[w.version, String(x.no)], [w.revision, String(x.revision)], [w.made, `${person(x.by)}, ${dated(x.createdAt)}`], x.decidedAt && [w.decided, `${person(x.decidedBy)}, ${dated(x.decidedAt)}: ${w[x.status]}`], x.remark && [w.remark, x.remark], [w.repeat, input ? w.repeatable : w.notRepeatable]]), ...(x.status === 'review' ? [{ p: w.waiting, strong: true as const }] : []), { p: w.planIs, strong: true }, ...planned.filter((b) => ('pairs' in b ? b.pairs!.length : (b as { p: string }).p))]],
  ];
  // The package begins with the request itself, so the need is not told twice.
  if (inPackage) parts[1] = null;
  const sections = numbered(w.s, parts);
  const tail = trial ? ` · ${w.trial}` : '';
  return { title: w.title, name: x.body.request.title, about: fill(w.about, { n: x.no, status: w[x.status], date: dated(x.createdAt) }), banner: `Klick · ${w.inside}${tail}`, sheets: w.sheets, sections, end: w.end, footer: `Klick · ${fill(w.page, { n: x.no })}${tail}` };
}
