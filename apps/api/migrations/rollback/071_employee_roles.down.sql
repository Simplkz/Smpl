-- Rollback of 071_employee_roles.sql: the bodies of 064 and 058, the profile only for the owner.
-- Members who already have the role 'member' keep it (064 allows it). An open invitation to it is revoked; the role of
-- such invitations becomes 'viewer', because the earlier check does not know 'member'.
UPDATE company_invitations SET revoked_at = CASE WHEN accepted_at IS NULL THEN coalesce(revoked_at, now()) END, role = 'viewer'
WHERE role = 'member';
ALTER TABLE company_invitations DROP CONSTRAINT company_invitations_role_check;
ALTER TABLE company_invitations ADD CONSTRAINT company_invitations_role_check
  CHECK (role IN ('admin', 'procurement', 'sales', 'viewer'));

ALTER POLICY supplier_profile_insert ON supplier_profiles WITH CHECK (public.rfq_supplier_owner(company_id));
ALTER POLICY supplier_profile_update ON supplier_profiles
  USING (public.rfq_supplier_owner(company_id)) WITH CHECK (public.rfq_supplier_owner(company_id));
ALTER POLICY supplier_category_insert ON supplier_categories WITH CHECK (public.rfq_supplier_owner(company_id));
ALTER POLICY supplier_category_delete ON supplier_categories USING (public.rfq_supplier_owner(company_id));
DROP FUNCTION rfq_supplier_editor(uuid);

CREATE OR REPLACE FUNCTION rfq_invite_member(invite_email text, invite_role text, token bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'members');
  address text := lower(btrim(invite_email));
  created public.company_invitations;
BEGIN
  IF address IS NULL OR char_length(address) > 254 OR address !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'email';
  END IF;
  IF invite_role IS NULL OR invite_role NOT IN ('admin', 'procurement', 'sales', 'viewer') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'role';
  END IF;
  IF invite_role = 'admin' AND my_role <> 'owner' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the owner appoints admins';
  END IF;
  IF public.rfq_company_blocked(company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked';
  END IF;
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.company_members m JOIN public.users u ON u.id = m.user_id
             WHERE m.company_id = company AND u.email = address) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already a member';
  END IF;
  IF (SELECT count(*) FROM public.company_members WHERE company_id = company) >= 50 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many members';
  END IF;
  -- A new invitation to the same address replaces the open one (its link stops working).
  UPDATE public.company_invitations SET revoked_at = now()
  WHERE company_id = company AND email = address AND accepted_at IS NULL AND revoked_at IS NULL;
  IF (SELECT count(*) FROM public.company_invitations WHERE company_id = company AND accepted_at IS NULL
        AND revoked_at IS NULL AND expires_at > now()) >= 20 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many open invitations';
  END IF;
  INSERT INTO public.company_invitations (company_id, email, role, token_hash, invited_by, expires_at)
  VALUES (company, address, invite_role, token, me, now() + interval '7 days') RETURNING * INTO created;
  RETURN jsonb_build_object('id', created.id, 'email', created.email, 'role', created.role, 'expiresAt', created.expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION rfq_set_member_role(member uuid, new_role text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'members');
  their_role text;
BEGIN
  IF new_role IS NULL OR new_role NOT IN ('admin', 'procurement', 'sales', 'viewer') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'role';
  END IF;
  SELECT role INTO their_role FROM public.company_members WHERE company_id = company AND user_id = member FOR UPDATE;
  IF their_role IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Member not found';
  END IF;
  IF member = me OR their_role = 'owner' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'This role cannot be changed here';
  END IF;
  IF my_role <> 'owner' AND (their_role = 'admin' OR new_role = 'admin') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the owner appoints admins';
  END IF;
  UPDATE public.company_members SET role = new_role WHERE company_id = company AND user_id = member;
END;
$$;

CREATE OR REPLACE FUNCTION rfq_notify_company(company uuid, notice_kind text, request uuid, event text) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.rfq_notifications (recipient_id, company_id, kind, request_id, event_key)
  SELECT m.user_id, company, notice_kind, request, event || ':' || m.user_id
  FROM public.company_members m
  WHERE m.company_id = company
  ON CONFLICT (event_key) DO NOTHING;
$$;
