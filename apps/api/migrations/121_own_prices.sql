-- TAP-172: what this supplier itself asked for the same goods before, beside the lines of a request. Only its own offers are read; nothing
-- new is stored and nothing is filled in by itself. The same goods: the same name, brand, model, characteristics and unit.

/* Spelling that means nothing: capitals, spaces, a decimal comma, the Cyrillic letter or the sign between two sizes. */
CREATE FUNCTION own_goods_key(name text, brand text, model text, specs text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT regexp_replace(regexp_replace(regexp_replace(btrim(lower(concat_ws(chr(1), coalesce(btrim(name), ''), coalesce(btrim(brand), ''), coalesce(btrim(model), ''), coalesce(btrim(specs), '')))),
    '[[:space:]]+', ' ', 'g'), '([0-9]),([0-9])', '\1.\2', 'g'), '([0-9]) ?[хx×*] ?(?=[0-9])', '\1x', 'g')
$$;
REVOKE ALL ON FUNCTION own_goods_key(text, text, text, text) FROM PUBLIC;

CREATE FUNCTION rfq_own_prices(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  r public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(supplier, 'read');
  SELECT * INTO r FROM public.purchase_requests p WHERE p.id = rfq_own_prices.request;
  IF r.id IS NULL OR NOT (EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = r.id AND o.supplier_company_id = supplier)
    OR (r.status = 'open' AND public.rfq_supplier_can_see(supplier, r))) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  RETURN (
    WITH past AS (
      SELECT DISTINCT ON (key, unit) key, unit, price, vat, given_at, public_no FROM (
        SELECT public.own_goods_key(i.name, i.brand, i.model, i.specs) AS key, i.unit_code AS unit, x.unit_price_minor AS price, v.vat_included AS vat,
          v.created_at AS given_at, p.public_no, x.line_no
        FROM public.offers o
        JOIN public.offer_versions v ON v.offer_id = o.id AND v.version_no = o.current_version
        JOIN public.offer_items x ON x.offer_id = o.id AND x.version_no = v.version_no AND x.unit_price_minor IS NOT NULL AND NOT x.is_analog
        JOIN public.request_items i ON i.request_id = o.request_id AND i.revision_no = v.request_revision AND i.line_no = x.line_no
        JOIN public.purchase_requests p ON p.id = o.request_id
        WHERE o.supplier_company_id = supplier AND o.request_id <> r.id AND o.status <> 'withdrawn') AS own
      ORDER BY key, unit, given_at DESC, line_no)
    SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'unitPriceMinor', past.price::text, 'vatIncluded', past.vat, 'at', past.given_at,
      'publicNo', past.public_no, 'old', past.given_at < now() - interval '90 days') ORDER BY i.line_no), '[]'::jsonb)
    FROM public.request_items i JOIN past ON past.key = public.own_goods_key(i.name, i.brand, i.model, i.specs) AND past.unit = i.unit_code
    WHERE i.request_id = r.id AND i.revision_no = r.current_revision);
END;
$$;
REVOKE ALL ON FUNCTION rfq_own_prices(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_own_prices(uuid) TO smpl_app;
