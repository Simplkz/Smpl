-- TAP-059 (CR-001, W9): what the Wholesale screens need beside 077-078: one listing of the seller, and what waits for an answer.

CREATE FUNCTION ws_my_listing(listing uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'read');
  g public.ws_listings%ROWTYPE;
BEGIN
  SELECT * INTO g FROM public.ws_listings WHERE id = listing AND seller_company_id = seller;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
  RETURN public.ws_listing_json(g) || jsonb_build_object('status', g.status, 'basePrices', public.ws_tiers_json(
    (SELECT l.id FROM public.ws_price_lists l WHERE l.seller_company_id = seller AND l.kind = 'base' AND l.active), g.id));
END;
$$;

-- The first steps and the requests that wait for this company, the nearest deadline first.
CREATE FUNCTION ws_home() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  PERFORM public.ws_expire();
  RETURN jsonb_build_object(
    'locations', (SELECT count(*) FROM public.ws_locations l WHERE l.company_id = company AND l.archived_at IS NULL),
    'listings', (SELECT count(*) FROM public.ws_listings g WHERE g.seller_company_id = company AND g.status = 'active'),
    'terms', EXISTS (SELECT 1 FROM public.ws_terms t WHERE t.seller_company_id = company),
    'waiting', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'publicNo', x.public_no, 'state', x.state,
        'side', CASE WHEN x.seller_company_id = company THEN 'seller' ELSE 'buyer' END, 'replyDueAt', x.reply_due_at,
        'party', public.ws_party(CASE WHEN x.seller_company_id = company THEN x.buyer_company_id ELSE x.seller_company_id END)->>'name')
        ORDER BY x.reply_due_at, x.id), '[]'::jsonb)
      FROM (SELECT * FROM public.ws_requests r
        WHERE (r.seller_company_id = company AND r.state IN ('SUBMITTED', 'UNDER_REVIEW', 'BUYER_CONFIRMED'))
          OR (r.buyer_company_id = company AND r.state = 'PROPOSED_CHANGE')
        ORDER BY r.reply_due_at, r.id LIMIT 20) x));
END;
$$;

REVOKE ALL ON FUNCTION ws_my_listing(uuid), ws_home() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ws_my_listing(uuid), ws_home() TO smpl_app;
