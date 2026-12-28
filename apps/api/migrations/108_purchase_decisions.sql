-- TAP-131 (ADR 0012): the decision of a buyer - the chosen way, the rules it was counted under and the versions of the offers - kept as
-- it was on that day, and what an owner or an administrator said about it. It selects no supplier and opens no contact: that stays with
-- the consents of 053, 055 and 072. Inside the buying company only.
CREATE TABLE purchase_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id),
  no integer NOT NULL CHECK (no > 0),
  revision_no integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('cheapest', 'single', 'fastest')),
  total_minor bigint NOT NULL CHECK (total_minor > 0),
  body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object' AND octet_length(body::text) <= 400000),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'review' CHECK (status IN ('review', 'approved', 'returned')),
  decided_by uuid,
  decided_at timestamptz,
  remark text CHECK (char_length(remark) BETWEEN 1 AND 2000),
  UNIQUE (request_id, no),
  CHECK ((status = 'review') = (decided_at IS NULL)),
  CHECK (status <> 'returned' OR remark IS NOT NULL)
);
CREATE INDEX purchase_decisions_company ON purchase_decisions (company_id, created_at DESC);
ALTER TABLE purchase_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_decisions FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_decisions_owner ON purchase_decisions TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON purchase_decisions FROM PUBLIC;

/* The figures of a decision never change; only the word of the one who decides is added, once. */
CREATE FUNCTION guard_purchase_decision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.status <> 'review' OR (to_jsonb(NEW) - 'status' - 'decided_by' - 'decided_at' - 'remark') <> (to_jsonb(OLD) - 'status' - 'decided_by' - 'decided_at' - 'remark') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'A decision cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER purchase_decisions_final BEFORE UPDATE ON purchase_decisions FOR EACH ROW EXECUTE FUNCTION guard_purchase_decision();

CREATE FUNCTION decision_request(request uuid, needed text) RETURNS purchase_requests
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  found_request public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(buyer, needed);
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  RETURN found_request;
END;
$$;

/* Do the request and every offer of the decision still stand as they were counted. */
CREATE FUNCTION decision_current(d purchase_decisions) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.purchase_requests r WHERE r.id = d.request_id AND r.current_revision = d.revision_no)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(d.body->'option'->'suppliers') s
      WHERE NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = d.request_id AND o.status = 'active' AND o.valid_until > statement_timestamp()
        AND o.current_version = (s.value->>'offerVersion')::integer AND public.rfq_supplier_no(o.request_id, o.id) = (s.value->>'supplierNo')::integer))
$$;

CREATE FUNCTION decision_json(d purchase_decisions, my_role text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN jsonb_build_object('id', d.id, 'requestId', d.request_id, 'no', d.no, 'revision', d.revision_no, 'kind', d.kind, 'totalMinor', d.total_minor::text, 'body', d.body, 'status', d.status,
    'createdAt', d.created_at, 'by', public.approval_person(d.company_id, d.created_by, my_role), 'decidedAt', d.decided_at, 'decidedBy', public.approval_person(d.company_id, d.decided_by, my_role), 'remark', d.remark,
    'current', public.decision_current(d), 'last', NOT EXISTS (SELECT 1 FROM public.purchase_decisions x WHERE x.request_id = d.request_id AND x.no > d.no));
END;
$$;

CREATE FUNCTION decision_save(request uuid, revision integer, chosen text, total bigint, content jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE;
  made public.purchase_decisions%ROWTYPE;
  last_no integer;
BEGIN
  PERFORM public.rfq_expire_requests();
  r := public.decision_request(request, 'buy');
  PERFORM 1 FROM public.purchase_requests WHERE id = r.id FOR UPDATE;
  IF r.status NOT IN ('open', 'expired') THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only an open or expired request can be decided'; END IF;
  SELECT coalesce(max(no), 0) INTO last_no FROM public.purchase_decisions WHERE request_id = r.id;
  IF last_no >= 50 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many decisions'; END IF;
  INSERT INTO public.purchase_decisions (request_id, company_id, no, revision_no, kind, total_minor, body, created_by)
  VALUES (r.id, r.buyer_company_id, last_no + 1, revision, chosen, total, content, nullif(current_setting('smpl.user_id', true), '')::uuid) RETURNING * INTO made;
  IF NOT public.decision_current(made) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The offers have changed'; END IF;
  RETURN public.decision_json(made, public.rfq_company_role(r.buyer_company_id));
END;
$$;

/* The last decision of a request, or a certain one. */
CREATE FUNCTION decision_read(request uuid, wanted integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE := public.decision_request(request, 'read');
  d public.purchase_decisions%ROWTYPE;
BEGIN
  SELECT * INTO d FROM public.purchase_decisions WHERE request_id = r.id AND (wanted IS NULL OR no = wanted) ORDER BY no DESC LIMIT 1;
  IF d.id IS NULL THEN
    IF wanted IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Decision not found'; END IF;
    RETURN NULL;
  END IF;
  RETURN public.decision_json(d, public.rfq_company_role(r.buyer_company_id));
END;
$$;

/* The word of the owner or an administrator about the last decision. Approved only while the request and the offers are the same. */
CREATE FUNCTION decision_decide(request uuid, wanted integer, verdict text, words text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE;
  d public.purchase_decisions%ROWTYPE;
BEGIN
  PERFORM public.rfq_expire_requests();
  r := public.decision_request(request, 'members');
  SELECT * INTO d FROM public.purchase_decisions WHERE request_id = r.id AND no = wanted FOR UPDATE;
  IF d.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Decision not found'; END IF;
  IF d.status <> 'review' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already decided'; END IF;
  IF EXISTS (SELECT 1 FROM public.purchase_decisions WHERE request_id = r.id AND no > d.no) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'There is a newer decision'; END IF;
  IF verdict NOT IN ('approved', 'returned') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'verdict'; END IF;
  IF verdict = 'returned' AND words IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'remark'; END IF;
  IF verdict = 'approved' AND (r.status NOT IN ('open', 'expired') OR NOT public.decision_current(d)) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The offers have changed'; END IF;
  UPDATE public.purchase_decisions SET status = verdict, decided_by = nullif(current_setting('smpl.user_id', true), '')::uuid, decided_at = now(), remark = words WHERE id = d.id RETURNING * INTO d;
  RETURN public.decision_json(d, public.rfq_company_role(r.buyer_company_id));
END;
$$;

/* For the list of purchases: where the last decision of every request stands. */
CREATE FUNCTION decision_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE buyer uuid := public.rfq_buyer_company();
BEGIN
  PERFORM public.rfq_require(buyer, 'read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('requestId', d.request_id, 'no', d.no, 'status', d.status, 'totalMinor', d.total_minor::text) ORDER BY d.created_at DESC), '[]'::jsonb)
    FROM (SELECT DISTINCT ON (request_id) * FROM public.purchase_decisions WHERE company_id = buyer ORDER BY request_id, no DESC) d);
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['decision_save(uuid, integer, text, bigint, jsonb)', 'decision_read(uuid, integer)', 'decision_decide(uuid, integer, text, text)', 'decision_list()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO smpl_app';
  END LOOP;
  FOREACH f IN ARRAY ARRAY['guard_purchase_decision()', 'decision_request(uuid, text)', 'decision_current(purchase_decisions)', 'decision_json(purchase_decisions, text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
  END LOOP;
END;
$$;
