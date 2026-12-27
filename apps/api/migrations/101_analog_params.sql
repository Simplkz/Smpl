-- TAP-110: an equivalent is answered point by point: what the buyer asked for, does it match, the value, and the document it is
-- taken from. A point without an answer is not stored: it is "not stated", never a match. Offers made before stay as they are.
-- Works together with the terms of TAP-106 (deal_settings.enabled).
ALTER TABLE offer_items
  ADD COLUMN analog_params jsonb CHECK (jsonb_typeof(analog_params) = 'array' AND jsonb_array_length(analog_params) BETWEEN 1 AND 30),
  ADD COLUMN analog_document text CHECK (char_length(analog_document) BETWEEN 1 AND 200),
  ADD CONSTRAINT offer_items_analog_only CHECK (is_analog OR (analog_params IS NULL AND analog_document IS NULL));

-- Every point has to be a piece of what this line of the request says: an answer to other words would mislead the buyer.
CREATE FUNCTION offer_analog_params(item jsonb, specs text, field text, analog boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  point jsonb;
  asked text;
  meets boolean;
  seen text[] := '{}';
  result jsonb := '[]'::jsonb;
BEGIN
  IF item->'analogParams' IS NULL OR jsonb_typeof(item->'analogParams') = 'null' THEN RETURN NULL; END IF;
  IF NOT analog OR NOT public.deals_enabled() OR jsonb_typeof(item->'analogParams') <> 'array' OR jsonb_array_length(item->'analogParams') > 30 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field;
  END IF;
  FOR point IN SELECT value FROM jsonb_array_elements(item->'analogParams') LOOP
    asked := CASE WHEN jsonb_typeof(point) = 'object' AND jsonb_typeof(point->'asked') = 'string' THEN btrim(point->>'asked') END;
    IF asked IS NULL OR char_length(asked) NOT BETWEEN 1 AND 300 OR strpos(coalesce(specs, ''), asked) = 0 OR asked = ANY (seen)
       OR jsonb_typeof(point->'meets') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field;
    END IF;
    seen := seen || asked;
    meets := (point->'meets')::boolean;
    result := result || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('asked', asked, 'meets', meets,
      'value', public.rfq_form_text(point, 'value', field, 1, 200, NOT meets))));
  END LOOP;
  RETURN CASE WHEN jsonb_array_length(result) > 0 THEN result END;
END;
$$;
REVOKE ALL ON FUNCTION offer_analog_params(jsonb, text, text, boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.guard_restricted_text()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  field text;
  value text;
  record_text jsonb := to_jsonb(NEW);
BEGIN
  IF NOT public.legal_strict() THEN RETURN NEW; END IF;
  FOREACH field IN ARRAY TG_ARGV LOOP
    value := record_text->>field;
    IF value IS NOT NULL AND public.rfq_text_verdict(value) = 'prohibited' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', DETAIL = 'restricted',
        MESSAGE = CASE TG_TABLE_NAME WHEN 'request_items' THEN 'items.' || (record_text->>'line_no') || '.' || field
          WHEN 'offer_items' THEN 'items.' || (record_text->>'line_no') || '.'
            || CASE field WHEN 'analog_params' THEN 'analogParams' WHEN 'analog_document' THEN 'analogDocument' ELSE 'analogNote' END ELSE field END;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;

DROP TRIGGER offer_items_restricted ON offer_items;
CREATE TRIGGER offer_items_restricted BEFORE INSERT ON offer_items FOR EACH ROW EXECUTE FUNCTION guard_restricted_text('analog_note', 'analog_params', 'analog_document');

CREATE OR REPLACE FUNCTION public.rfq_submit_offer(request uuid, form jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
  params jsonb;
  document text;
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

  -- TAP-106: what is not named stays unknown (null), it is never guessed.
  IF form ?| ARRAY['warrantyMonths', 'paymentTerms', 'prepayPercent', 'paymentDays'] AND NOT public.deals_enabled() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'paymentTerms';
  END IF;
  next.warranty_months := public.offer_number(form, 'warrantyMonths', 0, 120);
  next.payment_terms := public.rfq_form_choice(form, 'paymentTerms', ARRAY['prepay', 'partial', 'on_delivery', 'postpay'], NULL);
  next.prepay_percent := public.offer_number(form, 'prepayPercent', 1, 99);
  next.payment_days := public.offer_number(form, 'paymentDays', 1, 180);
  IF (next.prepay_percent IS NOT NULL) <> (next.payment_terms IS NOT DISTINCT FROM 'partial') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'prepayPercent'; END IF;
  IF next.payment_days IS NOT NULL AND next.payment_terms IS DISTINCT FROM 'postpay' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'paymentDays'; END IF;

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
    params := public.offer_analog_params(item, wanted.specs, field || '.analogParams', analog);
    document := public.rfq_form_text(item, 'analogDocument', field || '.analogDocument', 1, 200, false);
    IF document IS NOT NULL AND NOT (analog AND public.deals_enabled()) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.analogDocument';
    END IF;
    -- The server computes the line total: unit price × quantity, rounded to a whole tiyn.
    line_total := round(price * qty);
    items_total := items_total + line_total;
    priced := priced + 1;
    lines := lines || jsonb_build_object('line', line, 'availability', availability, 'price', price, 'qty', qty,
      'total', line_total, 'analog', analog, 'note', note, 'params', params, 'document', document);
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
    line_total_minor, is_analog, analog_note, analog_params, analog_document)
  SELECT offer.id, next.version_no, (l->>'line')::integer, l->>'availability', (l->>'price')::bigint,
    (l->>'qty')::numeric, (l->>'total')::bigint, (l->>'analog')::boolean, l->>'note',
    nullif(l->'params', 'null'::jsonb), l->>'document'
  FROM jsonb_array_elements(lines) AS l;
  -- A new version also brings a withdrawn offer back.
  UPDATE public.offers SET current_version = next.version_no, valid_until = next.valid_until, status = 'active',
    withdrawn_at = NULL, updated_at = statement_timestamp()
  WHERE id = offer.id RETURNING * INTO offer;
  RETURN public.rfq_offer_json(offer, true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rfq_offer_json(offer offers, with_items boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
    'warrantyMonths', v.warranty_months, 'paymentTerms', v.payment_terms, 'prepayPercent', v.prepay_percent, 'paymentDays', v.payment_days,
    'itemsTotalMinor', v.items_total_minor::text, 'totalMinor', v.total_minor::text, 'currency', 'KZT',
    'submittedAt', v.created_at, 'firstSubmittedAt', offer.created_at, 'withdrawnAt', offer.withdrawn_at
  ) || CASE WHEN with_items THEN jsonb_build_object('items', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', x.line_no, 'availability', x.availability,
        'unitPriceMinor', x.unit_price_minor::text,
        'qty', trim(trailing '.' FROM trim(trailing '0' FROM x.offered_qty::text)),
        'lineTotalMinor', x.line_total_minor::text, 'analog', x.is_analog, 'analogNote', x.analog_note,
        'analogParams', x.analog_params, 'analogDocument', x.analog_document) ORDER BY x.line_no), '[]'::jsonb)
    FROM public.offer_items x WHERE x.offer_id = offer.id AND x.version_no = v.version_no)) ELSE '{}'::jsonb END
  FROM public.offer_versions v JOIN public.purchase_requests p ON p.id = offer.request_id
  LEFT JOIN public.request_selections s ON s.request_id = offer.request_id
  WHERE v.offer_id = offer.id AND v.version_no = offer.current_version;
$function$;

CREATE OR REPLACE FUNCTION public.rfq_buyer_comparison(request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  found_request public.purchase_requests%ROWTYPE;
  revision public.request_revisions%ROWTYPE;
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  SELECT * INTO revision FROM public.request_revisions
  WHERE request_id = request AND revision_no = found_request.current_revision;

  WITH numbered AS (
    SELECT o.id, o.status, o.current_version, o.valid_until, c.verification_status = 'approved' AS verified,
      row_number() OVER (ORDER BY o.created_at, o.id) AS supplier_no
    FROM public.offers o JOIN public.companies c ON c.id = o.supplier_company_id
    WHERE o.request_id = request
  ), active AS (
    SELECT n.*, v.request_revision, v.delivery_mode, v.delivery_cost_minor, v.lead_days, v.vat_included, v.comment, v.warranty_months, v.payment_terms, v.prepay_percent, v.payment_days,
      v.items_total_minor, v.total_minor, v.created_at AS submitted_at,
      n.valid_until <= statement_timestamp() AS expired,
      v.request_revision < found_request.current_revision AS outdated
    FROM numbered n JOIN public.offer_versions v ON v.offer_id = n.id AND v.version_no = n.current_version
    WHERE n.status = 'active'
  ), lines AS (
    SELECT * FROM public.request_items WHERE request_id = request AND revision_no = revision.revision_no
  ), cells AS (
    -- Outdated offers answer other lines: they are listed with their totals but not placed in the line table.
    SELECT a.supplier_no, a.expired, NOT a.expired AS comparable, x.line_no, x.availability, x.unit_price_minor,
      x.offered_qty, x.line_total_minor, x.is_analog, x.analog_note, x.analog_params, x.analog_document,
      x.availability <> 'unavailable' AND x.offered_qty < l.requested_qty AS short
    FROM active a
    JOIN public.offer_items x ON x.offer_id = a.id AND x.version_no = a.current_version
    JOIN lines l ON l.line_no = x.line_no
    WHERE NOT a.outdated
  ), best AS (
    SELECT line_no, min(unit_price_minor) AS price FROM cells
    WHERE comparable AND availability <> 'unavailable' GROUP BY line_no
  ), coverage AS (
    SELECT supplier_no, count(*) FILTER (WHERE availability <> 'unavailable') AS offered,
      count(*) FILTER (WHERE availability <> 'unavailable' AND NOT short) AS full_lines
    FROM cells GROUP BY supplier_no
  ), offers AS (
    SELECT a.*, NOT a.expired AND NOT a.outdated AS comparable,
      CASE WHEN a.outdated THEN NULL ELSE coalesce(cv.full_lines, 0) = (SELECT count(*) FROM lines) END AS complete,
      CASE WHEN a.outdated THEN NULL ELSE coalesce(cv.offered, 0) END AS offered_lines
    FROM active a LEFT JOIN coverage cv ON cv.supplier_no = a.supplier_no
  ), marks AS (
    SELECT (SELECT min(total_minor) FROM offers WHERE comparable AND complete) AS lowest_total,
      (SELECT min(lead_days) FROM offers WHERE comparable) AS fastest
  )
  SELECT jsonb_build_object(
    'request', jsonb_build_object('id', found_request.id, 'publicNo', found_request.public_no, 'title', found_request.title,
      'status', found_request.status, 'revision', found_request.current_revision, 'offersDueAt', found_request.offers_due_at,
      'vatRequired', revision.vat_required, 'deliveryMode', revision.delivery_mode, 'partialAllowed', revision.partial_allowed,
      'lineCount', (SELECT count(*) FROM lines)),
    'currency', 'KZT',
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'lineNo', l.line_no, 'name', l.name, 'brand', l.brand, 'model', l.model, 'unit', l.unit_code,
        'qty', trim(trailing '.' FROM trim(trailing '0' FROM l.requested_qty::text)), 'analogsAllowed', l.analogs_allowed,
        'bestUnitPriceMinor', b.price::text,
        'offers', coalesce((SELECT jsonb_agg(jsonb_build_object(
            'supplierNo', c.supplier_no, 'availability', c.availability, 'unitPriceMinor', c.unit_price_minor::text,
            'qty', trim(trailing '.' FROM trim(trailing '0' FROM c.offered_qty::text)), 'lineTotalMinor', c.line_total_minor::text,
            'analog', c.is_analog, 'analogNote', c.analog_note,
            'analogParams', c.analog_params, 'analogDocument', c.analog_document, 'short', c.short, 'expired', c.expired,
            'best', c.comparable AND c.availability <> 'unavailable' AND c.unit_price_minor = b.price) ORDER BY c.supplier_no)
          FROM cells c WHERE c.line_no = l.line_no), '[]'::jsonb)
      ) ORDER BY l.line_no) FROM lines l LEFT JOIN best b ON b.line_no = l.line_no), '[]'::jsonb),
    'offers', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'supplierNo', o.supplier_no, 'supplierVerified', o.verified, 'version', o.current_version,
        'status', CASE WHEN o.expired THEN 'expired' ELSE 'active' END, 'outdated', o.outdated, 'comparable', o.comparable,
        'complete', o.complete, 'offeredLines', o.offered_lines, 'requestRevision', o.request_revision,
        'deliveryMode', o.delivery_mode, 'deliveryCostMinor', o.delivery_cost_minor::text,
        'itemsTotalMinor', o.items_total_minor::text, 'totalMinor', o.total_minor::text, 'vatIncluded', o.vat_included,
        'leadDays', o.lead_days, 'validUntil', o.valid_until, 'comment', o.comment,
        'warrantyMonths', o.warranty_months, 'paymentTerms', o.payment_terms, 'prepayPercent', o.prepay_percent, 'paymentDays', o.payment_days, 'submittedAt', o.submitted_at,
        'lowestTotal', o.comparable AND o.complete AND o.total_minor = m.lowest_total,
        'fastest', o.comparable AND o.lead_days = m.fastest) ORDER BY o.supplier_no)
      FROM offers o CROSS JOIN marks m), '[]'::jsonb),
    'summary', (SELECT jsonb_build_object('offers', count(*), 'comparable', count(*) FILTER (WHERE comparable),
        'complete', count(*) FILTER (WHERE comparable AND complete), 'outdated', count(*) FILTER (WHERE outdated),
        'expired', count(*) FILTER (WHERE expired),
        'lowestCompleteTotalMinor', (SELECT lowest_total::text FROM marks), 'shortestLeadDays', (SELECT fastest FROM marks))
      FROM offers)
  ) INTO result;
  RETURN result;
END;
$function$;
