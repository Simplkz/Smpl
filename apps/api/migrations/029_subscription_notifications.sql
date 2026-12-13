ALTER TABLE order_notifications
  ALTER COLUMN order_id DROP NOT NULL,
  ADD COLUMN subscription_period_start timestamptz,
  ADD COLUMN subscription_deadline timestamptz,
  ADD FOREIGN KEY (company_id, subscription_period_start)
    REFERENCES company_subscription_periods (company_id, started_at) ON DELETE CASCADE,
  DROP CONSTRAINT order_notifications_check,
  ADD CONSTRAINT order_notifications_kind_check CHECK (
    (kind IN ('new_order', 'order_status') AND order_id IS NOT NULL
      AND subscription_period_start IS NULL AND subscription_deadline IS NULL
      AND (
        (kind = 'new_order' AND company_id IS NOT NULL AND order_status IS NULL AND order_event_id IS NULL)
        OR (kind = 'order_status' AND company_id IS NULL AND order_event_id IS NOT NULL
          AND order_status IS NOT NULL AND order_status IN ('confirmed', 'cancelled', 'paid', 'shipped', 'completed'))
      ))
    OR (kind IN ('subscription_ending', 'subscription_grace', 'subscription_paused')
      AND company_id IS NOT NULL AND subscription_period_start IS NOT NULL AND subscription_deadline IS NOT NULL
      AND order_id IS NULL AND order_status IS NULL AND order_event_id IS NULL)
  );

CREATE UNIQUE INDEX subscription_notification_once_idx
  ON order_notifications (company_id, subscription_period_start, recipient_id, kind)
  WHERE subscription_period_start IS NOT NULL;

ALTER POLICY order_notifications_read ON order_notifications USING (
  recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  AND (company_id IS NULL OR EXISTS (
    SELECT 1 FROM company_members AS m
    WHERE m.company_id = order_notifications.company_id AND m.user_id = order_notifications.recipient_id
      AND (order_notifications.subscription_period_start IS NULL OR m.role = 'owner')
  ))
);

ALTER POLICY order_notifications_mark_read ON order_notifications USING (
  recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  AND (company_id IS NULL OR EXISTS (
    SELECT 1 FROM company_members AS m
    WHERE m.company_id = order_notifications.company_id AND m.user_id = order_notifications.recipient_id
      AND (order_notifications.subscription_period_start IS NULL OR m.role = 'owner')
  ))
);

-- The function-local scope gives the migration owner access through forced RLS.
CREATE POLICY company_members_subscription_notification_job ON company_members FOR SELECT TO CURRENT_USER USING (
  role = 'owner' AND current_setting('smpl.subscription_notification_job', true) = 'on'
);
CREATE POLICY subscription_notification_job_read ON order_notifications FOR SELECT TO CURRENT_USER USING (
  subscription_period_start IS NOT NULL AND current_setting('smpl.subscription_notification_job', true) = 'on'
);
CREATE POLICY subscription_notification_job_insert ON order_notifications FOR INSERT TO CURRENT_USER WITH CHECK (
  subscription_period_start IS NOT NULL AND current_setting('smpl.subscription_notification_job', true) = 'on'
);

CREATE FUNCTION due_subscription_notification(target_company uuid, at_time timestamptz)
RETURNS TABLE (period_start timestamptz, kind text, deadline timestamptz)
LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT paid.started_at,
    CASE state.status
      WHEN 'grace' THEN 'subscription_grace'
      WHEN 'paused' THEN 'subscription_paused'
      ELSE 'subscription_ending'
    END,
    coalesce(state.grace_ends_at, paid.ended_at)
  FROM (
    SELECT p.started_at, p.ended_at
    FROM public.verified_subscription_payments AS v
    JOIN public.company_subscription_periods AS p
      ON (p.company_id, p.started_at) = (v.company_id, v.period_start)
    WHERE v.company_id = target_company
    ORDER BY v.period_start DESC LIMIT 1
  ) AS paid
  LEFT JOIN LATERAL public.company_subscription_state(target_company, at_time) AS state
    ON paid.ended_at <= at_time
  WHERE paid.started_at <= at_time AND (
    state.status IN ('grace', 'paused') OR (
      paid.ended_at > at_time AND
      paid.ended_at <= ((at_time AT TIME ZONE 'Asia/Oral') + interval '3 days') AT TIME ZONE 'Asia/Oral'
    )
  );
$$;

CREATE FUNCTION generate_subscription_notifications() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.subscription_notification_job = 'on'
AS $$
DECLARE
  target_company uuid;
  created integer := 0;
  inserted integer;
  checked_at timestamptz;
BEGIN
  FOR target_company IN
    SELECT s.company_id
    FROM public.company_subscriptions AS s
    CROSS JOIN LATERAL public.due_subscription_notification(s.company_id, statement_timestamp()) AS due
    WHERE EXISTS (
      SELECT 1 FROM public.company_members AS m
      WHERE m.company_id = s.company_id AND m.role = 'owner' AND NOT EXISTS (
        SELECT 1 FROM public.order_notifications AS n
        WHERE n.company_id = s.company_id AND n.recipient_id = m.user_id
          AND n.subscription_period_start = due.period_start AND n.kind = due.kind
      )
    )
    ORDER BY s.company_id
    LIMIT 50 FOR UPDATE OF s SKIP LOCKED
  LOOP
    -- Payment reconciliation holds this same row lock. Recompute from committed periods after locking.
    checked_at := clock_timestamp();
    INSERT INTO public.order_notifications
      (recipient_id, company_id, kind, subscription_period_start, subscription_deadline, created_at)
    SELECT m.user_id, m.company_id, due.kind, due.period_start, due.deadline, checked_at
    FROM public.due_subscription_notification(target_company, checked_at) AS due
    JOIN public.company_members AS m ON m.company_id = target_company AND m.role = 'owner'
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS inserted = ROW_COUNT;
    created := created + inserted;
  END LOOP;
  RETURN created;
END;
$$;

REVOKE ALL ON FUNCTION due_subscription_notification(uuid, timestamptz), generate_subscription_notifications()
  FROM PUBLIC, smpl_app;
GRANT EXECUTE ON FUNCTION generate_subscription_notifications() TO smpl_app;
