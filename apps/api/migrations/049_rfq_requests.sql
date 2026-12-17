-- C2 / TAP-027: purchase requests (P0-core).
-- A buyer company writes a request: title, category, dates, terms and 1-50 items. Requests change only through
-- the SECURITY DEFINER functions below, which check the company, the allowed status transition and that no
-- contacts are written into the text. Submitted versions (revisions) never change: an edit after submission is a
-- new revision. Requests of companies without approved verification wait for a moderator before they open.
--
-- Statuses: draft -> pending_moderation -> open -> closed; open -> expired (offers deadline passed) -> closed;
-- draft, pending_moderation, open -> cancelled. A moderator's rejection returns the request to draft with a reason.
-- Errors: SM140 invalid field (message = field, detail = 'contacts' when the text holds contacts),
-- SM141 transition not allowed, SM142 request or company not found, SM143 company is not a buyer,
-- SM144 moderator access required.

CREATE SEQUENCE purchase_request_no;

CREATE TABLE purchase_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_no text NOT NULL UNIQUE CHECK (public_no ~ '^OM-\d{4}-\d{6,}$'),
  buyer_company_id uuid NOT NULL REFERENCES companies (id),
  created_by uuid NOT NULL REFERENCES users (id),
  category_code text NOT NULL REFERENCES rfq_categories (code),
  city_code text NOT NULL REFERENCES cities (code),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_moderation', 'open', 'closed', 'cancelled', 'expired')),
  -- Current values, copied from the current revision for lists and matching.
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 200),
  needed_by date NOT NULL,
  offers_due_at timestamptz NOT NULL,
  budget_minor bigint CHECK (budget_minor > 0),
  budget_visible boolean NOT NULL DEFAULT false,
  current_revision integer NOT NULL DEFAULT 1 CHECK (current_revision > 0),
  moderation_reason text CHECK (char_length(moderation_reason) BETWEEN 3 AND 500),
  close_reason text CHECK (close_reason IN ('supplier_selected', 'not_needed', 'no_suitable_offers', 'other')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  closed_at timestamptz,
  CHECK ((status = 'closed') = (close_reason IS NOT NULL)),
  CHECK (status NOT IN ('open', 'expired', 'closed') OR published_at IS NOT NULL)
);
CREATE INDEX purchase_requests_buyer ON purchase_requests (buyer_company_id, created_at DESC);
CREATE INDEX purchase_requests_feed ON purchase_requests (status, category_code, city_code);
CREATE INDEX purchase_requests_due ON purchase_requests (offers_due_at) WHERE status = 'open';

CREATE TABLE request_revisions (
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  revision_no integer NOT NULL CHECK (revision_no > 0),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 200),
  description text CHECK (char_length(description) BETWEEN 1 AND 4000),
  needed_by date NOT NULL,
  offers_due_at timestamptz NOT NULL,
  budget_minor bigint CHECK (budget_minor > 0),
  budget_visible boolean NOT NULL,
  payment_terms text NOT NULL CHECK (payment_terms IN ('prepay', 'postpay', 'on_delivery', 'any')),
  vat_required boolean NOT NULL,
  delivery_mode text NOT NULL CHECK (delivery_mode IN ('to_buyer', 'pickup', 'any')),
  partial_allowed boolean NOT NULL,
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Set when the revision leaves the draft; from then on it never changes.
  submitted_at timestamptz,
  PRIMARY KEY (request_id, revision_no)
);

CREATE TABLE request_items (
  request_id uuid NOT NULL,
  revision_no integer NOT NULL,
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 50),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  brand text CHECK (char_length(brand) BETWEEN 1 AND 100),
  model text CHECK (char_length(model) BETWEEN 1 AND 100),
  specs text CHECK (char_length(specs) BETWEEN 1 AND 1000),
  requested_qty numeric(18, 3) NOT NULL CHECK (requested_qty > 0),
  unit_code text NOT NULL REFERENCES rfq_units (code),
  analogs_allowed boolean NOT NULL,
  PRIMARY KEY (request_id, revision_no, line_no),
  FOREIGN KEY (request_id, revision_no) REFERENCES request_revisions (request_id, revision_no) ON DELETE CASCADE
);

-- History of each request: who did what and when. No personal data beyond the actor id.
CREATE TABLE request_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users (id),
  actor_kind text NOT NULL CHECK (actor_kind IN ('buyer', 'moderator', 'system')),
  action text NOT NULL CHECK (action IN ('created', 'edited', 'submitted', 'revised', 'approved', 'rejected',
    'cancelled', 'closed', 'expired')),
  from_status text,
  to_status text NOT NULL,
  revision_no integer NOT NULL,
  reason text CHECK (char_length(reason) BETWEEN 1 AND 500),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((actor_kind = 'system') = (actor_user_id IS NULL))
);
CREATE INDEX request_events_request ON request_events (request_id, id);

-- Submitted revisions and their items never change.
-- A draft revision may be deleted (its content is replaced by delete and insert) or get its submission mark;
-- nothing else changes, and a submitted revision does not change at all.
CREATE FUNCTION guard_submitted_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.submitted_at IS NULL THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF (NEW.request_id, NEW.revision_no, NEW.title, NEW.description, NEW.needed_by, NEW.offers_due_at, NEW.budget_minor,
        NEW.budget_visible, NEW.payment_terms, NEW.vat_required, NEW.delivery_mode, NEW.partial_allowed, NEW.created_by,
        NEW.created_at) IS NOT DISTINCT FROM
       (OLD.request_id, OLD.revision_no, OLD.title, OLD.description, OLD.needed_by, OLD.offers_due_at, OLD.budget_minor,
        OLD.budget_visible, OLD.payment_terms, OLD.vat_required, OLD.delivery_mode, OLD.partial_allowed, OLD.created_by,
        OLD.created_at) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Submitted revisions do not change';
END;
$$;
REVOKE ALL ON FUNCTION guard_submitted_revision() FROM PUBLIC;
CREATE TRIGGER request_revisions_guard BEFORE UPDATE OR DELETE ON request_revisions
  FOR EACH ROW EXECUTE FUNCTION guard_submitted_revision();

-- Items of a submitted revision are neither added, changed nor removed.
CREATE FUNCTION guard_submitted_items() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  item public.request_items%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN item := NEW; ELSE item := OLD; END IF;
  IF EXISTS (SELECT 1 FROM public.request_revisions
             WHERE request_id = item.request_id AND revision_no = item.revision_no AND submitted_at IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM public.request_revisions
             WHERE request_id = NEW.request_id AND revision_no = NEW.revision_no AND submitted_at IS NOT NULL)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Submitted revisions do not change';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION guard_submitted_items() FROM PUBLIC;
CREATE TRIGGER request_items_guard BEFORE INSERT OR UPDATE OR DELETE ON request_items
  FOR EACH ROW EXECUTE FUNCTION guard_submitted_items();

-- Reading: members of the buyer company see their requests, revisions, items and history. Suppliers and the
-- public feed come in C3 as separate projections. Nobody writes these tables directly.
ALTER TABLE purchase_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE request_revisions ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE request_items ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE request_events ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON purchase_requests, request_revisions, request_items, request_events FROM PUBLIC, smpl_app;
REVOKE ALL ON SEQUENCE purchase_request_no FROM PUBLIC, smpl_app;
CREATE POLICY request_owner ON purchase_requests TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY request_owner ON request_revisions TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY request_owner ON request_items TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY request_owner ON request_events TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY request_buyer_read ON purchase_requests FOR SELECT TO smpl_app
  USING (public.rfq_company_role(buyer_company_id) IS NOT NULL);
CREATE POLICY request_buyer_read ON request_revisions FOR SELECT TO smpl_app
  USING (EXISTS (SELECT 1 FROM purchase_requests p WHERE p.id = request_id));
CREATE POLICY request_buyer_read ON request_items FOR SELECT TO smpl_app
  USING (EXISTS (SELECT 1 FROM purchase_requests p WHERE p.id = request_id));
CREATE POLICY request_buyer_read ON request_events FOR SELECT TO smpl_app
  USING (EXISTS (SELECT 1 FROM purchase_requests p WHERE p.id = request_id));
GRANT SELECT ON purchase_requests, request_revisions, request_items, request_events TO smpl_app;

-- A trimmed text field from a form: required or not, length limits, and no contacts.
CREATE FUNCTION rfq_form_text(form jsonb, key text, field text, min_length integer, max_length integer, required boolean)
RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  value text;
BEGIN
  IF form->key IS NULL OR jsonb_typeof(form->key) = 'null' THEN
    value := '';
  ELSIF jsonb_typeof(form->key) <> 'string' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field;
  ELSE
    value := btrim(form->>key);
  END IF;
  IF value = '' THEN
    IF required THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field; END IF;
    RETURN NULL;
  END IF;
  IF char_length(value) NOT BETWEEN min_length AND max_length THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field;
  END IF;
  IF public.pilot_text_has_contacts(value) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field, DETAIL = 'contacts';
  END IF;
  RETURN value;
END;
$$;
REVOKE ALL ON FUNCTION rfq_form_text(jsonb, text, text, integer, integer, boolean) FROM PUBLIC;

CREATE FUNCTION rfq_form_flag(form jsonb, key text, field text, fallback boolean) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF form->key IS NULL OR jsonb_typeof(form->key) = 'null' THEN RETURN fallback; END IF;
  IF jsonb_typeof(form->key) <> 'boolean' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field; END IF;
  RETURN (form->key)::boolean;
END;
$$;
REVOKE ALL ON FUNCTION rfq_form_flag(jsonb, text, text, boolean) FROM PUBLIC;

CREATE FUNCTION rfq_form_choice(form jsonb, key text, choices text[], fallback text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF form->key IS NULL OR jsonb_typeof(form->key) = 'null' THEN RETURN fallback; END IF;
  IF jsonb_typeof(form->key) <> 'string' OR NOT (form->>key = ANY (choices)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = key;
  END IF;
  RETURN form->>key;
END;
$$;
REVOKE ALL ON FUNCTION rfq_form_choice(jsonb, text, text[], text) FROM PUBLIC;

-- The buyer company of the transaction: the user must be its member and the company a buyer.
CREATE FUNCTION rfq_buyer_company() RETURNS uuid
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
  RETURN company;
END;
$$;
REVOKE ALL ON FUNCTION rfq_buyer_company() FROM PUBLIC;

-- Checks the dates at the moment of saving or submitting: offers are collected for 1 hour to 60 days,
-- and the goods are needed no earlier than today (Aktobe time) and within a year.
CREATE FUNCTION rfq_check_dates(needed date, due timestamptz) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  today date := (statement_timestamp() AT TIME ZONE 'Asia/Aqtobe')::date;
BEGIN
  IF needed < today OR needed > today + 366 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'neededBy';
  END IF;
  IF due < statement_timestamp() + interval '1 hour' OR due > statement_timestamp() + interval '60 days'
     OR (due AT TIME ZONE 'Asia/Aqtobe')::date > needed THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'offersDueAt';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION rfq_check_dates(date, timestamptz) FROM PUBLIC;

-- Writes one revision with its items from a form. The caller has checked the company and the status.
CREATE FUNCTION rfq_write_revision(request uuid, revision integer, form jsonb, actor uuid, submitted boolean)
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
REVOKE ALL ON FUNCTION rfq_write_revision(uuid, integer, jsonb, uuid, boolean) FROM PUBLIC;

CREATE FUNCTION rfq_request_event(request uuid, actor uuid, kind text, event text, from_status text, to_status text,
  revision integer, reason text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.request_events (request_id, actor_user_id, actor_kind, action, from_status, to_status, revision_no, reason)
  VALUES (request, actor, kind, event, from_status, to_status, revision, reason);
$$;
REVOKE ALL ON FUNCTION rfq_request_event(uuid, uuid, text, text, text, text, integer, text) FROM PUBLIC;

-- Copies the current values of a revision onto the request.
CREATE FUNCTION rfq_apply_revision(request uuid, revision public.request_revisions) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE public.purchase_requests
  SET title = revision.title, needed_by = revision.needed_by, offers_due_at = revision.offers_due_at,
      budget_minor = revision.budget_minor, budget_visible = revision.budget_visible,
      current_revision = revision.revision_no, updated_at = statement_timestamp()
  WHERE id = request;
$$;
REVOKE ALL ON FUNCTION rfq_apply_revision(uuid, public.request_revisions) FROM PUBLIC;

-- Locks a request of the context company for a change.
CREATE FUNCTION rfq_lock_request(request uuid) RETURNS public.purchase_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.rfq_buyer_company();
  found_request public.purchase_requests%ROWTYPE;
BEGIN
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND buyer_company_id = company FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  RETURN found_request;
END;
$$;
REVOKE ALL ON FUNCTION rfq_lock_request(uuid) FROM PUBLIC;

-- Creates a draft (request IS NULL) or saves the draft. A draft whose revision was already submitted (a request
-- returned by the moderator) gets a new revision, so the submitted one stays as it was.
CREATE FUNCTION rfq_save_request(request uuid, form jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.rfq_buyer_company();
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  current_request public.purchase_requests%ROWTYPE;
  revision public.request_revisions%ROWTYPE;
  category text;
  next_revision integer;
  submitted boolean;
BEGIN
  IF jsonb_typeof(form) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  IF request IS NULL THEN
    SELECT code INTO category FROM public.rfq_categories
    WHERE code = form->>'categoryCode' AND jsonb_typeof(form->'categoryCode') = 'string' AND parent_code IS NOT NULL AND active;
    IF category IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categoryCode';
    END IF;
    current_request.id := gen_random_uuid();
    -- Placeholder values satisfy the table checks; rfq_apply_revision sets the real ones below.
    INSERT INTO public.purchase_requests (id, public_no, buyer_company_id, created_by, category_code, city_code, title,
      needed_by, offers_due_at)
    SELECT current_request.id,
      'OM-' || to_char(statement_timestamp() AT TIME ZONE 'Asia/Aqtobe', 'YYYY') || '-' || lpad(nextval('public.purchase_request_no')::text, 6, '0'),
      company, actor, category, c.city_code, '...', CURRENT_DATE, statement_timestamp()
    FROM public.companies c WHERE c.id = company;
    revision := public.rfq_write_revision(current_request.id, 1, form, actor, false);
    PERFORM public.rfq_apply_revision(current_request.id, revision);
    PERFORM public.rfq_request_event(current_request.id, actor, 'buyer', 'created', NULL, 'draft', 1, NULL);
    RETURN current_request.id;
  END IF;

  current_request := public.rfq_lock_request(request);
  IF current_request.status <> 'draft' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only a draft can be saved';
  END IF;
  IF form ? 'categoryCode' THEN
    SELECT code INTO category FROM public.rfq_categories
    WHERE code = form->>'categoryCode' AND jsonb_typeof(form->'categoryCode') = 'string' AND parent_code IS NOT NULL AND active;
    IF category IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categoryCode';
    END IF;
    -- The category may change only before the request was ever published.
    IF category <> current_request.category_code AND current_request.published_at IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categoryCode';
    END IF;
    UPDATE public.purchase_requests SET category_code = category WHERE id = request;
  END IF;
  SELECT submitted_at IS NOT NULL INTO submitted FROM public.request_revisions
  WHERE request_id = request AND revision_no = current_request.current_revision;
  IF submitted THEN
    next_revision := current_request.current_revision + 1;
  ELSE
    next_revision := current_request.current_revision;
    DELETE FROM public.request_revisions WHERE request_id = request AND revision_no = next_revision;
  END IF;
  revision := public.rfq_write_revision(request, next_revision, form, actor, false);
  PERFORM public.rfq_apply_revision(request, revision);
  PERFORM public.rfq_request_event(request, actor, 'buyer', 'edited', 'draft', 'draft', next_revision, NULL);
  RETURN request;
END;
$$;
REVOKE ALL ON FUNCTION rfq_save_request(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_save_request(uuid, jsonb) TO smpl_app;

-- Submits a draft: it opens at once for a company with approved verification, otherwise waits for a moderator.
CREATE FUNCTION rfq_publish_request(request uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  current_request public.purchase_requests%ROWTYPE := public.rfq_lock_request(request);
  next_status text;
BEGIN
  IF current_request.status <> 'draft' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only a draft can be submitted';
  END IF;
  PERFORM public.rfq_check_dates(current_request.needed_by, current_request.offers_due_at);
  next_status := CASE WHEN EXISTS (SELECT 1 FROM public.companies WHERE id = current_request.buyer_company_id
                                   AND verification_status = 'approved') THEN 'open' ELSE 'pending_moderation' END;
  UPDATE public.request_revisions SET submitted_at = statement_timestamp()
  WHERE request_id = request AND revision_no = current_request.current_revision;
  UPDATE public.purchase_requests
  SET status = next_status, moderation_reason = NULL, updated_at = statement_timestamp(),
      published_at = CASE WHEN next_status = 'open' THEN coalesce(published_at, statement_timestamp()) ELSE published_at END
  WHERE id = request;
  PERFORM public.rfq_request_event(request, actor, 'buyer', 'submitted', 'draft', next_status, current_request.current_revision, NULL);
  RETURN next_status;
END;
$$;
REVOKE ALL ON FUNCTION rfq_publish_request(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_publish_request(uuid) TO smpl_app;

-- Changes an open or waiting request with a new revision. The category stays. Without approved verification the
-- request goes back to the moderator.
CREATE FUNCTION rfq_revise_request(request uuid, form jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  current_request public.purchase_requests%ROWTYPE := public.rfq_lock_request(request);
  revision public.request_revisions%ROWTYPE;
  next_status text;
BEGIN
  IF current_request.status NOT IN ('open', 'pending_moderation') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only an open or waiting request can be revised';
  END IF;
  IF jsonb_typeof(form) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  IF form ? 'categoryCode' AND form->>'categoryCode' IS DISTINCT FROM current_request.category_code THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categoryCode';
  END IF;
  revision := public.rfq_write_revision(request, current_request.current_revision + 1, form, actor, true);
  PERFORM public.rfq_apply_revision(request, revision);
  next_status := CASE WHEN EXISTS (SELECT 1 FROM public.companies WHERE id = current_request.buyer_company_id
                                   AND verification_status = 'approved') THEN 'open' ELSE 'pending_moderation' END;
  UPDATE public.purchase_requests
  SET status = next_status,
      published_at = CASE WHEN next_status = 'open' THEN coalesce(published_at, statement_timestamp()) ELSE published_at END
  WHERE id = request;
  PERFORM public.rfq_request_event(request, actor, 'buyer', 'revised', current_request.status, next_status, revision.revision_no, NULL);
  RETURN next_status;
END;
$$;
REVOKE ALL ON FUNCTION rfq_revise_request(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_revise_request(uuid, jsonb) TO smpl_app;

CREATE FUNCTION rfq_cancel_request(request uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  current_request public.purchase_requests%ROWTYPE := public.rfq_lock_request(request);
BEGIN
  IF current_request.status NOT IN ('draft', 'pending_moderation', 'open') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The request cannot be cancelled';
  END IF;
  UPDATE public.purchase_requests SET status = 'cancelled', updated_at = statement_timestamp(), closed_at = statement_timestamp()
  WHERE id = request;
  PERFORM public.rfq_request_event(request, actor, 'buyer', 'cancelled', current_request.status, 'cancelled', current_request.current_revision, NULL);
  RETURN 'cancelled';
END;
$$;
REVOKE ALL ON FUNCTION rfq_cancel_request(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_cancel_request(uuid) TO smpl_app;

-- Closing records why the buyer stops collecting offers; it is not an order.
CREATE FUNCTION rfq_close_request(request uuid, reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  current_request public.purchase_requests%ROWTYPE := public.rfq_lock_request(request);
BEGIN
  IF reason IS NULL OR reason NOT IN ('supplier_selected', 'not_needed', 'no_suitable_offers', 'other') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  IF current_request.status NOT IN ('open', 'expired') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only an open or expired request can be closed';
  END IF;
  UPDATE public.purchase_requests
  SET status = 'closed', close_reason = reason, updated_at = statement_timestamp(), closed_at = statement_timestamp()
  WHERE id = request;
  PERFORM public.rfq_request_event(request, actor, 'buyer', 'closed', current_request.status, 'closed', current_request.current_revision, reason);
  RETURN 'closed';
END;
$$;
REVOKE ALL ON FUNCTION rfq_close_request(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_close_request(uuid, text) TO smpl_app;

-- Open requests past their offers deadline become expired. The API calls it before reading requests.
CREATE FUNCTION rfq_expire_requests() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  expired integer;
BEGIN
  WITH due AS (
    UPDATE public.purchase_requests SET status = 'expired', updated_at = statement_timestamp()
    WHERE status = 'open' AND offers_due_at <= statement_timestamp()
    RETURNING id, current_revision
  ), logged AS (
    INSERT INTO public.request_events (request_id, actor_user_id, actor_kind, action, from_status, to_status, revision_no)
    SELECT id, NULL, 'system', 'expired', 'open', 'expired', current_revision FROM due
    RETURNING 1
  )
  SELECT count(*) INTO expired FROM logged;
  RETURN expired;
END;
$$;
REVOKE ALL ON FUNCTION rfq_expire_requests() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_expire_requests() TO smpl_app;

-- Moderation: a moderator with an active second factor, in moderation mode, and not a member of the buyer company.
CREATE FUNCTION rfq_require_moderator() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_setting('smpl.moderation', true) IS DISTINCT FROM 'on' OR NOT public.moderator_mfa_active() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM144', MESSAGE = 'Moderator access required';
  END IF;
  RETURN nullif(current_setting('smpl.user_id', true), '')::uuid;
END;
$$;
REVOKE ALL ON FUNCTION rfq_require_moderator() FROM PUBLIC;

-- The queue shows what a moderator needs to judge the text: company name, request, current items. No contacts.
CREATE FUNCTION rfq_moderation_queue() RETURNS jsonb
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
REVOKE ALL ON FUNCTION rfq_moderation_queue() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_moderation_queue() TO smpl_app;

CREATE FUNCTION rfq_moderate_request(request uuid, decision text, reason text) RETURNS text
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
REVOKE ALL ON FUNCTION rfq_moderate_request(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_moderate_request(uuid, text, text) TO smpl_app;

-- Moderator journal: the request queue and decisions are recorded like company verification.
ALTER TABLE moderator_audit DROP CONSTRAINT moderator_audit_action_check;
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK (
  (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'auditor_grant', 'auditor_revoke', 'mfa_invite'))
  OR (actor_user_id IS NOT NULL AND action IN (
    'mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed', 'mfa_recovery_started', 'mfa_recovery_completed',
    'mfa_verify', 'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment',
    'review_queue', 'review_decision', 'question_queue', 'question_decision', 'claim_queue', 'claim_decision',
    'request_queue', 'request_approve', 'request_reject'
  ))
);
