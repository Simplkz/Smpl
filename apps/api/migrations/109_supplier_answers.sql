-- TAP-133, TAP-134, TAP-135, TAP-136 (ADR 0013): a link shows what is asked for before an account; one request for a better price per offer;
-- why an offer was not chosen; notices about a decision that waits for an answer. Prices and names of others are never given to a supplier.

-- ---------- The link (TAP-133) ----------
-- Links made before were promised to show only the number and the section: they keep to that.
ALTER TABLE request_links ADD COLUMN shows_lines boolean NOT NULL DEFAULT false;
ALTER TABLE request_links ALTER COLUMN shows_lines SET DEFAULT true;

/* What the holder of a link sees without an account. It uses nothing up and names nobody. Used, revoked, expired and made-up ones are the same: null. */
CREATE FUNCTION invite_peek(token bytea) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('publicNo', p.public_no, 'categoryCode', p.category_code, 'offersDueAt', r.offers_due_at, 'expiresAt', l.expires_at) || CASE WHEN l.shows_lines THEN
    jsonb_build_object('title', r.title, 'cityCode', p.city_code, 'neededBy', r.needed_by, 'revision', r.revision_no, 'purpose', p.purpose, 'deliveryMode', r.delivery_mode, 'paymentTerms', r.payment_terms,
      'vatRequired', r.vat_required, 'partialAllowed', r.partial_allowed, 'description', r.description,
      'items', (SELECT jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'name', i.name, 'brand', i.brand, 'model', i.model, 'specs', i.specs, 'unit', i.unit_code, 'qty', trim_scale(i.requested_qty)::text, 'analogsAllowed', i.analogs_allowed) ORDER BY i.line_no)
        FROM public.request_items i WHERE i.request_id = p.id AND i.revision_no = r.revision_no)) ELSE '{}'::jsonb END
  FROM public.request_links l JOIN public.purchase_requests p ON p.id = l.request_id JOIN public.request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision
  WHERE public.invites_enabled() AND l.token_hash = token AND l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at > statement_timestamp()
    AND p.status = 'open' AND r.offers_due_at > statement_timestamp() AND NOT public.rfq_company_blocked(p.buyer_company_id)
$$;

-- ---------- A better price (TAP-134) ----------
CREATE TABLE better_asks (
  offer_id uuid PRIMARY KEY REFERENCES offers (id) ON DELETE CASCADE,
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  offer_version integer NOT NULL,
  lines integer[] NOT NULL CHECK (cardinality(lines) BETWEEN 1 AND 100),
  asked_by uuid NOT NULL,
  asked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX better_asks_request ON better_asks (request_id);
ALTER TABLE better_asks ENABLE ROW LEVEL SECURITY;
ALTER TABLE better_asks FORCE ROW LEVEL SECURITY;
CREATE POLICY better_asks_owner ON better_asks TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON better_asks FROM PUBLIC;

ALTER TABLE rfq_notifications DROP CONSTRAINT rfq_notifications_kind_check;
ALTER TABLE rfq_notifications ADD CONSTRAINT rfq_notifications_kind_check CHECK (kind IN ('request_matched', 'request_invited', 'offer_received', 'supplier_selected', 'lines_allocated', 'request_rejected', 'report_resolved',
  'request_revised', 'contact_confirm', 'contacts_opened', 'contact_revoked', 'question_asked', 'question_answered', 'message_received', 'better_asked', 'better_answered', 'decision_asked', 'decision_approved', 'decision_returned'));

/* Tells those of a company who may do this about a request, except the person who has just done it. */
CREATE FUNCTION answer_tell(company uuid, needed text, what text, request uuid, event text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  SELECT public.rfq_notify_person(m.user_id, company, what, request, event) FROM public.service_roles m
  JOIN public.service_enrollments e ON e.company_id = m.company_id AND e.service = m.service AND e.status = 'active'
  WHERE m.company_id = company AND m.service = 'rfq' AND public.rfq_role_allows(m.role, needed) AND m.user_id IS DISTINCT FROM nullif(current_setting('smpl.user_id', true), '')::uuid
$$;

/* Once per offer: the buyer names the lines, the supplier learns that they are asked about and nothing else. */
CREATE FUNCTION better_ask(request uuid, offer uuid, wanted integer[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE;
  o public.offers%ROWTYPE;
  v public.offer_versions%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(public.rfq_buyer_company(), 'buy');
  PERFORM public.rfq_expire_requests();
  r := public.rfq_lock_request(request);
  IF r.status <> 'open' OR r.offers_due_at <= statement_timestamp() THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The request is no longer open'; END IF;
  SELECT * INTO o FROM public.offers x WHERE x.id = offer AND x.request_id = r.id AND x.status = 'active' FOR UPDATE;
  IF o.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found'; END IF;
  SELECT * INTO v FROM public.offer_versions WHERE offer_id = o.id AND version_no = o.current_version;
  IF v.request_revision < r.current_revision THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The offer answers an earlier version of the request'; END IF;
  IF EXISTS (SELECT 1 FROM public.better_asks a WHERE a.offer_id = o.id) THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Already asked'; END IF;
  IF wanted IS NULL OR cardinality(wanted) = 0 OR EXISTS (SELECT 1 FROM unnest(wanted) AS w(line) GROUP BY w.line HAVING count(*) > 1) OR EXISTS (SELECT 1 FROM unnest(wanted) AS w(line)
      WHERE NOT EXISTS (SELECT 1 FROM public.offer_items i WHERE i.offer_id = o.id AND i.version_no = v.version_no AND i.line_no = w.line AND i.unit_price_minor IS NOT NULL)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lines';
  END IF;
  INSERT INTO public.better_asks (offer_id, request_id, offer_version, lines, asked_by)
  VALUES (o.id, r.id, v.version_no, ARRAY(SELECT w.line FROM unnest(wanted) AS w(line) ORDER BY w.line), nullif(current_setting('smpl.user_id', true), '')::uuid);
  PERFORM public.answer_tell(o.supplier_company_id, 'sell', 'better_asked', r.id, 'better:' || o.id);
END;
$$;

/* For the buyer: whom it asked, what about and what came of it. */
CREATE FUNCTION better_board(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := public.rfq_buyer_company();
BEGIN
  PERFORM public.rfq_require(company, 'read');
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.id = request AND p.buyer_company_id = company) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('supplierNo', public.rfq_supplier_no(a.request_id, a.offer_id), 'lines', to_jsonb(a.lines), 'askedAt', a.asked_at, 'answered', o.current_version > a.offer_version,
      'beforeMinor', b.total_minor::text, 'nowMinor', n.total_minor::text) ORDER BY a.asked_at), '[]'::jsonb)
    FROM public.better_asks a JOIN public.offers o ON o.id = a.offer_id JOIN public.offer_versions b ON b.offer_id = a.offer_id AND b.version_no = a.offer_version
    JOIN public.offer_versions n ON n.offer_id = o.id AND n.version_no = o.current_version WHERE a.request_id = better_board.request AND o.status = 'active');
END;
$$;

CREATE FUNCTION better_was_answered() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE a record;
BEGIN
  SELECT x.request_id, p.buyer_company_id INTO a FROM public.better_asks x JOIN public.purchase_requests p ON p.id = x.request_id WHERE x.offer_id = NEW.offer_id AND NEW.version_no = x.offer_version + 1;
  IF FOUND THEN PERFORM public.answer_tell(a.buyer_company_id, 'buy', 'better_answered', a.request_id, 'better-answer:' || NEW.offer_id); END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER offer_versions_better AFTER INSERT ON offer_versions FOR EACH ROW EXECUTE FUNCTION better_was_answered();

-- ---------- Why it was not chosen (TAP-135) ----------
/* Prices that were chosen, line by line: a whole offer, lines given out, or lines talked about where the buyer said that it bought. */
CREATE FUNCTION chosen_lines(request uuid) RETURNS TABLE (line_no integer, offer_id uuid, price bigint, vat boolean, analog boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT i.line_no, i.offer_id, i.unit_price_minor, v.vat_included, i.is_analog
  FROM (SELECT s.offer_id, s.offer_version, NULL::integer[] AS lines FROM public.request_selections s WHERE s.request_id = chosen_lines.request
    UNION ALL SELECT a.offer_id, a.offer_version, ARRAY[a.line_no] FROM public.request_allocations a WHERE a.request_id = chosen_lines.request AND a.cancelled_at IS NULL
    UNION ALL SELECT d.offer_id, o.current_version, d.lines FROM public.disclosures d JOIN public.offers o ON o.id = d.offer_id
      WHERE d.request_id = chosen_lines.request AND d.opened_at IS NOT NULL AND d.self_reported = 'purchased') c
  JOIN public.offer_versions v ON v.offer_id = c.offer_id AND v.version_no = c.offer_version
  JOIN public.offer_items i ON i.offer_id = v.offer_id AND i.version_no = v.version_no AND i.unit_price_minor IS NOT NULL AND (c.lines IS NULL OR i.line_no = ANY (c.lines))
$$;

/* For the supplier: what the buyer asks about, and after a choice why line by line. In words only: neither the price nor the name of whoever was chosen. */
CREATE FUNCTION offer_feedback(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  r public.purchase_requests%ROWTYPE;
  o public.offers%ROWTYPE;
  v public.offer_versions%ROWTYPE;
  why jsonb;
BEGIN
  PERFORM public.rfq_require(supplier, 'read');
  SELECT x.* INTO o FROM public.offers x WHERE x.request_id = offer_feedback.request AND x.supplier_company_id = supplier;
  IF o.id IS NULL THEN RETURN jsonb_build_object('better', NULL, 'why', NULL); END IF;
  SELECT * INTO r FROM public.purchase_requests WHERE id = o.request_id;
  SELECT * INTO v FROM public.offer_versions WHERE offer_id = o.id AND version_no = o.current_version;
  IF r.status = 'closed' AND o.status = 'active' AND (r.close_reason = 'supplier_selected' OR EXISTS (SELECT 1 FROM public.disclosures d WHERE d.request_id = r.id AND d.opened_at IS NOT NULL AND d.self_reported = 'purchased')) THEN
    IF v.request_revision < r.current_revision THEN why := jsonb_build_object('outdated', true, 'lines', '[]'::jsonb);
    ELSE
      SELECT jsonb_build_object('outdated', false, 'lines', coalesce(jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'name', i.name, 'state', CASE
          WHEN c.mine THEN 'chosen' WHEN mine.unit_price_minor IS NULL THEN 'not_named'
          WHEN mine.offered_qty < i.requested_qty OR c.vat IS DISTINCT FROM v.vat_included OR c.analog IS DISTINCT FROM mine.is_analog OR mine.unit_price_minor <= c.price THEN 'terms'
          WHEN mine.unit_price_minor * 10 <= c.price * 11 THEN 'little' ELSE 'more' END) ORDER BY i.line_no), '[]'::jsonb)) INTO why
      FROM public.request_items i JOIN public.offer_items mine ON mine.offer_id = o.id AND mine.version_no = v.version_no AND mine.line_no = i.line_no
      CROSS JOIN LATERAL (SELECT bool_or(x.offer_id = o.id) AS mine, min(x.price) AS price, (array_agg(x.vat ORDER BY x.price))[1] AS vat, (array_agg(x.analog ORDER BY x.price))[1] AS analog, count(*) AS n
        FROM public.chosen_lines(r.id) x WHERE x.line_no = i.line_no) c
      WHERE i.request_id = r.id AND i.revision_no = r.current_revision AND c.n > 0;
      -- Everything was given to this supplier, or nobody was chosen on these pages: nothing to explain.
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(why->'lines') l WHERE l.value->>'state' <> 'chosen') THEN why := NULL; END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('why', why, 'better', (SELECT jsonb_build_object('askedAt', a.asked_at, 'answered', o.current_version > a.offer_version,
      'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'name', i.name) ORDER BY i.line_no), '[]'::jsonb) FROM public.request_items i
        WHERE i.request_id = r.id AND i.revision_no = (SELECT x.request_revision FROM public.offer_versions x WHERE x.offer_id = o.id AND x.version_no = a.offer_version) AND i.line_no = ANY (a.lines)))
    FROM public.better_asks a WHERE a.offer_id = o.id AND r.status = 'open' AND r.offers_due_at > statement_timestamp()));
END;
$$;

-- ---------- A decision waits (TAP-136) ----------
CREATE FUNCTION decision_told() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN PERFORM public.answer_tell(NEW.company_id, 'members', 'decision_asked', NEW.request_id, 'decision:' || NEW.id);
  ELSIF NEW.created_by IS DISTINCT FROM NEW.decided_by AND EXISTS (SELECT 1 FROM public.service_roles r WHERE r.company_id = NEW.company_id AND r.user_id = NEW.created_by AND r.service = 'rfq' AND public.rfq_role_allows(r.role, 'read')) THEN
    PERFORM public.rfq_notify_person(NEW.created_by, NEW.company_id, 'decision_' || NEW.status, NEW.request_id, 'decision-' || NEW.status || ':' || NEW.id);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER purchase_decisions_asked AFTER INSERT ON purchase_decisions FOR EACH ROW EXECUTE FUNCTION decision_told();
CREATE TRIGGER purchase_decisions_answered AFTER UPDATE OF status ON purchase_decisions FOR EACH ROW WHEN (NEW.status <> 'review') EXECUTE FUNCTION decision_told();

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['invite_peek(bytea)', 'better_ask(uuid, uuid, integer[])', 'better_board(uuid)', 'offer_feedback(uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO smpl_app';
  END LOOP;
  FOREACH f IN ARRAY ARRAY['answer_tell(uuid, text, text, uuid, text)', 'better_was_answered()', 'chosen_lines(uuid)', 'decision_told()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
  END LOOP;
END;
$$;
