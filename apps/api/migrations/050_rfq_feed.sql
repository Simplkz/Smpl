-- C3 / TAP-027: the supplier feed and operator invitations (P0-core, manual matching).
-- A supplier sees open requests in its categories (a chosen section covers all its categories) and in the area it
-- serves, plus requests it was invited to. It sees them only through the functions below, as a projection with no
-- buyer company, no buyer ids and the budget only when the buyer made it visible. A request may be open to the feed
-- or only to invited suppliers. The operator (a moderator with an active second factor) lists open requests and
-- suitable suppliers, and invites suppliers.
-- Errors: SM142 request not found, SM145 company is not a supplier, SM146 invitation not allowed (+ C2 codes).

ALTER TABLE purchase_requests
  ADD COLUMN visibility text NOT NULL DEFAULT 'feed' CHECK (visibility IN ('feed', 'invited'));

CREATE TABLE request_invitations (
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  supplier_company_id uuid NOT NULL REFERENCES companies (id),
  invited_by uuid NOT NULL REFERENCES users (id),
  invited_at timestamptz NOT NULL DEFAULT now(),
  viewed_at timestamptz,
  PRIMARY KEY (request_id, supplier_company_id)
);
CREATE INDEX request_invitations_supplier ON request_invitations (supplier_company_id, invited_at DESC);

ALTER TABLE request_invitations ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON request_invitations FROM PUBLIC, smpl_app;
CREATE POLICY invitation_owner ON request_invitations TO CURRENT_USER USING (true) WITH CHECK (true);
-- A supplier reads its own invitations (no buyer data in them); nobody writes them directly.
CREATE POLICY invitation_supplier_read ON request_invitations FOR SELECT TO smpl_app
  USING (public.rfq_company_role(supplier_company_id) IS NOT NULL);
GRANT SELECT ON request_invitations TO smpl_app;

ALTER TABLE request_events DROP CONSTRAINT request_events_action_check;
ALTER TABLE request_events ADD CONSTRAINT request_events_action_check CHECK (action IN ('created', 'edited', 'submitted',
  'revised', 'approved', 'rejected', 'cancelled', 'closed', 'expired', 'invited', 'visibility'));

-- The buyer chooses who sees the request: the feed of suitable suppliers or only invited suppliers.
CREATE FUNCTION rfq_set_request_visibility(request uuid, value text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  current_request public.purchase_requests%ROWTYPE := public.rfq_lock_request(request);
BEGIN
  IF value IS NULL OR value NOT IN ('feed', 'invited') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'visibility';
  END IF;
  IF current_request.status NOT IN ('draft', 'pending_moderation', 'open') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The request is no longer open';
  END IF;
  IF value <> current_request.visibility THEN
    UPDATE public.purchase_requests SET visibility = value, updated_at = statement_timestamp() WHERE id = request;
    PERFORM public.rfq_request_event(request, actor, 'buyer', 'visibility', current_request.status, current_request.status,
      current_request.current_revision, value);
  END IF;
  RETURN value;
END;
$$;
REVOKE ALL ON FUNCTION rfq_set_request_visibility(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_set_request_visibility(uuid, text) TO smpl_app;

-- The supplier company of the transaction: the user is its member and the company is a supplier.
CREATE FUNCTION rfq_supplier_company() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = company AND is_supplier) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM145', MESSAGE = 'The company is not a supplier';
  END IF;
  RETURN company;
END;
$$;
REVOKE ALL ON FUNCTION rfq_supplier_company() FROM PUBLIC;

-- Does the request suit the supplier: a category or its section is among the supplier's categories, and the request
-- is in the supplier's city or the supplier serves the whole region (Offerme works only in Aktobe Region).
CREATE FUNCTION rfq_request_matches(supplier uuid, request public.purchase_requests) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
      SELECT 1 FROM public.supplier_categories s JOIN public.rfq_categories c ON c.code = request.category_code
      WHERE s.company_id = supplier AND s.category_code IN (c.code, c.parent_code))
    AND EXISTS (
      SELECT 1 FROM public.companies sc LEFT JOIN public.supplier_profiles p ON p.company_id = sc.id
      WHERE sc.id = supplier AND (sc.city_code = request.city_code OR p.service_area = 'region'));
$$;
REVOKE ALL ON FUNCTION rfq_request_matches(uuid, public.purchase_requests) FROM PUBLIC;

-- What a supplier may read about a request. No buyer company, no buyer or author ids, no moderation notes.
CREATE FUNCTION rfq_supplier_projection(request public.purchase_requests, supplier uuid, with_items boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', request.id, 'publicNo', request.public_no, 'title', r.title, 'categoryCode', request.category_code,
    'cityCode', request.city_code, 'neededBy', r.needed_by, 'offersDueAt', r.offers_due_at, 'revision', r.revision_no,
    'budgetMinor', CASE WHEN r.budget_visible THEN r.budget_minor::text END,
    'invited', i.request_id IS NOT NULL, 'publishedAt', request.published_at,
    'itemCount', (SELECT count(*) FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)
  ) || CASE WHEN with_items THEN jsonb_build_object(
    'description', r.description, 'paymentTerms', r.payment_terms, 'vatRequired', r.vat_required,
    'deliveryMode', r.delivery_mode, 'partialAllowed', r.partial_allowed,
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', x.line_no, 'name', x.name, 'brand', x.brand,
                'model', x.model, 'specs', x.specs, 'qty', trim(trailing '.' FROM trim(trailing '0' FROM x.requested_qty::text)),
                'unit', x.unit_code, 'analogsAllowed', x.analogs_allowed) ORDER BY x.line_no), '[]'::jsonb)
              FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)
  ) ELSE '{}'::jsonb END
  FROM public.request_revisions r
  LEFT JOIN public.request_invitations i ON i.request_id = request.id AND i.supplier_company_id = supplier
  WHERE r.request_id = request.id AND r.revision_no = request.current_revision;
$$;
REVOKE ALL ON FUNCTION rfq_supplier_projection(public.purchase_requests, uuid, boolean) FROM PUBLIC;

-- The feed: 'matching' = open feed requests that suit the supplier; 'invited' = open requests it was invited to.
-- Never the supplier's own requests. Newest first, at most 200.
CREATE FUNCTION rfq_supplier_feed(scope text) RETURNS jsonb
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
  SELECT coalesce(jsonb_agg(public.rfq_supplier_projection(p, supplier, false) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
  INTO result
  FROM (
    SELECT * FROM public.purchase_requests p
    WHERE p.status = 'open' AND p.buyer_company_id <> supplier
      AND CASE WHEN scope = 'invited'
            THEN EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = p.id AND i.supplier_company_id = supplier)
            ELSE p.visibility = 'feed' AND public.rfq_request_matches(supplier, p) END
    ORDER BY p.published_at DESC, p.id
    LIMIT 200
  ) AS p;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION rfq_supplier_feed(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_supplier_feed(text) TO smpl_app;

-- One request for a supplier, with terms and items, if the supplier may see it. Opening an invitation marks it viewed.
CREATE FUNCTION rfq_supplier_request(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  found_request public.purchase_requests%ROWTYPE;
  invited boolean;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND status = 'open' AND buyer_company_id <> supplier;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  invited := EXISTS (SELECT 1 FROM public.request_invitations WHERE request_id = request AND supplier_company_id = supplier);
  IF NOT invited AND NOT (found_request.visibility = 'feed' AND public.rfq_request_matches(supplier, found_request)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  IF invited THEN
    UPDATE public.request_invitations SET viewed_at = statement_timestamp()
    WHERE request_id = request AND supplier_company_id = supplier AND viewed_at IS NULL;
  END IF;
  RETURN public.rfq_supplier_projection(found_request, supplier, true);
END;
$$;
REVOKE ALL ON FUNCTION rfq_supplier_request(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_supplier_request(uuid) TO smpl_app;

-- Operator: open requests (not of the operator's own companies) with the number of invitations.
CREATE FUNCTION rfq_operator_open_requests() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  operator uuid := public.rfq_require_moderator();
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT coalesce(jsonb_agg(entry ORDER BY published_at DESC, id), '[]'::jsonb) INTO result
  FROM (
    SELECT p.published_at, p.id, jsonb_build_object(
      'id', p.id, 'publicNo', p.public_no, 'title', p.title, 'categoryCode', p.category_code, 'cityCode', p.city_code,
      'visibility', p.visibility, 'offersDueAt', p.offers_due_at, 'company', c.legal_name,
      'invitations', (SELECT count(*) FROM public.request_invitations i WHERE i.request_id = p.id)
    ) AS entry
    FROM public.purchase_requests p JOIN public.companies c ON c.id = p.buyer_company_id
    WHERE p.status = 'open'
      AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = p.buyer_company_id AND m.user_id = operator)
    ORDER BY p.published_at DESC, p.id
    LIMIT 200
  ) AS open_requests;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION rfq_operator_open_requests() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_operator_open_requests() TO smpl_app;

-- Operator: an open request the operator may work on, locked.
CREATE FUNCTION rfq_operator_request(request uuid) RETURNS public.purchase_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  operator uuid := public.rfq_require_moderator();
  found_request public.purchase_requests%ROWTYPE;
BEGIN
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.company_members m
                          WHERE m.company_id = found_request.buyer_company_id AND m.user_id = operator) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  IF found_request.status <> 'open' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only an open request takes invitations';
  END IF;
  RETURN found_request;
END;
$$;
REVOKE ALL ON FUNCTION rfq_operator_request(uuid) FROM PUBLIC;

-- Operator: suppliers that suit the request, for manual invitation. Matching ones first; the buyer company never.
CREATE FUNCTION rfq_invitation_candidates(request uuid) RETURNS jsonb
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
  WHERE c.is_supplier AND c.id <> found_request.buyer_company_id AND public.rfq_request_matches(c.id, found_request);
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION rfq_invitation_candidates(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_invitation_candidates(uuid) TO smpl_app;

-- Operator: invites a supplier company to an open request. Any supplier may be invited (the operator may know a
-- supplier outside the listed categories), except the buyer company itself. Returns 'invited' or 'already'.
CREATE FUNCTION rfq_invite_supplier(request uuid, supplier uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  operator uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  found_request public.purchase_requests%ROWTYPE := public.rfq_operator_request(request);
BEGIN
  IF supplier IS NULL OR supplier = found_request.buyer_company_id
     OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = supplier AND is_supplier) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM146', MESSAGE = 'This company cannot be invited';
  END IF;
  INSERT INTO public.request_invitations (request_id, supplier_company_id, invited_by) VALUES (request, supplier, operator)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'already';
  END IF;
  -- The buyer's history shows that an invitation was sent, not to whom.
  PERFORM public.rfq_request_event(request, operator, 'moderator', 'invited', 'open', 'open', found_request.current_revision, NULL);
  RETURN 'invited';
END;
$$;
REVOKE ALL ON FUNCTION rfq_invite_supplier(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_invite_supplier(uuid, uuid) TO smpl_app;

ALTER TABLE moderator_audit DROP CONSTRAINT moderator_audit_action_check;
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK (
  (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'auditor_grant', 'auditor_revoke', 'mfa_invite'))
  OR (actor_user_id IS NOT NULL AND action IN (
    'mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed', 'mfa_recovery_started', 'mfa_recovery_completed',
    'mfa_verify', 'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment',
    'review_queue', 'review_decision', 'question_queue', 'question_decision', 'claim_queue', 'claim_decision',
    'request_queue', 'request_approve', 'request_reject', 'request_open_list', 'request_candidates', 'request_invite'
  ))
);
