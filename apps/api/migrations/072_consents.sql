-- TAP-050: consents with the version of the text, their withdrawal, and the texts themselves.
-- Off until the operator registers a text approved by the lawyer (npm run consents, the migration role): without a
-- current edition of a kind nothing is asked and everything works as before. No legal text lives in this repository.
-- Kinds: rules, privacy (documents a person accepts), signup (consent to processing personal data), buyer_contact and
-- supplier_contact (passing the company contact to the other side, once per request and offer).
-- An edition is always complete: Russian, Kazakh and English under one version. Texts never change; a new text is a
-- new version. A consent keeps its version, language and time; only its withdrawal can be added.
-- Errors: SM140 field consents or consentVersion (reason missing or outdated), SM142 not found, SM147 not now.

CREATE TABLE consent_editions (
  kind text NOT NULL CHECK (kind IN ('rules', 'privacy', 'signup', 'buyer_contact', 'supplier_contact')),
  version text NOT NULL CHECK (version ~ '^[a-z0-9][a-z0-9.-]{0,39}$'),
  registered_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz CHECK (retired_at >= registered_at),
  PRIMARY KEY (kind, version)
);
CREATE UNIQUE INDEX consent_editions_current ON consent_editions (kind) WHERE retired_at IS NULL;

CREATE TABLE consent_texts (
  kind text NOT NULL,
  version text NOT NULL,
  lang text NOT NULL CHECK (lang IN ('ru', 'kk', 'en')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 200),
  -- The words next to the checkbox: also from the approved text, never written by the interface.
  label text NOT NULL CHECK (char_length(label) BETWEEN 3 AND 500),
  body text NOT NULL CHECK (char_length(body) BETWEEN 20 AND 200000),
  body_sha256 bytea NOT NULL CHECK (octet_length(body_sha256) = 32),
  PRIMARY KEY (kind, version, lang),
  FOREIGN KEY (kind, version) REFERENCES consent_editions (kind, version)
);

CREATE TABLE user_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id),
  kind text NOT NULL,
  version text NOT NULL,
  lang text NOT NULL,
  company_id uuid REFERENCES companies (id),
  request_id uuid REFERENCES purchase_requests (id),
  offer_id uuid REFERENCES offers (id),
  given_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  withdrawn_at timestamptz CHECK (withdrawn_at >= given_at),
  withdrawn_by uuid REFERENCES users (id),
  FOREIGN KEY (kind, version, lang) REFERENCES consent_texts (kind, version, lang),
  CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL)),
  CHECK ((kind IN ('buyer_contact', 'supplier_contact')) = (company_id IS NOT NULL AND request_id IS NOT NULL)),
  CHECK ((company_id IS NULL) = (request_id IS NULL)),
  CHECK ((kind = 'buyer_contact') = (offer_id IS NOT NULL))
);
-- Repeating the same consent (a retried click) adds nothing.
CREATE UNIQUE INDEX user_consents_active ON user_consents (user_id, kind, version, company_id, request_id, offer_id)
  NULLS NOT DISTINCT WHERE withdrawn_at IS NULL;
CREATE INDEX user_consents_request ON user_consents (request_id, company_id) WHERE request_id IS NOT NULL;
CREATE INDEX user_consents_company ON user_consents (company_id) WHERE company_id IS NOT NULL;

CREATE FUNCTION guard_consent_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  open_fields text[] := CASE TG_TABLE_NAME WHEN 'consent_editions' THEN ARRAY['retired_at']
    WHEN 'user_consents' THEN ARRAY['withdrawn_at', 'withdrawn_by'] ELSE '{}'::text[] END;
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - open_fields) <> (to_jsonb(OLD) - open_fields)
     OR to_jsonb(OLD)->>open_fields[1] IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Consent records cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_consent_history() FROM PUBLIC;
CREATE TRIGGER consent_editions_final BEFORE UPDATE OR DELETE ON consent_editions FOR EACH ROW EXECUTE FUNCTION guard_consent_history();
CREATE TRIGGER consent_texts_final BEFORE UPDATE OR DELETE ON consent_texts FOR EACH ROW EXECUTE FUNCTION guard_consent_history();
CREATE TRIGGER user_consents_final BEFORE UPDATE OR DELETE ON user_consents FOR EACH ROW EXECUTE FUNCTION guard_consent_history();

ALTER TABLE consent_editions ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE consent_texts ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE user_consents ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON consent_editions, consent_texts, user_consents FROM PUBLIC, smpl_app;
CREATE POLICY consent_owner ON consent_editions TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY consent_owner ON consent_texts TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY consent_owner ON user_consents TO CURRENT_USER USING (true) WITH CHECK (true);

-- ---------- texts, for everyone ----------
CREATE FUNCTION consent_current(text_lang text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', e.kind, 'version', e.version, 'lang', t.lang, 'title', t.title,
      'label', t.label, 'registeredAt', e.registered_at)
    ORDER BY array_position(ARRAY['rules', 'privacy', 'signup', 'buyer_contact', 'supplier_contact'], e.kind)), '[]'::jsonb)
  FROM public.consent_editions e JOIN public.consent_texts t ON t.kind = e.kind AND t.version = e.version AND t.lang = text_lang
  WHERE e.retired_at IS NULL;
$$;
REVOKE ALL ON FUNCTION consent_current(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consent_current(text) TO smpl_app;

-- One text in full: the current version, or the version somebody agreed to earlier.
CREATE FUNCTION consent_text(text_kind text, text_version text, text_lang text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('kind', e.kind, 'version', e.version, 'lang', t.lang, 'title', t.title, 'body', t.body,
    'registeredAt', e.registered_at, 'current', e.retired_at IS NULL)
  FROM public.consent_editions e JOIN public.consent_texts t ON t.kind = e.kind AND t.version = e.version AND t.lang = text_lang
  WHERE e.kind = text_kind AND CASE WHEN text_version IS NULL THEN e.retired_at IS NULL ELSE e.version = text_version END;
$$;
REVOKE ALL ON FUNCTION consent_text(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consent_text(text, text, text) TO smpl_app;

-- ---------- sign-up ----------
-- The account appears only when the emailed link is opened, so what the person agreed to waits with the verification.
ALTER TABLE email_verifications ADD COLUMN consents jsonb;

-- Checks the versions a person ticked ({"rules": "1.0", ...}) against the current ones; NULL when nothing is asked.
CREATE FUNCTION consent_signup_check(given jsonb, text_lang text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  edition record;
  result jsonb := '[]'::jsonb;
BEGIN
  FOR edition IN SELECT kind, version FROM public.consent_editions
                 WHERE retired_at IS NULL AND kind IN ('rules', 'privacy', 'signup') ORDER BY kind LOOP
    IF given IS NULL OR jsonb_typeof(given) <> 'object' OR jsonb_typeof(given->edition.kind) IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consents', DETAIL = 'missing';
    END IF;
    IF given->>edition.kind <> edition.version THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consents', DETAIL = 'outdated';
    END IF;
    result := result || jsonb_build_object('kind', edition.kind, 'version', edition.version, 'lang', text_lang, 'at', statement_timestamp());
  END LOOP;
  RETURN CASE WHEN jsonb_array_length(result) > 0 THEN result END;
END;
$$;
REVOKE ALL ON FUNCTION consent_signup_check(jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consent_signup_check(jsonb, text) TO smpl_app;

-- Both sign-up flows use up the verification and create the account in one transaction.
CREATE FUNCTION record_signup_consents() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO public.user_consents (user_id, kind, version, lang, given_at)
  SELECT NEW.id, c->>'kind', c->>'version', c->>'lang', (c->>'at')::timestamptz
  FROM public.email_verifications v CROSS JOIN LATERAL jsonb_array_elements(v.consents) AS c
  WHERE v.email = NEW.email AND v.consumed_at = now() AND v.consents IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION record_signup_consents() FROM PUBLIC;
CREATE TRIGGER users_signup_consents AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION record_signup_consents();

-- ---------- giving ----------
-- rules, privacy, signup: for the signed-in person. buyer_contact: the context company, its request and one offer.
-- supplier_contact: the context company and a request it answers. Called in the transaction of the action itself.
CREATE FUNCTION consent_give(consent_kind text, consent_version text, text_lang text, request uuid, offer uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  current_version text;
BEGIN
  SELECT e.version INTO current_version FROM public.consent_editions e WHERE e.kind = consent_kind AND e.retired_at IS NULL;
  IF current_version IS NULL THEN
    RETURN;
  END IF;
  IF me IS NULL OR text_lang IS NULL OR text_lang NOT IN ('ru', 'kk', 'en') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consentLang';
  END IF;
  IF consent_version IS DISTINCT FROM current_version THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consentVersion',
      DETAIL = CASE WHEN consent_version IS NULL THEN 'missing' ELSE 'outdated' END;
  END IF;
  IF consent_kind = 'buyer_contact' THEN
    PERFORM public.rfq_require(company, 'buy');
    IF NOT EXISTS (SELECT 1 FROM public.purchase_requests p JOIN public.offers o ON o.request_id = p.id
                   WHERE p.id = request AND p.buyer_company_id = company AND o.id = offer) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
    END IF;
  ELSIF consent_kind = 'supplier_contact' THEN
    PERFORM public.rfq_require(company, 'sell');
    IF offer IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.id = request) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
    END IF;
  ELSE
    company := NULL;
    request := NULL;
    offer := NULL;
  END IF;
  INSERT INTO public.user_consents (user_id, kind, version, lang, company_id, request_id, offer_id)
  VALUES (me, consent_kind, current_version, text_lang, company, request, offer)
  ON CONFLICT DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION consent_give(text, text, text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consent_give(text, text, text, uuid, uuid) TO smpl_app;

-- Has the side of this company withdrawn its consent to share its contact for the request? A request decided before
-- the texts existed has no consent records and stays as it was.
CREATE FUNCTION rfq_contact_withheld(company uuid, request uuid, offer uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(bool_and(c.withdrawn_at IS NOT NULL), false) FROM public.user_consents c
  WHERE c.company_id = company AND c.request_id = request AND (c.offer_id IS NULL OR c.offer_id = offer);
$$;
REVOKE ALL ON FUNCTION rfq_contact_withheld(uuid, uuid, uuid) FROM PUBLIC;

-- The card for the other side: without the contact after a withdrawal.
CREATE FUNCTION rfq_shared_card(company uuid, request uuid, offer uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.rfq_company_card(company) || CASE WHEN public.rfq_contact_withheld(company, request, offer)
    THEN jsonb_build_object('contact', NULL, 'contactWithdrawn', true) ELSE '{}'::jsonb END;
$$;
REVOKE ALL ON FUNCTION rfq_shared_card(uuid, uuid, uuid) FROM PUBLIC;

-- While a text is current, an offer, a selection or a line given to a supplier needs a consent to that version.
CREATE FUNCTION guard_contact_consent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  wanted text := CASE TG_TABLE_NAME WHEN 'offer_versions' THEN 'supplier_contact' ELSE 'buyer_contact' END;
  answered public.offers%ROWTYPE;
  side uuid;
  current_version text;
BEGIN
  SELECT * INTO answered FROM public.offers WHERE id = NEW.offer_id;
  IF TG_TABLE_NAME <> 'offer_versions' AND public.rfq_contact_withheld(answered.supplier_company_id, answered.request_id, NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The supplier no longer shares its contact';
  END IF;
  SELECT e.version INTO current_version FROM public.consent_editions e WHERE e.kind = wanted AND e.retired_at IS NULL;
  IF current_version IS NULL THEN
    RETURN NEW;
  END IF;
  side := CASE wanted WHEN 'supplier_contact' THEN answered.supplier_company_id
    ELSE (SELECT p.buyer_company_id FROM public.purchase_requests p WHERE p.id = answered.request_id) END;
  IF NOT EXISTS (SELECT 1 FROM public.user_consents c
                 WHERE c.company_id = side AND c.request_id = answered.request_id AND c.kind = wanted AND c.version = current_version
                   AND c.withdrawn_at IS NULL AND (c.offer_id IS NULL OR c.offer_id = NEW.offer_id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consentVersion', DETAIL = 'missing';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_contact_consent() FROM PUBLIC;
CREATE TRIGGER offer_versions_consent BEFORE INSERT ON offer_versions FOR EACH ROW EXECUTE FUNCTION guard_contact_consent();
CREATE TRIGGER request_selections_consent BEFORE INSERT ON request_selections FOR EACH ROW EXECUTE FUNCTION guard_contact_consent();
CREATE TRIGGER request_allocations_consent BEFORE INSERT ON request_allocations FOR EACH ROW EXECUTE FUNCTION guard_contact_consent();

-- ---------- the person's own list and withdrawal ----------
-- Own consents, plus the contact consents colleagues gave for a company the person owns.
-- The list covers every company of the person, not only the current one, so it reads memberships directly (064).
CREATE FUNCTION consent_list(text_lang text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
  WITH me AS (SELECT nullif(current_setting('smpl.user_id', true), '')::uuid AS id),
  mine AS (
    SELECT c.*, c.user_id = me.id AS own FROM public.user_consents c CROSS JOIN me
    LEFT JOIN public.company_members m ON m.company_id = c.company_id AND m.user_id = me.id
    WHERE CASE WHEN c.company_id IS NULL THEN c.user_id = me.id ELSE m.role = 'owner' OR (m.role IS NOT NULL AND c.user_id = me.id) END
    ORDER BY c.given_at DESC, c.id LIMIT 200)
  SELECT jsonb_build_object(
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'version', m.version, 'title', t.title,
        'givenAt', m.given_at, 'withdrawnAt', m.withdrawn_at, 'own', m.own,
        'company', CASE WHEN m.company_id IS NOT NULL THEN public.rfq_company_card(m.company_id)->>'legalName' END,
        'requestNo', p.public_no, 'requestTitle', p.title,
        'canWithdraw', m.withdrawn_at IS NULL AND m.kind IN ('signup', 'buyer_contact', 'supplier_contact'))
        ORDER BY m.given_at DESC, m.id), '[]'::jsonb)
      FROM mine m JOIN public.consent_texts t ON t.kind = m.kind AND t.version = m.version AND t.lang = text_lang
      LEFT JOIN public.purchase_requests p ON p.id = m.request_id),
    -- Current documents and the sign-up consent this person has not accepted yet: shown, never forced.
    'pending', (SELECT coalesce(jsonb_agg(x ORDER BY o), '[]'::jsonb)
      FROM jsonb_array_elements(public.consent_current(text_lang)) WITH ORDINALITY AS a(x, o)
      WHERE x->>'kind' IN ('rules', 'privacy', 'signup') AND NOT EXISTS (
        SELECT 1 FROM public.user_consents c, me WHERE c.user_id = me.id AND c.kind = x->>'kind'
          AND c.version = x->>'version' AND c.withdrawn_at IS NULL)));
$$;
REVOKE ALL ON FUNCTION consent_list(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consent_list(text) TO smpl_app;

-- Withdraws a consent with every earlier version of the same one. A contact consent also takes back the supplier's
-- offer while nothing is decided: a buyer must not select a supplier it cannot reach. What the other side has already
-- read stays read. What a withdrawn sign-up consent leads to is decided by the operator (npm run consents -- withdrawn).
CREATE FUNCTION consent_withdraw(consent uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  target public.user_consents%ROWTYPE;
  member_role text;
  taken_back integer := 0;
BEGIN
  SELECT * INTO target FROM public.user_consents WHERE id = consent;
  IF target.company_id IS NOT NULL THEN
    SELECT m.role INTO member_role FROM public.company_members m WHERE m.company_id = target.company_id AND m.user_id = me;
  END IF;
  IF target.id IS NULL OR me IS NULL OR NOT (CASE WHEN target.company_id IS NULL THEN target.user_id = me
      ELSE coalesce(member_role = 'owner' OR (member_role IS NOT NULL AND target.user_id = me), false) END) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Consent not found';
  END IF;
  IF target.kind NOT IN ('signup', 'buyer_contact', 'supplier_contact') OR target.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'This consent cannot be withdrawn';
  END IF;
  -- The request row first, as a selection does, so both cannot pass each other.
  IF target.request_id IS NOT NULL THEN
    PERFORM 1 FROM public.purchase_requests WHERE id = target.request_id FOR UPDATE;
  END IF;
  UPDATE public.user_consents c SET withdrawn_at = statement_timestamp(), withdrawn_by = me
  WHERE c.withdrawn_at IS NULL AND c.kind = target.kind
    AND CASE WHEN target.company_id IS NULL THEN c.user_id = target.user_id
      ELSE c.company_id = target.company_id AND c.request_id = target.request_id AND c.offer_id IS NOT DISTINCT FROM target.offer_id END;
  IF target.kind = 'supplier_contact' THEN
    UPDATE public.offers o SET status = 'withdrawn', withdrawn_at = statement_timestamp(), updated_at = statement_timestamp()
    FROM public.purchase_requests p
    WHERE p.id = o.request_id AND o.request_id = target.request_id AND o.supplier_company_id = target.company_id
      AND o.status = 'active' AND p.status IN ('open', 'expired')
      AND NOT EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.offer_id = o.id AND a.cancelled_at IS NULL);
    GET DIAGNOSTICS taken_back = ROW_COUNT;
  END IF;
  RETURN jsonb_build_object('id', consent, 'kind', target.kind, 'offerWithdrawn', taken_back > 0);
END;
$$;
REVOKE ALL ON FUNCTION consent_withdraw(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consent_withdraw(uuid) TO smpl_app;

-- ---------- the cards after a selection ----------
-- As in 053, 055 and 061; the contact and the disclosure record now depend on the consent of its side.
CREATE OR REPLACE FUNCTION rfq_buyer_selection(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  selection public.request_selections%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  SELECT * INTO selection FROM public.request_selections WHERE request_id = request;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Selection not found';
  END IF;
  IF NOT public.rfq_contact_withheld(selection.supplier_company_id, request, selection.offer_id) THEN
    PERFORM public.rfq_log_disclosure(request, buyer, selection.supplier_company_id);
  END IF;
  RETURN jsonb_build_object('requestId', request, 'offerId', selection.offer_id, 'offerVersion', selection.offer_version,
    'totalMinor', selection.total_minor::text, 'currency', 'KZT', 'selectedAt', selection.selected_at,
    'buyerConsentAt', selection.buyer_consent_at, 'purchaseOutcome', selection.purchase_outcome, 'outcomeAt', selection.outcome_at,
    'supplierNo', (SELECT n.no FROM (SELECT o.id, row_number() OVER (ORDER BY o.created_at, o.id) AS no
                                     FROM public.offers o WHERE o.request_id = request) AS n WHERE n.id = selection.offer_id),
    'supplier', public.rfq_shared_card(selection.supplier_company_id, request, selection.offer_id));
END;
$$;

CREATE OR REPLACE FUNCTION rfq_buyer_allocations(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  found_request public.purchase_requests%ROWTYPE;
  supplier uuid;
BEGIN
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  FOR supplier IN SELECT DISTINCT supplier_company_id FROM public.request_allocations WHERE request_id = request AND cancelled_at IS NULL LOOP
    IF NOT public.rfq_contact_withheld(supplier, request, NULL) THEN
      PERFORM public.rfq_log_disclosure(request, buyer, supplier);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('requestId', request, 'status', found_request.status, 'currency', 'KZT',
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'name', i.name, 'unit', i.unit_code,
        'requestedQty', public.rfq_qty_text(i.requested_qty),
        'allocatedQty', public.rfq_qty_text(coalesce(t.qty, 0)),
        'remainingQty', public.rfq_qty_text(i.requested_qty - coalesce(t.qty, 0))) ORDER BY i.line_no), '[]'::jsonb)
      FROM public.request_items i
      LEFT JOIN (SELECT line_no, sum(qty) AS qty FROM public.request_allocations
                 WHERE request_id = request AND cancelled_at IS NULL GROUP BY line_no) t ON t.line_no = i.line_no
      WHERE i.request_id = request AND i.revision_no = found_request.current_revision),
    'allocations', (SELECT coalesce(jsonb_agg(public.rfq_allocation_json(a) ORDER BY a.created_at, a.id), '[]'::jsonb)
      FROM public.request_allocations a WHERE a.request_id = request),
    'totalMinor', (SELECT coalesce(sum(line_total_minor), 0)::text FROM public.request_allocations
      WHERE request_id = request AND cancelled_at IS NULL),
    'suppliers', (SELECT coalesce(jsonb_agg(jsonb_build_object('supplierNo', s.no, 'offerId', s.offer_id,
        'supplier', public.rfq_shared_card(s.supplier_company_id, request, s.offer_id)) ORDER BY s.no), '[]'::jsonb)
      FROM (SELECT DISTINCT a.offer_id, a.supplier_company_id, public.rfq_supplier_no(request, a.offer_id) AS no
            FROM public.request_allocations a WHERE a.request_id = request AND a.cancelled_at IS NULL) s));
END;
$$;

CREATE OR REPLACE FUNCTION rfq_supplier_selection(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  selection public.request_selections%ROWTYPE;
  found_request public.purchase_requests%ROWTYPE;
  mine jsonb;
BEGIN
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request;
  SELECT * INTO selection FROM public.request_selections WHERE request_id = request AND supplier_company_id = supplier;
  IF FOUND THEN
    IF NOT public.rfq_contact_withheld(found_request.buyer_company_id, request, selection.offer_id) THEN
      PERFORM public.rfq_log_disclosure(request, supplier, found_request.buyer_company_id);
    END IF;
    RETURN jsonb_build_object('requestId', request, 'publicNo', found_request.public_no, 'title', found_request.title,
      'offerId', selection.offer_id, 'offerVersion', selection.offer_version, 'totalMinor', selection.total_minor::text,
      'currency', 'KZT', 'selectedAt', selection.selected_at,
      'buyer', public.rfq_shared_card(found_request.buyer_company_id, request, selection.offer_id));
  END IF;
  SELECT jsonb_build_object('offerId', min(a.offer_id::text)::uuid, 'totalMinor', sum(a.line_total_minor)::text,
      'selectedAt', min(a.created_at),
      'allocations', jsonb_agg(jsonb_build_object('lineNo', a.line_no, 'name', i.name, 'unit', i.unit_code,
        'qty', public.rfq_qty_text(a.qty),
        'unitPriceMinor', a.unit_price_minor::text, 'lineTotalMinor', a.line_total_minor::text,
        'offerVersion', a.offer_version, 'allocatedAt', a.created_at) ORDER BY a.line_no, a.created_at))
  INTO mine
  FROM public.request_allocations a
  JOIN public.request_items i ON i.request_id = a.request_id AND i.revision_no = a.revision_no AND i.line_no = a.line_no
  WHERE a.request_id = request AND a.supplier_company_id = supplier AND a.cancelled_at IS NULL
  HAVING count(*) > 0;
  IF mine IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Selection not found';
  END IF;
  IF NOT public.rfq_contact_withheld(found_request.buyer_company_id, request, (mine->>'offerId')::uuid) THEN
    PERFORM public.rfq_log_disclosure(request, supplier, found_request.buyer_company_id);
  END IF;
  RETURN jsonb_build_object('requestId', request, 'publicNo', found_request.public_no, 'title', found_request.title,
    'currency', 'KZT', 'partial', true,
    'buyer', public.rfq_shared_card(found_request.buyer_company_id, request, (mine->>'offerId')::uuid)) || mine;
END;
$$;
