-- C6 / TAP-027: the buyer selects an offer, the request closes, and only then the two sides see each other's contacts.
-- Contacts: one contact for RFQ per company (person, phone, email), set by the company owner. A company needs it to
-- send an offer or to select one, so an exchange always has something to show. Until a selection nobody sees another
-- company's contact: the buyer sees suppliers by number, a supplier sees requests without the buyer.
-- Selection: one per request, of an active, valid offer that answers the current request revision; it closes the
-- request with the reason supplier_selected (no other way to use that reason). The selected supplier then reads the
-- buyer company and contact; the other suppliers see only the neutral outcome other_selected.
-- The buyer gives explicit consent to share its contact when selecting; every read of the other side's contact is
-- written to contact_disclosures. After a selection the buyer may mark (voluntarily) whether the purchase took place.
-- Errors: SM140 field (contact: contact_missing; reason: use_selection), SM141 status, SM142 not found,
-- SM147 the offer cannot be selected, SM148 only the owner changes the contact.

CREATE TABLE company_rfq_contacts (
  company_id uuid PRIMARY KEY REFERENCES companies (id),
  person_name text NOT NULL CHECK (char_length(person_name) BETWEEN 2 AND 120),
  phone text NOT NULL CHECK (phone ~ '^\+7\d{10}$'),
  email text NOT NULL CHECK (email = lower(email) AND char_length(email) <= 254 AND email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  updated_by uuid NOT NULL REFERENCES users (id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE request_selections (
  request_id uuid PRIMARY KEY REFERENCES purchase_requests (id),
  offer_id uuid NOT NULL UNIQUE REFERENCES offers (id),
  offer_version integer NOT NULL,
  supplier_company_id uuid NOT NULL REFERENCES companies (id),
  total_minor bigint NOT NULL,
  selected_by uuid NOT NULL REFERENCES users (id),
  selected_at timestamptz NOT NULL DEFAULT now(),
  buyer_consent_at timestamptz NOT NULL,
  purchase_outcome text CHECK (purchase_outcome IN ('purchased', 'not_purchased')),
  outcome_at timestamptz,
  FOREIGN KEY (offer_id, offer_version) REFERENCES offer_versions (offer_id, version_no),
  CHECK ((purchase_outcome IS NULL) = (outcome_at IS NULL))
);

-- A selection is final: it is never removed, and only the voluntary purchase outcome may change.
CREATE FUNCTION guard_selection_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'purchase_outcome' - 'outcome_at') <> (to_jsonb(OLD) - 'purchase_outcome' - 'outcome_at') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'A selection cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_selections_final BEFORE UPDATE OR DELETE ON request_selections
  FOR EACH ROW EXECUTE FUNCTION guard_selection_change();

-- Who read whose contact, and when. Written by the functions below; nobody changes it.
CREATE TABLE contact_disclosures (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES purchase_requests (id),
  viewer_company_id uuid NOT NULL REFERENCES companies (id),
  viewer_user_id uuid NOT NULL REFERENCES users (id),
  disclosed_company_id uuid NOT NULL REFERENCES companies (id),
  disclosed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contact_disclosures_request ON contact_disclosures (request_id, disclosed_at);
CREATE TRIGGER contact_disclosures_append_only BEFORE UPDATE OR DELETE ON contact_disclosures
  FOR EACH ROW EXECUTE FUNCTION guard_offer_history();
ALTER TABLE contact_disclosures ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON contact_disclosures FROM PUBLIC, smpl_app;
CREATE POLICY disclosure_owner ON contact_disclosures TO CURRENT_USER USING (true) WITH CHECK (true);

CREATE FUNCTION rfq_log_disclosure(request uuid, viewer uuid, disclosed uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.contact_disclosures (request_id, viewer_company_id, viewer_user_id, disclosed_company_id)
  VALUES (request, viewer, nullif(current_setting('smpl.user_id', true), '')::uuid, disclosed);
$$;
REVOKE ALL ON FUNCTION rfq_log_disclosure(uuid, uuid, uuid) FROM PUBLIC;

ALTER TABLE company_rfq_contacts ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE request_selections ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON company_rfq_contacts, request_selections FROM PUBLIC, smpl_app;
CREATE POLICY contact_owner ON company_rfq_contacts TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY selection_owner ON request_selections TO CURRENT_USER USING (true) WITH CHECK (true);
-- Members read their own company's contact; everything else goes through the functions below.
CREATE POLICY contact_member_read ON company_rfq_contacts FOR SELECT TO smpl_app
  USING (public.rfq_company_role(company_id) IS NOT NULL);
GRANT SELECT ON company_rfq_contacts TO smpl_app;

-- The contact as JSON (NULL when there is none).
CREATE FUNCTION rfq_contact_json(company uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('personName', person_name, 'phone', phone, 'email', email, 'updatedAt', updated_at)
  FROM public.company_rfq_contacts WHERE company_id = company;
$$;
REVOKE ALL ON FUNCTION rfq_contact_json(uuid) FROM PUBLIC;

-- The company card shown to the other side after a selection.
CREATE FUNCTION rfq_company_card(company uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('legalName', c.legal_name, 'commercialName', c.commercial_name, 'businessType', c.business_type,
    'cityCode', c.city_code, 'verified', c.verification_status = 'approved', 'contact', public.rfq_contact_json(c.id))
  FROM public.companies c WHERE c.id = company;
$$;
REVOKE ALL ON FUNCTION rfq_company_card(uuid) FROM PUBLIC;

-- Reads the contact of the context company (any member).
CREATE FUNCTION rfq_company_contact() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  RETURN public.rfq_contact_json(company);
END;
$$;
REVOKE ALL ON FUNCTION rfq_company_contact() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_company_contact() TO smpl_app;

-- Saves the contact of the context company (owner only). The phone is a Kazakhstan number: +7 and 10 digits,
-- spaces, brackets and hyphens are dropped, a leading 8 becomes +7.
CREATE FUNCTION rfq_save_company_contact(form jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  role text := public.rfq_company_role(company);
  person text;
  phone text;
  email text;
BEGIN
  IF company IS NULL OR role IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  IF role <> 'owner' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the owner changes the contact';
  END IF;
  IF form IS NULL OR jsonb_typeof(form) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  IF jsonb_typeof(form->'personName') IS DISTINCT FROM 'string'
     OR char_length(btrim(form->>'personName')) NOT BETWEEN 2 AND 120 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'personName';
  END IF;
  person := btrim(form->>'personName');
  phone := CASE WHEN jsonb_typeof(form->'phone') = 'string' THEN regexp_replace(form->>'phone', '[\s()\-]', '', 'g') END;
  IF phone ~ '^8\d{10}$' THEN phone := '+7' || substr(phone, 2); END IF;
  IF phone IS NULL OR phone !~ '^\+7\d{10}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'phone';
  END IF;
  email := CASE WHEN jsonb_typeof(form->'email') = 'string' THEN lower(btrim(form->>'email')) END;
  IF email IS NULL OR char_length(email) > 254 OR email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'email';
  END IF;
  INSERT INTO public.company_rfq_contacts (company_id, person_name, phone, email, updated_by)
  VALUES (company, person, phone, email, actor)
  ON CONFLICT (company_id) DO UPDATE SET person_name = EXCLUDED.person_name, phone = EXCLUDED.phone,
    email = EXCLUDED.email, updated_by = EXCLUDED.updated_by, updated_at = statement_timestamp();
  RETURN public.rfq_contact_json(company);
END;
$$;
REVOKE ALL ON FUNCTION rfq_save_company_contact(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_save_company_contact(jsonb) TO smpl_app;

-- An offer needs the supplier's contact, so a selection can always be followed by an exchange.
CREATE FUNCTION guard_offer_contact() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_rfq_contacts WHERE company_id = NEW.supplier_company_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'contact', DETAIL = 'contact_missing';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER offers_need_contact BEFORE INSERT ON offers FOR EACH ROW EXECUTE FUNCTION guard_offer_contact();

-- The reason supplier_selected comes only from a selection.
CREATE FUNCTION guard_selected_reason() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.request_selections WHERE request_id = NEW.id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason', DETAIL = 'use_selection';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER purchase_requests_selected_reason BEFORE UPDATE OF close_reason ON purchase_requests
  FOR EACH ROW WHEN (NEW.close_reason = 'supplier_selected' AND OLD.close_reason IS DISTINCT FROM NEW.close_reason)
  EXECUTE FUNCTION guard_selected_reason();

-- Offers now also say how the request ended for them: selected, other_selected (neutral, no details) or
-- request_closed (closed or cancelled without a selection).
CREATE OR REPLACE FUNCTION rfq_offer_json(offer public.offers, with_items boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', offer.id, 'requestId', offer.request_id,
    'status', CASE WHEN offer.status = 'active' AND offer.valid_until <= statement_timestamp() THEN 'expired' ELSE offer.status END,
    'outcome', CASE WHEN s.offer_id = offer.id THEN 'selected' WHEN s.offer_id IS NOT NULL THEN 'other_selected'
                    WHEN p.status IN ('closed', 'cancelled') THEN 'request_closed' END,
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

-- The buyer's view of the selection: the offer, its number in the buyer's list and the supplier card with contact.
CREATE FUNCTION rfq_buyer_selection(request uuid) RETURNS jsonb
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
  PERFORM public.rfq_log_disclosure(request, buyer, selection.supplier_company_id);
  RETURN jsonb_build_object('requestId', request, 'offerId', selection.offer_id, 'offerVersion', selection.offer_version,
    'totalMinor', selection.total_minor::text, 'currency', 'KZT', 'selectedAt', selection.selected_at,
    'buyerConsentAt', selection.buyer_consent_at, 'purchaseOutcome', selection.purchase_outcome, 'outcomeAt', selection.outcome_at,
    'supplierNo', (SELECT n.no FROM (SELECT o.id, row_number() OVER (ORDER BY o.created_at, o.id) AS no
                                     FROM public.offers o WHERE o.request_id = request) AS n WHERE n.id = selection.offer_id),
    'supplier', public.rfq_company_card(selection.supplier_company_id));
END;
$$;
REVOKE ALL ON FUNCTION rfq_buyer_selection(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_buyer_selection(uuid) TO smpl_app;

-- The buyer selects an offer with explicit consent to share its contact: final, closes the request.
CREATE FUNCTION rfq_select_offer(request uuid, offer uuid, consent boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  buyer uuid := public.rfq_buyer_company();
  found_request public.purchase_requests%ROWTYPE;
  chosen public.offers%ROWTYPE;
  chosen_version public.offer_versions%ROWTYPE;
BEGIN
  PERFORM public.rfq_expire_requests();
  found_request := public.rfq_lock_request(request);
  IF found_request.status NOT IN ('open', 'expired') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only an open or expired request can be decided';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_rfq_contacts WHERE company_id = buyer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'contact', DETAIL = 'contact_missing';
  END IF;
  IF consent IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consent';
  END IF;
  SELECT * INTO chosen FROM public.offers WHERE id = offer AND request_id = request FOR UPDATE;
  IF NOT FOUND OR chosen.status = 'withdrawn' THEN
    -- A withdrawn offer is not shown to the buyer, so it is as good as missing.
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
  END IF;
  SELECT * INTO chosen_version FROM public.offer_versions WHERE offer_id = offer AND version_no = chosen.current_version;
  IF chosen.valid_until <= statement_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The offer has expired';
  END IF;
  IF chosen_version.request_revision < found_request.current_revision THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The offer answers an earlier version of the request';
  END IF;
  INSERT INTO public.request_selections (request_id, offer_id, offer_version, supplier_company_id, total_minor, selected_by,
    buyer_consent_at)
  VALUES (request, offer, chosen.current_version, chosen.supplier_company_id, chosen_version.total_minor, actor,
    statement_timestamp());
  PERFORM public.rfq_close_request(request, 'supplier_selected');
  RETURN public.rfq_buyer_selection(request);
END;
$$;
REVOKE ALL ON FUNCTION rfq_select_offer(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_select_offer(uuid, uuid, boolean) TO smpl_app;

-- The buyer marks, voluntarily, whether the purchase took place outside the platform (can be corrected).
CREATE FUNCTION rfq_mark_purchase_outcome(request uuid, outcome text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.rfq_lock_request(request);
  IF outcome IS NULL OR outcome NOT IN ('purchased', 'not_purchased') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'outcome';
  END IF;
  UPDATE public.request_selections SET purchase_outcome = outcome, outcome_at = statement_timestamp() WHERE request_id = request;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Selection not found';
  END IF;
  RETURN public.rfq_buyer_selection(request);
END;
$$;
REVOKE ALL ON FUNCTION rfq_mark_purchase_outcome(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_mark_purchase_outcome(uuid, text) TO smpl_app;

-- The selected supplier reads the buyer card with contact. Anyone else gets "not found", as if there were nothing.
CREATE FUNCTION rfq_supplier_selection(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  selection public.request_selections%ROWTYPE;
  found_request public.purchase_requests%ROWTYPE;
BEGIN
  SELECT * INTO selection FROM public.request_selections WHERE request_id = request AND supplier_company_id = supplier;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Selection not found';
  END IF;
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request;
  PERFORM public.rfq_log_disclosure(request, supplier, found_request.buyer_company_id);
  RETURN jsonb_build_object('requestId', request, 'publicNo', found_request.public_no, 'title', found_request.title,
    'offerId', selection.offer_id, 'offerVersion', selection.offer_version, 'totalMinor', selection.total_minor::text,
    'currency', 'KZT', 'selectedAt', selection.selected_at, 'buyer', public.rfq_company_card(found_request.buyer_company_id));
END;
$$;
REVOKE ALL ON FUNCTION rfq_supplier_selection(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_supplier_selection(uuid) TO smpl_app;
