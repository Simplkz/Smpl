-- C9 fix: rfq_qty_text trimmed zeros from the text of any number, so a quantity without a fraction lost its digits:
-- 0 became '' (a line with nothing allocated yet) and an integer 10 would become '1'. trim_scale keeps the value
-- and only drops the zeros after the decimal point: 10.000 -> 10, 2.500 -> 2.5, 0 -> 0.
CREATE OR REPLACE FUNCTION rfq_qty_text(qty numeric) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT trim_scale(qty)::text;
$$;

-- C9 in the interface: a supplier with allocations reads its lines after the request closes, when the request is no
-- longer in its feed, so each allocated line carries its name and unit (only the lines given to this supplier).
CREATE OR REPLACE FUNCTION rfq_supplier_selection(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  selection public.request_selections%ROWTYPE;
  found_request public.purchase_requests%ROWTYPE;
  mine jsonb;
BEGIN
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request;
  SELECT * INTO selection FROM public.request_selections WHERE request_id = request AND supplier_company_id = supplier;
  IF FOUND THEN
    PERFORM public.rfq_log_disclosure(request, supplier, found_request.buyer_company_id);
    RETURN jsonb_build_object('requestId', request, 'publicNo', found_request.public_no, 'title', found_request.title,
      'offerId', selection.offer_id, 'offerVersion', selection.offer_version, 'totalMinor', selection.total_minor::text,
      'currency', 'KZT', 'selectedAt', selection.selected_at, 'buyer', public.rfq_company_card(found_request.buyer_company_id));
  END IF;
  SELECT jsonb_build_object('offerId', min(a.offer_id::text)::uuid, 'totalMinor', sum(a.line_total_minor)::text,
      'selectedAt', min(a.created_at),
      'allocations', jsonb_agg(jsonb_build_object('lineNo', a.line_no, 'name', i.name, 'unit', i.unit_code,
        'qty', public.rfq_qty_text(a.qty),
        'unitPriceMinor', a.unit_price_minor::text, 'lineTotalMinor', a.line_total_minor::text,
        'offerVersion', a.offer_version, 'allocatedAt', a.created_at) ORDER BY a.line_no, a.created_at))
  INTO mine
  FROM public.request_allocations a
  JOIN public.request_items i ON i.request_id = a.request_id AND i.revision_no = a.revision_no AND i.line_no = a.line_no
  WHERE a.request_id = request AND a.supplier_company_id = supplier AND a.cancelled_at IS NULL
  HAVING count(*) > 0;
  IF mine IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Selection not found';
  END IF;
  PERFORM public.rfq_log_disclosure(request, supplier, found_request.buyer_company_id);
  RETURN jsonb_build_object('requestId', request, 'publicNo', found_request.public_no, 'title', found_request.title,
    'currency', 'KZT', 'partial', true, 'buyer', public.rfq_company_card(found_request.buyer_company_id)) || mine;
END;
$$;
