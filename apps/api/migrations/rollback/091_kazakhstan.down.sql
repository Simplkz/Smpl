-- Rollback of 091: only Aktobe again. It stops by itself (a foreign key) if a company or a request is in another city:
-- decide what to do with them first. Suppliers of the whole country get 'region', which then again means every city.
UPDATE supplier_profiles SET service_area = 'region' WHERE service_area = 'country';
ALTER TABLE supplier_profiles DROP CONSTRAINT supplier_profiles_service_area_check;
ALTER TABLE supplier_profiles ADD CONSTRAINT supplier_profiles_service_area_check CHECK (service_area IN ('city', 'region'));
CREATE OR REPLACE FUNCTION rfq_request_matches(supplier uuid, request purchase_requests) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT public.rfq_company_blocked(request.buyer_company_id) AND NOT public.rfq_company_blocked(supplier)
    AND EXISTS (
      SELECT 1 FROM public.supplier_categories s JOIN public.rfq_categories c ON c.code = request.category_code
      WHERE s.company_id = supplier AND s.category_code IN (c.code, c.parent_code))
    AND EXISTS (
      SELECT 1 FROM public.companies sc LEFT JOIN public.supplier_profiles p ON p.company_id = sc.id
      WHERE sc.id = supplier AND (sc.city_code = request.city_code OR p.service_area = 'region'));
$$;

CREATE OR REPLACE FUNCTION rfq_public_feed_all(category text, city text, before timestamptz, search text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(public.rfq_public_projection(p, false) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
  FROM (
    SELECT * FROM public.purchase_requests p
    WHERE p.status = 'open' AND p.visibility = 'feed'
      AND (category IS NULL OR p.category_code = category
           OR p.category_code IN (SELECT code FROM public.rfq_categories WHERE parent_code = category))
      AND (city IS NULL OR p.city_code = city)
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

DELETE FROM cities WHERE code <> 'aktobe';
ALTER TABLE cities DROP COLUMN region_code;
DROP TABLE regions;
