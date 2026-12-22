-- Rollback of 072_consents.sql: the bodies of 053, 055 and 061, no consent texts and no consent records.
-- Consents given by real people are the proof the operator keeps by law: export user_consents, consent_editions and
-- consent_texts first (the founder approves it), this script removes them.
DROP TRIGGER request_allocations_consent ON request_allocations;
DROP TRIGGER request_selections_consent ON request_selections;
DROP TRIGGER offer_versions_consent ON offer_versions;
DROP TRIGGER users_signup_consents ON users;
CREATE OR REPLACE FUNCTION rfq_buyer_selection(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  selection public.request_selections%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  SELECT * INTO selection FROM public.request_selections WHERE request_id = request;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Selection not found';
  END IF;
  PERFORM public.rfq_log_disclosure(request, buyer, selection.supplier_company_id);
  RETURN jsonb_build_object('requestId', request, 'offerId', selection.offer_id, 'offerVersion', selection.offer_version,
    'totalMinor', selection.total_minor::text, 'currency', 'KZT', 'selectedAt', selection.selected_at,
    'buyerConsentAt', selection.buyer_consent_at, 'purchaseOutcome', selection.purchase_outcome, 'outcomeAt', selection.outcome_at,
    'supplierNo', (SELECT n.no FROM (SELECT o.id, row_number() OVER (ORDER BY o.created_at, o.id) AS no
                                     FROM public.offers o WHERE o.request_id = request) AS n WHERE n.id = selection.offer_id),
    'supplier', public.rfq_company_card(selection.supplier_company_id));
END;
$$;

CREATE OR REPLACE FUNCTION rfq_buyer_allocations(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  found_request public.purchase_requests%ROWTYPE;
  supplier uuid;
BEGIN
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  FOR supplier IN SELECT DISTINCT supplier_company_id FROM public.request_allocations WHERE request_id = request AND cancelled_at IS NULL LOOP
    PERFORM public.rfq_log_disclosure(request, buyer, supplier);
  END LOOP;
  RETURN jsonb_build_object('requestId', request, 'status', found_request.status, 'currency', 'KZT',
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'name', i.name, 'unit', i.unit_code,
        'requestedQty', public.rfq_qty_text(i.requested_qty),
        'allocatedQty', public.rfq_qty_text(coalesce(t.qty, 0)),
        'remainingQty', public.rfq_qty_text(i.requested_qty - coalesce(t.qty, 0))) ORDER BY i.line_no), '[]'::jsonb)
      FROM public.request_items i
      LEFT JOIN (SELECT line_no, sum(qty) AS qty FROM public.request_allocations
                 WHERE request_id = request AND cancelled_at IS NULL GROUP BY line_no) t ON t.line_no = i.line_no
      WHERE i.request_id = request AND i.revision_no = found_request.current_revision),
    'allocations', (SELECT coalesce(jsonb_agg(public.rfq_allocation_json(a) ORDER BY a.created_at, a.id), '[]'::jsonb)
      FROM public.request_allocations a WHERE a.request_id = request),
    'totalMinor', (SELECT coalesce(sum(line_total_minor), 0)::text FROM public.request_allocations
      WHERE request_id = request AND cancelled_at IS NULL),
    'suppliers', (SELECT coalesce(jsonb_agg(jsonb_build_object('supplierNo', s.no, 'offerId', s.offer_id,
        'supplier', public.rfq_company_card(s.supplier_company_id)) ORDER BY s.no), '[]'::jsonb)
      FROM (SELECT DISTINCT a.offer_id, a.supplier_company_id, public.rfq_supplier_no(request, a.offer_id) AS no
            FROM public.request_allocations a WHERE a.request_id = request AND a.cancelled_at IS NULL) s));
END;
$$;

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

DROP FUNCTION guard_contact_consent();
DROP FUNCTION record_signup_consents();
DROP FUNCTION consent_withdraw(uuid);
DROP FUNCTION consent_list(text);
DROP FUNCTION rfq_shared_card(uuid, uuid, uuid);
DROP FUNCTION rfq_contact_withheld(uuid, uuid, uuid);
DROP FUNCTION consent_give(text, text, text, uuid, uuid);
DROP FUNCTION consent_signup_check(jsonb, text);
DROP FUNCTION consent_text(text, text, text);
DROP FUNCTION consent_current(text);
ALTER TABLE email_verifications DROP COLUMN consents;
DROP TABLE user_consents, consent_texts, consent_editions;
DROP FUNCTION guard_consent_history();
