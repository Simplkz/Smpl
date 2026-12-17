-- C7 / TAP-027: admin and trust (P0-core). All moderator actions need a moderator with an active second factor and
-- are written to moderator_audit, which the auditor reads (038).
-- Reports: a company reports an offer on its own request (about the supplier) or a request it can see or answered
-- (about the buyer). The reporter never names a company itself, so reports reveal nothing. At most 10 per company a day.
-- Moderators decide reports with a reason, may block the reported company and hide a reported offer.
-- Blocking: a blocked company cannot act as buyer or supplier, its requests leave the feed, its active offers are
-- hidden, and its offers cannot be selected. Unblocking needs a reason too. History is kept.
-- Offers: a moderator reads an offer only for an open report about that offer, with a reason; every read is logged in
-- offer_access_log. Hidden offers leave the buyer's views and cannot come back by a new version.
-- Liquidity: aggregate counters for moderators, no company names.
-- Errors: SM140 field, SM142 not found, SM144 moderator required, SM147 not allowed now, SM149 the company is blocked.

-- Offers can be hidden by a moderator.
ALTER TABLE offers DROP CONSTRAINT offers_status_check;
ALTER TABLE offers ADD CONSTRAINT offers_status_check CHECK (status IN ('active', 'withdrawn', 'hidden'));
ALTER TABLE offers ADD COLUMN hidden_at timestamptz, ADD COLUMN hidden_reason text CHECK (char_length(hidden_reason) BETWEEN 3 AND 500),
  ADD CONSTRAINT offers_hidden_fields CHECK ((status = 'hidden') = (hidden_at IS NOT NULL AND hidden_reason IS NOT NULL));

CREATE FUNCTION guard_hidden_offer() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The offer was hidden by a moderator';
END;
$$;
CREATE TRIGGER offers_stay_hidden BEFORE UPDATE ON offers
  FOR EACH ROW WHEN (OLD.status = 'hidden' AND NEW.status <> 'hidden') EXECUTE FUNCTION guard_hidden_offer();

CREATE TABLE company_blocks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies (id),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  report_id uuid,
  blocked_by uuid NOT NULL REFERENCES users (id),
  blocked_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz,
  lifted_by uuid REFERENCES users (id),
  lift_reason text CHECK (char_length(lift_reason) BETWEEN 3 AND 500),
  CHECK ((lifted_at IS NULL) = (lifted_by IS NULL) AND (lifted_at IS NULL) = (lift_reason IS NULL))
);
CREATE UNIQUE INDEX company_blocks_active ON company_blocks (company_id) WHERE lifted_at IS NULL;

CREATE TABLE abuse_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_company_id uuid NOT NULL REFERENCES companies (id),
  reporter_user_id uuid NOT NULL REFERENCES users (id),
  subject_company_id uuid NOT NULL REFERENCES companies (id),
  request_id uuid NOT NULL REFERENCES purchase_requests (id),
  offer_id uuid REFERENCES offers (id),
  category text NOT NULL CHECK (category IN ('spam', 'fraud', 'contacts', 'inappropriate', 'fake', 'other')),
  details text NOT NULL CHECK (char_length(details) BETWEEN 10 AND 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  decision_reason text CHECK (char_length(decision_reason) BETWEEN 3 AND 500),
  decided_by uuid REFERENCES users (id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'open') = (decided_at IS NULL) AND (decided_at IS NULL) = (decision_reason IS NULL)),
  CHECK (reporter_company_id <> subject_company_id)
);
CREATE INDEX abuse_reports_queue ON abuse_reports (status, created_at);
CREATE INDEX abuse_reports_reporter ON abuse_reports (reporter_company_id, created_at DESC);
CREATE UNIQUE INDEX abuse_reports_one_open ON abuse_reports (reporter_company_id, request_id, coalesce(offer_id, request_id))
  WHERE status = 'open';
ALTER TABLE company_blocks ADD FOREIGN KEY (report_id) REFERENCES abuse_reports (id);

CREATE TABLE offer_access_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  offer_id uuid NOT NULL REFERENCES offers (id),
  report_id uuid NOT NULL REFERENCES abuse_reports (id),
  moderator_user_id uuid NOT NULL REFERENCES users (id),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 500),
  accessed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER offer_access_log_append_only BEFORE UPDATE OR DELETE ON offer_access_log
  FOR EACH ROW EXECUTE FUNCTION guard_offer_history();

ALTER TABLE company_blocks ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE abuse_reports ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE offer_access_log ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON company_blocks, abuse_reports, offer_access_log FROM PUBLIC, smpl_app;
CREATE POLICY block_owner ON company_blocks TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY report_owner ON abuse_reports TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY access_owner ON offer_access_log TO CURRENT_USER USING (true) WITH CHECK (true);

CREATE FUNCTION rfq_company_blocked(company uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.company_blocks WHERE company_id = company AND lifted_at IS NULL);
$$;
REVOKE ALL ON FUNCTION rfq_company_blocked(uuid) FROM PUBLIC;

-- Blocked companies cannot act: the two entry checks of every buyer and supplier action.
CREATE OR REPLACE FUNCTION rfq_buyer_company() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = company AND is_buyer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM143', MESSAGE = 'The company is not a buyer';
  END IF;
  IF public.rfq_company_blocked(company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked';
  END IF;
  RETURN company;
END;
$$;

CREATE OR REPLACE FUNCTION rfq_supplier_company() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = company AND is_supplier) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM145', MESSAGE = 'The company is not a supplier';
  END IF;
  IF public.rfq_company_blocked(company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked';
  END IF;
  RETURN company;
END;
$$;

-- Requests of a blocked buyer leave the feed, the invitations and the offers; blocked suppliers are not matched.
CREATE OR REPLACE FUNCTION rfq_request_matches(supplier uuid, request public.purchase_requests) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT public.rfq_company_blocked(request.buyer_company_id) AND NOT public.rfq_company_blocked(supplier)
    AND EXISTS (
      SELECT 1 FROM public.supplier_categories s JOIN public.rfq_categories c ON c.code = request.category_code
      WHERE s.company_id = supplier AND s.category_code IN (c.code, c.parent_code))
    AND EXISTS (
      SELECT 1 FROM public.companies sc LEFT JOIN public.supplier_profiles p ON p.company_id = sc.id
      WHERE sc.id = supplier AND (sc.city_code = request.city_code OR p.service_area = 'region'));
$$;

CREATE OR REPLACE FUNCTION rfq_supplier_can_see(supplier uuid, request public.purchase_requests) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT request.buyer_company_id <> supplier AND NOT public.rfq_company_blocked(request.buyer_company_id) AND (
    EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = request.id AND i.supplier_company_id = supplier)
    OR (request.visibility = 'feed' AND public.rfq_request_matches(supplier, request)));
$$;

CREATE OR REPLACE FUNCTION rfq_supplier_feed(scope text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  result jsonb;
BEGIN
  IF scope IS NULL OR scope NOT IN ('matching', 'invited') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'scope';
  END IF;
  PERFORM public.rfq_expire_requests();
  SELECT coalesce(jsonb_agg(public.rfq_supplier_projection(p, supplier, false) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
  INTO result
  FROM (
    SELECT * FROM public.purchase_requests p
    WHERE p.status = 'open' AND p.buyer_company_id <> supplier AND NOT public.rfq_company_blocked(p.buyer_company_id)
      AND CASE WHEN scope = 'invited'
            THEN EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = p.id AND i.supplier_company_id = supplier)
            ELSE p.visibility = 'feed' AND public.rfq_request_matches(supplier, p) END
    ORDER BY p.published_at DESC, p.id
    LIMIT 200
  ) AS p;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION rfq_supplier_request(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  found_request public.purchase_requests%ROWTYPE;
  invited boolean;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND status = 'open' AND buyer_company_id <> supplier;
  IF NOT FOUND OR NOT public.rfq_supplier_can_see(supplier, found_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  invited := EXISTS (SELECT 1 FROM public.request_invitations WHERE request_id = request AND supplier_company_id = supplier);
  IF invited THEN
    UPDATE public.request_invitations SET viewed_at = statement_timestamp()
    WHERE request_id = request AND supplier_company_id = supplier AND viewed_at IS NULL;
  END IF;
  RETURN public.rfq_supplier_projection(found_request, supplier, true);
END;
$$;

-- Only an active offer of a company that is not blocked can be selected.
CREATE FUNCTION guard_selection_offer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.offers WHERE id = NEW.offer_id AND status = 'active') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
  END IF;
  IF public.rfq_company_blocked(NEW.supplier_company_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The supplier is blocked';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_selections_offer_check BEFORE INSERT ON request_selections
  FOR EACH ROW EXECUTE FUNCTION guard_selection_offer();

-- The supplier sees why its offer was hidden.
CREATE OR REPLACE FUNCTION rfq_offer_json(offer public.offers, with_items boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', offer.id, 'requestId', offer.request_id,
    'status', CASE WHEN offer.status = 'active' AND offer.valid_until <= statement_timestamp() THEN 'expired' ELSE offer.status END,
    'outcome', CASE WHEN s.offer_id = offer.id THEN 'selected' WHEN s.offer_id IS NOT NULL THEN 'other_selected'
                    WHEN p.status IN ('closed', 'cancelled') THEN 'request_closed' END,
    'moderationReason', offer.hidden_reason,
    'version', v.version_no, 'requestRevision', v.request_revision, 'outdated', v.request_revision < p.current_revision,
    'deliveryMode', v.delivery_mode, 'deliveryCostMinor', v.delivery_cost_minor::text, 'leadDays', v.lead_days,
    'vatIncluded', v.vat_included, 'validUntil', v.valid_until, 'comment', v.comment,
    'itemsTotalMinor', v.items_total_minor::text, 'totalMinor', v.total_minor::text, 'currency', 'KZT',
    'submittedAt', v.created_at, 'firstSubmittedAt', offer.created_at, 'withdrawnAt', offer.withdrawn_at
  ) || CASE WHEN with_items THEN jsonb_build_object('items', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', x.line_no, 'availability', x.availability,
        'unitPriceMinor', x.unit_price_minor::text,
        'qty', trim(trailing '.' FROM trim(trailing '0' FROM x.offered_qty::text)),
        'lineTotalMinor', x.line_total_minor::text, 'analog', x.is_analog, 'analogNote', x.analog_note) ORDER BY x.line_no), '[]'::jsonb)
    FROM public.offer_items x WHERE x.offer_id = offer.id AND x.version_no = v.version_no)) ELSE '{}'::jsonb END
  FROM public.offer_versions v JOIN public.purchase_requests p ON p.id = offer.request_id
  LEFT JOIN public.request_selections s ON s.request_id = offer.request_id
  WHERE v.offer_id = offer.id AND v.version_no = offer.current_version;
$$;

-- A company files a report: {offerId} about an offer on its own request, or {requestId} about a request it can see
-- or answered; plus category and details. Returns {id, status, created: true|false}.
CREATE FUNCTION rfq_file_report(form jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  report public.abuse_reports%ROWTYPE;
  found_offer public.offers%ROWTYPE;
  found_request public.purchase_requests%ROWTYPE;
  existing uuid;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  IF form IS NULL OR jsonb_typeof(form) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  report.category := public.rfq_form_choice(form, 'category', ARRAY['spam', 'fraud', 'contacts', 'inappropriate', 'fake', 'other'], NULL);
  IF report.category IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'category';
  END IF;
  IF jsonb_typeof(form->'details') IS DISTINCT FROM 'string' OR char_length(btrim(form->>'details')) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'details';
  END IF;
  report.details := btrim(form->>'details');
  IF (form ? 'offerId') = (form ? 'requestId') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'target';
  END IF;
  IF form ? 'offerId' THEN
    IF jsonb_typeof(form->'offerId') <> 'string' OR pg_input_is_valid(form->>'offerId', 'uuid') IS NOT TRUE THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'offerId';
    END IF;
    -- Only the buyer of the request sees the offer.
    SELECT o.* INTO found_offer FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
    WHERE o.id = (form->>'offerId')::uuid AND p.buyer_company_id = company AND o.status <> 'withdrawn';
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
    END IF;
    report.offer_id := found_offer.id;
    report.request_id := found_offer.request_id;
    report.subject_company_id := found_offer.supplier_company_id;
  ELSE
    IF jsonb_typeof(form->'requestId') <> 'string' OR pg_input_is_valid(form->>'requestId', 'uuid') IS NOT TRUE THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'requestId';
    END IF;
    SELECT * INTO found_request FROM public.purchase_requests WHERE id = (form->>'requestId')::uuid;
    -- A supplier that can see the open request now, or that answered it.
    IF NOT FOUND OR found_request.buyer_company_id = company OR NOT (
         (found_request.status = 'open' AND public.rfq_supplier_can_see(company, found_request))
         OR EXISTS (SELECT 1 FROM public.offers WHERE request_id = found_request.id AND supplier_company_id = company)) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
    END IF;
    report.request_id := found_request.id;
    report.subject_company_id := found_request.buyer_company_id;
  END IF;
  SELECT id INTO existing FROM public.abuse_reports
  WHERE reporter_company_id = company AND request_id = report.request_id
    AND coalesce(offer_id, request_id) = coalesce(report.offer_id, report.request_id) AND status = 'open';
  IF FOUND THEN
    RETURN jsonb_build_object('id', existing, 'status', 'open', 'created', false);
  END IF;
  IF (SELECT count(*) FROM public.abuse_reports WHERE reporter_company_id = company
      AND created_at > statement_timestamp() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Too many reports today';
  END IF;
  INSERT INTO public.abuse_reports (reporter_company_id, reporter_user_id, subject_company_id, request_id, offer_id, category, details)
  VALUES (company, actor, report.subject_company_id, report.request_id, report.offer_id, report.category, report.details)
  RETURNING * INTO report;
  RETURN jsonb_build_object('id', report.id, 'status', report.status, 'created', true);
END;
$$;
REVOKE ALL ON FUNCTION rfq_file_report(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_file_report(jsonb) TO smpl_app;

-- The reports of a company, as its members see them: status only, never the moderator's notes or the subject.
CREATE FUNCTION rfq_company_reports() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'requestId', r.request_id, 'publicNo', p.public_no,
      'offerId', r.offer_id, 'category', r.category, 'status', r.status, 'createdAt', r.created_at, 'decidedAt', r.decided_at)
      ORDER BY r.created_at DESC), '[]'::jsonb)
    FROM (SELECT * FROM public.abuse_reports WHERE reporter_company_id = company ORDER BY created_at DESC LIMIT 200) AS r
    JOIN public.purchase_requests p ON p.id = r.request_id);
END;
$$;
REVOKE ALL ON FUNCTION rfq_company_reports() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_company_reports() TO smpl_app;

-- Moderator: the report queue. Shows who reported whom and about what, never the offer content.
-- Reports that involve the moderator's own companies are left out.
CREATE FUNCTION rfq_report_queue(state text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
BEGIN
  IF state IS NULL OR state NOT IN ('open', 'resolved', 'dismissed') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'status';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'category', r.category, 'details', r.details, 'status', r.status, 'createdAt', r.created_at,
      'decisionReason', r.decision_reason, 'decidedAt', r.decided_at,
      'target', CASE WHEN r.offer_id IS NULL THEN 'request' ELSE 'offer' END, 'requestId', r.request_id,
      'publicNo', p.public_no, 'requestTitle', p.title, 'offerId', r.offer_id,
      'reporter', jsonb_build_object('companyId', rc.id, 'legalName', rc.legal_name),
      'subject', jsonb_build_object('companyId', sc.id, 'legalName', sc.legal_name,
        'verified', sc.verification_status = 'approved', 'blocked', public.rfq_company_blocked(sc.id),
        'openReports', (SELECT count(*) FROM public.abuse_reports x WHERE x.subject_company_id = sc.id AND x.status = 'open')))
      ORDER BY r.created_at, r.id), '[]'::jsonb)
    FROM (SELECT * FROM public.abuse_reports WHERE status = state
          ORDER BY CASE WHEN state = 'open' THEN created_at END, created_at DESC LIMIT 200) AS r
    JOIN public.purchase_requests p ON p.id = r.request_id
    JOIN public.companies rc ON rc.id = r.reporter_company_id
    JOIN public.companies sc ON sc.id = r.subject_company_id
    WHERE NOT EXISTS (SELECT 1 FROM public.company_members m
                      WHERE m.user_id = moderator AND m.company_id IN (r.reporter_company_id, r.subject_company_id)));
END;
$$;
REVOKE ALL ON FUNCTION rfq_report_queue(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_report_queue(text) TO smpl_app;

-- An open report the moderator may work on (not one of the moderator's own companies), locked.
CREATE FUNCTION rfq_moderator_report(report uuid) RETURNS public.abuse_reports
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  found_report public.abuse_reports%ROWTYPE;
BEGIN
  SELECT * INTO found_report FROM public.abuse_reports WHERE id = report FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.user_id = moderator
                          AND m.company_id IN (found_report.reporter_company_id, found_report.subject_company_id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Report not found';
  END IF;
  IF found_report.status <> 'open' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The report is already decided';
  END IF;
  RETURN found_report;
END;
$$;
REVOKE ALL ON FUNCTION rfq_moderator_report(uuid) FROM PUBLIC;

-- Blocks a company (if it is not blocked yet) and hides its active offers on requests still in progress.
CREATE FUNCTION rfq_apply_block(company uuid, reason text, report uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
BEGIN
  IF reason IS NULL OR char_length(btrim(reason)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = company)
     OR EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company AND user_id = moderator) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  IF public.rfq_company_blocked(company) THEN
    RETURN 'already';
  END IF;
  INSERT INTO public.company_blocks (company_id, reason, report_id, blocked_by) VALUES (company, btrim(reason), report, moderator);
  UPDATE public.offers o SET status = 'hidden', hidden_at = statement_timestamp(), hidden_reason = 'company_blocked',
    updated_at = statement_timestamp()
  FROM public.purchase_requests p
  WHERE p.id = o.request_id AND o.supplier_company_id = company AND o.status = 'active' AND p.status IN ('open', 'expired');
  RETURN 'blocked';
END;
$$;
REVOKE ALL ON FUNCTION rfq_apply_block(uuid, text, uuid) FROM PUBLIC;

-- Moderator: decides a report: resolve or dismiss, with a reason; on resolve may block the subject company and,
-- for a report about an offer, hide that offer. Returns what was done.
CREATE FUNCTION rfq_decide_report(report uuid, decision text, reason text, block_company boolean, hide_offer boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  found_report public.abuse_reports%ROWTYPE := public.rfq_moderator_report(report);
  blocked text;
  hidden boolean := false;
BEGIN
  IF decision IS NULL OR decision NOT IN ('resolve', 'dismiss') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision';
  END IF;
  IF reason IS NULL OR char_length(btrim(reason)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  IF decision = 'dismiss' AND (block_company OR hide_offer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision';
  END IF;
  IF hide_offer AND found_report.offer_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'hideOffer';
  END IF;
  UPDATE public.abuse_reports SET status = CASE WHEN decision = 'resolve' THEN 'resolved' ELSE 'dismissed' END,
    decision_reason = btrim(reason), decided_by = moderator, decided_at = statement_timestamp()
  WHERE id = report;
  IF hide_offer THEN
    UPDATE public.offers SET status = 'hidden', hidden_at = statement_timestamp(), hidden_reason = btrim(reason),
      updated_at = statement_timestamp()
    WHERE id = found_report.offer_id AND status = 'active';
    hidden := FOUND;
  END IF;
  IF block_company THEN
    blocked := public.rfq_apply_block(found_report.subject_company_id, reason, report);
  END IF;
  RETURN jsonb_build_object('id', report, 'status', CASE WHEN decision = 'resolve' THEN 'resolved' ELSE 'dismissed' END,
    'offerHidden', hidden, 'companyBlocked', blocked, 'subjectCompanyId', found_report.subject_company_id);
END;
$$;
REVOKE ALL ON FUNCTION rfq_decide_report(uuid, text, text, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_decide_report(uuid, text, text, boolean, boolean) TO smpl_app;

-- Moderator: blocks or unblocks a company directly, with a reason.
CREATE FUNCTION rfq_block_company(company uuid, reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN public.rfq_apply_block(company, reason, NULL);
END;
$$;
REVOKE ALL ON FUNCTION rfq_block_company(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_block_company(uuid, text) TO smpl_app;

CREATE FUNCTION rfq_unblock_company(company uuid, lift_text text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
BEGIN
  IF lift_text IS NULL OR char_length(btrim(lift_text)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company AND user_id = moderator) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  UPDATE public.company_blocks SET lifted_at = statement_timestamp(), lifted_by = moderator, lift_reason = btrim(lift_text)
  WHERE company_id = company AND lifted_at IS NULL;
  RETURN CASE WHEN FOUND THEN 'unblocked' ELSE 'already' END;
END;
$$;
REVOKE ALL ON FUNCTION rfq_unblock_company(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_unblock_company(uuid, text) TO smpl_app;

-- Moderator: reads an offer only for an open report about that offer, with a reason; logged every time.
CREATE FUNCTION rfq_moderator_offer(offer uuid, report uuid, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  found_report public.abuse_reports%ROWTYPE := public.rfq_moderator_report(report);
  found_offer public.offers%ROWTYPE;
BEGIN
  IF found_report.offer_id IS DISTINCT FROM offer THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
  END IF;
  IF reason IS NULL OR char_length(btrim(reason)) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  SELECT * INTO found_offer FROM public.offers WHERE id = offer;
  INSERT INTO public.offer_access_log (offer_id, report_id, moderator_user_id, reason) VALUES (offer, report, moderator, btrim(reason));
  RETURN public.rfq_offer_json(found_offer, true);
END;
$$;
REVOKE ALL ON FUNCTION rfq_moderator_offer(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_moderator_offer(uuid, uuid, text) TO smpl_app;

-- Moderator: liquidity counters, aggregates only.
CREATE FUNCTION rfq_liquidity_metrics() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.rfq_require_moderator();
  PERFORM public.rfq_expire_requests();
  RETURN (
    WITH published AS (
      SELECT p.id, p.category_code, p.published_at, p.status,
        (SELECT count(*) FROM public.offers o WHERE o.request_id = p.id AND o.status <> 'hidden') AS offers,
        (SELECT min(o.created_at) FROM public.offers o WHERE o.request_id = p.id AND o.status <> 'hidden') AS first_offer_at
      FROM public.purchase_requests p WHERE p.published_at IS NOT NULL
    ), recent AS (SELECT * FROM published WHERE published_at > statement_timestamp() - interval '30 days')
    SELECT jsonb_build_object(
      'generatedAt', statement_timestamp(),
      'requests', jsonb_build_object(
        'published', (SELECT count(*) FROM published),
        'last7Days', (SELECT count(*) FROM published WHERE published_at > statement_timestamp() - interval '7 days'),
        'last30Days', (SELECT count(*) FROM recent),
        'open', (SELECT count(*) FROM published WHERE status = 'open'),
        'pendingModeration', (SELECT count(*) FROM public.purchase_requests WHERE status = 'pending_moderation')),
      'offers', jsonb_build_object(
        'requestsWithOffer', (SELECT count(*) FROM published WHERE offers > 0),
        'requestsWith3Offers', (SELECT count(*) FROM published WHERE offers >= 3),
        'shareWithOffer', (SELECT round(avg((offers > 0)::int), 3) FROM published),
        'averagePerRequest', (SELECT round(avg(offers), 2) FROM published),
        'medianHoursToFirstOffer', (SELECT round((percentile_cont(0.5) WITHIN GROUP (
            ORDER BY extract(epoch FROM first_offer_at - published_at) / 3600))::numeric, 1)
          FROM published WHERE first_offer_at IS NOT NULL)),
      'outcomes', jsonb_build_object(
        'selected', (SELECT count(*) FROM public.request_selections),
        'purchased', (SELECT count(*) FROM public.request_selections WHERE purchase_outcome = 'purchased'),
        'notPurchased', (SELECT count(*) FROM public.request_selections WHERE purchase_outcome = 'not_purchased'),
        'closedWithoutSelection', (SELECT count(*) FROM published WHERE status = 'closed'
          AND NOT EXISTS (SELECT 1 FROM public.request_selections s WHERE s.request_id = published.id))),
      'companies', jsonb_build_object(
        'buyers', (SELECT count(*) FROM public.companies WHERE is_buyer),
        'suppliers', (SELECT count(*) FROM public.companies WHERE is_supplier),
        'suppliersActive30Days', (SELECT count(DISTINCT o.supplier_company_id) FROM public.offers o
          JOIN public.offer_versions v ON v.offer_id = o.id WHERE v.created_at > statement_timestamp() - interval '30 days'),
        'blocked', (SELECT count(*) FROM public.company_blocks WHERE lifted_at IS NULL)),
      'reports', jsonb_build_object('open', (SELECT count(*) FROM public.abuse_reports WHERE status = 'open')),
      'categories30Days', (SELECT coalesce(jsonb_agg(c ORDER BY c->>'requests' DESC, c->>'code'), '[]'::jsonb) FROM (
          SELECT jsonb_build_object('code', category_code, 'requests', count(*), 'withOffer', count(*) FILTER (WHERE offers > 0)) AS c
          FROM recent GROUP BY category_code ORDER BY count(*) DESC, category_code LIMIT 10) AS top)
    ));
END;
$$;
REVOKE ALL ON FUNCTION rfq_liquidity_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_liquidity_metrics() TO smpl_app;

ALTER TABLE moderator_audit DROP CONSTRAINT moderator_audit_action_check;
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK (
  (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'auditor_grant', 'auditor_revoke', 'mfa_invite'))
  OR (actor_user_id IS NOT NULL AND action IN (
    'mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed', 'mfa_recovery_started', 'mfa_recovery_completed',
    'mfa_verify', 'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment',
    'review_queue', 'review_decision', 'question_queue', 'question_decision', 'claim_queue', 'claim_decision',
    'request_queue', 'request_approve', 'request_reject', 'request_open_list', 'request_candidates', 'request_invite',
    'report_queue', 'report_decision', 'company_block', 'company_unblock', 'offer_view', 'metrics_view'
  ))
);
