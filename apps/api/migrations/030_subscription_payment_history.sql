CREATE FUNCTION read_company_subscription_payments() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'amountMinor', v.amount_minor::text, 'receivedOn', v.received_on,
      'plan', p.plan_code, 'startedAt', p.started_at, 'endedAt', p.ended_at
    ) ORDER BY v.received_on DESC, v.period_start DESC)
    FROM public.verified_subscription_payments AS v
    JOIN public.company_subscription_periods AS p
      ON (p.company_id, p.started_at) = (v.company_id, v.period_start)
    WHERE v.company_id = m.company_id
  ), '[]'::jsonb)
  FROM public.company_members AS m
  WHERE m.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
    AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    AND m.role = 'owner';
$$;

REVOKE ALL ON FUNCTION read_company_subscription_payments() FROM PUBLIC, smpl_app;
GRANT EXECUTE ON FUNCTION read_company_subscription_payments() TO smpl_app;
