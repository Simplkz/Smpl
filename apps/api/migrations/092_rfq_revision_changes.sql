CREATE OR REPLACE FUNCTION rfq_supplier_request(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  found_request public.purchase_requests%ROWTYPE;
  answered_revision integer;
  changes jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND status = 'open' AND buyer_company_id <> supplier;
  IF NOT FOUND OR NOT public.rfq_supplier_can_see(supplier, found_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  UPDATE public.request_invitations SET viewed_at = statement_timestamp()
    WHERE request_id = request AND supplier_company_id = supplier AND viewed_at IS NULL;

  SELECT v.request_revision INTO answered_revision
  FROM public.offers o JOIN public.offer_versions v ON v.offer_id = o.id AND v.version_no = o.current_version
  WHERE o.request_id = request AND o.supplier_company_id = supplier AND o.status = 'active'
    AND o.valid_until > statement_timestamp() AND v.request_revision < found_request.current_revision;

  IF FOUND THEN
    WITH previous AS (
      SELECT * FROM public.request_items WHERE request_id = request AND revision_no = answered_revision
    ), latest AS (
      SELECT * FROM public.request_items WHERE request_id = request AND revision_no = found_request.current_revision
    ), diff AS (
      SELECT line_no, coalesce(n.name, p.name) AS name,
        CASE WHEN p.line_no IS NULL THEN 'added'
             WHEN n.line_no IS NULL THEN 'removed'
             WHEN (p.name, p.unit_code, p.brand, p.model, p.specs, p.analogs_allowed)
               IS DISTINCT FROM (n.name, n.unit_code, n.brand, n.model, n.specs, n.analogs_allowed) THEN 'changed'
             WHEN p.requested_qty <> n.requested_qty THEN 'quantity' END AS kind,
        p.requested_qty AS before_qty, n.requested_qty AS after_qty
      FROM previous p FULL JOIN latest n USING (line_no)
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', line_no, 'name', name, 'kind', kind) ||
      CASE WHEN kind = 'quantity' THEN jsonb_build_object('beforeQty', trim_scale(before_qty)::text,
        'afterQty', trim_scale(after_qty)::text) ELSE '{}'::jsonb END ORDER BY line_no), '[]'::jsonb)
    INTO changes FROM diff WHERE kind IS NOT NULL;
  END IF;

  RETURN public.rfq_supplier_projection(found_request, supplier, true) || public.rfq_supplier_marks(found_request.id, supplier) ||
    CASE WHEN answered_revision IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('changesSinceOffer', jsonb_build_object('revision', answered_revision, 'items', changes)) END;
END;
$$;
