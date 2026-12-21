-- M4 / M5 (ADR-0003, TAP-041): roles inside a company, invitations, the BIN and the authority basis, and one check of
-- "member of the company + role allows the action" used by every RFQ action of the API.
-- Roles: owner (one, creates the company), admin (members and invitations, buys and sells), procurement (buys),
-- sales (sells), viewer (reads only). The earlier role 'member' stays valid and means procurement + sales.
-- Rollback: migrations/rollback/064_company_roles.down.sql.

ALTER TABLE company_members DROP CONSTRAINT company_members_role_check;
ALTER TABLE company_members ADD CONSTRAINT company_members_role_check
  CHECK (role IN ('owner', 'admin', 'procurement', 'sales', 'viewer', 'member'));
CREATE UNIQUE INDEX company_members_one_owner ON company_members (company_id) WHERE role = 'owner';

-- BIN: 12 digits with a valid check digit, one company per BIN. A sole proprietor (IP) has an IIN instead, which we
-- do not collect in the open (TAP-041); its uniqueness waits for M3 (HMAC). The authority basis says on what ground the
-- representative acts; the moderator checks it by hand (no registry API without an agreement).
ALTER TABLE companies
  ADD COLUMN bin text CHECK (bin ~ '^\d{12}$'),
  ADD COLUMN authority_basis text CHECK (authority_basis IN ('director', 'power_of_attorney'));
CREATE UNIQUE INDEX companies_bin_unique ON companies (bin) WHERE bin IS NOT NULL;

CREATE FUNCTION kz_bin_valid(value text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  digits integer[];
  total integer := 0;
  check_digit integer;
BEGIN
  IF value IS NULL OR value !~ '^\d{12}$' THEN RETURN false; END IF;
  digits := ARRAY(SELECT substr(value, i, 1)::integer FROM generate_series(1, 12) AS i);
  FOR i IN 1..11 LOOP total := total + digits[i] * i; END LOOP;
  check_digit := total % 11;
  IF check_digit = 10 THEN
    total := 0;
    FOR i IN 1..11 LOOP total := total + digits[i] * (((i + 1) % 11) + 1); END LOOP;
    check_digit := total % 11;
    IF check_digit = 10 THEN RETURN false; END IF;
  END IF;
  RETURN check_digit = digits[12];
END;
$$;

-- The functions below read other members of the caller's company and check BINs across companies. Both tables force
-- row-level security for the owner too, so they get a narrow read and write: only while the function itself has
-- switched smpl.company_roles on (SET on the function, reset when it returns), as 058 does for notifications.
CREATE POLICY company_members_roles ON company_members TO CURRENT_USER
  USING (current_setting('smpl.company_roles', true) = 'on') WITH CHECK (current_setting('smpl.company_roles', true) = 'on');
CREATE POLICY companies_roles ON companies TO CURRENT_USER
  USING (current_setting('smpl.company_roles', true) = 'on') WITH CHECK (current_setting('smpl.company_roles', true) = 'on');

-- ---------- permissions ----------
-- read: everything a member may see; act: reports and other actions of any working role (not a viewer);
-- buy: buyer actions; sell: supplier actions; members: invitations and roles.
CREATE FUNCTION rfq_role_allows(member_role text, permission text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE permission
    WHEN 'read' THEN member_role IN ('owner', 'admin', 'procurement', 'sales', 'viewer', 'member')
    WHEN 'act' THEN member_role IN ('owner', 'admin', 'procurement', 'sales', 'member')
    WHEN 'buy' THEN member_role IN ('owner', 'admin', 'procurement', 'member')
    WHEN 'sell' THEN member_role IN ('owner', 'admin', 'sales', 'member')
    WHEN 'members' THEN member_role IN ('owner', 'admin')
    ELSE false END;
$$;

-- Called first in every RFQ action of a company: not a member - "Company not found"; a role without the right - 403.
CREATE FUNCTION rfq_require(company uuid, permission text) RETURNS text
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
REVOKE ALL ON FUNCTION rfq_require(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_require(uuid, text) TO smpl_app;

-- ---------- invitations ----------
-- A one-time link (only its hash is kept) that the inviter passes on by their own channel; only the person signed in
-- with the invited email can accept it. Seven days, one open invitation per email and company.
CREATE TABLE company_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  role text NOT NULL CHECK (role IN ('admin', 'procurement', 'sales', 'viewer')),
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  invited_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  accepted_by uuid REFERENCES users (id),
  accepted_at timestamptz,
  revoked_at timestamptz,
  CHECK ((accepted_by IS NULL) = (accepted_at IS NULL)),
  CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
CREATE UNIQUE INDEX company_invitations_open ON company_invitations (company_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
ALTER TABLE company_invitations ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON company_invitations FROM PUBLIC, smpl_app;
-- Reached only through the functions below, which run as the owner.
CREATE POLICY company_invitations_owner ON company_invitations TO CURRENT_USER USING (true) WITH CHECK (true);

CREATE FUNCTION rfq_company_members() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'read');
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
BEGIN
  RETURN jsonb_build_object(
    'myRole', my_role,
    'members', (SELECT coalesce(jsonb_agg(jsonb_build_object('userId', m.user_id, 'email', u.email, 'role', m.role,
        'since', m.created_at, 'me', m.user_id = me) ORDER BY m.role = 'owner' DESC, m.created_at), '[]'::jsonb)
      FROM public.company_members m JOIN public.users u ON u.id = m.user_id WHERE m.company_id = company),
    'invitations', CASE WHEN public.rfq_role_allows(my_role, 'members') THEN
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'email', i.email, 'role', i.role, 'createdAt', i.created_at,
          'expiresAt', i.expires_at) ORDER BY i.created_at), '[]'::jsonb)
        FROM public.company_invitations i
        WHERE i.company_id = company AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now())
      ELSE '[]'::jsonb END);
END;
$$;
REVOKE ALL ON FUNCTION rfq_company_members() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_company_members() TO smpl_app;

-- Only the owner gives the admin role; an admin invites procurement, sales and viewers.
CREATE FUNCTION rfq_invite_member(invite_email text, invite_role text, token bytea) RETURNS jsonb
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
REVOKE ALL ON FUNCTION rfq_invite_member(text, text, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_invite_member(text, text, bytea) TO smpl_app;

CREATE FUNCTION rfq_revoke_invitation(invitation uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'members');
BEGIN
  UPDATE public.company_invitations SET revoked_at = now()
  WHERE id = invitation AND company_id = company AND accepted_at IS NULL AND revoked_at IS NULL
    AND (role <> 'admin' OR my_role = 'owner');
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION rfq_revoke_invitation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_revoke_invitation(uuid) TO smpl_app;

-- The owner changes any role but its own; an admin changes procurement, sales and viewers (not to admin).
CREATE FUNCTION rfq_set_member_role(member uuid, new_role text) RETURNS void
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
REVOKE ALL ON FUNCTION rfq_set_member_role(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_set_member_role(uuid, text) TO smpl_app;

-- Removes a member (the owner never; an admin only by the owner). Anyone but the owner may leave.
CREATE FUNCTION rfq_remove_member(member uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'read');
  their_role text;
BEGIN
  SELECT role INTO their_role FROM public.company_members WHERE company_id = company AND user_id = member FOR UPDATE;
  IF their_role IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Member not found';
  END IF;
  IF their_role = 'owner' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'The owner cannot be removed';
  END IF;
  IF member <> me AND (NOT public.rfq_role_allows(my_role, 'members') OR (their_role = 'admin' AND my_role <> 'owner')) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Your role does not allow this';
  END IF;
  DELETE FROM public.company_members WHERE company_id = company AND user_id = member;
END;
$$;
REVOKE ALL ON FUNCTION rfq_remove_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_remove_member(uuid) TO smpl_app;

-- Before accepting: what the invitation is (company name, role). Only for the invited address, nothing for others.
CREATE FUNCTION rfq_invitation_preview(token bytea) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  invitation_row public.company_invitations;
BEGIN
  SELECT i.* INTO invitation_row FROM public.company_invitations i JOIN public.users u ON u.email = i.email AND u.id = me
  WHERE i.token_hash = token AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now();
  IF invitation_row.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found';
  END IF;
  RETURN (SELECT jsonb_build_object('companyName', coalesce(c.commercial_name, c.legal_name), 'role', invitation_row.role,
      'expiresAt', invitation_row.expires_at) FROM public.companies c WHERE c.id = invitation_row.company_id);
END;
$$;
REVOKE ALL ON FUNCTION rfq_invitation_preview(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_invitation_preview(bytea) TO smpl_app;

CREATE FUNCTION rfq_accept_invitation(token bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  invitation_row public.company_invitations;
BEGIN
  SELECT i.* INTO invitation_row FROM public.company_invitations i JOIN public.users u ON u.email = i.email AND u.id = me
  WHERE i.token_hash = token AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
  FOR UPDATE OF i;
  IF invitation_row.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = invitation_row.company_id AND user_id = me) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already a member';
  END IF;
  INSERT INTO public.company_members (company_id, user_id, role) VALUES (invitation_row.company_id, me, invitation_row.role);
  UPDATE public.company_invitations SET accepted_by = me, accepted_at = now() WHERE id = invitation_row.id;
  RETURN invitation_row.company_id;
END;
$$;
REVOKE ALL ON FUNCTION rfq_accept_invitation(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_accept_invitation(bytea) TO smpl_app;

-- ---------- BIN and authority basis (owner, before the company is sent for verification) ----------
CREATE FUNCTION rfq_set_company_identity(company_bin text, basis text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  current_company public.companies;
  clean text := regexp_replace(coalesce(company_bin, ''), '\s', '', 'g');
BEGIN
  IF public.rfq_company_role(company) IS DISTINCT FROM 'owner' THEN
    IF public.rfq_company_role(company) IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the owner changes this';
  END IF;
  SELECT * INTO current_company FROM public.companies WHERE id = company FOR UPDATE;
  IF current_company.verification_status IN ('pending', 'approved') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Company profile is locked during and after verification';
  END IF;
  IF basis IS NULL OR basis NOT IN ('director', 'power_of_attorney') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'authorityBasis';
  END IF;
  IF current_company.business_type = 'TOO' THEN
    IF NOT public.kz_bin_valid(clean) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'bin';
    END IF;
    IF EXISTS (SELECT 1 FROM public.companies WHERE bin = clean AND id <> company) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'BIN already registered';
    END IF;
  ELSIF clean <> '' THEN
    -- A sole proprietor has no BIN; its IIN is not collected in the open (TAP-041).
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'bin';
  END IF;
  UPDATE public.companies SET bin = nullif(clean, ''), authority_basis = basis, updated_at = now() WHERE id = company;
  RETURN jsonb_build_object('bin', nullif(clean, ''), 'authorityBasis', basis);
END;
$$;
REVOKE ALL ON FUNCTION rfq_set_company_identity(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_set_company_identity(text, text) TO smpl_app;
