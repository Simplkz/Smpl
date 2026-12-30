// TAP-109: a category found by a word, and hints from what the buyer has already written. Pure functions, no page and no network.
// A hint is only offered: the category is always chosen by the person.

// How people call the goods of a category besides its own name: Russian, Kazakh and English. The beginning of a word is enough.
const WORDS = {
  cement: 'цемент бетон раствор штукатурка шпаклевка шпатлевка гипс клей плиточный сылақ plaster putty concrete',
  bricks: 'кирпич блок газоблок пеноблок шлакоблок перемычка плита перекрытия бордюр кірпіш brick block',
  aggregates: 'песок щебень гравий пгс отсев керамзит құм қиыршық sand gravel',
  lumber: 'доска брус рейка вагонка пиломатериал тақтай plank timber wood',
  sheets: 'гипсокартон гкл осб osb фанера дсп двп мдф plywood drywall',
  roofing: 'профнастил профлист металлочерепица шифер ондулин сайдинг водосток фасад шатыр roof siding',
  insulation: 'утеплитель минвата пенопласт пеноплекс пенополистирол рубероид битум мастика гидроизоляция жылытқыш insulation',
  doors: 'дверь окно ворота стеклопакет подоконник терезе есік қақпа door window gate',
  flooring: 'плитка керамогранит ламинат линолеум паркет ковролин плинтус еден tile laminate linoleum',
  rebar: 'арматура rebar', steel_pipes: 'труба профтруба құбыр pipe tube', sheet_metal: 'лист стальной оцинковка болат табақ', steel_sections: 'уголок швеллер балка двутавр полоса angle channel beam',
  mesh: 'сетка рабица проволока катанка тор mesh wire', nonferrous: 'алюминий медь латунь бронза нержавейка нержавеющий aluminium copper brass stainless',
  cables: 'кабель провод ввг ввгнг пвс шввп сип витая utp кәбіл сым cable wire', breakers: 'автомат автоматический узо дифавтомат щит щиток электрощит рубильник контактор breaker switchgear',
  sockets: 'розетка выключатель вилка удлинитель socket outlet', lighting: 'светильник лампа прожектор люстра led светодиодный шам lamp light', wiring: 'гофра кабель-канал лоток клемма наконечник муфта изолента шинопровод стяжка conduit',
  power: 'генератор стабилизатор ибп бесперебойник аккумулятор трансформатор generator ups battery', solar: 'солнечный инвертор күн панелі solar inverter',
  pipes_fittings: 'труба фитинг муфта отвод тройник полипропиленовый пнд канализационный құбыр pipe fitting', valves: 'задвижка кран шаровой вентиль клапан затвор valve', sanitary: 'унитаз раковина смеситель ванна душ мойка писсуар toilet sink faucet',
  heating: 'котел радиатор бойлер водонагреватель коллектор қазандық boiler radiator', pumps: 'насос сорғы pump', hvac: 'вентилятор вентиляция воздуховод кондиционер сплит желдеткіш fan duct conditioner',
  water_treatment: 'водоподготовка осмос умягчитель картридж фильтр воды сүзгі water filter',
  screws: 'саморез шуруп бұранда screw', bolts: 'болт гайка шайба шпилька винт bolt nut washer', anchors: 'анкер дюбель anchor dowel', nails: 'гвоздь скоба шеге nail staple', clamps: 'хомут заклепка clamp rivet',
  power_tools: 'дрель перфоратор болгарка ушм шуруповерт лобзик электропила штроборез бұрғы drill grinder', hand_tools: 'молоток отвертка ключ плоскогубцы ножовка кувалда лопата балға hammer screwdriver wrench', measuring: 'рулетка уровень штангенциркуль нивелир мультиметр дальномер микрометр өлшеуіш multimeter caliper',
  tool_accessories: 'диск отрезной сверло бита бур коронка круг оснастка drill bit blade', pneumatic: 'компрессор гайковерт краскопульт пневмо compressor', tool_storage: 'ящик инструмента органайзер кейс toolbox',
  machine_tools: 'станок токарный фрезерный сварочный сварка электрод чпу білдек lathe welding cnc', woodworking: 'пилорама фуговальный рейсмус деревообрабатывающий', packing_machines: 'упаковочный запайщик фасовочный', motors: 'электродвигатель двигатель редуктор мотор қозғалтқыш motor gearbox',
  bearings: 'подшипник мойынтірек bearing', belts: 'ремень цепь приводной белдік belt chain', seals: 'сальник манжета прокладка паронит уплотнитель seal gasket', hydraulics: 'гидроцилиндр гидронасос рвд гидравлический hydraulic', pneumatics: 'пневмоцилиндр пневмофитинг пневматический', industrial_filters: 'фильтроэлемент сепаратор фильтр маслянный воздушный filter',
  sensors: 'датчик преобразователь манометр термометр расходомер счетчик датчигі sensor gauge meter', controllers: 'контроллер плк панель оператора реле controller plc relay', drives: 'частотник частотный пускатель плавного inverter starter',
  car_parts: 'запчасть колодки амортизатор свеча автозапчасть масло моторное қосалқы spare brake', truck_parts: 'камаз грузовик спецтехника экскаватор погрузчик truck', tyres: 'шина покрышка резина колесо доңғалақ tyre tire wheel',
  workwear: 'спецодежда костюм комбинезон куртка жилет халат сигнальный киім workwear overall vest', safety_footwear: 'ботинки сапоги спецобувь аяқ boots', gloves: 'перчатки рукавицы краги қолғап gloves', head_eye: 'каска очки наушники беруши респиратор маска щиток каскасы helmet goggles respirator', fall_protection: 'страховочный привязь строп пояс карабин harness', safety_signs: 'знак табличка огнетушитель лента ограждение конус белгі sign extinguisher',
  computers: 'компьютер ноутбук моноблок системный планшет laptop computer', displays: 'монитор проектор экран monitor projector', printers: 'принтер мфу сканер плоттер printer scanner', peripherals: 'клавиатура мышь ssd память видеокарта веб-камера роутер коммутатор маршрутизатор keyboard mouse router switch', servers: 'сервер схд nas стойка server',
  paper: 'бумага а4 a4 қағаз paper', stationery: 'ручка карандаш степлер маркер блокнот скотч канцтовар қалам кеңсе pen pencil', cartridges: 'картридж тонер чернила cartridge toner ink', archive: 'папка регистратор скоросшиватель короб архивный folder', forms: 'бланк журнал учета форма',
  office_furniture: 'стол тумба шкаф мебель офисная үстел desk cabinet', chairs: 'кресло стул орындық chair', metal_furniture: 'сейф металлический шкаф locker safe', industrial_furniture: 'верстак workbench', hospitality_furniture: 'кровать матрас диван төсек bed mattress sofa', school_furniture: 'парта доска школьная сынып school',
  racks: 'стеллаж сөре rack shelving', handling: 'тележка рохля штабелер погрузчик арба trolley pallet truck', pallets: 'поддон паллета pallet', packaging: 'пленка стрейч скотч коробка картон пакет пузырчатая қорап film box tape', containers: 'контейнер бочка канистра еврокуб бак container barrel', labels: 'этикетка термоэтикетка штрихкод ценник label barcode',
  cleaning_tools: 'швабра ведро метла тряпка щетка моп mop bucket', paper_hygiene: 'туалетный полотенце бумажное салфетка диспенсер tissue towel', bin_bags: 'мешок мусорный пакет мусора қоқыс garbage', cleaning_machines: 'пылесос поломоечный мойка высокого шаңсорғыш vacuum washer',
  large_appliances: 'холодильник стиральный плита посудомоечный тоңазытқыш кір refrigerator washing', small_appliances: 'чайник микроволновка утюг блендер шәйнек kettle microwave', coolers: 'кулер кофемашина диспенсер воды cooler coffee', tv_audio: 'телевизор колонка микрофон теледидар tv speaker', heaters: 'обогреватель конвектор кондиционер тепловентилятор жылытқыш heater',
  shop_equipment: 'витрина прилавок торговый весы касса showcase', refrigeration: 'холодильный морозильный ларь камера freezer', kitchen_equipment: 'пароконвектомат фритюрница жарочный печь пеш oven fryer', tableware: 'тарелка кастрюля ложка вилка стакан гастроемкость ыдыс plate pot', disposables: 'одноразовый стаканчик контейнер пищевой disposable cup',
  fabrics: 'ткань бязь мата fabric', bedding: 'постельный белье простыня подушка одеяло полотенце көрпе жастық linen pillow blanket', clothing: 'одежда футболка обувь форма рубашка clothes shoes', curtains: 'штора жалюзи ковер перде кілем curtain blind carpet',
  farm_machinery: 'трактор сеялка комбайн плуг tractor', irrigation: 'полив шланг газонокосилка опрыскиватель суару hose mower', landscaping: 'скамейка урна беседка качели орындық bench playground',
  print: 'визитка буклет листовка брошюра каталог календарь brochure flyer', signage: 'вывеска баннер лайтбокс маңдайша banner signboard', merch: 'сувенир кружка брендированный кәдесый souvenir mug', exhibition: 'выставочный ролл-ап стенд booth',
  sport: 'тренажер мяч гантели спортивный коврик доп gym ball', outdoor: 'палатка спальник рюкзак шатыр tent backpack', books: 'книга учебник кітап оқулық book',
  svc_machine_repair: 'ремонт станок оборудование наладка жөндеу repair', svc_vehicle_service: 'ремонт то автомобиль шиномонтаж диагностика көлік жөндеу repair vehicle', svc_motor_rewind: 'перемотка ремонт электродвигатель насос жөндеу repair', svc_office_equipment: 'заправка ремонт картридж принтер оргтехника жөндеу repair refill', svc_appliance_repair: 'ремонт холодильник кондиционер жөндеу repair',
  svc_metalwork: 'металлообработка лазерная резка гибка токарный фрезерный металлоконструкция cutting', svc_custom_furniture: 'мебель заказ чертеж жиһаз custom', svc_sewing: 'пошив шитье тігу sewing', svc_3d_print: '3d прототип печать моделирование',
  svc_loading: 'погрузка разгрузка грузчик такелаж жүк тиеу loading', svc_relocation: 'переезд көшу moving', svc_rent_scaffolding: 'аренда леса опалубка вышка жалға rent scaffolding', svc_rent_generators: 'аренда генератор компрессор жалға rent', svc_rent_tools: 'аренда инструмент перфоратор жалға rent', svc_rent_containers: 'аренда бытовка модульный вагончик жалға rent',
  svc_office_cleaning: 'уборка клининг тазалау cleaning', svc_post_renovation: 'уборка ремонта мойка окон фасада тазалау cleaning', svc_snow: 'снег вывоз уборка қар snow', svc_landscaping: 'озеленение газон посадка деревьев көгалдандыру lawn',
  svc_it_support: 'обслуживание администрирование сеть компьютеров поддержка support', svc_software: 'сайт программа приложение разработка бағдарлама website software', svc_accounting_software: '1с bitrix битрикс erp crm внедрение', svc_translation: 'перевод переводчик аударма translation',
  svc_design: 'дизайн логотип брендинг design logo', svc_printing: 'печать баннер наклейка басып print', svc_photo_video: 'фото видео съемка фотограф photo video', svc_events: 'мероприятие корпоратив тимбилдинг іс-шара event',
};
// Words of names that say nothing about the goods.
const COMMON = new Set('для под при без или его заказ изделия оборудование оборудования техника товары материалы системы прочее және мен үшін арналған and for the with equipment other'.split(' '));

export const words = (text) => String(text ?? '').toLowerCase().replaceAll('ё', 'е').split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 1);
/** The part of a word that stays when its ending changes: кабель, кабеля, кабели. */
const root = (word) => (word.length > 6 ? word.slice(0, -2) : word.length > 4 ? word.slice(0, -1) : word);
const like = (typed, known) => typed === known || (root(known).length > 3 && typed.startsWith(root(known)));

/** categories: the reference of the server. Returns its leaves with the words they are found by. */
export function categoryIndex(categories) {
  const groups = new Map(categories.filter((x) => !x.parentCode).map((x) => [x.code, x]));
  return categories.filter((x) => x.parentCode).map((leaf) => ({ leaf, group: groups.get(leaf.parentCode),
    own: words(Object.values(leaf.name).join(' ')), more: words(WORDS[leaf.code]), above: words(Object.values(groups.get(leaf.parentCode)?.name ?? {}).join(' ')) }));
}
const best = (rows, most) => rows.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, most).map((x) => x.entry);
/** What the person types into the search: every word has to be found, its beginning is enough. */
export function searchCategories(index, text, most = 6) {
  const typed = words(text);
  if (!typed.length) return [];
  const found = (word, known) => known.some((x) => x.startsWith(word) || like(word, x));
  return best(index.map((entry) => {
    let score = 0;
    for (const word of typed) {
      const now = found(word, entry.own) ? 4 : found(word, entry.more) ? 3 : found(word, entry.above) ? 1 : 0;
      if (!now) return { entry, score: 0 };
      score += now;
    }
    return { entry, score };
  }), most);
}
/** Hints from the names of the goods: whole words only, the more of them the higher; the first word names the thing itself. */
export function hintCategories(index, text, most = 3) {
  const typed = [...new Set(words(text))].filter((x) => !COMMON.has(x) && !/^\d+$/.test(x));
  return best(index.map((entry) => {
    const known = [...entry.own, ...entry.more].filter((x) => !COMMON.has(x));
    return { entry, score: typed.reduce((sum, word, i) => sum + (known.some((x) => like(word, x)) ? (i ? 1 : 2) : 0), 0) };
  }), most);
}
export const knownCodes = Object.keys(WORDS);
const plainWords = [...new Set(Object.values(WORDS).flatMap((x) => x.split(' ')))].filter((x) => x.length > 3 && /^[а-я]+$/.test(x));
/** "кабеля" - "кабель": the plain form of a name of goods, if there is exactly that name here; adjectives are left as they are. */
export function baseWord(word) {
  const found = plainWords.filter((x) => word.startsWith(root(x)) && word.length <= x.length + 3).sort((a, b) => root(b).length - root(a).length)[0];
  return found && !/(?:ый|ий|ой|ая|ые|ие|ное|кое|ых|их)$/.test(found) && !/(?:ых|их)$/.test(word) ? found : null;
}

/**
 * TAP-185: what a guest types into the search of open requests: "кабель Актобе". Guests do not see titles, so the words name a section and a city.
 * Returns the codes that were found and the words that were not understood; nothing is guessed silently.
 */
export function placeAndGoods({ categories, cities }, text) {
  let typed = words(text).filter((x) => !COMMON.has(x) && (x.length > 2 || /\d/.test(x)));
  const city = cities.map((x) => [x, words(Object.values(x.name).join(' ')), Object.values(x.name).map(words)])
    .filter(([, , names]) => names.some((name) => name.length && name.every((part) => typed.some((y) => like(y, part))))).sort((a, b) => b[1].length - a[1].length)[0];
  if (city) typed = typed.filter((x) => !city[1].some((part) => like(x, part)));
  const rest = typed.join(' ');
  if (!rest) return { city: city?.[0].code ?? '', category: '', lost: city ? '' : String(text ?? '').trim() };
  const index = categoryIndex(categories), whole = categories.filter((x) => !x.parentCode).find((x) => Object.values(x.name).some((name) => typed.every((y) => words(name).some((z) => z.startsWith(y) || like(y, z)))));
  const leaf = categories.find((x) => x.parentCode && Object.values(x.name).some((name) => name.toLowerCase().includes(rest)));
  const found = leaf ?? whole ?? searchCategories(index, rest, 1)[0]?.leaf ?? hintCategories(index, rest, 1)[0]?.leaf;
  return { city: city?.[0].code ?? '', category: found?.code ?? '', lost: found ? '' : rest };
}
