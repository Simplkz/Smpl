CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id),
  sku text NOT NULL CHECK (sku ~ '^[A-Z0-9][A-Z0-9._/-]{0,63}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 250),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 5000),
  price_minor bigint NOT NULL CHECK (price_minor BETWEEN 0 AND 99999999999999),
  stock integer NOT NULL CHECK (stock >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT products_company_sku_unique UNIQUE (company_id, sku)
);

CREATE INDEX products_company_list_idx ON products (company_id, status, created_at DESC, id DESC);

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;

CREATE POLICY product_read ON products FOR SELECT USING (
  company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = products.company_id)
);

CREATE POLICY product_create ON products FOR INSERT WITH CHECK (
  company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = products.company_id AND role = 'owner')
);

CREATE POLICY product_update ON products FOR UPDATE USING (
  company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = products.company_id AND role = 'owner')
);

GRANT SELECT ON products TO smpl_app;
GRANT INSERT (company_id, sku, name, description, price_minor, stock) ON products TO smpl_app;
GRANT UPDATE (sku, name, description, price_minor, stock, status, updated_at) ON products TO smpl_app;
