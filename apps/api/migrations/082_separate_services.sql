-- CR-003 / TAP-064: RFQ and Wholesale are two services. Being a member of a company opens neither of them: the company connects a service
-- (who confirmed the authority, which rules, which sides) and each person is given a role in it. A role in one says nothing about the other.
CREATE TABLE service_enrollments (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  service text NOT NULL CHECK (service IN ('rfq', 'wholesale')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected')),
  -- The sides of Wholesale. Those of RFQ stay where they have always been: companies.is_buyer and is_supplier.
  buys boolean,
  sells boolean,
  -- Empty for companies that were here before this migration: nobody was asked.
  authority_confirmed_at timestamptz,
  rules_version text,
  connected_by uuid REFERENCES users(id),
  connected_at timestamptz NOT NULL DEFAULT now(),
  disconnected_by uuid REFERENCES users(id),
  disconnected_at timestamptz,
  PRIMARY KEY (company_id, service),
  CHECK (CASE service WHEN 'wholesale' THEN buys IS NOT NULL AND sells IS NOT NULL AND (buys OR sells) ELSE buys IS NULL AND sells IS NULL END),
  CHECK ((status = 'disconnected') = (disconnected_at IS NOT NULL))
);
CREATE TABLE service_roles (
  company_id uuid NOT NULL,
  user_id uuid NOT NULL,
  service text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'member', 'procurement', 'sales', 'viewer')),
  granted_by uuid REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id, service),
  FOREIGN KEY (company_id, user_id) REFERENCES company_members(company_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, service) REFERENCES service_enrollments(company_id, service) ON DELETE CASCADE
);
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service_enrollments', 'service_roles'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, smpl_app', t);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', t || '_owner', t);
  END LOOP;
END;
$$;
-- {"rfq": "sales"}: what the person gets when the invitation is accepted.
ALTER TABLE company_invitations ADD COLUMN services jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(services) = 'object');
ALTER TABLE company_team_events ADD COLUMN service text CHECK (service IN ('rfq', 'wholesale'));
ALTER TABLE company_team_events DROP CONSTRAINT company_team_events_action_check;
ALTER TABLE company_team_events ADD CONSTRAINT company_team_events_action_check CHECK (action IN ('joined', 'role_changed', 'removed', 'left', 'invited',
  'invitation_revoked', 'service_connected', 'service_disconnected', 'service_role'));
ALTER TABLE notification_settings ADD COLUMN ws_email_new_requests boolean NOT NULL DEFAULT true, ADD COLUMN ws_email_offers boolean NOT NULL DEFAULT true,
  ADD COLUMN ws_email_selection boolean NOT NULL DEFAULT true;
GRANT UPDATE (ws_email_new_requests, ws_email_offers, ws_email_selection) ON notification_settings TO smpl_app;

-- Those who are here keep what they had. RFQ: every company. Wholesale: only a company that has something in it.
SET LOCAL smpl.company_roles = 'on';
INSERT INTO service_enrollments (company_id, service, connected_at) SELECT id, 'rfq', created_at FROM companies;
INSERT INTO service_enrollments (company_id, service, buys, sells)
SELECT c.id, 'wholesale', c.is_buyer, c.is_supplier FROM companies c WHERE c.id IN (
  SELECT company_id FROM ws_locations UNION SELECT seller_company_id FROM ws_listings UNION SELECT seller_company_id FROM ws_terms
  UNION SELECT buyer_company_id FROM ws_clients UNION SELECT buyer_company_id FROM ws_requests UNION SELECT seller_company_id FROM ws_requests);
INSERT INTO service_roles (company_id, user_id, service, role)
SELECT m.company_id, m.user_id, e.service, CASE m.role WHEN 'owner' THEN 'admin' ELSE m.role END
FROM company_members m JOIN service_enrollments e ON e.company_id = m.company_id;
UPDATE notification_settings SET ws_email_new_requests = email_new_requests, ws_email_offers = email_offers, ws_email_selection = email_selection;
UPDATE company_invitations SET services = jsonb_build_object('rfq', role) WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- ---------- Who may do what ----------
/* The role in the company itself: its people, details, blocks. */
CREATE FUNCTION company_role(company uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.role FROM public.company_members m
  WHERE m.company_id = company
    AND company = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid;
$$;
CREATE FUNCTION company_require(company uuid, permission text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  member_role text := public.company_role(company);
BEGIN
  IF company IS NULL OR member_role IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found'; END IF;
  IF permission NOT IN ('read', 'act', 'buy', 'sell', 'members') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'permission'; END IF;
  IF NOT public.rfq_role_allows(member_role, permission) THEN RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Your role does not allow this'; END IF;
  RETURN member_role;
END;
$$;
CREATE FUNCTION service_connected(service text, company uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM public.service_enrollments e WHERE e.company_id = company AND e.service = service_connected.service AND e.status = 'active') $$;
/* The role of the person in one service of the company they act for; empty when the company has not connected it or nobody gave them a role. */
CREATE FUNCTION service_role(service text, company uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT r.role FROM public.service_roles r JOIN public.service_enrollments e ON e.company_id = r.company_id AND e.service = r.service
  WHERE r.company_id = company AND r.service = service_role.service AND e.status = 'active'
    AND company = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND r.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid;
$$;
CREATE FUNCTION service_require(service text, company uuid, permission text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  member_role text := public.service_role(service, company);
BEGIN
  IF company IS NULL OR public.company_role(company) IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found'; END IF;
  IF permission NOT IN ('read', 'act', 'buy', 'sell', 'members') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'permission'; END IF;
  IF member_role IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM153', DETAIL = service,
      MESSAGE = CASE WHEN public.service_connected(service, company) THEN 'no_service_role' ELSE 'service_not_connected' END;
  END IF;
  IF NOT public.rfq_role_allows(member_role, permission) THEN RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Your role does not allow this'; END IF;
  RETURN member_role;
END;
$$;
/* From here on these two speak of the service RFQ only. */
CREATE OR REPLACE FUNCTION rfq_company_role(company uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.service_role('rfq', company) $$;
CREATE OR REPLACE FUNCTION rfq_require(company uuid, permission text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.service_require('rfq', company, permission) $$;
CREATE OR REPLACE FUNCTION ws_side(side text, permission text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.service_require('wholesale', company, 'read');
  IF NOT EXISTS (SELECT 1 FROM public.service_enrollments e WHERE e.company_id = company AND e.service = 'wholesale' AND CASE side WHEN 'seller' THEN e.sells ELSE e.buys END) THEN
    IF side = 'seller' THEN RAISE EXCEPTION USING ERRCODE = 'SM145', MESSAGE = 'The company is not a supplier'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'SM143', MESSAGE = 'The company is not a buyer';
  END IF;
  IF public.rfq_company_blocked(company) THEN RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked'; END IF;
  PERFORM public.service_require('wholesale', company, permission);
  RETURN company;
END;
$$;
CREATE OR REPLACE FUNCTION ws_seller_open(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.wholesale = 'on'
AS $$
  SELECT NOT public.rfq_company_blocked(seller)
    AND EXISTS (SELECT 1 FROM public.service_enrollments e WHERE e.company_id = seller AND e.service = 'wholesale' AND e.status = 'active' AND e.sells)
$$;
CREATE OR REPLACE FUNCTION rfq_notify_company(company uuid, notice_kind text, request uuid, event text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.rfq_notifications (recipient_id, company_id, kind, request_id, event_key)
  SELECT m.user_id, company, notice_kind, request, event || ':' || m.user_id
  FROM public.service_roles m JOIN public.service_enrollments e ON e.company_id = m.company_id AND e.service = m.service AND e.status = 'active'
  WHERE m.company_id = company AND m.service = 'rfq'
    AND (m.role = 'viewer' OR CASE
      WHEN notice_kind IN ('offer_received', 'request_rejected', 'question_asked') THEN public.rfq_role_allows(m.role, 'buy')
      WHEN notice_kind IN ('request_matched', 'request_invited', 'request_revised', 'supplier_selected', 'lines_allocated', 'question_answered')
        THEN public.rfq_role_allows(m.role, 'sell')
      ELSE true END)
  ON CONFLICT (event_key) DO NOTHING;
$$;
CREATE OR REPLACE FUNCTION ws_notify(company uuid, side text, notice_kind text, event text, request uuid, listing uuid, party uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.rfq_notify = 'on'
AS $$
  INSERT INTO public.ws_notices (recipient_id, company_id, kind, request_id, listing_id, party_id, event_key)
  SELECT m.user_id, company, notice_kind, request, listing, party, event || ':' || m.user_id
  FROM public.service_roles m JOIN public.service_enrollments e ON e.company_id = m.company_id AND e.service = m.service AND e.status = 'active'
  WHERE m.company_id = company AND m.service = 'wholesale' AND (side IS NULL OR m.role = 'viewer' OR public.rfq_role_allows(m.role, side))
  ON CONFLICT (event_key) DO NOTHING;
$$;

-- ---------- Connecting, roles, leaving ----------
/* {"rfq": "sales"} of one person, connected services only. */
CREATE FUNCTION member_services(company uuid, person uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_object_agg(r.service, r.role), '{}'::jsonb) FROM public.service_roles r
  JOIN public.service_enrollments e ON e.company_id = r.company_id AND e.service = r.service AND e.status = 'active'
  WHERE r.company_id = company AND r.user_id = person;
$$;
/* For a member: the services the company has or had, with the person's own role in each. */
CREATE FUNCTION company_services(company uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  SELECT coalesce(jsonb_object_agg(e.service, jsonb_build_object('status', e.status, 'role', CASE WHEN e.status = 'active' THEN r.role END,
      'isBuyer', coalesce(e.buys, c.is_buyer), 'isSupplier', coalesce(e.sells, c.is_supplier), 'connectedAt', e.connected_at)), '{}'::jsonb)
  FROM public.service_enrollments e JOIN public.companies c ON c.id = e.company_id
  JOIN public.company_members m ON m.company_id = e.company_id AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  LEFT JOIN public.service_roles r ON r.company_id = e.company_id AND r.service = e.service AND r.user_id = m.user_id
  WHERE e.company_id = company;
$$;
CREATE FUNCTION service_event(company uuid, happened text, about text, person uuid, was text, becomes text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.team_journal = 'on'
AS $$
  INSERT INTO public.company_team_events (company_id, actor_id, action, target_user_id, old_role, new_role, service)
  VALUES (company, nullif(current_setting('smpl.user_id', true), '')::uuid, happened, person, was, becomes, about);
$$;
/* form: {authority: true, rules: true, isBuyer, isSupplier}. The one who connects becomes the administrator of the service; nobody else gets a role. */
CREATE FUNCTION service_connect(about text, form jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  buys boolean := coalesce((form->>'isBuyer')::boolean, false);
  sells boolean := coalesce((form->>'isSupplier')::boolean, false);
  whole boolean := about = 'wholesale';
  -- A company made the old way, without a word about services: it works, but no confirmation is made up for it.
  implied boolean := form->'implied' IS NOT DISTINCT FROM 'true'::jsonb;
BEGIN
  PERFORM public.company_require(company, 'members');
  IF about IS NULL OR about NOT IN ('rfq', 'wholesale') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'service'; END IF;
  IF public.rfq_company_blocked(company) THEN RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked'; END IF;
  IF NOT implied AND form->'authority' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'authority'; END IF;
  IF NOT implied AND form->'rules' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'rules'; END IF;
  IF NOT buys AND NOT sells THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'isBuyer'; END IF;
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  IF public.service_connected(about, company) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already connected'; END IF;
  INSERT INTO public.service_enrollments (company_id, service, buys, sells, authority_confirmed_at, rules_version, connected_by)
  VALUES (company, about, CASE WHEN whole THEN buys END, CASE WHEN whole THEN sells END, CASE WHEN NOT implied THEN now() END,
    CASE WHEN NOT implied THEN (SELECT e.version FROM public.consent_editions e WHERE e.kind = 'rules' AND e.retired_at IS NULL) END, me)
  ON CONFLICT (company_id, service) DO UPDATE SET status = 'active', buys = excluded.buys, sells = excluded.sells, rules_version = excluded.rules_version,
    authority_confirmed_at = excluded.authority_confirmed_at, connected_by = me, connected_at = now(), disconnected_by = NULL, disconnected_at = NULL;
  IF NOT whole THEN UPDATE public.companies SET is_buyer = buys, is_supplier = sells, updated_at = now() WHERE id = company; END IF;
  INSERT INTO public.service_roles (company_id, user_id, service, role, granted_by) VALUES (company, me, about, 'admin', me)
  ON CONFLICT (company_id, user_id, service) DO UPDATE SET role = 'admin', granted_by = me, granted_at = now();
  PERFORM public.service_event(company, 'service_connected', about, me, NULL, 'admin');
  RETURN public.company_services(company);
END;
$$;
/* What the company does in Wholesale. RFQ keeps its own way: the company profile. */
CREATE FUNCTION service_sides(is_buyer boolean, is_supplier boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.company_require(company, 'members');
  IF NOT coalesce(is_buyer, false) AND NOT coalesce(is_supplier, false) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'isBuyer'; END IF;
  UPDATE public.service_enrollments SET buys = coalesce(is_buyer, false), sells = coalesce(is_supplier, false)
  WHERE company_id = company AND service = 'wholesale' AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM153', MESSAGE = 'service_not_connected', DETAIL = 'wholesale'; END IF;
  RETURN public.company_services(company);
END;
$$;
/* Only the owner, and only when nobody waits for the company in this service. Nothing is deleted: connecting again brings the data and the roles
   back; until then the general retention rules apply. The other service does not notice. */
CREATE FUNCTION service_disconnect(about text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  IF public.company_require(company, 'read') <> 'owner' THEN RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the owner disconnects a service'; END IF;
  PERFORM 1 FROM public.service_enrollments WHERE company_id = company AND service = about AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM153', MESSAGE = 'service_not_connected', DETAIL = about; END IF;
  IF (CASE about WHEN 'rfq' THEN
      EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.buyer_company_id = company AND p.status IN ('pending_moderation', 'open'))
      OR EXISTS (SELECT 1 FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
        WHERE o.supplier_company_id = company AND o.status = 'active' AND p.status IN ('open', 'expired'))
    ELSE EXISTS (SELECT 1 FROM public.ws_requests r WHERE company IN (r.buyer_company_id, r.seller_company_id)
        AND r.state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED')) END) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'service_busy';
  END IF;
  UPDATE public.service_enrollments SET status = 'disconnected', disconnected_at = now(), disconnected_by = nullif(current_setting('smpl.user_id', true), '')::uuid
  WHERE company_id = company AND service = about;
  PERFORM public.service_event(company, 'service_disconnected', about, NULL, NULL, NULL);
  RETURN public.company_services(company);
END;
$$;
/* An empty role takes the service away from the person. */
CREATE FUNCTION service_set_role(member uuid, about text, new_role text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  my_role text := public.company_require(company, 'members');
  their_role text;
  was text;
BEGIN
  IF about IS NULL OR about NOT IN ('rfq', 'wholesale') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'service'; END IF;
  IF new_role NOT IN ('admin', 'member', 'procurement', 'sales', 'viewer') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'role'; END IF;
  SELECT role INTO their_role FROM public.company_members WHERE company_id = company AND user_id = member FOR UPDATE;
  IF their_role IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Member not found'; END IF;
  IF my_role <> 'owner' AND member <> me AND their_role IN ('owner', 'admin') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'This role cannot be changed here';
  END IF;
  IF NOT public.service_connected(about, company) THEN RAISE EXCEPTION USING ERRCODE = 'SM153', MESSAGE = 'service_not_connected', DETAIL = about; END IF;
  SELECT r.role INTO was FROM public.service_roles r WHERE r.company_id = company AND r.user_id = member AND r.service = about;
  IF was IS NOT DISTINCT FROM new_role THEN RETURN; END IF;
  IF new_role IS NULL THEN
    DELETE FROM public.service_roles r WHERE r.company_id = company AND r.user_id = member AND r.service = about;
    -- What they were told in this service was for the role they no longer have.
    IF about = 'rfq' THEN DELETE FROM public.rfq_notifications n WHERE n.company_id = company AND n.recipient_id = member;
    ELSE DELETE FROM public.ws_notices n WHERE n.company_id = company AND n.recipient_id = member; END IF;
  ELSE
    INSERT INTO public.service_roles (company_id, user_id, service, role, granted_by) VALUES (company, member, about, new_role, me)
    ON CONFLICT (company_id, user_id, service) DO UPDATE SET role = excluded.role, granted_by = me, granted_at = now();
  END IF;
  PERFORM public.service_event(company, 'service_role', about, member, was, new_role);
END;
$$;
/* One change of a colleague: the role in the company (or empty: as it is) and roles in services. Without a word about services
   (the way of RFQ before CR-003) the role is for the company and for RFQ, where the person has it. Never for Wholesale. */
CREATE FUNCTION team_set(member uuid, new_role text, services jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  x record;
BEGIN
  IF new_role IS NOT NULL THEN PERFORM public.rfq_set_member_role(member, new_role); END IF;
  IF services IS NULL THEN
    IF public.member_services(company, member) ? 'rfq' THEN PERFORM public.service_set_role(member, 'rfq', new_role); END IF;
    RETURN;
  END IF;
  FOR x IN SELECT key, value FROM jsonb_each_text(services) ORDER BY key LOOP PERFORM public.service_set_role(member, x.key, x.value); END LOOP;
END;
$$;
/* What an invitation gives. The same rule for silence as in team_set. */
CREATE FUNCTION invitation_services(invitation uuid, wanted jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  x record;
  result jsonb;
BEGIN
  PERFORM public.company_require(company, 'members');
  IF wanted IS NULL THEN
    wanted := CASE WHEN public.service_connected('rfq', company) THEN (SELECT jsonb_build_object('rfq', i.role) FROM public.company_invitations i WHERE i.id = invitation) ELSE '{}' END;
  END IF;
  FOR x IN SELECT key, value FROM jsonb_each_text(wanted) LOOP
    IF x.value IS NULL OR x.value NOT IN ('admin', 'member', 'procurement', 'sales', 'viewer') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'services'; END IF;
    IF NOT public.service_connected(x.key, company) THEN RAISE EXCEPTION USING ERRCODE = 'SM153', MESSAGE = 'service_not_connected', DETAIL = x.key; END IF;
  END LOOP;
  UPDATE public.company_invitations SET services = wanted WHERE id = invitation AND company_id = company AND accepted_at IS NULL RETURNING services INTO result;
  RETURN result;
END;
$$;
CREATE FUNCTION invited_services(invitation uuid, person uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.service_roles (company_id, user_id, service, role, granted_by)
  SELECT i.company_id, person, x.key, x.value, i.invited_by FROM public.company_invitations i CROSS JOIN LATERAL jsonb_each_text(i.services) x
  WHERE i.id = invitation AND public.service_connected(x.key, i.company_id);
$$;

-- ---------- Notifications: each service has its own list ----------
DROP FUNCTION ws_all_notices(timestamptz);
CREATE FUNCTION ws_my_notices(before timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'unread', (SELECT count(*) FROM public.ws_notices WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND read_at IS NULL),
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'companyId', n.company_id, 'requestId', n.request_id, 'listingId', n.listing_id,
        'side', CASE n.company_id WHEN r.buyer_company_id THEN 'buyer' WHEN r.seller_company_id THEN 'seller' END,
        'publicNo', coalesce(r.public_no, g.sku), 'title', coalesce(g.name_ru, public.ws_party(n.party_id)->>'name'),
        'createdAt', n.created_at, 'readAt', n.read_at) ORDER BY n.created_at DESC, n.id DESC), '[]'::jsonb)
      FROM (SELECT * FROM public.ws_notices WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND (before IS NULL OR created_at < before)
        ORDER BY created_at DESC, id DESC LIMIT 50) n
      LEFT JOIN public.ws_requests r ON r.id = n.request_id
      LEFT JOIN public.ws_listings g ON g.id = n.listing_id));
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('company_role', 'company_require', 'service_connected',
    'service_role', 'service_require', 'member_services', 'company_services', 'service_event', 'service_connect', 'service_sides', 'service_disconnect', 'service_set_role',
    'team_set', 'invitation_services', 'invited_services', 'ws_my_notices') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION company_role(uuid), company_require(uuid, text), service_role(text, uuid), service_require(text, uuid, text), company_services(uuid),
  service_connect(text, jsonb), service_sides(boolean, boolean), service_disconnect(text), team_set(uuid, text, jsonb), invitation_services(uuid, jsonb),
  ws_my_notices(timestamptz) TO smpl_app;

-- One line in functions that stay as they were: company matters ask for the role in the company, Wholesale for the role in Wholesale,
-- and RFQ finds only suppliers that have connected RFQ.
DO $patch$
DECLARE
  change record;
  body text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('contact_confirm', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('contact_leave', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('contact_offer', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('contact_state', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('legal_form_open', $a$public.rfq_require(company, 'read')$a$, $a$public.company_require(company, 'read')$a$),
    ('rfq_company_block_status', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('rfq_company_members', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('rfq_company_team_events', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('rfq_file_appeal', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('risk_explain', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('rfq_invite_link', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('rfq_invite_member', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('rfq_remove_member', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('rfq_revoke_invitation', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('rfq_set_member_role', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('rfq_transfer_ownership', $a$public.rfq_require($a$, $a$public.company_require($a$),
    ('pilot_claim_transfer', $a$public.rfq_company_role($a$, $a$public.company_role($a$),
    ('rfq_company_contact', $a$public.rfq_company_role($a$, $a$public.company_role($a$),
    ('rfq_save_company_contact', $a$public.rfq_company_role($a$, $a$public.company_role($a$),
    ('rfq_set_company_identity', $a$public.rfq_company_role($a$, $a$public.company_role($a$),
    ('rfq_buyer_company', $a$  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;$a$, $a$  PERFORM public.rfq_require(company, 'read');$a$),
    ('rfq_supplier_company', $a$  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;$a$, $a$  PERFORM public.rfq_require(company, 'read');$a$),
    ('ws_home', $a$public.rfq_require($a$, $a$public.service_require('wholesale', $a$),
    ('ws_location_archive', $a$public.rfq_require($a$, $a$public.service_require('wholesale', $a$),
    ('ws_location_save', $a$public.rfq_require($a$, $a$public.service_require('wholesale', $a$),
    ('ws_locations_list', $a$public.rfq_require($a$, $a$public.service_require('wholesale', $a$),
    ('ws_my_reports', $a$public.rfq_require($a$, $a$public.service_require('wholesale', $a$),
    ('ws_report_file', $a$public.rfq_require($a$, $a$public.service_require('wholesale', $a$),
    ('rfq_invitation_candidates', $a$WHERE c.is_supplier AND$a$, $a$WHERE c.is_supplier AND public.service_connected('rfq', c.id) AND$a$),
    ('rfq_notify_request_open', $a$WHERE c.is_supplier AND$a$, $a$WHERE c.is_supplier AND public.service_connected('rfq', c.id) AND$a$),
    ('rfq_request_reach', $a$WHERE c.is_supplier AND$a$, $a$WHERE c.is_supplier AND public.service_connected('rfq', c.id) AND$a$),
    ('rfq_invite_supplier', $a$WHERE id = supplier AND is_supplier)$a$, $a$WHERE id = supplier AND is_supplier AND public.service_connected('rfq', id))$a$),
    ('ws_claim_emails', $a$s.email_$a$, $a$s.ws_email_$a$),
    ('rfq_company_members', $a$'role', m.role,$a$, $a$'role', m.role, 'services', public.member_services(company, m.user_id),$a$),
    ('rfq_company_members', $a$'role', i.role,$a$, $a$'role', i.role, 'services', i.services,$a$),
    ('rfq_invitation_preview', $a$'role', invitation_row.role,$a$, $a$'role', invitation_row.role, 'services', invitation_row.services,$a$),
    ('rfq_company_team_events', $a$'newRole', e.new_role)$a$, $a$'newRole', e.new_role, 'service', e.service)$a$),
    ('privacy_mine', $a$'role', m.role, 'since', m.created_at,$a$, $a$'role', m.role, 'services', public.member_services(c.id, me.id), 'since', m.created_at,$a$),
    ('rfq_accept_invitation', $a$  IF invitation_row.as_contact THEN$a$, $a$  PERFORM public.invited_services(invitation_row.id, me);
  IF invitation_row.as_contact THEN$a$)
  ) AS x (name, was, becomes) LOOP
    -- The text of the function may keep the line ends of the file it came from.
    SELECT replace(pg_get_functiondef(p.oid), E'\r', '') INTO STRICT body FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = change.name;
    change.was := replace(change.was, E'\r', '');
    IF position(change.was IN body) = 0 THEN RAISE EXCEPTION '% does not hold the text to change: %', change.name, change.was; END IF;
    EXECUTE replace(body, change.was, replace(change.becomes, E'\r', ''));
  END LOOP;
END;
$patch$;
