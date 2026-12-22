-- P1 (TAP-044): additional employee roles.
-- 1. "Procurement and sales" (the earlier role 'member') can be given in an invitation and in the team list: before,
--    a person who both buys and sells had to be made an admin, who also manages the team.
-- 2. The supplier profile (categories, area, delivery, description) is edited by every role that sells: owner, admin,
--    sales, member. The contact, the BIN, the company check and the pilot transfer stay with the owner.
-- 3. Notifications follow the side of the deal: buyer events reach the roles that buy, supplier events the roles that
--    sell. A viewer, who watches both sides, still gets all of them; so does everyone for a report decision.
-- Rollback: migrations/rollback/071_employee_roles.down.sql.

ALTER TABLE company_invitations DROP CONSTRAINT company_invitations_role_check;
ALTER TABLE company_invitations ADD CONSTRAINT company_invitations_role_check
  CHECK (role IN ('admin', 'member', 'procurement', 'sales', 'viewer'));

CREATE FUNCTION rfq_supplier_editor(company uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(public.rfq_role_allows(public.rfq_company_role(company), 'sell'), false)
    AND EXISTS (SELECT 1 FROM public.companies WHERE id = company AND is_supplier);
$$;
REVOKE ALL ON FUNCTION rfq_supplier_editor(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_supplier_editor(uuid) TO smpl_app;

ALTER POLICY supplier_profile_insert ON supplier_profiles WITH CHECK (public.rfq_supplier_editor(company_id));
ALTER POLICY supplier_profile_update ON supplier_profiles
  USING (public.rfq_supplier_editor(company_id)) WITH CHECK (public.rfq_supplier_editor(company_id));
ALTER POLICY supplier_category_insert ON supplier_categories WITH CHECK (public.rfq_supplier_editor(company_id));
ALTER POLICY supplier_category_delete ON supplier_categories USING (public.rfq_supplier_editor(company_id));

CREATE OR REPLACE FUNCTION rfq_notify_company(company uuid, notice_kind text, request uuid, event text) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.rfq_notifications (recipient_id, company_id, kind, request_id, event_key)
  SELECT m.user_id, company, notice_kind, request, event || ':' || m.user_id
  FROM public.company_members m
  WHERE m.company_id = company
    AND (m.role = 'viewer' OR CASE
      WHEN notice_kind IN ('offer_received', 'request_rejected') THEN public.rfq_role_allows(m.role, 'buy')
      WHEN notice_kind IN ('request_matched', 'request_invited', 'request_revised', 'supplier_selected', 'lines_allocated')
        THEN public.rfq_role_allows(m.role, 'sell')
      ELSE true END)
  ON CONFLICT (event_key) DO NOTHING;
$$;

-- The bodies of 064 with 'member' among the roles that can be given.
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
  IF invite_role IS NULL OR invite_role NOT IN ('admin', 'member', 'procurement', 'sales', 'viewer') THEN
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
  IF new_role IS NULL OR new_role NOT IN ('admin', 'member', 'procurement', 'sales', 'viewer') THEN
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
