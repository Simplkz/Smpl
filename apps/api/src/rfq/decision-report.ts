import type { DocumentLanguage } from '../document-language';
import type { Block, Cell, Passport } from '../research/passport';
import { fill, numbered } from '../research/passport';
import { dated, money, number } from '../research/report';
import { type Kind, type Option, type Reason, type Rules, type Weights, WEIGHTS } from './decide';
import { GUEST_FROM } from './guests';

// TAP-132: the page a manager reads in a minute - what to buy, from whom, for how much, why and what can go wrong. Suppliers have numbers
// and no names, as on the page of a request. Written from the saved decision, never from today's prices.
export interface Savings { compared: number; of: number; nowMinor: string; pastMinor: string; lines: Array<{ lineNo: number; pastUnitMinor: string; date: string }> }
export interface Other { kind: Kind; totalMinor: string; leadDays: number; suppliers: number[] }
export interface Baseline { minor: string; source: string }
export interface DecisionBody {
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
  s: ['Что предлагается', 'Почему этот вариант', 'Кто что поставляет', 'На что обратить внимание', 'Другие варианты', 'Сравнение с прошлыми закупками', 'План и факт', 'Цены всех предложений', 'Согласование'],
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
    part: 'У поставщика берётся часть его предложения: подтвердите, что цена и доставка сохранятся.', no_vat: 'Есть предложение без НДС в цене: проверьте полную стоимость для компании.', pickup: 'Есть самовывоз: расходы на дорогу в сумму не входят.', analog: 'Есть аналог: сверьте характеристики.', to_order: 'Есть товар под заказ: срок зависит от поставки.' } as Record<string, string>,
  noRisks: 'По данным предложений замечаний нет.', noOthers: 'Других вариантов при этих условиях нет.', more: 'дороже на {n}', less: 'дешевле на {n}', same: 'столько же',
  noPast: 'Не с чем сравнить: прошлых закупок этих товаров на тех же условиях по НДС и доставке нет.', past: 'Сравнено позиций: {n} из {m}. По последним прошлым ценам они стоили бы {was}, сейчас {now}.', saved: 'Дешевле на {n}.', over: 'Дороже на {n}.', equal: 'Сумма не изменилась.',
  pastNote: 'Сравниваются только те же товары в тенге с теми же условиями по НДС и доставке. Разница с другими предложениями экономией не считается.', analog: 'аналог', short: 'неполное количество', chosen: 'выбрано',
  made: 'Составил', decided: 'Ответил', remark: 'Замечание', waiting: 'Решение ещё не согласовано.', unknown: 'не указан', end: 'Расчёт по предложениям, которые внесли поставщики. Решение принимает человек. Klick не продаёт товар и не является стороной сделки. Цену, наличие и срок подтвердите у поставщика до заказа.',
};
const kk: typeof ru = {
  title: 'Сатып алу туралы есеп', inside: 'Компанияның ішкі құжаты', trial: 'КӨРСЕТІЛІМ ДЕРЕКТЕРІ', about: '{n}-шешім, {status}. Жасалған күні {date}', page: '{n}-шешім',
  review: 'келісуде', approved: 'келісілді', returned: 'қайтарылды', sheets: ['Шешім', 'Позициялар', 'Бағалар'],
  s: ['Не ұсынылады', 'Неге осы нұсқа', 'Кім не жеткізеді', 'Неге назар аудару керек', 'Басқа нұсқалар', 'Бұрынғы сатып алулармен салыстыру', 'Жоспар және нақты төлем', 'Барлық ұсыныстың бағалары', 'Келісу'],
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
    part: 'Жеткізушінің ұсынысының бір бөлігі алынады: баға мен жеткізу сақталатынын растатыңыз.', no_vat: 'Бағасына ҚҚС кірмейтін ұсыныс бар: компания үшін толық құнын тексеріңіз.', pickup: 'Өзі алып кету бар: жол шығыны сомаға кірмейді.', analog: 'Балама бар: сипаттамаларын салыстырыңыз.', to_order: 'Тапсырыспен келетін тауар бар: мерзім жеткізілімге байланысты.' },
  noRisks: 'Ұсыныс деректері бойынша ескерту жоқ.', noOthers: 'Бұл шарттарда басқа нұсқа жоқ.', more: '{n} қымбат', less: '{n} арзан', same: 'бірдей',
  noPast: 'Салыстыратын дерек жоқ: ҚҚС пен жеткізу шарттары бірдей бұрынғы сатып алулар табылмады.', past: 'Салыстырылған позициялар: {m} ішінен {n}. Соңғы бұрынғы бағамен олар {was} болар еді, қазір {now}.', saved: '{n} арзан.', over: '{n} қымбат.', equal: 'Сома өзгерген жоқ.',
  pastNote: 'Тек теңгедегі, ҚҚС пен жеткізу шарттары бірдей сол тауарлар салыстырылады. Басқа ұсыныстармен айырма үнем болып саналмайды.', analog: 'балама', short: 'саны толық емес', chosen: 'таңдалды',
  made: 'Жасаған', decided: 'Жауап берген', remark: 'Ескерту', waiting: 'Шешім әлі келісілген жоқ.', unknown: 'көрсетілмеген', end: 'Жеткізушілер енгізген ұсыныстар бойынша есеп. Шешімді адам қабылдайды. Klick тауар сатпайды және мәміле тарапы емес. Баға, қолда бары және мерзімді тапсырысқа дейін жеткізушіден растатыңыз.',
};
const texts = { ru, kk };

export function decisionReport(x: Saved, units: Record<string, { ru: string; kk: string }>, language: DocumentLanguage, trial: boolean): Passport {
  const w = texts[language], { option, rules, savings } = x.body, who = (n: number) => (n > GUEST_FROM ? fill(w.guest, { n: n - GUEST_FROM }) : fill(w.supplier, { n })), sum = (n: string): Cell => ({ n });
  const terms = (s: Option['suppliers'][number]) => (s.paymentTerms ? fill(w[`p_${s.paymentTerms}` as 'p_prepay'], { n: s.paymentTerms === 'partial' ? s.prepayPercent ?? '?' : s.paymentDays ?? '?' }) : w.p_none);
  const apart = (other: string, own: string) => { const d = BigInt(other) - BigInt(own); return d === 0n ? w.same : fill(d > 0n ? w.more : w.less, { n: money((d > 0n ? d : -d).toString()) }); };
  const asked = [rules.verified && w.verified, rules.noPrepay && w.noPrepay, rules.maxDays !== null && fill(w.maxDays, { n: rules.maxDays }), rules.pickup ? w.pickup : w.noPickup, rules.minWarranty && fill(w.minWarranty, { n: rules.minWarranty }), rules.documents && w.needDocuments, rules.receivingMinor && fill(w.receivingRule, { n: money(rules.receivingMinor) }),
    ...(rules.extras ?? []).flatMap((e) => [e.minMinor && fill(w.leastRule, { s: who(e.supplierNo), n: money(e.minMinor) }), e.percent && fill(w.cutRule, { s: who(e.supplierNo), n: money(e.fromMinor ?? '0'), p: e.percent })])].filter(Boolean).join('; ');
  const left = x.body.excluded.map((e) => `${who(e.supplierNo)} (${e.reason === 'pickup' ? w.noDelivery : w[e.reason]})`).join(', ');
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
  const sections = numbered(w.s, [
    [0, [{ pairs: [[w.request, x.body.request.publicNo], [w.way, w[x.kind]], [w.total, money(option.totalMinor)], [w.goods, money(option.itemsMinor)], [w.delivery, money(option.deliveryMinor)], ...((option.discountMinor ? [[w.cut, `-${money(option.discountMinor)}`]] : []) as Array<[string, string]>), ...((option.receivingMinor ? [[w.receiving, money(option.receivingMinor)]] : []) as Array<[string, string]>), ...((option.upfrontMinor ? [[w.upfront, money(option.upfrontMinor)]] : []) as Array<[string, string]>), [w.days, fill(w.inDays, { n: option.leadDays })], [w.who, option.suppliers.map((s) => who(s.supplierNo)).join(', ')]] }]],
    [0, [{ list: why }]],
    [1, [{ head: w.whoHead, widths: [13, 14, 12, 14, 8, 15, 12, 12], rows: option.suppliers.map((s) => [who(s.supplierNo), sum(s.itemsMinor), s.deliveryMode === 'pickup' ? w.ownWay : sum(s.deliveryCostMinor), sum(s.totalMinor), String(s.leadDays), terms(s), s.vatIncluded ? w.withVat : w.noVat, dated(s.validUntil)]) },
      { head: w.head, widths: [5, 38, 13, 14, 15, 15], rows: lines.map((y) => [String(y.lineNo), y.analog ? `${y.name} (${w.analog}${y.analogNote ? `: ${y.analogNote}` : ''})` : y.name, `${number(y.qty)} ${units[y.unit]?.[language] ?? y.unit}`, who(y.supplierNo), sum(y.unitPriceMinor), sum(y.lineTotalMinor)]) }]],
    [0, [option.risks.length ? { list: option.risks.map((r) => w.r[r]) } : { p: w.noRisks }]],
    [0, [x.body.others.length ? { head: w.otherHead, widths: [30, 20, 24, 12, 14], rows: x.body.others.map((o) => [w[o.kind], sum(o.totalMinor), apart(o.totalMinor, option.totalMinor), String(o.leadDays), String(o.suppliers.length)]) } : { p: w.noOthers }]],
    [0, past],
    [0, [{ pairs: [...((baseline ? [[w.plan, money(baseline.minor)], [w.planFrom, baseline.source], [w.expected, apart(option.totalMinor, baseline.minor)]] : []) as Array<[string, string]>), ...((x.paid ? [[w.paid, money(x.paid.minor)], [baseline ? w.real : w.toDecision, apart(x.paid.minor, baseline?.minor ?? option.totalMinor)]] : []) as Array<[string, string]>)] },
      { p: [baseline ? '' : w.noPlan, x.paid ? '' : w.noPaid].filter(Boolean).join(' '), muted: true }].filter((b) => ('pairs' in b ? b.pairs!.length : b.p)) as Block[]],
    [2, [{ head: w.allHead, widths: [5, 45, 16, 17, 17], rows: x.body.prices.flatMap((line) => line.offers.map((o) => [String(line.lineNo), line.name, who(o.supplierNo), sum(o.unitPriceMinor), [chosen.get(line.lineNo) === o.supplierNo && w.chosen, o.analog && w.analog, o.short && w.short].filter(Boolean).join(', ')])) }]],
    [0, [{ pairs: ([[w.made, `${person(x.by)}, ${dated(x.createdAt)}`], x.decidedAt ? [w.decided, `${person(x.decidedBy)}, ${dated(x.decidedAt)}: ${w[x.status]}`] : null, x.remark ? [w.remark, x.remark] : null] as Array<[string, string] | null>).filter((p) => p !== null) }, ...(x.status === 'review' ? [{ p: w.waiting, strong: true as const }] : [])]],
  ]);
  const tail = trial ? ` · ${w.trial}` : '';
  return { title: w.title, name: x.body.request.title, about: fill(w.about, { n: x.no, status: w[x.status], date: dated(x.createdAt) }), banner: `Klick · ${w.inside}${tail}`, sheets: w.sheets, sections, end: w.end, footer: `Klick · ${fill(w.page, { n: x.no })}${tail}` };
}
