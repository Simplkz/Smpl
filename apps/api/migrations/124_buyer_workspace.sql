-- TAP-187 (ADR 0024): the detailed request. What the buyer asks of the warranty, the documents and the supplier, what matters in the
-- comparison, files with the request, who is responsible for it, favourite suppliers and the goods a company asked for before.
ALTER TABLE request_revisions
  ADD COLUMN warranty_months integer CHECK (warranty_months BETWEEN 1 AND 120),
  ADD COLUMN documents text[] CHECK (cardinality(documents) BETWEEN 1 AND 5 AND documents <@ ARRAY['certificate', 'passport', 'manual', 'test_report', 'warranty_card']),
  ADD COLUMN supplier_needs text CHECK (char_length(supplier_needs) BETWEEN 1 AND 1000),
  ADD COLUMN criteria text[] CHECK (cardinality(criteria) BETWEEN 1 AND 5 AND criteria <@ ARRAY['price', 'lead', 'payment', 'warranty', 'completeness']);
DROP TRIGGER request_revisions_restricted ON request_revisions;
CREATE TRIGGER request_revisions_restricted BEFORE INSERT ON request_revisions FOR EACH ROW EXECUTE FUNCTION guard_restricted_text('title', 'description', 'supplier_needs');
ALTER TABLE purchase_requests ADD COLUMN responsible uuid REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE company_suppliers ADD COLUMN favourite boolean NOT NULL DEFAULT false;

-- Files are added while the request is a draft and stay as they are after it is sent: what suppliers answered to does not change behind their backs.
CREATE TABLE request_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  type text NOT NULL CHECK (type IN ('pdf', 'xlsx', 'csv', 'docx', 'image')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 4194304),
  digest bytea NOT NULL CHECK (octet_length(digest) = 32),
  added_by uuid NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  UNIQUE (request_id, digest)
);
ALTER TABLE request_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE request_files FORCE ROW LEVEL SECURITY;
CREATE POLICY request_files_owner ON request_files TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON request_files FROM PUBLIC;

CREATE FUNCTION request_number(form jsonb, key text, low integer, high integer) RETURNS integer
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF form->key IS NULL OR jsonb_typeof(form->key) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(form->key) <> 'number' OR form->>key !~ '^\d{1,4}$' OR (form->>key)::integer NOT BETWEEN low AND high THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = key;
  END IF;
  RETURN (form->>key)::integer;
END;
$$;

/* What matters in the comparison, the most important first: the order is the buyer's. */
CREATE FUNCTION request_criteria(form jsonb) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE given jsonb := form->'criteria';
BEGIN
  IF given IS NULL OR jsonb_typeof(given) = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(given) <> 'array' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'criteria'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(given) AS x WHERE jsonb_typeof(x) <> 'string' OR NOT (x #>> '{}') = ANY (ARRAY['price', 'lead', 'payment', 'warranty', 'completeness']))
     OR (SELECT count(*) <> count(DISTINCT x) FROM jsonb_array_elements(given) AS x) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'criteria';
  END IF;
  RETURN (SELECT array_agg(x #>> '{}' ORDER BY n) FROM jsonb_array_elements(given) WITH ORDINALITY AS u(x, n));
END;
$$;

CREATE FUNCTION request_files_json(request uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'type', f.type, 'size', octet_length(f.content)) ORDER BY f.added_at, f.id), '[]'::jsonb)
  FROM public.request_files f WHERE f.request_id = request
$$;

CREATE OR REPLACE FUNCTION rfq_write_revision(request uuid, revision integer, form jsonb, actor uuid, submitted boolean)
RETURNS public.request_revisions
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  result public.request_revisions%ROWTYPE;
  item jsonb;
  line integer := 0;
  unit public.rfq_units%ROWTYPE;
  qty_text text;
  qty numeric;
  field text;
BEGIN
  result.request_id := request;
  result.revision_no := revision;
  result.title := public.rfq_form_text(form, 'title', 'title', 3, 200, true);
  result.description := public.rfq_form_text(form, 'description', 'description', 1, 4000, false);
  IF jsonb_typeof(form->'neededBy') IS DISTINCT FROM 'string' OR form->>'neededBy' !~ '^\d{4}-\d{2}-\d{2}$'
     OR pg_input_is_valid(form->>'neededBy', 'date') IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'neededBy';
  END IF;
  result.needed_by := (form->>'neededBy')::date;
  IF jsonb_typeof(form->'offersDueAt') IS DISTINCT FROM 'string'
     OR form->>'offersDueAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$'
     OR pg_input_is_valid(form->>'offersDueAt', 'timestamptz') IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'offersDueAt';
  END IF;
  result.offers_due_at := (form->>'offersDueAt')::timestamptz;
  PERFORM public.rfq_check_dates(result.needed_by, result.offers_due_at);
  IF form->'budgetMinor' IS NOT NULL AND jsonb_typeof(form->'budgetMinor') <> 'null' THEN
    IF jsonb_typeof(form->'budgetMinor') <> 'string' OR form->>'budgetMinor' !~ '^[1-9]\d{0,14}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'budgetMinor';
    END IF;
    result.budget_minor := (form->>'budgetMinor')::bigint;
  END IF;
  result.budget_visible := public.rfq_form_flag(form, 'budgetVisible', 'budgetVisible', false);
  IF result.budget_minor IS NULL AND result.budget_visible THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'budgetVisible';
  END IF;
  result.payment_terms := public.rfq_form_choice(form, 'paymentTerms', ARRAY['prepay', 'postpay', 'on_delivery', 'any'], 'any');
  result.vat_required := public.rfq_form_flag(form, 'vatRequired', 'vatRequired', false);
  result.delivery_mode := public.rfq_form_choice(form, 'deliveryMode', ARRAY['to_buyer', 'pickup', 'any'], 'any');
  result.partial_allowed := public.rfq_form_flag(form, 'partialAllowed', 'partialAllowed', true);
  -- TAP-187: what is asked of the answer and of the supplier. Not named stays null and is shown so.
  result.warranty_months := public.request_number(form, 'warrantyMonths', 1, 120);
  result.documents := public.offer_documents(form);
  result.supplier_needs := public.rfq_form_text(form, 'supplierNeeds', 'supplierNeeds', 1, 1000, false);
  result.criteria := public.request_criteria(form);
  result.created_by := actor;
  result.created_at := statement_timestamp();
  -- Inserted as a draft; marked submitted after its items are in, so the guard lets the items in.
  INSERT INTO public.request_revisions SELECT result.*;

  IF jsonb_typeof(form->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(form->'items') NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(form->'items') LOOP
    line := line + 1;
    field := 'items.' || line;
    IF jsonb_typeof(item) <> 'object' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field;
    END IF;
    SELECT * INTO unit FROM public.rfq_units WHERE code = item->>'unit' AND jsonb_typeof(item->'unit') = 'string';
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.unit';
    END IF;
    qty_text := CASE WHEN jsonb_typeof(item->'qty') IN ('string', 'number') THEN item->>'qty' END;
    IF qty_text IS NULL OR qty_text !~ '^\d{1,12}(\.\d{1,3})?$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.qty';
    END IF;
    qty := qty_text::numeric;
    IF qty <= 0 OR qty <> round(qty, unit.scale) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.qty';
    END IF;
    INSERT INTO public.request_items (request_id, revision_no, line_no, name, brand, model, specs, requested_qty, unit_code, analogs_allowed)
    VALUES (request, revision, line,
      public.rfq_form_text(item, 'name', field || '.name', 2, 200, true),
      public.rfq_form_text(item, 'brand', field || '.brand', 1, 100, false),
      public.rfq_form_text(item, 'model', field || '.model', 1, 100, false),
      public.rfq_form_text(item, 'specs', field || '.specs', 1, 1000, false),
      qty, unit.code, public.rfq_form_flag(item, 'analogsAllowed', field || '.analogsAllowed', true));
  END LOOP;
  IF submitted THEN
    result.submitted_at := statement_timestamp();
    UPDATE public.request_revisions SET submitted_at = result.submitted_at WHERE request_id = request AND revision_no = revision;
  END IF;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION rfq_next_status(request public.purchase_requests, revision integer) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rfq_categories WHERE code = request.category_code AND active) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categoryCode', DETAIL = 'restricted';
  END IF;
  IF public.legal_strict() AND NOT EXISTS (SELECT 1 FROM public.user_channels WHERE channel = 'phone'
      AND user_id = nullif(current_setting('smpl.user_id', true), '')::uuid) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'PHONE_REQUIRED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = request.buyer_company_id AND verification_status = 'approved') THEN
    RETURN 'pending_moderation';
  END IF;
  -- A file is not read by the filter of contacts, so a person looks at it first.
  IF EXISTS (SELECT 1 FROM public.request_files f WHERE f.request_id = request.id AND f.approved_at IS NULL) THEN
    RETURN 'pending_moderation';
  END IF;
  IF public.legal_strict() AND (
      (SELECT public.rfq_text_verdict(concat_ws(' ', r.title, r.description, r.supplier_needs)) FROM public.request_revisions r WHERE r.request_id = request.id AND r.revision_no = revision) <> 'ok'
      OR EXISTS (SELECT 1 FROM public.request_items i WHERE i.request_id = request.id AND i.revision_no = revision
        AND public.rfq_text_verdict(concat_ws(' ', i.name, i.brand, i.model, i.specs)) <> 'ok')) THEN
    RETURN 'pending_moderation';
  END IF;
  RETURN 'open';
END;
$$;

CREATE OR REPLACE FUNCTION rfq_moderation_queue() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  queue jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(entry ORDER BY updated_at, id), '[]'::jsonb) INTO queue
  FROM (
    SELECT p.updated_at, p.id, jsonb_build_object(
      'id', p.id, 'publicNo', p.public_no, 'status', p.status, 'company', c.legal_name,
      'companyVerification', c.verification_status, 'categoryCode', p.category_code, 'cityCode', p.city_code,
      'title', r.title, 'description', r.description, 'neededBy', r.needed_by, 'offersDueAt', r.offers_due_at,
      'revision', r.revision_no, 'submittedAt', r.submitted_at, 'supplierNeeds', r.supplier_needs, 'files', public.request_files_json(p.id),
      'items', (SELECT jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'name', i.name, 'brand', i.brand, 'model', i.model,
                  'specs', i.specs, 'qty', i.requested_qty::text, 'unit', i.unit_code) ORDER BY i.line_no)
                FROM public.request_items i WHERE i.request_id = p.id AND i.revision_no = p.current_revision)
    ) AS entry
    FROM public.purchase_requests p
    JOIN public.companies c ON c.id = p.buyer_company_id
    JOIN public.request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision
    WHERE p.status = 'pending_moderation'
      AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = p.buyer_company_id AND m.user_id = moderator)
    ORDER BY p.updated_at, p.id
    LIMIT 100
  ) AS waiting;
  RETURN queue;
END;
$$;

CREATE OR REPLACE FUNCTION rfq_moderate_request(request uuid, decision text, reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  current_request public.purchase_requests%ROWTYPE;
  next_status text;
  clean_reason text := nullif(btrim(coalesce(reason, '')), '');
BEGIN
  IF decision IS NULL OR decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision';
  END IF;
  IF decision = 'reject' AND (clean_reason IS NULL OR char_length(clean_reason) NOT BETWEEN 3 AND 500) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  SELECT * INTO current_request FROM public.purchase_requests WHERE id = request FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.company_members
                          WHERE company_id = current_request.buyer_company_id AND user_id = moderator) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  IF current_request.status <> 'pending_moderation' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The request is not waiting for moderation';
  END IF;
  next_status := CASE WHEN decision = 'approve' THEN 'open' ELSE 'draft' END;
  UPDATE public.purchase_requests
  SET status = next_status, updated_at = statement_timestamp(),
      moderation_reason = CASE WHEN decision = 'reject' THEN clean_reason END,
      published_at = CASE WHEN decision = 'approve' THEN coalesce(published_at, statement_timestamp()) ELSE published_at END
  WHERE id = request;
  IF decision = 'approve' THEN UPDATE public.request_files SET approved_at = statement_timestamp() WHERE request_id = request AND approved_at IS NULL; END IF;
  PERFORM public.rfq_request_event(request, moderator, 'moderator', CASE WHEN decision = 'approve' THEN 'approved' ELSE 'rejected' END,
    'pending_moderation', next_status, current_request.current_revision, clean_reason);
  RETURN next_status;
END;
$$;

CREATE OR REPLACE FUNCTION rfq_supplier_projection(request purchase_requests, supplier uuid, with_items boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'id', request.id, 'publicNo', request.public_no, 'title', r.title, 'categoryCode', request.category_code,
    'cityCode', request.city_code, 'neededBy', r.needed_by, 'offersDueAt', r.offers_due_at, 'revision', r.revision_no, 'purpose', request.purpose,
    'budgetMinor', CASE WHEN r.budget_visible THEN r.budget_minor::text END,
    'invited', i.request_id IS NOT NULL, 'publishedAt', request.published_at,
    'itemCount', (SELECT count(*) FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)
  ) || CASE WHEN with_items THEN jsonb_build_object(
    'description', r.description, 'paymentTerms', r.payment_terms, 'vatRequired', r.vat_required,
    'deliveryMode', r.delivery_mode, 'partialAllowed', r.partial_allowed,
    'warrantyMonths', r.warranty_months, 'documents', r.documents, 'supplierNeeds', r.supplier_needs, 'criteria', r.criteria, 'files', public.request_files_json(request.id),
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', x.line_no, 'name', x.name, 'brand', x.brand,
                'model', x.model, 'specs', x.specs, 'qty', trim(trailing '.' FROM trim(trailing '0' FROM x.requested_qty::text)),
                'unit', x.unit_code, 'analogsAllowed', x.analogs_allowed) ORDER BY x.line_no), '[]'::jsonb)
              FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)
  ) ELSE '{}'::jsonb END
  FROM public.request_revisions r
  LEFT JOIN public.request_invitations i ON i.request_id = request.id AND i.supplier_company_id = supplier
  WHERE r.request_id = request.id AND r.revision_no = request.current_revision;
$function$;

CREATE OR REPLACE FUNCTION rfq_supplier_request(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  found_request public.purchase_requests%ROWTYPE;
  answered_revision integer;
  changes jsonb;
  terms jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND status = 'open' AND buyer_company_id <> supplier;
  IF NOT FOUND OR NOT public.rfq_supplier_can_see(supplier, found_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  UPDATE public.request_invitations SET viewed_at = statement_timestamp()
    WHERE request_id = request AND supplier_company_id = supplier AND viewed_at IS NULL;

  SELECT v.request_revision INTO answered_revision
  FROM public.offers o JOIN public.offer_versions v ON v.offer_id = o.id AND v.version_no = o.current_version
  WHERE o.request_id = request AND o.supplier_company_id = supplier AND o.status = 'active'
    AND o.valid_until > statement_timestamp() AND v.request_revision < found_request.current_revision;

  IF FOUND THEN
    WITH previous AS (
      SELECT * FROM public.request_items WHERE request_id = request AND revision_no = answered_revision
    ), latest AS (
      SELECT * FROM public.request_items WHERE request_id = request AND revision_no = found_request.current_revision
    ), diff AS (
      SELECT line_no, coalesce(n.name, p.name) AS name,
        CASE WHEN p.line_no IS NULL THEN 'added'
             WHEN n.line_no IS NULL THEN 'removed'
             WHEN (p.name, p.unit_code, p.brand, p.model, p.specs, p.analogs_allowed)
               IS DISTINCT FROM (n.name, n.unit_code, n.brand, n.model, n.specs, n.analogs_allowed) THEN 'changed'
             WHEN p.requested_qty <> n.requested_qty THEN 'quantity' END AS kind,
        p.requested_qty AS before_qty, n.requested_qty AS after_qty
      FROM previous p FULL JOIN latest n USING (line_no)
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', line_no, 'name', name, 'kind', kind) ||
      CASE WHEN kind = 'quantity' THEN jsonb_build_object('beforeQty', trim_scale(before_qty)::text,
        'afterQty', trim_scale(after_qty)::text) ELSE '{}'::jsonb END ORDER BY line_no), '[]'::jsonb)
    INTO changes FROM diff WHERE kind IS NOT NULL;
    -- Conditions are part of what the supplier answered to: a change of them is named as well.
    SELECT coalesce(jsonb_agg(x.name ORDER BY x.n), '[]'::jsonb) INTO terms
    FROM public.request_revisions p JOIN public.request_revisions l ON l.request_id = p.request_id AND l.revision_no = found_request.current_revision
    CROSS JOIN LATERAL (VALUES (1, 'neededBy', p.needed_by IS DISTINCT FROM l.needed_by), (2, 'offersDueAt', p.offers_due_at IS DISTINCT FROM l.offers_due_at),
      (3, 'deliveryMode', p.delivery_mode IS DISTINCT FROM l.delivery_mode), (4, 'paymentTerms', p.payment_terms IS DISTINCT FROM l.payment_terms),
      (5, 'vatRequired', p.vat_required IS DISTINCT FROM l.vat_required), (6, 'description', p.description IS DISTINCT FROM l.description),
      (7, 'warrantyMonths', p.warranty_months IS DISTINCT FROM l.warranty_months), (8, 'documents', p.documents IS DISTINCT FROM l.documents),
      (9, 'supplierNeeds', p.supplier_needs IS DISTINCT FROM l.supplier_needs), (10, 'criteria', p.criteria IS DISTINCT FROM l.criteria)) AS x (n, name, differs)
    WHERE p.request_id = request AND p.revision_no = answered_revision AND x.differs;
  END IF;

  RETURN public.rfq_supplier_projection(found_request, supplier, true) || public.rfq_supplier_marks(found_request.id, supplier) ||
    CASE WHEN answered_revision IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('changesSinceOffer', jsonb_build_object('revision', answered_revision, 'items', changes, 'terms', terms)) END;
END;
$$;

CREATE OR REPLACE FUNCTION link_facts(request uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('publicNo', p.public_no, 'categoryCode', p.category_code, 'offersDueAt', r.offers_due_at, 'title', r.title, 'cityCode', p.city_code, 'neededBy', r.needed_by, 'revision', r.revision_no, 'purpose', p.purpose,
    'deliveryMode', r.delivery_mode, 'paymentTerms', r.payment_terms, 'vatRequired', r.vat_required, 'partialAllowed', r.partial_allowed, 'description', r.description, 'warrantyMonths', r.warranty_months, 'documents', r.documents, 'supplierNeeds', r.supplier_needs, 'criteria', r.criteria,
    'items', (SELECT jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'name', i.name, 'brand', i.brand, 'model', i.model, 'specs', i.specs, 'unit', i.unit_code, 'qty', trim_scale(i.requested_qty)::text, 'analogsAllowed', i.analogs_allowed) ORDER BY i.line_no)
      FROM public.request_items i WHERE i.request_id = p.id AND i.revision_no = r.revision_no))
  FROM public.purchase_requests p JOIN public.request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision WHERE p.id = request
$$;

CREATE OR REPLACE FUNCTION supplier_card(connection uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE s public.company_suppliers%ROWTYPE := public.supplier_own(connection, 'read');
BEGIN
  RETURN (SELECT jsonb_build_object('id', s.id, 'name', c.legal_name, 'addedAt', s.added_at,
      'klick', jsonb_build_object('since', c.created_at, 'verified', c.verification_status = 'approved', 'verifiedAt', CASE WHEN c.verification_status = 'approved' THEN c.decided_at END),
      'profile', CASE WHEN s.profile_shared THEN (SELECT jsonb_build_object('cityCode', c.city_code, 'serviceArea', f.service_area, 'delivery', f.delivery, 'description', nullif(btrim(f.description), ''), 'updatedAt', f.updated_at,
          'categories', (SELECT coalesce(jsonb_agg(g.category_code ORDER BY g.category_code), '[]'::jsonb) FROM public.supplier_categories g WHERE g.company_id = c.id))
        FROM public.supplier_profiles f WHERE f.company_id = c.id) END,
      'profileShared', s.profile_shared, 'favourite', s.favourite, 'rating', public.rfq_company_rating(s.supplier_company_id),
      'own', jsonb_build_object('cooperation', s.cooperation, 'kind', s.kind, 'note', s.note, 'at', s.marked_at),
      'checks', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'register', k.register, 'url', k.url, 'result', k.result, 'checkedOn', k.checked_on) ORDER BY k.checked_on DESC, k.said_at DESC), '[]'::jsonb)
        FROM public.supplier_checks k WHERE k.connection_id = s.id),
      'counts', (SELECT jsonb_build_object('requests', count(*), 'answered', count(*) FILTER (WHERE h.state IN ('answered', 'chosen')), 'chosen', count(*) FILTER (WHERE h.state = 'chosen'),
          'declined', count(*) FILTER (WHERE h.state = 'declined')) FROM public.supplier_history(s.buyer_company_id, s.supplier_company_id) h),
      'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('requestId', h.request_id, 'publicNo', h.public_no, 'title', h.title, 'state', h.state, 'reason', h.reason, 'at', h.at, 'minutes', h.minutes) ORDER BY h.at DESC, h.public_no DESC), '[]'::jsonb)
        FROM (SELECT * FROM public.supplier_history(s.buyer_company_id, s.supplier_company_id) x ORDER BY x.at DESC, x.public_no DESC LIMIT 20) h))
    FROM public.companies c WHERE c.id = s.supplier_company_id);
END;
$$;

CREATE OR REPLACE FUNCTION supplier_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := public.invites_buyer('read');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', c.legal_name, 'addedAt', s.added_at, 'cooperation', s.cooperation, 'kind', s.kind, 'favourite', s.favourite, 'rating', public.rfq_company_rating(s.supplier_company_id),
      'serviceArea', CASE WHEN s.profile_shared THEN (SELECT f.service_area FROM public.supplier_profiles f WHERE f.company_id = c.id) END,
      'cityCode', CASE WHEN s.profile_shared THEN c.city_code END,
      'categories', CASE WHEN s.profile_shared THEN (SELECT coalesce(jsonb_agg(g.category_code ORDER BY g.category_code), '[]'::jsonb) FROM public.supplier_categories g WHERE g.company_id = c.id) ELSE '[]'::jsonb END,
      'verified', c.verification_status = 'approved', 'checkedOn', (SELECT max(k.checked_on) FROM public.supplier_checks k WHERE k.connection_id = s.id),
      'answers', (SELECT count(*) FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.supplier_company_id = s.supplier_company_id AND o.status = 'active' AND p.buyer_company_id = company),
      'invitations', (SELECT count(*) FROM public.request_invitations i JOIN public.purchase_requests p ON p.id = i.request_id
       WHERE i.supplier_company_id = s.supplier_company_id AND p.buyer_company_id = company)) ORDER BY c.legal_name, s.id), '[]'::jsonb)
    FROM public.company_suppliers s JOIN public.companies c ON c.id = s.supplier_company_id WHERE s.buyer_company_id = company);
END;
$$;

/* Only a draft of the own company takes files, or lets them go. */
CREATE FUNCTION request_file_draft(request uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.purchase_requests%ROWTYPE := public.rfq_lock_request(request);
BEGIN
  PERFORM public.rfq_require(r.buyer_company_id, 'buy');
  IF r.status <> 'draft' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Files change only in a draft'; END IF;
  RETURN r.id;
END;
$$;

CREATE FUNCTION request_file_add(request uuid, called text, kind text, bytes bytea, mark bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE mine uuid := public.request_file_draft(request);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.request_files f WHERE f.request_id = mine AND f.digest = mark) THEN
    IF (SELECT count(*) FROM public.request_files f WHERE f.request_id = mine) >= 5 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many files'; END IF;
    INSERT INTO public.request_files (request_id, name, type, content, digest, added_by)
    VALUES (mine, public.legal_clean_text(called, 'fileName', 1, 200), kind, bytes, mark, nullif(current_setting('smpl.user_id', true), '')::uuid);
  END IF;
  RETURN public.request_files_json(mine);
END;
$$;

CREATE FUNCTION request_file_drop(request uuid, file uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE mine uuid := public.request_file_draft(request);
BEGIN
  DELETE FROM public.request_files f WHERE f.request_id = mine AND f.id = file;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
END;
$$;

CREATE FUNCTION request_files_own(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := public.rfq_buyer_company();
BEGIN
  PERFORM public.rfq_require(company, 'read');
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.id = request AND p.buyer_company_id = company) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  RETURN public.request_files_json(request);
END;
$$;

/* For the company of the buyer, or for a supplier who sees the open request or has answered it; and only after a person has looked at it. */
CREATE FUNCTION request_file(request uuid, file uuid) RETURNS TABLE (name text, type text, content bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  r public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  IF public.rfq_company_blocked(company) THEN RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked'; END IF;
  SELECT * INTO r FROM public.purchase_requests p WHERE p.id = request;
  IF NOT FOUND OR NOT (r.buyer_company_id = company OR (EXISTS (SELECT 1 FROM public.companies c WHERE c.id = company AND c.is_supplier)
      AND NOT public.rfq_company_blocked(r.buyer_company_id) AND r.status IN ('open', 'expired', 'closed')
      AND ((r.status = 'open' AND public.rfq_supplier_can_see(company, r)) OR EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = r.id AND o.supplier_company_id = company AND o.status = 'active')))) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  RETURN QUERY SELECT f.name, f.type, f.content FROM public.request_files f WHERE f.request_id = r.id AND f.id = file AND (r.buyer_company_id = company OR f.approved_at IS NOT NULL);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
END;
$$;

CREATE FUNCTION moderation_request_file(request uuid, file uuid) RETURNS TABLE (name text, type text, content bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE moderator uuid := public.rfq_require_moderator();
BEGIN
  RETURN QUERY SELECT f.name, f.type, f.content FROM public.request_files f JOIN public.purchase_requests p ON p.id = f.request_id
    WHERE f.request_id = request AND f.id = file AND p.status = 'pending_moderation'
      AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = p.buyer_company_id AND m.user_id = moderator);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
END;
$$;

-- ---------- Who is responsible ----------
CREATE FUNCTION request_buyers(company uuid) RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  SELECT u.id, u.email::text FROM public.service_roles s JOIN public.company_members m ON m.company_id = s.company_id AND m.user_id = s.user_id JOIN public.users u ON u.id = s.user_id
  WHERE s.company_id = company AND s.service = 'rfq' AND public.rfq_role_allows(s.role, 'buy')
$$;

/* The people of the own company who may run a purchase. */
CREATE FUNCTION request_people() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := public.rfq_buyer_company();
BEGIN
  PERFORM public.rfq_require(company, 'read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'me', b.id = nullif(current_setting('smpl.user_id', true), '')::uuid) ORDER BY b.name), '[]'::jsonb) FROM public.request_buyers(company) b);
END;
$$;

CREATE FUNCTION request_responsible(request uuid, person uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.purchase_requests%ROWTYPE := public.rfq_lock_request(request);
BEGIN
  PERFORM public.rfq_require(r.buyer_company_id, 'buy');
  IF person IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.request_buyers(r.buyer_company_id) b WHERE b.id = person) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'responsible'; END IF;
  -- Inside the company only: the revision and what suppliers see stay as they were.
  UPDATE public.purchase_requests SET responsible = person WHERE id = r.id;
END;
$$;

-- ---------- Suppliers and goods ----------
CREATE FUNCTION supplier_favourite(connection uuid, wanted boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE s public.company_suppliers%ROWTYPE := public.supplier_own(connection, 'buy');
BEGIN
  IF wanted IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'favourite'; END IF;
  UPDATE public.company_suppliers SET favourite = wanted WHERE id = s.id;
END;
$$;

/* What the company asked for before, one row for a name and a unit, as it was written the last time. */
CREATE FUNCTION request_goods() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := public.rfq_buyer_company();
BEGIN
  PERFORM public.rfq_require(company, 'read');
  RETURN (WITH lines AS MATERIALIZED (
      SELECT i.name, i.brand, i.model, i.specs, i.unit_code, i.requested_qty, i.analogs_allowed, p.id, p.public_no, p.category_code, p.created_at,
        lower(regexp_replace(btrim(i.name), '\s+', ' ', 'g')) AS word
      FROM (SELECT * FROM public.purchase_requests q WHERE q.buyer_company_id = company ORDER BY q.created_at DESC, q.id DESC LIMIT 1000) p
      JOIN public.request_items i ON i.request_id = p.id AND i.revision_no = p.current_revision),
    goods AS (SELECT DISTINCT ON (word, unit_code) *, count(*) OVER (PARTITION BY word, unit_code) AS times FROM lines ORDER BY word, unit_code, created_at DESC, id),
    last AS (SELECT * FROM goods ORDER BY created_at DESC, word LIMIT 1000)
    SELECT jsonb_build_object('left', (SELECT count(*) FROM goods) - (SELECT count(*) FROM last), 'items', coalesce(jsonb_agg(jsonb_build_object('name', g.name, 'brand', g.brand, 'model', g.model, 'specs', g.specs, 'unit', g.unit_code,
      'qty', trim_scale(g.requested_qty)::text, 'analogsAllowed', g.analogs_allowed, 'categoryCode', g.category_code, 'times', g.times, 'requestId', g.id, 'publicNo', g.public_no, 'at', g.created_at) ORDER BY g.created_at DESC, g.word), '[]'::jsonb)) FROM last g);
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['request_number(jsonb, text, integer, integer)', 'request_criteria(jsonb)', 'request_files_json(uuid)', 'request_file_draft(uuid)', 'request_file_add(uuid, text, text, bytea, bytea)', 'request_file_drop(uuid, uuid)',
    'request_files_own(uuid)', 'request_file(uuid, uuid)', 'moderation_request_file(uuid, uuid)', 'request_buyers(uuid)', 'request_people()', 'request_responsible(uuid, uuid)', 'supplier_favourite(uuid, boolean)', 'request_goods()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION request_file_add(uuid, text, text, bytea, bytea), request_file_drop(uuid, uuid), request_files_own(uuid), request_file(uuid, uuid), moderation_request_file(uuid, uuid), request_people(), request_responsible(uuid, uuid),
  supplier_favourite(uuid, boolean), request_goods() TO smpl_app;
