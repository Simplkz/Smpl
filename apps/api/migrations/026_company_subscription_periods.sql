-- Freeze company creation and subscription changes while installing the history.
LOCK TABLE companies, company_subscriptions IN ACCESS EXCLUSIVE MODE;

CREATE TABLE company_subscription_periods (
  company_id uuid NOT NULL REFERENCES company_subscriptions (company_id) ON DELETE CASCADE,
  plan_code text NOT NULL REFERENCES subscription_plans (code),
  started_at timestamptz NOT NULL CHECK (isfinite(started_at)),
  ended_at timestamptz CHECK (isfinite(ended_at) AND ended_at > started_at),
  PRIMARY KEY (company_id, started_at)
);

CREATE UNIQUE INDEX company_subscription_periods_one_open_idx
  ON company_subscription_periods (company_id) WHERE ended_at IS NULL;

ALTER TABLE company_subscription_periods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON company_subscription_periods FROM PUBLIC, smpl_app;

ALTER TABLE companies NO FORCE ROW LEVEL SECURITY;

INSERT INTO company_subscription_periods (company_id, plan_code, started_at)
SELECT s.company_id, s.plan_code, greatest(c.created_at, m.applied_at)
FROM company_subscriptions AS s
JOIN companies AS c ON c.id = s.company_id
CROSS JOIN smpl_schema_migrations AS m
WHERE m.version = '025_free_company_subscriptions.sql';

ALTER TABLE companies FORCE ROW LEVEL SECURITY;

-- The caller reuses the same start timestamp when retrying the same operation.
CREATE FUNCTION open_company_subscription_period(target_company uuid, period_start timestamptz)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  current_plan text;
BEGIN
  SELECT plan_code INTO STRICT current_plan FROM public.company_subscriptions
  WHERE company_id = target_company FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.company_subscription_periods
    WHERE company_id = target_company AND started_at = period_start
  ) THEN
    RETURN;
  END IF;

  IF period_start IS NULL OR NOT isfinite(period_start) OR period_start > clock_timestamp()
    OR EXISTS (
      SELECT 1 FROM public.company_subscription_periods
      WHERE company_id = target_company AND (ended_at IS NULL OR ended_at > period_start)
    )
  THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Invalid subscription period start';
  END IF;

  INSERT INTO public.company_subscription_periods (company_id, plan_code, started_at)
  VALUES (target_company, current_plan, period_start);
END;
$$;

CREATE FUNCTION close_company_subscription_period(target_company uuid, period_start timestamptz, period_end timestamptz)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM public.company_subscriptions WHERE company_id = target_company FOR UPDATE;
  IF period_end IS NULL OR NOT isfinite(period_end) OR period_end > clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Invalid subscription period end';
  END IF;

  UPDATE public.company_subscription_periods
  SET ended_at = period_end
  WHERE company_id = target_company AND started_at = period_start AND ended_at IS NULL;

  IF NOT FOUND AND NOT EXISTS (
    SELECT 1 FROM public.company_subscription_periods
    WHERE company_id = target_company AND started_at = period_start AND ended_at = period_end
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Subscription period cannot be closed';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION initialize_company_subscription() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO public.company_subscriptions (company_id) VALUES (NEW.id);
  PERFORM public.open_company_subscription_period(NEW.id, NEW.created_at);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION read_company_subscription() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'plan', s.plan_code,
    'activeProductLimit', p.active_product_limit,
    'activeProducts', s.active_products,
    'status', CASE WHEN history.has_open_period THEN 'active' ELSE 'inactive' END,
    'periods', coalesce(history.periods, '[]'::jsonb)
  )
  FROM public.company_subscriptions AS s
  JOIN public.subscription_plans AS p ON p.code = s.plan_code
  CROSS JOIN LATERAL (
    SELECT bool_or(h.ended_at IS NULL) AS has_open_period,
      jsonb_agg(jsonb_build_object('plan', h.plan_code, 'startedAt', h.started_at, 'endedAt', h.ended_at)
        ORDER BY h.started_at DESC) AS periods
    FROM public.company_subscription_periods AS h
    WHERE h.company_id = s.company_id
  ) AS history
  WHERE s.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM public.company_members AS m
      WHERE m.company_id = s.company_id AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    );
$$;

REVOKE ALL ON FUNCTION open_company_subscription_period(uuid, timestamptz),
  close_company_subscription_period(uuid, timestamptz, timestamptz) FROM PUBLIC, smpl_app;
