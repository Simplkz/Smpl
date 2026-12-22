-- TAP-065 (CR-003, W11): the same goods of several sellers side by side, counted for the quantity the buyer needs.
-- Goods are matched by an equal GTIN only. Prices come from ws_price, as everywhere: nobody sees the price of another client.

-- How many other offers of the same goods this buyer can see.
CREATE FUNCTION ws_others(g ws_listings, buyer uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*)::integer FROM public.ws_listings o WHERE g.gtin IS NOT NULL AND o.gtin = g.gtin AND o.id <> g.id AND public.ws_visible(o, buyer);
$$;

-- form: need - how much is needed in units inside the pack (pieces, kilograms); place - the point it is for. Both may be absent.
CREATE FUNCTION ws_compare(listing uuid, form jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'read');
  g public.ws_listings%ROWTYPE;
  need numeric;
  city text;
  result jsonb;
  top numeric;
BEGIN
  SELECT * INTO g FROM public.ws_listings WHERE id = listing;
  IF NOT FOUND OR NOT public.ws_visible(g, buyer) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
  -- By default: the least this seller sells.
  need := public.ws_form_qty(form, 'need', g.base_unit, ceil(g.min_qty / g.order_multiple) * g.order_multiple * g.pack_size);
  IF form->>'place' IS NOT NULL THEN
    PERFORM public.ws_my_location((form->>'place')::uuid, buyer);
    SELECT l.city_code INTO city FROM public.ws_locations l WHERE l.id = (form->>'place')::uuid;
  END IF;
  WITH offers AS (
    SELECT found.o, q.qty, p.kind, p.price_minor, p.vat, p.price_minor * q.qty AS total, p.price_minor / (found.o).pack_size AS per_base, public.ws_terms_json((found.o).seller_company_id) AS terms,
      CASE WHEN (found.o).base_unit <> g.base_unit THEN 'other_unit' WHEN (found.o).availability = 'unavailable' THEN 'unavailable' WHEN p.price_minor IS NULL THEN 'no_price' ELSE 'ok' END AS state
    FROM (SELECT x AS o FROM public.ws_listings x WHERE (x.id = g.id OR x.gtin = g.gtin) AND public.ws_visible(x, buyer) ORDER BY x.id <> g.id, x.id LIMIT 50) found
    -- Whole steps that cover the need and are not below the seller's minimum. Goods counted in another unit: the least that is sold.
    CROSS JOIN LATERAL (SELECT ceil(greatest(CASE WHEN (found.o).base_unit = g.base_unit THEN need / (found.o).pack_size ELSE 0 END, (found.o).min_qty) / (found.o).order_multiple) * (found.o).order_multiple AS qty) q
    LEFT JOIN LATERAL public.ws_price((found.o).id, buyer, q.qty) p ON true
  ), open AS (
    -- A request can be sent: the terms are filled in, and the seller delivers to the city of the point or hands the goods over itself.
    SELECT offers.*, coalesce(state = 'ok' AND terms IS NOT NULL AND (city IS NULL OR (terms->>'pickup')::boolean OR ((terms->>'delivery')::boolean AND terms->'cityCodes' ? city)), false) AS able FROM offers
  ), rated AS (
    -- The lowest price is named only when it is a fair comparison: two offers or more, all with the same VAT, and among those one can ask for.
    SELECT open.*, able AND count(*) FILTER (WHERE state = 'ok') OVER () > 1
      AND min(vat) FILTER (WHERE state = 'ok') OVER () = max(vat) FILTER (WHERE state = 'ok') OVER ()
      AND per_base = min(per_base) FILTER (WHERE able) OVER () AS best FROM open
  )
  SELECT max(r.total), jsonb_build_object('id', g.id, 'nameRu', g.name_ru, 'nameKk', g.name_kk, 'gtin', g.gtin, 'baseUnit', g.base_unit, 'need', public.rfq_qty_text(need),
    'vatDiffers', count(DISTINCT r.vat) FILTER (WHERE r.state = 'ok') > 1,
    'offers', jsonb_agg(public.ws_listing_json(r.o) || jsonb_build_object('seller', public.ws_party((r.o).seller_company_id), 'state', r.state, 'able', r.able, 'best', r.best,
        'qty', public.rfq_qty_text(r.qty), 'baseQty', public.rfq_qty_text(r.qty * (r.o).pack_size), 'priceMinor', r.price_minor::text, 'perBaseMinor', round(r.per_base)::text,
        'totalMinor', round(r.total)::text, 'own', coalesce(r.kind <> 'base', false), 'vat', r.vat, 'terms', r.terms,
        'missingMinor', greatest(0, (r.terms->>'minTotalMinor')::numeric - round(r.total))::text,
        'cityServed', CASE WHEN city IS NOT NULL THEN coalesce((r.terms->>'delivery')::boolean AND r.terms->'cityCodes' ? city, false) END)
      ORDER BY NOT r.able, r.state <> 'ok', r.per_base NULLS LAST, r.total, (r.o).id))
  INTO top, result FROM rated r;
  IF top > 1000000000000000 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'need', DETAIL = 'too_large'; END IF;
  RETURN result;
END;
$$;

-- The catalog as in 082, and how many others sell the same.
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

REVOKE ALL ON FUNCTION ws_others(ws_listings, uuid), ws_compare(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ws_compare(uuid, jsonb) TO smpl_app;
