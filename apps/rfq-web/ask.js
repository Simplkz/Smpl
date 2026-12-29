// TAP-129: short questions about a line of a request, answered with one press. The rules know a few common goods; a question
// is asked only when the line does not say it already. The answer goes into the specification as the buyer's own words, and
// "not needed" leaves the line as it is: nothing is chosen for the person.
import { state } from './app.js';
import { h, t } from './ui.js';
import { LANGS } from './language.js';

const point = (name, have, options) => ({ name, have, options: options.map((x) => (Array.isArray(x) ? x : [x, x, x])) });
const GOODS = [
  { of: /(?<!\p{L})(автомат(ы|а|ов)?(?!\p{L})|автоматическ\p{L}* выключател|автоматты ажыратқыш|circuit breaker)/u, points: [
    point(['Число полюсов', 'Полюс саны', 'Number of poles'], /(?<!\d)[1-4]\s*-?\s*([pрп](?!\p{L})|полюс|pole)/u, ['1P', '2P', '3P', '4P']),
    point(['Номинальный ток', 'Номинал ток', 'Rated current'], /(?<![\p{L}\d])[bcdвсд]\s*-?\s*\d{1,3}(?!\d)|\d\s*[аa](?!\p{L})/u, ['10 А', '16 А', '25 А', '32 А', '63 А']),
    point(['Отключающая способность', 'Ажырату қабілеті', 'Breaking capacity'], /\d\s*[кk][аa](?!\p{L})/u, ['4,5 кА', '6 кА', '10 кА'])] },
  { of: /(?<!\p{L})(кабел(ь|я|и|ей|ю)(?!\p{L}|-?\s*канал)|кабелі?(?!\p{L}|\s*арна)|провода?(?!\p{L})|cables?(?!\p{L}|\s*(duct|trunk)))/u, points: [
    point(['Сечение', 'Қимасы', 'Cross-section'], /\d\s*[xх×*]\s*\d/u, ['3×1,5 мм²', '3×2,5 мм²', '3×4 мм²', '5×6 мм²']),
    point(['Материал жилы', 'Талсым материалы', 'Core material'], /медн|медь|алюм|мыс(?!\p{L})|copper|alumin|(?<!\p{L})(а?ввг|nym|пвс|шввп|сип|пугв|ппг)/u, [['медь', 'мыс', 'copper'], ['алюминий', 'алюминий', 'aluminium']])] },
  { of: /светильник|прожектор|шамдал|luminaire|light fitting/u, points: [
    point(['Свет', 'Жарық', 'Light'], /\d{4}\s*[kк](?!\p{L})|нейтральн|холодн|тепл|бейтарап|суық|жылы|neutral|cool|warm/u, [['нейтральный, 4000 K', 'бейтарап, 4000 K', 'neutral, 4000 K'], ['холодный, 6500 K', 'суық, 6500 K', 'cool, 6500 K'], ['тёплый, 3000 K', 'жылы, 3000 K', 'warm, 3000 K']]),
    point(['Установка', 'Орнату', 'Mounting'], /накладн|встраив|встроен|подвес|үстіне|ішіне|аспалы|surface|recessed|pendant/u, [['накладной', 'үстіне орнатылатын', 'surface'], ['встраиваемый', 'ішіне орнатылатын', 'recessed'], ['подвесной', 'аспалы', 'pendant']])] },
  { of: /перфоратор|шуруповерт|(?<!\p{L})дрел|болгарк|(?<!\p{L})ушм(?!\p{L})|rotary hammer|cordless|(?<!\p{L})drill(?!\p{L}*\s*bit)/u, points: [
    point(['Питание', 'Қуат көзі', 'Power'], /сетев|от сети|аккум|желіден|\d\s*в(?!\p{L})|battery|cordless|mains/u, [['от сети', 'желіден', 'mains'], ['аккумулятор', 'аккумулятор', 'battery']])] },
  { of: /перчат|қолғап|gloves?/u, points: [point(['Размер', 'Өлшемі', 'Size'], /размер|өлшем|size|(?<!\p{L})(xs|s|m|l|xl|xxl)(?!\p{L})/u, ['M', 'L', 'XL'])] },
  { of: /костюм|куртк|комбинезон|жұмыс киімі|workwear|overall/u, points: [
    point(['Сезон', 'Маусым', 'Season'], /зимн|летн|демисез|утепл|қысқы|жазғы|winter|summer/u, [['летний', 'жазғы', 'summer'], ['зимний', 'қысқы', 'winter'], ['демисезонный', 'маусымаралық', 'mid-season']])] },
  { of: /(?<!\p{L})(болт|гайк|шайб|саморез|анкер|винт(?!\p{L}*\s*верт)|шпильк|бұранда|bolts?|nuts?|screws?|anchors?)/u, points: [
    point(['Покрытие', 'Жабыны', 'Coating'], /цинк|нерж|черн|мырыш|тот баспайтын|zinc|galvan|stainless|(?<!\p{L})[аa][24](?!\d)/u, [['оцинкованное', 'мырышталған', 'zinc plated'], ['нержавеющая сталь', 'тот баспайтын болат', 'stainless steel'], ['без покрытия', 'жабынсыз', 'uncoated']])] },
  { of: /(?<!\p{L})(труб(а|ы|у)?(?!\p{L})|құбыр|pipes?(?!\p{L}))/u, points: [
    point(['Материал', 'Материалы', 'Material'], /стал|болат|пнд|пвх|полипроп|медн|чугун|steel|hdpe|pvc|copper/u, [['сталь', 'болат', 'steel'], ['ПНД', 'ПНД', 'HDPE'], ['ПВХ', 'ПВХ', 'PVC'], ['полипропилен', 'полипропилен', 'polypropylene']])] },
];
const plain = (text) => String(text ?? '').toLowerCase().replaceAll('ё', 'е').replace(/[\s\u00a0]+/g, ' ');

/** The first thing the line does not say yet, or null. skipped: Russian names of the questions the person put aside. */
export function nextQuestion(name, details = '', skipped = new Set()) {
  const goods = GOODS.find((x) => x.of.test(plain(name)));
  if (!goods) return null;
  const said = plain(`${name} ${details}`);
  return goods.points.find((x) => !skipped.has(x.name[0]) && !x.have.test(said) && !x.name.some((y) => said.includes(`${plain(y)}:`))) ?? null;
}

/** The question under a line. read(): the name and the other fields; add(text): puts the answer into the specification, false when there is no room. */
export function questionBox({ name, read, add }) {
  const skipped = new Set(), box = h('div', { class: 'ask', role: 'group', hidden: true }), said = h('p', { class: 'hint', role: 'status' });
  const word = (row) => row[LANGS.indexOf(state.lang)] ?? row[0];
  const draw = (focus = false) => {
    const next = nextQuestion(name.value, read(), skipped);
    box.hidden = !next;
    if (!next) { box.replaceChildren(); if (focus) name.focus(); return; }
    box.setAttribute('aria-label', word(next.name));
    const chip = (text, press) => h('button', { type: 'button', class: 'chip', onclick: press }, text);
    box.replaceChildren(h('p', null, `${word(next.name)}?`), h('div', { class: 'chips' },
      next.options.map((x) => chip(word(x), () => { said.textContent = add(`${word(next.name)}: ${word(x)}`) ? `${word(next.name)}: ${word(x)}` : t('mustNoRoom'); skipped.add(next.name[0]); draw(true); })),
      chip(t('askSkip'), () => { said.textContent = ''; skipped.add(next.name[0]); draw(true); })));
    if (focus) box.querySelector('button').focus();
  };
  name.addEventListener('change', () => { said.textContent = ''; skipped.clear(); draw(); });
  draw();
  const node = h('div', null, box, said);
  node.again = () => draw();
  return node;
}
