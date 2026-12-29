// TAP-180: the second and last place where the server itself asks anything from outside: the monthly table of average prices of producers
// published by the Bureau of National Statistics of Kazakhstan, which allows any use of its figures with the source named. It is asked
// when a new table is due, at most once a day; the question holds nothing of a company. Off unless OFFICIAL_PRICES=on.
// The site is fixed here, a file is taken from this site only, the answer is limited in time and size and is read strictly.
import { readWorkbookSheets } from '../xlsx-reader';

const SITE = 'https://stat.gov.kz';
const LIST = '/ru/industries/economy/prices/spreadsheets/?name=19078';
const MOST = 3_000_000, WAIT = 20_000;
export const PRICE_SOURCE = 'Бюро национальной статистики Агентства по стратегическому планированию и реформам Республики Казахстан';
export const PRICE_PAGE = SITE + LIST;
export const officialPricesOn = () => process.env.OFFICIAL_PRICES === 'on';

export interface StatGoods { name: string; unit: string; /** Average for the country, in tiyn; null when only regions are given. */ country: string | null; regions: Array<[string, string]> }
export interface StatTable { period: string; published: string; next: string; goods: StatGoods[] }

const UNITS: Record<string, string> = { 'тонна (метрическая)': 'tonne', 'метр кубический': 'm3', 'метр квадратный': 'm2', килограмм: 'kg', 'литр (куб. дм.)': 'l', 'километр (тысяча метров)': 'km',
  'тысяча метров кубических': 'm3_1000', 'тысяча киловатт час (мегаватт-час)': 'mwh', гигакалория: 'gcal' };
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const tidy = (cell: unknown) => (cell === null || cell === undefined ? '' : String(cell).replace(/\s+/g, ' ').trim());
const day = (text: string) => { const m = /(\d{1,2})\.(\d{2})\.(\d{4})/.exec(text); return m ? `${m[3]}-${m[2]}-${m[1].padStart(2, '0')}` : null; };

/** The number of the newest file of this series in the list of the Bureau, or null. */
export function newestFile(html: string): string | null {
  for (const [, id, title] of html.matchAll(/<a href="\/api\/iblock\/element\/(\d{1,12})\/file\/ru\/">\s*([^<]{10,300})</g)) if (/^Индексы цен и цены производителей промышленной продукции/.test(tidy(title))) return id;
  return null;
}

/** The sheet of prices, or null when the table is not the one that is known: nothing is guessed. */
export function readTable(sheets: unknown[][][]): StatTable | null {
  const cover = (sheets[0] ?? []).map((row) => row.map(tidy).join(' ')), of = (word: string) => day(cover.find((x) => x.startsWith(word)) ?? '');
  const published = of('Дата опубликования'), next = of('Дата следующего опубликования');
  const rows = sheets.find((x) => x.slice(0, 2).some((row) => row.some((c) => /Цены предприятий-производителей на отдельные виды промышленной продукции/.test(tidy(c)))));
  if (!published || !next || !rows || !rows.slice(0, 4).some((row) => row.some((c) => /в те[ңн]ге за единицу измерения/i.test(tidy(c))))) return null;
  const at = rows.findIndex((row) => /^[НH]аименование продукции$/i.test(tidy(row[0])) && /^Единица измерения$/i.test(tidy(row[1])));
  const month = /^([а-я]+) (\d{4}) ?г/i.exec(tidy(rows[at]?.[2])), number = month ? MONTHS.indexOf(month[1].toLowerCase()) + 1 : 0;
  if (at < 0 || !month || !number) return null;
  const goods: StatGoods[] = [];
  for (const row of rows.slice(at + 1)) {
    const [name, unit, price] = [tidy(row[0]), tidy(row[1]), row[2]];
    if (name && unit) { goods.push({ name, unit: UNITS[unit.toLowerCase()] ?? '', country: null, regions: [] }); continue; }
    const now = goods.at(-1), value = typeof price === 'number' ? price : Number(tidy(price).replace(/\s/g, '').replace(',', '.') || NaN);
    if (!now || !name || !Number.isFinite(value) || value <= 0 || value > 1e11) continue; // "-" and "x": the Bureau gives no figure
    const minor = String(Math.round(value * 100));
    if (name === 'Республика Казахстан') now.country = minor; else now.regions.push([name.replace(/^(г\.|город)\s*/, 'г. '), minor]);
  }
  const fit = goods.filter((x) => x.unit && x.name.length <= 600 && (x.country || x.regions.length));
  return fit.length < 20 ? null : { period: `${month[2]}-${String(number).padStart(2, '0')}-01`, published, next, goods: fit };
}

export async function askPrices(): Promise<StatTable | null> {
  const signal = AbortSignal.timeout(WAIT);
  /** One question to the site; a move to another place is told, never followed by itself. */
  const get = async (path: string): Promise<{ body: Buffer; moved: string | null } | null> => {
    const response = await fetch(new URL(path, SITE), { redirect: 'manual', signal, headers: { 'User-Agent': 'official-statistics-reader' } });
    const moved = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && moved) { await response.body?.cancel(); return { body: Buffer.alloc(0), moved }; }
    if (!response.ok || !response.body) return null;
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body) { size += part.length; if (size > MOST) return null; parts.push(part); }
    return { body: Buffer.concat(parts), moved: null };
  };
  try {
    const list = await get(LIST), id = list && newestFile(list.body.toString('utf8'));
    if (!id) return null;
    let file = await get(`/api/iblock/element/${id}/file/ru/`);
    if (file?.moved) {
      const to = new URL(file.moved, SITE);
      if (to.origin !== SITE || !to.pathname.startsWith('/upload/')) return null;
      file = await get(to.pathname);
    }
    if (!file || file.moved) return null;
    const sheets = await readWorkbookSheets(file.body, { maxExpandedSize: 20_000_000, maxRows: 5000, maxColumns: 60 });
    return readTable(sheets.map((x) => x.data));
  } catch {
    return null; // The Bureau does not answer or its table has changed: the last known one stays, with its own month.
  }
}

// ---------- The group a need belongs to ----------
const stem = (word: string) => { const x = word.replace(/(ами|ями|ов|ев|ах|ях|ом|ем|ой|ей|ый|ий|ая|яя|ое|ее|ые|ие|ого|ых|их|[аеиоуыьйюя])$/u, ''); return x.length > 2 ? x : word; };
const words = (text: string) => text.toLowerCase().replaceAll('ё', 'е').split(/[^а-яa-z]+/).filter((x) => x.length > 2).map(stem);
/** A word of the trade for the word of the Bureau. */
const ALSO: Record<string, string[]> = { цемент: ['портландцемент'], дизтоплив: ['топлив', 'дизельн'], солярк: ['топлив', 'дизельн'], пиломатериал: ['лесоматериал'], доск: ['лесоматериал'], брус: ['лесоматериал'], минват: ['ват', 'минеральн'], утеплител: ['ват'] };
const isKind = (word: string) => /(ый|ий|ой|ая|яя|ое|ее|ые|ие|ого|ых|их)$/u.test(word);
/** Words that name a shape or a kind, not goods: alone they prove nothing ("блок питания" is not a wall block). */
const VAGUE = new Set(['блок', 'бумага', 'камень', 'кислота', 'конструкция', 'коробка', 'лист', 'масло', 'материал', 'пара', 'пар', 'плита', 'плитка', 'порошок', 'продукт', 'полоса', 'раствор', 'смесь', 'сумка', 'услуга', 'часть', 'элемент', 'изделие', 'ящик', 'вода'].map(stem));
const METAL = /бетонн|асбест|керамич|стал|чугун|медн|медь|алюмин|оцинк|профильн|нержав|металлич|вгп/u, PLASTIC = /полимер|пластмасс|полиэтилен|деревянн/u;

/** At most three groups whose own name says what is needed; what a group leaves out ("кроме ...") does not count. Empty is an honest answer. */
export function nearest(title: string, goods: StatGoods[]): StatGoods[] {
  const text = title.toLowerCase().replaceAll('ё', 'е');
  const read = (part: string) => part.split(/[^а-яa-z]+/).filter((x) => x.length > 2), named = read(text), all = named.flatMap((x) => [stem(x), ...(ALSO[stem(x)] ?? [])]);
  // A thing, not only its quality ("силовой" alone names nothing), and not what it is for: a pump for water is not water.
  const things = new Set(read(text.split(/\s(?:для|под|из|с|со|на|от|к)\s/u)[0]).filter((x) => !isKind(x)).flatMap((x) => [stem(x), ...(ALSO[stem(x)] ?? [])]));
  if (!things.size) return [];
  const scored = goods.flatMap((x) => {
    const said = x.name.toLowerCase().replaceAll('ё', 'е').replace(/\((?=[^)]*кроме)[^)]*\)/gu, ' ').replace(/,?\s*(кроме|не содержащ)[^)]*/gu, ' ');
    if (METAL.test(text) && PLASTIC.test(said)) return [];
    const head = new Set(words(said.split(/\(|\sиспользуем|\sиз\s|\sдля\s|\sна\s|\sс\s/u)[0])), rest = new Set(words(said));
    const hit = [...things].filter((y) => head.has(y));
    if (!hit.length || (hit.every((y) => VAGUE.has(y)) && !all.some((y) => !VAGUE.has(y) && rest.has(y)))) return [];
    return [{ x, score: [...new Set(all)].reduce((n, y) => n + (head.has(y) ? 2 : rest.has(y) ? 1 : 0), 0) }];
  });
  const best = Math.max(0, ...scored.map((y) => y.score));
  return scored.filter((y) => y.score === best).slice(0, 3).map((y) => y.x);
}
