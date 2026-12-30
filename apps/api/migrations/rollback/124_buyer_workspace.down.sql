-- Takes back 124. The files of the requests and what was asked of the suppliers are lost: keep a copy first.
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
  IF public.legal_strict() AND (
      (SELECT public.rfq_text_verdict(concat_ws(' ', r.title, r.description)) FROM public.request_revisions r WHERE r.request_id = request.id AND r.revision_no = revision) <> 'ok'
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
      'revision', r.revision_no, 'submittedAt', r.submitted_at,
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
  END IF;

  RETURN public.rfq_supplier_projection(found_request, supplier, true) || public.rfq_supplier_marks(found_request.id, supplier) ||
    CASE WHEN answered_revision IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('changesSinceOffer', jsonb_build_object('revision', answered_revision, 'items', changes)) END;
END;
$$;

CREATE OR REPLACE FUNCTION link_facts(request uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('publicNo', p.public_no, 'categoryCode', p.category_code, 'offersDueAt', r.offers_due_at, 'title', r.title, 'cityCode', p.city_code, 'neededBy', r.needed_by, 'revision', r.revision_no, 'purpose', p.purpose,
    'deliveryMode', r.delivery_mode, 'paymentTerms', r.payment_terms, 'vatRequired', r.vat_required, 'partialAllowed', r.partial_allowed, 'description', r.description,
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
      'profileShared', s.profile_shared,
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
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', c.legal_name, 'addedAt', s.added_at, 'cooperation', s.cooperation, 'kind', s.kind,
      'cityCode', CASE WHEN s.profile_shared THEN c.city_code END,
      'categories', CASE WHEN s.profile_shared THEN (SELECT coalesce(jsonb_agg(g.category_code ORDER BY g.category_code), '[]'::jsonb) FROM public.supplier_categories g WHERE g.company_id = c.id) ELSE '[]'::jsonb END,
      'verified', c.verification_status = 'approved', 'checkedOn', (SELECT max(k.checked_on) FROM public.supplier_checks k WHERE k.connection_id = s.id),
      'answers', (SELECT count(*) FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.supplier_company_id = s.supplier_company_id AND o.status = 'active' AND p.buyer_company_id = company),
      'invitations', (SELECT count(*) FROM public.request_invitations i JOIN public.purchase_requests p ON p.id = i.request_id
       WHERE i.supplier_company_id = s.supplier_company_id AND p.buyer_company_id = company)) ORDER BY c.legal_name, s.id), '[]'::jsonb)
    FROM public.company_suppliers s JOIN public.companies c ON c.id = s.supplier_company_id WHERE s.buyer_company_id = company);
END;
$$;

DROP FUNCTION request_goods(), supplier_favourite(uuid, boolean), request_responsible(uuid, uuid), request_people(), request_buyers(uuid), moderation_request_file(uuid, uuid), request_file(uuid, uuid), request_files_own(uuid),
  request_file_drop(uuid, uuid), request_file_add(uuid, text, text, bytea, bytea), request_file_draft(uuid), request_files_json(uuid), request_criteria(jsonb), request_number(jsonb, text, integer, integer);
DROP TABLE request_files;
ALTER TABLE company_suppliers DROP COLUMN favourite;
ALTER TABLE purchase_requests DROP COLUMN responsible;
DROP TRIGGER request_revisions_restricted ON request_revisions;
CREATE TRIGGER request_revisions_restricted BEFORE INSERT ON request_revisions FOR EACH ROW EXECUTE FUNCTION guard_restricted_text('title', 'description');
ALTER TABLE request_revisions DROP COLUMN warranty_months, DROP COLUMN documents, DROP COLUMN supplier_needs, DROP COLUMN criteria;
