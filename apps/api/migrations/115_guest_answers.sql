-- TAP-149 (ADR 0015): a supplier answers a request by its one-time link without an account. The first answer binds the link to a key that
-- only the browser of the supplier has; every change is a new version; taking the answer back erases the contacts, the prices and the files.
-- Off until guest_settings.enabled is set by the owner of the database: contacts of people without an account need a lawyer's word first.
CREATE TABLE guest_settings (one boolean PRIMARY KEY DEFAULT true CHECK (one), enabled boolean NOT NULL DEFAULT false);
INSERT INTO guest_settings DEFAULT VALUES;

CREATE TABLE link_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  link_id uuid NOT NULL UNIQUE REFERENCES request_links (id) ON DELETE CASCADE,
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  -- "Answer by a link N" for the buyer; it never moves, whoever else answers or leaves.
  no integer NOT NULL CHECK (no BETWEEN 1 AND 999),
  key_hash bytea NOT NULL CHECK (octet_length(key_hash) = 32),
  current_version integer NOT NULL DEFAULT 1,
  -- Said by the supplier about itself and checked by nobody.
  contact jsonb CHECK (jsonb_typeof(contact) = 'object' AND octet_length(contact::text) <= 4000),
  consent_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  UNIQUE (request_id, no),
  CHECK ((withdrawn_at IS NULL) = (contact IS NOT NULL))
);
CREATE TABLE link_answer_versions (
  answer_id uuid NOT NULL REFERENCES link_answers (id) ON DELETE CASCADE,
  version_no integer NOT NULL CHECK (version_no BETWEEN 1 AND 20),
  submission uuid NOT NULL,
  request_revision integer NOT NULL,
  valid_until timestamptz,
  body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object' AND octet_length(body::text) <= 200000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (answer_id, version_no),
  UNIQUE (answer_id, submission)
);
CREATE TABLE link_answer_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  answer_id uuid NOT NULL REFERENCES link_answers (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  type text NOT NULL CHECK (type IN ('pdf', 'xlsx', 'csv', 'docx', 'image')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 4194304),
  digest bytea NOT NULL CHECK (octet_length(digest) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (answer_id, digest)
);
-- What the buyer asks besides the prices. A change is a new number, and an answer to an earlier one is refused.
CREATE TABLE request_questionnaires (
  request_id uuid PRIMARY KEY REFERENCES purchase_requests (id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1,
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) <= 10 AND octet_length(items::text) <= 20000),
  updated_at timestamptz NOT NULL DEFAULT now()
);
DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['guest_settings', 'link_answers', 'link_answer_versions', 'link_answer_files', 'request_questionnaires'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;

ALTER TABLE rfq_notifications DROP CONSTRAINT rfq_notifications_kind_check;
ALTER TABLE rfq_notifications ADD CONSTRAINT rfq_notifications_kind_check CHECK (kind IN ('request_matched', 'request_invited', 'offer_received', 'supplier_selected', 'lines_allocated', 'request_rejected', 'report_resolved',
  'request_revised', 'contact_confirm', 'contacts_opened', 'contact_revoked', 'question_asked', 'question_answered', 'message_received', 'better_asked', 'better_answered', 'decision_asked', 'decision_approved', 'decision_returned', 'guest_answered'));

CREATE FUNCTION guests_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT enabled AND public.invites_enabled() FROM public.guest_settings $$;

/* A link that has got an answer opens for nobody but the one who answered. */
CREATE OR REPLACE FUNCTION invite_open(token bytea) RETURNS request_links
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE l public.request_links%ROWTYPE;
BEGIN
  IF public.invites_enabled() AND nullif(current_setting('smpl.user_id', true), '') IS NOT NULL THEN
    SELECT x.* INTO l FROM public.request_links x JOIN public.purchase_requests p ON p.id = x.request_id
    WHERE x.token_hash = token AND x.used_at IS NULL AND x.revoked_at IS NULL AND x.expires_at > now()
      AND p.status = 'open' AND p.offers_due_at > now() AND NOT public.rfq_company_blocked(p.buyer_company_id)
      AND NOT EXISTS (SELECT 1 FROM public.link_answers a WHERE a.link_id = x.id) FOR UPDATE OF x;
  END IF;
  IF l.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found'; END IF;
  RETURN l;
END;
$$;

/* The page of a link as in 109, and for the one who has answered also the answer. Used, revoked, expired, foreign and made-up ones are the same: null. */
CREATE FUNCTION link_facts(request uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('publicNo', p.public_no, 'categoryCode', p.category_code, 'offersDueAt', r.offers_due_at, 'title', r.title, 'cityCode', p.city_code, 'neededBy', r.needed_by, 'revision', r.revision_no, 'purpose', p.purpose,
    'deliveryMode', r.delivery_mode, 'paymentTerms', r.payment_terms, 'vatRequired', r.vat_required, 'partialAllowed', r.partial_allowed, 'description', r.description,
    'items', (SELECT jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'name', i.name, 'brand', i.brand, 'model', i.model, 'specs', i.specs, 'unit', i.unit_code, 'qty', trim_scale(i.requested_qty)::text, 'analogsAllowed', i.analogs_allowed) ORDER BY i.line_no)
      FROM public.request_items i WHERE i.request_id = p.id AND i.revision_no = r.revision_no))
  FROM public.purchase_requests p JOIN public.request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision WHERE p.id = request
$$;

CREATE OR REPLACE FUNCTION invite_peek(token bytea) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN l.shows_lines THEN public.link_facts(p.id) ELSE jsonb_build_object('publicNo', p.public_no, 'categoryCode', p.category_code, 'offersDueAt', p.offers_due_at) END || jsonb_build_object('expiresAt', l.expires_at)
  FROM public.request_links l JOIN public.purchase_requests p ON p.id = l.request_id
  WHERE public.invites_enabled() AND l.token_hash = token AND l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at > statement_timestamp()
    AND p.status = 'open' AND p.offers_due_at > statement_timestamp() AND NOT public.rfq_company_blocked(p.buyer_company_id) AND NOT EXISTS (SELECT 1 FROM public.link_answers a WHERE a.link_id = l.id)
$$;

/* The link for a guest: free and in time, or bound to this very key. A bound one lives until the offers close, not only its first week. */
CREATE FUNCTION guest_link(token bytea, secret bytea) RETURNS request_links
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT l.* FROM public.request_links l JOIN public.purchase_requests p ON p.id = l.request_id LEFT JOIN public.link_answers a ON a.link_id = l.id
  WHERE public.guests_enabled() AND l.token_hash = token AND l.shows_lines AND l.used_at IS NULL AND l.revoked_at IS NULL
    AND p.status = 'open' AND p.offers_due_at > statement_timestamp() AND NOT public.rfq_company_blocked(p.buyer_company_id)
    AND CASE WHEN a.id IS NULL THEN l.expires_at > statement_timestamp() ELSE a.withdrawn_at IS NULL AND secret IS NOT NULL AND a.key_hash = secret END
$$;

CREATE FUNCTION guest_answer_json(answer uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', a.id, 'linkId', a.link_id, 'no', a.no, 'version', a.current_version, 'revision', v.request_revision, 'contact', a.contact, 'body', v.body, 'sentAt', v.created_at, 'firstAt', a.created_at, 'withdrawnAt', a.withdrawn_at,
    'files', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'type', f.type, 'size', octet_length(f.content)) ORDER BY f.created_at, f.id), '[]'::jsonb) FROM public.link_answer_files f WHERE f.answer_id = a.id))
  FROM public.link_answers a LEFT JOIN public.link_answer_versions v ON v.answer_id = a.id AND v.version_no = a.current_version WHERE a.id = answer
$$;

CREATE FUNCTION guest_look(token bytea, secret bytea) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.link_facts(l.request_id) || jsonb_build_object('guest', true, 'expiresAt', l.expires_at, 'questions', (SELECT jsonb_build_object('version', q.version, 'items', q.items) FROM public.request_questionnaires q WHERE q.request_id = l.request_id),
    'answer', (SELECT public.guest_answer_json(a.id) FROM public.link_answers a WHERE a.link_id = l.id))
  FROM public.guest_link(token, secret) l WHERE l.id IS NOT NULL
$$;

/* An answer or its next version. The same submission again changes nothing and says the same. */
CREATE FUNCTION guest_send(token bytea, secret bytea, sending uuid, revision integer, questions integer, about jsonb, content jsonb, words jsonb, until timestamptz, consent text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  l public.request_links%ROWTYPE;
  a public.link_answers%ROWTYPE;
  r public.purchase_requests%ROWTYPE;
  x record;
BEGIN
  PERFORM 1 FROM public.request_links k WHERE k.token_hash = token FOR UPDATE;
  SELECT * INTO l FROM public.guest_link(token, secret);
  IF l.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found'; END IF;
  SELECT * INTO a FROM public.link_answers k WHERE k.link_id = l.id;
  IF a.id IS NOT NULL AND EXISTS (SELECT 1 FROM public.link_answer_versions v WHERE v.answer_id = a.id AND v.submission = sending) THEN RETURN public.guest_answer_json(a.id); END IF;
  -- The request is held, so that answers get their numbers in turn and a new revision cannot slip in between.
  SELECT * INTO r FROM public.purchase_requests p WHERE p.id = l.request_id FOR UPDATE;
  IF r.current_revision <> revision OR coalesce((SELECT q.version FROM public.request_questionnaires q WHERE q.request_id = r.id), 0) <> questions THEN RAISE EXCEPTION USING ERRCODE = 'SM154', MESSAGE = 'revision'; END IF;
  FOR x IN SELECT key, value FROM jsonb_each_text(words) LOOP PERFORM public.legal_clean_text(x.value, x.key, 1, 1000); END LOOP;
  IF a.id IS NULL THEN
    INSERT INTO public.link_answers (link_id, request_id, no, key_hash, contact, consent_version)
    VALUES (l.id, r.id, (SELECT coalesce(max(k.no), 0) + 1 FROM public.link_answers k WHERE k.request_id = r.id), secret, about, consent) RETURNING * INTO a;
  ELSE
    IF a.current_version >= 20 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many versions'; END IF;
    UPDATE public.link_answers SET current_version = current_version + 1, contact = about, consent_version = consent WHERE id = a.id RETURNING * INTO a;
  END IF;
  INSERT INTO public.link_answer_versions (answer_id, version_no, submission, request_revision, valid_until, body) VALUES (a.id, a.current_version, sending, revision, until, content);
  PERFORM public.answer_tell(r.buyer_company_id, 'buy', 'guest_answered', r.id, 'guest:' || a.id || ':' || a.current_version);
  RETURN public.guest_answer_json(a.id);
END;
$$;

/* The answer of this key, for a file or for taking it back. */
CREATE FUNCTION guest_own(token bytea, secret bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE mine uuid;
BEGIN
  SELECT a.id INTO mine FROM public.guest_link(token, secret) l JOIN public.link_answers a ON a.link_id = l.id FOR UPDATE OF a;
  IF mine IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found'; END IF;
  RETURN mine;
END;
$$;

CREATE FUNCTION guest_add_file(token bytea, secret bytea, called text, kind text, bytes bytea, mark bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE mine uuid := public.guest_own(token, secret);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.link_answer_files f WHERE f.answer_id = mine AND f.digest = mark) THEN
    IF (SELECT count(*) FROM public.link_answer_files f WHERE f.answer_id = mine) >= 5 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many files'; END IF;
    INSERT INTO public.link_answer_files (answer_id, name, type, content, digest) VALUES (mine, called, kind, bytes, mark);
  END IF;
  RETURN public.guest_answer_json(mine)->'files';
END;
$$;

CREATE FUNCTION guest_drop_file(token bytea, secret bytea, file uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE mine uuid := public.guest_own(token, secret);
BEGIN
  DELETE FROM public.link_answer_files f WHERE f.answer_id = mine AND f.id = file;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
END;
$$;

/* Taken back: who it was, the prices and the files are erased; the number stays, so that others keep theirs. The link does not open again. */
CREATE FUNCTION guest_withdraw(token bytea, secret bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE mine uuid := public.guest_own(token, secret);
BEGIN
  DELETE FROM public.link_answer_files WHERE answer_id = mine;
  DELETE FROM public.link_answer_versions WHERE answer_id = mine;
  UPDATE public.link_answers SET contact = NULL, withdrawn_at = now() WHERE id = mine;
END;
$$;

-- ---------- The buyer ----------
/* Contacts are for those who may buy; a viewer sees the company and the prices. */
CREATE FUNCTION guest_answers(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE := public.decision_request(request, 'read');
  buys boolean := public.rfq_role_allows(public.rfq_company_role(r.buyer_company_id), 'buy');
BEGIN
  IF NOT public.guests_enabled() THEN RETURN jsonb_build_object('enabled', false, 'items', '[]'::jsonb, 'questions', NULL); END IF;
  RETURN jsonb_build_object('enabled', true, 'questions', (SELECT jsonb_build_object('version', q.version, 'items', q.items) FROM public.request_questionnaires q WHERE q.request_id = r.id),
    'items', (SELECT coalesce(jsonb_agg(CASE WHEN buys OR a.contact IS NULL THEN x.j ELSE jsonb_set(x.j, '{contact}', jsonb_build_object('company', a.contact->'company', 'kind', a.contact->'kind')) END ORDER BY a.no), '[]'::jsonb)
      FROM public.link_answers a CROSS JOIN LATERAL (SELECT public.guest_answer_json(a.id) AS j) x WHERE a.request_id = r.id));
END;
$$;

CREATE FUNCTION guest_file(request uuid, file uuid) RETURNS TABLE (name text, type text, content bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.purchase_requests%ROWTYPE := public.decision_request(request, 'read');
BEGIN
  RETURN QUERY SELECT f.name, f.type, f.content FROM public.link_answer_files f JOIN public.link_answers a ON a.id = f.answer_id WHERE f.id = file AND a.request_id = r.id AND public.guests_enabled();
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
END;
$$;

CREATE FUNCTION guest_questions(request uuid, wanted jsonb, words jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE;
  x record;
BEGIN
  IF NOT public.guests_enabled() THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  r := public.decision_request(request, 'buy');
  PERFORM 1 FROM public.purchase_requests p WHERE p.id = r.id FOR UPDATE;
  IF r.status NOT IN ('draft', 'open') THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The request is no longer open'; END IF;
  FOR x IN SELECT key, value FROM jsonb_each_text(words) LOOP PERFORM public.legal_clean_text(x.value, x.key, 1, 1000); END LOOP;
  INSERT INTO public.request_questionnaires AS q (request_id, items) VALUES (r.id, wanted)
  ON CONFLICT (request_id) DO UPDATE SET version = q.version + 1, items = excluded.items, updated_at = now() WHERE q.items <> excluded.items;
  RETURN (SELECT jsonb_build_object('version', q.version, 'items', q.items) FROM public.request_questionnaires q WHERE q.request_id = r.id);
END;
$$;

/* A decision may stand on answers by links as well: numbers from 1001. */
CREATE OR REPLACE FUNCTION decision_current(d purchase_decisions) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.purchase_requests r WHERE r.id = d.request_id AND r.current_revision = d.revision_no)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(d.body->'option'->'suppliers') s
      WHERE NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = d.request_id AND o.status = 'active' AND o.valid_until > statement_timestamp()
        AND o.current_version = (s.value->>'offerVersion')::integer AND public.rfq_supplier_no(o.request_id, o.id) = (s.value->>'supplierNo')::integer)
      AND NOT EXISTS (SELECT 1 FROM public.link_answers a JOIN public.link_answer_versions v ON v.answer_id = a.id AND v.version_no = a.current_version
        WHERE a.request_id = d.request_id AND a.withdrawn_at IS NULL AND v.valid_until > statement_timestamp() AND a.no + 1000 = (s.value->>'supplierNo')::integer AND a.current_version = (s.value->>'offerVersion')::integer))
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['guests_enabled()', 'link_facts(uuid)', 'guest_link(bytea, bytea)', 'guest_answer_json(uuid)', 'guest_look(bytea, bytea)', 'guest_send(bytea, bytea, uuid, integer, integer, jsonb, jsonb, jsonb, timestamptz, text)', 'guest_own(bytea, bytea)',
    'guest_add_file(bytea, bytea, text, text, bytea, bytea)', 'guest_drop_file(bytea, bytea, uuid)', 'guest_withdraw(bytea, bytea)', 'guest_answers(uuid)', 'guest_file(uuid, uuid)', 'guest_questions(uuid, jsonb, jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION guest_look(bytea, bytea), guest_send(bytea, bytea, uuid, integer, integer, jsonb, jsonb, jsonb, timestamptz, text), guest_add_file(bytea, bytea, text, text, bytea, bytea), guest_drop_file(bytea, bytea, uuid),
  guest_withdraw(bytea, bytea), guest_answers(uuid), guest_file(uuid, uuid), guest_questions(uuid, jsonb, jsonb) TO smpl_app;
