CREATE TABLE order_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind text NOT NULL,
  order_id uuid NOT NULL REFERENCES buyer_orders (id) ON DELETE CASCADE,
  company_id uuid,
  order_status text,
  order_event_id bigint REFERENCES seller_order_events (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  read_at timestamptz,
  FOREIGN KEY (order_id, company_id) REFERENCES buyer_orders (id, company_id) ON DELETE CASCADE,
  CHECK (
    (kind = 'new_order' AND company_id IS NOT NULL AND order_status IS NULL AND order_event_id IS NULL)
    OR (kind = 'order_status' AND company_id IS NULL AND order_event_id IS NOT NULL
      AND order_status IS NOT NULL AND order_status IN ('confirmed', 'cancelled', 'paid', 'shipped', 'completed'))
  )
);

CREATE UNIQUE INDEX order_notifications_new_order_unique
  ON order_notifications (recipient_id, order_id) WHERE kind = 'new_order';
CREATE UNIQUE INDEX order_notifications_status_unique
  ON order_notifications (recipient_id, order_event_id) WHERE kind = 'order_status';
CREATE INDEX order_notifications_recipient_idx ON order_notifications (recipient_id, created_at DESC, id DESC);
CREATE INDEX order_notifications_unread_idx ON order_notifications (recipient_id) WHERE read_at IS NULL;
CREATE INDEX order_notifications_order_idx ON order_notifications (order_id);
CREATE INDEX order_notifications_event_idx ON order_notifications (order_event_id) WHERE order_event_id IS NOT NULL;

ALTER TABLE order_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_notifications FORCE ROW LEVEL SECURITY;

CREATE POLICY order_notifications_read ON order_notifications FOR SELECT TO smpl_app USING (
  recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  AND (company_id IS NULL OR EXISTS (
    SELECT 1 FROM company_members m
    WHERE m.company_id = order_notifications.company_id AND m.user_id = order_notifications.recipient_id
  ))
);

CREATE POLICY order_notifications_mark_read ON order_notifications FOR UPDATE TO smpl_app USING (
  recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  AND (company_id IS NULL OR EXISTS (
    SELECT 1 FROM company_members m
    WHERE m.company_id = order_notifications.company_id AND m.user_id = order_notifications.recipient_id
  ))
);

-- Trusted definer triggers use a function-local scope, including under forced RLS.
CREATE POLICY order_notifications_insert ON order_notifications FOR INSERT TO CURRENT_USER WITH CHECK (
  pg_trigger_depth() > 0
  AND order_id = nullif(current_setting('smpl.notification_order', true), '')::uuid
);

CREATE POLICY company_members_notification_fanout ON company_members FOR SELECT TO CURRENT_USER USING (
  pg_trigger_depth() > 0
  AND current_setting('smpl.checkout_mode', true) = 'on'
  AND company_id = nullif(current_setting('smpl.notification_company', true), '')::uuid
);

CREATE FUNCTION notify_seller_new_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.notification_order = ''
SET smpl.notification_company = ''
AS $$
BEGIN
  IF current_setting('smpl.checkout_mode', true) IS DISTINCT FROM 'on' THEN
    RETURN NEW;
  END IF;
  PERFORM set_config('smpl.notification_order', NEW.id::text, true);
  PERFORM set_config('smpl.notification_company', NEW.company_id::text, true);
  INSERT INTO public.order_notifications (recipient_id, kind, order_id, company_id, created_at)
  SELECT m.user_id, 'new_order', NEW.id, NEW.company_id, NEW.created_at
  FROM public.company_members m
  WHERE m.company_id = NEW.company_id
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE FUNCTION notify_buyer_order_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.notification_order = ''
AS $$
DECLARE
  buyer uuid;
BEGIN
  SELECT o.buyer_id INTO STRICT buyer FROM public.buyer_orders o WHERE o.id = NEW.order_id;
  PERFORM set_config('smpl.notification_order', NEW.order_id::text, true);
  INSERT INTO public.order_notifications (recipient_id, kind, order_id, order_status, order_event_id, created_at)
  VALUES (buyer, 'order_status', NEW.order_id, NEW.to_status, NEW.id, NEW.occurred_at)
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER buyer_orders_notify_seller AFTER INSERT ON buyer_orders
  FOR EACH ROW WHEN (NEW.status = 'reserved') EXECUTE FUNCTION notify_seller_new_order();
CREATE TRIGGER seller_order_events_notify_buyer AFTER INSERT ON seller_order_events
  FOR EACH ROW EXECUTE FUNCTION notify_buyer_order_status();

REVOKE ALL ON FUNCTION notify_seller_new_order(), notify_buyer_order_status() FROM PUBLIC, smpl_app;
REVOKE ALL ON order_notifications FROM PUBLIC, smpl_app;
GRANT SELECT, UPDATE (read_at) ON order_notifications TO smpl_app;
