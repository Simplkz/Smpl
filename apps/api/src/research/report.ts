import type { DocumentLanguage } from '../document-language';
import type { Equivalent, PointState, Verdict } from './equivalents';
import type { countRange, Observation, Origin, SpecLine, Warning } from './range';
import type { Summary } from './summary';

// TAP-104: a fixed version of a research: its words in Russian and Kazakh and the table of prices. The readable document is the
// passport (passport.ts, TAP-118). Always marked as a draft: Klick approves nothing.
type Named = { ru: string; kk: string };
export interface ResearchDocument {
  no: number; status: string; title: string; context: string; createdAt: string; trial: boolean; category: Named; units: Record<string, Named>;
  body: {
    need: { purpose?: string; conditions?: string; qty: string; unit: string; neededBy?: string; place?: string };
    spec: { lines: SpecLine[]; delivery?: string; kit?: string; warranty?: string; documents?: string };
    basis: { vat: 'included' | 'excluded'; delivery: 'included' | 'excluded'; maxAgeDays: number };
    prices: Observation[];
    equivalents?: Equivalent[];
  };
  result: ReturnType<typeof countRange> & { warnings: Warning[]; lines: Origin[]; equivalents?: PointState[][]; verdicts?: Verdict[]; /** absent in versions fixed before TAP-118 */ summary?: Summary };
  remarks: Array<{ kind: string; body: string | null; role: string; ownVersion: boolean; at: string }>;
}

export const texts = {
  ru: {
    title: 'Исследование рынка', draft: 'ПРОЕКТ. Не официальный документ', trial: 'ДЕМОНСТРАЦИОННЫЕ ДАННЫЕ', version: 'Версия', made: 'Зафиксирована', status: 'Статус', category: 'Раздел', context: 'Режим закупки',
    need: '1. Потребность', purpose: 'Назначение', conditions: 'Условия эксплуатации', qty: 'Количество', neededBy: 'Нужно к', place: 'Место поставки', none: 'не указано',
    spec: '2. Проект технической спецификации', must: 'обязательно', wish: 'желательно', source: 'Источник', checked: 'проверено', delivery: 'Поставка', kit: 'Комплектность', warranty: 'Гарантия', documents: 'Документы соответствия',
    equivalents: '2.1. Сравнение аналогов', asked: 'Характеристика', needed: 'Требование', weight: 'Важность', noSource: 'источник или дата проверки не указаны: не проверено', mustTotal: 'Итого по обязательным',
    equivalentsNote: 'Ответы внёс сотрудник компании, Klick их не проверял. «Недостаточно данных» не означает совпадения. Лучший аналог документ не определяет.',
    range: '3. Цены за единицу', count: 'сопоставимых цен', min: 'минимум', median: 'медиана', max: 'максимум', mean: 'среднее', budget: 'На всё количество', few: 'Наблюдений мало: медиана не рассчитывается.', outliers: 'сильно отличаются от остальных',
    noRange: 'Сопоставимых цен нет.', method: '4. Как посчитано', prices: '5. Все наблюдения', used: 'в расчёте', out: 'не в расчёте', remarks: '6. Замечания и решения', own: 'своя версия',
    methodText: 'Сравниваются только цены в тенге за ту же единицу, на тот же товар, с одинаковыми условиями по НДС и доставке. НДС и доставка не начисляются и не вычитаются. Предложения, договоры, прайсы, собственные закупки и плановые цены считаются отдельно. Повтор не учитывается: тот же вид, источник, дата и цена за единицу. Медиана показывается от 5 цен. Сильно отличающаяся цена (дальше полутора межквартильных размахов) отмечается, но не исключается.',
    basis: 'Основа сравнения', asOf: 'Расчёт на дату', age: 'не старше, дней', warnings: 'Что нужно проверить',
    end: 'Расчётный ориентир на основе данных, внесённых компанией. Не оценка, не гарантия цены и не юридическое, техническое или аудиторское заключение. Применимость к регулируемой закупке определяет уполномоченный специалист.',
    page: 'Страница', head: ['№', 'Вид', 'Источник', 'Дата', 'Цена, тенге', 'За количество', 'Единица', 'НДС', 'Доставка', 'Соответствие', 'Цена за единицу, тенге', 'В расчёте', 'Причина', 'Примечание', 'Валюта', 'Регион', 'Действует до', 'Проверено человеком', 'Документ'], yes: 'да', no: 'нет', outlier: 'сильно отличается',
  },
  kk: {
    title: 'Нарықты зерттеу', draft: 'ЖОБА. Ресми құжат емес', trial: 'КӨРСЕТІЛІМ ДЕРЕКТЕРІ', version: 'Нұсқа', made: 'Бекітілген күні', status: 'Күйі', category: 'Бөлім', context: 'Сатып алу режимі',
    need: '1. Қажеттілік', purpose: 'Мақсаты', conditions: 'Пайдалану шарттары', qty: 'Саны', neededBy: 'Қажет күні', place: 'Жеткізу орны', none: 'көрсетілмеген',
    spec: '2. Техникалық ерекшеліктің жобасы', must: 'міндетті', wish: 'қалаулы', source: 'Дереккөз', checked: 'тексерілді', delivery: 'Жеткізу', kit: 'Жиынтықтылық', warranty: 'Кепілдік', documents: 'Сәйкестік құжаттары',
    equivalents: '2.1. Баламаларды салыстыру', asked: 'Сипаттама', needed: 'Талап', weight: 'Маңыздылығы', noSource: 'дереккөз немесе тексеру күні көрсетілмеген: тексерілмеген', mustTotal: 'Міндеттілері бойынша қорытынды',
    equivalentsNote: 'Жауаптарды компания қызметкері енгізді, Klick тексерген жоқ. «Дерек жеткіліксіз» сәйкестікті білдірмейді. Құжат ең жақсы баламаны анықтамайды.',
    range: '3. Бірлік бағасы', count: 'салыстырмалы баға', min: 'ең төменгі', median: 'медиана', max: 'ең жоғары', mean: 'орташа', budget: 'Барлық санға', few: 'Бақылау аз: медиана есептелмейді.', outliers: 'қалғандарынан қатты ерекшеленеді',
    noRange: 'Салыстырмалы баға жоқ.', method: '4. Қалай есептелді', prices: '5. Барлық бақылаулар', used: 'есепте бар', out: 'есепте жоқ', remarks: '6. Ескертулер мен шешімдер', own: 'өз нұсқасы',
    methodText: 'Тек теңгедегі, бірдей бірлікке, дәл сол тауарға берілген, ҚҚС пен жеткізу шарттары бірдей бағалар салыстырылады. ҚҚС пен жеткізу қосылмайды және шегерілмейді. Ұсыныстар, шарттар, прайстар, өз сатып алулары және жоспарлы бағалар бөлек есептеледі. Қайталанған баға есепке алынбайды: түрі, дереккөзі, күні және бірлік бағасы бірдей. Медиана 5 бағадан бастап көрсетіледі. Қатты ерекшеленетін баға (бір жарым квартильаралық ауқымнан алыс) белгіленеді, бірақ алынып тасталмайды.',
    basis: 'Салыстыру негізі', asOf: 'Есеп күні', age: 'ең көп күн', warnings: 'Нені тексеру керек',
    end: 'Компания енгізген деректерге негізделген есептік бағдар. Бағалау, баға кепілдігі, заңдық, техникалық немесе аудиторлық қорытынды емес. Реттелетін сатып алуға қолданылуын уәкілетті маман анықтайды.',
    page: 'Бет', head: ['№', 'Түрі', 'Дереккөз', 'Күні', 'Бағасы, теңге', 'Қандай санға', 'Бірлік', 'ҚҚС', 'Жеткізу', 'Сәйкестігі', 'Бірлік бағасы, теңге', 'Есепте', 'Себебі', 'Ескертпе', 'Валюта', 'Өңір', 'Дейін жарамды', 'Адам тексерген', 'Құжат'], yes: 'иә', no: 'жоқ', outlier: 'қатты ерекшеленеді',
  },
} satisfies Record<DocumentLanguage, Record<string, string | string[]>>;
export const words: Record<DocumentLanguage, Record<string, string>> = {
  ru: {
    commercial: 'коммерческая закупка', state: 'подготовка государственной закупки', quasi: 'закупка квазигосударственного сектора', subsoil: 'закупка недропользователя или подрядчика', internal: 'внутренний регламент',
    review: 'на проверке', approved: 'согласована внутри компании', returned: 'возвращена на доработку', comment: 'замечание',
    offer: 'предложение поставщика', contract: 'договор', catalog: 'прайс или каталог', own: 'своя закупка', plan: 'плановая цена',
    included: 'включён', excluded: 'не включён', delivery_included: 'включена', delivery_excluded: 'не включена', unknown: 'неизвестно', same: 'тот же товар', analog: 'аналог',
    need: 'требуется по потребности', system: 'предложено шаблоном', source: 'взято из источника', unverified: 'не проверено',
    r_manual: 'исключено вручную', r_unit: 'другая единица', r_match_unknown: 'соответствие неизвестно', r_analog: 'аналог', r_vat: 'другие условия НДС', r_delivery: 'другие условия доставки', r_currency: 'другая валюта', r_expired: 'срок предложения истёк', r_old: 'устарело', r_duplicate: 'повтор',
    w_no_purpose: 'Не указано назначение.', w_no_needed_by: 'Не указан срок.', w_no_spec: 'Нет характеристик.', w_no_prices: 'Нет наблюдений цен.', w_empty: 'нет значения.', w_unverified: 'обязательная характеристика не проверена.',
    w_standard: 'указан стандарт без источника и даты проверки: не проверено.', w_brand: 'названа марка или модель. Это может ограничить конкуренцию.',
    e_meets: 'соответствует', e_differs: 'не соответствует', e_check: 'требуется подтверждение', e_unknown: 'недостаточно данных', e_unasked: 'не применимо: нет требования', e_na: 'не применимо',
    owner: 'владелец', admin: 'администратор', procurement: 'закупщик', member: 'сотрудник', viewer: 'наблюдатель',
  },
  kk: {
    commercial: 'коммерциялық сатып алу', state: 'мемлекеттік сатып алуды дайындау', quasi: 'квазимемлекеттік сектордың сатып алуы', subsoil: 'жер қойнауын пайдаланушының немесе мердігердің сатып алуы', internal: 'ішкі регламент',
    review: 'тексеруде', approved: 'компания ішінде келісілді', returned: 'пысықтауға қайтарылды', comment: 'ескерту',
    offer: 'жеткізуші ұсынысы', contract: 'шарт', catalog: 'прайс немесе каталог', own: 'өз сатып алуы', plan: 'жоспарлы баға',
    included: 'қосылған', excluded: 'қосылмаған', delivery_included: 'қосылған', delivery_excluded: 'қосылмаған', unknown: 'белгісіз', same: 'дәл сол тауар', analog: 'аналог',
    need: 'қажеттілік бойынша керек', system: 'үлгі ұсынған', source: 'дереккөзден алынған', unverified: 'тексерілмеген',
    r_manual: 'қолмен алынып тасталған', r_unit: 'басқа бірлік', r_match_unknown: 'сәйкестігі белгісіз', r_analog: 'аналог', r_vat: 'ҚҚС шарты басқа', r_delivery: 'жеткізу шарты басқа', r_currency: 'басқа валюта', r_expired: 'ұсыныс мерзімі өткен', r_old: 'ескірген', r_duplicate: 'қайталау',
    w_no_purpose: 'Мақсаты көрсетілмеген.', w_no_needed_by: 'Мерзімі көрсетілмеген.', w_no_spec: 'Сипаттамалар жоқ.', w_no_prices: 'Баға бақылаулары жоқ.', w_empty: 'мәні жоқ.', w_unverified: 'міндетті сипаттама тексерілмеген.',
    w_standard: 'стандарт дереккөзсіз және тексеру күнінсіз көрсетілген: тексерілмеген.', w_brand: 'марка немесе модель аталған. Бұл бәсекелестікті шектеуі мүмкін.',
    e_meets: 'сәйкес келеді', e_differs: 'сәйкес келмейді', e_check: 'растау қажет', e_unknown: 'дерек жеткіліксіз', e_unasked: 'қолданылмайды: талап жоқ', e_na: 'қолданылмайды',
    owner: 'иесі', admin: 'әкімші', procurement: 'сатып алушы', member: 'қызметкер', viewer: 'бақылаушы',
  },
};
export const dated = (value: string) => new Date(new Date(value).getTime() + (value.length > 10 ? 5 * 3600_000 : 0)).toISOString().slice(0, 10).split('-').reverse().join('.');
export const plain = (minor: string) => `${BigInt(minor) / 100n},${String(BigInt(minor) % 100n).padStart(2, '0')}`;
export const money = (minor: string) => plain(minor).replace(/\B(?=(\d{3})+(?!\d)(?=,|\d*,))/g, ' ') + ' ₸';
export const number = (qty: string) => qty.replace('.', ',');

/** A cell that a spreadsheet could take for a formula gets an apostrophe. */
const cell = (value: string) => {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const pointWord = (word: Record<string, string>, state: PointState) => word[`e_${state}`];
function equivalentRows(x: ResearchDocument, language: DocumentLanguage): string[][] {
  const { equivalents } = x.body, states = x.result.equivalents, text = texts[language], word = words[language];
  if (!equivalents || !states) return [];
  return [[], [text.equivalents.slice(5)], [text.equivalentsNote], [text.asked, text.needed, text.weight, ...equivalents.map((e) => e.name)],
    ...x.body.spec.lines.map((line, i) => [line.name, line.value ? `${line.value}${line.unit ? ` ${line.unit}` : ''}` : text.none, line.must ? text.must : text.wish,
      ...equivalents.map((e, n) => { const value = e.answers.find((a) => a.line === i + 1)?.value; return `${pointWord(word, states[n][i])}${value ? `: ${value}` : ''}`; })]),
    [text.source, '', '', ...equivalents.map((e) => (e.source && e.checkedOn ? `${e.source}, ${dated(e.checkedOn)}` : [e.source, text.noSource].filter(Boolean).join('. ')))]];
}

export function pricesCsv(x: ResearchDocument, language: DocumentLanguage): Buffer {
  const text = texts[language], word = words[language];
  const unit = (code: string) => x.units[code]?.[language] ?? code;
  const rows: string[][] = [
    [`${text.title}: ${x.title}`], [`${text.version} ${x.no}, ${word[x.status]}. ${text.draft}${x.trial ? `. ${text.trial}` : ''}`],
    [`${text.basis}: ${text.head[7]} ${word[x.body.basis.vat]}, ${text.head[8]} ${word[`delivery_${x.body.basis.delivery}`]}, ${text.age} ${x.body.basis.maxAgeDays}. ${text.asOf} ${dated(x.result.asOf)}`], [], text.head,
    ...x.body.prices.map((p, i) => {
      const row = x.result.rows[i];
      return [String(i + 1), word[p.kind], p.source, dated(p.date), plain(p.priceMinor), number(p.qty), unit(p.unit), word[p.vat], p.delivery === 'unknown' ? word.unknown : word[`delivery_${p.delivery}`], word[p.match],
        plain(row.unitMinor), row.used ? text.yes : text.no, row.reason ? word[`r_${row.reason}`] + (p.skip ? `: ${p.skip}` : '') : row.outlier ? text.outlier : '', p.note ?? '',
        p.currency ?? 'KZT', p.region ?? '', p.validUntil ? dated(p.validUntil) : '', p.checked ? text.yes : text.no, p.doc?.name ?? ''];
    }), [],
    [text.head[1], text.count, text.min, text.median, text.max, text.budget, text.mean],
    ...x.result.ranges.map((r) => [word[r.kind], String(r.count), plain(r.minMinor), r.medianMinor === null ? '-' : plain(r.medianMinor), plain(r.maxMinor), r.budget.medianMinor === null ? '-' : plain(r.budget.medianMinor), r.meanMinor ? plain(r.meanMinor) : '-']),
    ...equivalentRows(x, language),
  ];
  return Buffer.from('\ufeff' + rows.map((row) => row.map(cell).join(';')).join('\r\n') + '\r\n', 'utf8');
}
