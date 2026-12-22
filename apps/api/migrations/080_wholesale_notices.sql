-- TAP-060 (CR-001, W9): notifications and complaints of Wholesale. Tables of their own: those of the RFQ hang on its requests.
-- A person sees both in one list and gets the same neutral letter; a moderator sees both in one queue.

-- ---------- what a moderator hid ----------

ALTER TABLE ws_listings ADD COLUMN hidden_at timestamptz, ADD COLUMN hidden_reason text CHECK (char_length(hidden_reason) BETWEEN 3 AND 500),
  ADD CONSTRAINT ws_listings_hidden_check CHECK ((hidden_at IS NULL) = (hidden_reason IS NULL));
-- When this buyer asked for prices of its own; NULL for a client that only sent a request.
ALTER TABLE ws_clients ADD COLUMN asked_at timestamptz;

-- The seller may still correct hidden goods, but not put them back: an import gets this as an error of the row.
CREATE FUNCTION ws_listing_stays_hidden() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'status', DETAIL = 'hidden';
END;
$$;
CREATE TRIGGER ws_listings_hidden BEFORE UPDATE ON ws_listings FOR EACH ROW
  WHEN (NEW.hidden_at IS NOT NULL AND NEW.status = 'active') EXECUTE FUNCTION ws_listing_stays_hidden();

-- ---------- tables ----------

CREATE TABLE ws_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_company_id uuid NOT NULL REFERENCES companies (id),
  reporter_user_id uuid NOT NULL REFERENCES users (id),
  subject_company_id uuid NOT NULL REFERENCES companies (id),
  listing_id uuid REFERENCES ws_listings (id) ON DELETE CASCADE,
  request_id uuid REFERENCES ws_requests (id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('restricted', 'fake', 'personal_data', 'spam', 'fraud', 'contacts', 'rules', 'other')),
  details text NOT NULL CHECK (char_length(details) BETWEEN 10 AND 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL,
  decision_reason text CHECK (char_length(decision_reason) BETWEEN 3 AND 500),
  decided_by uuid REFERENCES users (id),
  decided_at timestamptz,
  hid_listing boolean NOT NULL DEFAULT false,
  restored_at timestamptz,
  restored_by uuid REFERENCES users (id),
  restore_reason text CHECK (char_length(restore_reason) BETWEEN 3 AND 500),
  CHECK ((listing_id IS NULL) <> (request_id IS NULL)),
  CHECK (reporter_company_id <> subject_company_id),
  CHECK ((status = 'open') = (decided_at IS NULL) AND (decided_at IS NULL) = (decision_reason IS NULL)),
  CHECK ((restored_at IS NULL) = (restore_reason IS NULL))
);
CREATE UNIQUE INDEX ws_reports_one_open ON ws_reports (reporter_company_id, coalesce(listing_id, request_id)) WHERE status = 'open';
CREATE INDEX ws_reports_queue ON ws_reports (status, created_at);
CREATE INDEX ws_reports_listing ON ws_reports (listing_id);
CREATE INDEX ws_reports_request ON ws_reports (request_id);

CREATE TABLE ws_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('ws_new', 'ws_changed', 'ws_accepted', 'ws_confirmed', 'ws_rejected', 'ws_cancelled', 'ws_expired',
    'ws_prices_asked', 'ws_listing_hidden', 'ws_listing_restored', 'ws_report_decided')),
  request_id uuid REFERENCES ws_requests (id) ON DELETE CASCADE,
  listing_id uuid REFERENCES ws_listings (id) ON DELETE CASCADE,
  party_id uuid REFERENCES companies (id) ON DELETE CASCADE,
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
CREATE INDEX ws_notices_mine ON ws_notices (recipient_id, created_at DESC, id);
CREATE INDEX ws_notices_unread ON ws_notices (recipient_id) WHERE read_at IS NULL;
CREATE INDEX ws_notices_outbox ON ws_notices (email_due_at) WHERE email_state IN ('pending', 'sending');
CREATE INDEX ws_notices_request ON ws_notices (request_id);
CREATE INDEX ws_notices_listing ON ws_notices (listing_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ws_reports', 'ws_notices'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, smpl_app', t);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', t || '_owner', t);
  END LOOP;
END;
$$;

-- ---------- writing notifications: only inside triggers, in the transaction of the event ----------

-- side: whose work it is, 'buy' or 'sell'; NULL for the whole company. A viewer gets everything, as in the RFQ (071).
CREATE FUNCTION ws_notify(company uuid, side text, notice_kind text, event text, request uuid, listing uuid, party uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.rfq_notify = 'on'
AS $$
  INSERT INTO public.ws_notices (recipient_id, company_id, kind, request_id, listing_id, party_id, event_key)
  SELECT m.user_id, company, notice_kind, request, listing, party, event || ':' || m.user_id
  FROM public.company_members m
  WHERE m.company_id = company AND (side IS NULL OR m.role = 'viewer' OR public.rfq_role_allows(m.role, side))
  ON CONFLICT (event_key) DO NOTHING;
$$;

CREATE FUNCTION ws_notify_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.ws_requests%ROWTYPE;
  kind text := CASE NEW.to_state WHEN 'SUBMITTED' THEN 'ws_new' WHEN 'PROPOSED_CHANGE' THEN 'ws_changed' WHEN 'BUYER_CONFIRMED' THEN 'ws_accepted'
    WHEN 'SUPPLIER_CONFIRMED' THEN 'ws_confirmed' WHEN 'REJECTED' THEN 'ws_rejected' WHEN 'CANCELLED' THEN 'ws_cancelled' WHEN 'EXPIRED' THEN 'ws_expired' END;
BEGIN
  -- "Taken on" and "closed" need no action from the other side and are seen on the request itself.
  IF kind IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO r FROM public.ws_requests WHERE id = NEW.request_id;
  IF kind IN ('ws_new', 'ws_accepted', 'ws_cancelled', 'ws_expired') THEN
    PERFORM public.ws_notify(r.seller_company_id, 'sell', kind, 'event:' || NEW.id || ':seller', r.id, NULL, r.buyer_company_id);
  END IF;
  IF kind IN ('ws_changed', 'ws_confirmed', 'ws_rejected', 'ws_expired') THEN
    PERFORM public.ws_notify(r.buyer_company_id, 'buy', kind, 'event:' || NEW.id || ':buyer', r.id, NULL, r.seller_company_id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER ws_events_notify AFTER INSERT ON ws_events FOR EACH ROW EXECUTE FUNCTION ws_notify_event();

CREATE FUNCTION ws_notify_asked() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.ws_notify(NEW.seller_company_id, 'sell', 'ws_prices_asked', 'asked:' || NEW.seller_company_id || ':' || NEW.buyer_company_id,
    NULL, NULL, NEW.buyer_company_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER ws_clients_notify AFTER INSERT OR UPDATE OF asked_at ON ws_clients FOR EACH ROW
  WHEN (NEW.asked_at IS NOT NULL) EXECUTE FUNCTION ws_notify_asked();

CREATE FUNCTION ws_notify_report() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.status = 'open' AND NEW.status <> 'open' THEN
    PERFORM public.ws_notify(NEW.reporter_company_id, NULL, 'ws_report_decided', 'report:' || NEW.id, NEW.request_id, NEW.listing_id, NULL);
    -- The seller learns that its goods are hidden, never who complained.
    IF NEW.hid_listing THEN
      PERFORM public.ws_notify(NEW.subject_company_id, 'sell', 'ws_listing_hidden', 'hidden:' || NEW.id, NULL, NEW.listing_id, NULL);
    END IF;
  ELSIF OLD.restored_at IS NULL AND NEW.restored_at IS NOT NULL THEN
    PERFORM public.ws_notify(NEW.subject_company_id, 'sell', 'ws_listing_restored', 'restored:' || NEW.id, NULL, NEW.listing_id, NULL);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER ws_reports_notify AFTER UPDATE ON ws_reports FOR EACH ROW EXECUTE FUNCTION ws_notify_report();

-- A person who left the company, or whose account is deleted (account_wipe), keeps nothing of it.
CREATE FUNCTION ws_forget_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  DELETE FROM public.ws_notices WHERE recipient_id = OLD.user_id AND company_id = OLD.company_id;
  RETURN OLD;
END;
$$;
CREATE TRIGGER company_members_ws_forget AFTER DELETE ON company_members FOR EACH ROW EXECUTE FUNCTION ws_forget_member();

-- As in 077, and the seller is told once that this buyer asks for its own prices.
CREATE OR REPLACE FUNCTION ws_introduce(seller uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
BEGIN
  IF seller = buyer OR public.rfq_company_blocked(seller)
     OR NOT EXISTS (SELECT 1 FROM public.ws_listings g WHERE g.seller_company_id = seller AND g.status = 'active') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  INSERT INTO public.ws_clients (seller_company_id, buyer_company_id, asked_at) VALUES (seller, buyer, now())
  ON CONFLICT (seller_company_id, buyer_company_id) DO UPDATE SET asked_at = now() WHERE ws_clients.asked_at IS NULL;
END;
$$;

-- As in 079, with the moderator's reason when the goods are hidden.
CREATE OR REPLACE FUNCTION ws_my_listing(listing uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'read');
  g public.ws_listings%ROWTYPE;
BEGIN
  SELECT * INTO g FROM public.ws_listings WHERE id = listing AND seller_company_id = seller;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
  RETURN public.ws_listing_json(g) || jsonb_build_object('status', g.status, 'hiddenReason', g.hidden_reason, 'basePrices', public.ws_tiers_json(
    (SELECT l.id FROM public.ws_price_lists l WHERE l.seller_company_id = seller AND l.kind = 'base' AND l.active), g.id));
END;
$$;

-- ---------- reading notifications ----------

-- The person's own list: the RFQ and Wholesale together, newest first.
CREATE FUNCTION ws_all_notices(before timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  person uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  rfq jsonb := public.rfq_my_notifications(before);
BEGIN
  RETURN jsonb_build_object(
    'unread', (rfq->>'unread')::integer + (SELECT count(*) FROM public.ws_notices WHERE recipient_id = person AND read_at IS NULL),
    'items', (SELECT coalesce(jsonb_agg(z.item ORDER BY z.at DESC, z.item->>'id' DESC), '[]'::jsonb) FROM (
      SELECT x.item, x.at FROM (
        SELECT e.item, (e.item->>'createdAt')::timestamptz AS at FROM jsonb_array_elements(rfq->'items') e(item)
        UNION ALL
        SELECT jsonb_build_object('id', n.id, 'kind', n.kind, 'companyId', n.company_id, 'requestId', n.request_id, 'listingId', n.listing_id,
          'side', CASE n.company_id WHEN r.buyer_company_id THEN 'buyer' WHEN r.seller_company_id THEN 'seller' END,
          'publicNo', coalesce(r.public_no, g.sku), 'title', coalesce(g.name_ru, public.ws_party(n.party_id)->>'name'),
          'createdAt', n.created_at, 'readAt', n.read_at), n.created_at
        FROM (SELECT * FROM public.ws_notices WHERE recipient_id = person AND (before IS NULL OR created_at < before)
          ORDER BY created_at DESC, id DESC LIMIT 50) n
        LEFT JOIN public.ws_requests r ON r.id = n.request_id
        LEFT JOIN public.ws_listings g ON g.id = n.listing_id) x
      ORDER BY x.at DESC, x.item->>'id' DESC LIMIT 50) z));
END;
$$;

-- One notification, or all of them with NULL. Returns how many are the person's own.
CREATE FUNCTION ws_notices_read(notice uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.ws_notices SET read_at = coalesce(read_at, now())
  WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND (id = notice OR notice IS NULL AND read_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- ---------- the letters: the rules of 058, only the address and the language leave the database ----------

CREATE FUNCTION ws_claim_emails(batch integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  result jsonb;
BEGIN
  IF batch IS NULL OR batch NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'batch'; END IF;
  -- Nobody has to open the page for a deadline to pass.
  PERFORM public.ws_expire();
  UPDATE public.ws_notices SET email_state = 'failed', email_done_at = now(), email_note = 'attempts'
  WHERE email_state = 'sending' AND email_due_at <= now() AND email_attempts >= 5;

  WITH due AS (
    SELECT n.id, n.kind, n.company_id, n.request_id, n.recipient_id FROM public.ws_notices n
    WHERE n.email_state IN ('pending', 'sending') AND n.email_due_at <= now()
    ORDER BY n.email_due_at LIMIT batch FOR UPDATE SKIP LOCKED
  ), decided AS (
    SELECT d.id, u.email, coalesce(s.locale, 'ru') AS locale,
      CASE
        WHEN d.kind IN ('ws_new', 'ws_prices_asked') AND NOT coalesce(s.email_new_requests, true) THEN 'setting'
        WHEN (d.kind IN ('ws_changed', 'ws_confirmed', 'ws_rejected') OR d.kind = 'ws_expired' AND r.buyer_company_id = d.company_id)
          AND NOT coalesce(s.email_offers, true) THEN 'setting'
        WHEN (d.kind IN ('ws_accepted', 'ws_cancelled') OR d.kind = 'ws_expired' AND r.seller_company_id = d.company_id)
          AND NOT coalesce(s.email_selection, true) THEN 'setting'
        WHEN d.kind = 'ws_new' AND r.state NOT IN ('SUBMITTED', 'UNDER_REVIEW') THEN 'closed'
      END AS skip
    FROM due d
    JOIN public.users u ON u.id = d.recipient_id
    LEFT JOIN public.notification_settings s ON s.user_id = d.recipient_id
    LEFT JOIN public.ws_requests r ON r.id = d.request_id
  ), skipped AS (
    UPDATE public.ws_notices n SET email_state = 'skipped', email_done_at = now(), email_note = d.skip
    FROM decided d WHERE n.id = d.id AND d.skip IS NOT NULL
  ), leased AS (
    UPDATE public.ws_notices n SET email_state = 'sending', email_attempts = n.email_attempts + 1, email_due_at = now() + interval '5 minutes'
    FROM decided d WHERE n.id = d.id AND d.skip IS NULL
    RETURNING n.id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'email', d.email, 'locale', d.locale)), '[]'::jsonb) INTO result
  FROM decided d JOIN leased l ON l.id = d.id;
  RETURN result;
END;
$$;

CREATE FUNCTION ws_finish_email(notice uuid, sent boolean, note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  n public.ws_notices%ROWTYPE;
BEGIN
  SELECT * INTO n FROM public.ws_notices WHERE id = notice AND email_state = 'sending' FOR UPDATE;
  IF NOT FOUND THEN RETURN 'ignored'; END IF;
  IF sent THEN
    UPDATE public.ws_notices SET email_state = 'sent', email_done_at = now(), email_note = NULL WHERE id = notice;
    RETURN 'sent';
  END IF;
  IF n.email_attempts >= 5 THEN
    UPDATE public.ws_notices SET email_state = 'failed', email_done_at = now(), email_note = left(note, 60) WHERE id = notice;
    RETURN 'failed';
  END IF;
  UPDATE public.ws_notices SET email_state = 'pending', email_note = left(note, 60),
    email_due_at = now() + (ARRAY[1, 5, 30, 120])[n.email_attempts] * interval '1 minute' WHERE id = notice;
  RETURN 'retry';
END;
$$;

-- ---------- complaints ----------

-- form: {listingId | requestId, category, details}. A buyer complains about goods it can see, either side about a request it is in.
CREATE FUNCTION ws_report_file(form jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  r public.ws_reports%ROWTYPE;
  key text := CASE WHEN form ? 'listingId' THEN 'listingId' ELSE 'requestId' END;
  g public.ws_listings%ROWTYPE;
  q public.ws_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(company, 'act');
  r.category := public.rfq_form_choice(form, 'category', ARRAY['restricted', 'fake', 'personal_data', 'spam', 'fraud', 'contacts', 'rules', 'other'], NULL);
  IF r.category IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'category'; END IF;
  IF jsonb_typeof(form->'details') IS DISTINCT FROM 'string' OR char_length(btrim(form->>'details')) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'details';
  END IF;
  IF (form ? 'listingId') = (form ? 'requestId') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'target'; END IF;
  IF NOT pg_input_is_valid(coalesce(form->>key, ''), 'uuid') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = key; END IF;
  IF key = 'listingId' THEN
    PERFORM public.ws_side('buyer', 'act');
    SELECT * INTO g FROM public.ws_listings WHERE id = (form->>key)::uuid;
    IF NOT FOUND OR NOT public.ws_visible(g, company) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
    r.listing_id := g.id;
    r.subject_company_id := g.seller_company_id;
  ELSE
    SELECT * INTO q FROM public.ws_requests WHERE id = (form->>key)::uuid AND company IN (buyer_company_id, seller_company_id);
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
    r.request_id := q.id;
    r.subject_company_id := CASE company WHEN q.buyer_company_id THEN q.seller_company_id ELSE q.buyer_company_id END;
  END IF;
  -- One after another for a company, so that neither the limit nor "already waiting" can be passed by two clicks at once.
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-report:' || company, 0));
  SELECT x.id, x.due_at INTO r.id, r.due_at FROM public.ws_reports x WHERE x.reporter_company_id = company AND x.status = 'open'
    AND coalesce(x.listing_id, x.request_id) = coalesce(r.listing_id, r.request_id);
  IF FOUND THEN RETURN jsonb_build_object('id', r.id, 'status', 'open', 'created', false, 'dueAt', r.due_at); END IF;
  IF (SELECT count(*) FROM public.ws_reports WHERE reporter_company_id = company AND created_at > now() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'too_many_reports';
  END IF;
  INSERT INTO public.ws_reports (reporter_company_id, reporter_user_id, subject_company_id, listing_id, request_id, category, details, due_at)
  VALUES (company, nullif(current_setting('smpl.user_id', true), '')::uuid, r.subject_company_id, r.listing_id, r.request_id, r.category,
    btrim(form->>'details'), public.work_days_after(now(), 5))
  RETURNING * INTO r;
  RETURN jsonb_build_object('id', r.id, 'status', r.status, 'created', true, 'dueAt', r.due_at);
END;
$$;

-- The complaints of the acting company: their state only, as in the RFQ.
CREATE FUNCTION ws_my_reports() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'target', CASE WHEN r.listing_id IS NULL THEN 'supply' ELSE 'listing' END,
      'publicNo', q.public_no, 'name', g.name_ru, 'category', r.category, 'status', r.status, 'createdAt', r.created_at, 'dueAt', r.due_at) ORDER BY r.created_at DESC), '[]'::jsonb)
    FROM (SELECT * FROM public.ws_reports WHERE reporter_company_id = company ORDER BY created_at DESC LIMIT 200) r
    LEFT JOIN public.ws_requests q ON q.id = r.request_id LEFT JOIN public.ws_listings g ON g.id = r.listing_id);
END;
$$;

-- For a moderator who belongs to neither side. Of a request only what the other side wrote is shown: no goods, prices or address.
CREATE FUNCTION ws_report_queue(state text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.wholesale = 'on'
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
BEGIN
  IF state IS NULL OR state NOT IN ('open', 'resolved', 'dismissed') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'status'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'target', CASE WHEN r.listing_id IS NULL THEN 'supply' ELSE 'listing' END, 'category', r.category, 'details', r.details,
      'status', r.status, 'createdAt', r.created_at, 'dueAt', r.due_at, 'overdue', r.status = 'open' AND r.due_at < now(),
      'decisionReason', r.decision_reason, 'decidedAt', r.decided_at, 'publicNo', coalesce(q.public_no, g.sku), 'requestTitle', g.name_ru,
      'content', CASE WHEN g.id IS NOT NULL THEN concat_ws(' / ', g.name_ru, g.name_kk, g.brand)
        ELSE (SELECT string_agg(w.said, ' / ' ORDER BY w.at) FROM (
          SELECT v.comment AS said, v.created_at AS at FROM public.ws_revisions v WHERE v.request_id = q.id AND v.comment IS NOT NULL
            AND v.side = CASE r.subject_company_id WHEN q.buyer_company_id THEN 'buyer' ELSE 'seller' END
          UNION ALL SELECT e.reason, e.at FROM public.ws_events e WHERE e.request_id = q.id AND e.reason IS NOT NULL
            AND e.side = CASE r.subject_company_id WHEN q.buyer_company_id THEN 'buyer' ELSE 'seller' END) w) END,
      'canRestore', r.hid_listing AND r.restored_at IS NULL AND g.hidden_at IS NOT NULL, 'restoredAt', r.restored_at, 'restoreReason', r.restore_reason,
      'reporter', jsonb_build_object('companyId', rc.id, 'legalName', rc.legal_name),
      'subject', jsonb_build_object('companyId', sc.id, 'legalName', sc.legal_name, 'verified', sc.verification_status = 'approved',
        'blocked', public.rfq_company_blocked(sc.id),
        'openReports', (SELECT count(*) FROM public.ws_reports x WHERE x.subject_company_id = sc.id AND x.status = 'open')
          + (SELECT count(*) FROM public.abuse_reports x WHERE x.subject_company_id = sc.id AND x.status = 'open')))
      ORDER BY r.created_at, r.id), '[]'::jsonb)
    FROM (SELECT * FROM public.ws_reports WHERE status = state ORDER BY CASE WHEN state = 'open' THEN created_at END, created_at DESC LIMIT 200) r
    LEFT JOIN public.ws_requests q ON q.id = r.request_id
    LEFT JOIN public.ws_listings g ON g.id = r.listing_id
    JOIN public.companies rc ON rc.id = r.reporter_company_id
    JOIN public.companies sc ON sc.id = r.subject_company_id
    WHERE NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.user_id = moderator AND m.company_id IN (r.reporter_company_id, r.subject_company_id)));
END;
$$;

CREATE FUNCTION ws_moderator_report(report uuid, why text) RETURNS ws_reports
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  r public.ws_reports%ROWTYPE;
BEGIN
  IF why IS NULL OR char_length(btrim(why)) NOT BETWEEN 3 AND 500 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason'; END IF;
  SELECT * INTO r FROM public.ws_reports WHERE id = report FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.user_id = moderator AND m.company_id IN (r.reporter_company_id, r.subject_company_id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Report not found';
  END IF;
  RETURN r;
END;
$$;

CREATE FUNCTION ws_report_decide(report uuid, decision text, reason text, block_company boolean, hide boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.ws_reports%ROWTYPE := public.ws_moderator_report(report, reason);
  blocked text;
  hidden boolean := false;
BEGIN
  IF r.status <> 'open' THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The report is already decided'; END IF;
  IF decision IS NULL OR decision NOT IN ('resolve', 'dismiss') OR decision = 'dismiss' AND (block_company OR hide) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision';
  END IF;
  IF hide AND r.listing_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'hideOffer'; END IF;
  IF hide THEN
    UPDATE public.ws_listings SET status = 'archived', hidden_at = now(), hidden_reason = btrim(reason), version = version + 1, updated_at = now()
    WHERE id = r.listing_id AND hidden_at IS NULL;
    hidden := FOUND;
  END IF;
  UPDATE public.ws_reports SET status = CASE decision WHEN 'resolve' THEN 'resolved' ELSE 'dismissed' END, decision_reason = btrim(reason),
    decided_by = nullif(current_setting('smpl.user_id', true), '')::uuid, decided_at = now(), hid_listing = hidden WHERE id = report;
  -- The block belongs to the company, not to one module; it does not point at this report, whose table is another one.
  IF block_company THEN blocked := public.rfq_apply_block(r.subject_company_id, reason, NULL); END IF;
  RETURN jsonb_build_object('id', report, 'status', CASE decision WHEN 'resolve' THEN 'resolved' ELSE 'dismissed' END, 'hidden', hidden,
    'companyBlocked', blocked, 'subjectCompanyId', r.subject_company_id);
END;
$$;

-- A moderator can be wrong. The goods go back to the seller's withdrawn list; the seller decides whether to show them again.
CREATE FUNCTION ws_report_restore(report uuid, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.ws_reports%ROWTYPE := public.ws_moderator_report(report, reason);
BEGIN
  IF NOT r.hid_listing OR r.restored_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Nothing to restore'; END IF;
  UPDATE public.ws_listings SET hidden_at = NULL, hidden_reason = NULL, version = version + 1, updated_at = now() WHERE id = r.listing_id;
  UPDATE public.ws_reports SET restored_at = now(), restore_reason = btrim(reason), restored_by = nullif(current_setting('smpl.user_id', true), '')::uuid WHERE id = report;
  RETURN jsonb_build_object('id', report, 'restored', true);
END;
$$;

-- ---------- keeping no longer than needed: the periods of the RFQ (074) ----------

CREATE FUNCTION ws_prune(dry boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  notices integer := 0;
  reports integer := 0;
BEGIN
  BEGIN
    DELETE FROM public.ws_notices WHERE created_at < now() - interval '6 months'; GET DIAGNOSTICS notices = ROW_COUNT;
    UPDATE public.ws_notices SET email_note = NULL WHERE email_note IS NOT NULL AND email_done_at < now() - interval '30 days';
    DELETE FROM public.ws_reports r WHERE r.decided_at < now() - interval '24 months' AND NOT public.legal_held('company', r.reporter_company_id)
      AND NOT public.legal_held('company', r.subject_company_id); GET DIAGNOSTICS reports = ROW_COUNT;
    IF dry THEN RAISE EXCEPTION USING ERRCODE = 'SM999', MESSAGE = 'dry run'; END IF;
  EXCEPTION WHEN SQLSTATE 'SM999' THEN NULL;
  END;
  RETURN jsonb_build_object('notices', notices, 'reports', reports);
END;
$$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ws\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION ws_all_notices(timestamptz), ws_notices_read(uuid), ws_claim_emails(integer), ws_finish_email(uuid, boolean, text),
  ws_report_file(jsonb), ws_my_reports(), ws_report_queue(text), ws_report_decide(uuid, text, text, boolean, boolean), ws_report_restore(uuid, text),
  ws_prune(boolean) TO smpl_app;
