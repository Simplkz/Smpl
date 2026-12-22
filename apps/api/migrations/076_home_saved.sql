-- TAP-055: the home page of a company (what to do today), requests a supplier saved, and how many offers a request has.
-- Nothing here holds personal data: a saved request is two ids and a date, shared by the company.

CREATE TABLE saved_requests (
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, request_id)
);
CREATE INDEX saved_requests_request ON saved_requests (request_id);
ALTER TABLE saved_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON saved_requests FROM PUBLIC, smpl_app;
CREATE POLICY saved_requests_owner ON saved_requests TO CURRENT_USER USING (true) WITH CHECK (true);

-- Marks on a request in the supplier's lists: saved by the company, already answered.
CREATE FUNCTION rfq_supplier_marks(request uuid, supplier uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'saved', EXISTS (SELECT 1 FROM public.saved_requests s WHERE s.company_id = supplier AND s.request_id = request),
    'answered', EXISTS (SELECT 1 FROM public.offers o WHERE o.supplier_company_id = supplier AND o.request_id = request AND o.status = 'active'));
$$;
REVOKE ALL ON FUNCTION rfq_supplier_marks(uuid, uuid) FROM PUBLIC;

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
  SELECT coalesce(jsonb_agg(public.rfq_supplier_projection(p, supplier, false) || public.rfq_supplier_marks(p.id, supplier) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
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
  RETURN public.rfq_supplier_projection(found_request, supplier, true) || public.rfq_supplier_marks(found_request.id, supplier);
END;
$$;

-- Saves a request the supplier can see now, or takes it off the list (always allowed).
CREATE FUNCTION rfq_save_mark(request uuid, keep boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  found_request public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  IF NOT keep THEN
    DELETE FROM public.saved_requests WHERE company_id = supplier AND request_id = request;
    RETURN;
  END IF;
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND status = 'open' AND buyer_company_id <> supplier;
  IF NOT FOUND OR NOT public.rfq_supplier_can_see(supplier, found_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  INSERT INTO public.saved_requests (company_id, request_id) VALUES (supplier, request) ON CONFLICT DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION rfq_save_mark(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_save_mark(uuid, boolean) TO smpl_app;

-- Saved requests, the nearest deadline first. One that is over keeps its number and title only; one the supplier may
-- no longer see is left out.
CREATE FUNCTION rfq_saved_requests() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT coalesce(jsonb_agg(CASE WHEN p.status = 'open'
      THEN public.rfq_supplier_projection(p, supplier, false)
      ELSE jsonb_build_object('id', p.id, 'publicNo', p.public_no, 'title', p.title, 'categoryCode', p.category_code, 'cityCode', p.city_code,
        'offersDueAt', p.offers_due_at) END
      || jsonb_build_object('status', p.status) || public.rfq_supplier_marks(p.id, supplier)
      ORDER BY p.status <> 'open', p.offers_due_at, p.id), '[]'::jsonb)
  INTO result
  FROM public.purchase_requests p
  WHERE p.id IN (SELECT s.request_id FROM public.saved_requests s WHERE s.company_id = supplier ORDER BY s.saved_at DESC LIMIT 200)
    AND p.published_at IS NOT NULL AND public.rfq_supplier_can_see(supplier, p);
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION rfq_saved_requests() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_saved_requests() TO smpl_app;

-- Active offers on each request of the buyer: numbers only, for its list.
CREATE FUNCTION rfq_offer_counts() RETURNS TABLE (request_id uuid, offers integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(buyer, 'read');
  RETURN QUERY SELECT o.request_id, count(*)::integer FROM public.offers o
    JOIN public.purchase_requests p ON p.id = o.request_id
    WHERE p.buyer_company_id = buyer AND o.status = 'active' GROUP BY o.request_id;
END;
$$;
REVOKE ALL ON FUNCTION rfq_offer_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_offer_counts() TO smpl_app;

-- The home page: first steps, numbers, and what needs a decision. Only what the member's role can act on is listed.
CREATE FUNCTION rfq_home() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  member_role text := public.rfq_require(company, 'read');
  c public.companies%ROWTYPE;
  buys boolean;
  sells boolean;
  soon timestamptz := now() + interval '48 hours';
  feed jsonb;
  buyer jsonb;
  supplier jsonb;
  todo jsonb := '[]'::jsonb;
  part jsonb;
BEGIN
  IF public.rfq_company_blocked(company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked';
  END IF;
  SELECT * INTO c FROM public.companies WHERE id = company;
  buys := c.is_buyer AND public.rfq_role_allows(member_role, 'buy');
  sells := c.is_supplier AND public.rfq_role_allows(member_role, 'sell');
  PERFORM public.rfq_expire_requests();

  IF c.is_buyer THEN
    SELECT jsonb_build_object('open', count(*) FILTER (WHERE p.status = 'open'), 'draft', count(*) FILTER (WHERE p.status = 'draft'),
      'moderation', count(*) FILTER (WHERE p.status = 'pending_moderation'), 'expired', count(*) FILTER (WHERE p.status = 'expired'),
      'offers', (SELECT count(*) FROM public.offers o JOIN public.purchase_requests q ON q.id = o.request_id
        WHERE q.buyer_company_id = company AND q.status IN ('open', 'expired') AND o.status = 'active'))
    INTO buyer FROM public.purchase_requests p WHERE p.buyer_company_id = company;
  END IF;
  IF c.is_supplier THEN
    feed := public.rfq_supplier_feed('matching');
    SELECT jsonb_build_object(
      'matching', (SELECT count(*) FROM jsonb_array_elements(feed) x WHERE NOT (x->>'answered')::boolean),
      'saved', (SELECT count(*) FROM public.saved_requests s JOIN public.purchase_requests p ON p.id = s.request_id
        WHERE s.company_id = company AND p.status = 'open' AND public.rfq_supplier_can_see(company, p)),
      'offers', (SELECT count(*) FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
        WHERE o.supplier_company_id = company AND o.status = 'active' AND p.status IN ('open', 'expired')))
    INTO supplier;
  END IF;

  IF buys THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'requestId', x.id, 'publicNo', x.public_no, 'title', x.title, 'at', x.at, 'n', x.n)), '[]'::jsonb)
    INTO part FROM (
      SELECT p.id, p.public_no, p.title, k.kind, k.n, CASE WHEN p.status = 'draft' THEN NULL ELSE p.offers_due_at END AS at
      FROM public.purchase_requests p
      CROSS JOIN LATERAL (SELECT (SELECT count(*)::integer FROM public.offers o WHERE o.request_id = p.id AND o.status = 'active') AS offers,
        (SELECT count(*)::integer FROM public.request_questions q WHERE q.request_id = p.id AND q.answer IS NULL AND q.hidden_at IS NULL) AS asked,
        EXISTS (SELECT 1 FROM public.request_selections s WHERE s.request_id = p.id)
          OR EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.request_id = p.id AND a.cancelled_at IS NULL) AS decided) f
      CROSS JOIN LATERAL (VALUES
        ('returned', p.status = 'draft' AND p.moderation_reason IS NOT NULL, NULL::integer),
        ('question', p.status = 'open' AND f.asked > 0, f.asked),
        ('decide', p.status = 'expired' AND NOT f.decided, f.offers),
        ('compare', p.status = 'open' AND f.offers > 0 AND NOT f.decided, f.offers),
        ('no_offers', p.status = 'open' AND f.offers = 0 AND p.offers_due_at < soon, NULL)) AS k (kind, applies, n)
      WHERE p.buyer_company_id = company AND p.status IN ('draft', 'open', 'expired') AND k.applies
      ORDER BY p.offers_due_at, p.id LIMIT 20) x;
    todo := todo || part;
  END IF;
  IF sells THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'requestId', x.id, 'publicNo', x.public_no, 'title', x.title, 'at', x.at, 'n', NULL)), '[]'::jsonb)
    INTO part FROM (
      SELECT p.id, p.public_no, p.title, p.offers_due_at AS at, CASE WHEN i.request_id IS NOT NULL THEN 'invited' ELSE 'saved_due' END AS kind
      FROM public.purchase_requests p
      LEFT JOIN public.request_invitations i ON i.request_id = p.id AND i.supplier_company_id = company
      LEFT JOIN public.saved_requests s ON s.request_id = p.id AND s.company_id = company
      WHERE p.status = 'open' AND (i.request_id IS NOT NULL OR (s.request_id IS NOT NULL AND p.offers_due_at < soon))
        AND public.rfq_supplier_can_see(company, p)
        AND NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = p.id AND o.supplier_company_id = company)
      UNION ALL
      SELECT p.id, p.public_no, p.title, o.valid_until, 'offer_ends'
      FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
      WHERE o.supplier_company_id = company AND o.status = 'active' AND p.status = 'open' AND o.valid_until < soon AND public.rfq_supplier_can_see(company, p)
      ORDER BY 4, 1 LIMIT 20) x;
    todo := todo || part;
  END IF;

  RETURN jsonb_build_object('buyer', buyer, 'supplier', supplier, 'todo', todo, 'setup', jsonb_build_object(
    'contact', CASE WHEN public.legal_strict() THEN EXISTS (SELECT 1 FROM public.contact_roles r WHERE r.company_id = company AND r.status = 'CONFIRMED')
      ELSE EXISTS (SELECT 1 FROM public.company_rfq_contacts r WHERE r.company_id = company) END,
    'profile', EXISTS (SELECT 1 FROM public.supplier_categories s WHERE s.company_id = company),
    'request', EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.buyer_company_id = company AND p.status <> 'draft'),
    'offer', EXISTS (SELECT 1 FROM public.offers o WHERE o.supplier_company_id = company),
    'verification', c.verification_status));
END;
$$;
REVOKE ALL ON FUNCTION rfq_home() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_home() TO smpl_app;
