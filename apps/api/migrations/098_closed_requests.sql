-- TAP-105: closed requests. The buyer decides who sees a request, keeps a list of own suppliers and invites them by a one-time link.
-- A supplier gets on the list only by accepting a link: nobody is written to or named without having agreed.
-- Off until invite_settings.enabled is set by the owner of the database.
CREATE TABLE invite_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO invite_settings DEFAULT VALUES;

-- What the buyer asks prices for. A supplier sees it: a budget estimate is not a promise to buy.
ALTER TABLE purchase_requests ADD COLUMN purpose text NOT NULL DEFAULT 'purchase' CHECK (purpose IN ('purchase', 'budget', 'research'));

CREATE TABLE company_suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_company_id uuid NOT NULL REFERENCES companies (id),
  supplier_company_id uuid NOT NULL REFERENCES companies (id),
  -- The request whose link was accepted: by its number the supplier knows the buyer without a name.
  request_id uuid NOT NULL,
  added_by uuid NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_company_id, supplier_company_id),
  CHECK (buyer_company_id <> supplier_company_id)
);
CREATE INDEX company_suppliers_supplier ON company_suppliers (supplier_company_id);

CREATE TABLE request_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  -- The buyer's own mark, for example "the cable depot". Contacts are refused.
  note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 100),
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  used_at timestamptz,
  used_by_company uuid REFERENCES companies (id),
  CHECK ((used_at IS NULL) = (used_by_company IS NULL)),
  CHECK (used_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX request_links_request ON request_links (request_id, created_at);

DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['invite_settings', 'company_suppliers', 'request_links'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;

CREATE FUNCTION invites_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT enabled FROM public.invite_settings $$;

/* The buyer's company, if the feature is on and the role allows it. */
CREATE FUNCTION invites_buyer(needed text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid;
BEGIN
  IF NOT public.invites_enabled() THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  company := public.rfq_buyer_company();
  PERFORM public.rfq_require(company, needed);
  RETURN company;
END;
$$;

/* An own open request, locked: links, invitations and their withdrawal go one after another. */
CREATE FUNCTION invites_request(request uuid) RETURNS purchase_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.invites_buyer('buy');
  r := public.rfq_lock_request(request);
  IF r.status <> 'open' OR r.offers_due_at <= now() THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The request is no longer open'; END IF;
  RETURN r;
END;
$$;

CREATE FUNCTION rfq_set_request_purpose(request uuid, value text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(public.rfq_buyer_company(), 'buy');
  r := public.rfq_lock_request(request);
  IF value IS NULL OR value NOT IN ('purchase', 'budget', 'research') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'purpose'; END IF;
  IF value = r.purpose THEN RETURN; END IF;
  -- Suppliers answered to what they were told.
  IF r.status <> 'draft' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The purpose is fixed after publication'; END IF;
  UPDATE public.purchase_requests SET purpose = value, updated_at = statement_timestamp() WHERE id = r.id;
END;
$$;

CREATE FUNCTION supplier_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := public.invites_buyer('read');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', c.legal_name, 'addedAt', s.added_at, 'invitations',
      (SELECT count(*) FROM public.request_invitations i JOIN public.purchase_requests p ON p.id = i.request_id
       WHERE i.supplier_company_id = s.supplier_company_id AND p.buyer_company_id = company)) ORDER BY c.legal_name, s.id), '[]'::jsonb)
    FROM public.company_suppliers s JOIN public.companies c ON c.id = s.supplier_company_id WHERE s.buyer_company_id = company);
END;
$$;

/* Ends the connection. Requests the supplier has not answered are closed to it; a sent offer stays as it is. */
CREATE FUNCTION supplier_part(connection public.company_suppliers) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM public.request_invitations i USING public.purchase_requests p
  WHERE p.id = i.request_id AND p.buyer_company_id = connection.buyer_company_id AND i.supplier_company_id = connection.supplier_company_id AND p.status = 'open'
    AND NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = p.id AND o.supplier_company_id = i.supplier_company_id);
  DELETE FROM public.company_suppliers WHERE id = connection.id;
END;
$$;

CREATE FUNCTION supplier_remove(connection uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.invites_buyer('buy');
  s public.company_suppliers%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.company_suppliers WHERE id = connection AND buyer_company_id = company FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found'; END IF;
  PERFORM public.supplier_part(s);
END;
$$;

/* Who may see this request by the buyer's choice. Companies invited by the operator are not named here. */
CREATE FUNCTION invite_board(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := public.invites_buyer('read');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = request AND buyer_company_id = company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  RETURN jsonb_build_object(
    'suppliers', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', c.legal_name, 'state',
        CASE WHEN EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = request AND o.supplier_company_id = s.supplier_company_id AND o.status = 'active') THEN 'answered'
             WHEN i.request_id IS NULL THEN 'none' WHEN i.viewed_at IS NOT NULL THEN 'seen' ELSE 'invited' END) ORDER BY c.legal_name, s.id), '[]'::jsonb)
      FROM public.company_suppliers s JOIN public.companies c ON c.id = s.supplier_company_id
      LEFT JOIN public.request_invitations i ON i.request_id = invite_board.request AND i.supplier_company_id = s.supplier_company_id
      WHERE s.buyer_company_id = company),
    'links', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'note', l.note, 'expiresAt', l.expires_at, 'state',
        CASE WHEN l.used_at IS NOT NULL THEN 'used' WHEN l.revoked_at IS NOT NULL THEN 'revoked' WHEN l.expires_at <= now() THEN 'expired' ELSE 'waiting' END) ORDER BY l.created_at DESC, l.id), '[]'::jsonb)
      FROM public.request_links l WHERE l.request_id = invite_board.request));
END;
$$;

CREATE FUNCTION invite_link(request uuid, mark text, token bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE := public.invites_request(request);
  made public.request_links%ROWTYPE;
BEGIN
  IF (SELECT count(*) FROM public.request_links l WHERE l.request_id = r.id) >= 50 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many links';
  END IF;
  INSERT INTO public.request_links (request_id, note, token_hash, created_by, expires_at)
  VALUES (r.id, public.legal_clean_text(mark, 'note', 1, 100), token, nullif(current_setting('smpl.user_id', true), '')::uuid, least(now() + interval '7 days', r.offers_due_at))
  RETURNING * INTO made;
  RETURN jsonb_build_object('id', made.id, 'expiresAt', made.expires_at);
END;
$$;

CREATE FUNCTION invite_link_revoke(link uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.invites_buyer('buy');
  l public.request_links%ROWTYPE;
BEGIN
  SELECT x.* INTO l FROM public.request_links x JOIN public.purchase_requests p ON p.id = x.request_id WHERE x.id = link AND p.buyer_company_id = company FOR UPDATE OF x;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found'; END IF;
  IF l.used_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The link is already used'; END IF;
  UPDATE public.request_links SET revoked_at = coalesce(revoked_at, now()) WHERE id = l.id;
END;
$$;

/* Invites a supplier from the own list, or takes the invitation back while there is no offer. */
CREATE FUNCTION invite_own(request uuid, connection uuid, wanted boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE := public.invites_request(request);
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  supplier uuid;
BEGIN
  SELECT supplier_company_id INTO supplier FROM public.company_suppliers WHERE id = connection AND buyer_company_id = r.buyer_company_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found'; END IF;
  IF wanted THEN
    IF public.rfq_company_blocked(supplier) OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = supplier AND is_supplier AND public.service_connected('rfq', id)) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM146', MESSAGE = 'This company cannot be invited';
    END IF;
    INSERT INTO public.request_invitations (request_id, supplier_company_id, invited_by) VALUES (r.id, supplier, me) ON CONFLICT DO NOTHING;
    IF FOUND THEN PERFORM public.rfq_request_event(r.id, me, 'buyer', 'invited', 'open', 'open', r.current_revision, NULL); END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM public.offers WHERE request_id = r.id AND supplier_company_id = supplier) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The supplier has answered';
    END IF;
    DELETE FROM public.request_invitations WHERE request_id = r.id AND supplier_company_id = supplier;
  END IF;
END;
$$;

/* A link that still opens something. Used, revoked, expired and made-up ones answer the same. */
CREATE FUNCTION invite_open(token bytea) RETURNS request_links
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE l public.request_links%ROWTYPE;
BEGIN
  IF public.invites_enabled() AND nullif(current_setting('smpl.user_id', true), '') IS NOT NULL THEN
    SELECT x.* INTO l FROM public.request_links x JOIN public.purchase_requests p ON p.id = x.request_id
    WHERE x.token_hash = token AND x.used_at IS NULL AND x.revoked_at IS NULL AND x.expires_at > now()
      AND p.status = 'open' AND p.offers_due_at > now() AND NOT public.rfq_company_blocked(p.buyer_company_id) FOR UPDATE OF x;
  END IF;
  IF l.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found'; END IF;
  RETURN l;
END;
$$;

/* Before accepting: the number, the section and the time. No title, no lines, no buyer. */
CREATE FUNCTION invite_look(token bytea) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('publicNo', p.public_no, 'categoryCode', p.category_code, 'offersDueAt', p.offers_due_at, 'expiresAt', l.expires_at)
  FROM public.invite_open(token) l JOIN public.purchase_requests p ON p.id = l.request_id
$$;

/* The supplier agrees: the buyer sees the company's name and may invite it again. */
CREATE FUNCTION invite_accept(token bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid;
  l public.request_links%ROWTYPE;
  r public.purchase_requests%ROWTYPE;
BEGIN
  IF NOT public.invites_enabled() THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found'; END IF;
  supplier := public.rfq_supplier_company();
  PERFORM public.rfq_require(supplier, 'sell');
  l := public.invite_open(token);
  SELECT * INTO r FROM public.purchase_requests WHERE id = l.request_id;
  IF r.buyer_company_id = supplier THEN RAISE EXCEPTION USING ERRCODE = 'SM146', MESSAGE = 'This company cannot be invited'; END IF;
  UPDATE public.request_links SET used_at = now(), used_by_company = supplier WHERE id = l.id;
  INSERT INTO public.company_suppliers (buyer_company_id, supplier_company_id, request_id, added_by) VALUES (r.buyer_company_id, supplier, r.id, l.created_by) ON CONFLICT DO NOTHING;
  INSERT INTO public.request_invitations (request_id, supplier_company_id, invited_by) VALUES (r.id, supplier, l.created_by) ON CONFLICT DO NOTHING;
  IF FOUND THEN PERFORM public.rfq_request_event(r.id, l.created_by, 'buyer', 'invited', 'open', 'open', r.current_revision, NULL); END IF;
  RETURN r.id;
END;
$$;

/* The supplier's side: who may invite it, by the number of the first request, and the way out. */
CREATE FUNCTION invite_buyers() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE supplier uuid;
BEGIN
  IF NOT public.invites_enabled() THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found'; END IF;
  supplier := public.rfq_supplier_company();
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'publicNo', p.public_no, 'since', s.added_at) ORDER BY s.added_at DESC, s.id), '[]'::jsonb)
    FROM public.company_suppliers s LEFT JOIN public.purchase_requests p ON p.id = s.request_id WHERE s.supplier_company_id = supplier);
END;
$$;

CREATE FUNCTION invite_leave(connection uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid;
  s public.company_suppliers%ROWTYPE;
BEGIN
  IF NOT public.invites_enabled() THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found'; END IF;
  supplier := public.rfq_supplier_company();
  PERFORM public.rfq_require(supplier, 'sell');
  SELECT * INTO s FROM public.company_suppliers WHERE id = connection AND supplier_company_id = supplier FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found'; END IF;
  PERFORM public.supplier_part(s);
END;
$$;

CREATE OR REPLACE FUNCTION public.rfq_invite_supplier(request uuid, supplier uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  operator uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  found_request public.purchase_requests%ROWTYPE := public.rfq_operator_request(request);
BEGIN
  -- A closed request is only for those the buyer chose.
  IF (found_request.visibility = 'invited' AND public.invites_enabled()) OR supplier IS NULL OR supplier = found_request.buyer_company_id
     OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = supplier AND is_supplier AND public.service_connected('rfq', id))
     OR NOT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = supplier) THEN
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
$function$;

CREATE OR REPLACE FUNCTION public.rfq_supplier_projection(request purchase_requests, supplier uuid, with_items boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'id', request.id, 'publicNo', request.public_no, 'title', r.title, 'categoryCode', request.category_code,
    'cityCode', request.city_code, 'neededBy', r.needed_by, 'offersDueAt', r.offers_due_at, 'revision', r.revision_no, 'purpose', request.purpose,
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
$function$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['invites_enabled()', 'rfq_set_request_purpose(uuid, text)', 'supplier_list()', 'supplier_remove(uuid)', 'invite_board(uuid)', 'invite_link(uuid, text, bytea)', 'invite_link_revoke(uuid)',
    'invite_own(uuid, uuid, boolean)', 'invite_look(bytea)', 'invite_accept(bytea)', 'invite_buyers()', 'invite_leave(uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO smpl_app';
  END LOOP;
  FOREACH f IN ARRAY ARRAY['invites_buyer(text)', 'invites_request(uuid)', 'supplier_part(company_suppliers)', 'invite_open(bytea)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
  END LOOP;
END;
$$;
