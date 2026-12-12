CREATE FUNCTION company_subscription_state(target_company uuid, at_time timestamptz)
RETURNS TABLE (plan_code text, status text, grace_ends_at timestamptz)
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(active.plan_code, paid.plan_code, s.plan_code),
    CASE
      WHEN active.plan_code IS NOT NULL THEN 'active'
      WHEN paid.grace_deadline > at_time THEN 'grace'
      WHEN paid.grace_deadline IS NOT NULL THEN 'paused'
      ELSE 'inactive'
    END,
    CASE WHEN active.plan_code IS NULL THEN paid.grace_deadline END
  FROM public.company_subscriptions AS s
  LEFT JOIN LATERAL (
    SELECT h.plan_code
    FROM public.company_subscription_periods AS h
    WHERE h.company_id = s.company_id AND h.started_at <= at_time
      AND (h.ended_at IS NULL OR h.ended_at > at_time)
    ORDER BY h.started_at DESC LIMIT 1
  ) AS active ON true
  LEFT JOIN LATERAL (
    SELECT p.plan_code, ((p.ended_at AT TIME ZONE 'Asia/Oral') + interval '7 days')
      AT TIME ZONE 'Asia/Oral' AS grace_deadline
    FROM public.verified_subscription_payments AS v
    JOIN public.company_subscription_periods AS p
      ON (p.company_id, p.started_at) = (v.company_id, v.period_start)
    WHERE v.company_id = s.company_id AND p.ended_at <= at_time AND active.plan_code IS NULL
    ORDER BY v.period_start DESC LIMIT 1
  ) AS paid ON true
  WHERE s.company_id = target_company;
$$;

CREATE OR REPLACE FUNCTION read_company_subscription() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'plan', p.code,
    'activeProductLimit', p.active_product_limit,
    'activeProducts', s.active_products,
    'status', state.status,
    'graceEndsAt', state.grace_ends_at,
    'periods', coalesce((
      SELECT jsonb_agg(jsonb_build_object('plan', h.plan_code, 'startedAt', h.started_at, 'endedAt', h.ended_at)
        ORDER BY h.started_at DESC)
      FROM public.company_subscription_periods AS h WHERE h.company_id = s.company_id
    ), '[]'::jsonb)
  )
  FROM public.company_subscriptions AS s
  CROSS JOIN LATERAL public.company_subscription_state(s.company_id, statement_timestamp()) AS state
  JOIN public.subscription_plans AS p ON p.code = state.plan_code
  WHERE s.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.company_members AS m
      WHERE m.company_id = s.company_id AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    );
$$;

CREATE OR REPLACE FUNCTION adjust_company_active_products(target_company uuid, product_delta bigint) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM public.company_subscriptions WHERE company_id = target_company FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Company subscription is missing for %', target_company;
  END IF;

  UPDATE public.company_subscriptions AS s
  SET active_products = s.active_products + product_delta
  FROM public.company_subscription_state(target_company, clock_timestamp()) AS state
  JOIN public.subscription_plans AS p ON p.code = state.plan_code
  WHERE s.company_id = target_company
    AND (product_delta < 0 OR s.active_products + product_delta <= p.active_product_limit);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM060', MESSAGE = 'Active product limit exceeded';
  END IF;
END;
$$;

DROP FUNCTION active_company_subscription_plan(uuid, timestamptz);

CREATE OR REPLACE VIEW public_catalog_products WITH (security_barrier = true) AS
SELECT c.storefront_slug, coalesce(c.commercial_name, 'Магазин Smpl') AS storefront_name,
       p.sku, p.name, p.description, p.price_minor,
       (state.status <> 'paused' AND p.stock > p.reserved_stock) AS in_stock,
       p.public_ref, CASE WHEN state.status = 'paused' THEN 0 ELSE p.stock - p.reserved_stock END AS stock_quantity,
       p.photo_id, p.category_slug, category.name AS category_name, p.created_at
FROM companies AS c
CROSS JOIN LATERAL company_subscription_state(c.id, statement_timestamp()) AS state
JOIN products AS p ON p.company_id = c.id
LEFT JOIN product_categories AS category ON category.slug = p.category_slug
WHERE c.verification_status = 'approved' AND c.published_at IS NOT NULL AND p.status = 'active';

CREATE FUNCTION guard_new_orders_for_subscription() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  checked_at timestamptz;
BEGIN
  -- Checkout already holds the product locks. Lock seller subscriptions in a stable order.
  -- Reconciliation takes an exclusive row lock on the same subscription.
  PERFORM s.company_id
  FROM public.company_subscriptions AS s
  JOIN (SELECT DISTINCT company_id FROM new_orders) AS orders USING (company_id)
  ORDER BY s.company_id FOR SHARE OF s;
  checked_at := clock_timestamp();
  IF EXISTS (
    SELECT 1 FROM new_orders AS orders
    LEFT JOIN LATERAL public.company_subscription_state(orders.company_id, checked_at) AS state ON true
    WHERE state.status IS NULL OR state.status = 'paused'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM076', MESSAGE = 'New orders are paused for this seller';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER buyer_orders_check_subscription AFTER INSERT ON buyer_orders
  REFERENCING NEW TABLE AS new_orders FOR EACH STATEMENT EXECUTE FUNCTION guard_new_orders_for_subscription();

REVOKE ALL ON FUNCTION company_subscription_state(uuid, timestamptz), guard_new_orders_for_subscription()
  FROM PUBLIC, smpl_app;
