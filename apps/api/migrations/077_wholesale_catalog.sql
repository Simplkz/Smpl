-- TAP-058 (CR-001, W2-W5): Offerme Wholesale, part 1. Locations, a seller's goods, price lists, clients and file import.
-- Nothing here is reachable until the API runs with WHOLESALE_ENABLED=on. No table of the frozen Smpl marketplace is used.
-- Every table is closed to the application role; it calls the functions below, which check the company, the role and the owner.
-- Money: tiyn in bigint. Quantities: numeric(18,3) in the unit the goods are sold in (a box, a kilogram).
-- Error codes are those of the RFQ service: SM140 a bad field (DETAIL says why), SM141 a conflict, SM142 not found.

CREATE TABLE ws_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('store', 'warehouse')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  city_code text NOT NULL REFERENCES cities (code),
  address text CHECK (char_length(address) BETWEEN 3 AND 300),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ws_locations_company ON ws_locations (company_id) WHERE archived_at IS NULL;

CREATE TABLE ws_listings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  sku text NOT NULL CHECK (sku ~ '^[A-Z0-9][A-Z0-9._/-]{0,63}$'),
  gtin text CHECK (gtin ~ '^(\d{8}|\d{12}|\d{13}|\d{14})$'),
  brand text CHECK (char_length(brand) BETWEEN 1 AND 120),
  name_ru text NOT NULL CHECK (char_length(name_ru) BETWEEN 2 AND 200),
  name_kk text CHECK (char_length(name_kk) BETWEEN 2 AND 200),
  category_code text NOT NULL REFERENCES rfq_categories (code),
  sell_unit text NOT NULL REFERENCES rfq_units (code),
  pack_size numeric(18,3) NOT NULL DEFAULT 1 CHECK (pack_size > 0),
  base_unit text NOT NULL REFERENCES rfq_units (code),
  min_qty numeric(18,3) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  order_multiple numeric(18,3) NOT NULL DEFAULT 1 CHECK (order_multiple > 0),
  availability text NOT NULL CHECK (availability IN ('in_stock', 'to_order', 'unavailable')),
  availability_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (seller_company_id, sku),
  CHECK (mod(min_qty, order_multiple) = 0)
);
CREATE INDEX ws_listings_category ON ws_listings (category_code, name_ru, id) WHERE status = 'active';
CREATE INDEX ws_listings_gtin ON ws_listings (gtin) WHERE gtin IS NOT NULL;

CREATE TABLE ws_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (seller_company_id, id)
);
CREATE UNIQUE INDEX ws_groups_name ON ws_groups (seller_company_id, lower(name));

-- A client appears only by the buyer's own step (it asked for prices or sent a request), so a seller cannot look
-- companies up. The group and the contract price list are the seller's business and are never shown to the buyer.
CREATE TABLE ws_clients (
  seller_company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  buyer_company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  group_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (seller_company_id, buyer_company_id),
  FOREIGN KEY (seller_company_id, group_id) REFERENCES ws_groups (seller_company_id, id),
  CHECK (seller_company_id <> buyer_company_id)
);

CREATE TABLE ws_price_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('base', 'group', 'contract')),
  group_id uuid,
  buyer_company_id uuid,
  vat text NOT NULL CHECK (vat IN ('included', 'excluded', 'not_applicable')),
  valid_until date,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (seller_company_id, group_id) REFERENCES ws_groups (seller_company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (seller_company_id, buyer_company_id) REFERENCES ws_clients (seller_company_id, buyer_company_id) ON DELETE CASCADE,
  CHECK ((kind = 'group') = (group_id IS NOT NULL) AND (kind = 'contract') = (buyer_company_id IS NOT NULL))
);
CREATE UNIQUE INDEX ws_price_lists_base ON ws_price_lists (seller_company_id) WHERE kind = 'base' AND active;
CREATE UNIQUE INDEX ws_price_lists_group ON ws_price_lists (seller_company_id, group_id) WHERE kind = 'group' AND active;
CREATE UNIQUE INDEX ws_price_lists_contract ON ws_price_lists (seller_company_id, buyer_company_id) WHERE kind = 'contract' AND active;

CREATE TABLE ws_prices (
  list_id uuid NOT NULL REFERENCES ws_price_lists (id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES ws_listings (id) ON DELETE CASCADE,
  min_qty numeric(18,3) NOT NULL CHECK (min_qty > 0),
  price_minor bigint NOT NULL CHECK (price_minor BETWEEN 1 AND 1000000000000),
  PRIMARY KEY (list_id, listing_id, min_qty)
);
CREATE INDEX ws_prices_listing ON ws_prices (listing_id);

CREATE TABLE ws_terms (
  seller_company_id uuid PRIMARY KEY REFERENCES companies (id) ON DELETE CASCADE,
  min_total_minor bigint NOT NULL DEFAULT 0 CHECK (min_total_minor BETWEEN 0 AND 1000000000000),
  delivery boolean NOT NULL,
  pickup boolean NOT NULL,
  city_codes text[] NOT NULL DEFAULT '{}',
  weekdays smallint[] NOT NULL DEFAULT '{1,2,3,4,5}',
  cutoff time,
  note text CHECK (char_length(note) BETWEEN 1 AND 500),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (delivery OR pickup)
);

-- What each import changed, so that it can be undone while nobody has touched the goods since.
CREATE TABLE ws_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  digest bytea NOT NULL CHECK (octet_length(digest) = 32),
  created_count integer NOT NULL,
  updated_count integer NOT NULL,
  skipped_count integer NOT NULL,
  before jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz
);
CREATE INDEX ws_imports_seller ON ws_imports (seller_company_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ws_locations', 'ws_listings', 'ws_groups', 'ws_clients', 'ws_price_lists', 'ws_prices', 'ws_terms', 'ws_imports'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, smpl_app', t);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', t || '_owner', t);
  END LOOP;
END;
$$;

-- companies is closed even to the owner; only the two functions with this setting read names and roles of other companies.
CREATE POLICY companies_wholesale ON companies FOR SELECT TO CURRENT_USER USING (current_setting('smpl.wholesale', true) = 'on');

-- ---------- helpers ----------

-- The acting company on one side of the trade, not blocked, with a role that may do it.
CREATE FUNCTION ws_side(side text, permission text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := CASE side WHEN 'seller' THEN public.rfq_supplier_company() ELSE public.rfq_buyer_company() END;
BEGIN
  PERFORM public.rfq_require(company, permission);
  RETURN company;
END;
$$;

-- Asked before an uploaded file is opened.
CREATE FUNCTION ws_may_sell() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.ws_side('seller', 'sell') IS NOT NULL $$;

CREATE FUNCTION ws_today() RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT (now() AT TIME ZONE 'Asia/Aqtobe')::date $$;

-- GTIN-8, 12, 13 or 14 with a right check digit.
CREATE FUNCTION ws_gtin_ok(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT value ~ '^(\d{8}|\d{12}|\d{13}|\d{14})$' AND (
    SELECT sum(substr(reverse(value), n, 1)::integer * CASE WHEN n % 2 = 0 THEN 3 ELSE 1 END) % 10 = 0
    FROM generate_series(1, length(value)) AS n);
$$;

-- A quantity as text ("12", "2.5"), no finer than its unit allows.
CREATE FUNCTION ws_form_qty(form jsonb, key text, unit text, fallback numeric) RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  value numeric;
BEGIN
  IF form->key IS NULL OR jsonb_typeof(form->key) = 'null' THEN
    IF fallback IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = key, DETAIL = 'required'; END IF;
    RETURN fallback;
  END IF;
  IF jsonb_typeof(form->key) <> 'string' OR form->>key !~ '^\d{1,9}(\.\d{1,3})?$' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = key, DETAIL = 'number';
  END IF;
  value := (form->>key)::numeric;
  IF value <= 0 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = key, DETAIL = 'number'; END IF;
  IF value <> round(value, (SELECT u.scale FROM public.rfq_units u WHERE u.code = unit)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = key, DETAIL = 'whole';
  END IF;
  RETURN value;
END;
$$;

CREATE FUNCTION ws_category_open(category text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.rfq_categories c LEFT JOIN public.rfq_categories p ON p.code = c.parent_code
    WHERE c.code = category AND c.active AND c.status = 'ALLOWED' AND c.kind = 'goods'
      AND (p.code IS NULL OR (p.active AND p.status = 'ALLOWED')));
$$;

-- What a buyer is told about a seller and the other way round: no contacts, no BIN.
CREATE FUNCTION ws_party(company uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.wholesale = 'on'
AS $$
  SELECT jsonb_build_object('id', c.id, 'name', coalesce(c.commercial_name, c.legal_name), 'cityCode', c.city_code,
    'verified', c.verification_status = 'approved')
  FROM public.companies c WHERE c.id = company;
$$;

-- ---------- locations and terms ----------

CREATE FUNCTION ws_locations_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'kind', l.kind, 'name', l.name, 'cityCode', l.city_code,
    'address', l.address) ORDER BY l.created_at, l.id), '[]'::jsonb)
    FROM public.ws_locations l WHERE l.company_id = company AND l.archived_at IS NULL);
END;
$$;

CREATE FUNCTION ws_location_save(target uuid, form jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  place public.ws_locations%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(company, 'members');
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-locations:' || company, 0));
  place.kind := public.rfq_form_choice(form, 'kind', ARRAY['store', 'warehouse'], 'store');
  place.name := public.rfq_form_text(form, 'name', 'name', 1, 120, true);
  place.address := public.rfq_form_text(form, 'address', 'address', 3, 300, false);
  place.city_code := form->>'cityCode';
  IF NOT EXISTS (SELECT 1 FROM public.cities c WHERE c.code = place.city_code AND c.served) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'cityCode';
  END IF;
  IF target IS NULL THEN
    IF (SELECT count(*) FROM public.ws_locations l WHERE l.company_id = company AND l.archived_at IS NULL) >= 100 THEN
      RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'too_many_locations';
    END IF;
    INSERT INTO public.ws_locations (company_id, kind, name, city_code, address)
    VALUES (company, place.kind, place.name, place.city_code, place.address) RETURNING id INTO target;
  ELSE
    UPDATE public.ws_locations SET kind = place.kind, name = place.name, city_code = place.city_code, address = place.address
    WHERE id = target AND company_id = company AND archived_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Location not found'; END IF;
  END IF;
  RETURN target;
END;
$$;

CREATE FUNCTION ws_location_archive(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'members');
  UPDATE public.ws_locations SET archived_at = now() WHERE id = target AND company_id = company AND archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Location not found'; END IF;
END;
$$;

CREATE FUNCTION ws_terms_json(seller uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('minTotalMinor', t.min_total_minor::text, 'delivery', t.delivery, 'pickup', t.pickup, 'cityCodes', t.city_codes,
    'weekdays', t.weekdays, 'cutoff', to_char(t.cutoff, 'HH24:MI'), 'note', t.note, 'updatedAt', t.updated_at,
    'earliestDate', public.ws_today() + CASE WHEN t.cutoff IS NOT NULL AND (now() AT TIME ZONE 'Asia/Aqtobe')::time > t.cutoff THEN 2 ELSE 1 END)
  FROM public.ws_terms t WHERE t.seller_company_id = seller;
$$;

CREATE FUNCTION ws_my_terms() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.ws_terms_json(public.ws_side('seller', 'read')) $$;

CREATE FUNCTION ws_terms_save(form jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'members');
  cities text[];
  days smallint[];
  t public.ws_terms%ROWTYPE;
BEGIN
  t.min_total_minor := public.rfq_form_money(form, 'minTotalMinor', 'minTotalMinor', 0);
  IF t.min_total_minor > 1000000000000 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'minTotalMinor'; END IF;
  t.delivery := public.rfq_form_flag(form, 'delivery', 'delivery', false);
  t.pickup := public.rfq_form_flag(form, 'pickup', 'pickup', false);
  IF NOT (t.delivery OR t.pickup) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'delivery'; END IF;
  t.note := public.rfq_form_text(form, 'note', 'note', 1, 500, false);
  IF jsonb_typeof(form->'cityCodes') IS DISTINCT FROM 'array' OR jsonb_typeof(form->'weekdays') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = CASE WHEN jsonb_typeof(form->'cityCodes') = 'array' THEN 'weekdays' ELSE 'cityCodes' END;
  END IF;
  SELECT coalesce(array_agg(DISTINCT x), '{}') INTO cities FROM jsonb_array_elements_text(form->'cityCodes') x;
  IF EXISTS (SELECT 1 FROM unnest(cities) x WHERE NOT EXISTS (SELECT 1 FROM public.cities c WHERE c.code = x AND c.served)) OR (t.delivery AND cities = '{}') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'cityCodes';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(form->'weekdays') x WHERE x !~ '^[1-7]$') OR jsonb_array_length(form->'weekdays') = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'weekdays';
  END IF;
  SELECT array_agg(DISTINCT x::smallint ORDER BY x::smallint) INTO days FROM jsonb_array_elements_text(form->'weekdays') x;
  IF nullif(form->>'cutoff', '') IS NOT NULL THEN
    IF form->>'cutoff' !~ '^([01]\d|2[0-3]):[0-5]\d$' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'cutoff'; END IF;
    t.cutoff := (form->>'cutoff')::time;
  END IF;
  INSERT INTO public.ws_terms (seller_company_id, min_total_minor, delivery, pickup, city_codes, weekdays, cutoff, note)
  VALUES (seller, t.min_total_minor, t.delivery, t.pickup, cities, days, t.cutoff, t.note)
  ON CONFLICT (seller_company_id) DO UPDATE SET min_total_minor = EXCLUDED.min_total_minor, delivery = EXCLUDED.delivery, pickup = EXCLUDED.pickup,
    city_codes = EXCLUDED.city_codes, weekdays = EXCLUDED.weekdays, cutoff = EXCLUDED.cutoff, note = EXCLUDED.note, updated_at = now();
  RETURN public.ws_terms_json(seller);
END;
$$;

-- ---------- goods ----------

CREATE FUNCTION ws_listing_json(g ws_listings) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', g.id, 'sku', g.sku, 'gtin', g.gtin, 'brand', g.brand, 'nameRu', g.name_ru, 'nameKk', g.name_kk,
    'categoryCode', g.category_code, 'sellUnit', g.sell_unit, 'packSize', public.rfq_qty_text(g.pack_size), 'baseUnit', g.base_unit,
    'minQty', public.rfq_qty_text(g.min_qty), 'orderMultiple', public.rfq_qty_text(g.order_multiple),
    'availability', g.availability, 'availabilityAt', g.availability_at);
$$;

CREATE FUNCTION ws_tiers_json(list uuid, listing uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('minQty', public.rfq_qty_text(p.min_qty), 'priceMinor', p.price_minor::text) ORDER BY p.min_qty), '[]'::jsonb)
  FROM public.ws_prices p WHERE p.list_id = list AND p.listing_id = listing;
$$;

-- Creates or changes one listing of the seller. A field that is absent keeps its value on a change.
CREATE FUNCTION ws_listing_write(seller uuid, target uuid, form jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  old public.ws_listings%ROWTYPE;
  g public.ws_listings%ROWTYPE;
  item jsonb := form;
  part text;
BEGIN
  IF target IS NOT NULL THEN
    SELECT * INTO old FROM public.ws_listings WHERE id = target AND seller_company_id = seller FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
    item := public.ws_listing_json(old) || jsonb_build_object('status', old.status) || form;
  END IF;
  g.sku := upper(btrim(coalesce(item->>'sku', '')));
  IF g.sku !~ '^[A-Z0-9][A-Z0-9._/-]{0,63}$' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'sku'; END IF;
  g.gtin := nullif(btrim(coalesce(item->>'gtin', '')), '');
  IF g.gtin IS NOT NULL AND NOT public.ws_gtin_ok(g.gtin) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'gtin'; END IF;
  g.brand := public.rfq_form_text(item, 'brand', 'brand', 1, 120, false);
  g.name_ru := public.rfq_form_text(item, 'nameRu', 'nameRu', 2, 200, true);
  g.name_kk := public.rfq_form_text(item, 'nameKk', 'nameKk', 2, 200, false);
  IF public.rfq_text_verdict(concat_ws(' ', g.name_ru, g.name_kk, g.brand)) <> 'ok' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'nameRu', DETAIL = 'restricted';
  END IF;
  g.category_code := item->>'categoryCode';
  IF g.category_code IS NULL OR NOT public.ws_category_open(g.category_code) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categoryCode', DETAIL = 'closed';
  END IF;
  FOREACH part IN ARRAY ARRAY['sellUnit', 'baseUnit'] LOOP
    IF NOT EXISTS (SELECT 1 FROM public.rfq_units u WHERE u.code = item->>part AND u.code NOT IN ('job', 'hour')) THEN
      IF part = 'baseUnit' AND item->>part IS NULL THEN item := item || jsonb_build_object('baseUnit', item->>'sellUnit'); CONTINUE; END IF;
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = part;
    END IF;
  END LOOP;
  g.sell_unit := item->>'sellUnit';
  g.base_unit := item->>'baseUnit';
  g.pack_size := public.ws_form_qty(item, 'packSize', g.base_unit, 1);
  IF g.sell_unit = g.base_unit AND g.pack_size <> 1 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'packSize', DETAIL = 'same_unit'; END IF;
  g.order_multiple := public.ws_form_qty(item, 'orderMultiple', g.sell_unit, 1);
  g.min_qty := public.ws_form_qty(item, 'minQty', g.sell_unit, g.order_multiple);
  IF mod(g.min_qty, g.order_multiple) <> 0 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'minQty', DETAIL = 'multiple'; END IF;
  g.availability := public.rfq_form_choice(item, 'availability', ARRAY['in_stock', 'to_order', 'unavailable'], 'to_order');
  g.status := public.rfq_form_choice(item, 'status', ARRAY['active', 'archived'], 'active');

  IF EXISTS (SELECT 1 FROM public.ws_listings x WHERE x.seller_company_id = seller AND x.sku = g.sku AND x.id IS DISTINCT FROM target) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'sku_taken';
  END IF;
  IF target IS NULL THEN
    INSERT INTO public.ws_listings (seller_company_id, sku, gtin, brand, name_ru, name_kk, category_code, sell_unit, pack_size, base_unit,
      min_qty, order_multiple, availability, status)
    VALUES (seller, g.sku, g.gtin, g.brand, g.name_ru, g.name_kk, g.category_code, g.sell_unit, g.pack_size, g.base_unit,
      g.min_qty, g.order_multiple, g.availability, g.status) RETURNING id INTO target;
  ELSE
    UPDATE public.ws_listings SET sku = g.sku, gtin = g.gtin, brand = g.brand, name_ru = g.name_ru, name_kk = g.name_kk,
      category_code = g.category_code, sell_unit = g.sell_unit, pack_size = g.pack_size, base_unit = g.base_unit, min_qty = g.min_qty,
      order_multiple = g.order_multiple, availability = g.availability, status = g.status,
      availability_at = CASE WHEN form ? 'availability' THEN now() ELSE availability_at END, version = version + 1, updated_at = now()
    WHERE id = target;
  END IF;
  RETURN target;
END;
$$;

CREATE FUNCTION ws_base_list(seller uuid, vat_mode text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  list uuid;
BEGIN
  SELECT id INTO list FROM public.ws_price_lists WHERE seller_company_id = seller AND kind = 'base' AND active;
  IF list IS NULL THEN
    IF vat_mode IS NULL OR vat_mode NOT IN ('included', 'excluded', 'not_applicable') THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'vat', DETAIL = 'required';
    END IF;
    INSERT INTO public.ws_price_lists (seller_company_id, kind, vat) VALUES (seller, 'base', vat_mode) RETURNING id INTO list;
  END IF;
  RETURN list;
END;
$$;

-- Replaces the price steps of one listing in one list. An empty array takes the listing out of the list.
CREATE FUNCTION ws_prices_write(list uuid, listing public.ws_listings, tiers jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  tier jsonb;
  amount bigint;
BEGIN
  IF jsonb_typeof(tiers) IS DISTINCT FROM 'array' OR jsonb_array_length(tiers) > 10 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'tiers';
  END IF;
  DELETE FROM public.ws_prices WHERE list_id = list AND listing_id = listing.id;
  FOR tier IN SELECT * FROM jsonb_array_elements(tiers) LOOP
    IF jsonb_typeof(tier) <> 'object' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'tiers'; END IF;
    amount := public.rfq_form_money(tier, 'priceMinor', 'price', 1);
    IF amount > 1000000000000 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'price'; END IF;
    INSERT INTO public.ws_prices (list_id, listing_id, min_qty, price_minor)
    VALUES (list, listing.id, public.ws_form_qty(tier, 'minQty', listing.sell_unit, listing.min_qty), amount)
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'tiers', DETAIL = 'repeated'; END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION ws_listing_save(target uuid, form jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'sell');
  g public.ws_listings%ROWTYPE;
BEGIN
  -- Changes of one seller's goods and prices go one at a time; the sending of a request holds this lock shared.
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-goods:' || seller, 0));
  IF target IS NULL THEN
    IF (SELECT count(*) FROM public.ws_listings WHERE seller_company_id = seller) >= 20000 THEN
      RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'too_many_listings';
    END IF;
  END IF;
  target := public.ws_listing_write(seller, target, form - 'basePriceMinor' - 'vat');
  IF form ? 'basePriceMinor' THEN
    SELECT * INTO g FROM public.ws_listings WHERE id = target;
    PERFORM public.ws_prices_write(public.ws_base_list(seller, form->>'vat'), g,
      jsonb_build_array(jsonb_build_object('priceMinor', form->'basePriceMinor')));
  END IF;
  RETURN target;
END;
$$;

CREATE FUNCTION ws_my_listings(wanted text, search text, page integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'read');
  base uuid := (SELECT id FROM public.ws_price_lists WHERE seller_company_id = seller AND kind = 'base' AND active);
  needle text := '%' || replace(replace(replace(lower(btrim(coalesce(search, ''))), '\', '\\'), '%', '\%'), '_', '\_') || '%';
BEGIN
  RETURN (SELECT jsonb_build_object('total', coalesce(max(x.total), 0), 'items', coalesce(jsonb_agg(public.ws_listing_json(x.g)
      || jsonb_build_object('status', (x.g).status, 'basePrices', public.ws_tiers_json(base, (x.g).id)) ORDER BY (x.g).name_ru, (x.g).id), '[]'::jsonb))
    FROM (SELECT g, count(*) OVER () AS total FROM public.ws_listings g WHERE g.seller_company_id = seller AND g.status = wanted
      AND lower(concat_ws(' ', g.name_ru, g.name_kk, g.brand, g.sku, g.gtin)) LIKE needle
      ORDER BY g.name_ru, g.id LIMIT 50 OFFSET page * 50) x);
END;
$$;

-- ---------- clients, groups, price lists ----------

CREATE FUNCTION ws_group_save(target uuid, form jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'sell');
  title text := public.rfq_form_text(form, 'name', 'name', 1, 80, true);
BEGIN
  IF EXISTS (SELECT 1 FROM public.ws_groups WHERE seller_company_id = seller AND lower(name) = lower(title) AND id IS DISTINCT FROM target) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'name_taken';
  END IF;
  IF target IS NULL THEN
    INSERT INTO public.ws_groups (seller_company_id, name) VALUES (seller, title) RETURNING id INTO target;
  ELSE
    UPDATE public.ws_groups SET name = title WHERE id = target AND seller_company_id = seller;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Group not found'; END IF;
  END IF;
  RETURN target;
END;
$$;

CREATE FUNCTION ws_my_clients() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'read');
BEGIN
  RETURN jsonb_build_object(
    'groups', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) ORDER BY g.name), '[]'::jsonb) FROM public.ws_groups g WHERE g.seller_company_id = seller),
    'clients', (SELECT coalesce(jsonb_agg(public.ws_party(c.buyer_company_id) || jsonb_build_object('groupId', c.group_id, 'since', c.created_at,
        'priceListId', (SELECT l.id FROM public.ws_price_lists l WHERE l.seller_company_id = seller AND l.buyer_company_id = c.buyer_company_id AND l.active))
        ORDER BY c.created_at DESC, c.buyer_company_id), '[]'::jsonb)
      FROM (SELECT * FROM public.ws_clients WHERE seller_company_id = seller ORDER BY created_at DESC LIMIT 500) c));
END;
$$;

CREATE FUNCTION ws_client_group(buyer uuid, wanted uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'sell');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-goods:' || seller, 0));
  IF wanted IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ws_groups WHERE id = wanted AND seller_company_id = seller) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Group not found';
  END IF;
  UPDATE public.ws_clients SET group_id = wanted WHERE seller_company_id = seller AND buyer_company_id = buyer;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Client not found'; END IF;
END;
$$;

-- The buyer asks a seller for its own prices: from now on the seller sees it among its clients.
CREATE FUNCTION ws_introduce(seller uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
BEGIN
  IF seller = buyer OR public.rfq_company_blocked(seller)
     OR NOT EXISTS (SELECT 1 FROM public.ws_listings g WHERE g.seller_company_id = seller AND g.status = 'active') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  INSERT INTO public.ws_clients (seller_company_id, buyer_company_id) VALUES (seller, buyer) ON CONFLICT DO NOTHING;
END;
$$;

CREATE FUNCTION ws_my_price_lists() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'read');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'kind', l.kind, 'groupId', l.group_id, 'buyerId', l.buyer_company_id,
      'vat', l.vat, 'validUntil', l.valid_until, 'expired', l.valid_until < public.ws_today(),
      'listings', (SELECT count(DISTINCT p.listing_id) FROM public.ws_prices p WHERE p.list_id = l.id)) ORDER BY l.created_at, l.id), '[]'::jsonb)
    FROM public.ws_price_lists l WHERE l.seller_company_id = seller AND l.active);
END;
$$;

-- Opens a price list, or changes the VAT mark and the last day of the one that is already open for the same group or client.
CREATE FUNCTION ws_price_list_save(form jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'sell');
  l public.ws_price_lists%ROWTYPE;
  target uuid;
BEGIN
  l.kind := public.rfq_form_choice(form, 'kind', ARRAY['base', 'group', 'contract'], NULL);
  l.vat := public.rfq_form_choice(form, 'vat', ARRAY['included', 'excluded', 'not_applicable'], NULL);
  IF l.kind IS NULL OR l.vat IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = CASE WHEN l.kind IS NULL THEN 'kind' ELSE 'vat' END; END IF;
  IF nullif(form->>'validUntil', '') IS NOT NULL THEN
    IF NOT pg_input_is_valid(form->>'validUntil', 'date') OR form->>'validUntil' !~ '^\d{4}-\d\d-\d\d$' OR (form->>'validUntil')::date < public.ws_today() THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'validUntil';
    END IF;
    l.valid_until := (form->>'validUntil')::date;
  END IF;
  IF l.kind <> 'base' AND NOT pg_input_is_valid(coalesce(form->>'targetId', ''), 'uuid') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'targetId';
  END IF;
  IF l.kind = 'group' THEN
    l.group_id := (form->>'targetId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.ws_groups WHERE id = l.group_id AND seller_company_id = seller) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Group not found';
    END IF;
  ELSIF l.kind = 'contract' THEN
    l.buyer_company_id := (form->>'targetId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.ws_clients WHERE seller_company_id = seller AND buyer_company_id = l.buyer_company_id) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Client not found';
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-goods:' || seller, 0));
  SELECT id INTO target FROM public.ws_price_lists x WHERE x.seller_company_id = seller AND x.active AND x.kind = l.kind
    AND x.group_id IS NOT DISTINCT FROM l.group_id AND x.buyer_company_id IS NOT DISTINCT FROM l.buyer_company_id;
  IF target IS NULL THEN
    INSERT INTO public.ws_price_lists (seller_company_id, kind, group_id, buyer_company_id, vat, valid_until)
    VALUES (seller, l.kind, l.group_id, l.buyer_company_id, l.vat, l.valid_until) RETURNING id INTO target;
  ELSE
    UPDATE public.ws_price_lists SET vat = l.vat, valid_until = l.valid_until WHERE id = target;
  END IF;
  RETURN target;
END;
$$;

-- Prices of up to 500 listings in one list. Tells which of them came out dearer than the base price.
CREATE FUNCTION ws_set_prices(list uuid, items jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'sell');
  l public.ws_price_lists%ROWTYPE;
  g public.ws_listings%ROWTYPE;
  item jsonb;
  touched uuid[] := '{}';
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-goods:' || seller, 0));
  SELECT * INTO l FROM public.ws_price_lists WHERE id = list AND seller_company_id = seller AND active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Price list not found'; END IF;
  IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items';
  END IF;
  FOR item IN SELECT * FROM jsonb_array_elements(items) LOOP
    IF jsonb_typeof(item) <> 'object' OR NOT pg_input_is_valid(coalesce(item->>'listingId', ''), 'uuid') THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'listingId';
    END IF;
    SELECT * INTO g FROM public.ws_listings WHERE id = (item->>'listingId')::uuid AND seller_company_id = seller FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
    PERFORM public.ws_prices_write(list, g, item->'tiers');
    UPDATE public.ws_listings SET version = version + 1, updated_at = now() WHERE id = g.id;
    touched := touched || g.id;
  END LOOP;
  RETURN jsonb_build_object('saved', cardinality(touched), 'aboveBase', (
    SELECT coalesce(jsonb_agg(DISTINCT p.listing_id), '[]'::jsonb) FROM public.ws_prices p
    CROSS JOIN LATERAL (SELECT b.price_minor FROM public.ws_prices b JOIN public.ws_price_lists x ON x.id = b.list_id
      WHERE x.seller_company_id = seller AND x.kind = 'base' AND x.active AND b.listing_id = p.listing_id AND b.min_qty <= p.min_qty
      ORDER BY b.min_qty DESC LIMIT 1) base
    WHERE p.list_id = list AND l.kind <> 'base' AND p.listing_id = ANY (touched) AND p.price_minor > base.price_minor));
END;
$$;

CREATE FUNCTION ws_list_prices(list uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'read');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ws_price_lists WHERE id = list AND seller_company_id = seller AND active) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Price list not found';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('listingId', g.id, 'sku', g.sku, 'nameRu', g.name_ru, 'tiers', public.ws_tiers_json(list, g.id))
      ORDER BY g.name_ru, g.id), '[]'::jsonb)
    FROM (SELECT * FROM public.ws_listings x WHERE x.seller_company_id = seller
      AND EXISTS (SELECT 1 FROM public.ws_prices p WHERE p.list_id = list AND p.listing_id = x.id) ORDER BY x.name_ru, x.id LIMIT 500) g);
END;
$$;

-- ---------- the price a buyer gets ----------

-- The only place that decides a price: the client's contract list, then its group, then the base list. The first list that
-- has the goods for this quantity wins, even if another one is cheaper; inside a list the highest step reached applies.
CREATE FUNCTION ws_price(listing uuid, buyer uuid, qty numeric) RETURNS TABLE (kind text, price_minor bigint, vat text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT l.kind, p.price_minor, l.vat
  FROM public.ws_listings g
  JOIN public.ws_price_lists l ON l.seller_company_id = g.seller_company_id AND l.active AND (l.valid_until IS NULL OR l.valid_until >= public.ws_today())
  JOIN public.ws_prices p ON p.list_id = l.id AND p.listing_id = g.id AND p.min_qty <= qty
  LEFT JOIN public.ws_clients c ON c.seller_company_id = g.seller_company_id AND c.buyer_company_id = buyer
  WHERE g.id = listing AND (l.kind = 'base' OR (l.kind = 'contract' AND l.buyer_company_id = buyer) OR (l.kind = 'group' AND l.group_id = c.group_id))
  ORDER BY CASE l.kind WHEN 'contract' THEN 1 WHEN 'group' THEN 2 ELSE 3 END, p.min_qty DESC
  LIMIT 1;
$$;

CREATE FUNCTION ws_seller_open(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.wholesale = 'on'
AS $$ SELECT NOT public.rfq_company_blocked(seller) AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = seller AND c.is_supplier) $$;

-- Goods a buyer may see now: active, of an open category and of a seller that is not blocked.
CREATE FUNCTION ws_visible(g ws_listings, buyer uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.status = 'active' AND g.seller_company_id <> buyer AND public.ws_category_open(g.category_code) AND public.ws_seller_open(g.seller_company_id);
$$;

-- "Your price" or "base price" is all the buyer learns: neither the list, nor the group, nor what others pay.
CREATE FUNCTION ws_offer_json(g ws_listings, buyer uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.ws_listing_json(g) || jsonb_build_object('seller', public.ws_party(g.seller_company_id),
    'steps', (SELECT coalesce(jsonb_agg(jsonb_build_object('minQty', public.rfq_qty_text(s.q), 'priceMinor', p.price_minor::text,
        'perBaseMinor', round(p.price_minor / g.pack_size)::text, 'own', p.kind <> 'base', 'vat', p.vat) ORDER BY s.q), '[]'::jsonb)
      FROM (SELECT g.min_qty AS q UNION SELECT x.min_qty FROM public.ws_prices x JOIN public.ws_price_lists l ON l.id = x.list_id AND l.active AND (l.valid_until IS NULL OR l.valid_until >= public.ws_today())
          LEFT JOIN public.ws_clients c ON c.seller_company_id = l.seller_company_id AND c.buyer_company_id = buyer
        WHERE x.listing_id = g.id AND x.min_qty > g.min_qty
          AND (l.kind = 'base' OR l.buyer_company_id = buyer OR l.group_id = c.group_id)) s
      CROSS JOIN LATERAL public.ws_price(g.id, buyer, s.q) p));
$$;

CREATE FUNCTION ws_catalog(form jsonb, page integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'read');
  needle text := '%' || replace(replace(replace(lower(btrim(coalesce(form->>'q', ''))), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  shop uuid := nullif(form->>'seller', '')::uuid;
  -- The rules of ws_visible, worked out once per category and seller and not for every row.
  open_categories text[] := ARRAY(SELECT c.code FROM public.rfq_categories c WHERE public.ws_category_open(c.code)
    AND (form->>'category' IS NULL OR form->>'category' IN (c.code, c.parent_code)));
  sellers uuid[] := ARRAY(SELECT x.id FROM (SELECT DISTINCT l.seller_company_id AS id FROM public.ws_listings l WHERE l.status = 'active') x
    WHERE x.id <> buyer AND (shop IS NULL OR x.id = shop) AND public.ws_seller_open(x.id));
BEGIN
  RETURN (SELECT jsonb_build_object('total', coalesce(max(x.total), 0), 'items', coalesce(jsonb_agg(public.ws_offer_json(x.g, buyer) ORDER BY (x.g).name_ru, (x.g).id), '[]'::jsonb))
    FROM (SELECT g, count(*) OVER () AS total FROM public.ws_listings g
      WHERE g.status = 'active' AND g.category_code = ANY (open_categories) AND g.seller_company_id = ANY (sellers)
        AND (form->>'availability' IS NULL OR g.availability = form->>'availability')
        AND (form->>'gtin' IS NULL OR g.gtin = form->>'gtin')
        AND lower(concat_ws(' ', g.name_ru, g.name_kk, g.brand, g.sku, g.gtin)) LIKE needle
      ORDER BY g.name_ru, g.id LIMIT 24 OFFSET page * 24) x);
END;
$$;

CREATE FUNCTION ws_catalog_item(listing uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'read');
  g public.ws_listings%ROWTYPE;
BEGIN
  SELECT * INTO g FROM public.ws_listings WHERE id = listing;
  IF NOT FOUND OR NOT public.ws_visible(g, buyer) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
  RETURN public.ws_offer_json(g, buyer) || jsonb_build_object('terms', public.ws_terms_json(g.seller_company_id),
    -- The same goods of other sellers, only by an equal GTIN: a similar name proves nothing.
    'sameGoods', (SELECT coalesce(jsonb_agg(public.ws_offer_json(x, buyer) ORDER BY x.id), '[]'::jsonb) FROM (
      SELECT * FROM public.ws_listings o WHERE g.gtin IS NOT NULL AND o.gtin = g.gtin AND o.id <> g.id AND public.ws_visible(o, buyer) ORDER BY o.id LIMIT 20) x));
END;
$$;

-- ---------- import ----------

-- Rows: [{row, item: {...the fields of a listing, basePriceMinor}}]. A row changes the goods with the same SKU or adds them.
-- With errors nothing is written unless the seller said to skip the bad rows. The preview does the same work and takes it back
-- (the WS000 block), so it cannot differ from the import.
CREATE FUNCTION ws_import(rows jsonb, file_digest bytea, vat_mode text, skip_errors boolean, preview boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'sell');
  list uuid;
  entry jsonb;
  old public.ws_listings%ROWTYPE;
  g public.ws_listings%ROWTYPE;
  known boolean;
  target uuid;
  before jsonb := '[]'::jsonb;
  errors jsonb := '[]'::jsonb;
  created integer := 0;
  updated integer := 0;
  bad_field text;
  bad_reason text;
  import uuid;
BEGIN
  IF jsonb_typeof(rows) IS DISTINCT FROM 'array' OR jsonb_array_length(rows) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'file', DETAIL = 'rows';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-goods:' || seller, 0));
  BEGIN
  list := public.ws_base_list(seller, vat_mode);
  FOR entry IN SELECT * FROM jsonb_array_elements(rows) LOOP
    IF entry ? 'error' THEN
      errors := errors || jsonb_build_array(jsonb_build_object('row', entry->'row') || (entry->'error'));
      CONTINUE;
    END IF;
    BEGIN
      SELECT * INTO old FROM public.ws_listings WHERE seller_company_id = seller AND sku = upper(btrim(entry->'item'->>'sku')) FOR UPDATE;
      known := FOUND;
      target := public.ws_listing_write(seller, CASE WHEN known THEN old.id END, (entry->'item') - 'basePriceMinor');
      SELECT * INTO g FROM public.ws_listings WHERE id = target;
      before := before || jsonb_build_array(jsonb_build_object('id', target, 'version', g.version,
        'was', CASE WHEN known THEN to_jsonb(old) END, 'prices', CASE WHEN known THEN public.ws_tiers_json(list, target) END));
      PERFORM public.ws_prices_write(list, g, jsonb_build_array(jsonb_build_object('priceMinor', entry->'item'->'basePriceMinor')));
      IF known THEN updated := updated + 1; ELSE created := created + 1; END IF;
    EXCEPTION WHEN SQLSTATE 'SM140' THEN
      GET STACKED DIAGNOSTICS bad_field = MESSAGE_TEXT, bad_reason = PG_EXCEPTION_DETAIL;
      errors := errors || jsonb_build_array(jsonb_build_object('row', entry->'row', 'field', bad_field, 'reason', nullif(bad_reason, '')));
    END;
  END LOOP;
  IF preview OR created + updated = 0 OR (jsonb_array_length(errors) > 0 AND NOT skip_errors) THEN
    RAISE EXCEPTION USING ERRCODE = 'WS000';
  END IF;
  EXCEPTION WHEN SQLSTATE 'WS000' THEN
    -- Everything the block wrote is gone; the counters are variables and stay.
    RETURN jsonb_build_object('written', false, 'created', created, 'updated', updated, 'errors', errors);
  END;
  IF (SELECT count(*) FROM public.ws_listings WHERE seller_company_id = seller) > 20000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'too_many_listings';
  END IF;
  INSERT INTO public.ws_imports (seller_company_id, digest, created_count, updated_count, skipped_count, before, created_by)
  VALUES (seller, file_digest, created, updated, jsonb_array_length(errors), before, nullif(current_setting('smpl.user_id', true), '')::uuid)
  RETURNING id INTO import;
  RETURN jsonb_build_object('written', true, 'id', import, 'created', created, 'updated', updated, 'errors', errors);
END;
$$;

CREATE FUNCTION ws_my_imports() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'read');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'created', i.created_count, 'updated', i.updated_count, 'skipped', i.skipped_count,
      'at', i.created_at, 'undoneAt', i.undone_at) ORDER BY i.created_at DESC, i.id), '[]'::jsonb)
    FROM (SELECT * FROM public.ws_imports WHERE seller_company_id = seller ORDER BY created_at DESC LIMIT 50) i);
END;
$$;

-- Returns the goods to what they were. Refused when any of them changed after the import.
CREATE FUNCTION ws_import_undo(import uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'sell');
  i public.ws_imports%ROWTYPE;
  entry jsonb;
  was public.ws_listings%ROWTYPE;
  list uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-goods:' || seller, 0));
  SELECT * INTO i FROM public.ws_imports WHERE id = import AND seller_company_id = seller FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Import not found'; END IF;
  IF i.undone_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'already_undone'; END IF;
  PERFORM 1 FROM public.ws_listings g WHERE g.id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(i.before) e) FOR UPDATE;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(i.before) e LEFT JOIN public.ws_listings g ON g.id = (e->>'id')::uuid
      WHERE g.version IS DISTINCT FROM (e->>'version')::integer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'changed_since';
  END IF;
  list := public.ws_base_list(seller, NULL);
  FOR entry IN SELECT * FROM jsonb_array_elements(i.before) LOOP
    IF jsonb_typeof(entry->'was') = 'null' THEN
      DELETE FROM public.ws_listings WHERE id = (entry->>'id')::uuid;
    ELSE
      was := jsonb_populate_record(NULL::public.ws_listings, entry->'was');
      UPDATE public.ws_listings SET gtin = was.gtin, brand = was.brand, name_ru = was.name_ru, name_kk = was.name_kk, category_code = was.category_code,
        sell_unit = was.sell_unit, pack_size = was.pack_size, base_unit = was.base_unit, min_qty = was.min_qty, order_multiple = was.order_multiple,
        availability = was.availability, availability_at = was.availability_at, status = was.status, version = version + 1, updated_at = now()
      WHERE id = was.id;
      PERFORM public.ws_prices_write(list, was, entry->'prices');
    END IF;
  END LOOP;
  UPDATE public.ws_imports SET undone_at = now(), before = '[]'::jsonb WHERE id = import;
END;
$$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ws\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END;
$$;
-- Only what checks the company and the role itself is open to the application.
GRANT EXECUTE ON FUNCTION ws_locations_list(), ws_location_save(uuid, jsonb), ws_location_archive(uuid), ws_my_terms(), ws_terms_save(jsonb),
  ws_listing_save(uuid, jsonb), ws_my_listings(text, text, integer), ws_group_save(uuid, jsonb), ws_my_clients(), ws_client_group(uuid, uuid),
  ws_introduce(uuid), ws_my_price_lists(), ws_price_list_save(jsonb), ws_set_prices(uuid, jsonb), ws_list_prices(uuid), ws_catalog(jsonb, integer),
  ws_catalog_item(uuid), ws_import(jsonb, bytea, text, boolean, boolean), ws_my_imports(), ws_import_undo(uuid), ws_may_sell() TO smpl_app;
