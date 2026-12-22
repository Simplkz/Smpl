-- Rollback of 085. The favourites and templates of buyers are deleted with their tables; requests and selections are not touched.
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
  DELETE FROM public.ws_clients WHERE company IN (seller_company_id, buyer_company_id);
  UPDATE public.companies SET legal_name = public.company_neutral_name(company), commercial_name = NULL, bin = NULL, authority_basis = NULL WHERE id = company;
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES ('company', company) ON CONFLICT DO NOTHING;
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
  RETURN public.ws_offer_json(g, buyer) || jsonb_build_object('terms', public.ws_terms_json(g.seller_company_id),
    -- The same goods of other sellers, only by an equal GTIN: a similar name proves nothing.
    'sameGoods', (SELECT coalesce(jsonb_agg(public.ws_offer_json(x, buyer) ORDER BY x.id), '[]'::jsonb) FROM (
      SELECT * FROM public.ws_listings o WHERE g.gtin IS NOT NULL AND o.gtin = g.gtin AND o.id <> g.id AND public.ws_visible(o, buyer) ORDER BY o.id LIMIT 20) x));
END;
$function$;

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
  RETURN (SELECT jsonb_build_object('total', coalesce(max(x.total), 0), 'items', coalesce(jsonb_agg(public.ws_offer_json(x.g, buyer) || jsonb_build_object('others', public.ws_others(x.g, buyer)) ORDER BY (x.g).name_ru, (x.g).id), '[]'::jsonb))
    FROM (SELECT g, count(*) OVER () AS total FROM public.ws_listings g
      WHERE g.status = 'active' AND g.category_code = ANY (open_categories) AND g.seller_company_id = ANY (sellers)
        AND (form->>'availability' IS NULL OR g.availability = form->>'availability')
        AND (form->>'gtin' IS NULL OR g.gtin = form->>'gtin')
        AND lower(concat_ws(' ', g.name_ru, g.name_kk, g.brand, g.sku, g.gtin)) LIKE needle
      ORDER BY g.name_ru, g.id LIMIT 24 OFFSET page * 24) x);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ws_repeat(request uuid, place uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
  r public.ws_requests%ROWTYPE;
  l public.ws_revision_lines%ROWTYPE;
  price bigint;
  why text;
  added integer := 0;
  skipped jsonb := '[]'::jsonb;
  repriced jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO r FROM public.ws_requests WHERE id = request AND buyer_company_id = buyer;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  PERFORM public.ws_my_location(place, buyer);
  FOR l IN SELECT * FROM public.ws_revision_lines WHERE request_id = r.id AND revision_no = r.current_revision ORDER BY line_no LOOP
    BEGIN
      PERFORM public.ws_basket_set(place, l.listing_id, jsonb_build_object('qty', public.rfq_qty_text(l.qty)));
      added := added + 1;
      SELECT b.shown_price_minor INTO price FROM public.ws_basket_lines b WHERE b.company_id = buyer AND b.location_id = place AND b.listing_id = l.listing_id;
      IF price <> l.price_minor THEN
        repriced := repriced || jsonb_build_array(jsonb_build_object('nameRu', l.name_ru, 'nameKk', l.name_kk, 'wasMinor', l.price_minor::text, 'nowMinor', price::text));
      END IF;
    EXCEPTION WHEN SQLSTATE 'SM140' OR SQLSTATE 'SM141' OR SQLSTATE 'SM142' THEN
      GET STACKED DIAGNOSTICS why = MESSAGE_TEXT;
      skipped := skipped || jsonb_build_array(jsonb_build_object('nameRu', l.name_ru, 'nameKk', l.name_kk,
        'reason', CASE why WHEN 'qty' THEN 'quantity' WHEN 'Listing not found' THEN 'unavailable' ELSE why END));
    END;
  END LOOP;
  RETURN jsonb_build_object('added', added, 'skipped', skipped, 'repriced', repriced);
END;
$function$;

DROP FUNCTION ws_template_use(uuid, uuid), ws_template_drop(uuid), ws_template_save(uuid, jsonb), ws_template(uuid), ws_my_templates(), ws_my_template(uuid, uuid),
  ws_fill_basket(uuid, jsonb), ws_my_favorites(integer), ws_favorite_set(uuid, boolean);
DROP TABLE ws_template_lines, ws_templates, ws_favorites;
