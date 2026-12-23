-- TAP-077: suppliers may take a monthly or a yearly plan; buyers never pay and there is no commission on deals.
-- Off until plan_settings.enabled is set by the owner of the database: with it off nothing is limited and nothing is shown.
-- No card is stored and nothing is charged by itself: when the free period or the paid one ends, the company is on the free plan again.
CREATE TABLE plan_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled boolean NOT NULL DEFAULT false,
  free_offers integer NOT NULL DEFAULT 5 CHECK (free_offers BETWEEN 1 AND 100),
  month_minor bigint NOT NULL DEFAULT 990000 CHECK (month_minor > 0),
  year_minor bigint NOT NULL DEFAULT 9900000 CHECK (year_minor > 0),
  month_trial integer NOT NULL DEFAULT 1 CHECK (month_trial BETWEEN 0 AND 12),
  year_trial integer NOT NULL DEFAULT 3 CHECK (year_trial BETWEEN 0 AND 12)
);
INSERT INTO plan_settings DEFAULT VALUES;

CREATE TABLE company_plans (
  company_id uuid PRIMARY KEY REFERENCES companies (id),
  period text NOT NULL CHECK (period IN ('month', 'year')),
  -- One free period for a company, counted from its first choice.
  trial_from timestamptz NOT NULL DEFAULT now(),
  trial_until timestamptz NOT NULL,
  paid_until timestamptz,
  chosen_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE plan_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES company_plans (company_id),
  period text NOT NULL CHECK (period IN ('month', 'year')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  reference text NOT NULL UNIQUE CHECK (char_length(reference) BETWEEN 3 AND 100),
  recorded_by uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX plan_payments_company ON plan_payments (company_id, recorded_at DESC);

DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['plan_settings', 'company_plans', 'plan_payments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;

/* Until when the plan of a company runs; null without a plan. */
CREATE FUNCTION plan_until(company uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT greatest(trial_until, paid_until) FROM public.company_plans WHERE company_id = company $$;

/* Requests answered for the first time this month (Aktobe time). What was sent under a plan that has ended is not counted. */
CREATE FUNCTION plan_used(company uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(*)::integer FROM public.offers
  WHERE supplier_company_id = company AND created_at >= greatest(
    date_trunc('month', now() AT TIME ZONE 'Asia/Aqtobe') AT TIME ZONE 'Asia/Aqtobe',
    CASE WHEN public.plan_until(company) <= now() THEN public.plan_until(company) END)
$$;

CREATE FUNCTION plan_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  s public.plan_settings%ROWTYPE;
  p public.company_plans%ROWTYPE;
  ends timestamptz;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  SELECT * INTO s FROM public.plan_settings;
  IF NOT s.enabled OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = company AND is_supplier) THEN
    RETURN jsonb_build_object('enabled', false);
  END IF;
  SELECT * INTO p FROM public.company_plans WHERE company_id = company;
  ends := public.plan_until(company);
  RETURN jsonb_build_object('enabled', true, 'period', p.period, 'until', ends, 'active', coalesce(ends > now(), false),
    'paid', coalesce(p.paid_until > now(), false), 'trialFrom', CASE WHEN p.paid_until IS NULL THEN p.trial_from END, 'everPaid', p.paid_until IS NOT NULL,
    'used', public.plan_used(company), 'limit', s.free_offers,
    'month', jsonb_build_object('priceMinor', s.month_minor::text, 'freeMonths', s.month_trial),
    'year', jsonb_build_object('priceMinor', s.year_minor::text, 'freeMonths', s.year_trial));
END;
$$;

/* The owner or an administrator chooses a plan. The first choice starts the free period; another choice before the first payment
   counts the free months of the new plan from the same day. */
CREATE FUNCTION plan_choose(wanted text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.rfq_supplier_company();
  s public.plan_settings%ROWTYPE;
  months integer;
BEGIN
  PERFORM public.company_require(company, 'members');
  SELECT * INTO s FROM public.plan_settings;
  IF NOT s.enabled THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Plan not found'; END IF;
  IF wanted IS NULL OR wanted NOT IN ('month', 'year') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'period'; END IF;
  months := CASE wanted WHEN 'month' THEN s.month_trial ELSE s.year_trial END;
  INSERT INTO public.company_plans AS p (company_id, period, trial_until, chosen_by)
  VALUES (company, wanted, now() + make_interval(months => months), nullif(current_setting('smpl.user_id', true), '')::uuid)
  ON CONFLICT (company_id) DO UPDATE SET period = wanted, chosen_by = excluded.chosen_by, updated_at = now(),
    trial_until = CASE WHEN p.paid_until IS NULL THEN p.trial_from + make_interval(months => months) ELSE p.trial_until END;
  RETURN public.plan_state();
END;
$$;

/* Companies with a plan for the operator: those whose plan ends first come first. */
CREATE FUNCTION plan_queue() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.rfq_require_moderator();
  RETURN jsonb_build_object(
    'enabled', (SELECT enabled FROM public.plan_settings),
    'month', (SELECT month_minor::text FROM public.plan_settings), 'year', (SELECT year_minor::text FROM public.plan_settings),
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('companyId', x.company_id, 'company', x.name, 'period', x.period, 'until', x.until,
        'active', x.until > now(), 'paid', coalesce(x.paid_until > now(), false), 'lastReference', x.reference) ORDER BY x.until, x.company_id), '[]'::jsonb)
      FROM (SELECT p.*, greatest(p.trial_until, p.paid_until) AS until, coalesce(c.commercial_name, c.legal_name) AS name,
          (SELECT y.reference FROM public.plan_payments y WHERE y.company_id = p.company_id ORDER BY y.recorded_at DESC, y.id LIMIT 1) AS reference
        FROM public.company_plans p JOIN public.companies c ON c.id = p.company_id
        ORDER BY greatest(p.trial_until, p.paid_until), p.company_id LIMIT 200) x));
END;
$$;

/* The operator records money that has come to the bank account. The paid time follows what is left, so paying early loses nothing. */
CREATE FUNCTION plan_record_payment(company uuid, bought text, reference text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := public.rfq_require_moderator();
  s public.plan_settings%ROWTYPE;
  p public.company_plans%ROWTYPE;
  document text := btrim(coalesce(reference, ''));
  begins timestamptz;
  ends timestamptz;
BEGIN
  SELECT * INTO s FROM public.plan_settings;
  SELECT * INTO p FROM public.company_plans WHERE company_id = company FOR UPDATE;
  IF p.company_id IS NULL OR NOT s.enabled OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = company AND m.user_id = actor) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Plan not found';
  END IF;
  IF bought IS NULL OR bought NOT IN ('month', 'year') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'period'; END IF;
  IF char_length(document) NOT BETWEEN 3 AND 100 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reference'; END IF;
  begins := greatest(now(), p.trial_until, p.paid_until);
  ends := begins + make_interval(months => CASE bought WHEN 'month' THEN 1 ELSE 12 END);
  BEGIN
    INSERT INTO public.plan_payments (company_id, period, amount_minor, starts_at, ends_at, reference, recorded_by)
    VALUES (company, bought, CASE bought WHEN 'month' THEN s.month_minor ELSE s.year_minor END, begins, ends, document, actor);
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'This payment is already recorded';
  END;
  UPDATE public.company_plans SET period = bought, paid_until = ends, updated_at = now() WHERE company_id = company;
  RETURN jsonb_build_object('until', ends);
END;
$$;

-- The daily limit of 100 stays for everybody; the free plan has its own, for new answers only: a new version of an offer is not one.
CREATE OR REPLACE FUNCTION rfq_quota_offer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rfq-quota:offer:' || NEW.supplier_company_id, 0));
  PERFORM public.rfq_check_quota(NEW.supplier_company_id, 'offers', (
    SELECT count(*) FROM public.offers
    WHERE supplier_company_id = NEW.supplier_company_id AND created_at > statement_timestamp() - interval '24 hours'), 100);
  IF EXISTS (SELECT 1 FROM public.plan_settings s WHERE s.enabled AND coalesce(public.plan_until(NEW.supplier_company_id) <= now(), true)
      AND public.plan_used(NEW.supplier_company_id) >= s.free_offers) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = 'plan', DETAIL = 'The offers of the free plan are used up for this month';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION plan_until(uuid), plan_used(uuid), plan_state(), plan_choose(text), plan_queue(), plan_record_payment(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plan_state(), plan_choose(text), plan_queue(), plan_record_payment(uuid, text, text) TO smpl_app;
-- The operator's view of the plans goes to the audit too.
DO $$
DECLARE rule text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT rule FROM pg_constraint WHERE conrelid = 'moderator_audit'::regclass AND conname = 'moderator_audit_action_check';
  ALTER TABLE moderator_audit DROP CONSTRAINT moderator_audit_action_check;
  EXECUTE 'ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check ' ||
    replace(replace(rule, ' NOT VALID', ''), '''incident_queue''::text', '''incident_queue''::text, ''plan_queue''::text');
END;
$$;
