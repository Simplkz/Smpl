import type { DocumentLanguage } from '../document-language';
import type { Block, Passport } from '../research/passport';
import { fill } from '../research/passport';
import { dated, money, number } from '../research/report';
import type { Saved } from './decision-report';

// TAP-159: one document of a purchase - the request, the approved preparation it was filled from and the decision. It is put together from
// the two reports that exist already and counts nothing anew. What is missing is said on the first page. Not a tender and not a legal opinion.
export interface Needed {
  publicNo: string; title: string; revision: number; description: string | null; neededBy: string; paymentTerms: string; vatRequired: boolean; deliveryMode: string; partialAllowed: boolean; budgetMinor: string | null;
  items: Array<{ lineNo: number; name: string; brand: string | null; model: string | null; specs: string | null; qty: string; unit: string; analogsAllowed: boolean }>;
}
/** The report of the preparation, with how many positions it has and for how many a cost was counted. */
export interface Prepared { report: Passport; positions: number; priced: number }
const texts = {
  ru: {
    title: 'Пакет подготовки закупки', first: 'Пакет', need: 'Заявка', whole: 'Состав пакета', open: 'Чего не хватает', items: 'Позиции заявки', terms: 'Условия заявки',
    part: ['Заявка', 'Подготовка закупки', 'Решение'], ask: '{no}, редакция {n}', noPrep: 'не связана с этой заявкой', decision: 'решение {n}, {status}', st: { review: 'на согласовании', approved: 'согласовано', returned: 'возвращено' },
    g_prep: 'Нет подготовки: заявка создана без согласованного исследования. В пакете нет спецификации с источниками и расчёта начальной стоимости.', g_wait: 'Решение ещё не согласовано.', g_back: 'Решение возвращено с замечанием.',
    g_part: 'Подготовка охватывает не все позиции: {n} из {m}.', g_cost: 'Начальная стоимость не рассчитана у позиций подготовки: {n} из {m}.',
    g_stale: 'После решения заявка или предложения изменились. Пакет показывает состояние на момент решения.', g_plan: 'В решении нет плана с источником, сравнить итог не с чем.', g_specs: 'Нет требований в заявке у позиций: {n}.', nothing: 'Все части на месте. Содержание проверяет ответственный специалист.',
    head: ['№', 'Наименование', 'Требования', 'Количество', 'Аналог'], yes: 'допускается', no: 'не допускается', date: 'Нужно к', pay: 'Оплата', vat: 'НДС', needVat: 'цены с НДС', anyVat: 'не обязательно', way: 'Получение', partial: 'Часть списка', about: 'Описание', budget: 'Бюджет в заявке',
    p_prepay: 'предоплата', p_postpay: 'после поставки', p_on_delivery: 'при получении', p_any: 'любые условия', d_to_buyer: 'доставка', d_pickup: 'самовывоз', d_any: 'доставка или самовывоз',
    end: 'Пакет собран из записей, которые компания сохранила в Klick. Это не тендерная документация и не юридическое заключение. Требования закупочных правил Klick не проверял.', page: 'Пакет закупки, решение {n}',
  },
  kk: {
    title: 'Сатып алуды дайындау пакеті', first: 'Пакет', need: 'Өтінім', whole: 'Пакет құрамы', open: 'Не жетіспейді', items: 'Өтінім позициялары', terms: 'Өтінім шарттары',
    part: ['Өтінім', 'Сатып алуды дайындау', 'Шешім'], ask: '{no}, {n}-редакция', noPrep: 'бұл өтініммен байланыспаған', decision: '{n}-шешім, {status}', st: { review: 'келісуде', approved: 'келісілді', returned: 'қайтарылды' },
    g_prep: 'Дайындық жоқ: өтінім келісілген зерттеусіз жасалған. Пакетте дереккөздері бар ерекшелік пен бастапқы құн есебі жоқ.', g_wait: 'Шешім әлі келісілмеген.', g_back: 'Шешім ескертумен қайтарылған.',
    g_part: 'Дайындық барлық позицияны қамтымайды: {m} ішінен {n}.', g_cost: 'Дайындықтағы бастапқы құны есептелмеген позициялар: {m} ішінен {n}.',
    g_stale: 'Шешімнен кейін өтінім немесе ұсыныстар өзгерген. Пакет шешім қабылданған сәттегі күйді көрсетеді.', g_plan: 'Шешімде дереккөзі бар жоспар жоқ, қорытындыны салыстыратын ештеңе жоқ.', g_specs: 'Өтінімде талаптары жоқ позициялар: {n}.', nothing: 'Барлық бөлігі бар. Мазмұнын жауапты маман тексереді.',
    head: ['№', 'Атауы', 'Талаптар', 'Саны', 'Балама'], yes: 'рұқсат етіледі', no: 'рұқсат етілмейді', date: 'Қажет күні', pay: 'Төлем', vat: 'ҚҚС', needVat: 'бағалар ҚҚС-пен', anyVat: 'міндетті емес', way: 'Алу тәсілі', partial: 'Тізімнің бір бөлігі', about: 'Сипаттама', budget: 'Өтінімдегі бюджет',
    p_prepay: 'алдын ала төлем', p_postpay: 'жеткізілгеннен кейін', p_on_delivery: 'алған кезде', p_any: 'кез келген шарт', d_to_buyer: 'жеткізу', d_pickup: 'өзі алып кету', d_any: 'жеткізу немесе өзі алып кету',
    end: 'Пакет компания Klick-те сақтаған жазбалардан жиналған. Бұл тендерлік құжаттама да, заңдық қорытынды да емес. Сатып алу ережелерінің талаптарын Klick тексермеген.', page: 'Сатып алу пакеті, {n}-шешім',
  },
};

export function purchasePackage(saved: Saved, need: Needed, prepared: Prepared | null, decision: Passport, units: Record<string, { ru: string; kk: string }>, language: DocumentLanguage): Passport {
  const w = texts[language], bare = need.items.filter((x) => !x.specs).length, preparation = prepared?.report;
  const gaps = [!prepared && w.g_prep, prepared && prepared.positions < need.items.length && fill(w.g_part, { n: prepared.positions, m: need.items.length }), prepared && prepared.priced < prepared.positions && fill(w.g_cost, { n: prepared.positions - prepared.priced, m: prepared.positions }), saved.status === 'review' && w.g_wait, saved.status === 'returned' && w.g_back, !saved.current && w.g_stale, !saved.body.baseline && w.g_plan, bare && fill(w.g_specs, { n: bare })].filter((x): x is string => Boolean(x));
  const sheets = [w.first, w.need], sections: Passport['sections'] = [];
  const add = (part: number, title: string, sheet: number, blocks: Block[]) => { const n = sections.filter((s) => s.title.startsWith(`${part}.`)).length + 1; sections.push({ title: `${part}.${n} ${title}`, sheet, blocks }); };
  /** A report as a part: its sections keep their order and get the number of the part, its sheets stand after the others. */
  const join = (part: number, report: Passport) => {
    const from = sheets.length;
    sheets.push(...report.sheets.map((name) => `${part} ${name}`));
    for (const s of report.sections) add(part, s.title.replace(/^\d+\. /, ''), from + s.sheet, s.blocks);
  };
  sections.push({ title: w.whole, sheet: 0, blocks: [{ pairs: [[`1. ${w.part[0]}`, fill(w.ask, { no: need.publicNo, n: need.revision })], [`2. ${w.part[1]}`, preparation ? `${preparation.name}. ${preparation.about}` : w.noPrep],
    [`3. ${w.part[2]}`, fill(w.decision, { n: saved.no, status: w.st[saved.status] })]] }] });
  sections.push({ title: w.open, sheet: 0, blocks: [gaps.length ? { list: gaps } : { p: w.nothing }] });
  add(1, w.terms, 1, [{ pairs: ([[w.date, dated(need.neededBy)], [w.way, w[`d_${need.deliveryMode}` as 'd_any']], [w.pay, w[`p_${need.paymentTerms}` as 'p_any']], [w.vat, need.vatRequired ? w.needVat : w.anyVat], [w.partial, need.partialAllowed ? w.yes : w.no],
    need.budgetMinor ? [w.budget, money(need.budgetMinor)] : null, need.description ? [w.about, need.description] : null] as Array<[string, string] | null>).filter((x) => x !== null) }]);
  add(1, w.items, 1, [{ head: w.head, widths: [5, 34, 36, 13, 12], rows: need.items.map((x) => [String(x.lineNo), [x.name, x.brand, x.model].filter(Boolean).join(' '), x.specs ?? '-', `${number(x.qty.replace(/\.?0+$/, (zeros) => (x.qty.includes('.') ? '' : zeros)))} ${units[x.unit]?.[language] ?? x.unit}`, x.analogsAllowed ? w.yes : w.no]) }]);
  if (preparation) join(2, preparation);
  join(3, decision);
  return { title: w.title, name: need.title, about: decision.about, banner: decision.banner, sheets, sections, end: `${w.end} ${decision.end}`, footer: `${decision.banner} · ${fill(w.page, { n: saved.no })}` };
}
