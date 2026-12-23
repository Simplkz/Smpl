-- TAP-074: Klick is the price request marketplace only. The platform for distributors (Wholesale, migrations 077-088) is removed with its data.
-- It never ran in production (WHOLESALE_ENABLED was refused there), so only invented data goes. There is no way back but a copy made before:
-- the code and the tables stay in the history of the repository.
SET LOCAL client_min_messages = warning;
SELECT set_config('smpl.team_journal', 'on', true);

DROP POLICY companies_wholesale ON companies;
DROP TRIGGER company_members_ws_forget ON company_members;
DO $$
DECLARE
  x regclass;
  f regprocedure;
BEGIN
  FOR x IN SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname LIKE 'ws\_%' LOOP
    EXECUTE format('DROP TABLE IF EXISTS %s CASCADE', x);
  END LOOP;
  FOR f IN SELECT oid FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'ws\_%' LOOP
    EXECUTE format('DROP FUNCTION %s', f);
  END LOOP;
END;
$$;
DROP SEQUENCE ws_request_no;
DROP FUNCTION company_ws_end(uuid);
DROP FUNCTION service_sides(boolean, boolean);
ALTER TABLE notification_settings DROP COLUMN ws_email_new_requests, DROP COLUMN ws_email_offers, DROP COLUMN ws_email_selection;

-- What is left of the second service in the shared tables.
DELETE FROM service_notices WHERE service = 'wholesale';
DELETE FROM company_team_events WHERE service = 'wholesale';
DELETE FROM service_roles WHERE service = 'wholesale';
DELETE FROM service_enrollments WHERE service = 'wholesale';
DELETE FROM deletion_tombstones WHERE subject_kind IN ('goods_hidden', 'wholesale_off');
UPDATE company_invitations SET services = services - 'wholesale' WHERE services ? 'wholesale';
ALTER TABLE service_enrollments DROP CONSTRAINT service_enrollments_check, DROP CONSTRAINT service_enrollments_service_check, DROP COLUMN buys, DROP COLUMN sells,
  ADD CONSTRAINT service_enrollments_service_check CHECK (service = 'rfq');
ALTER TABLE company_team_events DROP CONSTRAINT company_team_events_service_check, ADD CONSTRAINT company_team_events_service_check CHECK (service = 'rfq');
ALTER TABLE service_notices DROP CONSTRAINT service_notices_service_check, ADD CONSTRAINT service_notices_service_check CHECK (service = 'rfq');
ALTER TABLE deletion_tombstones DROP CONSTRAINT deletion_tombstones_subject_kind_check, ADD CONSTRAINT deletion_tombstones_subject_kind_check
  CHECK (subject_kind IN ('user', 'company', 'request', 'contact_role', 'consent', 'disclosure', 'company_block', 'rfq_off'));

-- ---------- Shared functions without the second service; the rest of each is as it was ----------
CREATE OR REPLACE FUNCTION public.company_close(company uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company) THEN RETURN; END IF;
  PERFORM public.company_rfq_end(company, true);
  DELETE FROM public.company_rfq_contacts WHERE company_id = company;
  UPDATE public.companies SET legal_name = public.company_neutral_name(company), commercial_name = NULL, bin = NULL, authority_basis = NULL WHERE id = company;
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES ('company', company) ON CONFLICT DO NOTHING;
END;
$function$;

CREATE OR REPLACE FUNCTION public.company_services(company uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
  SELECT coalesce(jsonb_object_agg(e.service, jsonb_build_object('status', e.status, 'role', CASE WHEN e.status = 'active' THEN r.role END,
      'isBuyer', c.is_buyer, 'isSupplier', c.is_supplier, 'connectedAt', e.connected_at)), '{}'::jsonb)
  FROM public.service_enrollments e JOIN public.companies c ON c.id = e.company_id
  JOIN public.company_members m ON m.company_id = e.company_id AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  LEFT JOIN public.service_roles r ON r.company_id = e.company_id AND r.service = e.service AND r.user_id = m.user_id
  WHERE e.company_id = company;
$function$;

CREATE OR REPLACE FUNCTION public.service_connect(about text, form jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  buys boolean := coalesce((form->>'isBuyer')::boolean, false);
  sells boolean := coalesce((form->>'isSupplier')::boolean, false);
  -- A company made the old way, without a word about services: it works, but no confirmation is made up for it.
  implied boolean := form->'implied' IS NOT DISTINCT FROM 'true'::jsonb;
BEGIN
  PERFORM public.company_require(company, 'members');
  IF about IS DISTINCT FROM 'rfq' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'service'; END IF;
  IF public.rfq_company_blocked(company) THEN RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked'; END IF;
  IF NOT implied AND form->'authority' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'authority'; END IF;
  IF NOT implied AND form->'rules' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'rules'; END IF;
  IF NOT buys AND NOT sells THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'isBuyer'; END IF;
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  IF public.service_connected(about, company) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already connected'; END IF;
  INSERT INTO public.service_enrollments (company_id, service, authority_confirmed_at, rules_version, connected_by)
  VALUES (company, about, CASE WHEN NOT implied THEN now() END,
    CASE WHEN NOT implied THEN (SELECT e.version FROM public.consent_editions e WHERE e.kind = 'rules' AND e.retired_at IS NULL) END, me)
  ON CONFLICT (company_id, service) DO UPDATE SET status = 'active', rules_version = excluded.rules_version,
    authority_confirmed_at = excluded.authority_confirmed_at, connected_by = me, connected_at = now(), disconnected_by = NULL, disconnected_at = NULL;
  UPDATE public.companies SET is_buyer = buys, is_supplier = sells, updated_at = now() WHERE id = company;
  INSERT INTO public.service_roles (company_id, user_id, service, role, granted_by) VALUES (company, me, about, 'admin', me)
  ON CONFLICT (company_id, user_id, service) DO UPDATE SET role = 'admin', granted_by = me, granted_at = now();
  PERFORM public.service_event(company, 'service_connected', about, me, NULL, 'admin');
  RETURN public.company_services(company);
END;
$function$;

CREATE OR REPLACE FUNCTION public.service_disconnect(about text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  IF public.company_require(company, 'read') <> 'owner' THEN RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the owner disconnects a service'; END IF;
  PERFORM 1 FROM public.service_enrollments WHERE company_id = company AND service = about AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM153', MESSAGE = 'service_not_connected', DETAIL = about; END IF;
  IF EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.buyer_company_id = company AND p.status IN ('pending_moderation', 'open'))
      OR EXISTS (SELECT 1 FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
        WHERE o.supplier_company_id = company AND o.status = 'active' AND p.status IN ('open', 'expired')) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'service_busy';
  END IF;
  UPDATE public.service_enrollments SET status = 'disconnected', disconnected_at = now(), disconnected_by = nullif(current_setting('smpl.user_id', true), '')::uuid
  WHERE company_id = company AND service = about;
  PERFORM public.service_event(company, 'service_disconnected', about, NULL, NULL, NULL);
  RETURN public.company_services(company);
END;
$function$;

CREATE OR REPLACE FUNCTION public.service_set_role(member uuid, about text, new_role text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  my_role text := public.company_require(company, 'members');
  their_role text;
  was text;
BEGIN
  IF about IS DISTINCT FROM 'rfq' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'service'; END IF;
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
    DELETE FROM public.rfq_notifications n WHERE n.company_id = company AND n.recipient_id = member;
  ELSE
    INSERT INTO public.service_roles (company_id, user_id, service, role, granted_by) VALUES (company, member, about, new_role, me)
    ON CONFLICT (company_id, user_id, service) DO UPDATE SET role = excluded.role, granted_by = me, granted_at = now();
  END IF;
  PERFORM public.service_event(company, 'service_role', about, member, was, new_role);
END;
$function$;

CREATE OR REPLACE FUNCTION public.tombstone_replay(kind text, subject uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
 SET "smpl.retention" TO 'on'
AS $function$
DECLARE
  consent public.user_consents%ROWTYPE;
BEGIN
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES (kind, subject) ON CONFLICT DO NOTHING;
  IF kind = 'user' THEN
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = subject AND deleted_at IS NULL) THEN RETURN false; END IF;
    PERFORM public.account_wipe(subject);
  ELSIF kind = 'company' THEN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = subject AND legal_name <> public.company_neutral_name(subject)) THEN RETURN false; END IF;
    -- A company is closed when its last member has left: whoever the copy still has there had left as well.
    DELETE FROM public.company_members WHERE company_id = subject;
    PERFORM public.company_close(subject);
  ELSIF kind = 'request' THEN
    IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = subject) THEN RETURN false; END IF;
    PERFORM public.request_erase(subject);
  ELSIF kind = 'contact_role' THEN
    IF NOT EXISTS (SELECT 1 FROM public.contact_roles WHERE id = subject AND ended_at IS NULL) THEN RETURN false; END IF;
    PERFORM public.contact_role_end(subject, 'REVOKED', 'restored_copy');
  ELSIF kind = 'disclosure' THEN
    IF NOT EXISTS (SELECT 1 FROM public.disclosures WHERE id = subject AND ended_at IS NULL) THEN RETURN false; END IF;
    PERFORM public.disclosure_end(subject, 'REVOKED', 'restored_copy', NULL);
  ELSIF kind = 'consent' THEN
    UPDATE public.user_consents SET withdrawn_at = statement_timestamp(), withdrawn_by = user_id, withdraw_reason = 'restored_copy'
    WHERE id = subject AND withdrawn_at IS NULL RETURNING * INTO consent;
    IF consent.id IS NULL THEN RETURN false; END IF;
    -- Without the sign-up consent the account stays restricted, as consent_withdraw leaves it.
    IF consent.kind = 'signup' THEN
      UPDATE public.users SET restricted_at = coalesce(restricted_at, now()) WHERE id = consent.user_id AND deleted_at IS NULL;
    END IF;
  ELSIF kind = 'company_block' THEN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = subject) OR public.rfq_company_blocked(subject) THEN RETURN false; END IF;
    INSERT INTO public.company_blocks (company_id, reason, blocked_by) VALUES (subject, 'Решение модератора повторено после восстановления базы / Модератор шешімі дерекқор қалпына келтірілгеннен кейін қайталанды', NULL);
    -- As rfq_apply_block does.
    UPDATE public.offers o SET status = 'hidden', hidden_at = statement_timestamp(), hidden_reason = 'company_blocked', updated_at = statement_timestamp()
    FROM public.purchase_requests p
    WHERE p.id = o.request_id AND o.supplier_company_id = subject AND o.status = 'active' AND p.status IN ('open', 'expired');
  ELSIF kind = 'rfq_off' THEN
    PERFORM 1 FROM public.service_enrollments WHERE company_id = subject AND service = 'rfq' AND status = 'active' FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    -- A service is never switched off while somebody waits, so what is still open in the copy had ended before that.
    PERFORM public.company_rfq_end(subject, false);
    UPDATE public.service_enrollments SET status = 'disconnected', disconnected_at = now(), disconnected_by = NULL
    WHERE company_id = subject AND service = 'rfq';
    PERFORM public.service_event(subject, 'service_disconnected', 'rfq', NULL, NULL, NULL);
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind';
  END IF;
  RETURN true;
END;
$function$;

-- With one service the role in the company is the role in it, also for a colleague who had none there.
CREATE OR REPLACE FUNCTION public.team_set(member uuid, new_role text, services jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  x record;
BEGIN
  IF new_role IS NOT NULL THEN PERFORM public.rfq_set_member_role(member, new_role); END IF;
  IF services IS NULL THEN
    IF public.service_connected('rfq', company) THEN PERFORM public.service_set_role(member, 'rfq', new_role); END IF;
    RETURN;
  END IF;
  FOR x IN SELECT key, value FROM jsonb_each_text(services) ORDER BY key LOOP PERFORM public.service_set_role(member, x.key, x.value); END LOOP;
END;
$function$;
