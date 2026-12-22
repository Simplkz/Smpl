-- Rollback of 083: the comparison goes away, no data is touched.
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
  RETURN (SELECT jsonb_build_object('total', coalesce(max(x.total), 0), 'items', coalesce(jsonb_agg(public.ws_offer_json(x.g, buyer) ORDER BY (x.g).name_ru, (x.g).id), '[]'::jsonb))
    FROM (SELECT g, count(*) OVER () AS total FROM public.ws_listings g
      WHERE g.status = 'active' AND g.category_code = ANY (open_categories) AND g.seller_company_id = ANY (sellers)
        AND (form->>'availability' IS NULL OR g.availability = form->>'availability')
        AND (form->>'gtin' IS NULL OR g.gtin = form->>'gtin')
        AND lower(concat_ws(' ', g.name_ru, g.name_kk, g.brand, g.sku, g.gtin)) LIKE needle
      ORDER BY g.name_ru, g.id LIMIT 24 OFFSET page * 24) x);
END;
$function$;

DROP FUNCTION ws_compare(uuid, jsonb);
DROP FUNCTION ws_others(ws_listings, uuid);
