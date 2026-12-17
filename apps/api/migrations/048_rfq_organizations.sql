-- C1 / TAP-027: organizations for the RFQ platform (P0-core).
-- Reference tables (cities, request categories, units), the buyer and supplier roles and the city of a company,
-- the supplier profile and the categories a supplier serves. Old Smpl tables are untouched apart from three new
-- columns on companies. Seed rows of rfq_categories and rfq_units come from the mock-up catalogue
-- (scripts/rfq-reference-sql.mjs); test/rfq-organizations.mjs checks that they still match it.

CREATE TABLE cities (
  code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  name_ru text NOT NULL CHECK (length(name_ru) BETWEEN 1 AND 80),
  name_kk text NOT NULL CHECK (length(name_kk) BETWEEN 1 AND 80),
  name_en text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 80),
  -- Offerme works only in Aktobe Region (TAP-026): other cities may be listed later, but only served ones are accepted.
  served boolean NOT NULL DEFAULT false,
  sort integer NOT NULL DEFAULT 0
);
INSERT INTO cities (code, name_ru, name_kk, name_en, served, sort) VALUES ('aktobe', 'Актобе', 'Ақтөбе', 'Aktobe', true, 1);

-- Sections (parent_code IS NULL) and the categories inside them. A request has one category.
CREATE TABLE rfq_categories (
  code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  parent_code text REFERENCES rfq_categories (code),
  kind text NOT NULL CHECK (kind IN ('goods', 'services')),
  sort integer NOT NULL,
  name_ru text NOT NULL CHECK (length(name_ru) BETWEEN 1 AND 120),
  name_kk text NOT NULL CHECK (length(name_kk) BETWEEN 1 AND 120),
  name_en text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 120),
  active boolean NOT NULL DEFAULT true,
  CHECK (parent_code IS DISTINCT FROM code)
);
CREATE INDEX rfq_categories_parent ON rfq_categories (parent_code, sort);

-- Units of quantity; scale is the number of decimal places a quantity may have.
CREATE TABLE rfq_units (
  code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{0,15}$'),
  scale smallint NOT NULL CHECK (scale BETWEEN 0 AND 3),
  sort integer NOT NULL,
  name_ru text NOT NULL CHECK (length(name_ru) BETWEEN 1 AND 20),
  name_kk text NOT NULL CHECK (length(name_kk) BETWEEN 1 AND 20),
  name_en text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 20)
);

INSERT INTO rfq_categories (code, parent_code, kind, sort, name_ru, name_kk, name_en) VALUES
  ('building', NULL, 'goods', 100, 'Стройматериалы', 'Құрылыс материалдары', 'Building materials'),
  ('cement', 'building', 'goods', 101, 'Цемент и сухие смеси', 'Цемент және құрғақ қоспалар', 'Cement and dry mixes'),
  ('bricks', 'building', 'goods', 102, 'Кирпич, блоки, ЖБИ', 'Кірпіш, блоктар, темірбетон бұйымдары', 'Bricks, blocks and precast concrete'),
  ('aggregates', 'building', 'goods', 103, 'Песок, щебень, ПГС', 'Құм, қиыршық тас, құм-қиыршық қоспасы', 'Sand, crushed stone and gravel'),
  ('lumber', 'building', 'goods', 104, 'Пиломатериалы', 'Ағаш материалдары', 'Lumber'),
  ('sheets', 'building', 'goods', 105, 'Листовые материалы: ГКЛ, ОСБ, фанера', 'Табақ материалдар: гипсокартон, OSB, фанера', 'Sheet materials: drywall, OSB, plywood'),
  ('roofing', 'building', 'goods', 106, 'Кровля и фасад', 'Шатыр және қасбет', 'Roofing and facades'),
  ('insulation', 'building', 'goods', 107, 'Тепло-, звуко- и гидроизоляция', 'Жылу, дыбыс және гидрооқшаулау', 'Thermal, sound and waterproof insulation'),
  ('doors', 'building', 'goods', 108, 'Окна, двери, ворота', 'Терезелер, есіктер, қақпалар', 'Windows, doors and gates'),
  ('flooring', 'building', 'goods', 109, 'Плитка и напольные покрытия', 'Плитка және еден жабындары', 'Tiles and flooring'),
  ('metal', NULL, 'goods', 200, 'Металлопрокат', 'Металл прокаты', 'Rolled metal'),
  ('rebar', 'metal', 'goods', 201, 'Арматура', 'Арматура', 'Rebar'),
  ('steel_pipes', 'metal', 'goods', 202, 'Трубы стальные и профильные', 'Болат және профильді құбырлар', 'Steel and profile pipes'),
  ('sheet_metal', 'metal', 'goods', 203, 'Листовой металл', 'Табақ металл', 'Sheet metal'),
  ('steel_sections', 'metal', 'goods', 204, 'Уголок, швеллер, балка', 'Бұрыштама, швеллер, арқалық', 'Angles, channels and beams'),
  ('mesh', 'metal', 'goods', 205, 'Сетка и проволока', 'Тор және сым', 'Mesh and wire'),
  ('nonferrous', 'metal', 'goods', 206, 'Цветной металл и нержавейка', 'Түсті металл және тот баспайтын болат', 'Non-ferrous metal and stainless steel'),
  ('electrical', NULL, 'goods', 300, 'Электротехника и освещение', 'Электротехника және жарықтандыру', 'Electrical and lighting'),
  ('cables', 'electrical', 'goods', 301, 'Кабель и провод', 'Кабель және сым', 'Cables and wires'),
  ('breakers', 'electrical', 'goods', 302, 'Автоматы и электрощиты', 'Автоматты ажыратқыштар мен электр қалқандары', 'Circuit breakers and distribution boards'),
  ('sockets', 'electrical', 'goods', 303, 'Розетки и выключатели', 'Розеткалар мен ажыратқыштар', 'Sockets and switches'),
  ('lighting', 'electrical', 'goods', 304, 'Светильники и лампы', 'Шамдар мен лампалар', 'Light fittings and lamps'),
  ('wiring', 'electrical', 'goods', 305, 'Электромонтажные изделия', 'Электр монтаждау бұйымдары', 'Wiring accessories'),
  ('power', 'electrical', 'goods', 306, 'Генераторы, стабилизаторы, ИБП', 'Генераторлар, тұрақтандырғыштар, үздіксіз қоректендіру көздері', 'Generators, stabilisers and UPS'),
  ('meters', 'electrical', 'goods', 307, 'Приборы учёта электроэнергии', 'Электр энергиясын есептеу құралдары', 'Electricity meters'),
  ('transformers', 'electrical', 'goods', 308, 'Трансформаторы и высоковольтное оборудование', 'Трансформаторлар және жоғары вольтты жабдық', 'Transformers and high-voltage equipment'),
  ('solar', 'electrical', 'goods', 309, 'Солнечные панели и инверторы', 'Күн панельдері мен инверторлар', 'Solar panels and inverters'),
  ('plumbing', NULL, 'goods', 400, 'Сантехника, отопление, вентиляция', 'Сантехника, жылыту, желдету', 'Plumbing, heating and ventilation'),
  ('pipes_fittings', 'plumbing', 'goods', 401, 'Трубы и фитинги', 'Құбырлар мен фитингтер', 'Pipes and fittings'),
  ('valves', 'plumbing', 'goods', 402, 'Запорная арматура', 'Бекіту арматурасы', 'Valves'),
  ('sanitary', 'plumbing', 'goods', 403, 'Сантехприборы', 'Санитарлық-техникалық құралдар', 'Sanitary ware'),
  ('heating', 'plumbing', 'goods', 404, 'Котлы и радиаторы', 'Қазандықтар мен радиаторлар', 'Boilers and radiators'),
  ('pumps', 'plumbing', 'goods', 405, 'Насосы', 'Сорғылар', 'Pumps'),
  ('hvac', 'plumbing', 'goods', 406, 'Вентиляция и кондиционирование', 'Желдету және ауа баптау', 'Ventilation and air conditioning'),
  ('water_treatment', 'plumbing', 'goods', 407, 'Водоподготовка и фильтры', 'Су дайындау және сүзгілер', 'Water treatment and filters'),
  ('fasteners', NULL, 'goods', 500, 'Крепёж и метизы', 'Бекіткіштер мен метиздер', 'Fasteners and hardware'),
  ('screws', 'fasteners', 'goods', 501, 'Саморезы и шурупы', 'Өздігінен бұралатын шегелер мен бұрандалар', 'Self-tapping and wood screws'),
  ('bolts', 'fasteners', 'goods', 502, 'Болты, гайки, шайбы', 'Болттар, сомындар, шайбалар', 'Bolts, nuts and washers'),
  ('anchors', 'fasteners', 'goods', 503, 'Анкеры и дюбели', 'Анкерлер мен дюбельдер', 'Anchors and wall plugs'),
  ('nails', 'fasteners', 'goods', 504, 'Гвозди и скобы', 'Шегелер мен қапсырмалар', 'Nails and staples'),
  ('clamps', 'fasteners', 'goods', 505, 'Хомуты и заклёпки', 'Қамыттар мен тойтармалар', 'Clamps and rivets'),
  ('rigging', 'fasteners', 'goods', 506, 'Такелаж: цепи, тросы, стропы', 'Такелаж: шынжырлар, арқандар, строптар', 'Rigging: chains, ropes and slings'),
  ('tools', NULL, 'goods', 600, 'Инструмент', 'Құрал-саймандар', 'Tools'),
  ('power_tools', 'tools', 'goods', 601, 'Электроинструмент', 'Электр құралдары', 'Power tools'),
  ('hand_tools', 'tools', 'goods', 602, 'Ручной инструмент', 'Қол құралдары', 'Hand tools'),
  ('measuring', 'tools', 'goods', 603, 'Измерительный инструмент', 'Өлшеу құралдары', 'Measuring tools'),
  ('tool_accessories', 'tools', 'goods', 604, 'Оснастка: диски, свёрла, биты', 'Саймандар: дискілер, бұрғылар, биттер', 'Accessories: discs, drill bits and bits'),
  ('welding', 'tools', 'goods', 605, 'Сварочное оборудование и материалы', 'Дәнекерлеу жабдығы мен материалдары', 'Welding equipment and consumables'),
  ('pneumatic', 'tools', 'goods', 606, 'Пневмоинструмент и компрессоры', 'Пневматикалық құралдар мен компрессорлар', 'Pneumatic tools and compressors'),
  ('tool_storage', 'tools', 'goods', 607, 'Ящики и хранение инструмента', 'Құрал жәшіктері және сақтау', 'Tool boxes and storage'),
  ('paint', NULL, 'goods', 700, 'Лакокрасочные материалы и стройхимия', 'Лак-бояу материалдары және құрылыс химиясы', 'Paints and construction chemicals'),
  ('paints', 'paint', 'goods', 701, 'Краски и эмали', 'Бояулар мен эмальдар', 'Paints and enamels'),
  ('primers', 'paint', 'goods', 702, 'Грунтовки и пропитки', 'Грунттар мен сіңдіргіштер', 'Primers and impregnations'),
  ('adhesives', 'paint', 'goods', 703, 'Клеи и герметики', 'Желімдер мен герметиктер', 'Adhesives and sealants'),
  ('foam', 'paint', 'goods', 704, 'Монтажная пена', 'Монтаждау көбігі', 'Mounting foam'),
  ('solvents', 'paint', 'goods', 705, 'Растворители', 'Еріткіштер', 'Solvents'),
  ('protective_coatings', 'paint', 'goods', 706, 'Антикоррозийные и огнезащитные составы', 'Коррозияға қарсы және отқа төзімді құрамдар', 'Anti-corrosion and fire-retardant coatings'),
  ('machinery', NULL, 'goods', 800, 'Промышленное оборудование', 'Өнеркәсіптік жабдық', 'Industrial equipment'),
  ('machine_tools', 'machinery', 'goods', 801, 'Станки и металлообработка', 'Станоктар және металл өңдеу', 'Machine tools and metalworking'),
  ('woodworking', 'machinery', 'goods', 802, 'Деревообрабатывающее оборудование', 'Ағаш өңдеу жабдығы', 'Woodworking equipment'),
  ('lifting', 'machinery', 'goods', 803, 'Подъёмное оборудование: тали, лебёдки, домкраты', 'Көтергіш жабдық: тальдер, шығырлар, домкраттар', 'Lifting equipment: hoists, winches and jacks'),
  ('packing_machines', 'machinery', 'goods', 804, 'Упаковочное оборудование', 'Орау жабдығы', 'Packaging machinery'),
  ('motors', 'machinery', 'goods', 805, 'Электродвигатели и редукторы', 'Электр қозғалтқыштары мен редукторлар', 'Electric motors and gearboxes'),
  ('boilers_ind', 'machinery', 'goods', 806, 'Промышленные котлы и теплообменники', 'Өнеркәсіптік қазандықтар мен жылу алмастырғыштар', 'Industrial boilers and heat exchangers'),
  ('components', NULL, 'goods', 900, 'Комплектующие для оборудования', 'Жабдыққа арналған құрамдас бөліктер', 'Components for equipment'),
  ('bearings', 'components', 'goods', 901, 'Подшипники', 'Мойынтіректер', 'Bearings'),
  ('belts', 'components', 'goods', 902, 'Приводные ремни и цепи', 'Жетек белдіктері мен шынжырлары', 'Drive belts and chains'),
  ('seals', 'components', 'goods', 903, 'РТИ и уплотнения', 'Резеңке-техникалық бұйымдар мен тығыздағыштар', 'Rubber goods and seals'),
  ('hydraulics', 'components', 'goods', 904, 'Гидравлика: шланги, цилиндры, насосы', 'Гидравлика: шлангілер, цилиндрлер, сорғылар', 'Hydraulics: hoses, cylinders and pumps'),
  ('pneumatics', 'components', 'goods', 905, 'Пневматика: фитинги, клапаны', 'Пневматика: фитингтер, клапандар', 'Pneumatics: fittings and valves'),
  ('industrial_filters', 'components', 'goods', 906, 'Промышленные фильтры', 'Өнеркәсіптік сүзгілер', 'Industrial filters'),
  ('automation', NULL, 'goods', 1000, 'КИПиА и автоматика', 'Бақылау-өлшеу аспаптары және автоматика', 'Instrumentation and automation'),
  ('sensors', 'automation', 'goods', 1001, 'Датчики и преобразователи', 'Датчиктер мен түрлендіргіштер', 'Sensors and transmitters'),
  ('gauges', 'automation', 'goods', 1002, 'Манометры, термометры, расходомеры', 'Манометрлер, термометрлер, шығын өлшегіштер', 'Pressure gauges, thermometers and flow meters'),
  ('controllers', 'automation', 'goods', 1003, 'Контроллеры и панели оператора', 'Контроллерлер мен оператор панельдері', 'Controllers and operator panels'),
  ('drives', 'automation', 'goods', 1004, 'Частотные преобразователи и пускатели', 'Жиілік түрлендіргіштері мен іске қосқыштар', 'Variable-frequency drives and starters'),
  ('lab', 'automation', 'goods', 1005, 'Лабораторное оборудование', 'Зертханалық жабдық', 'Laboratory equipment'),
  ('oilgas', NULL, 'goods', 1100, 'Нефтегазовое оборудование', 'Мұнай-газ жабдығы', 'Oil and gas equipment'),
  ('tubing', 'oilgas', 'goods', 1101, 'Насосно-компрессорные и обсадные трубы', 'Сорғы-компрессорлық және шегендеу құбырлары', 'Tubing and casing'),
  ('hp_valves', 'oilgas', 'goods', 1102, 'Арматура высокого давления', 'Жоғары қысымды арматура', 'High-pressure valves'),
  ('drilling', 'oilgas', 'goods', 1103, 'Буровой инструмент и запчасти', 'Бұрғылау құралдары мен қосалқы бөлшектер', 'Drilling tools and spare parts'),
  ('pumping_units', 'oilgas', 'goods', 1104, 'Насосные установки и запчасти', 'Сорғы қондырғылары және қосалқы бөлшектер', 'Pumping units and spare parts'),
  ('tanks', 'oilgas', 'goods', 1105, 'Резервуары и ёмкости', 'Резервуарлар мен ыдыстар', 'Tanks and vessels'),
  ('auto', NULL, 'goods', 1200, 'Автозапчасти и спецтехника', 'Автобөлшектер және арнайы техника', 'Vehicle parts and machinery'),
  ('car_parts', 'auto', 'goods', 1201, 'Запчасти для легковых автомобилей', 'Жеңіл көліктерге арналған бөлшектер', 'Car parts'),
  ('truck_parts', 'auto', 'goods', 1202, 'Запчасти для грузовиков и спецтехники', 'Жүк көліктері мен арнайы техникаға арналған бөлшектер', 'Truck and heavy machinery parts'),
  ('tyres', 'auto', 'goods', 1203, 'Шины и диски', 'Шиналар мен дискілер', 'Tyres and wheels'),
  ('batteries', 'auto', 'goods', 1204, 'Аккумуляторы', 'Аккумуляторлар', 'Batteries'),
  ('car_care', 'auto', 'goods', 1205, 'Автоаксессуары и автохимия', 'Автоаксессуарлар мен автохимия', 'Car accessories and car care'),
  ('vehicles', 'auto', 'goods', 1206, 'Спецтехника, прицепы, навесное оборудование', 'Арнайы техника, тіркемелер, аспалы жабдық', 'Machinery, trailers and attachments'),
  ('fuel', NULL, 'goods', 1300, 'Топливо и смазочные материалы', 'Отын және жағар-май материалдары', 'Fuel and lubricants'),
  ('diesel', 'fuel', 'goods', 1301, 'Дизельное топливо', 'Дизель отыны', 'Diesel fuel'),
  ('petrol', 'fuel', 'goods', 1302, 'Бензин', 'Бензин', 'Petrol'),
  ('lpg', 'fuel', 'goods', 1303, 'Газ в баллонах', 'Баллондағы газ', 'Bottled gas'),
  ('oils', 'fuel', 'goods', 1304, 'Моторные и индустриальные масла', 'Мотор және индустриялық майлар', 'Motor and industrial oils'),
  ('greases', 'fuel', 'goods', 1305, 'Смазки и технические жидкости', 'Жағар майлар мен техникалық сұйықтықтар', 'Greases and technical fluids'),
  ('safety', NULL, 'goods', 1400, 'Спецодежда и СИЗ', 'Арнайы киім және жеке қорғаныс құралдары', 'Workwear and PPE'),
  ('workwear', 'safety', 'goods', 1401, 'Спецодежда', 'Арнайы киім', 'Workwear'),
  ('safety_footwear', 'safety', 'goods', 1402, 'Спецобувь', 'Арнайы аяқ киім', 'Safety footwear'),
  ('gloves', 'safety', 'goods', 1403, 'Перчатки и рукавицы', 'Қолғаптар мен биялайлар', 'Gloves and mittens'),
  ('head_eye', 'safety', 'goods', 1404, 'Каски, очки, защита слуха', 'Дулығалар, көзілдіріктер, есту мүшелерін қорғау', 'Helmets, goggles and hearing protection'),
  ('respiratory', 'safety', 'goods', 1405, 'Защита органов дыхания', 'Тыныс алу мүшелерін қорғау', 'Respiratory protection'),
  ('fall_protection', 'safety', 'goods', 1406, 'Страховочные системы', 'Сақтандыру жүйелері', 'Fall protection'),
  ('safety_signs', 'safety', 'goods', 1407, 'Знаки безопасности и ограждения', 'Қауіпсіздік белгілері мен қоршаулар', 'Safety signs and barriers'),
  ('fire_equipment', 'safety', 'goods', 1408, 'Огнетушители и пожарный инвентарь', 'Өрт сөндіргіштер мен өрт сөндіру құралдары', 'Fire extinguishers and fire equipment'),
  ('security', NULL, 'goods', 1500, 'Системы безопасности', 'Қауіпсіздік жүйелері', 'Security systems'),
  ('cctv', 'security', 'goods', 1501, 'Видеонаблюдение', 'Бейнебақылау', 'Video surveillance'),
  ('access_control', 'security', 'goods', 1502, 'Контроль доступа и турникеты', 'Кіруді бақылау және турникеттер', 'Access control and turnstiles'),
  ('intruder_alarm', 'security', 'goods', 1503, 'Охранная сигнализация', 'Күзет дабылы', 'Intruder alarms'),
  ('fire_alarm', 'security', 'goods', 1504, 'Пожарная сигнализация', 'Өрт дабылы', 'Fire alarms'),
  ('intercom', 'security', 'goods', 1505, 'Домофоны и переговорные устройства', 'Домофондар мен сөйлесу құрылғылары', 'Intercoms'),
  ('it', NULL, 'goods', 1600, 'Компьютеры, оргтехника, связь', 'Компьютерлер, кеңсе техникасы, байланыс', 'Computers, office equipment and telecoms'),
  ('computers', 'it', 'goods', 1601, 'Компьютеры и ноутбуки', 'Компьютерлер мен ноутбуктер', 'Computers and laptops'),
  ('displays', 'it', 'goods', 1602, 'Мониторы и проекторы', 'Мониторлар мен проекторлар', 'Monitors and projectors'),
  ('printers', 'it', 'goods', 1603, 'Принтеры и МФУ', 'Принтерлер мен көпфункциялы құрылғылар', 'Printers and multifunction devices'),
  ('network', 'it', 'goods', 1604, 'Сетевое оборудование', 'Желілік жабдық', 'Network equipment'),
  ('peripherals', 'it', 'goods', 1605, 'Комплектующие и периферия', 'Құрамдас бөліктер мен перифериялық құрылғылар', 'Components and peripherals'),
  ('servers', 'it', 'goods', 1606, 'Серверы и системы хранения данных', 'Серверлер мен деректерді сақтау жүйелері', 'Servers and data storage'),
  ('phones', 'it', 'goods', 1607, 'Телефоны и рации', 'Телефондар мен рациялар', 'Phones and two-way radios'),
  ('pos', 'it', 'goods', 1608, 'Кассовое оборудование и сканеры', 'Кассалық жабдық және сканерлер', 'POS terminals and scanners'),
  ('office', NULL, 'goods', 1700, 'Канцтовары и бумага', 'Кеңсе тауарлары және қағаз', 'Stationery and paper'),
  ('paper', 'office', 'goods', 1701, 'Офисная бумага', 'Кеңсе қағазы', 'Office paper'),
  ('stationery', 'office', 'goods', 1702, 'Канцелярские принадлежности', 'Кеңсе керек-жарақтары', 'Stationery'),
  ('cartridges', 'office', 'goods', 1703, 'Картриджи и тонеры', 'Картридждер мен тонерлер', 'Cartridges and toner'),
  ('archive', 'office', 'goods', 1704, 'Папки и архивное хранение', 'Папкалар және мұрағаттық сақтау', 'Folders and archive storage'),
  ('forms', 'office', 'goods', 1705, 'Бланки и журналы', 'Бланкілер мен журналдар', 'Forms and logbooks'),
  ('furniture', NULL, 'goods', 1800, 'Мебель', 'Жиһаз', 'Furniture'),
  ('office_furniture', 'furniture', 'goods', 1801, 'Офисная мебель', 'Кеңсе жиһазы', 'Office furniture'),
  ('chairs', 'furniture', 'goods', 1802, 'Кресла и стулья', 'Креслолар мен орындықтар', 'Chairs'),
  ('metal_furniture', 'furniture', 'goods', 1803, 'Металлические шкафы и сейфы', 'Металл шкафтар мен сейфтер', 'Metal cabinets and safes'),
  ('industrial_furniture', 'furniture', 'goods', 1804, 'Верстаки и производственная мебель', 'Верстактар мен өндірістік жиһаз', 'Workbenches and industrial furniture'),
  ('hospitality_furniture', 'furniture', 'goods', 1805, 'Мебель для гостиниц и общепита', 'Қонақүйлер мен қоғамдық тамақтану орындарына арналған жиһаз', 'Hotel and catering furniture'),
  ('school_furniture', 'furniture', 'goods', 1806, 'Мебель для школ и детских садов', 'Мектептер мен балабақшаларға арналған жиһаз', 'School and kindergarten furniture'),
  ('warehouse', NULL, 'goods', 1900, 'Склад, тара и упаковка', 'Қойма, ыдыс және орама', 'Warehousing, containers and packaging'),
  ('racks', 'warehouse', 'goods', 1901, 'Стеллажи', 'Сөрелер', 'Shelving and racking'),
  ('handling', 'warehouse', 'goods', 1902, 'Тележки и штабелёры', 'Арбалар мен штабелерлер', 'Trolleys and stackers'),
  ('pallets', 'warehouse', 'goods', 1903, 'Поддоны', 'Поддондар', 'Pallets'),
  ('packaging', 'warehouse', 'goods', 1904, 'Упаковка: плёнка, скотч, коробки', 'Орама: үлдір, скотч, қораптар', 'Packaging: film, tape and boxes'),
  ('containers', 'warehouse', 'goods', 1905, 'Тара и контейнеры', 'Ыдыстар мен контейнерлер', 'Containers and bins'),
  ('labels', 'warehouse', 'goods', 1906, 'Этикетки и маркировка', 'Затбелгілер мен таңбалау', 'Labels and marking'),
  ('cleaning', NULL, 'goods', 2000, 'Хозтовары и клининг', 'Шаруашылық тауарлары және тазалау', 'Household and cleaning supplies'),
  ('detergents', 'cleaning', 'goods', 2001, 'Моющие и чистящие средства', 'Жуғыш және тазалағыш құралдар', 'Detergents and cleaners'),
  ('cleaning_tools', 'cleaning', 'goods', 2002, 'Уборочный инвентарь', 'Жинау құралдары', 'Cleaning tools'),
  ('paper_hygiene', 'cleaning', 'goods', 2003, 'Бумажная гигиена', 'Қағаз гигиена бұйымдары', 'Paper hygiene products'),
  ('bin_bags', 'cleaning', 'goods', 2004, 'Мешки для мусора', 'Қоқыс қаптары', 'Bin bags'),
  ('cleaning_machines', 'cleaning', 'goods', 2005, 'Уборочная техника', 'Жинау техникасы', 'Cleaning machines'),
  ('disinfectants', 'cleaning', 'goods', 2006, 'Дезинфицирующие средства', 'Дезинфекциялық құралдар', 'Disinfectants'),
  ('personal_care', 'cleaning', 'goods', 2007, 'Мыло и средства гигиены', 'Сабын және гигиена құралдары', 'Soap and hygiene products'),
  ('appliances', NULL, 'goods', 2100, 'Бытовая техника и электроника', 'Тұрмыстық техника және электроника', 'Appliances and electronics'),
  ('large_appliances', 'appliances', 'goods', 2101, 'Крупная бытовая техника', 'Ірі тұрмыстық техника', 'Large appliances'),
  ('small_appliances', 'appliances', 'goods', 2102, 'Мелкая бытовая техника', 'Ұсақ тұрмыстық техника', 'Small appliances'),
  ('coolers', 'appliances', 'goods', 2103, 'Кулеры и кофемашины', 'Кулерлер мен кофе машиналары', 'Water coolers and coffee machines'),
  ('tv_audio', 'appliances', 'goods', 2104, 'Телевизоры и аудиотехника', 'Теледидарлар мен аудиотехника', 'TVs and audio'),
  ('heaters', 'appliances', 'goods', 2105, 'Обогреватели и бытовые кондиционеры', 'Жылытқыштар мен тұрмыстық кондиционерлер', 'Heaters and room air conditioners'),
  ('horeca', NULL, 'goods', 2200, 'Торговое оборудование и общепит', 'Сауда жабдығы және қоғамдық тамақтану', 'Retail and catering equipment'),
  ('shop_equipment', 'horeca', 'goods', 2201, 'Торговые стеллажи и витрины', 'Сауда сөрелері мен витриналар', 'Shop shelving and display cases'),
  ('refrigeration', 'horeca', 'goods', 2202, 'Холодильное оборудование', 'Тоңазытқыш жабдығы', 'Refrigeration equipment'),
  ('kitchen_equipment', 'horeca', 'goods', 2203, 'Тепловое кухонное оборудование', 'Ас үйдің жылу жабдығы', 'Commercial cooking equipment'),
  ('tableware', 'horeca', 'goods', 2204, 'Посуда и кухонный инвентарь', 'Ыдыс-аяқ және ас үй құралдары', 'Tableware and kitchen utensils'),
  ('disposables', 'horeca', 'goods', 2205, 'Одноразовая посуда', 'Бір рет қолданылатын ыдыс', 'Disposable tableware'),
  ('textile', NULL, 'goods', 2300, 'Текстиль, одежда и обувь', 'Тоқыма, киім және аяқ киім', 'Textiles, clothing and footwear'),
  ('fabrics', 'textile', 'goods', 2301, 'Ткани', 'Маталар', 'Fabrics'),
  ('bedding', 'textile', 'goods', 2302, 'Постельное бельё и полотенца', 'Төсек жабдықтары мен сүлгілер', 'Bedding and towels'),
  ('uniforms', 'textile', 'goods', 2303, 'Форменная и корпоративная одежда', 'Формалық және корпоративтік киім', 'Uniforms and corporate clothing'),
  ('clothing', 'textile', 'goods', 2304, 'Одежда и обувь', 'Киім және аяқ киім', 'Clothing and footwear'),
  ('curtains', 'textile', 'goods', 2305, 'Шторы и ковры', 'Перделер мен кілемдер', 'Curtains and carpets'),
  ('agro', NULL, 'goods', 2400, 'Сельское хозяйство и благоустройство', 'Ауыл шаруашылығы және абаттандыру', 'Agriculture and landscaping'),
  ('seeds', 'agro', 'goods', 2401, 'Семена и саженцы', 'Тұқымдар мен көшеттер', 'Seeds and seedlings'),
  ('fertilisers', 'agro', 'goods', 2402, 'Удобрения', 'Тыңайтқыштар', 'Fertilisers'),
  ('plant_protection', 'agro', 'goods', 2403, 'Средства защиты растений', 'Өсімдіктерді қорғау құралдары', 'Plant protection products'),
  ('farm_machinery', 'agro', 'goods', 2404, 'Сельхозтехника и запчасти', 'Ауыл шаруашылығы техникасы және бөлшектер', 'Farm machinery and parts'),
  ('livestock', 'agro', 'goods', 2405, 'Оборудование для животноводства', 'Мал шаруашылығына арналған жабдық', 'Livestock equipment'),
  ('irrigation', 'agro', 'goods', 2406, 'Полив и садовая техника', 'Суару және бау-бақша техникасы', 'Irrigation and garden machinery'),
  ('landscaping', 'agro', 'goods', 2407, 'Малые архитектурные формы', 'Шағын сәулет нысандары', 'Street furniture and landscaping'),
  ('printing', NULL, 'goods', 2500, 'Полиграфия и реклама', 'Полиграфия және жарнама', 'Printing and advertising'),
  ('print', 'printing', 'goods', 2501, 'Печатная продукция', 'Баспа өнімдері', 'Printed materials'),
  ('signage', 'printing', 'goods', 2502, 'Вывески и рекламные конструкции', 'Маңдайшалар мен жарнамалық құрылымдар', 'Signs and advertising structures'),
  ('merch', 'printing', 'goods', 2503, 'Сувенирная продукция', 'Кәдесый өнімдері', 'Promotional merchandise'),
  ('exhibition', 'printing', 'goods', 2504, 'Выставочное оборудование', 'Көрме жабдығы', 'Exhibition stands'),
  ('chemicals', NULL, 'goods', 2600, 'Химия и сырьё', 'Химия және шикізат', 'Chemicals and raw materials'),
  ('industrial_chemicals', 'chemicals', 'goods', 2601, 'Промышленная химия', 'Өнеркәсіптік химия', 'Industrial chemicals'),
  ('polymers', 'chemicals', 'goods', 2602, 'Полимеры и пластики', 'Полимерлер мен пластиктер', 'Polymers and plastics'),
  ('gases', 'chemicals', 'goods', 2603, 'Технические газы', 'Техникалық газдар', 'Industrial gases'),
  ('water_chemicals', 'chemicals', 'goods', 2604, 'Реагенты для водоочистки', 'Су тазартуға арналған реагенттер', 'Water treatment chemicals'),
  ('rubber', 'chemicals', 'goods', 2605, 'Резина и каучук', 'Резеңке және каучук', 'Rubber'),
  ('leisure', NULL, 'goods', 2700, 'Спорт, обучение и досуг', 'Спорт, оқу және демалыс', 'Sport, education and leisure'),
  ('sport', 'leisure', 'goods', 2701, 'Спортивный инвентарь и тренажёры', 'Спорт құралдары мен тренажерлар', 'Sports equipment and gym machines'),
  ('education', 'leisure', 'goods', 2702, 'Учебное оборудование и пособия', 'Оқу жабдығы мен құралдары', 'Educational equipment and materials'),
  ('toys', 'leisure', 'goods', 2703, 'Игрушки и детские товары', 'Ойыншықтар мен балалар тауарлары', 'Toys and children''s goods'),
  ('outdoor', 'leisure', 'goods', 2704, 'Туристическое снаряжение', 'Туристік жабдықтар', 'Camping and outdoor gear'),
  ('books', 'leisure', 'goods', 2705, 'Книги', 'Кітаптар', 'Books'),
  ('svc_construction', NULL, 'services', 2800, 'Строительные и ремонтные работы', 'Құрылыс және жөндеу жұмыстары', 'Construction and repair work'),
  ('svc_general_works', 'svc_construction', 'services', 2801, 'Общестроительные работы', 'Жалпы құрылыс жұмыстары', 'General construction work'),
  ('svc_finishing', 'svc_construction', 'services', 2802, 'Отделка и ремонт помещений', 'Үй-жайларды әрлеу және жөндеу', 'Interior finishing and refurbishment'),
  ('svc_roof_works', 'svc_construction', 'services', 2803, 'Кровельные и фасадные работы', 'Шатыр және қасбет жұмыстары', 'Roofing and facade work'),
  ('svc_concrete', 'svc_construction', 'services', 2804, 'Бетонные и монолитные работы', 'Бетон және монолит жұмыстары', 'Concrete and cast-in-place work'),
  ('svc_demolition', 'svc_construction', 'services', 2805, 'Демонтаж и земляные работы', 'Бөлшектеу және жер жұмыстары', 'Demolition and earthworks'),
  ('svc_metal_structures', 'svc_construction', 'services', 2806, 'Монтаж металлоконструкций', 'Металл құрылымдарын монтаждау', 'Steel structure erection'),
  ('svc_roads', 'svc_construction', 'services', 2807, 'Дорожные работы и благоустройство', 'Жол жұмыстары және абаттандыру', 'Road works and site improvement'),
  ('svc_engineering', NULL, 'services', 2900, 'Инженерные системы: монтаж и обслуживание', 'Инженерлік жүйелер: монтаждау және қызмет көрсету', 'Building services: installation and maintenance'),
  ('svc_electrical_install', 'svc_engineering', 'services', 2901, 'Электромонтажные работы', 'Электр монтаждау жұмыстары', 'Electrical installation'),
  ('svc_plumbing_install', 'svc_engineering', 'services', 2902, 'Монтаж водопровода и канализации', 'Су құбыры мен кәрізді монтаждау', 'Water supply and drainage installation'),
  ('svc_heating_install', 'svc_engineering', 'services', 2903, 'Монтаж и обслуживание отопления и котельных', 'Жылыту жүйелері мен қазандықтарды монтаждау және қызмет көрсету', 'Heating and boiler room installation and servicing'),
  ('svc_hvac_service', 'svc_engineering', 'services', 2904, 'Вентиляция и кондиционеры: монтаж и обслуживание', 'Желдету мен кондиционерлер: монтаждау және қызмет көрсету', 'Ventilation and air conditioning: installation and servicing'),
  ('svc_electrical_lab', 'svc_engineering', 'services', 2905, 'Электролаборатория: замеры и испытания', 'Электр зертханасы: өлшеулер мен сынақтар', 'Electrical testing laboratory'),
  ('svc_lifts', 'svc_engineering', 'services', 2906, 'Обслуживание лифтов и подъёмников', 'Лифттер мен көтергіштерге қызмет көрсету', 'Lift and hoist maintenance'),
  ('svc_repair', NULL, 'services', 3000, 'Ремонт и обслуживание оборудования', 'Жабдықты жөндеу және қызмет көрсету', 'Equipment repair and maintenance'),
  ('svc_machine_repair', 'svc_repair', 'services', 3001, 'Ремонт промышленного оборудования и станков', 'Өнеркәсіптік жабдық пен станоктарды жөндеу', 'Industrial equipment and machine tool repair'),
  ('svc_vehicle_service', 'svc_repair', 'services', 3002, 'Ремонт и ТО автомобилей и спецтехники', 'Автокөлік пен арнайы техниканы жөндеу және техникалық қызмет көрсету', 'Vehicle and heavy machinery repair and servicing'),
  ('svc_motor_rewind', 'svc_repair', 'services', 3003, 'Ремонт электродвигателей и насосов', 'Электр қозғалтқыштары мен сорғыларды жөндеу', 'Electric motor and pump repair'),
  ('svc_calibration', 'svc_repair', 'services', 3004, 'Поверка и калибровка приборов', 'Аспаптарды тексеру және калибрлеу', 'Instrument verification and calibration'),
  ('svc_office_equipment', 'svc_repair', 'services', 3005, 'Ремонт оргтехники и заправка картриджей', 'Кеңсе техникасын жөндеу және картридждерді толтыру', 'Office equipment repair and cartridge refilling'),
  ('svc_appliance_repair', 'svc_repair', 'services', 3006, 'Ремонт холодильного и торгового оборудования', 'Тоңазытқыш және сауда жабдығын жөндеу', 'Refrigeration and retail equipment repair'),
  ('svc_manufacturing', NULL, 'services', 3100, 'Производство на заказ', 'Тапсырыс бойынша өндіріс', 'Contract manufacturing'),
  ('svc_metalwork', 'svc_manufacturing', 'services', 3101, 'Металлообработка: резка, гибка, токарные работы', 'Металл өңдеу: кесу, майыстыру, токарлық жұмыстар', 'Metalworking: cutting, bending, turning'),
  ('svc_welding', 'svc_manufacturing', 'services', 3102, 'Сварочные работы', 'Дәнекерлеу жұмыстары', 'Welding'),
  ('svc_coating', 'svc_manufacturing', 'services', 3103, 'Порошковая покраска и антикоррозийная обработка', 'Ұнтақты бояу және коррозияға қарсы өңдеу', 'Powder coating and anti-corrosion treatment'),
  ('svc_custom_furniture', 'svc_manufacturing', 'services', 3104, 'Мебель и конструкции по чертежам', 'Сызбалар бойынша жиһаз бен құрылымдар', 'Furniture and structures made to drawings'),
  ('svc_sewing', 'svc_manufacturing', 'services', 3105, 'Пошив спецодежды и текстиля', 'Арнайы киім мен тоқыма бұйымдарын тігу', 'Sewing of workwear and textiles'),
  ('svc_3d_print', 'svc_manufacturing', 'services', 3106, '3D-печать и прототипы', '3D басып шығару және прототиптер', '3D printing and prototypes'),
  ('svc_logistics', NULL, 'services', 3200, 'Транспорт и логистика', 'Көлік және логистика', 'Transport and logistics'),
  ('svc_freight', 'svc_logistics', 'services', 3201, 'Грузоперевозки по городу и области', 'Қала мен облыс бойынша жүк тасымалдау', 'Local and regional freight'),
  ('svc_intercity', 'svc_logistics', 'services', 3202, 'Междугородние перевозки', 'Қалааралық тасымалдау', 'Intercity freight'),
  ('svc_special_transport', 'svc_logistics', 'services', 3203, 'Перевозка негабаритных грузов', 'Габаритсіз жүктерді тасымалдау', 'Oversized cargo transport'),
  ('svc_loading', 'svc_logistics', 'services', 3204, 'Погрузка, разгрузка и такелаж', 'Тиеу, түсіру және такелаж', 'Loading, unloading and rigging'),
  ('svc_storage', 'svc_logistics', 'services', 3205, 'Ответственное хранение на складе', 'Қоймада жауапты сақтау', 'Third-party warehousing'),
  ('svc_relocation', 'svc_logistics', 'services', 3206, 'Переезд офиса и производства', 'Кеңсе мен өндірісті көшіру', 'Office and plant relocation'),
  ('svc_rental', NULL, 'services', 3300, 'Аренда техники и оборудования', 'Техника мен жабдықты жалға алу', 'Machinery and equipment hire'),
  ('svc_rent_machinery', 'svc_rental', 'services', 3301, 'Спецтехника с оператором', 'Операторымен арнайы техника', 'Heavy machinery with operator'),
  ('svc_rent_cranes', 'svc_rental', 'services', 3302, 'Автокраны и манипуляторы', 'Автокрандар мен манипуляторлар', 'Mobile cranes and crane trucks'),
  ('svc_rent_scaffolding', 'svc_rental', 'services', 3303, 'Леса, опалубка, вышки-туры', 'Ағаштар, қалып, жылжымалы мұнаралар', 'Scaffolding, formwork and mobile towers'),
  ('svc_rent_generators', 'svc_rental', 'services', 3304, 'Генераторы и компрессоры', 'Генераторлар мен компрессорлар', 'Generators and compressors'),
  ('svc_rent_tools', 'svc_rental', 'services', 3305, 'Строительный инструмент', 'Құрылыс құралдары', 'Construction tools'),
  ('svc_rent_containers', 'svc_rental', 'services', 3306, 'Бытовки и модульные здания', 'Тұрмыстық вагондар мен модульдік ғимараттар', 'Site cabins and modular buildings'),
  ('svc_facility', NULL, 'services', 3400, 'Клининг и обслуживание территорий', 'Клининг және аумаққа қызмет көрсету', 'Cleaning and facility services'),
  ('svc_office_cleaning', 'svc_facility', 'services', 3401, 'Уборка офисов и производств', 'Кеңселер мен өндірістерді жинау', 'Office and industrial cleaning'),
  ('svc_post_renovation', 'svc_facility', 'services', 3402, 'Уборка после ремонта и мойка фасадов', 'Жөндеуден кейін жинау және қасбеттерді жуу', 'Post-renovation cleaning and facade washing'),
  ('svc_waste', 'svc_facility', 'services', 3403, 'Вывоз мусора и отходов', 'Қоқыс пен қалдықтарды шығару', 'Waste removal'),
  ('svc_pest_control', 'svc_facility', 'services', 3404, 'Дезинсекция и дератизация', 'Дезинсекция және дератизация', 'Pest control'),
  ('svc_snow', 'svc_facility', 'services', 3405, 'Уборка снега и территорий', 'Қар мен аумақты тазалау', 'Snow clearing and grounds upkeep'),
  ('svc_landscaping', 'svc_facility', 'services', 3406, 'Озеленение и уход за территорией', 'Көгалдандыру және аумақты күту', 'Landscaping and grounds maintenance'),
  ('svc_security', NULL, 'services', 3500, 'Безопасность и охрана труда', 'Қауіпсіздік және еңбекті қорғау', 'Safety and security'),
  ('svc_cctv_install', 'svc_security', 'services', 3501, 'Монтаж видеонаблюдения и СКУД', 'Бейнебақылау мен кіруді бақылау жүйелерін монтаждау', 'CCTV and access control installation'),
  ('svc_fire_systems', 'svc_security', 'services', 3502, 'Монтаж и обслуживание пожарной сигнализации', 'Өрт дабылын монтаждау және қызмет көрсету', 'Fire alarm installation and servicing'),
  ('svc_extinguisher_service', 'svc_security', 'services', 3503, 'Перезарядка огнетушителей', 'Өрт сөндіргіштерді қайта толтыру', 'Fire extinguisher recharging'),
  ('svc_guarding', 'svc_security', 'services', 3504, 'Охрана объектов', 'Нысандарды күзету', 'Site security guarding'),
  ('svc_safety_training', 'svc_security', 'services', 3505, 'Обучение по охране труда и промбезопасности', 'Еңбекті қорғау және өнеркәсіптік қауіпсіздік бойынша оқыту', 'Occupational and industrial safety training'),
  ('svc_workplace_assessment', 'svc_security', 'services', 3506, 'Оценка условий труда и замеры', 'Еңбек жағдайларын бағалау және өлшеулер', 'Workplace assessment and measurements'),
  ('svc_it', NULL, 'services', 3600, 'IT и связь', 'IT және байланыс', 'IT and communications'),
  ('svc_it_support', 'svc_it', 'services', 3601, 'IT-обслуживание компаний', 'Компанияларға IT қызмет көрсету', 'Managed IT support'),
  ('svc_networks', 'svc_it', 'services', 3602, 'Монтаж сетей и СКС', 'Желілер мен құрылымдық кабель жүйелерін монтаждау', 'Network and structured cabling installation'),
  ('svc_software', 'svc_it', 'services', 3603, 'Разработка сайтов и программ', 'Сайттар мен бағдарламаларды әзірлеу', 'Website and software development'),
  ('svc_accounting_software', 'svc_it', 'services', 3604, 'Внедрение и сопровождение учётных систем', 'Есеп жүйелерін енгізу және сүйемелдеу', 'Business software implementation and support'),
  ('svc_telephony', 'svc_it', 'services', 3605, 'Телефония и видеоконференции', 'Телефония және бейнеконференциялар', 'Telephony and video conferencing'),
  ('svc_business', NULL, 'services', 3700, 'Бизнес-услуги', 'Бизнес-қызметтер', 'Business services'),
  ('svc_accounting', 'svc_business', 'services', 3701, 'Бухгалтерские услуги', 'Бухгалтерлік қызметтер', 'Accounting'),
  ('svc_legal', 'svc_business', 'services', 3702, 'Юридические услуги', 'Заң қызметтері', 'Legal services'),
  ('svc_recruiting', 'svc_business', 'services', 3703, 'Подбор персонала', 'Персоналды іріктеу', 'Recruitment'),
  ('svc_translation', 'svc_business', 'services', 3704, 'Переводы', 'Аудармалар', 'Translation'),
  ('svc_certification', 'svc_business', 'services', 3705, 'Сертификация продукции и услуг', 'Өнімдер мен қызметтерді сертификаттау', 'Product and service certification'),
  ('svc_training', 'svc_business', 'services', 3706, 'Обучение и повышение квалификации', 'Оқыту және біліктілікті арттыру', 'Training and professional development'),
  ('svc_marketing', NULL, 'services', 3800, 'Реклама, дизайн и мероприятия', 'Жарнама, дизайн және іс-шаралар', 'Advertising, design and events'),
  ('svc_design', 'svc_marketing', 'services', 3801, 'Дизайн и брендинг', 'Дизайн және брендинг', 'Design and branding'),
  ('svc_printing', 'svc_marketing', 'services', 3802, 'Печать и изготовление рекламы', 'Жарнаманы басып шығару және дайындау', 'Printing and sign making'),
  ('svc_outdoor_ads', 'svc_marketing', 'services', 3803, 'Монтаж наружной рекламы', 'Сыртқы жарнаманы монтаждау', 'Outdoor advertising installation'),
  ('svc_digital', 'svc_marketing', 'services', 3804, 'Интернет-реклама и SMM', 'Интернет-жарнама және SMM', 'Online advertising and social media'),
  ('svc_photo_video', 'svc_marketing', 'services', 3805, 'Фото- и видеосъёмка', 'Фото және бейне түсіру', 'Photo and video production'),
  ('svc_events', 'svc_marketing', 'services', 3806, 'Организация корпоративных мероприятий', 'Корпоративтік іс-шараларды ұйымдастыру', 'Corporate event organisation'),
  ('svc_survey', NULL, 'services', 3900, 'Проектирование и изыскания', 'Жобалау және іздестіру', 'Design and surveys'),
  ('svc_architecture', 'svc_survey', 'services', 3901, 'Архитектурное и строительное проектирование', 'Сәулет және құрылыс жобалау', 'Architectural and structural design'),
  ('svc_engineering_design', 'svc_survey', 'services', 3902, 'Проектирование инженерных сетей', 'Инженерлік желілерді жобалау', 'Building services design'),
  ('svc_geodesy', 'svc_survey', 'services', 3903, 'Геодезия и топосъёмка', 'Геодезия және топографиялық түсірілім', 'Land surveying and topographic surveys'),
  ('svc_geology', 'svc_survey', 'services', 3904, 'Инженерно-геологические изыскания', 'Инженерлік-геологиялық іздестірулер', 'Geotechnical investigation'),
  ('svc_inspection', 'svc_survey', 'services', 3905, 'Обследование зданий и технический надзор', 'Ғимараттарды тексеру және техникалық қадағалау', 'Building inspection and technical supervision'),
  ('svc_energy_audit', 'svc_survey', 'services', 3906, 'Энергоаудит', 'Энергия аудиті', 'Energy audit');

INSERT INTO rfq_units (code, scale, sort, name_ru, name_kk, name_en) VALUES
  ('pcs', 0, 1, 'шт', 'дана', 'pcs'),
  ('m', 2, 2, 'м', 'м', 'm'),
  ('kg', 3, 3, 'кг', 'кг', 'kg'),
  ('pack', 0, 4, 'уп', 'қаптама', 'pack'),
  ('job', 0, 5, 'услуга', 'қызмет', 'job'),
  ('hour', 1, 6, 'ч', 'сағ', 'h'),
  ('m2', 2, 7, 'м²', 'м²', 'm²');

-- Everyone may read the reference tables; only the migration role changes them.
ALTER TABLE cities ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE rfq_categories ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE rfq_units ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON cities, rfq_categories, rfq_units FROM PUBLIC, smpl_app;
CREATE POLICY reference_read ON cities FOR SELECT USING (true);
CREATE POLICY reference_read ON rfq_categories FOR SELECT USING (true);
CREATE POLICY reference_read ON rfq_units FOR SELECT USING (true);
CREATE POLICY reference_owner ON cities TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY reference_owner ON rfq_categories TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY reference_owner ON rfq_units TO CURRENT_USER USING (true) WITH CHECK (true);
GRANT SELECT ON cities, rfq_categories, rfq_units TO smpl_app;

-- One company can be a buyer, a supplier or both; it works in one served city.
ALTER TABLE companies
  ADD COLUMN city_code text NOT NULL DEFAULT 'aktobe' REFERENCES cities (code),
  ADD COLUMN is_buyer boolean NOT NULL DEFAULT true,
  ADD COLUMN is_supplier boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT companies_has_role CHECK (is_buyer OR is_supplier);
GRANT INSERT (city_code, is_buyer, is_supplier) ON companies TO smpl_app;
GRANT UPDATE (city_code, is_buyer, is_supplier) ON companies TO smpl_app;

CREATE FUNCTION guard_company_city() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.cities WHERE code = NEW.city_code AND served) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM130', MESSAGE = 'The service does not work in this city';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_company_city() FROM PUBLIC;
CREATE TRIGGER company_city_guard BEFORE INSERT ON companies
  FOR EACH ROW EXECUTE FUNCTION guard_company_city();
CREATE TRIGGER company_city_change_guard BEFORE UPDATE OF city_code ON companies
  FOR EACH ROW WHEN (NEW.city_code IS DISTINCT FROM OLD.city_code) EXECUTE FUNCTION guard_company_city();

-- Supplier profile: what the supplier offers and where. No contacts in the text: they are disclosed only
-- by the buyer's choice (C6).
CREATE TABLE supplier_profiles (
  company_id uuid PRIMARY KEY REFERENCES companies (id) ON DELETE CASCADE,
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000 AND NOT public.pilot_text_has_contacts(description)),
  service_area text NOT NULL DEFAULT 'city' CHECK (service_area IN ('city', 'region')),
  delivery boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Sections or categories a supplier answers requests in (used by matching in C3).
CREATE TABLE supplier_categories (
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  category_code text NOT NULL REFERENCES rfq_categories (code),
  PRIMARY KEY (company_id, category_code)
);
CREATE INDEX supplier_categories_category ON supplier_categories (category_code);

ALTER TABLE supplier_profiles ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE supplier_categories ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON supplier_profiles, supplier_categories FROM PUBLIC, smpl_app;

-- Members of the company in the transaction context read; owners of a supplier company write.
CREATE FUNCTION rfq_company_role(company uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.role FROM public.company_members m
  WHERE m.company_id = company
    AND company = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid;
$$;
REVOKE ALL ON FUNCTION rfq_company_role(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_company_role(uuid) TO smpl_app;

CREATE FUNCTION rfq_supplier_owner(company uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.rfq_company_role(company) = 'owner'
    AND EXISTS (SELECT 1 FROM public.companies WHERE id = company AND is_supplier);
$$;
REVOKE ALL ON FUNCTION rfq_supplier_owner(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_supplier_owner(uuid) TO smpl_app;

CREATE POLICY supplier_profile_read ON supplier_profiles FOR SELECT USING (public.rfq_company_role(company_id) IS NOT NULL);
CREATE POLICY supplier_profile_insert ON supplier_profiles FOR INSERT WITH CHECK (public.rfq_supplier_owner(company_id));
CREATE POLICY supplier_profile_update ON supplier_profiles FOR UPDATE
  USING (public.rfq_supplier_owner(company_id)) WITH CHECK (public.rfq_supplier_owner(company_id));
CREATE POLICY supplier_category_read ON supplier_categories FOR SELECT USING (public.rfq_company_role(company_id) IS NOT NULL);
CREATE POLICY supplier_category_insert ON supplier_categories FOR INSERT WITH CHECK (public.rfq_supplier_owner(company_id));
CREATE POLICY supplier_category_delete ON supplier_categories FOR DELETE USING (public.rfq_supplier_owner(company_id));
GRANT SELECT, INSERT ON supplier_profiles TO smpl_app;
GRANT UPDATE (description, service_area, delivery, updated_at) ON supplier_profiles TO smpl_app;
GRANT SELECT, INSERT, DELETE ON supplier_categories TO smpl_app;
