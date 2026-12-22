-- P1 (TAP-042, docs/ARCHITECTURE.md section 7): rule-based supplier matching.
-- 1. matching_weights: the weights of the score, changed by the founder with SQL, never by code.
-- 2. rfq_supplier_match(): score = sum(w * x) / sum(w), every x on a 0-1 scale, every part returned so the operator
--    sees why. Behaviour counts only from the last 180 days; a supplier without history gets a neutral 0.5.
-- 3. rfq_invitation_candidates() returns the score and its parts, best first; equal scores go to the supplier
--    invited least recently (rotation). No paid placement exists.
-- 4. rfq_request_reach(): the buyer sees how many suitable suppliers there are, never which.
-- Nothing is sent automatically: the operator still invites. Rollback: migrations/rollback/069_supplier_matching.down.sql.

CREATE TABLE matching_weights (
  feature text PRIMARY KEY CHECK (feature IN ('category', 'location', 'keywords', 'responses', 'speed', 'verification', 'contacts')),
  weight numeric(4, 3) NOT NULL CHECK (weight BETWEEN 0 AND 1),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO matching_weights (feature, weight) VALUES
  ('category', 0.30), ('location', 0.20), ('keywords', 0.15), ('responses', 0.10),
  ('speed', 0.10), ('verification', 0.10), ('contacts', 0.05);
ALTER TABLE matching_weights ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON matching_weights FROM PUBLIC, smpl_app;
CREATE POLICY matching_weights_owner ON matching_weights TO CURRENT_USER USING (true) WITH CHECK (true);

-- The parts for one supplier and one request. Called only for suppliers that already match (category and city).
CREATE FUNCTION rfq_supplier_match(supplier uuid, request public.purchase_requests) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  revision public.request_revisions%ROWTYPE;
  firm public.companies%ROWTYPE;
  profile public.supplier_profiles%ROWTYPE;
  words text[];
  found_words integer;
  invited integer;
  answered integer;
  hours numeric;
  decided integer;
  purchased integer;
  parts jsonb;
  score numeric;
BEGIN
  SELECT * INTO revision FROM public.request_revisions WHERE request_id = request.id AND revision_no = request.current_revision;
  SELECT * INTO firm FROM public.companies WHERE id = supplier;
  SELECT * INTO profile FROM public.supplier_profiles WHERE company_id = supplier;

  -- Words of four letters or more from the title and the item names, found in the supplier's description.
  SELECT array_agg(DISTINCT w) INTO words FROM (
    SELECT regexp_split_to_table(lower(revision.title || ' ' || coalesce(string_agg(x.name, ' '), '')), '[^[:alnum:]]+') AS w
    FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = request.current_revision
  ) AS split WHERE char_length(w) >= 4;
  SELECT count(*) INTO found_words FROM unnest(coalesce(words, '{}')) AS w
  WHERE coalesce(profile.description, '') <> '' AND position(w IN lower(profile.description)) > 0;

  -- Invitations to other requests whose offer period is over or that the supplier answered.
  SELECT count(*), count(o.id) INTO invited, answered
  FROM public.request_invitations i JOIN public.purchase_requests p ON p.id = i.request_id
  LEFT JOIN public.offers o ON o.request_id = i.request_id AND o.supplier_company_id = supplier
  WHERE i.supplier_company_id = supplier AND i.request_id <> request.id AND i.invited_at > now() - interval '180 days'
    AND (o.id IS NOT NULL OR p.offers_due_at < now());
  SELECT avg(extract(epoch FROM o.created_at - i.invited_at) / 3600) INTO hours
  FROM public.request_invitations i JOIN public.offers o ON o.request_id = i.request_id AND o.supplier_company_id = supplier
  WHERE i.supplier_company_id = supplier AND i.request_id <> request.id AND i.invited_at > now() - interval '180 days';
  SELECT count(*) FILTER (WHERE purchase_outcome IS NOT NULL), count(*) FILTER (WHERE purchase_outcome = 'purchased')
  INTO decided, purchased
  FROM public.request_selections WHERE supplier_company_id = supplier AND selected_at > now() - interval '180 days';

  parts := jsonb_build_object(
    'category', CASE WHEN EXISTS (SELECT 1 FROM public.supplier_categories s
        WHERE s.company_id = supplier AND s.category_code = request.category_code) THEN 1 ELSE 0.7 END,
    'location', (CASE WHEN firm.city_code = request.city_code THEN 1 ELSE 0.6 END)
      * (CASE WHEN revision.delivery_mode = 'to_buyer' AND NOT coalesce(profile.delivery, false) THEN 0.5 ELSE 1 END),
    'keywords', CASE WHEN coalesce(cardinality(words), 0) = 0 THEN 0.5
      ELSE round(least(1, found_words::numeric / least(cardinality(words), 3)), 2) END,
    'responses', CASE WHEN invited < 3 THEN 0.5 ELSE round(answered::numeric / invited, 2) END,
    'speed', CASE WHEN hours IS NULL THEN 0.5 ELSE round(greatest(0, least(1, (168 - hours) / 144)), 2) END,
    'verification', CASE firm.verification_status WHEN 'approved' THEN 1 WHEN 'pending' THEN 0.5 ELSE 0 END,
    'contacts', CASE WHEN decided = 0 THEN 0.5 ELSE round(purchased::numeric / decided, 2) END);
  SELECT round(100 * sum(w.weight * (parts ->> w.feature)::numeric) / nullif(sum(w.weight), 0))
  INTO score FROM public.matching_weights w;
  RETURN jsonb_build_object('score', coalesce(score, 0)::integer, 'parts', parts);
END;
$$;
REVOKE ALL ON FUNCTION rfq_supplier_match(uuid, public.purchase_requests) FROM PUBLIC;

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

-- The buyer: how many suppliers suit its request (category, city, people in the company). A count, never names.
CREATE FUNCTION rfq_request_reach(request uuid) RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  found_request public.purchase_requests%ROWTYPE;
  reach integer;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND buyer_company_id = company;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  SELECT count(*) INTO reach FROM public.companies c
  WHERE c.is_supplier AND c.id <> company AND public.rfq_request_matches(c.id, found_request)
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = c.id);
  RETURN reach;
END;
$$;
REVOKE ALL ON FUNCTION rfq_request_reach(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_request_reach(uuid) TO smpl_app;
