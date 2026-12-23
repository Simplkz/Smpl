-- TAP-069 (CR-003, W14): from a price request to the Wholesale catalogue of a supplier whose contacts are open to the buyer.
-- Nothing is copied between the services. The caller needs a role in both; the supplier has to sell in Wholesale right now.
CREATE FUNCTION ws_request_sellers(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'read');
BEGIN
  PERFORM public.rfq_require(buyer, 'read');
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  RETURN (SELECT jsonb_build_object('items', coalesce(jsonb_agg(public.ws_party(x.id) || jsonb_build_object('goods', x.goods) ORDER BY x.id), '[]'::jsonb))
    FROM (SELECT s.id, (SELECT count(*) FROM public.ws_listings g WHERE g.seller_company_id = s.id AND public.ws_visible(g, buyer)) AS goods
      FROM (
        -- With the legal texts in force the contacts are open only while the consents of both sides last.
        SELECT d.supplier_company_id AS id FROM public.disclosures d
        WHERE public.legal_strict() AND d.request_id = request AND d.buyer_company_id = buyer AND d.status = 'CONTACTS_OPENED' AND d.expires_at > now()
          AND NOT EXISTS (SELECT 1 FROM public.disclosure_missing(d.id))
        UNION
        SELECT r.supplier_company_id FROM public.request_selections r WHERE NOT public.legal_strict() AND r.request_id = request
        UNION
        SELECT a.supplier_company_id FROM public.request_allocations a WHERE NOT public.legal_strict() AND a.request_id = request AND a.cancelled_at IS NULL
      ) s WHERE public.ws_seller_open(s.id)) x
    WHERE x.goods > 0);
END;
$$;
REVOKE ALL ON FUNCTION ws_request_sellers(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ws_request_sellers(uuid) TO smpl_app;