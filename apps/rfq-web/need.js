// TAP-118: "Необходимо закупить 600 метров кабеля ВВГнг-LS 3×2,5 с доставкой в Актобе" to the fields of a research. Pure functions
// by rules, no page and no network. What the text does not say stays empty: nothing is made up, and the person checks every field.
import { baseWord, hintCategories } from './categories.js';
import { readQty, SIZES, unitLookup } from './paste.js';

const clean = (text) => String(text ?? '').replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const START = /^(?:(?:нам|мне|компании|бізге|we|i|please)\s+)*(?:необходимо|нужно|нужны|нужен|нужна|требуется|требуются|хотим|хочу|надо|планируем|need|want|looking for)?\s*(?:to\s+)?(?:закупить|купить|приобрести|закупка|покупка|заказ|найти|buy|purchase|order)?\s*[:-]?\s*/iu;
const END = /[\s,]*(?:сатып алу\s*)?(?:керек|қажет)\s*\.?$/iu;
const DELIVERY = '(?:[\\s,;.]*(?:с|и|with)?\\s*(?:доставк\\p{L}*|поставк\\p{L}*|жеткіз\\p{L}*|deliver\\p{L}*))?[\\s,]*(?:в|во|до|to|in)?\\s*(?:г\\.|гор\\.|город\\p{L}*)?\\s*';
/** Latin letters people type in place of the signs of the units. */
const SAME = { A: 'А', V: 'В', W: 'Вт', kW: 'кВт', kA: 'кА', mm: 'мм', kg: 'кг', 'мм2': 'мм²', 'mm2': 'мм²', 'mm²': 'мм²', 'кв.мм': 'мм²', 'м3': 'м³', m3: 'м³' };

function findPlace(text, cities) {
  let best = null;
  for (const city of cities) {
    for (const name of new Set(Object.values(city.name))) {
      // Астана - в Астане, Ақтөбе - Ақтөбеге: the ending changes, the beginning stays.
      const stem = name.length > 4 && /[аяыиіь]$/i.test(name) ? name.slice(0, -1) : name;
      const found = new RegExp(`(?<![\\p{L}-])${escape(stem)}\\p{L}{0,3}(?![\\p{L}-])`, 'iu').exec(text);
      if (found && (!best || name.length > best.length)) best = { code: city.code, length: name.length, word: found[0] };
    }
  }
  return best;
}

/**
 * units and cities: the reference of the server; index: categoryIndex(...); templates: what to ask for in a section, by its code.
 * Returns { title, qty, unit, unsureUnit, cityCode, category, points: [{ name, value, unit }], missing: [names of the template] }.
 */
export function parseNeed(source, { units, cities, index, templates }) {
  let text = clean(source).replace(/[.;,\s]+$/, '');
  const out = { title: '', qty: '', unit: '', unsureUnit: false, cityCode: '', category: '', points: [], missing: [] };
  if (!text) return out;
  text = text.replace(END, '').replace(START, '');

  // "Артикул: X; напряжение: 660 В" - named by the person, taken as it is.
  const named = [];
  text = text.replace(/(?:^|[;,.]\s*)([\p{L}][\p{L} ]{2,40}):\s*([^;]{1,120})(?=;|$)/gu, (_, name, value) => { named.push({ name: clean(name), value: clean(value) }); return ''; });

  const place = findPlace(text, cities);
  if (place) {
    out.cityCode = place.code;
    text = clean(text.replace(new RegExp(`${DELIVERY}${escape(place.word)}(?:\\s*(?:қаласына\\s*)?жеткіз\\p{L}*)?`, 'iu'), ' '));
  }

  const unitOf = unitLookup(units);
  let size = null; // "домкрат 10 т": what it is or how much of it - looked at last and never taken as certain
  for (const found of text.matchAll(/(?<![\d.,×xх*\p{L}/-])(\d[\d ]*(?:[.,]\d+)?)\s*(куб\.?\s?м(?!\p{L})|\p{L}+(?:[²2³3](?!\d))?)\.?(?!\p{L})/giu)) {
    const unit = unitOf(found[2]), qty = unit && readQty(found[1], unit.scale ?? 3);
    if (!qty) continue;
    if (SIZES.has(unit.code) && text.slice(0, found.index).trim() && !/[,;:-]\s*$/.test(text.slice(0, found.index))) { size ??= { qty, unit: unit.code }; continue; }
    Object.assign(out, { qty, unit: unit.code });
    text = text.slice(0, found.index) + ' ' + text.slice(found.index + found[0].length);
    break;
  }
  let counted = Boolean(out.qty);
  if (!counted) {
    // "10 перфораторов": a number of things without a unit. Pieces are likely, so the person is asked to look.
    const found = /^(\d[\d ]*)\s+(?=\p{L}{4,})/u.exec(text), qty = found && readQty(found[1]);
    if (qty) { counted = true; Object.assign(out, { qty, unit: units.some((x) => x.code === 'pcs') ? 'pcs' : '', unsureUnit: true }); text = text.slice(found[0].length); }
  }
  if (!counted && size) Object.assign(out, size, { unsureUnit: true, unsureSize: true }); // the words stay in the name: the person decides
  text = clean(text.replace(/\s+([,.;])/g, '$1')).replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '').replace(/^(?:штук\p{L}*|единиц\p{L}*)\s+/iu, '');
  if (counted) text = text.replace(/^\p{L}+/u, (word) => baseWord(word.toLowerCase()) ?? word); // "600 метров кабеля" - кабель
  out.title = (text.charAt(0).toUpperCase() + text.slice(1)).slice(0, 200);
  out.category = hintCategories(index, text, 1)[0]?.leaf.code ?? '';

  const wanted = templates[out.category] ?? [], put = (row, value) => { if (row && !out.points.some((x) => x.name === row.ru)) out.points.push({ name: row.ru, value, ...(row.unit ? { unit: row.unit } : {}) }); };
  const row = (start) => wanted.find((x) => x.ru.startsWith(start));
  if (out.category === 'cables') {
    // The marking of a cable: cores by the cross-section of a core.
    const size = /(?<![\d.,])(\d{1,2})\s*[xх×*]\s*(\d{1,3}(?:[.,]\d+)?)(?![\d])/iu.exec(text);
    if (size) { put(row('Число жил'), size[1]); put(row('Сечение'), size[2].replace('.', ',')); }
  }
  if (out.category === 'breakers') { const poles = /(?<!\d)([1-4])\s*-?\s*(?:полюс\p{L}*|[PР](?!\p{L}))/u.exec(text); if (poles) put(row('Число полюсов'), poles[1]); }
  for (const found of text.matchAll(/(?<![\d.,×xх*\p{L}/-])(\d+(?:[.,]\d+)?)\s*(кв\.мм|\p{L}+[²2³3]?)(?!\p{L})/gu)) {
    const unit = SAME[found[2]] ?? found[2], same = wanted.filter((x) => x.unit === unit);
    if (same.length === 1) put(same[0], found[1].replace('.', ',')); // two places for one unit: which is meant is not for us to say
  }
  for (const x of named) if (!out.points.some((y) => y.name.toLowerCase() === x.name.toLowerCase())) out.points.push(x);
  out.missing = wanted.filter((x) => !out.points.some((y) => [x.ru, x.kk, x.en].some((z) => z.toLowerCase() === y.name.toLowerCase())));
  return out;
}

/** Which lines of an offer look like what is needed: shared words and sizes. Only a proposal of ticks. */
export function likeNeed(title, name) {
  const parts = (text) => new Set(clean(text).toLowerCase().replaceAll('ё', 'е').replace(/(?<=\d)\s*[xх×*]\s*(?=\d)/g, 'x').replace(/,(?=\d)/g, '.').split(/[^\p{L}\p{N}.]+/u).filter((x) => x.length > 1));
  const a = parts(title), b = parts(name);
  return [...a].filter((x) => b.has(x)).length / Math.max(1, Math.min(a.size, b.size));
}

/** A row of a list from Excel: the name, the make and the model together, and the characteristics that stand beside it. */
export function needOfRow(x, { units, index, templates }) {
  const title = [x.name, x.brand, x.model].filter(Boolean).join(' ').slice(0, 200), read = (text) => parseNeed(text, { units, cities: [], index, templates });
  const own = read(title), specs = x.specs ? read(`x; ${x.specs}`).points : [];
  return { ...own, title, qty: x.qty, unit: x.unit, points: [...own.points, ...specs.filter((y) => !own.points.some((z) => z.name === y.name))] };
}
