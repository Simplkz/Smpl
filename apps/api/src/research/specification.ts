import type { SpecLine, Warning } from './range';

// TAP-118: what to ask for in the first sections - names only, the values belong to the buyer - and what in a draft
// specification deserves a second look. Every remark is a question to a person, never a verdict.
export interface Template { ru: string; kk: string; en: string; unit?: string }
const row = (ru: string, kk: string, en: string, unit?: string): Template => ({ ru, kk, en, ...(unit ? { unit } : {}) });
export const templates: Record<string, Template[]> = {
  cables: [row('Тип и назначение кабеля', 'Кабель түрі мен мақсаты', 'Cable type and purpose'), row('Число жил', 'Талсым саны', 'Number of cores'), row('Сечение жилы', 'Талсым қимасы', 'Core cross-section', 'мм²'), row('Материал жилы', 'Талсым материалы', 'Core material'),
    row('Номинальное напряжение', 'Номинал кернеу', 'Rated voltage', 'В'), row('Требования по пожарной безопасности', 'Өрт қауіпсіздігі талаптары', 'Fire safety requirements'), row('Условия прокладки', 'Төсеу шарттары', 'Laying conditions')],
  breakers: [row('Номинальный ток', 'Номинал ток', 'Rated current', 'А'), row('Число полюсов', 'Полюс саны', 'Number of poles'), row('Характеристика срабатывания', 'Іске қосылу сипаттамасы', 'Tripping characteristic'), row('Отключающая способность', 'Ажырату қабілеті', 'Breaking capacity', 'кА'), row('Напряжение', 'Кернеу', 'Voltage', 'В')],
  power_tools: [row('Вид инструмента', 'Құрал түрі', 'Kind of tool'), row('Питание: сеть или аккумулятор', 'Қуаты: желі немесе аккумулятор', 'Power: mains or battery'), row('Мощность', 'Қуаты', 'Power rating', 'Вт'), row('Рабочий диаметр', 'Жұмыс диаметрі', 'Working diameter', 'мм'),
    row('Частота вращения', 'Айналу жиілігі', 'Rotation speed', 'об/мин'), row('Масса', 'Массасы', 'Weight', 'кг'), row('Режим работы', 'Жұмыс режимі', 'Duty')],
  tool_accessories: [row('Вид оснастки', 'Жабдық түрі', 'Kind of accessory'), row('Обрабатываемый материал', 'Өңделетін материал', 'Material to be worked'), row('Диаметр', 'Диаметрі', 'Diameter', 'мм'), row('Рабочая длина', 'Жұмыс ұзындығы', 'Working length', 'мм'), row('Посадка или хвостовик', 'Отырғызу немесе құйрықша', 'Fitting or shank')],
};

const plain = (text: string) => text.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const LOW = /не менее|не ниже|от(?=\s*\d)|кемінде|at least|minimum|≥|>=/i, HIGH = /не более|не выше|до(?=\s*\d)|аспайтын|at most|up to|maximum|≤|<=/i;
const ONLY = /(^|[^\p{L}])(только|исключительно|строго|ровно|тек|қатаң|only|exactly|strictly)(?=$|[^\p{L}])/iu;
const numberIn = (text: string) => { const x = /\d+(?:[.,]\d+)?/.exec(text.replace(/(\d)[\s\u00a0](?=\d{3})/g, '$1')); return x ? Number(x[0].replace(',', '.')) : null; };

export function checkSpecification(lines: SpecLine[], category: string): Warning[] {
  const found: Warning[] = [];
  const names = lines.map((x) => plain(x.name));
  lines.forEach((x, i) => {
    if (!x.value) return;
    if (x.must && ONLY.test(x.value)) found.push({ code: 'narrow', line: i + 1 });
    for (let k = 0; k < i; k += 1) {
      if (names[k] !== names[i] || !lines[k].value) continue;
      const a = lines[k].value, b = x.value, [p, q] = [numberIn(a), numberIn(b)];
      const range = (LOW.test(a) && HIGH.test(b)) || (HIGH.test(a) && LOW.test(b));
      // "At least 5" and "at most 10" live together; "at least 10" and "at most 5" cannot, and neither can two plain values.
      const wrong = range && p !== null && q !== null ? (LOW.test(a) ? p > q : q > p) : plain(a) !== plain(b);
      if (wrong) found.push({ code: 'conflict', line: i + 1, with: k + 1 });
      else if (!range) found.push({ code: 'twice', line: i + 1, with: k + 1 });
    }
  });
  const known = templates[category];
  if (known && lines.length) {
    known.forEach((x, i) => { if (![x.ru, x.kk, x.en].some((y) => names.includes(plain(y)))) found.push({ code: 'missing', at: i + 1, name: { ru: x.ru, kk: x.kk, en: x.en } }); });
  }
  return found;
}
