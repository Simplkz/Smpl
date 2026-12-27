import type { DocumentLanguage } from '../document-language';
import type { Equivalent, PointState } from './equivalents';
import type { countRange, Observation, Origin, SpecLine, Warning } from './range';

// TAP-104: a fixed version of a research as a table and as a readable document. Always marked as a draft: Klick approves nothing.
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
  result: ReturnType<typeof countRange> & { warnings: Warning[]; lines: Origin[]; equivalents?: PointState[][] };
  remarks: Array<{ kind: string; body: string | null; role: string; ownVersion: boolean; at: string }>;
}

const texts = {
  ru: {
    title: 'Исследование рынка', draft: 'ПРОЕКТ. Не официальный документ', trial: 'ДЕМОНСТРАЦИОННЫЕ ДАННЫЕ', version: 'Версия', made: 'Зафиксирована', status: 'Статус', category: 'Раздел', context: 'Режим закупки',
    need: '1. Потребность', purpose: 'Назначение', conditions: 'Условия эксплуатации', qty: 'Количество', neededBy: 'Нужно к', place: 'Место поставки', none: 'не указано',
    spec: '2. Проект технической спецификации', must: 'обязательно', wish: 'желательно', source: 'Источник', checked: 'проверено', delivery: 'Поставка', kit: 'Комплектность', warranty: 'Гарантия', documents: 'Документы соответствия',
    equivalents: '2.1. Сравнение аналогов', asked: 'Характеристика', needed: 'Требование', weight: 'Важность', noSource: 'источник или дата проверки не указаны: не проверено', mustTotal: 'Итого по обязательным',
    equivalentsNote: 'Ответы внёс сотрудник компании, Klick их не проверял. «Не указано» и «не подтверждено» не означают совпадения. Лучший аналог документ не определяет.',
    range: '3. Цены за единицу', count: 'сопоставимых цен', min: 'минимум', median: 'медиана', max: 'максимум', budget: 'На всё количество', few: 'Наблюдений мало: медиана не рассчитывается, показаны только крайние цены.', outliers: 'сильно отличаются от остальных',
    noRange: 'Сопоставимых цен нет.', method: '4. Как посчитано', prices: '5. Все наблюдения', used: 'в расчёте', out: 'не в расчёте', remarks: '6. Замечания и решения', own: 'своя версия',
    methodText: 'Сравниваются только цены в тенге за ту же единицу, на тот же товар, с одинаковыми условиями по НДС и доставке. НДС и доставка не начисляются и не вычитаются. Предложения, договоры, прайсы, собственные закупки и плановые цены считаются отдельно. Повтор не учитывается: тот же вид, источник, дата и цена за единицу. Медиана показывается от 5 цен. Сильно отличающаяся цена (дальше полутора межквартильных размахов) отмечается, но не исключается.',
    basis: 'Основа сравнения', asOf: 'Расчёт на дату', age: 'не старше, дней', warnings: 'Что нужно проверить',
    end: 'Расчётный ориентир на основе данных, внесённых компанией. Не оценка, не гарантия цены и не юридическое, техническое или аудиторское заключение. Применимость к регулируемой закупке определяет уполномоченный специалист.',
    page: 'Страница', head: ['№', 'Вид', 'Источник', 'Дата', 'Цена, тенге', 'За количество', 'Единица', 'НДС', 'Доставка', 'Соответствие', 'Цена за единицу, тенге', 'В расчёте', 'Причина', 'Примечание'], yes: 'да', no: 'нет', outlier: 'сильно отличается',
  },
  kk: {
    title: 'Нарықты зерттеу', draft: 'ЖОБА. Ресми құжат емес', trial: 'КӨРСЕТІЛІМ ДЕРЕКТЕРІ', version: 'Нұсқа', made: 'Бекітілген күні', status: 'Күйі', category: 'Бөлім', context: 'Сатып алу режимі',
    need: '1. Қажеттілік', purpose: 'Мақсаты', conditions: 'Пайдалану шарттары', qty: 'Саны', neededBy: 'Қажет күні', place: 'Жеткізу орны', none: 'көрсетілмеген',
    spec: '2. Техникалық ерекшеліктің жобасы', must: 'міндетті', wish: 'қалаулы', source: 'Дереккөз', checked: 'тексерілді', delivery: 'Жеткізу', kit: 'Жиынтықтылық', warranty: 'Кепілдік', documents: 'Сәйкестік құжаттары',
    equivalents: '2.1. Баламаларды салыстыру', asked: 'Сипаттама', needed: 'Талап', weight: 'Маңыздылығы', noSource: 'дереккөз немесе тексеру күні көрсетілмеген: тексерілмеген', mustTotal: 'Міндеттілері бойынша қорытынды',
    equivalentsNote: 'Жауаптарды компания қызметкері енгізді, Klick тексерген жоқ. «Көрсетілмеген» және «расталмаған» сәйкестікті білдірмейді. Құжат ең жақсы баламаны анықтамайды.',
    range: '3. Бірлік бағасы', count: 'салыстырмалы баға', min: 'ең төменгі', median: 'медиана', max: 'ең жоғары', budget: 'Барлық санға', few: 'Бақылау аз: медиана есептелмейді, тек шеткі бағалар көрсетілген.', outliers: 'қалғандарынан қатты ерекшеленеді',
    noRange: 'Салыстырмалы баға жоқ.', method: '4. Қалай есептелді', prices: '5. Барлық бақылаулар', used: 'есепте бар', out: 'есепте жоқ', remarks: '6. Ескертулер мен шешімдер', own: 'өз нұсқасы',
    methodText: 'Тек теңгедегі, бірдей бірлікке, дәл сол тауарға берілген, ҚҚС пен жеткізу шарттары бірдей бағалар салыстырылады. ҚҚС пен жеткізу қосылмайды және шегерілмейді. Ұсыныстар, шарттар, прайстар, өз сатып алулары және жоспарлы бағалар бөлек есептеледі. Қайталанған баға есепке алынбайды: түрі, дереккөзі, күні және бірлік бағасы бірдей. Медиана 5 бағадан бастап көрсетіледі. Қатты ерекшеленетін баға (бір жарым квартильаралық ауқымнан алыс) белгіленеді, бірақ алынып тасталмайды.',
    basis: 'Салыстыру негізі', asOf: 'Есеп күні', age: 'ең көп күн', warnings: 'Нені тексеру керек',
    end: 'Компания енгізген деректерге негізделген есептік бағдар. Бағалау, баға кепілдігі, заңдық, техникалық немесе аудиторлық қорытынды емес. Реттелетін сатып алуға қолданылуын уәкілетті маман анықтайды.',
    page: 'Бет', head: ['№', 'Түрі', 'Дереккөз', 'Күні', 'Бағасы, теңге', 'Қандай санға', 'Бірлік', 'ҚҚС', 'Жеткізу', 'Сәйкестігі', 'Бірлік бағасы, теңге', 'Есепте', 'Себебі', 'Ескертпе'], yes: 'иә', no: 'жоқ', outlier: 'қатты ерекшеленеді',
  },
} satisfies Record<DocumentLanguage, Record<string, string | string[]>>;
const words: Record<DocumentLanguage, Record<string, string>> = {
  ru: {
    commercial: 'коммерческая закупка', state: 'подготовка государственной закупки', quasi: 'закупка квазигосударственного сектора', subsoil: 'закупка недропользователя или подрядчика', internal: 'внутренний регламент',
    review: 'на проверке', approved: 'утверждена внутри компании', returned: 'возвращена на доработку', comment: 'замечание',
    offer: 'предложение поставщика', contract: 'договор', catalog: 'прайс или каталог', own: 'своя закупка', plan: 'плановая цена',
    included: 'включён', excluded: 'не включён', delivery_included: 'включена', delivery_excluded: 'не включена', unknown: 'неизвестно', same: 'тот же товар', analog: 'аналог',
    need: 'требуется по потребности', system: 'предложено шаблоном', source: 'взято из источника', unverified: 'не проверено',
    r_manual: 'исключено вручную', r_unit: 'другая единица', r_match_unknown: 'соответствие неизвестно', r_analog: 'аналог', r_vat: 'другие условия НДС', r_delivery: 'другие условия доставки', r_old: 'устарело', r_duplicate: 'повтор',
    w_no_purpose: 'Не указано назначение.', w_no_needed_by: 'Не указан срок.', w_no_spec: 'Нет характеристик.', w_no_prices: 'Нет наблюдений цен.', w_empty: 'нет значения.', w_unverified: 'обязательная характеристика не проверена.',
    w_standard: 'указан стандарт без источника и даты проверки: не проверено.', w_brand: 'названа марка или модель. Это может ограничить конкуренцию.',
    e_meets: 'соответствует', e_differs: 'отличается', e_check: 'требует уточнения', e_unknown: 'не указано', e_unconfirmed: 'не подтверждено', e_unasked: 'нет требования',
    owner: 'владелец', admin: 'администратор', procurement: 'закупщик', member: 'сотрудник', viewer: 'наблюдатель',
  },
  kk: {
    commercial: 'коммерциялық сатып алу', state: 'мемлекеттік сатып алуды дайындау', quasi: 'квазимемлекеттік сектордың сатып алуы', subsoil: 'жер қойнауын пайдаланушының немесе мердігердің сатып алуы', internal: 'ішкі регламент',
    review: 'тексеруде', approved: 'компания ішінде бекітілді', returned: 'пысықтауға қайтарылды', comment: 'ескерту',
    offer: 'жеткізуші ұсынысы', contract: 'шарт', catalog: 'прайс немесе каталог', own: 'өз сатып алуы', plan: 'жоспарлы баға',
    included: 'қосылған', excluded: 'қосылмаған', delivery_included: 'қосылған', delivery_excluded: 'қосылмаған', unknown: 'белгісіз', same: 'дәл сол тауар', analog: 'аналог',
    need: 'қажеттілік бойынша керек', system: 'үлгі ұсынған', source: 'дереккөзден алынған', unverified: 'тексерілмеген',
    r_manual: 'қолмен алынып тасталған', r_unit: 'басқа бірлік', r_match_unknown: 'сәйкестігі белгісіз', r_analog: 'аналог', r_vat: 'ҚҚС шарты басқа', r_delivery: 'жеткізу шарты басқа', r_old: 'ескірген', r_duplicate: 'қайталау',
    w_no_purpose: 'Мақсаты көрсетілмеген.', w_no_needed_by: 'Мерзімі көрсетілмеген.', w_no_spec: 'Сипаттамалар жоқ.', w_no_prices: 'Баға бақылаулары жоқ.', w_empty: 'мәні жоқ.', w_unverified: 'міндетті сипаттама тексерілмеген.',
    w_standard: 'стандарт дереккөзсіз және тексеру күнінсіз көрсетілген: тексерілмеген.', w_brand: 'марка немесе модель аталған. Бұл бәсекелестікті шектеуі мүмкін.',
    e_meets: 'сәйкес келеді', e_differs: 'өзгеше', e_check: 'нақтылау қажет', e_unknown: 'көрсетілмеген', e_unconfirmed: 'расталмаған', e_unasked: 'талап жоқ',
    owner: 'иесі', admin: 'әкімші', procurement: 'сатып алушы', member: 'қызметкер', viewer: 'бақылаушы',
  },
};
const dated = (value: string) => new Date(new Date(value).getTime() + (value.length > 10 ? 5 * 3600_000 : 0)).toISOString().slice(0, 10).split('-').reverse().join('.');
const plain = (minor: string) => `${BigInt(minor) / 100n},${String(BigInt(minor) % 100n).padStart(2, '0')}`;
const money = (minor: string) => plain(minor).replace(/\B(?=(\d{3})+(?!\d)(?=,|\d*,))/g, ' ') + ' ₸';
const number = (qty: string) => qty.replace('.', ',');

/** A cell that a spreadsheet could take for a formula gets an apostrophe. */
const cell = (value: string) => {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The words for a point: a mandatory one without an answer is "not confirmed". */
const pointWord = (word: Record<string, string>, state: PointState, must: boolean) => word[`e_${state === 'unknown' && must ? 'unconfirmed' : state}`];
function equivalentRows(x: ResearchDocument, language: DocumentLanguage): string[][] {
  const { equivalents } = x.body, states = x.result.equivalents, text = texts[language], word = words[language];
  if (!equivalents || !states) return [];
  return [[], [text.equivalents.slice(5)], [text.equivalentsNote], [text.asked, text.needed, text.weight, ...equivalents.map((e) => e.name)],
    ...x.body.spec.lines.map((line, i) => [line.name, line.value ? `${line.value}${line.unit ? ` ${line.unit}` : ''}` : text.none, line.must ? text.must : text.wish,
      ...equivalents.map((e, n) => { const value = e.answers.find((a) => a.line === i + 1)?.value; return `${pointWord(word, states[n][i], line.must)}${value ? `: ${value}` : ''}`; })]),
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
        plain(row.unitMinor), row.used ? text.yes : text.no, row.reason ? word[`r_${row.reason}`] + (p.skip ? `: ${p.skip}` : '') : row.outlier ? text.outlier : '', p.note ?? ''];
    }), [],
    [text.head[1], text.count, text.min, text.median, text.max, text.budget],
    ...x.result.ranges.map((r) => [word[r.kind], String(r.count), plain(r.minMinor), r.medianMinor === null ? '-' : plain(r.medianMinor), plain(r.maxMinor), r.budget.medianMinor === null ? '-' : plain(r.budget.medianMinor)]),
    ...equivalentRows(x, language),
  ];
  return Buffer.from('\ufeff' + rows.map((row) => row.map(cell).join(';')).join('\r\n') + '\r\n', 'utf8');
}

export async function renderResearch(x: ResearchDocument, language: DocumentLanguage): Promise<Buffer> {
  const text = texts[language], word = words[language];
  const unit = (code: string) => x.units[code]?.[language] ?? code;
  const { default: PDFDocument } = await import('pdfkit');
  const at = new Date(x.createdAt);
  const doc = new PDFDocument({ size: 'A4', margins: { top: 48, left: 48, right: 48, bottom: 64 }, bufferPages: true, lang: language, info: { Title: `${text.title}: ${x.title}`, Author: 'Klick', CreationDate: at, ModDate: at } });
  const completed = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });
  const regular = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'), bold = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');
  const width = doc.page.width - 96;
  const ink = '#0d0f0e', muted = '#4c5450';
  const heading = (value: string) => {
    if (doc.y > doc.page.height - 150) doc.addPage();
    doc.moveDown(0.9).fillColor(ink).font(bold).fontSize(12.5).text(value, 48, doc.y, { width }).moveDown(0.35);
  };
  const line = (value: string, colour = ink, indent = 0) => doc.fillColor(colour).font(regular).fontSize(9.5).text(value, 48 + indent, doc.y, { width: width - indent, lineGap: 1.5 });
  const pair = (name: string, value?: string) => { doc.fillColor(muted).font(regular).fontSize(9.5).text(`${name}: `, 48, doc.y, { width, continued: true, lineGap: 1.5 }).fillColor(ink).text(value || text.none); };

  doc.fillColor(muted).font(bold).fontSize(9).text(`Klick · ${text.draft}${x.trial ? ` · ${text.trial}` : ''}`, 48, 48, { width });
  doc.moveDown(0.8).fillColor(ink).font(bold).fontSize(19).text(x.title, { width });
  line(`${text.title}. ${text.version} ${x.no}, ${word[x.status]}. ${text.made} ${dated(x.createdAt)}`, muted);
  doc.moveDown(0.5);
  pair(text.category, x.category?.[language]); pair(text.context, word[x.context]);

  const { need, spec, basis, prices } = x.body;
  heading(text.need);
  pair(text.purpose, need.purpose); pair(text.conditions, need.conditions); pair(text.qty, `${number(need.qty)} ${unit(need.unit)}`); pair(text.neededBy, need.neededBy && dated(need.neededBy)); pair(text.place, need.place);

  heading(text.spec);
  if (!spec.lines.length) line(text.none, muted);
  spec.lines.forEach((s, i) => {
    line(`${i + 1}. ${s.name}: ${s.value || text.none}${s.value && s.unit ? ` ${s.unit}` : ''}`);
    line(`${s.must ? text.must : text.wish} · ${word[x.result.lines[i]]}${s.source ? ` · ${text.source}: ${s.source}` : ''}${s.checkedOn ? ` · ${text.checked} ${dated(s.checkedOn)}` : ''}`, muted, 16);
  });
  for (const key of ['delivery', 'kit', 'warranty', 'documents'] as const) if (spec[key]) pair(text[key], spec[key]);
  if (x.result.warnings.length) {
    doc.moveDown(0.5).fillColor(ink).font(bold).fontSize(9.5).text(text.warnings, 48, doc.y, { width });
    for (const w of x.result.warnings) line(`- ${'line' in w ? `${spec.lines[w.line - 1].name}: ` : ''}${word[`w_${w.code}`]}`);
  }

  if (x.body.equivalents && x.result.equivalents) {
    heading(text.equivalents);
    x.body.equivalents.forEach((e, n) => {
      const states = x.result.equivalents![n];
      doc.moveDown(0.3).fillColor(ink).font(bold).fontSize(9.5).text(e.name, 48, doc.y, { width });
      line(e.source && e.checkedOn ? `${text.source}: ${e.source} · ${text.checked} ${dated(e.checkedOn)}` : [e.source && `${text.source}: ${e.source}`, text.noSource].filter(Boolean).join(' · '), muted);
      spec.lines.forEach((s, i) => {
        const value = e.answers.find((a) => a.line === i + 1)?.value;
        line(`${s.name} (${s.must ? text.must : text.wish}): ${pointWord(word, states[i], s.must)}${value ? ` - ${value}` : ''}`, ink, 16);
      });
      const must = states.filter((_, i) => spec.lines[i].must);
      const total = (['meets', 'differs', 'check', 'unknown'] as const).map((state) => [state, must.filter((y) => y === state).length] as const).filter(([, y]) => y);
      if (total.length) line(`${text.mustTotal}: ${total.map(([state, y]) => `${pointWord(word, state, true)} - ${y}`).join(', ')}`, ink, 16);
    });
    line(text.equivalentsNote, muted);
  }

  heading(text.range);
  if (!x.result.ranges.length) line(text.noRange);
  for (const r of x.result.ranges) {
    doc.fillColor(ink).font(bold).fontSize(9.5).text(`${word[r.kind]}: ${r.count} ${text.count}, ${dated(r.from)} - ${dated(r.to)}`, 48, doc.y, { width });
    line(`${text.min} ${money(r.minMinor)}${r.medianMinor === null ? '' : `, ${text.median} ${money(r.medianMinor)}`}, ${text.max} ${money(r.maxMinor)}`);
    line(`${text.budget}: ${money(r.budget.minMinor)} - ${money(r.budget.maxMinor)}${r.budget.medianMinor === null ? '' : `, ${text.median} ${money(r.budget.medianMinor)}`}`);
    if (!r.enough) line(text.few, muted);
    if (r.outliers) line(`${r.outliers} ${text.outliers}`, muted);
    doc.moveDown(0.3);
  }

  heading(text.method);
  line(`${text.basis}: ${text.head[7]} ${word[basis.vat]}, ${text.head[8]} ${word[`delivery_${basis.delivery}`]}, ${text.age} ${basis.maxAgeDays}. ${text.asOf} ${dated(x.result.asOf)}.`);
  line(text.methodText, muted);

  heading(text.prices);
  if (!prices.length) line(text.none, muted);
  prices.forEach((p, i) => {
    const row = x.result.rows[i];
    line(`${i + 1}. ${word[p.kind]}, ${p.source}, ${dated(p.date)}: ${money(p.priceMinor)} / ${number(p.qty)} ${unit(p.unit)} = ${money(row.unitMinor)}`);
    line(`${row.used ? text.used : `${text.out}: ${word[`r_${row.reason}`]}${p.skip ? ` (${p.skip})` : ''}`}${row.outlier ? ` · ${text.outlier}` : ''} · ${text.head[7]}: ${word[p.vat]} · ${text.head[8]}: ${p.delivery === 'unknown' ? word.unknown : word[`delivery_${p.delivery}`]} · ${word[p.match]}${p.note ? ` · ${p.note}` : ''}`, muted, 16);
  });

  if (x.remarks.length) {
    heading(text.remarks);
    for (const r of x.remarks) line(`${dated(r.at)}, ${word[r.role] ?? r.role}: ${word[r.kind]}${r.ownVersion && r.kind === 'approved' ? ` (${text.own})` : ''}${r.body ? `. ${r.body}` : ''}`);
  }
  doc.moveDown(1.2);
  line(text.end, muted);

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i += 1) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // the footer stands in the margin and must not open a new page
    doc.fillColor(muted).font(regular).fontSize(8).text(`${text.draft}${x.trial ? ` · ${text.trial}` : ''} · ${text.version} ${x.no} · ${text.page} ${i + 1} / ${count}`, 48, doc.page.height - 40, { width, lineBreak: false });
  }
  doc.end();
  return completed;
}
