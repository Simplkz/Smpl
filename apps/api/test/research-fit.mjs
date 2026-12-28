// TAP-147, TAP-148: the technical check and the reading of what was found. Pure functions, no database.
// The 37 results are INVENTED for this test: neither the sellers nor the prices exist.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const load = createRequire(import.meta.url);
const { checkFit } = load('../dist/research/fit.js');
const { askSources, forgetFailures, readHits } = load('../dist/research/search.js');
let passed = 0;
async function check(name, body) { await body(); passed += 1; console.log('PASS ' + name); }

const line = (name, value, unit, must = true) => ({ name, value, ...(unit ? { unit } : {}), must });
const lines = [line('Номинальный ток', '16', 'А'), line('Число полюсов', '1'), line('Характеристика срабатывания', 'C'), line('Отключающая способность', '6', 'кА')];
const asked = { title: 'Автоматический выключатель 1P C16 6 кА', category: 'breakers', unit: 'pcs', lines };
const today = '2026-12-29';
const make = (id, name, extra = {}) => ({ id: String(id), source: 'research', priceClass: 'quote', name, priceMinor: '250000', per: '1', unit: 'pcs', currency: 'KZT', vat: 'included', delivery: 'included', date: '2026-12-01',
  seller: `ТЕСТ Продавец ${id}`, party: `s${id}`, ...extra });
const fitOf = (name, params, other = lines) => checkFit({ ...asked, lines: other }, { name, params, source: 'ТЕСТ' });

await check('TAP-154: a description becomes proposals, each with the words it was read from; nothing is guessed', () => {
  const { readDescription } = load('../dist/research/describe.js');
  const read = (category, text, given = []) => readDescription(category, text, given).map((x) => [x.name.ru, x.value + (x.unit ? ` ${x.unit}` : ''), x.from, x.state]);
  assert.deepEqual(read('breakers', 'Автомат  1Р С16 6кА'), [['Номинальный ток', '16 А', 'С16', 'new'], ['Число полюсов', '1', '1Р', 'new'], ['Характеристика срабатывания', 'C', 'С16', 'new'], ['Отключающая способность', '6 кА', '6кА', 'new']]);
  assert.deepEqual(read('cables', 'Необходимо закупить 600 метров кабеля ВВГнг-LS 3×2,5 с доставкой в Актобе'), [['Число жил', '3', '3×2,5', 'new'], ['Сечение жилы', '2.5 мм²', '3×2,5', 'new']], 'the mark is not turned into a material');
  assert.deepEqual(read('cables', 'Кабель медный'), [['Материал жилы', 'медь', 'медный', 'new']]);
  assert.deepEqual(read('cables', 'Кабель медный или алюминиевый, 3×2,5 или 3×4'), [['Число жил', '3', '3×2,5', 'new']], 'two readings: neither');
  assert.deepEqual(read('cables', 'Кабель\nСечение: 3×2,5 мм²'), [['Число жил', '3', '3×2,5', 'new'], ['Сечение жилы', '2.5 мм²', '3×2,5', 'new']], 'an answer to a question');
  assert.deepEqual(read('paper', 'Бумага А4\nПлотность: 80 г/м²; Белизна = не менее 146 %\nсайт https://example.test\n10:30'), [['Плотность', '80 г/м²', 'Плотность: 80 г/м²', 'new'], ['Белизна', 'не менее 146 %', 'Белизна = не менее 146 %', 'new']]);
  assert.deepEqual(read('breakers', 'Номинал ток: 16 А\nОтключающая способность: 6000 А').map((x) => x[1]), ['16 А', '6000 А'], 'a unit is taken off only when it is the one of the line');
  const lines = [{ name: 'Rated current', value: '16', unit: 'А' }, { name: 'Число полюсов', value: '3' }, { name: 'Отключающая способность', value: '', unit: 'кА' }];
  const found = readDescription('breakers', 'Автомат 1P C16 6кА', lines);
  assert.deepEqual(found.map((x) => [x.state, x.at, x.now]), [['same', 1, '16 А'], ['other', 2, '3'], ['new', undefined, undefined], ['empty', 3, undefined]]);
  assert.deepEqual(read('cables', 'Нужен хороший кабель'), []);
  const long = Date.now();
  readDescription('cables', 'а'.repeat(4000), []); readDescription('cables', '3x'.repeat(2000), []); readDescription('cables', ' :'.repeat(2000), []);
  assert.ok(Date.now() - long < 500, 'a long text does not hang the server');
});

await check('one value in different spellings is one value', () => {
  for (const name of ['Автоматический выключатель 1P C16 6кА', 'Выключатель автоматический 1Р С16 6 kA', 'Автомат однополюсный C16 6 кА', 'Автомат 1-полюсный С 16А 6кА', 'ВА47-29 1P 16А хар. C 6кА']) {
    assert.equal(fitOf(name).fit, 'full', `${name}: ${JSON.stringify(fitOf(name).points)}`);
  }
  assert.equal(fitOf('Автомат', [line('Номинальный ток', '16 A'), line('Число полюсов', '1P'), line('Характеристика срабатывания', 'С'), line('Отключающая способность', '6000', 'А')]).fit, 'full', 'kA and A are one dimension');
});

await check('another kind, another value and an unknown one are never admitted', () => {
  for (const name of ['Автомат 1P B16 6кА', 'Автомат 1P D16 6кА', 'Автомат 2P C16 6кА', 'Автомат 1P C25 6кА', 'Автомат 1P C16 4,5кА', 'АВДТ 1P+N C16 6кА 30мА', 'УЗО 2P 16А 30мА', 'Дифавтомат 1P C16 6кА']) assert.equal(fitOf(name).fit, 'no', name);
  for (const name of ['Автомат C16 6кА', 'Автомат 1P C16', 'Автоматический выключатель', 'Автомат 1P 16А 6кА']) assert.equal(fitOf(name).fit, 'insufficient', name);
  const broken = fitOf('Автомат 1P B16 6кА').points.find((x) => x.state === 'differs');
  assert.deepEqual([broken.name, broken.asked, broken.given], ['Характеристика срабатывания', 'C', 'B'], 'the reason names the point and both values');
});

await check('"6 кА" and a found 10 кА: a person is asked, nothing is decided for them', () => {
  assert.equal(fitOf('Автомат 1P C16 10кА').fit, 'review');
  const with6 = (value) => lines.map((x) => (x.unit === 'кА' ? { ...x, value } : x));
  assert.equal(fitOf('Автомат 1P C16 10кА', undefined, with6('не менее 6')).fit, 'full');
  assert.equal(fitOf('Автомат 1P C16 10кА', undefined, with6('ровно 6')).fit, 'no');
  assert.equal(fitOf('Автомат 1P C16 10кА', undefined, with6('6-10')).fit, 'full');
  assert.equal(fitOf('Автомат 1P C25 6кА', undefined, [line('Номинальный ток', '20 ± 5', 'А')]).fit, 'full', 'a tolerance');
});

await check('different dimensions are not turned into each other, a contradiction is not a match, a wish does not refuse', () => {
  assert.equal(fitOf('Автомат', [line('Номинальный ток', '16', 'В')], [line('Номинальный ток', '16', 'А')]).fit, 'insufficient');
  assert.equal(fitOf('Автомат 1P C25 6кА', [line('Номинальный ток', '16', 'А')], [line('Номинальный ток', '16', 'А')]).fit, 'insufficient', 'the name says 25, the characteristics say 16');
  assert.equal(fitOf('Автомат 1P C16 6кА', undefined, [...lines, line('Напряжение', '230', 'В', false)]).fit, 'partial');
  assert.equal(fitOf('Автомат 1P C16 6кА', undefined, []).fit, 'insufficient', 'nothing mandatory was named');
  assert.equal(checkFit(asked, { name: 'Автомат 1P C16 6кА', source: null }).fit, 'review', 'nobody stands behind it');
  const cable = { title: 'Кабель ВВГнг-LS 3x2,5', category: 'cables', lines: [line('Число жил', '3'), line('Сечение жилы', '2,5', 'мм²')] };
  assert.equal(checkFit(cable, { name: 'Кабель ВВГнг(А)-LS 3х2.5', source: 'ТЕСТ' }).fit, 'full');
  assert.equal(checkFit(cable, { name: 'Кабель ВВГнг-LS 3×1,5', source: 'ТЕСТ' }).fit, 'no');
});

const good = ['Автоматический выключатель 1P C16 6кА', 'Автомат 1Р С16 6 kA', 'Автомат однополюсный C16 6кА', 'Выключатель автоматический 1P C16 6 кА', 'Автомат 1P C16 6кА ТЕСТ-А', 'Автомат 1P C16 6кА ТЕСТ-Б', 'Автомат 1P C16 6кА ТЕСТ-В', 'Автомат 1P C16 6кА ТЕСТ-Г'];
const wrong = ['Автомат 1P B16 6кА', 'Автомат 1P B16 6кА серия 2', 'Автомат 1P D16 6кА', 'Автомат 1P D16 6кА серия 2', 'Автомат 2P C16 6кА', 'Автомат 3P C16 6кА', 'Автомат 4P C16 6кА', 'Автомат 1P C10 6кА', 'Автомат 1P C25 6кА', 'Автомат 1P C16 4,5кА', 'АВДТ 1P+N C16 6кА 30мА', 'АВДТ 2P C16 6кА 30мА', 'Дифавтомат 1P C16 6кА', 'УЗО 2P 16А 30мА'];
const unclear = ['Автомат C16 6кА', 'Автомат 1P C16', 'Автомат 1P 16А 6кА', 'Автоматический выключатель', 'Автомат 1P 6кА', 'Автомат 1P C16 10кА', 'Автомат 1P C16 10кА серия 2'];
const records = [
  ...good.map((name, i) => make(i + 1, name, { priceMinor: String(250000 + i * 1000) })), ...wrong.map((name, i) => make(i + 20, name, { priceMinor: '100000' })), ...unclear.map((name, i) => make(i + 40, name, { priceMinor: '90000' })),
  make(60, good[0], { date: '2025-01-10' }), make(61, good[0], { date: null }), make(62, good[0], { validUntil: '2026-12-10' }), make(63, good[0], { priceClass: 'on_request', priceMinor: null }), make(64, good[0], { priceClass: 'plan' }), make(65, good[0], { vat: 'unknown' }),
  make(66, good[0], { unit: 'pack' }), make(67, good[0], { party: 's1', seller: 'ТЕСТ Продавец 1' }),
];

await check('37 results: nothing with a broken or an unknown mandatory point is among the suitable', () => {
  assert.equal(records.length, 37);
  const { items, counts, asks } = readHits(asked, records, today);
  const by = new Map(items.map((x) => [x.id, x]));
  assert.equal(items.filter((x) => x.admitted).every((x) => x.check.points.every((p) => !p.must || p.state === 'meets')), true);
  for (let i = 0; i < wrong.length; i += 1) assert.equal(by.get(String(i + 20))?.check.fit ?? 'left out', wrong[i].startsWith('УЗО') ? 'left out' : 'no', wrong[i]);
  for (let i = 0; i < unclear.length; i += 1) assert.equal(by.get(String(i + 40)).admitted, false, unclear[i]);
  assert.equal(items.findIndex((x) => !x.admitted) >= good.length, true, 'the cheaper unsuitable ones do not stand above');
  assert.deepEqual([by.get('60').freshness, by.get('61').freshness, by.get('62').freshness], ['old', 'unknown', 'expired']);
  for (const id of ['60', '61', '62', '63', '65', '66']) assert.equal(by.get(id).comparable, false, id);
  assert.deepEqual([by.get('63').unitMinor, by.get('63').priceClass, by.get('64').priceClass], [null, 'on_request', 'plan'], 'a price on request has no figure, a plan is not a quote');
  assert.deepEqual([by.has('67'), by.get('1').repeats], [false, 1], 'the same paper again is one paper');
  assert.deepEqual(counts, { found: 36, different: 35, sellers: good.length + 7, comparable: good.length + 1 });
  assert.deepEqual(asks.map((x) => x.name), ['Отключающая способность']);
  assert.equal(items.some((x) => 'party' in x), false, 'what tells sellers apart stays on the server');
});

await check('a source that fails, hangs or is not connected says so; the others answer; a broken one rests', async () => {
  forgetFailures();
  let knocked = 0, time = 1_000_000;
  const adapters = [
    { code: 'good', outside: false, state: 'works', search: async () => [make(1, good[0])] },
    { code: 'broken', outside: true, state: 'works', search: async () => { knocked += 1; throw new Error('secret address'); } },
    { code: 'slow', outside: true, state: 'works', search: () => new Promise(() => {}) },
    { code: 'keyless', outside: true, state: 'needs_key', search: async () => { throw new Error('must not be called'); } },
  ];
  const first = await askSources(adapters, 30, () => time);
  assert.deepEqual(first.sources.map((x) => [x.code, x.status, x.found]), [['good', 'ok', 1], ['broken', 'failed', 0], ['slow', 'timeout', 0], ['keyless', 'needs_key', 0]]);
  assert.equal(first.records.length, 1);
  assert.equal(JSON.stringify(first.sources).includes('secret'), false);
  await askSources(adapters, 30, () => time); await askSources(adapters, 30, () => time);
  assert.equal((await askSources(adapters, 30, () => time)).sources[1].status, 'paused');
  assert.equal(knocked, 3);
  time += 61_000;
  assert.equal((await askSources(adapters, 30, () => time)).sources[1].status, 'failed');
  forgetFailures();
});
console.log(`${passed} checks passed`);
