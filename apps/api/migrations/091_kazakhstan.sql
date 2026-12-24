-- TAP-087: Klick works in all of Kazakhstan. 17 regions and 90 cities; Astana, Almaty and Shymkent stand outside regions.
-- Aktobe Region comes first, then the three cities, then the other regions by their Russian name.
-- A supplier chooses: own city, own region or the whole country. Until now 'region' meant every city there was, because
-- the only city was Aktobe; now it means the region of the company's city.
CREATE TABLE regions (
  code text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  name_ru text NOT NULL CHECK (length(name_ru) BETWEEN 1 AND 80),
  name_kk text NOT NULL CHECK (length(name_kk) BETWEEN 1 AND 80),
  name_en text NOT NULL CHECK (length(name_en) BETWEEN 1 AND 80),
  sort integer NOT NULL
);
ALTER TABLE regions ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON regions FROM PUBLIC, smpl_app;
CREATE POLICY reference_read ON regions FOR SELECT USING (true);
CREATE POLICY reference_owner ON regions TO CURRENT_USER USING (true) WITH CHECK (true);
GRANT SELECT ON regions TO smpl_app;
INSERT INTO regions (code, name_ru, name_kk, name_en, sort) VALUES
  ('aktobe_region', 'Актюбинская область', 'Ақтөбе облысы', 'Aktobe Region', 1),
  ('abai_region', 'Область Абай', 'Абай облысы', 'Abai Region', 2),
  ('akmola_region', 'Акмолинская область', 'Ақмола облысы', 'Akmola Region', 3),
  ('almaty_region', 'Алматинская область', 'Алматы облысы', 'Almaty Region', 4),
  ('atyrau_region', 'Атырауская область', 'Атырау облысы', 'Atyrau Region', 5),
  ('east_kazakhstan_region', 'Восточно-Казахстанская область', 'Шығыс Қазақстан облысы', 'East Kazakhstan Region', 6),
  ('zhambyl_region', 'Жамбылская область', 'Жамбыл облысы', 'Zhambyl Region', 7),
  ('zhetisu_region', 'Область Жетысу', 'Жетісу облысы', 'Zhetisu Region', 8),
  ('west_kazakhstan_region', 'Западно-Казахстанская область', 'Батыс Қазақстан облысы', 'West Kazakhstan Region', 9),
  ('karaganda_region', 'Карагандинская область', 'Қарағанды облысы', 'Karaganda Region', 10),
  ('kostanay_region', 'Костанайская область', 'Қостанай облысы', 'Kostanay Region', 11),
  ('kyzylorda_region', 'Кызылординская область', 'Қызылорда облысы', 'Kyzylorda Region', 12),
  ('mangystau_region', 'Мангистауская область', 'Маңғыстау облысы', 'Mangystau Region', 13),
  ('pavlodar_region', 'Павлодарская область', 'Павлодар облысы', 'Pavlodar Region', 14),
  ('north_kazakhstan_region', 'Северо-Казахстанская область', 'Солтүстік Қазақстан облысы', 'North Kazakhstan Region', 15),
  ('turkistan_region', 'Туркестанская область', 'Түркістан облысы', 'Turkistan Region', 16),
  ('ulytau_region', 'Область Улытау', 'Ұлытау облысы', 'Ulytau Region', 17);

-- No region: a city of republican significance.
ALTER TABLE cities ADD COLUMN region_code text REFERENCES regions (code);
INSERT INTO cities (code, name_ru, name_kk, name_en, region_code, served, sort) VALUES
  ('aktobe', 'Актобе', 'Ақтөбе', 'Aktobe', 'aktobe_region', true, 1),
  ('alga', 'Алга', 'Алға', 'Alga', 'aktobe_region', true, 2),
  ('zhem', 'Жем', 'Жем', 'Zhem', 'aktobe_region', true, 3),
  ('kandyagash', 'Кандыагаш', 'Қандыағаш', 'Kandyagash', 'aktobe_region', true, 4),
  ('temir', 'Темир', 'Темір', 'Temir', 'aktobe_region', true, 5),
  ('khromtau', 'Хромтау', 'Хромтау', 'Khromtau', 'aktobe_region', true, 6),
  ('shalkar', 'Шалкар', 'Шалқар', 'Shalkar', 'aktobe_region', true, 7),
  ('emba', 'Эмба', 'Ембі', 'Emba', 'aktobe_region', true, 8),
  ('astana', 'Астана', 'Астана', 'Astana', NULL, true, 9),
  ('almaty', 'Алматы', 'Алматы', 'Almaty', NULL, true, 10),
  ('shymkent', 'Шымкент', 'Шымкент', 'Shymkent', NULL, true, 11),
  ('semey', 'Семей', 'Семей', 'Semey', 'abai_region', true, 12),
  ('ayagoz', 'Аягоз', 'Аягөз', 'Ayagoz', 'abai_region', true, 13),
  ('kurchatov', 'Курчатов', 'Курчатов', 'Kurchatov', 'abai_region', true, 14),
  ('shar', 'Шар', 'Шар', 'Shar', 'abai_region', true, 15),
  ('kokshetau', 'Кокшетау', 'Көкшетау', 'Kokshetau', 'akmola_region', true, 16),
  ('akkol', 'Акколь', 'Ақкөл', 'Akkol', 'akmola_region', true, 17),
  ('atbasar', 'Атбасар', 'Атбасар', 'Atbasar', 'akmola_region', true, 18),
  ('derzhavinsk', 'Державинск', 'Державинск', 'Derzhavinsk', 'akmola_region', true, 19),
  ('ereymentau', 'Ерейментау', 'Ерейментау', 'Ereymentau', 'akmola_region', true, 20),
  ('esil', 'Есиль', 'Есіл', 'Esil', 'akmola_region', true, 21),
  ('kosshy', 'Косшы', 'Қосшы', 'Kosshy', 'akmola_region', true, 22),
  ('makinsk', 'Макинск', 'Макинск', 'Makinsk', 'akmola_region', true, 23),
  ('stepnogorsk', 'Степногорск', 'Степногорск', 'Stepnogorsk', 'akmola_region', true, 24),
  ('stepnyak', 'Степняк', 'Степняк', 'Stepnyak', 'akmola_region', true, 25),
  ('shchuchinsk', 'Щучинск', 'Щучинск', 'Shchuchinsk', 'akmola_region', true, 26),
  ('konaev', 'Конаев', 'Қонаев', 'Konaev', 'almaty_region', true, 27),
  ('alatau', 'Алатау', 'Алатау', 'Alatau', 'almaty_region', true, 28),
  ('esik', 'Есик', 'Есік', 'Esik', 'almaty_region', true, 29),
  ('kaskelen', 'Каскелен', 'Қаскелең', 'Kaskelen', 'almaty_region', true, 30),
  ('talgar', 'Талгар', 'Талғар', 'Talgar', 'almaty_region', true, 31),
  ('atyrau', 'Атырау', 'Атырау', 'Atyrau', 'atyrau_region', true, 32),
  ('kulsary', 'Кульсары', 'Құлсары', 'Kulsary', 'atyrau_region', true, 33),
  ('oskemen', 'Усть-Каменогорск', 'Өскемен', 'Oskemen', 'east_kazakhstan_region', true, 34),
  ('altai', 'Алтай', 'Алтай', 'Altai', 'east_kazakhstan_region', true, 35),
  ('zaysan', 'Зайсан', 'Зайсан', 'Zaysan', 'east_kazakhstan_region', true, 36),
  ('ridder', 'Риддер', 'Риддер', 'Ridder', 'east_kazakhstan_region', true, 37),
  ('serebryansk', 'Серебрянск', 'Серебрянск', 'Serebryansk', 'east_kazakhstan_region', true, 38),
  ('shemonaikha', 'Шемонаиха', 'Шемонаиха', 'Shemonaikha', 'east_kazakhstan_region', true, 39),
  ('taraz', 'Тараз', 'Тараз', 'Taraz', 'zhambyl_region', true, 40),
  ('zhanatas', 'Жанатас', 'Жаңатас', 'Zhanatas', 'zhambyl_region', true, 41),
  ('karatau', 'Каратау', 'Қаратау', 'Karatau', 'zhambyl_region', true, 42),
  ('shu', 'Шу', 'Шу', 'Shu', 'zhambyl_region', true, 43),
  ('taldykorgan', 'Талдыкорган', 'Талдықорған', 'Taldykorgan', 'zhetisu_region', true, 44),
  ('zharkent', 'Жаркент', 'Жаркент', 'Zharkent', 'zhetisu_region', true, 45),
  ('sarkand', 'Сарканд', 'Сарқан', 'Sarkand', 'zhetisu_region', true, 46),
  ('tekeli', 'Текели', 'Текелі', 'Tekeli', 'zhetisu_region', true, 47),
  ('usharal', 'Ушарал', 'Үшарал', 'Usharal', 'zhetisu_region', true, 48),
  ('ushtobe', 'Уштобе', 'Үштөбе', 'Ushtobe', 'zhetisu_region', true, 49),
  ('oral', 'Уральск', 'Орал', 'Oral', 'west_kazakhstan_region', true, 50),
  ('aksai', 'Аксай', 'Ақсай', 'Aksai', 'west_kazakhstan_region', true, 51),
  ('karaganda', 'Караганда', 'Қарағанды', 'Karaganda', 'karaganda_region', true, 52),
  ('abai', 'Абай', 'Абай', 'Abai', 'karaganda_region', true, 53),
  ('balkhash', 'Балхаш', 'Балқаш', 'Balkhash', 'karaganda_region', true, 54),
  ('karkaraly', 'Каркаралинск', 'Қарқаралы', 'Karkaraly', 'karaganda_region', true, 55),
  ('priozersk', 'Приозёрск', 'Приозерск', 'Priozersk', 'karaganda_region', true, 56),
  ('saran', 'Сарань', 'Саран', 'Saran', 'karaganda_region', true, 57),
  ('temirtau', 'Темиртау', 'Теміртау', 'Temirtau', 'karaganda_region', true, 58),
  ('shakhtinsk', 'Шахтинск', 'Шахтинск', 'Shakhtinsk', 'karaganda_region', true, 59),
  ('kostanay', 'Костанай', 'Қостанай', 'Kostanay', 'kostanay_region', true, 60),
  ('arkalyk', 'Аркалык', 'Арқалық', 'Arkalyk', 'kostanay_region', true, 61),
  ('zhitikara', 'Житикара', 'Жітіқара', 'Zhitikara', 'kostanay_region', true, 62),
  ('lisakovsk', 'Лисаковск', 'Лисаков', 'Lisakovsk', 'kostanay_region', true, 63),
  ('rudny', 'Рудный', 'Рудный', 'Rudny', 'kostanay_region', true, 64),
  ('tobyl', 'Тобыл', 'Тобыл', 'Tobyl', 'kostanay_region', true, 65),
  ('kyzylorda', 'Кызылорда', 'Қызылорда', 'Kyzylorda', 'kyzylorda_region', true, 66),
  ('aral', 'Аральск', 'Арал', 'Aral', 'kyzylorda_region', true, 67),
  ('baikonur', 'Байконур', 'Байқоңыр', 'Baikonur', 'kyzylorda_region', true, 68),
  ('kazaly', 'Казалинск', 'Қазалы', 'Kazaly', 'kyzylorda_region', true, 69),
  ('aktau', 'Актау', 'Ақтау', 'Aktau', 'mangystau_region', true, 70),
  ('zhanaozen', 'Жанаозен', 'Жаңаөзен', 'Zhanaozen', 'mangystau_region', true, 71),
  ('fort_shevchenko', 'Форт-Шевченко', 'Форт-Шевченко', 'Fort-Shevchenko', 'mangystau_region', true, 72),
  ('pavlodar', 'Павлодар', 'Павлодар', 'Pavlodar', 'pavlodar_region', true, 73),
  ('aksu', 'Аксу', 'Ақсу', 'Aksu', 'pavlodar_region', true, 74),
  ('ekibastuz', 'Экибастуз', 'Екібастұз', 'Ekibastuz', 'pavlodar_region', true, 75),
  ('petropavl', 'Петропавловск', 'Петропавл', 'Petropavl', 'north_kazakhstan_region', true, 76),
  ('bulaevo', 'Булаево', 'Булаев', 'Bulaevo', 'north_kazakhstan_region', true, 77),
  ('mamlyutka', 'Мамлютка', 'Мамлют', 'Mamlyutka', 'north_kazakhstan_region', true, 78),
  ('sergeevka', 'Сергеевка', 'Сергеев', 'Sergeevka', 'north_kazakhstan_region', true, 79),
  ('tayynsha', 'Тайынша', 'Тайынша', 'Tayynsha', 'north_kazakhstan_region', true, 80),
  ('turkistan', 'Туркестан', 'Түркістан', 'Turkistan', 'turkistan_region', true, 81),
  ('arys', 'Арыс', 'Арыс', 'Arys', 'turkistan_region', true, 82),
  ('zhetisay', 'Жетысай', 'Жетісай', 'Zhetisay', 'turkistan_region', true, 83),
  ('kentau', 'Кентау', 'Кентау', 'Kentau', 'turkistan_region', true, 84),
  ('lenger', 'Ленгер', 'Леңгер', 'Lenger', 'turkistan_region', true, 85),
  ('saryagash', 'Сарыагаш', 'Сарыағаш', 'Saryagash', 'turkistan_region', true, 86),
  ('shardara', 'Шардара', 'Шардара', 'Shardara', 'turkistan_region', true, 87),
  ('zhezkazgan', 'Жезказган', 'Жезқазған', 'Zhezkazgan', 'ulytau_region', true, 88),
  ('karazhal', 'Каражал', 'Қаражал', 'Karazhal', 'ulytau_region', true, 89),
  ('satpaev', 'Сатпаев', 'Сәтбаев', 'Satpaev', 'ulytau_region', true, 90)
ON CONFLICT (code) DO UPDATE SET region_code = EXCLUDED.region_code, sort = EXCLUDED.sort, served = true;

ALTER TABLE supplier_profiles DROP CONSTRAINT supplier_profiles_service_area_check;
ALTER TABLE supplier_profiles ADD CONSTRAINT supplier_profiles_service_area_check CHECK (service_area IN ('city', 'region', 'country'));

CREATE OR REPLACE FUNCTION rfq_request_matches(supplier uuid, request purchase_requests) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT public.rfq_company_blocked(request.buyer_company_id) AND NOT public.rfq_company_blocked(supplier)
    AND EXISTS (
      SELECT 1 FROM public.supplier_categories s JOIN public.rfq_categories c ON c.code = request.category_code
      WHERE s.company_id = supplier AND s.category_code IN (c.code, c.parent_code))
    AND EXISTS (
      SELECT 1 FROM public.companies sc LEFT JOIN public.supplier_profiles p ON p.company_id = sc.id
      WHERE sc.id = supplier AND (sc.city_code = request.city_code OR p.service_area = 'country'
        OR (p.service_area = 'region' AND EXISTS (SELECT 1 FROM public.cities own JOIN public.cities there ON there.region_code = own.region_code
            WHERE own.code = sc.city_code AND there.code = request.city_code))));
$$;

-- The place of the public feed is a city or a whole region.
CREATE OR REPLACE FUNCTION rfq_public_feed_all(category text, city text, before timestamptz, search text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(public.rfq_public_projection(p, false) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
  FROM (
    SELECT * FROM public.purchase_requests p
    WHERE p.status = 'open' AND p.visibility = 'feed'
      AND (category IS NULL OR p.category_code = category
           OR p.category_code IN (SELECT code FROM public.rfq_categories WHERE parent_code = category))
      AND (city IS NULL OR p.city_code = city
           OR p.city_code IN (SELECT code FROM public.cities WHERE region_code = city))
      AND (before IS NULL OR p.published_at < before)
      AND (search IS NULL OR NOT EXISTS (
        SELECT 1 FROM unnest(regexp_split_to_array(lower(btrim(search)), '\s+')) AS w(word)
        WHERE w.word <> ''
          AND NOT EXISTS (SELECT 1 FROM public.request_revisions r
                          WHERE r.request_id = p.id AND r.revision_no = p.current_revision AND strpos(lower(r.title), w.word) > 0)
          AND NOT EXISTS (SELECT 1 FROM public.request_items i
                          WHERE i.request_id = p.id AND i.revision_no = p.current_revision AND strpos(lower(i.name), w.word) > 0)))
      AND public.rfq_public_visible(p)
    ORDER BY p.published_at DESC, p.id
    LIMIT 100
  ) AS p;
$$;
