-- C4 / TAP-027: supplier offers on open requests (P0-core).
-- One offer per supplier company and request. Every submission is a new immutable version that answers the current
-- request revision line by line: unit price, quantity, availability, analog, plus lead time, delivery, VAT and how long
-- the offer is valid. The server computes every amount in tiyn. An offer can be withdrawn and submitted again; past
-- its validity it reads as expired. A supplier reads only its own offers; the buyer reads the offers on its requests
-- through a function, without the supplier company (contacts are exchanged only after a choice, C6).
-- Errors: SM140 field, SM142 not found, SM145 not a supplier, SM147 the offer is not accepted now.

CREATE TABLE offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES purchase_requests (id),
  supplier_company_id uuid NOT NULL REFERENCES companies (id),
  created_by uuid NOT NULL REFERENCES users (id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn')),
  current_version integer NOT NULL CHECK (current_version BETWEEN 1 AND 20),
  valid_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  UNIQUE (request_id, supplier_company_id),
  CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL))
);
CREATE INDEX offers_supplier ON offers (supplier_company_id, updated_at DESC);

CREATE TABLE offer_versions (
  offer_id uuid NOT NULL REFERENCES offers (id),
  version_no integer NOT NULL CHECK (version_no BETWEEN 1 AND 20),
  request_revision integer NOT NULL CHECK (request_revision > 0),
  delivery_mode text NOT NULL CHECK (delivery_mode IN ('delivery', 'pickup')),
  delivery_cost_minor bigint NOT NULL CHECK (delivery_cost_minor >= 0),
  lead_days integer NOT NULL CHECK (lead_days BETWEEN 0 AND 365),
  vat_included boolean NOT NULL,
  valid_until timestamptz NOT NULL,
  comment text CHECK (char_length(comment) BETWEEN 1 AND 1000),
  items_total_minor bigint NOT NULL CHECK (items_total_minor > 0),
  total_minor bigint NOT NULL CHECK (total_minor = items_total_minor + delivery_cost_minor AND total_minor < 1000000000000000),
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (offer_id, version_no),
  CHECK (delivery_mode = 'delivery' OR delivery_cost_minor = 0)
);

CREATE TABLE offer_items (
  offer_id uuid NOT NULL,
  version_no integer NOT NULL,
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 50),
  availability text NOT NULL CHECK (availability IN ('in_stock', 'to_order', 'unavailable')),
  unit_price_minor bigint CHECK (unit_price_minor > 0),
  offered_qty numeric(18, 3) CHECK (offered_qty > 0),
  line_total_minor bigint NOT NULL CHECK (line_total_minor >= 0),
  is_analog boolean NOT NULL DEFAULT false,
  analog_note text CHECK (char_length(analog_note) BETWEEN 1 AND 300),
  PRIMARY KEY (offer_id, version_no, line_no),
  FOREIGN KEY (offer_id, version_no) REFERENCES offer_versions (offer_id, version_no),
  CHECK ((availability = 'unavailable') = (unit_price_minor IS NULL AND offered_qty IS NULL)),
  CHECK (availability <> 'unavailable' OR (line_total_minor = 0 AND NOT is_analog)),
  CHECK (is_analog OR analog_note IS NULL)
);

-- Versions and their lines are never changed or removed: a change is a new version.
CREATE FUNCTION guard_offer_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Offer versions cannot be changed';
END;
$$;
CREATE TRIGGER offer_versions_immutable BEFORE UPDATE OR DELETE ON offer_versions
  FOR EACH ROW EXECUTE FUNCTION guard_offer_history();
CREATE TRIGGER offer_items_immutable BEFORE UPDATE OR DELETE ON offer_items
  FOR EACH ROW EXECUTE FUNCTION guard_offer_history();

-- Row-level security: the owner role works through the functions below; a supplier reads only its own offers.
-- The buyer has no direct access: it reads through rfq_buyer_offers, which leaves out the supplier company.
ALTER TABLE offers ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE offer_versions ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE offer_items ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON offers, offer_versions, offer_items FROM PUBLIC, smpl_app;
CREATE POLICY offer_owner ON offers TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY offer_owner ON offer_versions TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY offer_owner ON offer_items TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY offer_supplier_read ON offers FOR SELECT TO smpl_app
  USING (public.rfq_company_role(supplier_company_id) IS NOT NULL);
CREATE POLICY offer_supplier_read ON offer_versions FOR SELECT TO smpl_app
  USING (EXISTS (SELECT 1 FROM offers o WHERE o.id = offer_id));
CREATE POLICY offer_supplier_read ON offer_items FOR SELECT TO smpl_app
  USING (EXISTS (SELECT 1 FROM offers o WHERE o.id = offer_id));
GRANT SELECT ON offers, offer_versions, offer_items TO smpl_app;

-- May this supplier see the request: invited to it, or the request is in the feed and suits the supplier (C3).
CREATE FUNCTION rfq_supplier_can_see(supplier uuid, request public.purchase_requests) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT request.buyer_company_id <> supplier AND (
    EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = request.id AND i.supplier_company_id = supplier)
    OR (request.visibility = 'feed' AND public.rfq_request_matches(supplier, request)));
$$;
REVOKE ALL ON FUNCTION rfq_supplier_can_see(uuid, public.purchase_requests) FROM PUBLIC;

-- A money amount in tiyn from a form: a string of digits.
CREATE FUNCTION rfq_form_money(form jsonb, key text, field text, minimum bigint) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF jsonb_typeof(form->key) IS DISTINCT FROM 'string' OR form->>key !~ '^(0|[1-9]\d{0,13})$'
     OR (form->>key)::bigint < minimum THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field;
  END IF;
  RETURN (form->>key)::bigint;
END;
$$;
REVOKE ALL ON FUNCTION rfq_form_money(jsonb, text, text, bigint) FROM PUBLIC;

-- One offer as JSON. Totals are as stored (computed when submitted). 'expired' when past its validity.
CREATE FUNCTION rfq_offer_json(offer public.offers, with_items boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', offer.id, 'requestId', offer.request_id,
    'status', CASE WHEN offer.status = 'active' AND offer.valid_until <= statement_timestamp() THEN 'expired' ELSE offer.status END,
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
  WHERE v.offer_id = offer.id AND v.version_no = offer.current_version;
$$;
REVOKE ALL ON FUNCTION rfq_offer_json(public.offers, boolean) FROM PUBLIC;

-- Submits an offer (first version) or a new version of it. Returns the offer as JSON with its lines.
CREATE FUNCTION rfq_submit_offer(request uuid, form jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  supplier uuid := public.rfq_supplier_company();
  found_request public.purchase_requests%ROWTYPE;
  revision public.request_revisions%ROWTYPE;
  offer public.offers%ROWTYPE;
  next public.offer_versions%ROWTYPE;
  wanted public.request_items%ROWTYPE;
  unit public.rfq_units%ROWTYPE;
  item jsonb;
  lines jsonb := '[]'::jsonb;
  seen integer[] := '{}';
  line integer;
  field text;
  availability text;
  price bigint;
  qty_text text;
  qty numeric;
  line_total numeric;
  analog boolean;
  note text;
  priced integer := 0;
  items_total numeric := 0;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request FOR SHARE;
  IF NOT FOUND OR found_request.status NOT IN ('open', 'expired', 'closed', 'cancelled')
     OR NOT public.rfq_supplier_can_see(supplier, found_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  IF found_request.status <> 'open' OR found_request.offers_due_at <= statement_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The request no longer takes offers';
  END IF;
  IF form IS NULL OR jsonb_typeof(form) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  SELECT * INTO revision FROM public.request_revisions
  WHERE request_id = request AND revision_no = found_request.current_revision;

  next.request_revision := revision.revision_no;
  next.delivery_mode := public.rfq_form_choice(form, 'deliveryMode', ARRAY['delivery', 'pickup'], NULL);
  IF next.delivery_mode IS NULL
     OR (revision.delivery_mode = 'to_buyer' AND next.delivery_mode <> 'delivery')
     OR (revision.delivery_mode = 'pickup' AND next.delivery_mode <> 'pickup') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'deliveryMode';
  END IF;
  next.delivery_cost_minor := CASE
    WHEN form->'deliveryCostMinor' IS NULL OR jsonb_typeof(form->'deliveryCostMinor') = 'null' THEN 0
    ELSE public.rfq_form_money(form, 'deliveryCostMinor', 'deliveryCostMinor', 0) END;
  IF next.delivery_mode = 'pickup' AND next.delivery_cost_minor <> 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'deliveryCostMinor';
  END IF;
  IF jsonb_typeof(form->'leadDays') IS DISTINCT FROM 'number' OR form->>'leadDays' !~ '^\d{1,3}$'
     OR (form->>'leadDays')::integer > 365 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'leadDays';
  END IF;
  next.lead_days := (form->>'leadDays')::integer;
  IF jsonb_typeof(form->'vatIncluded') IS DISTINCT FROM 'boolean'
     OR (revision.vat_required AND NOT (form->'vatIncluded')::boolean) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'vatIncluded';
  END IF;
  next.vat_included := (form->'vatIncluded')::boolean;
  -- Valid at least until offers are due (so the buyer can compare) and at most 90 days.
  IF jsonb_typeof(form->'validUntil') IS DISTINCT FROM 'string'
     OR form->>'validUntil' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$'
     OR pg_input_is_valid(form->>'validUntil', 'timestamptz') IS NOT TRUE
     OR (form->>'validUntil')::timestamptz < found_request.offers_due_at
     OR (form->>'validUntil')::timestamptz > statement_timestamp() + interval '90 days' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'validUntil';
  END IF;
  next.valid_until := (form->>'validUntil')::timestamptz;
  next.comment := public.rfq_form_text(form, 'comment', 'comment', 1, 1000, false);

  -- Every line of the current request revision is answered exactly once.
  IF jsonb_typeof(form->'items') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(form->'items') LOOP
    IF jsonb_typeof(item) <> 'object' OR jsonb_typeof(item->'lineNo') IS DISTINCT FROM 'number'
       OR item->>'lineNo' !~ '^\d{1,2}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items';
    END IF;
    line := (item->>'lineNo')::integer;
    field := 'items.' || line;
    SELECT * INTO wanted FROM public.request_items
    WHERE request_id = request AND revision_no = revision.revision_no AND line_no = line;
    IF NOT FOUND OR line = ANY (seen) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field;
    END IF;
    seen := seen || line;
    availability := CASE WHEN jsonb_typeof(item->'availability') = 'string' THEN item->>'availability' END;
    IF availability IS NULL OR availability NOT IN ('in_stock', 'to_order', 'unavailable') THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.availability';
    END IF;
    IF availability = 'unavailable' THEN
      IF NOT revision.partial_allowed THEN
        RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.availability', DETAIL = 'partial_not_allowed';
      END IF;
      lines := lines || jsonb_build_object('line', line, 'availability', availability, 'total', 0, 'analog', false);
      CONTINUE;
    END IF;
    price := public.rfq_form_money(item, 'unitPriceMinor', field || '.unitPriceMinor', 1);
    SELECT * INTO unit FROM public.rfq_units WHERE code = wanted.unit_code;
    IF item->'qty' IS NULL OR jsonb_typeof(item->'qty') = 'null' THEN
      qty := wanted.requested_qty;
    ELSE
      qty_text := CASE WHEN jsonb_typeof(item->'qty') IN ('string', 'number') THEN item->>'qty' END;
      IF qty_text IS NULL OR qty_text !~ '^\d{1,12}(\.\d{1,3})?$' THEN
        RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.qty';
      END IF;
      qty := qty_text::numeric;
      IF qty <= 0 OR qty <> round(qty, unit.scale) THEN
        RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.qty';
      END IF;
      IF NOT revision.partial_allowed AND qty < wanted.requested_qty THEN
        RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.qty', DETAIL = 'partial_not_allowed';
      END IF;
    END IF;
    analog := public.rfq_form_flag(item, 'analog', field || '.analog', false);
    IF analog AND NOT wanted.analogs_allowed THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.analog', DETAIL = 'analogs_not_allowed';
    END IF;
    note := public.rfq_form_text(item, 'analogNote', field || '.analogNote', 1, 300, analog);
    IF NOT analog AND note IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.analogNote';
    END IF;
    -- The server computes the line total: unit price × quantity, rounded to a whole tiyn.
    line_total := round(price * qty);
    items_total := items_total + line_total;
    priced := priced + 1;
    lines := lines || jsonb_build_object('line', line, 'availability', availability, 'price', price, 'qty', qty,
      'total', line_total, 'analog', analog, 'note', note);
  END LOOP;
  IF cardinality(seen) <> (SELECT count(*) FROM public.request_items
                           WHERE request_id = request AND revision_no = revision.revision_no) OR priced = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items';
  END IF;
  IF items_total + next.delivery_cost_minor >= 1000000000000000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items', DETAIL = 'too_large';
  END IF;
  next.items_total_minor := items_total::bigint;
  next.total_minor := next.items_total_minor + next.delivery_cost_minor;

  SELECT * INTO offer FROM public.offers WHERE request_id = request AND supplier_company_id = supplier FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.offers (request_id, supplier_company_id, created_by, current_version, valid_until)
    VALUES (request, supplier, actor, 1, next.valid_until) RETURNING * INTO offer;
    next.version_no := 1;
  ELSE
    IF offer.current_version >= 20 THEN
      RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Too many versions of this offer';
    END IF;
    next.version_no := offer.current_version + 1;
  END IF;
  next.offer_id := offer.id;
  next.created_by := actor;
  next.created_at := statement_timestamp();
  INSERT INTO public.offer_versions SELECT next.*;
  INSERT INTO public.offer_items (offer_id, version_no, line_no, availability, unit_price_minor, offered_qty,
    line_total_minor, is_analog, analog_note)
  SELECT offer.id, next.version_no, (l->>'line')::integer, l->>'availability', (l->>'price')::bigint,
    (l->>'qty')::numeric, (l->>'total')::bigint, (l->>'analog')::boolean, l->>'note'
  FROM jsonb_array_elements(lines) AS l;
  -- A new version also brings a withdrawn offer back.
  UPDATE public.offers SET current_version = next.version_no, valid_until = next.valid_until, status = 'active',
    withdrawn_at = NULL, updated_at = statement_timestamp()
  WHERE id = offer.id RETURNING * INTO offer;
  RETURN public.rfq_offer_json(offer, true);
END;
$$;
REVOKE ALL ON FUNCTION rfq_submit_offer(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_submit_offer(uuid, jsonb) TO smpl_app;

-- Withdraws the supplier's offer while the request is open or waiting for a choice.
CREATE FUNCTION rfq_withdraw_offer(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  offer public.offers%ROWTYPE;
  request_status text;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO offer FROM public.offers WHERE request_id = request AND supplier_company_id = supplier FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
  END IF;
  SELECT status INTO request_status FROM public.purchase_requests WHERE id = request;
  IF offer.status <> 'active' OR request_status NOT IN ('open', 'expired') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The offer cannot be withdrawn now';
  END IF;
  UPDATE public.offers SET status = 'withdrawn', withdrawn_at = statement_timestamp(), updated_at = statement_timestamp()
  WHERE id = offer.id RETURNING * INTO offer;
  RETURN public.rfq_offer_json(offer, true);
END;
$$;
REVOKE ALL ON FUNCTION rfq_withdraw_offer(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_withdraw_offer(uuid) TO smpl_app;

-- The supplier's own offer on a request, with the list of its versions (totals only).
CREATE FUNCTION rfq_supplier_offer(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  offer public.offers%ROWTYPE;
BEGIN
  SELECT * INTO offer FROM public.offers WHERE request_id = request AND supplier_company_id = supplier;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
  END IF;
  RETURN public.rfq_offer_json(offer, true) || jsonb_build_object('versions', (
    SELECT jsonb_agg(jsonb_build_object('version', v.version_no, 'requestRevision', v.request_revision,
      'totalMinor', v.total_minor::text, 'validUntil', v.valid_until, 'submittedAt', v.created_at) ORDER BY v.version_no)
    FROM public.offer_versions v WHERE v.offer_id = offer.id));
END;
$$;
REVOKE ALL ON FUNCTION rfq_supplier_offer(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_supplier_offer(uuid) TO smpl_app;

-- The supplier's offers, newest first, with the request number and title (never the buyer).
CREATE FUNCTION rfq_supplier_offers() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT coalesce(jsonb_agg(public.rfq_offer_json(o.offer_row, false)
      || jsonb_build_object('publicNo', p.public_no, 'title', p.title, 'requestStatus', p.status)
      ORDER BY o.updated_at DESC, o.id), '[]'::jsonb)
  INTO result
  FROM (SELECT x AS offer_row, x.id, x.request_id, x.updated_at FROM public.offers x
        WHERE x.supplier_company_id = supplier ORDER BY x.updated_at DESC, x.id LIMIT 200) AS o
  JOIN public.purchase_requests p ON p.id = o.request_id;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION rfq_supplier_offers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_supplier_offers() TO smpl_app;

-- The buyer reads the offers on its request: withdrawn offers are left out, and suppliers are numbered in the
-- order of their first offer, without the company (contacts come after a choice, C6).
CREATE FUNCTION rfq_buyer_offers(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  SELECT coalesce(jsonb_agg(public.rfq_offer_json(n.offer_row, true)
      || jsonb_build_object('supplierNo', n.supplier_no, 'supplierVerified', n.verified) ORDER BY n.supplier_no), '[]'::jsonb)
  INTO result
  FROM (
    SELECT o AS offer_row, o.status, row_number() OVER (ORDER BY o.created_at, o.id) AS supplier_no,
      c.verification_status = 'approved' AS verified
    FROM public.offers o JOIN public.companies c ON c.id = o.supplier_company_id
    WHERE o.request_id = request
  ) AS n
  WHERE n.status = 'active';
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION rfq_buyer_offers(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_buyer_offers(uuid) TO smpl_app;
