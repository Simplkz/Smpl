-- C9 / TAP-027: partial selection. The buyer splits a request by lines and quantities between suppliers.
-- An allocation takes a quantity of one request line from one offer line, at the price of that offer version. The
-- active allocations of a request line never exceed the requested quantity, and those of an offer line never exceed
-- the offered quantity; the check runs under the lock of the request row, so two buyers' clicks at once cannot both
-- take 7 of 10. Every allocation carries an Idempotency-Key: a repeat returns the same allocation, the same key with
-- other values is refused.
-- Allocating does not close the request. While it is open the buyer may cancel an allocation with a reason, which
-- frees the quantity. The buyer closes the request with the reason supplier_selected; after that allocations are final.
-- A request is decided either by one whole-offer selection (C6) or by allocations, never both. While allocations are
-- active the request cannot get a new revision, cannot be cancelled or closed for another reason, and the allocated
-- offers cannot be withdrawn.
-- Contacts: each supplier with an active allocation reads the buyer card and contact; the buyer reads the cards of
-- those suppliers. Every read is written to contact_disclosures.
-- Errors: SM140 field, SM141 status, SM142 not found, SM147 not allowed now (quantity, key, offer), SM149 blocked.

CREATE TABLE request_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES purchase_requests (id),
  revision_no integer NOT NULL,
  line_no integer NOT NULL,
  offer_id uuid NOT NULL REFERENCES offers (id),
  offer_version integer NOT NULL,
  supplier_company_id uuid NOT NULL REFERENCES companies (id),
  qty numeric(18, 3) NOT NULL CHECK (qty > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor > 0),
  line_total_minor bigint NOT NULL CHECK (line_total_minor > 0),
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{8,100}$'),
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  buyer_consent_at timestamptz NOT NULL,
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES users (id),
  cancel_reason text CHECK (char_length(cancel_reason) BETWEEN 3 AND 300),
  UNIQUE (request_id, idempotency_key),
  FOREIGN KEY (request_id, revision_no, line_no) REFERENCES request_items (request_id, revision_no, line_no),
  FOREIGN KEY (offer_id, offer_version, line_no) REFERENCES offer_items (offer_id, version_no, line_no),
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL) AND (cancelled_at IS NULL) = (cancel_reason IS NULL))
);
CREATE INDEX request_allocations_active ON request_allocations (request_id, line_no) WHERE cancelled_at IS NULL;
CREATE INDEX request_allocations_supplier ON request_allocations (supplier_company_id, request_id) WHERE cancelled_at IS NULL;
ALTER TABLE request_allocations ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON request_allocations FROM PUBLIC, smpl_app;
CREATE POLICY allocation_owner ON request_allocations TO CURRENT_USER USING (true) WITH CHECK (true);

-- An allocation is never removed or changed; it may only be cancelled once.
CREATE FUNCTION guard_allocation_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.cancelled_at IS NOT NULL
     OR (to_jsonb(NEW) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') <> (to_jsonb(OLD) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'An allocation cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_allocations_final BEFORE UPDATE OR DELETE ON request_allocations
  FOR EACH ROW EXECUTE FUNCTION guard_allocation_change();
-- Same rule as a selection (054): only an active offer of a company that is not blocked.
CREATE TRIGGER request_allocations_offer_check BEFORE INSERT ON request_allocations
  FOR EACH ROW EXECUTE FUNCTION guard_selection_offer();

CREATE FUNCTION rfq_has_allocations(request uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.request_allocations WHERE request_id = request AND cancelled_at IS NULL);
$$;
REVOKE ALL ON FUNCTION rfq_has_allocations(uuid) FROM PUBLIC;

-- One way to decide a request: a whole-offer selection is refused while allocations are active.
CREATE FUNCTION guard_selection_allocations() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF public.rfq_has_allocations(NEW.request_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The request is split between suppliers';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_selections_no_allocations BEFORE INSERT ON request_selections
  FOR EACH ROW EXECUTE FUNCTION guard_selection_allocations();

-- While allocations are active the request keeps its revision and ends only as supplier_selected.
CREATE FUNCTION guard_request_allocations() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT public.rfq_has_allocations(NEW.id) THEN
    RETURN NEW;
  END IF;
  IF NEW.current_revision <> OLD.current_revision THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Cancel the allocations before changing the request';
  END IF;
  IF NEW.status = 'cancelled' OR (NEW.status = 'closed' AND NEW.close_reason IS DISTINCT FROM 'supplier_selected') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Suppliers are selected: close the request as supplier_selected';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER purchase_requests_allocations BEFORE UPDATE OF status, current_revision, close_reason ON purchase_requests
  FOR EACH ROW EXECUTE FUNCTION guard_request_allocations();

-- An allocated offer stays: the supplier cannot withdraw it.
CREATE FUNCTION guard_offer_allocations() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.request_allocations WHERE offer_id = NEW.id AND cancelled_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The offer is selected';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER offers_allocated_stay BEFORE UPDATE OF status ON offers
  FOR EACH ROW WHEN (NEW.status = 'withdrawn' AND OLD.status <> 'withdrawn') EXECUTE FUNCTION guard_offer_allocations();

-- supplier_selected now also follows active allocations.
CREATE OR REPLACE FUNCTION guard_selected_reason() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.request_selections WHERE request_id = NEW.id) AND NOT public.rfq_has_allocations(NEW.id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason', DETAIL = 'use_selection';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION rfq_qty_text(qty numeric) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT trim(trailing '.' FROM trim(trailing '0' FROM qty::text));
$$;

-- Supplier numbers as the buyer sees them: by first offer.
CREATE FUNCTION rfq_supplier_no(request uuid, offer uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT n.no::integer FROM (SELECT o.id, row_number() OVER (ORDER BY o.created_at, o.id) AS no
                             FROM public.offers o WHERE o.request_id = request) AS n WHERE n.id = offer;
$$;
REVOKE ALL ON FUNCTION rfq_supplier_no(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION rfq_allocation_json(allocation public.request_allocations) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', allocation.id, 'requestId', allocation.request_id, 'lineNo', allocation.line_no,
    'qty', public.rfq_qty_text(allocation.qty), 'unitPriceMinor', allocation.unit_price_minor::text,
    'lineTotalMinor', allocation.line_total_minor::text, 'currency', 'KZT',
    'offerId', allocation.offer_id, 'offerVersion', allocation.offer_version,
    'supplierNo', public.rfq_supplier_no(allocation.request_id, allocation.offer_id),
    'status', CASE WHEN allocation.cancelled_at IS NULL THEN 'active' ELSE 'cancelled' END,
    'createdAt', allocation.created_at, 'cancelledAt', allocation.cancelled_at, 'cancelReason', allocation.cancel_reason);
$$;
REVOKE ALL ON FUNCTION rfq_allocation_json(public.request_allocations) FROM PUBLIC;

-- The buyer allocates a quantity of one line to one offer: form {offerId, lineNo, qty, consent: true}.
CREATE FUNCTION rfq_allocate(request uuid, form jsonb, key text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  buyer uuid := public.rfq_buyer_company();
  found_request public.purchase_requests%ROWTYPE;
  existing public.request_allocations%ROWTYPE;
  chosen public.offers%ROWTYPE;
  chosen_version public.offer_versions%ROWTYPE;
  request_line public.request_items%ROWTYPE;
  offer_line public.offer_items%ROWTYPE;
  offer uuid;
  line integer;
  qty_text text;
  qty numeric;
  taken numeric;
  scale smallint;
BEGIN
  PERFORM public.rfq_expire_requests();
  found_request := public.rfq_lock_request(request);
  IF key IS NULL OR key !~ '^[A-Za-z0-9_-]{8,100}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'idempotencyKey';
  END IF;
  IF form IS NULL OR jsonb_typeof(form) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  IF jsonb_typeof(form->'offerId') IS DISTINCT FROM 'string'
     OR form->>'offerId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'offerId';
  END IF;
  offer := (form->>'offerId')::uuid;
  IF jsonb_typeof(form->'lineNo') IS DISTINCT FROM 'number' OR form->>'lineNo' !~ '^\d{1,2}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lineNo';
  END IF;
  line := (form->>'lineNo')::integer;
  qty_text := CASE WHEN jsonb_typeof(form->'qty') IN ('string', 'number') THEN form->>'qty' END;
  IF qty_text IS NULL OR qty_text !~ '^\d{1,12}(\.\d{1,3})?$' OR qty_text::numeric <= 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'qty';
  END IF;
  qty := qty_text::numeric;
  -- A repeat with the same key returns the first answer, whatever happened since.
  SELECT * INTO existing FROM public.request_allocations WHERE request_id = request AND idempotency_key = key;
  IF FOUND THEN
    IF existing.offer_id = offer AND existing.line_no = line AND existing.qty = qty THEN
      RETURN public.rfq_allocation_json(existing);
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The idempotency key was used for another allocation';
  END IF;
  IF found_request.status NOT IN ('open', 'expired') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only an open or expired request can be decided';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_rfq_contacts WHERE company_id = buyer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'contact', DETAIL = 'contact_missing';
  END IF;
  IF jsonb_typeof(form->'consent') IS DISTINCT FROM 'boolean' OR (form->>'consent')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consent';
  END IF;
  SELECT * INTO request_line FROM public.request_items
  WHERE request_id = request AND revision_no = found_request.current_revision AND line_no = line;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lineNo';
  END IF;
  SELECT u.scale INTO scale FROM public.rfq_units u WHERE u.code = request_line.unit_code;
  IF qty <> round(qty, scale) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'qty';
  END IF;
  SELECT * INTO chosen FROM public.offers WHERE id = offer AND request_id = request;
  IF NOT FOUND OR chosen.status <> 'active' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
  END IF;
  IF chosen.valid_until <= statement_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The offer has expired';
  END IF;
  SELECT * INTO chosen_version FROM public.offer_versions WHERE offer_id = offer AND version_no = chosen.current_version;
  IF chosen_version.request_revision < found_request.current_revision THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The offer answers an earlier version of the request';
  END IF;
  SELECT * INTO offer_line FROM public.offer_items WHERE offer_id = offer AND version_no = chosen.current_version AND line_no = line;
  IF NOT FOUND OR offer_line.unit_price_minor IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The offer has no price for this line';
  END IF;
  SELECT coalesce(sum(a.qty), 0) INTO taken FROM public.request_allocations a
  WHERE a.request_id = request AND a.line_no = line AND a.cancelled_at IS NULL;
  IF taken + qty > request_line.requested_qty THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The quantity exceeds what is left on the line';
  END IF;
  SELECT coalesce(sum(a.qty), 0) INTO taken FROM public.request_allocations a
  WHERE a.offer_id = offer AND a.line_no = line AND a.cancelled_at IS NULL;
  IF taken + qty > offer_line.offered_qty THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The quantity exceeds what the supplier offered';
  END IF;
  INSERT INTO public.request_allocations (request_id, revision_no, line_no, offer_id, offer_version, supplier_company_id, qty,
    unit_price_minor, line_total_minor, idempotency_key, created_by, buyer_consent_at)
  VALUES (request, found_request.current_revision, line, offer, chosen.current_version, chosen.supplier_company_id, qty,
    offer_line.unit_price_minor, round(offer_line.unit_price_minor * qty)::bigint, key, actor, statement_timestamp())
  RETURNING * INTO existing;
  RETURN public.rfq_allocation_json(existing);
END;
$$;
REVOKE ALL ON FUNCTION rfq_allocate(uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_allocate(uuid, jsonb, text) TO smpl_app;

-- The buyer cancels an active allocation of an open request, with a reason; the quantity is free again.
CREATE FUNCTION rfq_cancel_allocation(request uuid, allocation uuid, reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  found_request public.purchase_requests%ROWTYPE;
  target public.request_allocations%ROWTYPE;
BEGIN
  PERFORM public.rfq_expire_requests();
  found_request := public.rfq_lock_request(request);
  SELECT * INTO target FROM public.request_allocations WHERE id = allocation AND request_id = request;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Allocation not found';
  END IF;
  IF found_request.status NOT IN ('open', 'expired') OR target.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only an active allocation of an open request can be cancelled';
  END IF;
  IF reason IS NULL OR char_length(btrim(reason)) NOT BETWEEN 3 AND 300 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  UPDATE public.request_allocations SET cancelled_at = statement_timestamp(), cancelled_by = actor, cancel_reason = btrim(reason)
  WHERE id = allocation RETURNING * INTO target;
  RETURN public.rfq_allocation_json(target);
END;
$$;
REVOKE ALL ON FUNCTION rfq_cancel_allocation(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_cancel_allocation(uuid, uuid, text) TO smpl_app;

-- The buyer's split: each line with requested, allocated and remaining quantity, every allocation, and the cards of
-- suppliers with an active allocation (each read is logged).
CREATE FUNCTION rfq_buyer_allocations(request uuid) RETURNS jsonb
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
    PERFORM public.rfq_log_disclosure(request, buyer, supplier);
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
        'supplier', public.rfq_company_card(s.supplier_company_id)) ORDER BY s.no), '[]'::jsonb)
      FROM (SELECT DISTINCT a.offer_id, a.supplier_company_id, public.rfq_supplier_no(request, a.offer_id) AS no
            FROM public.request_allocations a WHERE a.request_id = request AND a.cancelled_at IS NULL) s));
END;
$$;
REVOKE ALL ON FUNCTION rfq_buyer_allocations(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_buyer_allocations(uuid) TO smpl_app;

-- The selected supplier reads the buyer card: after a whole-offer selection (C6) or while it has active allocations.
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
    PERFORM public.rfq_log_disclosure(request, supplier, found_request.buyer_company_id);
    RETURN jsonb_build_object('requestId', request, 'publicNo', found_request.public_no, 'title', found_request.title,
      'offerId', selection.offer_id, 'offerVersion', selection.offer_version, 'totalMinor', selection.total_minor::text,
      'currency', 'KZT', 'selectedAt', selection.selected_at, 'buyer', public.rfq_company_card(found_request.buyer_company_id));
  END IF;
  SELECT jsonb_build_object('offerId', min(a.offer_id::text)::uuid, 'totalMinor', sum(a.line_total_minor)::text,
      'selectedAt', min(a.created_at),
      'allocations', jsonb_agg(jsonb_build_object('lineNo', a.line_no, 'qty', public.rfq_qty_text(a.qty),
        'unitPriceMinor', a.unit_price_minor::text, 'lineTotalMinor', a.line_total_minor::text,
        'offerVersion', a.offer_version, 'allocatedAt', a.created_at) ORDER BY a.line_no, a.created_at))
  INTO mine
  FROM public.request_allocations a WHERE a.request_id = request AND a.supplier_company_id = supplier AND a.cancelled_at IS NULL
  HAVING count(*) > 0;
  IF mine IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Selection not found';
  END IF;
  PERFORM public.rfq_log_disclosure(request, supplier, found_request.buyer_company_id);
  RETURN jsonb_build_object('requestId', request, 'publicNo', found_request.public_no, 'title', found_request.title,
    'currency', 'KZT', 'partial', true, 'buyer', public.rfq_company_card(found_request.buyer_company_id)) || mine;
END;
$$;

-- Offer outcome: selected also by an active allocation; other_selected once the request is closed as supplier_selected
-- without this offer. While the request is open, the others see nothing.
CREATE OR REPLACE FUNCTION rfq_offer_json(offer public.offers, with_items boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', offer.id, 'requestId', offer.request_id,
    'status', CASE WHEN offer.status = 'active' AND offer.valid_until <= statement_timestamp() THEN 'expired' ELSE offer.status END,
    'outcome', CASE WHEN s.offer_id = offer.id
                      OR EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.offer_id = offer.id AND a.cancelled_at IS NULL)
                    THEN 'selected'
                    WHEN s.offer_id IS NOT NULL OR p.close_reason = 'supplier_selected' THEN 'other_selected'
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
