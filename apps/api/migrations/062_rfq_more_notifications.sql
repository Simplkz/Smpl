-- D3 follow-up: three more RFQ notifications, written by triggers in the same transaction as the event (058).
-- request_rejected: a moderator returned the buyer's request to the draft with a reason; every member of the buyer
--   company hears once per rejection.
-- report_resolved: a moderator decided on a report (resolved or dismissed); every member of the reporting company hears
--   once per report. Nothing about the decision itself goes into the notification: the company sees it in its list.
-- request_revised: the buyer changed an open request and the new revision is open (at once or after moderation); every
--   supplier with an active offer on it hears once per revision, so it can check whether its offer still fits.
-- Email: a rejection and a report decision answer the person's own action and are always sent; a revision follows the
-- "new requests" setting. Rows still hold only ids; the email text is built when it is sent (058).

ALTER TABLE rfq_notifications DROP CONSTRAINT rfq_notifications_kind_check,
  ADD CONSTRAINT rfq_notifications_kind_check CHECK (kind IN ('request_matched', 'request_invited', 'offer_received',
    'supplier_selected', 'lines_allocated', 'request_rejected', 'report_resolved', 'request_revised'));

CREATE FUNCTION rfq_notify_request_rejected() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.rfq_notify = 'on'
AS $$
DECLARE
  buyer uuid;
BEGIN
  SELECT buyer_company_id INTO buyer FROM public.purchase_requests WHERE id = NEW.request_id;
  PERFORM public.rfq_notify_company(buyer, 'request_rejected', NEW.request_id, 'rejected:' || NEW.id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_events_notify_rejected AFTER INSERT ON request_events
  FOR EACH ROW WHEN (NEW.action = 'rejected') EXECUTE FUNCTION rfq_notify_request_rejected();

CREATE FUNCTION rfq_notify_request_revised() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.rfq_notify = 'on'
AS $$
DECLARE
  supplier uuid;
BEGIN
  FOR supplier IN
    SELECT o.supplier_company_id FROM public.offers o
    WHERE o.request_id = NEW.request_id AND o.status = 'active' AND NOT public.rfq_company_blocked(o.supplier_company_id)
  LOOP
    PERFORM public.rfq_notify_company(supplier, 'request_revised', NEW.request_id,
      'revised:' || NEW.request_id || ':' || NEW.revision_no || ':' || supplier);
  END LOOP;
  RETURN NEW;
END;
$$;
-- A revision opens either at once ("revised" to open) or after moderation ("approved" of a revision after the first).
CREATE TRIGGER request_events_notify_revised AFTER INSERT ON request_events
  FOR EACH ROW WHEN (NEW.to_status = 'open' AND NEW.revision_no > 1 AND NEW.action IN ('revised', 'approved'))
  EXECUTE FUNCTION rfq_notify_request_revised();

CREATE FUNCTION rfq_notify_report_decided() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.rfq_notify = 'on'
AS $$
BEGIN
  PERFORM public.rfq_notify_company(NEW.reporter_company_id, 'report_resolved', NEW.request_id, 'report:' || NEW.id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER abuse_reports_notify AFTER UPDATE OF status ON abuse_reports
  FOR EACH ROW WHEN (OLD.status = 'open' AND NEW.status <> 'open') EXECUTE FUNCTION rfq_notify_report_decided();

REVOKE ALL ON FUNCTION rfq_notify_request_rejected(), rfq_notify_request_revised(), rfq_notify_report_decided()
  FROM PUBLIC, smpl_app;

-- The email worker of 058 with the new kinds: a revision follows the new-requests setting and, like an announcement,
-- is skipped once the request is no longer open; a rejection and a report decision are always sent.
CREATE OR REPLACE FUNCTION rfq_claim_notification_emails(batch integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  result jsonb;
BEGIN
  IF batch IS NULL OR batch NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'batch';
  END IF;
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
        WHEN d.kind IN ('request_matched', 'request_invited', 'request_revised') AND NOT coalesce(s.email_new_requests, true) THEN 'setting'
        WHEN d.kind = 'offer_received' AND NOT coalesce(s.email_offers, true) THEN 'setting'
        WHEN d.kind IN ('supplier_selected', 'lines_allocated') AND NOT coalesce(s.email_selection, true) THEN 'setting'
        WHEN d.kind IN ('request_matched', 'request_invited', 'request_revised') AND (p.status <> 'open' OR r.offers_due_at <= now()) THEN 'closed'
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
