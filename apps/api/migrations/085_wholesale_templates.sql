-- TAP-067 (CR-003, W13): favourite goods and purchase templates of a buyer. Both belong to the company, not to a person, and keep no prices:
-- a template fills the selection at today's prices and says what cannot be bought now.
CREATE TABLE ws_favorites (
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES ws_listings (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, listing_id)
);
CREATE INDEX ws_favorites_listing ON ws_favorites (listing_id);

CREATE TABLE ws_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ws_templates_name ON ws_templates (company_id, lower(name));

-- The name stays as the buyer saw it: goods that went out of sight show nothing newer.
CREATE TABLE ws_template_lines (
  template_id uuid NOT NULL REFERENCES ws_templates (id) ON DELETE CASCADE,
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 200),
  listing_id uuid REFERENCES ws_listings (id) ON DELETE SET NULL,
  name_ru text NOT NULL,
  name_kk text,
  sell_unit text NOT NULL,
  qty numeric(18,3) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (template_id, line_no)
);
CREATE INDEX ws_template_lines_listing ON ws_template_lines (listing_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ws_favorites', 'ws_templates', 'ws_template_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, smpl_app', t);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', t || '_owner', t);
  END LOOP;
END;
$$;

-- ---------- Favourites ----------
CREATE FUNCTION ws_favorite_set(target uuid, wanted boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
  g public.ws_listings%ROWTYPE;
BEGIN
  IF NOT wanted THEN
    DELETE FROM public.ws_favorites WHERE company_id = buyer AND listing_id = target;
    RETURN;
  END IF;
  SELECT * INTO g FROM public.ws_listings WHERE id = target;
  IF NOT FOUND OR NOT public.ws_visible(g, buyer) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-favorites:' || buyer, 0));
  IF (SELECT count(*) FROM public.ws_favorites WHERE company_id = buyer AND listing_id <> target) >= 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'too_many_favorites';
  END IF;
  INSERT INTO public.ws_favorites (company_id, listing_id) VALUES (buyer, target) ON CONFLICT DO NOTHING;
END;
$$;

-- Goods that cannot be seen now keep only their name, as in the selection.
CREATE FUNCTION ws_my_favorites(page integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'read');
BEGIN
  RETURN jsonb_build_object('total', (SELECT count(*) FROM public.ws_favorites WHERE company_id = buyer),
    'items', (SELECT coalesce(jsonb_agg(CASE WHEN public.ws_visible(x.g, buyer) THEN public.ws_offer_json(x.g, buyer) || jsonb_build_object('visible', true, 'others', public.ws_others(x.g, buyer))
        ELSE jsonb_build_object('id', (x.g).id, 'nameRu', (x.g).name_ru, 'nameKk', (x.g).name_kk, 'visible', false) END
        || jsonb_build_object('favorite', true) ORDER BY (x.g).name_ru, (x.g).id), '[]'::jsonb)
      FROM (SELECT g FROM public.ws_favorites f JOIN public.ws_listings g ON g.id = f.listing_id WHERE f.company_id = buyer
        ORDER BY g.name_ru, g.id LIMIT 24 OFFSET page * 24) x));
END;
$$;

-- ---------- Filling the selection: one way for a repeated request and for a template ----------
-- lines: listingId, qty, nameRu, nameKk and, when there was one, priceMinor to compare with.
CREATE FUNCTION ws_fill_basket(place uuid, lines jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
  l jsonb;
  price bigint;
  why text;
  added integer := 0;
  skipped jsonb := '[]'::jsonb;
  repriced jsonb := '[]'::jsonb;
BEGIN
  PERFORM public.ws_my_location(place, buyer);
  FOR l IN SELECT value FROM jsonb_array_elements(lines) WITH ORDINALITY e(value, at) ORDER BY at LOOP
    BEGIN
      PERFORM public.ws_basket_set(place, (l->>'listingId')::uuid, jsonb_build_object('qty', l->'qty'));
      added := added + 1;
      SELECT b.shown_price_minor INTO price FROM public.ws_basket_lines b WHERE b.company_id = buyer AND b.location_id = place AND b.listing_id = (l->>'listingId')::uuid;
      IF price <> (l->>'priceMinor')::bigint THEN
        repriced := repriced || jsonb_build_array(jsonb_build_object('nameRu', l->'nameRu', 'nameKk', l->'nameKk', 'wasMinor', l->'priceMinor', 'nowMinor', price::text));
      END IF;
    EXCEPTION WHEN SQLSTATE 'SM140' OR SQLSTATE 'SM141' OR SQLSTATE 'SM142' THEN
      GET STACKED DIAGNOSTICS why = MESSAGE_TEXT;
      skipped := skipped || jsonb_build_array(jsonb_build_object('nameRu', l->'nameRu', 'nameKk', l->'nameKk',
        'reason', CASE why WHEN 'qty' THEN 'quantity' WHEN 'Listing not found' THEN 'unavailable' ELSE why END));
    END;
  END LOOP;
  RETURN jsonb_build_object('added', added, 'skipped', skipped, 'repriced', repriced);
END;
$$;

CREATE OR REPLACE FUNCTION ws_repeat(request uuid, place uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
  r public.ws_requests%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.ws_requests WHERE id = request AND buyer_company_id = buyer;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  RETURN public.ws_fill_basket(place, (SELECT coalesce(jsonb_agg(jsonb_build_object('listingId', l.listing_id, 'qty', public.rfq_qty_text(l.qty), 'nameRu', l.name_ru,
      'nameKk', l.name_kk, 'priceMinor', l.price_minor::text) ORDER BY l.line_no), '[]'::jsonb)
    FROM public.ws_revision_lines l WHERE l.request_id = r.id AND l.revision_no = r.current_revision));
END;
$$;

-- ---------- Templates ----------
CREATE FUNCTION ws_my_template(target uuid, company uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ws_templates WHERE id = target AND company_id = company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Template not found';
  END IF;
END;
$$;

CREATE FUNCTION ws_my_templates() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'read');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'updatedAt', t.updated_at,
      'lines', (SELECT count(*) FROM public.ws_template_lines l WHERE l.template_id = t.id)) ORDER BY lower(t.name)), '[]'::jsonb)
    FROM public.ws_templates t WHERE t.company_id = buyer);
END;
$$;

CREATE FUNCTION ws_template(target uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'read');
BEGIN
  PERFORM public.ws_my_template(target, buyer);
  RETURN (SELECT jsonb_build_object('id', t.id, 'name', t.name, 'updatedAt', t.updated_at, 'lines', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('line', x.line_no, 'qty', public.rfq_qty_text(x.qty), 'state', x.state)
        || CASE WHEN x.seen THEN public.ws_listing_json(x.g) || jsonb_build_object('seller', public.ws_party((x.g).seller_company_id))
          ELSE jsonb_build_object('nameRu', x.name_ru, 'nameKk', x.name_kk, 'sellUnit', x.sell_unit) END
        || CASE WHEN x.state IN ('ok', 'quantity') THEN jsonb_build_object('priceMinor', x.price_minor::text, 'vat', x.vat, 'totalMinor', round(x.price_minor * x.qty)::bigint::text)
          ELSE '{}'::jsonb END ORDER BY x.line_no), '[]'::jsonb)
      FROM (SELECT l.line_no, l.qty, l.name_ru, l.name_kk, l.sell_unit, g, coalesce(v.seen, false) AS seen, p.price_minor, p.vat,
          CASE WHEN v.seen IS NOT TRUE OR g.availability = 'unavailable' THEN 'unavailable'
            WHEN p.price_minor IS NULL THEN 'no_price'
            WHEN g.sell_unit <> l.sell_unit OR l.qty < g.min_qty OR mod(l.qty, g.order_multiple) <> 0 THEN 'quantity'
            ELSE 'ok' END AS state
        FROM public.ws_template_lines l LEFT JOIN public.ws_listings g ON g.id = l.listing_id
        LEFT JOIN LATERAL (SELECT public.ws_visible(g, buyer) AS seen WHERE g.id IS NOT NULL) v ON true
        LEFT JOIN LATERAL public.ws_price(g.id, buyer, l.qty) p ON true
        WHERE l.template_id = t.id) x))
    FROM public.ws_templates t WHERE t.id = target);
END;
$$;

-- New: form has name and one source - locationId (the selection of a place) or requestId (the current terms of a request).
-- Existing: name and, by the number of a line, a new quantity or null to take the line out: {"qty-3": "10", "qty-4": null}.
CREATE FUNCTION ws_template_save(target uuid, form jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
  title text := public.rfq_form_text(form, 'name', 'templateName', 1, 80, true);
  place uuid := (form->>'locationId')::uuid;
  request uuid := (form->>'requestId')::uuid;
  fresh boolean := target IS NULL;
  changed text;
  unit text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-templates:' || buyer, 0));
  IF NOT fresh THEN PERFORM public.ws_my_template(target, buyer); END IF;
  IF EXISTS (SELECT 1 FROM public.ws_templates WHERE company_id = buyer AND lower(name) = lower(title) AND id IS DISTINCT FROM target) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'name_taken';
  END IF;
  IF fresh THEN
    IF (place IS NULL) = (request IS NULL) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'source'; END IF;
    IF (SELECT count(*) FROM public.ws_templates WHERE company_id = buyer) >= 50 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'too_many_templates'; END IF;
    INSERT INTO public.ws_templates (company_id, name) VALUES (buyer, title) RETURNING id INTO target;
    IF place IS NOT NULL THEN
      PERFORM public.ws_my_location(place, buyer);
      INSERT INTO public.ws_template_lines (template_id, line_no, listing_id, name_ru, name_kk, sell_unit, qty)
      SELECT target, row_number() OVER (ORDER BY g.name_ru, g.id), g.id, g.name_ru, g.name_kk, g.sell_unit, b.qty
      FROM public.ws_basket_lines b JOIN public.ws_listings g ON g.id = b.listing_id WHERE b.company_id = buyer AND b.location_id = place;
    ELSE
      IF NOT EXISTS (SELECT 1 FROM public.ws_requests WHERE id = request AND buyer_company_id = buyer) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
      INSERT INTO public.ws_template_lines (template_id, line_no, listing_id, name_ru, name_kk, sell_unit, qty)
      SELECT target, l.line_no, g.id, l.name_ru, l.name_kk, l.sell_unit, l.qty
      FROM public.ws_requests r JOIN public.ws_revision_lines l ON l.request_id = r.id AND l.revision_no = r.current_revision
      LEFT JOIN public.ws_listings g ON g.id = l.listing_id WHERE r.id = request;
    END IF;
  ELSE
    UPDATE public.ws_templates SET name = title, updated_at = now() WHERE id = target;
    IF jsonb_typeof(coalesce(form->'lines', '{}'::jsonb)) <> 'object' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lines'; END IF;
    FOR changed IN SELECT jsonb_object_keys(form->'lines') LOOP
      IF changed !~ '^qty-\d{1,3}$' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lines'; END IF;
      IF jsonb_typeof(form->'lines'->changed) = 'null' THEN
        DELETE FROM public.ws_template_lines WHERE template_id = target AND line_no = substr(changed, 5)::integer;
        CONTINUE;
      END IF;
      SELECT coalesce(g.sell_unit, l.sell_unit) INTO unit FROM public.ws_template_lines l LEFT JOIN public.ws_listings g ON g.id = l.listing_id
      WHERE l.template_id = target AND l.line_no = substr(changed, 5)::integer;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lines'; END IF;
      -- The person saw today's unit when changing the quantity, so the line takes it.
      UPDATE public.ws_template_lines SET qty = public.ws_form_qty(form->'lines', changed, unit, NULL), sell_unit = unit
      WHERE template_id = target AND line_no = substr(changed, 5)::integer;
    END LOOP;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ws_template_lines WHERE template_id = target) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'template_empty'; END IF;
  RETURN target;
END;
$$;

CREATE FUNCTION ws_template_drop(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
BEGIN
  PERFORM public.ws_my_template(target, buyer);
  DELETE FROM public.ws_templates WHERE id = target;
END;
$$;

CREATE FUNCTION ws_template_use(target uuid, place uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
BEGIN
  PERFORM public.ws_my_template(target, buyer);
  -- Goods now sold by another unit are left out: five boxes are not five pieces.
  RETURN public.ws_fill_basket(place, (SELECT coalesce(jsonb_agg(jsonb_build_object('listingId', l.listing_id, 'nameRu', l.name_ru, 'nameKk', l.name_kk,
      'qty', CASE WHEN g.sell_unit = l.sell_unit THEN public.rfq_qty_text(l.qty) ELSE '0' END) ORDER BY l.line_no), '[]'::jsonb)
    FROM public.ws_template_lines l LEFT JOIN public.ws_listings g ON g.id = l.listing_id WHERE l.template_id = target));
END;
$$;

-- ---------- The catalogue marks favourites; a closed company leaves neither favourites nor templates ----------
CREATE OR REPLACE FUNCTION public.ws_catalog(form jsonb, page integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
  RETURN (SELECT jsonb_build_object('total', coalesce(max(x.total), 0), 'items', coalesce(jsonb_agg(public.ws_offer_json(x.g, buyer) || jsonb_build_object('others', public.ws_others(x.g, buyer), 'favorite', EXISTS (SELECT 1 FROM public.ws_favorites f WHERE f.company_id = buyer AND f.listing_id = (x.g).id)) ORDER BY (x.g).name_ru, (x.g).id), '[]'::jsonb))
    FROM (SELECT g, count(*) OVER () AS total FROM public.ws_listings g
      WHERE g.status = 'active' AND g.category_code = ANY (open_categories) AND g.seller_company_id = ANY (sellers)
        AND (form->>'availability' IS NULL OR g.availability = form->>'availability')
        AND (form->>'gtin' IS NULL OR g.gtin = form->>'gtin')
        AND lower(concat_ws(' ', g.name_ru, g.name_kk, g.brand, g.sku, g.gtin)) LIKE needle
      ORDER BY g.name_ru, g.id LIMIT 24 OFFSET page * 24) x);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ws_catalog_item(listing uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  buyer uuid := public.ws_side('buyer', 'read');
  g public.ws_listings%ROWTYPE;
BEGIN
  SELECT * INTO g FROM public.ws_listings WHERE id = listing;
  IF NOT FOUND OR NOT public.ws_visible(g, buyer) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
  RETURN public.ws_offer_json(g, buyer) || jsonb_build_object('favorite', EXISTS (SELECT 1 FROM public.ws_favorites f WHERE f.company_id = buyer AND f.listing_id = g.id), 'terms', public.ws_terms_json(g.seller_company_id),
    -- The same goods of other sellers, only by an equal GTIN: a similar name proves nothing.
    'sameGoods', (SELECT coalesce(jsonb_agg(public.ws_offer_json(x, buyer) ORDER BY x.id), '[]'::jsonb) FROM (
      SELECT * FROM public.ws_listings o WHERE g.gtin IS NOT NULL AND o.gtin = g.gtin AND o.id <> g.id AND public.ws_visible(o, buyer) ORDER BY o.id LIMIT 20) x));
END;
$function$;

CREATE OR REPLACE FUNCTION public.company_close(company uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
DECLARE
  r record;
BEGIN
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company) THEN RETURN; END IF;
  UPDATE public.purchase_requests SET status = CASE WHEN published_at IS NULL THEN 'cancelled' ELSE 'closed' END, closed_at = now(),
    close_reason = CASE WHEN published_at IS NOT NULL THEN 'other' END, updated_at = now()
  WHERE buyer_company_id = company AND status IN ('draft', 'open', 'pending_moderation');
  UPDATE public.offers SET status = 'withdrawn', withdrawn_at = now(), updated_at = now() WHERE supplier_company_id = company AND status = 'active';
  DELETE FROM public.company_rfq_contacts WHERE company_id = company;
  FOR r IN SELECT id, state, current_revision, buyer_company_id FROM public.ws_requests WHERE company IN (buyer_company_id, seller_company_id)
      AND state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED') FOR UPDATE LOOP
    UPDATE public.ws_requests SET state = CASE WHEN r.buyer_company_id = company THEN 'CANCELLED' ELSE 'REJECTED' END, updated_at = now() WHERE id = r.id;
    PERFORM public.ws_event(r.id, r.state, CASE WHEN r.buyer_company_id = company THEN 'CANCELLED' ELSE 'REJECTED' END, r.current_revision, 'system', NULL);
  END LOOP;
  UPDATE public.ws_listings SET status = 'archived', version = version + 1, updated_at = now() WHERE seller_company_id = company AND status = 'active';
  UPDATE public.ws_locations SET address = NULL, name = '-', archived_at = coalesce(archived_at, now()) WHERE company_id = company;
  UPDATE public.ws_requests SET place = place || '{"name": "-", "address": null}' WHERE buyer_company_id = company;
  DELETE FROM public.ws_basket_lines WHERE company_id = company;
  DELETE FROM public.ws_favorites WHERE company_id = company;
  DELETE FROM public.ws_templates WHERE company_id = company;
  DELETE FROM public.ws_clients WHERE company IN (seller_company_id, buyer_company_id);
  UPDATE public.companies SET legal_name = public.company_neutral_name(company), commercial_name = NULL, bin = NULL, authority_basis = NULL WHERE id = company;
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES ('company', company) ON CONFLICT DO NOTHING;
END;
$function$;

REVOKE ALL ON FUNCTION ws_favorite_set(uuid, boolean), ws_my_favorites(integer), ws_fill_basket(uuid, jsonb), ws_my_template(uuid, uuid), ws_my_templates(), ws_template(uuid),
  ws_template_save(uuid, jsonb), ws_template_drop(uuid), ws_template_use(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ws_favorite_set(uuid, boolean), ws_my_favorites(integer), ws_my_templates(), ws_template(uuid), ws_template_save(uuid, jsonb),
  ws_template_drop(uuid), ws_template_use(uuid, uuid) TO smpl_app;
