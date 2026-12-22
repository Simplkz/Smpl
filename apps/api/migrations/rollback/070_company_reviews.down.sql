-- Rollback of 070_company_reviews.sql: no reviews, the offer list and the candidate list of 051 and 069.
DROP FUNCTION IF EXISTS rfq_review_hide(uuid, text);
DROP FUNCTION IF EXISTS rfq_moderation_reviews();
DROP FUNCTION IF EXISTS rfq_company_reviews();
DROP FUNCTION IF EXISTS rfq_review_leave(uuid, uuid, integer, text);
DROP FUNCTION IF EXISTS rfq_request_reviews(uuid);

CREATE OR REPLACE FUNCTION rfq_buyer_offers(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  SELECT coalesce(jsonb_agg(public.rfq_offer_json(n.offer_row, true)
      || jsonb_build_object('supplierNo', n.supplier_no, 'supplierVerified', n.verified) ORDER BY n.supplier_no), '[]'::jsonb)
  INTO result
  FROM (
    SELECT o AS offer_row, o.status, row_number() OVER (ORDER BY o.created_at, o.id) AS supplier_no,
      c.verification_status = 'approved' AS verified
    FROM public.offers o JOIN public.companies c ON c.id = o.supplier_company_id
    WHERE o.request_id = request
  ) AS n
  WHERE n.status = 'active';
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION rfq_buyer_offers(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION rfq_invitation_candidates(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_request public.purchase_requests%ROWTYPE;
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  found_request := public.rfq_operator_request(request);
  SELECT coalesce(jsonb_agg(entry ORDER BY (entry ->> 'score')::integer DESC, last_invited NULLS FIRST, entry ->> 'legalName', entry ->> 'companyId'), '[]'::jsonb)
  INTO result
  FROM (
    SELECT jsonb_build_object(
        'companyId', c.id, 'legalName', c.legal_name, 'commercialName', c.commercial_name,
        'verification', c.verification_status, 'serviceArea', coalesce(p.service_area, 'city'),
        'delivery', coalesce(p.delivery, false),
        'invited', EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = request AND i.supplier_company_id = c.id)
      ) || public.rfq_supplier_match(c.id, found_request) AS entry,
      (SELECT max(i.invited_at) FROM public.request_invitations i WHERE i.supplier_company_id = c.id AND i.request_id <> request) AS last_invited
    FROM public.companies c LEFT JOIN public.supplier_profiles p ON p.company_id = c.id
    WHERE c.is_supplier AND c.id <> found_request.buyer_company_id AND public.rfq_request_matches(c.id, found_request)
      AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = c.id)
  ) AS ranked;
  RETURN result;
END;
$$;

DROP FUNCTION IF EXISTS rfq_company_rating(uuid);
DROP FUNCTION IF EXISTS rfq_review_counterparties(uuid, uuid);
DROP TABLE IF EXISTS company_reviews;
