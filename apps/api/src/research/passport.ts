import type { DocumentLanguage } from '../document-language';
import { dated, money, number, plain, pointWord, type ResearchDocument, texts, words } from './report';

// TAP-118: the procurement passport - one content for a manager, a technical specialist and a buyer, written out as PDF, Excel and
// Word by passport-files.ts. It is made of a fixed version only and always says what is not confirmed. Klick approves nothing.
export type Cell = string | { n: string }; // { n } is a number for a spreadsheet: tenge with two digits
export type Block = { p: string; muted?: true; strong?: true } | { pairs: Array<[string, string]> } | { list: string[] } | { head: string[]; rows: Cell[][]; widths: number[] };
export interface Section { title: string; sheet: number; blocks: Block[] }
export interface Passport { title: string; name: string; about: string; banner: string; sheets: string[]; sections: Section[]; end: string; footer: string }

export const more = {
  ru: {
    title: 'Отчёт о подготовке закупки', sheets: ['Отчёт', 'Спецификация', 'Аналоги', 'Цены', 'Источники'], formed: 'Сформирован', regulated: 'Внутренний вспомогательный материал. В открытую заявку не переносится.',
    s: ['Описание потребности', 'Проект технической спецификации', 'Сравнение аналогов', 'Ценовая аналитика', 'Ориентировочный бюджет', 'Условия сопоставления', 'Качество данных', 'Риски и что проверить', 'Неподтверждённые сведения', 'Перечень источников', 'Все цены', 'Замечания и решения'],
    spec: ['№', 'Характеристика', 'Требование', 'Важность', 'Откуда', 'Источник'], draft: 'Проект составлен по данным компании. Он не проверен юридически и технически, перед использованием его согласует ответственный специалист.',
    verdict: 'Итог по обязательным', v_full: 'полное соответствие подтверждено', v_no: 'не соответствует', v_unconfirmed: 'не подтверждено', price: ['Вид цены', 'Сопоставимых', 'Минимум', 'Среднее', 'Медиана', 'Максимум', 'Период'],
    counted: 'Сопоставимых цен: {a}. Не вошли в расчёт: {b}.', past: 'Прошлые закупки компании: {n}, среднее {m}, даты {d}. Нынешняя цена {s}.', same: 'на том же уровне', above: 'выше на {p}%', below: 'ниже на {p}%', noPast: 'Прошлых закупок для сравнения нет.',
    budget: 'На {q}: {mid}. Разброс: {min} - {max}.', by_median: 'По медиане {n} цен.', by_mean: 'По среднему из {n} цен. Цен меньше пяти, это предварительный ориентир.', by_single: 'По одной цене. Это не оценка рынка.', noBudget: 'Действующих сопоставимых цен нет, бюджет не рассчитан.',
    k_offer: 'Основа: предложения поставщиков.', k_catalog: 'Основа: прайсы и каталоги, предложений нет.', q: 'Качество данных: {s} из 100, {l}.', tr: 'Доверие к источникам: {s} из 100, {l}.', rd: 'Готовность спецификации: {s} из 100, {l}.', q_count: 'Сопоставимые наблюдения: {a} из {b}', q_told: 'Заполненные условия цен: {a} из {b}', tr_document: 'Цены с первичным документом: {a} из {b}', tr_checked: 'Проверено человеком: {a} из {b}', tr_party: 'Поставщик подтверждён компанией: {a} из {b}', tr_valid: 'Действующие документы: {a} из {b}', tr_independent: 'Независимые источники: {a} на {b} цен', rd_filled: 'Обязательные характеристики заполнены: {a} из {b}', rd_confirmed: 'Обязательные подтверждены: {a} из {b}', rd_agreed: 'Без противоречий: {a} из {b}', rd_need: 'Назначение, срок и место: {a} из {b}',
    notMarket: 'Независимых сопоставимых цен мало. Это ориентир по внесённым данным, а не рыночная цена.', weighted: 'Средневзвешенная по количеству, {k}: {m}.', spread: 'Распределение, {k}: {x}.', steps: 'пересчитано: {x}', s_discount: 'скидка {x}%', s_delivery: 'доставка', s_vat: 'НДС {x}%', s_rate: 'курс {x}', high: 'высокая', medium: 'средняя', low: 'низкая', q_sources: 'Независимые источники действующих цен: {a} из {b}', q_fresh: 'Цены не старше 90 дней: {a} из {b}', q_comparable: 'Сопоставимые цены: {a} из {b}', q_complete: 'Заполнено и подтверждено: {a} из {b}',
    r_few: 'Действующих сопоставимых цен меньше пяти.', r_one: 'Все действующие цены из одного источника.', r_out: 'Есть цены, сильно отличающиеся от остальных: {n}.', r_spread: 'Максимальная цена выше минимальной более чем в полтора раза.', r_age: 'Есть просроченные или устаревшие цены: {n}.', noRisks: 'Правила не нашли замечаний. Это не заменяет проверку специалистом.',
    w_conflict: 'противоречит характеристике № {n}.', w_twice: 'повторяет характеристику № {n}.', w_narrow: 'формулировка «только» или «строго» может ограничить конкуренцию. Нейтрально: укажите допустимый предел или диапазон.', w_missing: 'характеристика не указана.', neutral: 'Нейтрально: опишите свойства и добавьте «или эквивалент».',
    u_line: 'Характеристика «{x}»', u_price: 'Цена «{x}» внесена без отметки о проверке', u_eq: 'Аналог «{x}»: нет источника или даты проверки', noUnconfirmed: 'Всё внесённое имеет источник или отметку о проверке.',
    src: ['Источник', 'Что взято', 'Дата', 'Документ и место'], inNeed: 'требование компании', k_line: 'характеристика', k_eq: 'аналог', page: 'стр. {n}', sheet: 'лист «{n}»', row: 'строка {n}', noSources: 'Источников нет.',
    all: ['№', 'Вид', 'Источник', 'Дата', 'Цена за единицу', 'Валюта', 'НДС', 'Доставка', 'Регион', 'Проверка', 'В расчёте'], checked: 'проверено человеком', unchecked: 'не проверено', until: 'действует до {d}', cost: 'доставка {m}', offered: 'предложено {q}', noRemarks: 'Замечаний и решений нет.',
  },
  kk: {
    title: 'Сатып алуды дайындау есебі', sheets: ['Есеп', 'Ерекшелік', 'Баламалар', 'Бағалар', 'Дереккөздер'], formed: 'Жасалған күні', regulated: 'Ішкі көмекші материал. Ашық өтінімге көшірілмейді.',
    s: ['Қажеттіліктің сипаттамасы', 'Техникалық ерекшеліктің жобасы', 'Баламаларды салыстыру', 'Баға талдауы', 'Болжамды бюджет', 'Салыстыру шарттары', 'Деректер сапасы', 'Тәуекелдер және нені тексеру керек', 'Расталмаған мәліметтер', 'Дереккөздер тізімі', 'Барлық бағалар', 'Ескертулер мен шешімдер'],
    spec: ['№', 'Сипаттама', 'Талап', 'Маңыздылығы', 'Қайдан', 'Дереккөз'], draft: 'Жоба компания деректері бойынша жасалған. Ол заңдық және техникалық тұрғыдан тексерілмеген, қолданар алдында оны жауапты маман келіседі.',
    verdict: 'Міндеттілері бойынша қорытынды', v_full: 'толық сәйкестік расталды', v_no: 'сәйкес келмейді', v_unconfirmed: 'расталмаған', price: ['Баға түрі', 'Салыстырмалы', 'Ең төменгі', 'Орташа', 'Медиана', 'Ең жоғары', 'Кезең'],
    counted: 'Салыстырмалы баға: {a}. Есепке кірмеген: {b}.', past: 'Компанияның бұрынғы сатып алулары: {n}, орташа {m}, күндері {d}. Қазіргі баға {s}.', same: 'сол деңгейде', above: '{p}% жоғары', below: '{p}% төмен', noPast: 'Салыстыратын бұрынғы сатып алулар жоқ.',
    budget: '{q}: {mid}. Ауқымы: {min} - {max}.', by_median: '{n} бағаның медианасы бойынша.', by_mean: '{n} бағаның орташасы бойынша. Баға бестен аз, бұл алдын ала бағдар.', by_single: 'Бір баға бойынша. Бұл нарықты бағалау емес.', noBudget: 'Қолданыстағы салыстырмалы баға жоқ, бюджет есептелмеді.',
    k_offer: 'Негізі: жеткізушілердің ұсыныстары.', k_catalog: 'Негізі: прайстар мен каталогтар, ұсыныс жоқ.', q: 'Деректер сапасы: 100-ден {s}, {l}.', tr: 'Дереккөздерге сенім: 100-ден {s}, {l}.', rd: 'Ерекшеліктің дайындығы: 100-ден {s}, {l}.', q_count: 'Салыстырмалы бақылаулар: {b}-ден {a}', q_told: 'Бағалардың толтырылған шарттары: {b}-ден {a}', tr_document: 'Бастапқы құжаты бар бағалар: {b}-ден {a}', tr_checked: 'Адам тексерген: {b}-ден {a}', tr_party: 'Компания растаған жеткізуші: {b}-ден {a}', tr_valid: 'Қолданыстағы құжаттар: {b}-ден {a}', tr_independent: 'Тәуелсіз дереккөздер: {b} бағаға {a}', rd_filled: 'Міндетті сипаттамалар толтырылған: {b}-ден {a}', rd_confirmed: 'Міндеттілері расталған: {b}-ден {a}', rd_agreed: 'Қайшылықсыз: {b}-ден {a}', rd_need: 'Мақсаты, мерзімі және орны: {b}-ден {a}',
    notMarket: 'Тәуелсіз салыстырмалы баға аз. Бұл - енгізілген деректер бойынша бағдар, нарықтық баға емес.', weighted: 'Саны бойынша орташа өлшенген, {k}: {m}.', spread: 'Бөлінуі, {k}: {x}.', steps: 'қайта есептелді: {x}', s_discount: 'жеңілдік {x}%', s_delivery: 'жеткізу', s_vat: 'ҚҚС {x}%', s_rate: 'бағам {x}', high: 'жоғары', medium: 'орташа', low: 'төмен', q_sources: 'Қолданыстағы бағалардың тәуелсіз дереккөздері: {b}-тен {a}', q_fresh: '90 күннен ескі емес бағалар: {b}-ден {a}', q_comparable: 'Салыстырмалы бағалар: {b}-ден {a}', q_complete: 'Толтырылған және расталған: {b}-ден {a}',
    r_few: 'Қолданыстағы салыстырмалы баға бестен аз.', r_one: 'Барлық қолданыстағы баға бір дереккөзден алынған.', r_out: 'Қалғандарынан қатты ерекшеленетін бағалар бар: {n}.', r_spread: 'Ең жоғары баға ең төменгісінен бір жарым еседен артық.', r_age: 'Мерзімі өткен немесе ескірген бағалар бар: {n}.', noRisks: 'Ережелер ескерту таппады. Бұл маманның тексеруін алмастырмайды.',
    w_conflict: '№ {n} сипаттамаға қайшы.', w_twice: '№ {n} сипаттаманы қайталайды.', w_narrow: '«тек» немесе «қатаң» деген тұжырым бәсекелестікті шектеуі мүмкін. Бейтарап нұсқа: рұқсат етілген шекті немесе ауқымды көрсетіңіз.', w_missing: 'сипаттама көрсетілмеген.', neutral: 'Бейтарап нұсқа: қасиеттерін сипаттап, «немесе баламасы» деп қосыңыз.',
    u_line: '«{x}» сипаттамасы', u_price: '«{x}» бағасы тексеру белгісінсіз енгізілген', u_eq: '«{x}» баламасы: дереккөзі немесе тексеру күні жоқ', noUnconfirmed: 'Енгізілгеннің бәрінің дереккөзі немесе тексеру белгісі бар.',
    src: ['Дереккөз', 'Не алынды', 'Күні', 'Құжат және орны'], inNeed: 'компанияның талабы', k_line: 'сипаттама', k_eq: 'балама', page: '{n}-бет', sheet: '«{n}» парағы', row: '{n}-жол', noSources: 'Дереккөз жоқ.',
    all: ['№', 'Түрі', 'Дереккөз', 'Күні', 'Бірлік бағасы', 'Валюта', 'ҚҚС', 'Жеткізу', 'Өңір', 'Тексеру', 'Есепте'], checked: 'адам тексерген', unchecked: 'тексерілмеген', until: '{d} дейін жарамды', cost: 'жеткізу {m}', offered: 'ұсынылған {q}', noRemarks: 'Ескертулер мен шешімдер жоқ.',
  },
};
export const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));

/** One research, part by part: the passport of one position and of a whole list are put together from the same parts. */
export function passportParts(x: ResearchDocument, language: DocumentLanguage) {
  const old = texts[language], word: Record<string, string> = words[language], own = more[language], say: Record<string, unknown> = own;
  const t = (key: string, values: Record<string, string | number> = {}) => fill(String(say[key]), values);
  const { need, spec, basis, prices, equivalents } = x.body, { result } = x, { summary } = result;
  const unit = (code: string) => x.units[code]?.[language] ?? code;
  const place = (doc?: { name: string; page?: number; sheet?: string; row?: number }) => (doc ? [doc.name, doc.page && t('page', { n: doc.page }), doc.sheet && t('sheet', { n: doc.sheet }), doc.row && t('row', { n: doc.row })].filter(Boolean).join(', ') : '');
  const wanted = (line: { value: string; unit?: string }) => (line.value ? `${line.value}${line.unit ? ` ${line.unit}` : ''}` : old.none);
  const reason = (code: string) => word[`r_${code}`];

  const specification: Block[] = [spec.lines.length ? { head: own.spec, widths: [4, 24, 24, 13, 17, 18], rows: spec.lines.map((s, i) => [String(i + 1), s.name, wanted(s), s.must ? old.must : old.wish, word[result.lines[i]],
    s.source ? `${s.source}${s.checkedOn ? `, ${dated(s.checkedOn)}` : ''}` : '-']) } : { p: old.none }];
  const terms = (['delivery', 'kit', 'warranty', 'documents'] as const).flatMap((key): Array<[string, string]> => (spec[key] ? [[old[key], spec[key]]] : []));
  if (terms.length) specification.push({ pairs: terms });
  specification.push({ p: own.draft, muted: true });

  const compared: Block[] = [];
  if (equivalents && result.equivalents) {
    const states = result.equivalents;
    compared.push({ head: [old.asked, old.needed, old.weight, ...equivalents.map((e) => e.name)], widths: [20, 16, 12, ...equivalents.map(() => 52 / equivalents.length)], rows: [
      ...spec.lines.map((line, i) => [line.name, wanted(line), line.must ? old.must : old.wish, ...equivalents.map((e, n) => { const value = e.answers.find((a) => a.line === i + 1)?.value; return `${pointWord(word, states[n][i])}${value ? `: ${value}` : ''}`; })]),
      ...(result.verdicts ? [[own.verdict, '', '', ...result.verdicts.map((v) => t(`v_${v}`))]] : []),
      [old.source, '', '', ...equivalents.map((e) => (e.source && e.checkedOn ? `${e.source}, ${dated(e.checkedOn)}` : [e.source, old.noSource].filter(Boolean).join('. ')))]] });
    compared.push({ p: old.equivalentsNote, muted: true });
  }

  const priced: Block[] = [result.ranges.length ? { head: own.price, widths: [22, 13, 13, 13, 13, 13, 13], rows: result.ranges.map((r) => [word[r.kind], String(r.count), { n: r.minMinor }, r.meanMinor ? { n: r.meanMinor } : '-', r.medianMinor ? { n: r.medianMinor } : '-', { n: r.maxMinor }, `${dated(r.from)} - ${dated(r.to)}`]) } : { p: old.noRange }];
  for (const r of result.ranges) {
    if (r.weightedMinor) priced.push({ p: t('weighted', { k: word[r.kind], m: money(r.weightedMinor) }) });
    if (r.spread) priced.push({ p: t('spread', { k: word[r.kind], x: r.spread.map((y) => `${money(y.fromMinor)} - ${money(y.toMinor)}: ${y.count}`).join('; ') }) });
  }
  if (result.ranges.some((r) => !r.enough)) priced.push({ p: old.few, muted: true });
  if (summary) {
    const out = Object.entries(summary.excluded).map(([code, n]) => `${reason(code)} - ${n}`);
    priced.push({ p: t('counted', { a: result.rows.filter((r) => r.used).length, b: out.length ? out.join(', ') : '0' }) });
    const { past } = summary;
    const tenths = Math.abs(past?.shift ?? 0), shift = past?.shift === null || past?.shift === undefined ? '-' : tenths < 5 ? own.same : fill(past.shift > 0 ? own.above : own.below, { p: `${Math.floor(tenths / 10)},${tenths % 10}` });
    priced.push({ p: past ? t('past', { n: past.count, m: money(past.meanMinor), d: `${dated(past.from)} - ${dated(past.to)}`, s: shift }) : own.noPast });
  }

  const e = summary?.estimate, budget: Block[] = summary ? [e ? { p: t('budget', { q: `${number(need.qty)} ${unit(need.unit)}`, mid: money(e.midMinor), min: money(e.minMinor), max: money(e.maxMinor) }), strong: true } : { p: own.noBudget }, ...(e ? [{ p: `${t(`by_${e.by}`, { n: e.count })} ${t(`k_${e.kind}`)}`, muted: true as const }] : []), ...(e?.market === false ? [{ p: own.notMarket }] : [])]
    : result.ranges.map((r) => ({ p: `${word[r.kind]}: ${money(r.budget.minMinor)} - ${money(r.budget.maxMinor)}` }));

  const now = prices.filter((p, i) => result.rows[i].used && (p.kind === 'offer' || p.kind === 'catalog'));
  const main = result.ranges.find((r) => r.kind === e?.kind), aged = (summary?.excluded.old ?? 0) + (summary?.excluded.expired ?? 0), outliers = result.ranges.reduce((sum, r) => sum + r.outliers, 0);
  const risks = [now.length < 5 && own.r_few, now.length > 1 && summary?.quality.parts[0].have === 1 && own.r_one, outliers && t('r_out', { n: outliers }), main && BigInt(main.maxMinor) * 2n > BigInt(main.minMinor) * 3n && own.r_spread, aged && t('r_age', { n: aged }),
    ...result.warnings.map((w) => {
      if (w.code === 'missing') return `${w.name[language]}: ${own.w_missing}`;
      const line = 'line' in w ? `${w.line}. ${spec.lines[w.line - 1].name}: ` : '';
      if (w.code === 'conflict' || w.code === 'twice') return line + t(`w_${w.code}`, { n: w.with });
      return line + (w.code === 'narrow' ? own.w_narrow : word[`w_${w.code}`] + (w.code === 'brand' ? ` ${own.neutral}` : ''));
    })].filter((y): y is string => Boolean(y));
  const unconfirmed = [...spec.lines.flatMap((s, i) => (result.lines[i] === 'unverified' ? [t('u_line', { x: s.name })] : [])), ...prices.flatMap((p, i) => ((result.rows[i].used || (result.rows[i].reason === 'old' && (p.kind === 'own' || p.kind === 'contract'))) && !p.checked ? [t('u_price', { x: p.source })] : [])),
    ...(equivalents ?? []).flatMap((q) => (q.source && q.checkedOn ? [] : [t('u_eq', { x: q.name })]))];

  // One source once, whatever was taken from it.
  const sources = new Map<string, Cell[]>();
  const add = (source: string | undefined, what: string, date: string | undefined, doc?: Parameters<typeof place>[0]) => {
    if (!source) return;
    const key = [source, date, doc?.name].join('|'), known = sources.get(key);
    if (known) { if (!String(known[1]).split(', ').includes(what)) known[1] = `${String(known[1])}, ${what}`; } else sources.set(key, [source, what, date ? dated(date) : '-', place(doc) || '-']);
  };
  prices.forEach((p) => add(p.source, word[p.kind], p.date, p.doc));
  spec.lines.forEach((s) => add(s.source, own.k_line, s.checkedOn, s.doc));
  equivalents?.forEach((q) => add(q.source, own.k_eq, q.checkedOn));

  const all: Cell[][] = prices.map((p, i) => {
    const r = result.rows[i], steps = (r.steps ?? []).map((y) => t(`s_${y}`, { x: y === 'discount' ? p.discount! : y === 'vat' ? p.vatRate! : y === 'rate' ? `${p.currency} ${p.rate!.value}, ${dated(p.rate!.date)}, ${p.rate!.source}` : '' }));
    const tenge = (p.currency ?? 'KZT') === 'KZT' || r.steps?.includes('rate'), extra = [steps.length && t('steps', { x: steps.join(', ') }), p.validUntil && t('until', { d: dated(p.validUntil) }), p.offered && t('offered', { q: `${number(p.offered)} ${unit(p.unit)}` }), p.note].filter(Boolean).join('; ');
    return [String(i + 1), word[p.kind], `${p.source}${extra ? ` (${extra})` : ''}`, dated(p.date), tenge ? { n: r.unitMinor } : plain(r.unitMinor), tenge ? 'KZT' : p.currency!, word[p.vat],
      `${p.delivery === 'unknown' ? word.unknown : word[`delivery_${p.delivery}`]}${p.deliveryMinor ? `, ${t('cost', { m: money(p.deliveryMinor) })}` : ''}`, p.region ?? '-', p.checked ? own.checked : own.unchecked,
      r.used ? `${old.yes}${r.outlier ? `, ${old.outlier}` : ''}` : `${old.no}: ${reason(r.reason!)}${p.skip ? ` (${p.skip})` : ''}`];
  });
  // A version fixed before TAP-141 has one figure only, and it stays as it was.
  const quality: Block[] = summary ? ([['q', summary.quality], ['tr', summary.trust], ['rd', summary.readiness]] as const).flatMap(([name, x]): Block[] => (x ? [{ p: t(name, { s: x.score, l: t(x.level) }), strong: true }, { list: x.parts.map((q) => `${t(`${name}_${q.code}`, { a: q.have, b: q.of })} (${q.points}/${q.most})`) }] : [])) : [{ p: '-' }];

  return { specification, compared, priced, budget, risks, unconfirmed, sources: [...sources.values()], all, quality,
    need: [{ pairs: [[old.category, x.category?.[language] ?? '-'], [old.context, word[x.context]], [old.purpose, need.purpose ?? old.none], [old.conditions, need.conditions ?? old.none], [old.qty, `${number(need.qty)} ${unit(need.unit)}`], [old.neededBy, need.neededBy ? dated(need.neededBy) : old.none], [old.place, need.place ?? old.none]] }] as Block[],
    basis: `${old.basis}: ${old.head[7]} ${word[basis.vat]}, ${old.head[8]} ${word[`delivery_${basis.delivery}`]}, ${old.age} ${basis.maxAgeDays}. ${old.asOf} ${dated(result.asOf)}.` };
}
export const remarkLine = (r: ResearchDocument['remarks'][number], language: DocumentLanguage) => { const word: Record<string, string> = words[language]; return `${dated(r.at)}, ${word[r.role] ?? r.role}: ${word[r.kind]}${r.ownVersion && r.kind === 'approved' ? ` (${texts[language].own})` : ''}${r.body ? `. ${r.body}` : ''}`; };
export const HEADS = { sources: [34, 24, 12, 30], all: [4, 10, 17, 9, 10, 7, 8, 9, 8, 9, 9] };
/** Sections with their numbers; what is empty has no number. */
export function numbered(titles: string[], contents: Array<[number, Block[]] | null>): Section[] {
  const sections: Section[] = [];
  contents.forEach((content, i) => { if (content) sections.push({ title: `${sections.length + 1}. ${titles[i]}`, sheet: content[0], blocks: content[1] }); });
  return sections;
}

export function passport(x: ResearchDocument, language: DocumentLanguage): Passport {
  const old = texts[language], word: Record<string, string> = words[language], own = more[language], one = passportParts(x, language), { risks, unconfirmed } = one;
  const sections = numbered(own.s, [
    [0, [...one.need, ...(x.context === 'commercial' ? [] : [{ p: own.regulated, strong: true as const }])]],
    [1, one.specification], one.compared.length ? [2, one.compared] : null, [0, one.priced], [0, one.budget], [0, [{ p: one.basis }, { p: old.methodText, muted: true }]],
    [0, one.quality], [0, [risks.length ? { list: risks } : { p: own.noRisks }]], [0, [unconfirmed.length ? { list: unconfirmed } : { p: own.noUnconfirmed }]],
    [4, [one.sources.length ? { head: own.src, widths: HEADS.sources, rows: one.sources } : { p: own.noSources }]],
    [3, [one.all.length ? { head: own.all, widths: HEADS.all, rows: one.all } : { p: old.none }]],
    [0, [x.remarks.length ? { list: x.remarks.map((r) => remarkLine(r, language)) } : { p: own.noRemarks }]],
  ]);
  const trial = x.trial ? ` · ${old.trial}` : '';
  return { title: own.title, name: x.title, about: `${old.version} ${x.no}, ${word[x.status]}. ${own.formed} ${dated(x.createdAt)}`, banner: `Klick · ${old.draft}${trial}`, sheets: own.sheets, sections, end: old.end, footer: `${old.draft}${trial} · ${old.version} ${x.no}` };
}
