DROP POLICY company_scope ON companies;

ALTER TABLE companies
  ADD COLUMN commercial_name text CHECK (length(btrim(commercial_name)) BETWEEN 1 AND 250),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE company_members (
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);

CREATE INDEX company_members_user_idx ON company_members (user_id, company_id);

ALTER TABLE company_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_members FORCE ROW LEVEL SECURITY;

CREATE POLICY company_member_read ON company_members FOR SELECT
  USING (
    user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    AND (
      nullif(current_setting('smpl.company_id', true), '') IS NULL
      OR company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
    )
  );

CREATE POLICY company_member_bootstrap ON company_members FOR INSERT
  WITH CHECK (
    role = 'owner'
    AND user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  );

CREATE POLICY company_read ON companies FOR SELECT
  USING (
    (
      nullif(current_setting('smpl.company_id', true), '') IS NULL
      OR id = nullif(current_setting('smpl.company_id', true), '')::uuid
    )
    AND EXISTS (
      SELECT 1
      FROM company_members
      WHERE company_id = companies.id
        AND user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    )
  );

CREATE POLICY company_create ON companies FOR INSERT
  WITH CHECK (
    id = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND nullif(current_setting('smpl.user_id', true), '') IS NOT NULL
  );

CREATE POLICY company_update ON companies FOR UPDATE
  USING (
    id = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM company_members
      WHERE company_id = companies.id
        AND user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
        AND role = 'owner'
    )
  );

-- Create the initial ownership only when the company itself is inserted.
-- The runtime has no write privileges on the membership table.
CREATE FUNCTION bootstrap_company_owner() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO public.company_members (company_id, user_id, role)
  VALUES (NEW.id, nullif(current_setting('smpl.user_id', true), '')::uuid, 'owner');
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION bootstrap_company_owner() FROM PUBLIC;

CREATE TRIGGER companies_bootstrap_owner AFTER INSERT ON companies
  FOR EACH ROW EXECUTE FUNCTION bootstrap_company_owner();

GRANT SELECT ON companies, company_members TO smpl_app;
GRANT INSERT (id, legal_name, business_type, commercial_name) ON companies TO smpl_app;
GRANT UPDATE (legal_name, business_type, commercial_name, updated_at) ON companies TO smpl_app;
