-- D3 / TAP-033: reliable RFQ notifications, in the interface and by email.
-- Events: a new request that suits a supplier (or an invitation to one), a new offer for the buyer, and the choice of a
-- supplier (a whole-offer selection or an allocation of lines). Each event is written by a database trigger in the
-- same transaction as the event itself, so a notification is never lost and never written for an event that rolled
-- back. One row per recipient, with a unique key per event and person: a repeated trigger, a retried request or a
-- replayed event never makes a second notification (idempotency).
-- Email is an outbox: the API worker claims due rows (FOR UPDATE SKIP LOCKED, so several instances never take the
-- same row), sends them and marks the result. A claim is a lease of 5 minutes: if the worker dies after the claim,
-- the row becomes due again. A failed send is retried after 1, 5, 30 and 120 minutes, then marked failed. Delivery is
-- at least once: a crash between sending and marking may repeat one email, never lose it.
-- Recipients are the members of the company concerned at the time of the event. Each person chooses which emails to
-- receive (all on by default) and in which language; the notifications in the interface are always kept.
-- Rows hold only ids. The email text is built at sending time from the request number and title (which the form
-- keeps free of contacts) and a link: no buyer name, contact, price or supplier name ever goes into an email.
-- The channel is email only; another channel (SMS, messenger) is the founder's decision (ROADMAP D3).

CREATE TABLE notification_settings (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  locale text NOT NULL DEFAULT 'ru' CHECK (locale IN ('ru', 'kk', 'en')),
  email_new_requests boolean NOT NULL DEFAULT true,
  email_offers boolean NOT NULL DEFAULT true,
  email_selection boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE notification_settings ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON notification_settings FROM PUBLIC, smpl_app;
CREATE POLICY notification_settings_owner ON notification_settings TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY notification_settings_self ON notification_settings TO smpl_app
  USING (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE (locale, email_new_requests, email_offers, email_selection, updated_at) ON notification_settings TO smpl_app;

CREATE TABLE rfq_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id),
  kind text NOT NULL CHECK (kind IN ('request_matched', 'request_invited', 'offer_received', 'supplier_selected', 'lines_allocated')),
  request_id uuid NOT NULL REFERENCES purchase_requests (id),
  event_key text NOT NULL UNIQUE CHECK (char_length(event_key) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  email_state text NOT NULL DEFAULT 'pending' CHECK (email_state IN ('pending', 'sending', 'sent', 'skipped', 'failed')),
  email_attempts integer NOT NULL DEFAULT 0 CHECK (email_attempts BETWEEN 0 AND 5),
  email_due_at timestamptz NOT NULL DEFAULT now(),
  email_done_at timestamptz,
  email_note text CHECK (char_length(email_note) <= 60),
  CHECK ((email_state IN ('sent', 'skipped', 'failed')) = (email_done_at IS NOT NULL))
);
CREATE INDEX rfq_notifications_due ON rfq_notifications (email_due_at) WHERE email_state IN ('pending', 'sending');
CREATE INDEX rfq_notifications_recipient ON rfq_notifications (recipient_id, created_at DESC, id DESC);
CREATE INDEX rfq_notifications_unread ON rfq_notifications (recipient_id) WHERE read_at IS NULL;
ALTER TABLE rfq_notifications ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON rfq_notifications FROM PUBLIC, smpl_app;
CREATE POLICY rfq_notification_owner ON rfq_notifications TO CURRENT_USER USING (true) WITH CHECK (true);
-- A person reads and marks read only their own notifications; the list itself comes from rfq_my_notifications().
CREATE POLICY rfq_notification_self ON rfq_notifications FOR SELECT TO smpl_app
  USING (recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
CREATE POLICY rfq_notification_self_read ON rfq_notifications FOR UPDATE TO smpl_app
  USING (recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
  WITH CHECK (recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
GRANT SELECT (id, read_at, recipient_id), UPDATE (read_at) ON rfq_notifications TO smpl_app;

-- The fan-out triggers read members, companies and supplier categories of other companies. These tables force
-- row-level security for the owner too, so the triggers get a narrow read: only inside a trigger, and only while
-- the trigger function itself has switched smpl.rfq_notify on (SET on the function, reset when it returns).
CREATE POLICY company_members_rfq_notify ON company_members FOR SELECT TO CURRENT_USER
  USING (pg_trigger_depth() > 0 AND current_setting('smpl.rfq_notify', true) = 'on');
CREATE POLICY companies_rfq_notify ON companies FOR SELECT TO CURRENT_USER
  USING (pg_trigger_depth() > 0 AND current_setting('smpl.rfq_notify', true) = 'on');
CREATE POLICY supplier_categories_rfq_notify ON supplier_categories FOR SELECT TO CURRENT_USER
  USING (pg_trigger_depth() > 0 AND current_setting('smpl.rfq_notify', true) = 'on');
CREATE POLICY supplier_profiles_rfq_notify ON supplier_profiles FOR SELECT TO CURRENT_USER
  USING (pg_trigger_depth() > 0 AND current_setting('smpl.rfq_notify', true) = 'on');

-- One notification for every member of a company; the event key makes the insert idempotent.
CREATE FUNCTION rfq_notify_company(company uuid, notice_kind text, request uuid, event text) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.rfq_notifications (recipient_id, company_id, kind, request_id, event_key)
  SELECT m.user_id, company, notice_kind, request, event || ':' || m.user_id
  FROM public.company_members m
  WHERE m.company_id = company
  ON CONFLICT (event_key) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION rfq_notify_company(uuid, text, uuid, text) FROM PUBLIC;

-- A request opens to the feed (published by a verified buyer, approved, revised while open, or switched to the feed):
-- every unblocked supplier it suits hears of it once. The buyer's own company never does.
CREATE FUNCTION rfq_notify_request_open() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.rfq_notify = 'on'
AS $$
DECLARE
  request public.purchase_requests;
  supplier uuid;
BEGIN
  SELECT * INTO request FROM public.purchase_requests WHERE id = NEW.request_id;
  IF request.status <> 'open' OR request.visibility <> 'feed' OR public.rfq_company_blocked(request.buyer_company_id) THEN
    RETURN NEW;
  END IF;
  FOR supplier IN
    SELECT c.id FROM public.companies c
    WHERE c.is_supplier AND c.id <> request.buyer_company_id AND NOT public.rfq_company_blocked(c.id)
      AND public.rfq_request_matches(c.id, request)
  LOOP
    PERFORM public.rfq_notify_company(supplier, 'request_matched', request.id, 'matched:' || request.id || ':' || supplier);
  END LOOP;
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_events_notify AFTER INSERT ON request_events
  FOR EACH ROW WHEN (NEW.to_status = 'open' OR NEW.action = 'visibility') EXECUTE FUNCTION rfq_notify_request_open();

CREATE FUNCTION rfq_notify_invitation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.rfq_notify = 'on'
AS $$
BEGIN
  IF NOT public.rfq_company_blocked(NEW.supplier_company_id) THEN
    PERFORM public.rfq_notify_company(NEW.supplier_company_id, 'request_invited', NEW.request_id,
      'invited:' || NEW.request_id || ':' || NEW.supplier_company_id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_invitations_notify AFTER INSERT ON request_invitations
  FOR EACH ROW EXECUTE FUNCTION rfq_notify_invitation();

-- The buyer hears of each new offer once (a new version of the same offer is not a new offer).
CREATE FUNCTION rfq_notify_offer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.rfq_notify = 'on'
AS $$
DECLARE
  buyer uuid;
BEGIN
  SELECT buyer_company_id INTO buyer FROM public.purchase_requests WHERE id = NEW.request_id;
  PERFORM public.rfq_notify_company(buyer, 'offer_received', NEW.request_id, 'offer:' || NEW.id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER offers_notify AFTER INSERT ON offers FOR EACH ROW EXECUTE FUNCTION rfq_notify_offer();

CREATE FUNCTION rfq_notify_selection() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.rfq_notify = 'on'
AS $$
BEGIN
  PERFORM public.rfq_notify_company(NEW.supplier_company_id, 'supplier_selected', NEW.request_id, 'selected:' || NEW.request_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_selections_notify AFTER INSERT ON request_selections
  FOR EACH ROW EXECUTE FUNCTION rfq_notify_selection();

-- Several allocations to one supplier on one request make one notification.
CREATE FUNCTION rfq_notify_allocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.rfq_notify = 'on'
AS $$
BEGIN
  PERFORM public.rfq_notify_company(NEW.supplier_company_id, 'lines_allocated', NEW.request_id,
    'allocated:' || NEW.request_id || ':' || NEW.supplier_company_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_allocations_notify AFTER INSERT ON request_allocations
  FOR EACH ROW EXECUTE FUNCTION rfq_notify_allocation();

REVOKE ALL ON FUNCTION rfq_notify_request_open(), rfq_notify_invitation(), rfq_notify_offer(), rfq_notify_selection(),
  rfq_notify_allocation() FROM PUBLIC, smpl_app;

-- The signed-in person's notifications, newest first, 50 per page, with what the interface needs to link them.
CREATE FUNCTION rfq_my_notifications(before timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'unread', (SELECT count(*) FROM public.rfq_notifications
               WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND read_at IS NULL),
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'companyId', n.company_id,
        'requestId', n.request_id, 'publicNo', p.public_no, 'title', r.title, 'createdAt', n.created_at, 'readAt', n.read_at)
        ORDER BY n.created_at DESC, n.id DESC)
      FROM (SELECT * FROM public.rfq_notifications
            WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid
              AND (before IS NULL OR created_at < before)
            ORDER BY created_at DESC, id DESC LIMIT 50) n
      JOIN public.purchase_requests p ON p.id = n.request_id
      JOIN public.request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision), '[]'::jsonb));
$$;
REVOKE ALL ON FUNCTION rfq_my_notifications(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_my_notifications(timestamptz) TO smpl_app;

-- The email worker. Rows whose email is off in the recipient's settings, or that announce a request no longer open,
-- are closed as skipped; the rest are leased for 5 minutes and returned with the recipient's address and language.
CREATE FUNCTION rfq_claim_notification_emails(batch integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  result jsonb;
BEGIN
  IF batch IS NULL OR batch NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'batch';
  END IF;
  -- A lease that ran out after the last allowed attempt ends the row.
  UPDATE public.rfq_notifications SET email_state = 'failed', email_done_at = now(), email_note = 'attempts'
  WHERE email_state = 'sending' AND email_due_at <= now() AND email_attempts >= 5;

  WITH due AS (
    SELECT n.id, n.kind, n.request_id, n.recipient_id FROM public.rfq_notifications n
    WHERE n.email_state IN ('pending', 'sending') AND n.email_due_at <= now()
    ORDER BY n.email_due_at
    LIMIT batch
    FOR UPDATE SKIP LOCKED
  ), decided AS (
    SELECT d.*, u.email, coalesce(s.locale, 'ru') AS locale, p.public_no, r.title, r.offers_due_at,
      CASE
        WHEN d.kind IN ('request_matched', 'request_invited') AND NOT coalesce(s.email_new_requests, true) THEN 'setting'
        WHEN d.kind = 'offer_received' AND NOT coalesce(s.email_offers, true) THEN 'setting'
        WHEN d.kind IN ('supplier_selected', 'lines_allocated') AND NOT coalesce(s.email_selection, true) THEN 'setting'
        WHEN d.kind IN ('request_matched', 'request_invited') AND (p.status <> 'open' OR r.offers_due_at <= now()) THEN 'closed'
      END AS skip
    FROM due d
    JOIN public.users u ON u.id = d.recipient_id
    LEFT JOIN public.notification_settings s ON s.user_id = d.recipient_id
    JOIN public.purchase_requests p ON p.id = d.request_id
    JOIN public.request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision
  ), skipped AS (
    UPDATE public.rfq_notifications n SET email_state = 'skipped', email_done_at = now(), email_note = d.skip
    FROM decided d WHERE n.id = d.id AND d.skip IS NOT NULL
  ), leased AS (
    UPDATE public.rfq_notifications n SET email_state = 'sending', email_attempts = n.email_attempts + 1,
      email_due_at = now() + interval '5 minutes'
    FROM decided d WHERE n.id = d.id AND d.skip IS NULL
    RETURNING n.id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'email', d.email, 'locale', d.locale,
      'requestId', d.request_id, 'publicNo', d.public_no, 'title', d.title, 'offersDueAt', d.offers_due_at)), '[]'::jsonb)
    INTO result
  FROM decided d JOIN leased l ON l.id = d.id;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION rfq_claim_notification_emails(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_claim_notification_emails(integer) TO smpl_app;

-- The result of one send. Only a leased row changes; a failure is retried after 1, 5, 30 and 120 minutes.
CREATE FUNCTION rfq_finish_notification_email(notification uuid, sent boolean, note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  notice public.rfq_notifications;
BEGIN
  SELECT * INTO notice FROM public.rfq_notifications WHERE id = notification AND email_state = 'sending' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'ignored';
  END IF;
  IF sent THEN
    UPDATE public.rfq_notifications SET email_state = 'sent', email_done_at = now(), email_note = NULL WHERE id = notification;
    RETURN 'sent';
  END IF;
  IF notice.email_attempts >= 5 THEN
    UPDATE public.rfq_notifications SET email_state = 'failed', email_done_at = now(), email_note = left(note, 60)
    WHERE id = notification;
    RETURN 'failed';
  END IF;
  UPDATE public.rfq_notifications SET email_state = 'pending', email_note = left(note, 60),
    email_due_at = now() + (ARRAY[1, 5, 30, 120])[notice.email_attempts] * interval '1 minute'
  WHERE id = notification;
  RETURN 'retry';
END;
$$;
REVOKE ALL ON FUNCTION rfq_finish_notification_email(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_finish_notification_email(uuid, boolean, text) TO smpl_app;
