CREATE TABLE subscription_plans (
  code text PRIMARY KEY,
  active_product_limit integer NOT NULL CHECK (active_product_limit >= 0)
);

INSERT INTO subscription_plans (code, active_product_limit) VALUES ('FREE', 30);

-- Install the counters and triggers without a gap for existing writers.
LOCK TABLE companies, products IN ACCESS EXCLUSIVE MODE;

CREATE TABLE company_subscriptions (
  company_id uuid PRIMARY KEY REFERENCES companies (id) ON DELETE CASCADE,
  plan_code text NOT NULL DEFAULT 'FREE' REFERENCES subscription_plans (code),
  active_products integer NOT NULL DEFAULT 0 CHECK (active_products >= 0)
);

-- The private table is accessed by the migration owner's definer functions.
ALTER TABLE company_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON subscription_plans, company_subscriptions FROM PUBLIC, smpl_app;

-- Allow the table owner to backfill without requiring a BYPASSRLS migration role.
ALTER TABLE companies NO FORCE ROW LEVEL SECURITY;
ALTER TABLE products NO FORCE ROW LEVEL SECURITY;

INSERT INTO company_subscriptions (company_id, active_products)
SELECT c.id, count(p.id)::integer
FROM companies c
LEFT JOIN products p ON p.company_id = c.id AND p.status = 'active'
GROUP BY c.id;

ALTER TABLE companies FORCE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;

CREATE FUNCTION initialize_company_subscription() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO public.company_subscriptions (company_id) VALUES (NEW.id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER companies_initialize_subscription AFTER INSERT ON companies
  FOR EACH ROW EXECUTE FUNCTION initialize_company_subscription();

CREATE FUNCTION adjust_company_active_products(target_company uuid, product_delta bigint) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.company_subscriptions AS s
  SET active_products = s.active_products + product_delta
  FROM public.subscription_plans AS p
  WHERE s.company_id = target_company AND s.plan_code = p.code
    AND (product_delta < 0 OR s.active_products + product_delta <= p.active_product_limit);

  IF NOT FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.company_subscriptions WHERE company_id = target_company) THEN
      RAISE EXCEPTION 'Company subscription is missing for %', target_company;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'SM060', MESSAGE = 'Active product limit exceeded';
  END IF;
END;
$$;

-- Transition tables contain successful rows only, including during ON CONFLICT DO NOTHING.
-- Applying one delta per company avoids quota writes for edits that keep the active count unchanged.
CREATE FUNCTION update_company_product_usage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  change record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    FOR change IN
      SELECT company_id, count(*) AS delta FROM new_products
      WHERE status = 'active'
      GROUP BY company_id ORDER BY company_id
    LOOP
      PERFORM public.adjust_company_active_products(change.company_id, change.delta);
    END LOOP;
  ELSIF TG_OP = 'DELETE' THEN
    FOR change IN
      SELECT company_id, -count(*) AS delta FROM old_products
      WHERE status = 'active'
      GROUP BY company_id ORDER BY company_id
    LOOP
      PERFORM public.adjust_company_active_products(change.company_id, change.delta);
    END LOOP;
  ELSE
    FOR change IN
      SELECT company_id, sum(delta) AS delta
      FROM (
        SELECT company_id, 1 AS delta FROM new_products WHERE status = 'active'
        UNION ALL
        SELECT company_id, -1 AS delta FROM old_products WHERE status = 'active'
      ) AS affected_products
      GROUP BY company_id HAVING sum(delta) <> 0 ORDER BY company_id
    LOOP
      PERFORM public.adjust_company_active_products(change.company_id, change.delta);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER products_usage_after_insert AFTER INSERT ON products
  REFERENCING NEW TABLE AS new_products FOR EACH STATEMENT EXECUTE FUNCTION update_company_product_usage();
CREATE TRIGGER products_usage_after_update AFTER UPDATE ON products
  REFERENCING OLD TABLE AS old_products NEW TABLE AS new_products
  FOR EACH STATEMENT EXECUTE FUNCTION update_company_product_usage();
CREATE TRIGGER products_usage_after_delete AFTER DELETE ON products
  REFERENCING OLD TABLE AS old_products FOR EACH STATEMENT EXECUTE FUNCTION update_company_product_usage();

CREATE FUNCTION read_company_subscription() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'plan', s.plan_code,
    'activeProductLimit', p.active_product_limit,
    'activeProducts', s.active_products
  )
  FROM public.company_subscriptions AS s
  JOIN public.subscription_plans AS p ON p.code = s.plan_code
  WHERE s.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.company_members AS m
      WHERE m.company_id = s.company_id AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    );
$$;

REVOKE ALL ON FUNCTION initialize_company_subscription(), adjust_company_active_products(uuid, bigint),
  update_company_product_usage(), read_company_subscription() FROM PUBLIC, smpl_app;
GRANT EXECUTE ON FUNCTION read_company_subscription() TO smpl_app;
