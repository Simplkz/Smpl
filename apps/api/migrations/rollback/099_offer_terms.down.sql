-- Takes back 099_offer_terms.sql. Warranty and payment terms of offers, refusals and the suppliers' answers about the outcome are lost;
-- offers, choices and the buyers' answers stay. Switching off (UPDATE deal_settings SET enabled = false) keeps the data. The code before TAP-106 must be running.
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
    SELECT n.*, v.request_revision, v.delivery_mode, v.delivery_cost_minor, v.lead_days, v.vat_included, v.comment,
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
      x.offered_qty, x.line_total_minor, x.is_analog, x.analog_note,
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
            'analog', c.is_analog, 'analogNote', c.analog_note, 'short', c.short, 'expired', c.expired,
            'best', c.comparable AND c.availability <> 'unavailable' AND c.unit_price_minor = b.price) ORDER BY c.supplier_no)
          FROM cells c WHERE c.line_no = l.line_no), '[]'::jsonb)
      ) ORDER BY l.line_no) FROM lines l LEFT JOIN best b ON b.line_no = l.line_no), '[]'::jsonb),
    'offers', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'supplierNo', o.supplier_no, 'supplierVerified', o.verified, 'version', o.current_version,
        'status', CASE WHEN o.expired THEN 'expired' ELSE 'active' END, 'outdated', o.outdated, 'comparable', o.comparable,
        'complete', o.complete, 'offeredLines', o.offered_lines, 'requestRevision', o.request_revision,
        'deliveryMode', o.delivery_mode, 'deliveryCostMinor', o.delivery_cost_minor::text,
        'itemsTotalMinor', o.items_total_minor::text, 'totalMinor', o.total_minor::text, 'vatIncluded', o.vat_included,
        'leadDays', o.lead_days, 'validUntil', o.valid_until, 'comment', o.comment, 'submittedAt', o.submitted_at,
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

CREATE OR REPLACE FUNCTION public.rfq_supplier_marks(request uuid, supplier uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'saved', EXISTS (SELECT 1 FROM public.saved_requests s WHERE s.company_id = supplier AND s.request_id = request),
    'answered', EXISTS (SELECT 1 FROM public.offers o WHERE o.supplier_company_id = supplier AND o.request_id = request AND o.status = 'active'));
$function$;

CREATE OR REPLACE FUNCTION public.rfq_home()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  member_role text := public.rfq_require(company, 'read');
  c public.companies%ROWTYPE;
  buys boolean;
  sells boolean;
  soon timestamptz := now() + interval '48 hours';
  buyer jsonb;
  supplier jsonb;
  todo jsonb := '[]'::jsonb;
  part jsonb;
BEGIN
  IF public.rfq_company_blocked(company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked';
  END IF;
  SELECT * INTO c FROM public.companies WHERE id = company;
  buys := c.is_buyer AND public.rfq_role_allows(member_role, 'buy');
  sells := c.is_supplier AND public.rfq_role_allows(member_role, 'sell');
  PERFORM public.rfq_expire_requests();

  IF c.is_buyer THEN
    SELECT jsonb_build_object('open', count(*) FILTER (WHERE p.status = 'open'), 'draft', count(*) FILTER (WHERE p.status = 'draft'),
      'moderation', count(*) FILTER (WHERE p.status = 'pending_moderation'), 'expired', count(*) FILTER (WHERE p.status = 'expired'),
      'offers', (SELECT count(*) FROM public.offers o JOIN public.purchase_requests q ON q.id = o.request_id
        WHERE q.buyer_company_id = company AND q.status IN ('open', 'expired') AND o.status = 'active'))
    INTO buyer FROM public.purchase_requests p WHERE p.buyer_company_id = company;
  END IF;
  IF c.is_supplier THEN
    SELECT jsonb_build_object(
      'matching', (SELECT count(*) FROM public.rfq_matching_requests(company, ARRAY['open'], NULL, 200) m
        WHERE NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.supplier_company_id = company AND o.request_id = m.id AND o.status = 'active')),
      'saved', (SELECT count(*) FROM public.saved_requests s JOIN public.purchase_requests p ON p.id = s.request_id
        WHERE s.company_id = company AND p.status = 'open' AND public.rfq_supplier_can_see(company, p)),
      'offers', (SELECT count(*) FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
        WHERE o.supplier_company_id = company AND o.status = 'active' AND p.status IN ('open', 'expired')))
    INTO supplier;
  END IF;

  IF buys THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'requestId', x.id, 'publicNo', x.public_no, 'title', x.title, 'at', x.at, 'n', x.n)), '[]'::jsonb)
    INTO part FROM (
      SELECT p.id, p.public_no, p.title, k.kind, k.n, CASE WHEN p.status = 'draft' THEN NULL ELSE p.offers_due_at END AS at
      FROM public.purchase_requests p
      CROSS JOIN LATERAL (SELECT (SELECT count(*)::integer FROM public.offers o WHERE o.request_id = p.id AND o.status = 'active') AS offers,
        (SELECT count(*)::integer FROM public.request_questions q WHERE q.request_id = p.id AND q.answer IS NULL AND q.hidden_at IS NULL) AS asked,
        EXISTS (SELECT 1 FROM public.request_selections s WHERE s.request_id = p.id)
          OR EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.request_id = p.id AND a.cancelled_at IS NULL) AS decided) f
      CROSS JOIN LATERAL (VALUES
        ('returned', p.status = 'draft' AND p.moderation_reason IS NOT NULL, NULL::integer),
        ('question', p.status = 'open' AND f.asked > 0, f.asked),
        ('decide', p.status = 'expired' AND NOT f.decided, f.offers),
        ('compare', p.status = 'open' AND f.offers > 0 AND NOT f.decided, f.offers),
        ('no_offers', p.status = 'open' AND f.offers = 0 AND p.offers_due_at < soon, NULL)) AS k (kind, applies, n)
      WHERE p.buyer_company_id = company AND p.status IN ('draft', 'open', 'expired') AND k.applies
      ORDER BY p.offers_due_at, p.id LIMIT 20) x;
    todo := todo || part;
  END IF;
  IF sells THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'requestId', x.id, 'publicNo', x.public_no, 'title', x.title, 'at', x.at, 'n', NULL)), '[]'::jsonb)
    INTO part FROM (
      -- The few requests that may call for action are found first; whether the supplier sees them is asked only about these.
      WITH near AS MATERIALIZED (SELECT i.request_id FROM public.request_invitations i WHERE i.supplier_company_id = company
        UNION SELECT s.request_id FROM public.saved_requests s WHERE s.company_id = company),
      ending AS MATERIALIZED (SELECT o.request_id, o.valid_until FROM public.offers o WHERE o.supplier_company_id = company AND o.status = 'active' AND o.valid_until < soon)
      SELECT p.id, p.public_no, p.title, p.offers_due_at AS at, CASE WHEN i.request_id IS NOT NULL THEN 'invited' ELSE 'saved_due' END AS kind
      FROM near n JOIN public.purchase_requests p ON p.id = n.request_id
      LEFT JOIN public.request_invitations i ON i.request_id = p.id AND i.supplier_company_id = company
      LEFT JOIN public.saved_requests s ON s.request_id = p.id AND s.company_id = company
      WHERE p.status = 'open' AND (i.request_id IS NOT NULL OR (s.request_id IS NOT NULL AND p.offers_due_at < soon))
        AND public.rfq_supplier_can_see(company, p)
        AND NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = p.id AND o.supplier_company_id = company)
      UNION ALL
      SELECT p.id, p.public_no, p.title, o.valid_until, 'offer_ends'
      FROM ending o JOIN public.purchase_requests p ON p.id = o.request_id
      WHERE p.status = 'open' AND public.rfq_supplier_can_see(company, p)
      ORDER BY 4, 1 LIMIT 20) x;
    todo := todo || part;
  END IF;

  RETURN jsonb_build_object('buyer', buyer, 'supplier', supplier, 'todo', todo, 'setup', jsonb_build_object(
    'contact', CASE WHEN public.legal_strict() THEN EXISTS (SELECT 1 FROM public.contact_roles r WHERE r.company_id = company AND r.status = 'CONFIRMED')
      ELSE EXISTS (SELECT 1 FROM public.company_rfq_contacts r WHERE r.company_id = company) END,
    'profile', EXISTS (SELECT 1 FROM public.supplier_categories s WHERE s.company_id = company),
    'request', EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.buyer_company_id = company AND p.status <> 'draft'),
    'offer', EXISTS (SELECT 1 FROM public.offers o WHERE o.supplier_company_id = company),
    'verification', c.verification_status));
END;
$function$;

CREATE OR REPLACE FUNCTION public.invite_board(request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE company uuid := public.invites_buyer('read');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = request AND buyer_company_id = company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  RETURN jsonb_build_object(
    'suppliers', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', c.legal_name, 'state',
        CASE WHEN EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = request AND o.supplier_company_id = s.supplier_company_id AND o.status = 'active') THEN 'answered'
             WHEN i.request_id IS NULL THEN 'none' WHEN i.viewed_at IS NOT NULL THEN 'seen' ELSE 'invited' END) ORDER BY c.legal_name, s.id), '[]'::jsonb)
      FROM public.company_suppliers s JOIN public.companies c ON c.id = s.supplier_company_id
      LEFT JOIN public.request_invitations i ON i.request_id = invite_board.request AND i.supplier_company_id = s.supplier_company_id
      WHERE s.buyer_company_id = company),
    'links', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'note', l.note, 'expiresAt', l.expires_at, 'state',
        CASE WHEN l.used_at IS NOT NULL THEN 'used' WHEN l.revoked_at IS NOT NULL THEN 'revoked' WHEN l.expires_at <= now() THEN 'expired' ELSE 'waiting' END) ORDER BY l.created_at DESC, l.id), '[]'::jsonb)
      FROM public.request_links l WHERE l.request_id = invite_board.request));
END;
$function$;

CREATE OR REPLACE FUNCTION public.disclosure_finish(disclosure uuid, outcome text, ending boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  d public.disclosures%ROWTYPE;
  company uuid;
BEGIN
  SELECT * INTO d FROM public.disclosures WHERE id = disclosure;
  company := public.disclosure_side(d);
  PERFORM 1 FROM public.purchase_requests WHERE id = d.request_id FOR UPDATE;
  IF outcome IS NOT NULL THEN
    IF outcome NOT IN ('purchased', 'not_purchased') OR company <> d.buyer_company_id OR d.opened_at IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'outcome';
    END IF;
    UPDATE public.disclosures SET self_reported = outcome, self_reported_at = now() WHERE id = d.id;
  END IF;
  IF ending THEN PERFORM public.disclosure_end(d.id, 'EXPIRED', 'closed', company); END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.disclosure_list(request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  PERFORM public.disclosures_expire(request);
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'offerId', CASE WHEN company = d.buyer_company_id THEN d.offer_id END,
      'offerNo', public.legal_offer_no(d.offer_id), 'side', CASE WHEN company = d.buyer_company_id THEN 'buyer' ELSE 'supplier' END,
      'alias', CASE WHEN company = d.buyer_company_id THEN public.disclosure_supplier_alias(d.request_id, d.offer_id) ELSE public.legal_alias(d.buyer_company_id, d.request_id) END,
      'lines', d.lines, 'status', d.status, 'requestedAt', d.requested_at, 'openedAt', d.opened_at, 'expiresAt', d.expires_at, 'endedAt', d.ended_at,
      'endReason', CASE WHEN d.end_reason IN ('time', 'closed', 'declined') THEN d.end_reason WHEN d.end_reason IS NOT NULL THEN 'revoked' END,
      'selfReported', CASE WHEN company = d.buyer_company_id THEN d.self_reported END,
      'waitingOurs', d.status = 'PENDING_CONSENT' AND EXISTS (SELECT 1 FROM public.disclosure_missing(d.id) m WHERE m.company_id = company),
      'waitingNoContact', d.status = 'PENDING_CONSENT' AND EXISTS (SELECT 1 FROM public.disclosure_missing(d.id) m WHERE m.company_id = company AND m.why = 'no_contact'),
      'waitingMe', d.status = 'PENDING_CONSENT' AND EXISTS (SELECT 1 FROM public.disclosure_missing(d.id) m WHERE m.person = me)) ORDER BY d.requested_at, d.id), '[]'::jsonb)
    FROM public.disclosures d WHERE d.request_id = request AND company IN (d.buyer_company_id, d.supplier_company_id));
END;
$function$;

CREATE OR REPLACE FUNCTION public.rfq_buyer_selection(request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.rfq_liquidity_metrics()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
$function$;

DROP TRIGGER offers_end_decline ON offers;
DROP FUNCTION deal_report(uuid, text);
DROP FUNCTION deal_mine(uuid);
DROP FUNCTION deal_result(uuid, uuid);
DROP FUNCTION decline_summary(uuid);
DROP FUNCTION offer_ends_decline();
DROP FUNCTION request_decline_undo(uuid);
DROP FUNCTION request_decline(uuid, text);
DROP FUNCTION decline_reason(uuid, uuid);
DROP FUNCTION offer_number(jsonb, text, integer, integer);
DROP FUNCTION deals_enabled();
DROP TABLE supplier_outcomes, request_declines, deal_settings;
ALTER TABLE offer_versions DROP CONSTRAINT offer_versions_prepay, DROP CONSTRAINT offer_versions_days,
  DROP COLUMN warranty_months, DROP COLUMN payment_terms, DROP COLUMN prepay_percent, DROP COLUMN payment_days;
