-- Rollback of 076: the home page and the saved requests go away; the feed returns to migration 054.
DROP FUNCTION rfq_home();
DROP FUNCTION rfq_offer_counts();
DROP FUNCTION rfq_saved_requests();
DROP FUNCTION rfq_save_mark(uuid, boolean);
CREATE OR REPLACE FUNCTION rfq_supplier_feed(scope text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  result jsonb;
BEGIN
  IF scope IS NULL OR scope NOT IN ('matching', 'invited') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'scope';
  END IF;
  PERFORM public.rfq_expire_requests();
  SELECT coalesce(jsonb_agg(public.rfq_supplier_projection(p, supplier, false) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
  INTO result
  FROM (
    SELECT * FROM public.purchase_requests p
    WHERE p.status = 'open' AND p.buyer_company_id <> supplier AND NOT public.rfq_company_blocked(p.buyer_company_id)
      AND CASE WHEN scope = 'invited'
            THEN EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = p.id AND i.supplier_company_id = supplier)
            ELSE p.visibility = 'feed' AND public.rfq_request_matches(supplier, p) END
    ORDER BY p.published_at DESC, p.id
    LIMIT 200
  ) AS p;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION rfq_supplier_request(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  found_request public.purchase_requests%ROWTYPE;
  invited boolean;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND status = 'open' AND buyer_company_id <> supplier;
  IF NOT FOUND OR NOT public.rfq_supplier_can_see(supplier, found_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  invited := EXISTS (SELECT 1 FROM public.request_invitations WHERE request_id = request AND supplier_company_id = supplier);
  IF invited THEN
    UPDATE public.request_invitations SET viewed_at = statement_timestamp()
    WHERE request_id = request AND supplier_company_id = supplier AND viewed_at IS NULL;
  END IF;
  RETURN public.rfq_supplier_projection(found_request, supplier, true);
END;
$$;
DROP FUNCTION rfq_supplier_marks(uuid, uuid);
DROP TABLE saved_requests;
