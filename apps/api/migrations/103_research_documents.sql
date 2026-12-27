-- TAP-118: Procurement Intelligence 2.0 - documents of a research, its journal, plans with counters (ADR 0008).
-- Behind research_settings.enabled like everything of 096. The price requests are not touched.
ALTER TABLE research_settings
  ADD COLUMN limits_enforced boolean NOT NULL DEFAULT false, -- a plan limits nothing until the founder decides so
  ADD COLUMN company_bytes bigint NOT NULL DEFAULT 52428800 CHECK (company_bytes > 0),
  ADD COLUMN daily_uploads integer NOT NULL DEFAULT 100 CHECK (daily_uploads > 0);

CREATE TABLE research_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  research_id uuid NOT NULL REFERENCES researches (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id),
  kind text NOT NULL CHECK (kind IN ('offer', 'technical')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  type text NOT NULL CHECK (type IN ('pdf', 'xlsx', 'csv', 'docx', 'image')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 4194304),
  sha256 bytea NOT NULL CHECK (octet_length(sha256) = 32),
  -- What the rules have read. It is a proposal: nothing of it is in the research until a person confirms.
  found jsonb NOT NULL CHECK (jsonb_typeof(found) = 'object' AND octet_length(found::text) <= 1000000),
  confirmed_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (research_id, sha256)
);
CREATE INDEX research_documents_company ON research_documents (company_id);

-- Who did what and when. No content of a purchase here: only the kind of the action and a number or a file type.
CREATE TABLE research_journal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  research_id uuid NOT NULL REFERENCES researches (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id),
  action text NOT NULL CHECK (action IN ('created', 'saved', 'archived', 'unarchived', 'uploaded', 'opened', 'confirmed', 'removed', 'fixed', 'remarked', 'exported', 'carried')),
  detail text CHECK (char_length(detail) <= 60),
  actor uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX research_journal_research ON research_journal (research_id, id DESC);
CREATE INDEX research_journal_uploads ON research_journal (company_id, created_at) WHERE action = 'uploaded';

-- NULL: no limit. The numbers are the founder's to set; they change here, not in the code.
CREATE TABLE intelligence_plans (
  code text PRIMARY KEY CHECK (code IN ('basic', 'pro', 'business', 'enterprise')),
  sort integer NOT NULL,
  researches integer CHECK (researches >= 0),
  documents integer CHECK (documents >= 0),
  ai integer CHECK (ai >= 0),
  exports integer CHECK (exports >= 0)
);
INSERT INTO intelligence_plans (code, sort, researches, documents, ai, exports) VALUES
  ('basic', 1, 5, 20, 0, 10), ('pro', 2, 50, 300, 200, 200), ('business', 3, 300, 2000, 2000, 2000), ('enterprise', 4, NULL, NULL, NULL, NULL);
CREATE TABLE company_intelligence (
  company_id uuid PRIMARY KEY REFERENCES companies (id) ON DELETE CASCADE,
  plan text NOT NULL REFERENCES intelligence_plans (code),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE intelligence_usage (
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  month date NOT NULL,
  what text NOT NULL CHECK (what IN ('researches', 'documents', 'ai', 'exports')),
  used integer NOT NULL CHECK (used >= 0),
  PRIMARY KEY (company_id, month, what)
);

DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['research_documents', 'research_journal', 'intelligence_plans', 'company_intelligence', 'intelligence_usage'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;

CREATE FUNCTION guard_research_journal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$ BEGIN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The journal is not changed'; END; $$;
CREATE TRIGGER research_journal_fixed BEFORE UPDATE ON research_journal FOR EACH ROW EXECUTE FUNCTION guard_research_journal();

CREATE FUNCTION research_log(research uuid, did text, about text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('read');
  r := public.research_own(research);
  INSERT INTO public.research_journal (research_id, company_id, action, detail, actor)
  VALUES (r.id, r.company_id, did, about, nullif(current_setting('smpl.user_id', true), '')::uuid);
END;
$$;

CREATE FUNCTION research_history(research uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('read');
  r := public.research_own(research);
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('action', j.action, 'detail', j.detail, 'role', j.role, 'mine', j.mine, 'at', j.created_at) ORDER BY j.id DESC)
    FROM (SELECT x.id, x.action, x.detail, x.created_at, x.actor = nullif(current_setting('smpl.user_id', true), '')::uuid AS mine, m.role
      FROM public.research_journal x LEFT JOIN public.company_members m ON m.company_id = x.company_id AND m.user_id = x.actor
      WHERE x.research_id = r.id ORDER BY x.id DESC LIMIT 100) j), '[]'::jsonb);
END;
$$;

/* Counts a use of the month. With limits_enforced off it only counts: nobody is stopped by a plan. */
CREATE FUNCTION intelligence_spend(kind text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  most integer;
  now_used integer;
BEGIN
  PERFORM public.research_require('read');
  INSERT INTO public.intelligence_usage AS u (company_id, month, what, used)
  VALUES (company, date_trunc('month', now() AT TIME ZONE 'Asia/Almaty')::date, kind, 1)
  ON CONFLICT (company_id, month, what) DO UPDATE SET used = u.used + 1 RETURNING used INTO now_used;
  IF NOT (SELECT limits_enforced FROM public.research_settings) THEN RETURN; END IF;
  SELECT CASE kind WHEN 'researches' THEN p.researches WHEN 'documents' THEN p.documents WHEN 'ai' THEN p.ai ELSE p.exports END INTO most
  FROM public.intelligence_plans p WHERE p.code = coalesce((SELECT plan FROM public.company_intelligence WHERE company_id = company), 'basic');
  IF now_used > most THEN RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = 'intelligence_' || kind; END IF;
END;
$$;

CREATE FUNCTION intelligence_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  own text;
BEGIN
  PERFORM public.research_require('read');
  own := coalesce((SELECT plan FROM public.company_intelligence WHERE company_id = company), 'basic');
  RETURN (SELECT jsonb_build_object('plan', p.code, 'enforced', s.limits_enforced,
      'limits', jsonb_build_object('researches', p.researches, 'documents', p.documents, 'ai', p.ai, 'exports', p.exports),
      'used', coalesce((SELECT jsonb_object_agg(what, used) FROM public.intelligence_usage WHERE company_id = company AND month = date_trunc('month', now() AT TIME ZONE 'Asia/Almaty')::date), '{}'::jsonb))
    FROM public.intelligence_plans p, public.research_settings s WHERE p.code = own LIMIT 1);
END;
$$;

CREATE FUNCTION research_document_part(d research_documents) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT jsonb_build_object('id', d.id, 'kind', d.kind, 'name', d.name, 'type', d.type, 'size', octet_length(d.content), 'confirmedAt', d.confirmed_at, 'createdAt', d.created_at,
  'items', coalesce(jsonb_array_length(d.found->'items'), 0), 'lines', coalesce(jsonb_array_length(d.found->'lines'), 0)) $$;

CREATE FUNCTION research_documents_of(research uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('read');
  r := public.research_own(research);
  RETURN coalesce((SELECT jsonb_agg(public.research_document_part(d) ORDER BY d.created_at, d.id) FROM public.research_documents d WHERE d.research_id = r.id), '[]'::jsonb);
END;
$$;

/* Asked before a file is read, so a stranger or a full company costs no work. */
CREATE FUNCTION research_may_upload(research uuid, bytes integer, digest bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('buy');
  r := public.research_own(research);
  IF r.archived_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The research is archived'; END IF;
  PERFORM 1 FROM public.companies WHERE id = r.company_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.research_documents WHERE research_id = r.id AND sha256 = digest) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Document already added'; END IF;
  IF (SELECT count(*) FROM public.research_documents WHERE research_id = r.id) >= 20 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many documents'; END IF;
  IF (SELECT coalesce(sum(octet_length(content)), 0) FROM public.research_documents WHERE company_id = r.company_id) + bytes > (SELECT company_bytes FROM public.research_settings) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'No room for documents';
  END IF;
  IF (SELECT count(*) FROM public.research_journal WHERE company_id = r.company_id AND action = 'uploaded' AND created_at > now() - interval '1 day') >= (SELECT daily_uploads FROM public.research_settings) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = 'research_uploads';
  END IF;
END;
$$;

CREATE FUNCTION research_add_document(research uuid, new_kind text, new_name text, new_type text, bytes bytea, digest bytea, facts jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.researches%ROWTYPE;
  made uuid;
BEGIN
  PERFORM public.research_may_upload(research, octet_length(bytes), digest);
  r := public.research_own(research);
  INSERT INTO public.research_documents (research_id, company_id, kind, name, type, content, sha256, found, created_by)
  VALUES (r.id, r.company_id, new_kind, new_name, new_type, bytes, digest, facts, nullif(current_setting('smpl.user_id', true), '')::uuid) RETURNING id INTO made;
  PERFORM public.intelligence_spend('documents');
  PERFORM public.research_log(r.id, 'uploaded', new_type);
  RETURN made;
END;
$$;

CREATE FUNCTION research_document(research uuid, document uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.researches%ROWTYPE;
  d public.research_documents%ROWTYPE;
BEGIN
  PERFORM public.research_require('read');
  r := public.research_own(research);
  SELECT * INTO d FROM public.research_documents WHERE id = document AND research_id = r.id;
  IF d.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
  RETURN public.research_document_part(d) || jsonb_build_object('found', d.found);
END;
$$;

CREATE FUNCTION research_document_file(research uuid, document uuid) RETURNS TABLE (name text, type text, content bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('read');
  r := public.research_own(research);
  RETURN QUERY SELECT d.name, d.type, d.content FROM public.research_documents d WHERE d.id = document AND d.research_id = r.id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
  PERFORM public.research_log(r.id, 'opened', NULL);
END;
$$;

/* After the confirmed values are saved into the research, in the same transaction. Once: a second click would add the prices again. */
CREATE FUNCTION research_confirm_document(research uuid, document uuid, added integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('buy');
  r := public.research_own(research);
  UPDATE public.research_documents SET confirmed_at = now() WHERE id = document AND research_id = r.id AND confirmed_at IS NULL;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.research_documents WHERE id = document AND research_id = r.id) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Document already confirmed'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found';
  END IF;
  PERFORM public.research_log(r.id, 'confirmed', added::text);
END;
$$;

CREATE FUNCTION research_remove_document(research uuid, document uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('buy');
  r := public.research_own(research);
  DELETE FROM public.research_documents WHERE id = document AND research_id = r.id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
  PERFORM public.research_log(r.id, 'removed', NULL);
END;
$$;

/* The company's own earlier purchases of the same section: from its other researches, nobody else's. */
CREATE FUNCTION research_past_prices(research uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('read');
  r := public.research_own(research);
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('research', x.title, 'price', x.p - 'doc') ORDER BY x.p->>'date' DESC)
    FROM (SELECT o.title, p.value AS p FROM public.researches o, jsonb_array_elements(o.body->'prices') p
      WHERE o.company_id = r.company_id AND o.id <> r.id AND o.category_code = r.category_code AND p.value->>'kind' IN ('own', 'contract') AND p.value->>'unit' = r.body->'need'->>'unit'
      ORDER BY p.value->>'date' DESC LIMIT 50) x), '[]'::jsonb);
END;
$$;

/* The only way from a research to a price request: an approved commercial version, by a person who may buy. Publishes nothing. */
CREATE FUNCTION research_carry(research uuid, wanted integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.researches%ROWTYPE;
  v jsonb;
BEGIN
  PERFORM public.research_require('buy');
  r := public.research_own(research);
  v := public.research_version(research, wanted);
  IF v->>'context' <> 'commercial' OR r.context <> 'commercial' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'A regulated research stays inside'; END IF;
  IF v->>'status' <> 'approved' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The version is not approved'; END IF;
  PERFORM public.research_log(r.id, 'carried', wanted::text);
  RETURN v;
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['research_log(uuid, text, text)', 'research_history(uuid)', 'intelligence_spend(text)', 'intelligence_state()', 'research_documents_of(uuid)', 'research_may_upload(uuid, integer, bytea)',
    'research_add_document(uuid, text, text, text, bytea, bytea, jsonb)', 'research_document(uuid, uuid)', 'research_document_file(uuid, uuid)', 'research_confirm_document(uuid, uuid, integer)',
    'research_remove_document(uuid, uuid)', 'research_past_prices(uuid)', 'research_carry(uuid, integer)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO smpl_app';
  END LOOP;
  FOREACH f IN ARRAY ARRAY['guard_research_journal()', 'research_document_part(research_documents)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
  END LOOP;
END;
$$;
