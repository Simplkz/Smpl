CREATE FUNCTION rfq_submit_offer(request uuid, form jsonb, expected_revision integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  current_request public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO current_request FROM public.purchase_requests WHERE id = request FOR SHARE;
  IF NOT FOUND OR current_request.status NOT IN ('open', 'expired', 'closed', 'cancelled')
     OR NOT public.rfq_supplier_can_see(supplier, current_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  IF current_request.status <> 'open' OR current_request.offers_due_at <= statement_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The request no longer takes offers';
  END IF;
  -- Older clients could omit the revision on the original request only.
  IF current_request.current_revision <> coalesce(expected_revision, 1) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM154', MESSAGE = 'REQUEST_REVISION_CHANGED';
  END IF;
  RETURN public.rfq_submit_offer(request, form);
END;
$$;
REVOKE ALL ON FUNCTION rfq_submit_offer(uuid, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_submit_offer(uuid, jsonb, integer) TO smpl_app;
REVOKE EXECUTE ON FUNCTION rfq_submit_offer(uuid, jsonb) FROM smpl_app;
