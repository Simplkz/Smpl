// Catalogue of what buyers can request: every kind of non-food goods for business (TAP-022) and services
// that suppliers provide to businesses (TAP-025). Not listed: food and drinks, catering, medicines, medical devices
// and medical services, animal feed, financial and insurance services, and goods whose trade is banned or licensed
// (weapons, ammunition, explosives, tobacco). A request belongs to one category (an item code here); its section is
// the group the category sits in. Kazakh names are a draft for a native speaker to review (GATE 0).
import type { Text } from './data.ts';

export interface CatalogItem { code: string; name: Text }
export type CatalogKind = 'goods' | 'services';
export interface CatalogSection { code: string; kind: CatalogKind; icon: string; name: Text; items: CatalogItem[] }

const i = (code: string, ru: string, kk: string, en: string): CatalogItem => ({ code, name: { ru, kk, en } });
const s = (code: string, icon: string, ru: string, kk: string, en: string, items: CatalogItem[]): CatalogSection =>
  ({ code, kind: 'goods', icon, name: { ru, kk, en }, items });
const sv = (code: string, icon: string, ru: string, kk: string, en: string, items: CatalogItem[]): CatalogSection =>
  ({ code, kind: 'services', icon, name: { ru, kk, en }, items });

export const catalog: CatalogSection[] = [
  s('building', 'home', 'Стройматериалы', 'Құрылыс материалдары', 'Building materials', [
    i('cement', 'Цемент и сухие смеси', 'Цемент және құрғақ қоспалар', 'Cement and dry mixes'),
    i('bricks', 'Кирпич, блоки, ЖБИ', 'Кірпіш, блоктар, темірбетон бұйымдары', 'Bricks, blocks and precast concrete'),
    i('aggregates', 'Песок, щебень, ПГС', 'Құм, қиыршық тас, құм-қиыршық қоспасы', 'Sand, crushed stone and gravel'),
    i('lumber', 'Пиломатериалы', 'Ағаш материалдары', 'Lumber'),
    i('sheets', 'Листовые материалы: ГКЛ, ОСБ, фанера', 'Табақ материалдар: гипсокартон, OSB, фанера', 'Sheet materials: drywall, OSB, plywood'),
    i('roofing', 'Кровля и фасад', 'Шатыр және қасбет', 'Roofing and facades'),
    i('insulation', 'Тепло-, звуко- и гидроизоляция', 'Жылу, дыбыс және гидрооқшаулау', 'Thermal, sound and waterproof insulation'),
    i('doors', 'Окна, двери, ворота', 'Терезелер, есіктер, қақпалар', 'Windows, doors and gates'),
    i('flooring', 'Плитка и напольные покрытия', 'Плитка және еден жабындары', 'Tiles and flooring'),
  ]),
  s('metal', 'layers', 'Металлопрокат', 'Металл прокаты', 'Rolled metal', [
    i('rebar', 'Арматура', 'Арматура', 'Rebar'),
    i('steel_pipes', 'Трубы стальные и профильные', 'Болат және профильді құбырлар', 'Steel and profile pipes'),
    i('sheet_metal', 'Листовой металл', 'Табақ металл', 'Sheet metal'),
    i('steel_sections', 'Уголок, швеллер, балка', 'Бұрыштама, швеллер, арқалық', 'Angles, channels and beams'),
    i('mesh', 'Сетка и проволока', 'Тор және сым', 'Mesh and wire'),
    i('nonferrous', 'Цветной металл и нержавейка', 'Түсті металл және тот баспайтын болат', 'Non-ferrous metal and stainless steel'),
  ]),
  s('electrical', 'bolt', 'Электротехника и освещение', 'Электротехника және жарықтандыру', 'Electrical and lighting', [
    i('cables', 'Кабель и провод', 'Кабель және сым', 'Cables and wires'),
    i('breakers', 'Автоматы и электрощиты', 'Автоматты ажыратқыштар мен электр қалқандары', 'Circuit breakers and distribution boards'),
    i('sockets', 'Розетки и выключатели', 'Розеткалар мен ажыратқыштар', 'Sockets and switches'),
    i('lighting', 'Светильники и лампы', 'Шамдар мен лампалар', 'Light fittings and lamps'),
    i('wiring', 'Электромонтажные изделия', 'Электр монтаждау бұйымдары', 'Wiring accessories'),
    i('power', 'Генераторы, стабилизаторы, ИБП', 'Генераторлар, тұрақтандырғыштар, үздіксіз қоректендіру көздері', 'Generators, stabilisers and UPS'),
    i('meters', 'Приборы учёта электроэнергии', 'Электр энергиясын есептеу құралдары', 'Electricity meters'),
    i('transformers', 'Трансформаторы и высоковольтное оборудование', 'Трансформаторлар және жоғары вольтты жабдық', 'Transformers and high-voltage equipment'),
    i('solar', 'Солнечные панели и инверторы', 'Күн панельдері мен инверторлар', 'Solar panels and inverters'),
  ]),
  s('plumbing', 'drop', 'Сантехника, отопление, вентиляция', 'Сантехника, жылыту, желдету', 'Plumbing, heating and ventilation', [
    i('pipes_fittings', 'Трубы и фитинги', 'Құбырлар мен фитингтер', 'Pipes and fittings'),
    i('valves', 'Запорная арматура', 'Бекіту арматурасы', 'Valves'),
    i('sanitary', 'Сантехприборы', 'Санитарлық-техникалық құралдар', 'Sanitary ware'),
    i('heating', 'Котлы и радиаторы', 'Қазандықтар мен радиаторлар', 'Boilers and radiators'),
    i('pumps', 'Насосы', 'Сорғылар', 'Pumps'),
    i('hvac', 'Вентиляция и кондиционирование', 'Желдету және ауа баптау', 'Ventilation and air conditioning'),
    i('water_treatment', 'Водоподготовка и фильтры', 'Су дайындау және сүзгілер', 'Water treatment and filters'),
  ]),
  s('fasteners', 'bolt2', 'Крепёж и метизы', 'Бекіткіштер мен метиздер', 'Fasteners and hardware', [
    i('screws', 'Саморезы и шурупы', 'Өздігінен бұралатын шегелер мен бұрандалар', 'Self-tapping and wood screws'),
    i('bolts', 'Болты, гайки, шайбы', 'Болттар, сомындар, шайбалар', 'Bolts, nuts and washers'),
    i('anchors', 'Анкеры и дюбели', 'Анкерлер мен дюбельдер', 'Anchors and wall plugs'),
    i('nails', 'Гвозди и скобы', 'Шегелер мен қапсырмалар', 'Nails and staples'),
    i('clamps', 'Хомуты и заклёпки', 'Қамыттар мен тойтармалар', 'Clamps and rivets'),
    i('rigging', 'Такелаж: цепи, тросы, стропы', 'Такелаж: шынжырлар, арқандар, строптар', 'Rigging: chains, ropes and slings'),
  ]),
  s('tools', 'wrench', 'Инструмент', 'Құрал-саймандар', 'Tools', [
    i('power_tools', 'Электроинструмент', 'Электр құралдары', 'Power tools'),
    i('hand_tools', 'Ручной инструмент', 'Қол құралдары', 'Hand tools'),
    i('measuring', 'Измерительный инструмент', 'Өлшеу құралдары', 'Measuring tools'),
    i('tool_accessories', 'Оснастка: диски, свёрла, биты', 'Саймандар: дискілер, бұрғылар, биттер', 'Accessories: discs, drill bits and bits'),
    i('welding', 'Сварочное оборудование и материалы', 'Дәнекерлеу жабдығы мен материалдары', 'Welding equipment and consumables'),
    i('pneumatic', 'Пневмоинструмент и компрессоры', 'Пневматикалық құралдар мен компрессорлар', 'Pneumatic tools and compressors'),
    i('tool_storage', 'Ящики и хранение инструмента', 'Құрал жәшіктері және сақтау', 'Tool boxes and storage'),
  ]),
  s('paint', 'brush', 'Лакокрасочные материалы и стройхимия', 'Лак-бояу материалдары және құрылыс химиясы', 'Paints and construction chemicals', [
    i('paints', 'Краски и эмали', 'Бояулар мен эмальдар', 'Paints and enamels'),
    i('primers', 'Грунтовки и пропитки', 'Грунттар мен сіңдіргіштер', 'Primers and impregnations'),
    i('adhesives', 'Клеи и герметики', 'Желімдер мен герметиктер', 'Adhesives and sealants'),
    i('foam', 'Монтажная пена', 'Монтаждау көбігі', 'Mounting foam'),
    i('solvents', 'Растворители', 'Еріткіштер', 'Solvents'),
    i('protective_coatings', 'Антикоррозийные и огнезащитные составы', 'Коррозияға қарсы және отқа төзімді құрамдар', 'Anti-corrosion and fire-retardant coatings'),
  ]),
  s('machinery', 'cog', 'Промышленное оборудование', 'Өнеркәсіптік жабдық', 'Industrial equipment', [
    i('machine_tools', 'Станки и металлообработка', 'Станоктар және металл өңдеу', 'Machine tools and metalworking'),
    i('woodworking', 'Деревообрабатывающее оборудование', 'Ағаш өңдеу жабдығы', 'Woodworking equipment'),
    i('lifting', 'Подъёмное оборудование: тали, лебёдки, домкраты', 'Көтергіш жабдық: тальдер, шығырлар, домкраттар', 'Lifting equipment: hoists, winches and jacks'),
    i('packing_machines', 'Упаковочное оборудование', 'Орау жабдығы', 'Packaging machinery'),
    i('motors', 'Электродвигатели и редукторы', 'Электр қозғалтқыштары мен редукторлар', 'Electric motors and gearboxes'),
    i('boilers_ind', 'Промышленные котлы и теплообменники', 'Өнеркәсіптік қазандықтар мен жылу алмастырғыштар', 'Industrial boilers and heat exchangers'),
  ]),
  s('components', 'ring', 'Комплектующие для оборудования', 'Жабдыққа арналған құрамдас бөліктер', 'Components for equipment', [
    i('bearings', 'Подшипники', 'Мойынтіректер', 'Bearings'),
    i('belts', 'Приводные ремни и цепи', 'Жетек белдіктері мен шынжырлары', 'Drive belts and chains'),
    i('seals', 'РТИ и уплотнения', 'Резеңке-техникалық бұйымдар мен тығыздағыштар', 'Rubber goods and seals'),
    i('hydraulics', 'Гидравлика: шланги, цилиндры, насосы', 'Гидравлика: шлангілер, цилиндрлер, сорғылар', 'Hydraulics: hoses, cylinders and pumps'),
    i('pneumatics', 'Пневматика: фитинги, клапаны', 'Пневматика: фитингтер, клапандар', 'Pneumatics: fittings and valves'),
    i('industrial_filters', 'Промышленные фильтры', 'Өнеркәсіптік сүзгілер', 'Industrial filters'),
  ]),
  s('automation', 'gauge', 'КИПиА и автоматика', 'Бақылау-өлшеу аспаптары және автоматика', 'Instrumentation and automation', [
    i('sensors', 'Датчики и преобразователи', 'Датчиктер мен түрлендіргіштер', 'Sensors and transmitters'),
    i('gauges', 'Манометры, термометры, расходомеры', 'Манометрлер, термометрлер, шығын өлшегіштер', 'Pressure gauges, thermometers and flow meters'),
    i('controllers', 'Контроллеры и панели оператора', 'Контроллерлер мен оператор панельдері', 'Controllers and operator panels'),
    i('drives', 'Частотные преобразователи и пускатели', 'Жиілік түрлендіргіштері мен іске қосқыштар', 'Variable-frequency drives and starters'),
    i('lab', 'Лабораторное оборудование', 'Зертханалық жабдық', 'Laboratory equipment'),
  ]),
  s('oilgas', 'flame', 'Нефтегазовое оборудование', 'Мұнай-газ жабдығы', 'Oil and gas equipment', [
    i('tubing', 'Насосно-компрессорные и обсадные трубы', 'Сорғы-компрессорлық және шегендеу құбырлары', 'Tubing and casing'),
    i('hp_valves', 'Арматура высокого давления', 'Жоғары қысымды арматура', 'High-pressure valves'),
    i('drilling', 'Буровой инструмент и запчасти', 'Бұрғылау құралдары мен қосалқы бөлшектер', 'Drilling tools and spare parts'),
    i('pumping_units', 'Насосные установки и запчасти', 'Сорғы қондырғылары және қосалқы бөлшектер', 'Pumping units and spare parts'),
    i('tanks', 'Резервуары и ёмкости', 'Резервуарлар мен ыдыстар', 'Tanks and vessels'),
  ]),
  s('auto', 'truck', 'Автозапчасти и спецтехника', 'Автобөлшектер және арнайы техника', 'Vehicle parts and machinery', [
    i('car_parts', 'Запчасти для легковых автомобилей', 'Жеңіл көліктерге арналған бөлшектер', 'Car parts'),
    i('truck_parts', 'Запчасти для грузовиков и спецтехники', 'Жүк көліктері мен арнайы техникаға арналған бөлшектер', 'Truck and heavy machinery parts'),
    i('tyres', 'Шины и диски', 'Шиналар мен дискілер', 'Tyres and wheels'),
    i('batteries', 'Аккумуляторы', 'Аккумуляторлар', 'Batteries'),
    i('car_care', 'Автоаксессуары и автохимия', 'Автоаксессуарлар мен автохимия', 'Car accessories and car care'),
    i('vehicles', 'Спецтехника, прицепы, навесное оборудование', 'Арнайы техника, тіркемелер, аспалы жабдық', 'Machinery, trailers and attachments'),
  ]),
  s('fuel', 'fuel', 'Топливо и смазочные материалы', 'Отын және жағар-май материалдары', 'Fuel and lubricants', [
    i('diesel', 'Дизельное топливо', 'Дизель отыны', 'Diesel fuel'),
    i('petrol', 'Бензин', 'Бензин', 'Petrol'),
    i('lpg', 'Газ в баллонах', 'Баллондағы газ', 'Bottled gas'),
    i('oils', 'Моторные и индустриальные масла', 'Мотор және индустриялық майлар', 'Motor and industrial oils'),
    i('greases', 'Смазки и технические жидкости', 'Жағар майлар мен техникалық сұйықтықтар', 'Greases and technical fluids'),
  ]),
  s('safety', 'shield', 'Спецодежда и СИЗ', 'Арнайы киім және жеке қорғаныс құралдары', 'Workwear and PPE', [
    i('workwear', 'Спецодежда', 'Арнайы киім', 'Workwear'),
    i('safety_footwear', 'Спецобувь', 'Арнайы аяқ киім', 'Safety footwear'),
    i('gloves', 'Перчатки и рукавицы', 'Қолғаптар мен биялайлар', 'Gloves and mittens'),
    i('head_eye', 'Каски, очки, защита слуха', 'Дулығалар, көзілдіріктер, есту мүшелерін қорғау', 'Helmets, goggles and hearing protection'),
    i('respiratory', 'Защита органов дыхания', 'Тыныс алу мүшелерін қорғау', 'Respiratory protection'),
    i('fall_protection', 'Страховочные системы', 'Сақтандыру жүйелері', 'Fall protection'),
    i('safety_signs', 'Знаки безопасности и ограждения', 'Қауіпсіздік белгілері мен қоршаулар', 'Safety signs and barriers'),
    i('fire_equipment', 'Огнетушители и пожарный инвентарь', 'Өрт сөндіргіштер мен өрт сөндіру құралдары', 'Fire extinguishers and fire equipment'),
  ]),
  s('security', 'lock', 'Системы безопасности', 'Қауіпсіздік жүйелері', 'Security systems', [
    i('cctv', 'Видеонаблюдение', 'Бейнебақылау', 'Video surveillance'),
    i('access_control', 'Контроль доступа и турникеты', 'Кіруді бақылау және турникеттер', 'Access control and turnstiles'),
    i('intruder_alarm', 'Охранная сигнализация', 'Күзет дабылы', 'Intruder alarms'),
    i('fire_alarm', 'Пожарная сигнализация', 'Өрт дабылы', 'Fire alarms'),
    i('intercom', 'Домофоны и переговорные устройства', 'Домофондар мен сөйлесу құрылғылары', 'Intercoms'),
  ]),
  s('it', 'monitor', 'Компьютеры, оргтехника, связь', 'Компьютерлер, кеңсе техникасы, байланыс', 'Computers, office equipment and telecoms', [
    i('computers', 'Компьютеры и ноутбуки', 'Компьютерлер мен ноутбуктер', 'Computers and laptops'),
    i('displays', 'Мониторы и проекторы', 'Мониторлар мен проекторлар', 'Monitors and projectors'),
    i('printers', 'Принтеры и МФУ', 'Принтерлер мен көпфункциялы құрылғылар', 'Printers and multifunction devices'),
    i('network', 'Сетевое оборудование', 'Желілік жабдық', 'Network equipment'),
    i('peripherals', 'Комплектующие и периферия', 'Құрамдас бөліктер мен перифериялық құрылғылар', 'Components and peripherals'),
    i('servers', 'Серверы и системы хранения данных', 'Серверлер мен деректерді сақтау жүйелері', 'Servers and data storage'),
    i('phones', 'Телефоны и рации', 'Телефондар мен рациялар', 'Phones and two-way radios'),
    i('pos', 'Кассовое оборудование и сканеры', 'Кассалық жабдық және сканерлер', 'POS terminals and scanners'),
  ]),
  s('office', 'file', 'Канцтовары и бумага', 'Кеңсе тауарлары және қағаз', 'Stationery and paper', [
    i('paper', 'Офисная бумага', 'Кеңсе қағазы', 'Office paper'),
    i('stationery', 'Канцелярские принадлежности', 'Кеңсе керек-жарақтары', 'Stationery'),
    i('cartridges', 'Картриджи и тонеры', 'Картридждер мен тонерлер', 'Cartridges and toner'),
    i('archive', 'Папки и архивное хранение', 'Папкалар және мұрағаттық сақтау', 'Folders and archive storage'),
    i('forms', 'Бланки и журналы', 'Бланкілер мен журналдар', 'Forms and logbooks'),
  ]),
  s('furniture', 'chair', 'Мебель', 'Жиһаз', 'Furniture', [
    i('office_furniture', 'Офисная мебель', 'Кеңсе жиһазы', 'Office furniture'),
    i('chairs', 'Кресла и стулья', 'Креслолар мен орындықтар', 'Chairs'),
    i('metal_furniture', 'Металлические шкафы и сейфы', 'Металл шкафтар мен сейфтер', 'Metal cabinets and safes'),
    i('industrial_furniture', 'Верстаки и производственная мебель', 'Верстактар мен өндірістік жиһаз', 'Workbenches and industrial furniture'),
    i('hospitality_furniture', 'Мебель для гостиниц и общепита', 'Қонақүйлер мен қоғамдық тамақтану орындарына арналған жиһаз', 'Hotel and catering furniture'),
    i('school_furniture', 'Мебель для школ и детских садов', 'Мектептер мен балабақшаларға арналған жиһаз', 'School and kindergarten furniture'),
  ]),
  s('warehouse', 'box', 'Склад, тара и упаковка', 'Қойма, ыдыс және орама', 'Warehousing, containers and packaging', [
    i('racks', 'Стеллажи', 'Сөрелер', 'Shelving and racking'),
    i('handling', 'Тележки и штабелёры', 'Арбалар мен штабелерлер', 'Trolleys and stackers'),
    i('pallets', 'Поддоны', 'Поддондар', 'Pallets'),
    i('packaging', 'Упаковка: плёнка, скотч, коробки', 'Орама: үлдір, скотч, қораптар', 'Packaging: film, tape and boxes'),
    i('containers', 'Тара и контейнеры', 'Ыдыстар мен контейнерлер', 'Containers and bins'),
    i('labels', 'Этикетки и маркировка', 'Затбелгілер мен таңбалау', 'Labels and marking'),
  ]),
  s('cleaning', 'sparkle', 'Хозтовары и клининг', 'Шаруашылық тауарлары және тазалау', 'Household and cleaning supplies', [
    i('detergents', 'Моющие и чистящие средства', 'Жуғыш және тазалағыш құралдар', 'Detergents and cleaners'),
    i('cleaning_tools', 'Уборочный инвентарь', 'Жинау құралдары', 'Cleaning tools'),
    i('paper_hygiene', 'Бумажная гигиена', 'Қағаз гигиена бұйымдары', 'Paper hygiene products'),
    i('bin_bags', 'Мешки для мусора', 'Қоқыс қаптары', 'Bin bags'),
    i('cleaning_machines', 'Уборочная техника', 'Жинау техникасы', 'Cleaning machines'),
    i('disinfectants', 'Дезинфицирующие средства', 'Дезинфекциялық құралдар', 'Disinfectants'),
    i('personal_care', 'Мыло и средства гигиены', 'Сабын және гигиена құралдары', 'Soap and hygiene products'),
  ]),
  s('appliances', 'plug', 'Бытовая техника и электроника', 'Тұрмыстық техника және электроника', 'Appliances and electronics', [
    i('large_appliances', 'Крупная бытовая техника', 'Ірі тұрмыстық техника', 'Large appliances'),
    i('small_appliances', 'Мелкая бытовая техника', 'Ұсақ тұрмыстық техника', 'Small appliances'),
    i('coolers', 'Кулеры и кофемашины', 'Кулерлер мен кофе машиналары', 'Water coolers and coffee machines'),
    i('tv_audio', 'Телевизоры и аудиотехника', 'Теледидарлар мен аудиотехника', 'TVs and audio'),
    i('heaters', 'Обогреватели и бытовые кондиционеры', 'Жылытқыштар мен тұрмыстық кондиционерлер', 'Heaters and room air conditioners'),
  ]),
  s('horeca', 'tag', 'Торговое оборудование и общепит', 'Сауда жабдығы және қоғамдық тамақтану', 'Retail and catering equipment', [
    i('shop_equipment', 'Торговые стеллажи и витрины', 'Сауда сөрелері мен витриналар', 'Shop shelving and display cases'),
    i('refrigeration', 'Холодильное оборудование', 'Тоңазытқыш жабдығы', 'Refrigeration equipment'),
    i('kitchen_equipment', 'Тепловое кухонное оборудование', 'Ас үйдің жылу жабдығы', 'Commercial cooking equipment'),
    i('tableware', 'Посуда и кухонный инвентарь', 'Ыдыс-аяқ және ас үй құралдары', 'Tableware and kitchen utensils'),
    i('disposables', 'Одноразовая посуда', 'Бір рет қолданылатын ыдыс', 'Disposable tableware'),
  ]),
  s('textile', 'shirt', 'Текстиль, одежда и обувь', 'Тоқыма, киім және аяқ киім', 'Textiles, clothing and footwear', [
    i('fabrics', 'Ткани', 'Маталар', 'Fabrics'),
    i('bedding', 'Постельное бельё и полотенца', 'Төсек жабдықтары мен сүлгілер', 'Bedding and towels'),
    i('uniforms', 'Форменная и корпоративная одежда', 'Формалық және корпоративтік киім', 'Uniforms and corporate clothing'),
    i('clothing', 'Одежда и обувь', 'Киім және аяқ киім', 'Clothing and footwear'),
    i('curtains', 'Шторы и ковры', 'Перделер мен кілемдер', 'Curtains and carpets'),
  ]),
  s('agro', 'leaf', 'Сельское хозяйство и благоустройство', 'Ауыл шаруашылығы және абаттандыру', 'Agriculture and landscaping', [
    i('seeds', 'Семена и саженцы', 'Тұқымдар мен көшеттер', 'Seeds and seedlings'),
    i('fertilisers', 'Удобрения', 'Тыңайтқыштар', 'Fertilisers'),
    i('plant_protection', 'Средства защиты растений', 'Өсімдіктерді қорғау құралдары', 'Plant protection products'),
    i('farm_machinery', 'Сельхозтехника и запчасти', 'Ауыл шаруашылығы техникасы және бөлшектер', 'Farm machinery and parts'),
    i('livestock', 'Оборудование для животноводства', 'Мал шаруашылығына арналған жабдық', 'Livestock equipment'),
    i('irrigation', 'Полив и садовая техника', 'Суару және бау-бақша техникасы', 'Irrigation and garden machinery'),
    i('landscaping', 'Малые архитектурные формы', 'Шағын сәулет нысандары', 'Street furniture and landscaping'),
  ]),
  s('printing', 'printer', 'Полиграфия и реклама', 'Полиграфия және жарнама', 'Printing and advertising', [
    i('print', 'Печатная продукция', 'Баспа өнімдері', 'Printed materials'),
    i('signage', 'Вывески и рекламные конструкции', 'Маңдайшалар мен жарнамалық құрылымдар', 'Signs and advertising structures'),
    i('merch', 'Сувенирная продукция', 'Кәдесый өнімдері', 'Promotional merchandise'),
    i('exhibition', 'Выставочное оборудование', 'Көрме жабдығы', 'Exhibition stands'),
  ]),
  s('chemicals', 'flask', 'Химия и сырьё', 'Химия және шикізат', 'Chemicals and raw materials', [
    i('industrial_chemicals', 'Промышленная химия', 'Өнеркәсіптік химия', 'Industrial chemicals'),
    i('polymers', 'Полимеры и пластики', 'Полимерлер мен пластиктер', 'Polymers and plastics'),
    i('gases', 'Технические газы', 'Техникалық газдар', 'Industrial gases'),
    i('water_chemicals', 'Реагенты для водоочистки', 'Су тазартуға арналған реагенттер', 'Water treatment chemicals'),
    i('rubber', 'Резина и каучук', 'Резеңке және каучук', 'Rubber'),
  ]),
  s('leisure', 'ball', 'Спорт, обучение и досуг', 'Спорт, оқу және демалыс', 'Sport, education and leisure', [
    i('sport', 'Спортивный инвентарь и тренажёры', 'Спорт құралдары мен тренажерлар', 'Sports equipment and gym machines'),
    i('education', 'Учебное оборудование и пособия', 'Оқу жабдығы мен құралдары', 'Educational equipment and materials'),
    i('toys', 'Игрушки и детские товары', 'Ойыншықтар мен балалар тауарлары', "Toys and children's goods"),
    i('outdoor', 'Туристическое снаряжение', 'Туристік жабдықтар', 'Camping and outdoor gear'),
    i('books', 'Книги', 'Кітаптар', 'Books'),
  ]),

  // Services (TAP-025): the buyer orders work, the supplier carries it out. Section codes start with "svc_".
  sv('svc_construction', 'hardhat', 'Строительные и ремонтные работы', 'Құрылыс және жөндеу жұмыстары', 'Construction and repair work', [
    i('svc_general_works', 'Общестроительные работы', 'Жалпы құрылыс жұмыстары', 'General construction work'),
    i('svc_finishing', 'Отделка и ремонт помещений', 'Үй-жайларды әрлеу және жөндеу', 'Interior finishing and refurbishment'),
    i('svc_roof_works', 'Кровельные и фасадные работы', 'Шатыр және қасбет жұмыстары', 'Roofing and facade work'),
    i('svc_concrete', 'Бетонные и монолитные работы', 'Бетон және монолит жұмыстары', 'Concrete and cast-in-place work'),
    i('svc_demolition', 'Демонтаж и земляные работы', 'Бөлшектеу және жер жұмыстары', 'Demolition and earthworks'),
    i('svc_metal_structures', 'Монтаж металлоконструкций', 'Металл құрылымдарын монтаждау', 'Steel structure erection'),
    i('svc_roads', 'Дорожные работы и благоустройство', 'Жол жұмыстары және абаттандыру', 'Road works and site improvement'),
  ]),
  sv('svc_engineering', 'bolt', 'Инженерные системы: монтаж и обслуживание', 'Инженерлік жүйелер: монтаждау және қызмет көрсету', 'Building services: installation and maintenance', [
    i('svc_electrical_install', 'Электромонтажные работы', 'Электр монтаждау жұмыстары', 'Electrical installation'),
    i('svc_plumbing_install', 'Монтаж водопровода и канализации', 'Су құбыры мен кәрізді монтаждау', 'Water supply and drainage installation'),
    i('svc_heating_install', 'Монтаж и обслуживание отопления и котельных', 'Жылыту жүйелері мен қазандықтарды монтаждау және қызмет көрсету', 'Heating and boiler room installation and servicing'),
    i('svc_hvac_service', 'Вентиляция и кондиционеры: монтаж и обслуживание', 'Желдету мен кондиционерлер: монтаждау және қызмет көрсету', 'Ventilation and air conditioning: installation and servicing'),
    i('svc_electrical_lab', 'Электролаборатория: замеры и испытания', 'Электр зертханасы: өлшеулер мен сынақтар', 'Electrical testing laboratory'),
    i('svc_lifts', 'Обслуживание лифтов и подъёмников', 'Лифттер мен көтергіштерге қызмет көрсету', 'Lift and hoist maintenance'),
  ]),
  sv('svc_repair', 'wrench', 'Ремонт и обслуживание оборудования', 'Жабдықты жөндеу және қызмет көрсету', 'Equipment repair and maintenance', [
    i('svc_machine_repair', 'Ремонт промышленного оборудования и станков', 'Өнеркәсіптік жабдық пен станоктарды жөндеу', 'Industrial equipment and machine tool repair'),
    i('svc_vehicle_service', 'Ремонт и ТО автомобилей и спецтехники', 'Автокөлік пен арнайы техниканы жөндеу және техникалық қызмет көрсету', 'Vehicle and heavy machinery repair and servicing'),
    i('svc_motor_rewind', 'Ремонт электродвигателей и насосов', 'Электр қозғалтқыштары мен сорғыларды жөндеу', 'Electric motor and pump repair'),
    i('svc_calibration', 'Поверка и калибровка приборов', 'Аспаптарды тексеру және калибрлеу', 'Instrument verification and calibration'),
    i('svc_office_equipment', 'Ремонт оргтехники и заправка картриджей', 'Кеңсе техникасын жөндеу және картридждерді толтыру', 'Office equipment repair and cartridge refilling'),
    i('svc_appliance_repair', 'Ремонт холодильного и торгового оборудования', 'Тоңазытқыш және сауда жабдығын жөндеу', 'Refrigeration and retail equipment repair'),
  ]),
  sv('svc_manufacturing', 'cog', 'Производство на заказ', 'Тапсырыс бойынша өндіріс', 'Contract manufacturing', [
    i('svc_metalwork', 'Металлообработка: резка, гибка, токарные работы', 'Металл өңдеу: кесу, майыстыру, токарлық жұмыстар', 'Metalworking: cutting, bending, turning'),
    i('svc_welding', 'Сварочные работы', 'Дәнекерлеу жұмыстары', 'Welding'),
    i('svc_coating', 'Порошковая покраска и антикоррозийная обработка', 'Ұнтақты бояу және коррозияға қарсы өңдеу', 'Powder coating and anti-corrosion treatment'),
    i('svc_custom_furniture', 'Мебель и конструкции по чертежам', 'Сызбалар бойынша жиһаз бен құрылымдар', 'Furniture and structures made to drawings'),
    i('svc_sewing', 'Пошив спецодежды и текстиля', 'Арнайы киім мен тоқыма бұйымдарын тігу', 'Sewing of workwear and textiles'),
    i('svc_3d_print', '3D-печать и прототипы', '3D басып шығару және прототиптер', '3D printing and prototypes'),
  ]),
  sv('svc_logistics', 'truck', 'Транспорт и логистика', 'Көлік және логистика', 'Transport and logistics', [
    i('svc_freight', 'Грузоперевозки по городу и области', 'Қала мен облыс бойынша жүк тасымалдау', 'Local and regional freight'),
    i('svc_intercity', 'Междугородние перевозки', 'Қалааралық тасымалдау', 'Intercity freight'),
    i('svc_special_transport', 'Перевозка негабаритных грузов', 'Габаритсіз жүктерді тасымалдау', 'Oversized cargo transport'),
    i('svc_loading', 'Погрузка, разгрузка и такелаж', 'Тиеу, түсіру және такелаж', 'Loading, unloading and rigging'),
    i('svc_storage', 'Ответственное хранение на складе', 'Қоймада жауапты сақтау', 'Third-party warehousing'),
    i('svc_relocation', 'Переезд офиса и производства', 'Кеңсе мен өндірісті көшіру', 'Office and plant relocation'),
  ]),
  sv('svc_rental', 'key', 'Аренда техники и оборудования', 'Техника мен жабдықты жалға алу', 'Machinery and equipment hire', [
    i('svc_rent_machinery', 'Спецтехника с оператором', 'Операторымен арнайы техника', 'Heavy machinery with operator'),
    i('svc_rent_cranes', 'Автокраны и манипуляторы', 'Автокрандар мен манипуляторлар', 'Mobile cranes and crane trucks'),
    i('svc_rent_scaffolding', 'Леса, опалубка, вышки-туры', 'Ағаштар, қалып, жылжымалы мұнаралар', 'Scaffolding, formwork and mobile towers'),
    i('svc_rent_generators', 'Генераторы и компрессоры', 'Генераторлар мен компрессорлар', 'Generators and compressors'),
    i('svc_rent_tools', 'Строительный инструмент', 'Құрылыс құралдары', 'Construction tools'),
    i('svc_rent_containers', 'Бытовки и модульные здания', 'Тұрмыстық вагондар мен модульдік ғимараттар', 'Site cabins and modular buildings'),
  ]),
  sv('svc_facility', 'drop', 'Клининг и обслуживание территорий', 'Клининг және аумаққа қызмет көрсету', 'Cleaning and facility services', [
    i('svc_office_cleaning', 'Уборка офисов и производств', 'Кеңселер мен өндірістерді жинау', 'Office and industrial cleaning'),
    i('svc_post_renovation', 'Уборка после ремонта и мойка фасадов', 'Жөндеуден кейін жинау және қасбеттерді жуу', 'Post-renovation cleaning and facade washing'),
    i('svc_waste', 'Вывоз мусора и отходов', 'Қоқыс пен қалдықтарды шығару', 'Waste removal'),
    i('svc_pest_control', 'Дезинсекция и дератизация', 'Дезинсекция және дератизация', 'Pest control'),
    i('svc_snow', 'Уборка снега и территорий', 'Қар мен аумақты тазалау', 'Snow clearing and grounds upkeep'),
    i('svc_landscaping', 'Озеленение и уход за территорией', 'Көгалдандыру және аумақты күту', 'Landscaping and grounds maintenance'),
  ]),
  sv('svc_security', 'shield', 'Безопасность и охрана труда', 'Қауіпсіздік және еңбекті қорғау', 'Safety and security', [
    i('svc_cctv_install', 'Монтаж видеонаблюдения и СКУД', 'Бейнебақылау мен кіруді бақылау жүйелерін монтаждау', 'CCTV and access control installation'),
    i('svc_fire_systems', 'Монтаж и обслуживание пожарной сигнализации', 'Өрт дабылын монтаждау және қызмет көрсету', 'Fire alarm installation and servicing'),
    i('svc_extinguisher_service', 'Перезарядка огнетушителей', 'Өрт сөндіргіштерді қайта толтыру', 'Fire extinguisher recharging'),
    i('svc_guarding', 'Охрана объектов', 'Нысандарды күзету', 'Site security guarding'),
    i('svc_safety_training', 'Обучение по охране труда и промбезопасности', 'Еңбекті қорғау және өнеркәсіптік қауіпсіздік бойынша оқыту', 'Occupational and industrial safety training'),
    i('svc_workplace_assessment', 'Оценка условий труда и замеры', 'Еңбек жағдайларын бағалау және өлшеулер', 'Workplace assessment and measurements'),
  ]),
  sv('svc_it', 'monitor', 'IT и связь', 'IT және байланыс', 'IT and communications', [
    i('svc_it_support', 'IT-обслуживание компаний', 'Компанияларға IT қызмет көрсету', 'Managed IT support'),
    i('svc_networks', 'Монтаж сетей и СКС', 'Желілер мен құрылымдық кабель жүйелерін монтаждау', 'Network and structured cabling installation'),
    i('svc_software', 'Разработка сайтов и программ', 'Сайттар мен бағдарламаларды әзірлеу', 'Website and software development'),
    i('svc_accounting_software', 'Внедрение и сопровождение учётных систем', 'Есеп жүйелерін енгізу және сүйемелдеу', 'Business software implementation and support'),
    i('svc_telephony', 'Телефония и видеоконференции', 'Телефония және бейнеконференциялар', 'Telephony and video conferencing'),
  ]),
  sv('svc_business', 'briefcase', 'Бизнес-услуги', 'Бизнес-қызметтер', 'Business services', [
    i('svc_accounting', 'Бухгалтерские услуги', 'Бухгалтерлік қызметтер', 'Accounting'),
    i('svc_legal', 'Юридические услуги', 'Заң қызметтері', 'Legal services'),
    i('svc_recruiting', 'Подбор персонала', 'Персоналды іріктеу', 'Recruitment'),
    i('svc_translation', 'Переводы', 'Аудармалар', 'Translation'),
    i('svc_certification', 'Сертификация продукции и услуг', 'Өнімдер мен қызметтерді сертификаттау', 'Product and service certification'),
    i('svc_training', 'Обучение и повышение квалификации', 'Оқыту және біліктілікті арттыру', 'Training and professional development'),
  ]),
  sv('svc_marketing', 'printer', 'Реклама, дизайн и мероприятия', 'Жарнама, дизайн және іс-шаралар', 'Advertising, design and events', [
    i('svc_design', 'Дизайн и брендинг', 'Дизайн және брендинг', 'Design and branding'),
    i('svc_printing', 'Печать и изготовление рекламы', 'Жарнаманы басып шығару және дайындау', 'Printing and sign making'),
    i('svc_outdoor_ads', 'Монтаж наружной рекламы', 'Сыртқы жарнаманы монтаждау', 'Outdoor advertising installation'),
    i('svc_digital', 'Интернет-реклама и SMM', 'Интернет-жарнама және SMM', 'Online advertising and social media'),
    i('svc_photo_video', 'Фото- и видеосъёмка', 'Фото және бейне түсіру', 'Photo and video production'),
    i('svc_events', 'Организация корпоративных мероприятий', 'Корпоративтік іс-шараларды ұйымдастыру', 'Corporate event organisation'),
  ]),
  sv('svc_survey', 'ruler', 'Проектирование и изыскания', 'Жобалау және іздестіру', 'Design and surveys', [
    i('svc_architecture', 'Архитектурное и строительное проектирование', 'Сәулет және құрылыс жобалау', 'Architectural and structural design'),
    i('svc_engineering_design', 'Проектирование инженерных сетей', 'Инженерлік желілерді жобалау', 'Building services design'),
    i('svc_geodesy', 'Геодезия и топосъёмка', 'Геодезия және топографиялық түсірілім', 'Land surveying and topographic surveys'),
    i('svc_geology', 'Инженерно-геологические изыскания', 'Инженерлік-геологиялық іздестірулер', 'Geotechnical investigation'),
    i('svc_inspection', 'Обследование зданий и технический надзор', 'Ғимараттарды тексеру және техникалық қадағалау', 'Building inspection and technical supervision'),
    i('svc_energy_audit', 'Энергоаудит', 'Энергия аудиті', 'Energy audit'),
  ]),
];

const items = new Map(catalog.flatMap((section) => section.items.map((item) => [item.code, { section, item }] as const)));

export const catalogItemCount = items.size;
export const catalogOf = (kind: CatalogKind) => catalog.filter((section) => section.kind === kind);
// Whether a category (or a section) code belongs to services: the request form, the request page and the offer form
// then speak of work and where it is carried out instead of goods, analogs and delivery.
export const isService = (code: string) => (items.get(code)?.section ?? findSectionByCode(code))?.kind === 'services';
function findSectionByCode(code: string) { return catalog.find((section) => section.code === code); }
export const findCatalogItem = (code: string) => items.get(code);
export const findSection = (code: string) => catalog.find((section) => section.code === code);
// The name shown for a request's category: the category itself, or a section name when given a section code.
export const catalogName = (code: string) => items.get(code)?.item.name ?? findSection(code)?.name;
