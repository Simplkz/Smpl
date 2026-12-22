-- Rollback of 069_supplier_matching.sql: the candidate list of 068 (no score), no reach count, no weights.
DROP FUNCTION IF EXISTS rfq_request_reach(uuid);

CREATE OR REPLACE FUNCTION rfq_invitation_candidates(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_request public.purchase_requests%ROWTYPE;
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  found_request := public.rfq_operator_request(request);
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'companyId', c.id, 'legalName', c.legal_name, 'commercialName', c.commercial_name,
      'verification', c.verification_status, 'serviceArea', coalesce(p.service_area, 'city'),
      'delivery', coalesce(p.delivery, false),
      'invited', EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = request AND i.supplier_company_id = c.id)
    ) ORDER BY (c.verification_status = 'approved') DESC, c.legal_name, c.id), '[]'::jsonb)
  INTO result
  FROM public.companies c LEFT JOIN public.supplier_profiles p ON p.company_id = c.id
  WHERE c.is_supplier AND c.id <> found_request.buyer_company_id AND public.rfq_request_matches(c.id, found_request)
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = c.id);
  RETURN result;
END;
$$;

DROP FUNCTION IF EXISTS rfq_supplier_match(uuid, public.purchase_requests);
DROP TABLE IF EXISTS matching_weights;
