import type { DocumentLanguage } from '../../document-language';
import { type Block, type Cell, fill, HEADS, more, numbered, type Passport, passportParts, remarkLine } from '../passport';
import { dated, money, number, type ResearchDocument, texts, words } from '../report';
import type { Row, Total } from './total';

// TAP-119: the passport of a list - the sum and the table of positions first, then what stands behind every position. Made of a fixed
// version only, of the same parts as the passport of one research, and written out by the same passport-files.ts.
export interface GroupDocument {
  no: number; status: string; title: string; context: string; createdAt: string; trial: boolean; result: { rows: Row[]; total: Total; asOf: string }; remarks: ResearchDocument['remarks'];
  units: ResearchDocument['units']; positions: ResearchDocument[];
}
const say = {
  ru: {
    title: 'Отчёт о подготовке закупки, список позиций', sheets: ['Отчёт', 'Позиции', 'Спецификации', 'Цены', 'Источники'],
    s: ['Общие сведения', 'Общий ориентировочный бюджет', 'Позиции', 'Риски и что проверить', 'Неподтверждённые сведения', 'Проекты технических спецификаций', 'Цены по позициям', 'Перечень источников', 'Условия сопоставления', 'Замечания и решения'],
    positions: 'Позиций', priced: 'С рассчитанным бюджетом', asOf: 'Расчёт на дату', sum: '{mid}. Разброс: {min} - {max}. Позиций в сумме: {n}. НДС {vat}, доставка {delivery}.', mixed: 'Условия по НДС или доставке у позиций разные, поэтому суммы не складываются в одну.',
    partial: 'Неполный бюджет. Рассчитано позиций: {n} из {all}. Сумма ниже относится только к ним и не является итоговой.', unchecked: 'Цены никто не проверил: {x}.',
    without: 'Не вошли в сумму, цен для расчёта нет: {x}.', none: 'Действующих сопоставимых цен нет, бюджет не рассчитан.', single: 'Бюджет по одной цене, это не оценка рынка: {x}.', catalog: 'Основа - прайсы, предложений поставщиков нет: {x}.', extra: 'Сумма складывается из ориентиров по позициям. Скидки за объём и стоимость доставки она не учитывает.',
    head: ['№', 'Наименование', 'Количество', 'Сопоставимых цен', 'Цена за единицу', 'Минимум', 'Ориентир', 'Максимум', 'Качество'],
  },
  kk: {
    title: 'Сатып алуды дайындау есебі, позициялар тізімі', sheets: ['Есеп', 'Позициялар', 'Ерекшеліктер', 'Бағалар', 'Дереккөздер'],
    s: ['Жалпы мәліметтер', 'Жалпы болжамды бюджет', 'Позициялар', 'Тәуекелдер және нені тексеру керек', 'Расталмаған мәліметтер', 'Техникалық ерекшеліктердің жобалары', 'Позициялар бойынша бағалар', 'Дереккөздер тізімі', 'Салыстыру шарттары', 'Ескертулер мен шешімдер'],
    positions: 'Позиция саны', priced: 'Бюджеті есептелгені', asOf: 'Есеп күні', sum: '{mid}. Ауқымы: {min} - {max}. Сомадағы позиция: {n}. ҚҚС {vat}, жеткізу {delivery}.', mixed: 'Позициялардың ҚҚС немесе жеткізу шарттары әртүрлі, сондықтан сомалар біріктірілмейді.',
    partial: 'Толық емес бюджет. Есептелген позиция: {all} ішінен {n}. Төмендегі сома тек соларға қатысты және қорытынды емес.', unchecked: 'Бағаларды ешкім тексермеген: {x}.',
    without: 'Сомаға кірмеді, есептейтін баға жоқ: {x}.', none: 'Қолданыстағы салыстырмалы баға жоқ, бюджет есептелмеді.', single: 'Бюджет бір баға бойынша, бұл нарықты бағалау емес: {x}.', catalog: 'Негізі - прайстар, жеткізуші ұсыныстары жоқ: {x}.', extra: 'Сома позициялар бойынша бағдарлардан құралады. Көлем жеңілдігі мен жеткізу құнын ескермейді.',
    head: ['№', 'Атауы', 'Саны', 'Салыстырмалы баға', 'Бірлік бағасы', 'Ең төменгі', 'Бағдар', 'Ең жоғары', 'Сапасы'],
  },
};

export function groupPassport(x: GroupDocument, language: DocumentLanguage): Passport {
  const old = texts[language], own = more[language], word: Record<string, string> = words[language], t = say[language], { rows, total } = x.result;
  const parts = x.positions.map((one) => passportParts(one, language)), called = (no: number) => `№ ${no} ${rows.find((r) => r.no === no)?.title ?? ''}`.trim();
  const names = (all: number[]) => all.map(called).join('; ');
  // A heading for every position; a position with nothing to say is left out.
  const each = (of: (one: (typeof parts)[number]) => Block[]): Block[] => parts.flatMap((one, i) => { const blocks = of(one); return blocks.length ? [{ p: called(rows[i].no), strong: true as const }, ...blocks] : []; });
  const isDraft = (b: Block) => 'p' in b && b.p === own.draft;
  const or = (blocks: Block[], empty: string): Block[] => (blocks.length ? blocks : [{ p: empty }]);
  const budget: Block[] = total.sums.length ? total.sums.map((s) => ({ p: fill(t.sum, { mid: money(s.midMinor), min: money(s.minMinor), max: money(s.maxMinor), n: s.count, vat: word[s.vat], delivery: word[`delivery_${s.delivery}`] }), strong: true as const })) : [{ p: t.none }];
  if (total.complete === false && total.sums.length) budget.unshift({ p: fill(t.partial, { n: total.priced, all: total.positions }), strong: true });
  if (total.sums.length > 1) budget.push({ p: t.mixed });
  if (total.unchecked?.length) budget.push({ p: fill(t.unchecked, { x: names(total.unchecked) }) });
  for (const key of ['without', 'single', 'catalog'] as const) if (total[key].length && (key !== 'without' || total.sums.length)) budget.push({ p: fill(t[key], { x: names(total[key]) }) });
  if (total.sums.length) budget.push({ p: t.extra, muted: true });
  const table: Cell[][] = rows.map((r) => [String(r.no), r.title, `${number(r.qty)} ${x.units[r.unit]?.[language] ?? r.unit}`, String(r.used),
    ...(r.estimate ? [r.estimate.unitMinor, r.estimate.minMinor, r.estimate.midMinor, r.estimate.maxMinor].map((n) => ({ n })) : ['-', '-', '-', '-']), own[r.level]]);
  const bases = new Map<string, number[]>();
  parts.forEach((one, i) => bases.set(one.basis, [...(bases.get(one.basis) ?? []), rows[i].no]));
  const sections = numbered(t.s, [
    [0, [{ pairs: [[old.context, word[x.context]], [t.positions, String(total.positions)], [t.priced, String(total.priced)], [t.asOf, dated(x.result.asOf)]] }, ...(x.context === 'commercial' && x.positions.every((one) => one.context === 'commercial') ? [] : [{ p: own.regulated, strong: true as const }])]],
    [0, budget], [1, [{ head: t.head, widths: [4, 26, 11, 9, 11, 11, 11, 11, 8], rows: table }]],
    [0, or(each((one) => (one.risks.length ? [{ list: one.risks }] : [])), own.noRisks)], [0, or(each((one) => (one.unconfirmed.length ? [{ list: one.unconfirmed }] : [])), own.noUnconfirmed)],
    [2, [...each((one) => [...one.specification.filter((b) => !isDraft(b)), ...one.compared]), ...parts.flatMap((p) => p.specification.filter(isDraft)).slice(0, 1)]], [3, each((one) => [...one.priced, ...one.budget, ...(one.all.length ? [{ head: own.all, widths: HEADS.all, rows: one.all }] : [])])],
    [4, or(each((one) => (one.sources.length ? [{ head: own.src, widths: HEADS.sources, rows: one.sources }] : [])), own.noSources)],
    [0, [...[...bases].map(([basis, all]) => ({ p: bases.size > 1 ? `${all.map((no) => `№ ${no}`).join(', ')}. ${basis}` : basis })), { p: old.methodText, muted: true as const }]],
    [0, [x.remarks.length ? { list: x.remarks.map((r) => remarkLine(r, language)) } : { p: own.noRemarks }]],
  ]);
  const trial = x.trial ? ` · ${old.trial}` : '';
  return { title: t.title, name: x.title, about: `${old.version} ${x.no}, ${word[x.status]}. ${own.formed} ${dated(x.createdAt)}`, banner: `Klick · ${old.draft}${trial}`, sheets: t.sheets, sections, end: old.end, footer: `${old.draft}${trial} · ${old.version} ${x.no}` };
}
