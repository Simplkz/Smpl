ALTER TABLE order_notifications
  DROP CONSTRAINT order_notifications_kind_check,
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
    OR (kind IN ('return_requested', 'return_received', 'return_refunded')
      AND order_id IS NOT NULL AND (kind = 'return_requested') = (company_id IS NOT NULL)
      AND order_status IS NULL AND order_event_id IS NULL
      AND subscription_period_start IS NULL AND subscription_deadline IS NULL)
  );

CREATE UNIQUE INDEX order_notifications_return_once_idx
  ON order_notifications (order_id, recipient_id, kind)
  WHERE kind IN ('return_requested', 'return_received', 'return_refunded');

ALTER POLICY order_notifications_read ON order_notifications USING (
  recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  AND (company_id IS NULL OR EXISTS (
    SELECT 1 FROM company_members m
    WHERE m.company_id = order_notifications.company_id AND m.user_id = order_notifications.recipient_id
      AND ((order_notifications.subscription_period_start IS NULL AND order_notifications.kind <> 'return_requested')
        OR m.role = 'owner')
  ))
);

ALTER POLICY order_notifications_mark_read ON order_notifications USING (
  recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  AND (company_id IS NULL OR EXISTS (
    SELECT 1 FROM company_members m
    WHERE m.company_id = order_notifications.company_id AND m.user_id = order_notifications.recipient_id
      AND ((order_notifications.subscription_period_start IS NULL AND order_notifications.kind <> 'return_requested')
        OR m.role = 'owner')
  ))
);

CREATE POLICY company_members_return_notification ON company_members FOR SELECT TO CURRENT_USER USING (
  pg_trigger_depth() > 0 AND role = 'owner'
  AND company_id = nullif(current_setting('smpl.return_notification_company', true), '')::uuid
);

CREATE FUNCTION notify_order_return() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.notification_order = ''
SET smpl.return_notification_company = ''
AS $$
DECLARE
  order_company uuid;
  buyer uuid;
BEGIN
  SELECT company_id, buyer_id INTO STRICT order_company, buyer
  FROM public.buyer_orders WHERE id = NEW.order_id;
  PERFORM set_config('smpl.notification_order', NEW.order_id::text, true);

  IF TG_OP = 'INSERT' THEN
    PERFORM set_config('smpl.return_notification_company', order_company::text, true);
    INSERT INTO public.order_notifications (recipient_id, kind, order_id, company_id, created_at)
    SELECT m.user_id, 'return_requested', NEW.order_id, order_company, NEW.requested_at
    FROM public.company_members m
    WHERE m.company_id = order_company AND m.role = 'owner'
    ON CONFLICT DO NOTHING;
    RETURN NEW;
  END IF;

  IF OLD.received_at IS NULL AND NEW.received_at IS NOT NULL THEN
    INSERT INTO public.order_notifications (recipient_id, kind, order_id, created_at)
    VALUES (buyer, 'return_received', NEW.order_id, NEW.received_at)
    ON CONFLICT DO NOTHING;
  END IF;
  IF OLD.refunded_at IS NULL AND NEW.refunded_at IS NOT NULL THEN
    INSERT INTO public.order_notifications (recipient_id, kind, order_id, created_at)
    VALUES (buyer, 'return_refunded', NEW.order_id, NEW.refunded_at)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER order_returns_notify AFTER INSERT OR UPDATE OF received_at, refunded_at ON order_returns
  FOR EACH ROW EXECUTE FUNCTION notify_order_return();

REVOKE ALL ON FUNCTION notify_order_return() FROM PUBLIC, smpl_app;
