ALTER TABLE subscription_plans ADD COLUMN monthly_price_minor integer CHECK (monthly_price_minor > 0);
INSERT INTO subscription_plans (code, active_product_limit, monthly_price_minor)
VALUES ('START', 300, 690000);

CREATE TABLE verified_subscription_payments (
  reference text PRIMARY KEY CHECK (reference ~ '^[A-Z0-9][A-Z0-9._/-]{0,79}$'),
  company_id uuid NOT NULL,
  period_start timestamptz NOT NULL,
  amount_minor integer NOT NULL CHECK (amount_minor > 0),
  received_on date NOT NULL,
  recorded_at timestamptz NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users (id),
  UNIQUE (company_id, period_start),
  FOREIGN KEY (company_id, period_start)
    REFERENCES company_subscription_periods (company_id, started_at) ON DELETE CASCADE
);

ALTER TABLE verified_subscription_payments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON verified_subscription_payments FROM PUBLIC, smpl_app;

CREATE FUNCTION verify_company_subscription_payment(transfer_ref text, amount numeric, bank_date date)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  previous public.verified_subscription_payments%ROWTYPE;
  open_start timestamptz;
  period_start_at timestamptz;
  recorded timestamptz;
  price integer;
BEGIN
  PERFORM 1 FROM public.platform_moderators WHERE user_id = actor FOR KEY SHARE;
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM public.company_members WHERE company_id = company AND user_id = actor
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM071', MESSAGE = 'Independent moderator required';
  END IF;

  PERFORM 1 FROM public.company_subscriptions WHERE company_id = company FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM072', MESSAGE = 'Company not found';
  END IF;

  SELECT * INTO previous FROM public.verified_subscription_payments WHERE reference = transfer_ref;
  IF FOUND THEN
    IF (previous.company_id, previous.amount_minor, previous.received_on)
       IS DISTINCT FROM (company, amount, bank_date) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM073', MESSAGE = 'Transfer already reconciled';
    END IF;
    period_start_at := previous.period_start;
  ELSE
    recorded := clock_timestamp();
    IF bank_date IS NULL OR NOT isfinite(bank_date) OR bank_date > (recorded AT TIME ZONE 'Asia/Oral')::date THEN
      RAISE EXCEPTION USING ERRCODE = 'SM074', MESSAGE = 'Invalid bank date';
    END IF;
    SELECT monthly_price_minor INTO STRICT price FROM public.subscription_plans WHERE code = 'START';
    IF amount IS DISTINCT FROM price THEN
      RAISE EXCEPTION USING ERRCODE = 'SM075', MESSAGE = 'Payment must match the START monthly price';
    END IF;

    SELECT started_at INTO open_start FROM public.company_subscription_periods
    WHERE company_id = company AND ended_at IS NULL;
    IF FOUND THEN
      PERFORM public.close_company_subscription_period(company, open_start, recorded);
    END IF;
    -- Renewals start after the last paid period. Expired subscriptions restart at confirmation.
    SELECT greatest(recorded, max(ended_at)) INTO period_start_at
    FROM public.company_subscription_periods WHERE company_id = company;

    INSERT INTO public.company_subscription_periods (company_id, plan_code, started_at, ended_at)
    VALUES (company, 'START', period_start_at,
      ((period_start_at AT TIME ZONE 'Asia/Oral') + interval '1 month') AT TIME ZONE 'Asia/Oral');
    INSERT INTO public.verified_subscription_payments
      (reference, company_id, period_start, amount_minor, received_on, recorded_at, recorded_by)
    VALUES (transfer_ref, company, period_start_at, price, bank_date, recorded, actor);
  END IF;

  RETURN (
    SELECT jsonb_build_object('plan', plan_code, 'startedAt', started_at, 'endedAt', ended_at)
    FROM public.company_subscription_periods
    WHERE company_id = company AND started_at = period_start_at
  );
END;
$$;

CREATE FUNCTION active_company_subscription_plan(target_company uuid, at_time timestamptz) RETURNS text
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT h.plan_code FROM public.company_subscription_periods AS h
  WHERE h.company_id = target_company AND h.started_at <= at_time
    AND (h.ended_at IS NULL OR h.ended_at > at_time)
  ORDER BY h.started_at DESC LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION adjust_company_active_products(target_company uuid, product_delta bigint) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  base_plan text;
BEGIN
  -- Serialize with payment confirmation before reading the effective plan.
  SELECT plan_code INTO base_plan FROM public.company_subscriptions
  WHERE company_id = target_company FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Company subscription is missing for %', target_company;
  END IF;
  UPDATE public.company_subscriptions AS s
  SET active_products = s.active_products + product_delta
  FROM public.subscription_plans AS p
  WHERE s.company_id = target_company
    AND p.code = coalesce(public.active_company_subscription_plan(target_company, clock_timestamp()), base_plan)
    AND (product_delta < 0 OR s.active_products + product_delta <= p.active_product_limit);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM060', MESSAGE = 'Active product limit exceeded';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION read_company_subscription() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'plan', p.code,
    'activeProductLimit', p.active_product_limit,
    'activeProducts', s.active_products,
    'status', CASE WHEN active.plan_code IS NOT NULL THEN 'active' ELSE 'inactive' END,
    'periods', coalesce((
      SELECT jsonb_agg(jsonb_build_object('plan', h.plan_code, 'startedAt', h.started_at, 'endedAt', h.ended_at)
        ORDER BY h.started_at DESC)
      FROM public.company_subscription_periods AS h WHERE h.company_id = s.company_id
    ), '[]'::jsonb)
  )
  FROM public.company_subscriptions AS s
  CROSS JOIN LATERAL (SELECT public.active_company_subscription_plan(s.company_id, statement_timestamp()) AS plan_code) active
  JOIN public.subscription_plans AS p ON p.code = coalesce(active.plan_code, s.plan_code)
  WHERE s.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.company_members AS m
      WHERE m.company_id = s.company_id AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    );
$$;

REVOKE ALL ON FUNCTION verify_company_subscription_payment(text, numeric, date),
  active_company_subscription_plan(uuid, timestamptz) FROM PUBLIC, smpl_app;
GRANT EXECUTE ON FUNCTION verify_company_subscription_payment(text, numeric, date) TO smpl_app;
