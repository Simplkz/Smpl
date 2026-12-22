-- Rollback of 082. Membership opens both services again, by the role in the company, as before. Lost: who connected what, the roles given per
-- service (a person without a role in a service gets in again), the sides of Wholesale and the separate mail switches of Wholesale.
-- A company that had only Wholesale becomes a company of RFQ as well.
DO $patch$
DECLARE
  change record;
  body text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('rfq_accept_invitation', $a$  PERFORM public.invited_services(invitation_row.id, me);
  IF invitation_row.as_contact THEN$a$, $a$  IF invitation_row.as_contact THEN$a$),
    ('privacy_mine', $a$'role', m.role, 'services', public.member_services(c.id, me.id), 'since', m.created_at,$a$, $a$'role', m.role, 'since', m.created_at,$a$),
    ('rfq_company_team_events', $a$'newRole', e.new_role, 'service', e.service)$a$, $a$'newRole', e.new_role)$a$),
    ('rfq_invitation_preview', $a$'role', invitation_row.role, 'services', invitation_row.services,$a$, $a$'role', invitation_row.role,$a$),
    ('rfq_company_members', $a$'role', i.role, 'services', i.services,$a$, $a$'role', i.role,$a$),
    ('rfq_company_members', $a$'role', m.role, 'services', public.member_services(company, m.user_id),$a$, $a$'role', m.role,$a$),
    ('ws_claim_emails', $a$s.ws_email_$a$, $a$s.email_$a$),
    ('rfq_invite_supplier', $a$WHERE id = supplier AND is_supplier AND public.service_connected('rfq', id))$a$, $a$WHERE id = supplier AND is_supplier)$a$),
    ('rfq_request_reach', $a$WHERE c.is_supplier AND public.service_connected('rfq', c.id) AND$a$, $a$WHERE c.is_supplier AND$a$),
    ('rfq_notify_request_open', $a$WHERE c.is_supplier AND public.service_connected('rfq', c.id) AND$a$, $a$WHERE c.is_supplier AND$a$),
    ('rfq_invitation_candidates', $a$WHERE c.is_supplier AND public.service_connected('rfq', c.id) AND$a$, $a$WHERE c.is_supplier AND$a$),
    ('ws_report_file', $a$public.service_require('wholesale', $a$, $a$public.rfq_require($a$),
    ('ws_my_reports', $a$public.service_require('wholesale', $a$, $a$public.rfq_require($a$),
    ('ws_locations_list', $a$public.service_require('wholesale', $a$, $a$public.rfq_require($a$),
    ('ws_location_save', $a$public.service_require('wholesale', $a$, $a$public.rfq_require($a$),
    ('ws_location_archive', $a$public.service_require('wholesale', $a$, $a$public.rfq_require($a$),
    ('ws_home', $a$public.service_require('wholesale', $a$, $a$public.rfq_require($a$),
    ('rfq_supplier_company', $a$  PERFORM public.rfq_require(company, 'read');$a$, $a$  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;$a$),
    ('rfq_buyer_company', $a$  PERFORM public.rfq_require(company, 'read');$a$, $a$  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;$a$),
    ('rfq_set_company_identity', $a$public.company_role($a$, $a$public.rfq_company_role($a$),
    ('rfq_save_company_contact', $a$public.company_role($a$, $a$public.rfq_company_role($a$),
    ('rfq_company_contact', $a$public.company_role($a$, $a$public.rfq_company_role($a$),
    ('pilot_claim_transfer', $a$public.company_role($a$, $a$public.rfq_company_role($a$),
    ('rfq_transfer_ownership', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('rfq_set_member_role', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('rfq_revoke_invitation', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('rfq_remove_member', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('rfq_invite_member', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('rfq_invite_link', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('risk_explain', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('rfq_file_appeal', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('rfq_company_team_events', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('rfq_company_members', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('rfq_company_block_status', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('legal_form_open', $a$public.company_require(company, 'read')$a$, $a$public.rfq_require(company, 'read')$a$),
    ('contact_state', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('contact_offer', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('contact_leave', $a$public.company_require($a$, $a$public.rfq_require($a$),
    ('contact_confirm', $a$public.company_require($a$, $a$public.rfq_require($a$)
  ) AS x (name, was, becomes) LOOP
    -- The text of the function may keep the line ends of the file it came from.
    SELECT replace(pg_get_functiondef(p.oid), E'\r', '') INTO STRICT body FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = change.name;
    change.was := replace(change.was, E'\r', '');
    IF position(change.was IN body) = 0 THEN RAISE EXCEPTION '% does not hold the text to change: %', change.name, change.was; END IF;
    EXECUTE replace(body, change.was, replace(change.becomes, E'\r', ''));
  END LOOP;
END;
$patch$;

DROP FUNCTION ws_my_notices(timestamptz);
CREATE FUNCTION ws_all_notices(before timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  person uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  rfq jsonb := public.rfq_my_notifications(before);
BEGIN
  RETURN jsonb_build_object(
    'unread', (rfq->>'unread')::integer + (SELECT count(*) FROM public.ws_notices WHERE recipient_id = person AND read_at IS NULL),
    'items', (SELECT coalesce(jsonb_agg(z.item ORDER BY z.at DESC, z.item->>'id' DESC), '[]'::jsonb) FROM (
      SELECT x.item, x.at FROM (
        SELECT e.item, (e.item->>'createdAt')::timestamptz AS at FROM jsonb_array_elements(rfq->'items') e(item)
        UNION ALL
        SELECT jsonb_build_object('id', n.id, 'kind', n.kind, 'companyId', n.company_id, 'requestId', n.request_id, 'listingId', n.listing_id,
          'side', CASE n.company_id WHEN r.buyer_company_id THEN 'buyer' WHEN r.seller_company_id THEN 'seller' END,
          'publicNo', coalesce(r.public_no, g.sku), 'title', coalesce(g.name_ru, public.ws_party(n.party_id)->>'name'),
          'createdAt', n.created_at, 'readAt', n.read_at), n.created_at
        FROM (SELECT * FROM public.ws_notices WHERE recipient_id = person AND (before IS NULL OR created_at < before)
          ORDER BY created_at DESC, id DESC LIMIT 50) n
        LEFT JOIN public.ws_requests r ON r.id = n.request_id
        LEFT JOIN public.ws_listings g ON g.id = n.listing_id) x
      ORDER BY x.at DESC, x.item->>'id' DESC LIMIT 50) z));
END;
$$;
REVOKE ALL ON FUNCTION ws_all_notices(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ws_all_notices(timestamptz) TO smpl_app;

CREATE OR REPLACE FUNCTION rfq_company_role(company uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT m.role FROM public.company_members m
  WHERE m.company_id = company
    AND company = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid;
$$;
CREATE OR REPLACE FUNCTION rfq_require(company uuid, permission text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  member_role text := public.rfq_company_role(company);
BEGIN
  IF company IS NULL OR member_role IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  IF permission NOT IN ('read', 'act', 'buy', 'sell', 'members') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'permission';
  END IF;
  IF NOT public.rfq_role_allows(member_role, permission) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Your role does not allow this';
  END IF;
  RETURN member_role;
END;
$$;
CREATE OR REPLACE FUNCTION ws_side(side text, permission text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := CASE side WHEN 'seller' THEN public.rfq_supplier_company() ELSE public.rfq_buyer_company() END;
BEGIN
  PERFORM public.rfq_require(company, permission);
  RETURN company;
END;
$$;
CREATE OR REPLACE FUNCTION ws_seller_open(seller uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.wholesale = 'on'
AS $$ SELECT NOT public.rfq_company_blocked(seller) AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = seller AND c.is_supplier) $$;
CREATE OR REPLACE FUNCTION rfq_notify_company(company uuid, notice_kind text, request uuid, event text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.rfq_notifications (recipient_id, company_id, kind, request_id, event_key)
  SELECT m.user_id, company, notice_kind, request, event || ':' || m.user_id
  FROM public.company_members m
  WHERE m.company_id = company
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
  FROM public.company_members m
  WHERE m.company_id = company AND (side IS NULL OR m.role = 'viewer' OR public.rfq_role_allows(m.role, side))
  ON CONFLICT (event_key) DO NOTHING;
$$;

DROP FUNCTION invited_services(uuid, uuid), invitation_services(uuid, jsonb), team_set(uuid, text, jsonb), service_set_role(uuid, text, text), service_disconnect(text),
  service_sides(boolean, boolean), service_connect(text, jsonb), service_event(uuid, text, text, uuid, text, text), company_services(uuid), member_services(uuid, uuid),
  service_require(text, uuid, text), service_role(text, uuid), service_connected(text, uuid), company_require(uuid, text), company_role(uuid);
ALTER TABLE notification_settings DROP COLUMN ws_email_new_requests, DROP COLUMN ws_email_offers, DROP COLUMN ws_email_selection;
SET LOCAL smpl.team_journal = 'on';
DELETE FROM company_team_events WHERE action IN ('service_connected', 'service_disconnected', 'service_role');
ALTER TABLE company_team_events DROP CONSTRAINT company_team_events_action_check;
ALTER TABLE company_team_events ADD CONSTRAINT company_team_events_action_check
  CHECK (action IN ('joined', 'role_changed', 'removed', 'left', 'invited', 'invitation_revoked'));
ALTER TABLE company_team_events DROP COLUMN service;
ALTER TABLE company_invitations DROP COLUMN services;
DROP TABLE service_roles, service_enrollments;
