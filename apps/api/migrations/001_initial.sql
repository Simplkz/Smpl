CREATE TABLE companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name text NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 1 AND 250),
  business_type text NOT NULL CHECK (business_type IN ('IP', 'TOO')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE companies FORCE ROW LEVEL SECURITY;

CREATE POLICY company_scope ON companies
  USING (id = nullif(current_setting('smpl.company_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('smpl.company_id', true), '')::uuid);
