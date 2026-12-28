-- TAP-119: many positions at once (ADR 0009). A group is a list of ordinary researches: each position is counted as before, the group
-- adds the sum, the documents that serve several positions, and versions of the whole list. Behind research_settings.enabled.
CREATE TABLE research_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 200),
  context text NOT NULL CHECK (context IN ('commercial', 'state', 'quasi', 'subsoil', 'internal')),
  archived_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX research_groups_company ON research_groups (company_id, updated_at DESC);

ALTER TABLE researches
  ADD COLUMN group_id uuid REFERENCES research_groups (id),
  ADD COLUMN group_no integer CHECK (group_no > 0),
  ADD CONSTRAINT researches_group_place CHECK ((group_id IS NULL) = (group_no IS NULL)),
  ADD CONSTRAINT researches_group_no UNIQUE (group_id, group_no);

-- An offer for the whole list belongs to the list, a data sheet to its position.
ALTER TABLE research_documents
  ALTER COLUMN research_id DROP NOT NULL,
  ADD COLUMN group_id uuid REFERENCES research_groups (id) ON DELETE CASCADE,
  ADD CONSTRAINT research_documents_place CHECK (num_nonnulls(research_id, group_id) = 1),
  ADD CONSTRAINT research_documents_group_once UNIQUE (group_id, sha256);
ALTER TABLE research_journal
  ALTER COLUMN research_id DROP NOT NULL,
  ADD COLUMN group_id uuid REFERENCES research_groups (id) ON DELETE CASCADE,
  ADD CONSTRAINT research_journal_place CHECK (num_nonnulls(research_id, group_id) = 1);
CREATE INDEX research_journal_group ON research_journal (group_id, id DESC) WHERE group_id IS NOT NULL;

-- The content of the positions is in research_versions, which never changes: here are only their numbers and the sum of that day.
CREATE TABLE research_group_versions (
  group_id uuid NOT NULL REFERENCES research_groups (id) ON DELETE CASCADE,
  version_no integer NOT NULL CHECK (version_no > 0),
  title text NOT NULL,
  context text NOT NULL,
  positions jsonb NOT NULL CHECK (jsonb_typeof(positions) = 'array'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  status text NOT NULL DEFAULT 'review' CHECK (status IN ('review', 'approved', 'returned')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, version_no)
);
CREATE TRIGGER research_group_versions_fixed BEFORE UPDATE ON research_group_versions FOR EACH ROW EXECUTE FUNCTION guard_research_version();
CREATE TABLE research_group_remarks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id uuid NOT NULL,
  version_no integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('comment', 'approved', 'returned')),
  body text CHECK (char_length(body) BETWEEN 1 AND 2000),
  author uuid NOT NULL,
  author_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (group_id, version_no) REFERENCES research_group_versions (group_id, version_no) ON DELETE CASCADE,
  CHECK (kind = 'approved' OR body IS NOT NULL)
);
CREATE INDEX research_group_remarks_version ON research_group_remarks (group_id, version_no, id);

DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['research_groups', 'research_group_versions', 'research_group_remarks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;

/* Where a document or a line of the journal belongs: a research or a list of the company. of_group: the list a research stands in. */
CREATE FUNCTION research_place(place uuid) RETURNS TABLE (research_id uuid, group_id uuid, company_id uuid, archived boolean, of_group uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  RETURN QUERY SELECT r.id, NULL::uuid, r.company_id, r.archived_at IS NOT NULL, r.group_id FROM public.researches r WHERE r.id = place AND r.company_id = company
    UNION ALL SELECT NULL::uuid, g.id, g.company_id, g.archived_at IS NOT NULL, NULL::uuid FROM public.research_groups g WHERE g.id = place AND g.company_id = company;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Research not found'; END IF;
END;
$$;

CREATE FUNCTION research_group_own(list uuid) RETURNS research_groups
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE found_row public.research_groups%ROWTYPE;
BEGIN
  SELECT * INTO found_row FROM public.research_groups WHERE id = list AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid;
  IF found_row.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Research not found'; END IF;
  RETURN found_row;
END;
$$;

-- What was written for one research now takes a list too; for a research nothing changes.
CREATE OR REPLACE FUNCTION research_log(research uuid, did text, about text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE p record;
BEGIN
  PERFORM public.research_require('read');
  SELECT * INTO p FROM public.research_place(research);
  INSERT INTO public.research_journal (research_id, group_id, company_id, action, detail, actor)
  VALUES (p.research_id, p.group_id, p.company_id, did, about, nullif(current_setting('smpl.user_id', true), '')::uuid);
END;
$$;

CREATE OR REPLACE FUNCTION research_history(research uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE p record;
BEGIN
  PERFORM public.research_require('read');
  SELECT * INTO p FROM public.research_place(research);
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('action', j.action, 'detail', j.detail, 'role', j.role, 'mine', j.mine, 'at', j.created_at) ORDER BY j.id DESC)
    FROM (SELECT x.id, x.action, x.detail, x.created_at, x.actor = nullif(current_setting('smpl.user_id', true), '')::uuid AS mine, m.role
      FROM public.research_journal x LEFT JOIN public.company_members m ON m.company_id = x.company_id AND m.user_id = x.actor
      WHERE (x.research_id = p.research_id OR x.group_id = p.group_id) ORDER BY x.id DESC LIMIT 100) j), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION research_documents_of(research uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE p record;
BEGIN
  PERFORM public.research_require('read');
  SELECT * INTO p FROM public.research_place(research);
  RETURN coalesce((SELECT jsonb_agg(public.research_document_part(d) || CASE WHEN d.group_id = p.of_group THEN jsonb_build_object('group', d.group_id) ELSE '{}'::jsonb END ORDER BY d.created_at, d.id) FROM public.research_documents d WHERE (d.research_id = p.research_id OR d.group_id = p.group_id OR d.group_id = p.of_group)), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION research_may_upload(research uuid, bytes integer, digest bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE p record;
BEGIN
  PERFORM public.research_require('buy');
  SELECT * INTO p FROM public.research_place(research);
  IF p.archived THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The research is archived'; END IF;
  PERFORM 1 FROM public.companies WHERE id = p.company_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.research_documents d WHERE (d.research_id = p.research_id OR d.group_id = p.group_id) AND d.sha256 = digest) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Document already added'; END IF;
  IF (SELECT count(*) FROM public.research_documents d WHERE (d.research_id = p.research_id OR d.group_id = p.group_id)) >= 20 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many documents'; END IF;
  IF (SELECT coalesce(sum(octet_length(content)), 0) FROM public.research_documents WHERE company_id = p.company_id) + bytes > (SELECT company_bytes FROM public.research_settings) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'No room for documents';
  END IF;
  IF (SELECT count(*) FROM public.research_journal WHERE company_id = p.company_id AND action = 'uploaded' AND created_at > now() - interval '1 day') >= (SELECT daily_uploads FROM public.research_settings) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = 'research_uploads';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION research_add_document(research uuid, new_kind text, new_name text, new_type text, bytes bytea, digest bytea, facts jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  p record;
  made uuid;
BEGIN
  PERFORM public.research_may_upload(research, octet_length(bytes), digest);
  SELECT * INTO p FROM public.research_place(research);
  IF p.group_id IS NOT NULL AND new_kind <> 'offer' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind'; END IF;
  INSERT INTO public.research_documents (research_id, group_id, company_id, kind, name, type, content, sha256, found, created_by)
  VALUES (p.research_id, p.group_id, p.company_id, new_kind, new_name, new_type, bytes, digest, facts, nullif(current_setting('smpl.user_id', true), '')::uuid) RETURNING id INTO made;
  PERFORM public.intelligence_spend('documents');
  PERFORM public.research_log(research, 'uploaded', new_type);
  RETURN made;
END;
$$;

CREATE OR REPLACE FUNCTION research_document(research uuid, document uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  p record;
  found_row public.research_documents%ROWTYPE;
BEGIN
  PERFORM public.research_require('read');
  SELECT * INTO p FROM public.research_place(research);
  SELECT d.* INTO found_row FROM public.research_documents d WHERE d.id = document AND (d.research_id = p.research_id OR d.group_id = p.group_id OR d.group_id = p.of_group);
  IF found_row.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
  RETURN public.research_document_part(found_row) || jsonb_build_object('found', found_row.found) || CASE WHEN found_row.group_id = p.of_group THEN jsonb_build_object('group', found_row.group_id) ELSE '{}'::jsonb END;
END;
$$;

CREATE OR REPLACE FUNCTION research_document_file(research uuid, document uuid) RETURNS TABLE (name text, type text, content bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE p record;
BEGIN
  PERFORM public.research_require('read');
  SELECT * INTO p FROM public.research_place(research);
  RETURN QUERY SELECT d.name, d.type, d.content FROM public.research_documents d WHERE d.id = document AND (d.research_id = p.research_id OR d.group_id = p.group_id OR d.group_id = p.of_group);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
  PERFORM public.research_log(research, 'opened', NULL);
END;
$$;

CREATE OR REPLACE FUNCTION research_confirm_document(research uuid, document uuid, added integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE p record;
BEGIN
  PERFORM public.research_require('buy');
  SELECT * INTO p FROM public.research_place(research);
  UPDATE public.research_documents d SET confirmed_at = now() WHERE d.id = document AND (d.research_id = p.research_id OR d.group_id = p.group_id) AND d.confirmed_at IS NULL;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.research_documents d WHERE d.id = document AND (d.research_id = p.research_id OR d.group_id = p.group_id)) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Document already confirmed'; END IF;
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found';
  END IF;
  PERFORM public.research_log(research, 'confirmed', added::text);
END;
$$;

CREATE OR REPLACE FUNCTION research_remove_document(research uuid, document uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE p record;
BEGIN
  PERFORM public.research_require('buy');
  SELECT * INTO p FROM public.research_place(research);
  DELETE FROM public.research_documents d WHERE d.id = document AND (d.research_id = p.research_id OR d.group_id = p.group_id);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
  PERFORM public.research_log(research, 'removed', NULL);
END;
$$;

CREATE OR REPLACE FUNCTION research_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'categoryCode', r.category_code, 'context', r.context,
      'archived', r.archived_at IS NOT NULL, 'group', r.group_id, 'updatedAt', r.updated_at, 'prices', jsonb_array_length(r.body->'prices'),
      'version', v.version_no, 'versionStatus', v.status, 'changed', v.revision IS DISTINCT FROM r.revision) ORDER BY r.updated_at DESC, r.id)
    FROM public.researches r
    LEFT JOIN LATERAL (SELECT version_no, status, revision FROM public.research_versions WHERE research_id = r.id ORDER BY version_no DESC LIMIT 1) v ON true
    WHERE r.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION research_read(research uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('read');
  r := public.research_own(research);
  RETURN jsonb_build_object('id', r.id, 'title', r.title, 'categoryCode', r.category_code, 'context', r.context, 'body', r.body, 'revision', r.revision,
    'archived', r.archived_at IS NOT NULL,
    'group', (SELECT jsonb_build_object('id', g.id, 'title', g.title, 'no', r.group_no) FROM public.research_groups g WHERE g.id = r.group_id), 'updatedAt', r.updated_at,
    'versions', coalesce((SELECT jsonb_agg(jsonb_build_object('no', version_no, 'status', status, 'createdAt', created_at, 'current', revision = r.revision) ORDER BY version_no DESC)
      FROM public.research_versions WHERE research_id = r.id), '[]'::jsonb));
END;
$$;

/* The limit of 500 is for researches on their own; the lists have limits of their own. */
CREATE OR REPLACE FUNCTION research_save(research uuid, opened integer, new_title text, category text, new_context text, content jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  r public.researches%ROWTYPE;
  saved uuid;
BEGIN
  PERFORM public.research_require('buy');
  IF NOT EXISTS (SELECT 1 FROM public.rfq_categories WHERE code = category AND parent_code IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categoryCode';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.rfq_units WHERE code = content->'need'->>'unit') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'unit'; END IF;
  IF research IS NULL THEN
    PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
    IF (SELECT count(*) FROM public.researches WHERE company_id = company AND group_id IS NULL) >= 500 THEN
      RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many researches';
    END IF;
    INSERT INTO public.researches (company_id, title, category_code, context, body, created_by)
    VALUES (company, new_title, category, new_context, content, me) RETURNING id INTO saved;
    RETURN saved;
  END IF;
  r := public.research_own(research);
  SELECT * INTO r FROM public.researches WHERE id = research FOR UPDATE;
  IF r.archived_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The research is archived'; END IF;
  IF (r.title, r.category_code, r.context, r.body) IS NOT DISTINCT FROM (new_title, category, new_context, content) THEN RETURN r.id; END IF;
  IF opened IS DISTINCT FROM r.revision THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Research changed by a colleague'; END IF;
  -- What began as a regulated purchase does not turn into a commercial one: its needs must not reach the open requests.
  IF r.context <> 'commercial' AND new_context = 'commercial' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'context'; END IF;
  UPDATE public.researches SET title = new_title, category_code = category, context = new_context, body = content, revision = revision + 1, updated_at = now() WHERE id = r.id;
  RETURN r.id;
END;
$$;

CREATE FUNCTION research_group_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'title', g.title, 'context', g.context, 'archived', g.archived_at IS NOT NULL,
      'updatedAt', greatest(g.updated_at, p.at), 'positions', coalesce(p.n, 0), 'priced', coalesce(p.priced, 0), 'version', v.version_no, 'versionStatus', v.status) ORDER BY greatest(g.updated_at, p.at) DESC, g.id)
    FROM public.research_groups g
    LEFT JOIN LATERAL (SELECT count(*) AS n, count(*) FILTER (WHERE jsonb_array_length(r.body->'prices') > 0) AS priced, max(r.updated_at) AS at FROM public.researches r WHERE r.group_id = g.id AND r.archived_at IS NULL) p ON true
    LEFT JOIN LATERAL (SELECT version_no, status FROM public.research_group_versions WHERE group_id = g.id ORDER BY version_no DESC LIMIT 1) v ON true
    WHERE g.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid), '[]'::jsonb);
END;
$$;

CREATE FUNCTION research_group_create(new_title text, new_context text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  made uuid;
BEGIN
  PERFORM public.research_require('buy');
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  IF (SELECT count(*) FROM public.research_groups WHERE company_id = company) >= 100 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many researches'; END IF;
  INSERT INTO public.research_groups (company_id, title, context, created_by) VALUES (company, new_title, new_context, nullif(current_setting('smpl.user_id', true), '')::uuid) RETURNING id INTO made;
  PERFORM public.research_log(made, 'created', NULL);
  RETURN made;
END;
$$;

/* Adds positions, all or none: [{ title, categoryCode, body }]. Each is a research of its own and counts as one. */
CREATE FUNCTION research_group_add(list uuid, items jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g public.research_groups%ROWTYPE;
  item jsonb;
  n integer := 0;
  next_no integer;
  made uuid;
BEGIN
  PERFORM public.research_require('buy');
  g := public.research_group_own(list);
  SELECT * INTO g FROM public.research_groups WHERE id = list FOR UPDATE;
  IF g.archived_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The research is archived'; END IF;
  IF (SELECT count(*) FROM public.researches WHERE group_id = g.id AND archived_at IS NULL) + jsonb_array_length(items) > 50
    OR (SELECT count(*) FROM public.researches WHERE group_id = g.id) + jsonb_array_length(items) > 200 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many positions'; END IF;
  SELECT coalesce(max(group_no), 0) INTO next_no FROM public.researches WHERE group_id = g.id;
  FOR item IN SELECT value FROM jsonb_array_elements(items) LOOP
    n := n + 1;
    IF NOT EXISTS (SELECT 1 FROM public.rfq_categories WHERE code = item->>'categoryCode' AND parent_code IS NOT NULL) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items.' || n || '.categoryCode';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.rfq_units WHERE code = item->'body'->'need'->>'unit') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items.' || n || '.unit'; END IF;
    INSERT INTO public.researches (company_id, title, category_code, context, body, created_by, group_id, group_no)
    VALUES (g.company_id, item->>'title', item->>'categoryCode', g.context, item->'body', nullif(current_setting('smpl.user_id', true), '')::uuid, g.id, next_no + n) RETURNING id INTO made;
    PERFORM public.intelligence_spend('researches');
    PERFORM public.research_log(made, 'created', NULL);
  END LOOP;
  UPDATE public.research_groups SET updated_at = now() WHERE id = g.id;
  RETURN n;
END;
$$;

CREATE FUNCTION research_group_read(list uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE g public.research_groups%ROWTYPE;
BEGIN
  PERFORM public.research_require('read');
  g := public.research_group_own(list);
  RETURN jsonb_build_object('id', g.id, 'title', g.title, 'context', g.context, 'archived', g.archived_at IS NOT NULL,
    'positions', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'no', r.group_no, 'title', r.title, 'categoryCode', r.category_code, 'context', r.context, 'body', r.body, 'revision', r.revision, 'archived', r.archived_at IS NOT NULL) ORDER BY r.group_no)
      FROM public.researches r WHERE r.group_id = g.id), '[]'::jsonb),
    'versions', coalesce((SELECT jsonb_agg(jsonb_build_object('no', v.version_no, 'status', v.status, 'createdAt', v.created_at, 'title', v.title, 'positions', v.positions) ORDER BY v.version_no DESC)
      FROM public.research_group_versions v WHERE v.group_id = g.id), '[]'::jsonb));
END;
$$;

/* A new name, or away to the archive and back; NULL leaves as it is. */
CREATE FUNCTION research_group_change(list uuid, new_title text, away boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE g public.research_groups%ROWTYPE;
BEGIN
  PERFORM public.research_require('buy');
  g := public.research_group_own(list);
  UPDATE public.research_groups SET title = coalesce(new_title, title), archived_at = CASE WHEN away IS NULL THEN archived_at WHEN away THEN coalesce(archived_at, now()) END, updated_at = now() WHERE id = g.id;
  IF away IS NOT NULL THEN PERFORM public.research_log(g.id, CASE WHEN away THEN 'archived' ELSE 'unarchived' END, NULL); END IF;
END;
$$;

/* Fixes the list: refs = [{ id, no }], a fixed version of every position there. Nothing new since the last version: that one is returned. */
CREATE FUNCTION research_group_fix(list uuid, refs jsonb, counted jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g public.research_groups%ROWTYPE;
  last public.research_group_versions%ROWTYPE;
BEGIN
  PERFORM public.research_require('buy');
  g := public.research_group_own(list);
  SELECT * INTO g FROM public.research_groups WHERE id = list FOR UPDATE;
  IF g.archived_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The research is archived'; END IF;
  -- Every position of the list, each as it stands now: a position added or changed meanwhile stops it.
  IF jsonb_array_length(refs) = 0 OR (SELECT count(*) FROM public.researches WHERE group_id = g.id AND archived_at IS NULL) <> jsonb_array_length(refs)
    OR (SELECT count(*) FROM jsonb_array_elements(refs) x JOIN public.research_versions v ON v.research_id = (x.value->>'id')::uuid AND v.version_no = (x.value->>'no')::integer
      JOIN public.researches r ON r.id = v.research_id AND r.group_id = g.id AND r.archived_at IS NULL AND r.revision = v.revision) <> jsonb_array_length(refs) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Research changed by a colleague'; END IF;
  SELECT * INTO last FROM public.research_group_versions WHERE group_id = g.id ORDER BY version_no DESC LIMIT 1;
  IF last.positions = refs AND last.title = g.title THEN RETURN last.version_no; END IF;
  IF last.version_no >= 100 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many versions'; END IF;
  INSERT INTO public.research_group_versions (group_id, version_no, title, context, positions, result, created_by)
  VALUES (g.id, coalesce(last.version_no, 0) + 1, g.title, g.context, refs, counted, nullif(current_setting('smpl.user_id', true), '')::uuid);
  PERFORM public.research_log(g.id, 'fixed', (coalesce(last.version_no, 0) + 1)::text);
  RETURN coalesce(last.version_no, 0) + 1;
END;
$$;

CREATE FUNCTION research_group_version(list uuid, wanted integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g public.research_groups%ROWTYPE;
  v public.research_group_versions%ROWTYPE;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
BEGIN
  PERFORM public.research_require('read');
  g := public.research_group_own(list);
  SELECT * INTO v FROM public.research_group_versions WHERE group_id = g.id AND version_no = wanted;
  IF v.group_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Version not found'; END IF;
  RETURN jsonb_build_object('id', g.id, 'no', v.version_no, 'status', v.status, 'title', v.title, 'context', v.context, 'positions', v.positions, 'result', v.result, 'createdAt', v.created_at,
    'current', (SELECT count(*) FROM public.researches WHERE group_id = g.id AND archived_at IS NULL) = jsonb_array_length(v.positions) AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v.positions) x JOIN public.research_versions p ON p.research_id = (x.value->>'id')::uuid AND p.version_no = (x.value->>'no')::integer
        JOIN public.researches r ON r.id = p.research_id WHERE r.revision <> p.revision OR r.archived_at IS NOT NULL),
    'remarks', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', kind, 'body', body, 'role', author_role, 'mine', author = me, 'ownVersion', author = v.created_by, 'at', created_at) ORDER BY id)
      FROM public.research_group_remarks WHERE group_id = g.id AND version_no = v.version_no), '[]'::jsonb));
END;
$$;

/* The fixed positions of a version in full, for its files. */
CREATE FUNCTION research_group_content(list uuid, wanted integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN (SELECT jsonb_agg(public.research_version((x.value->>'id')::uuid, (x.value->>'no')::integer) ORDER BY x.ordinality)
    FROM jsonb_array_elements(public.research_group_version(list, wanted)->'positions') WITH ORDINALITY x);
END;
$$;

/* A remark of anybody who prepares purchases; the decision belongs to the owner or an administrator and is for the whole list. */
CREATE FUNCTION research_group_remark(list uuid, wanted integer, new_kind text, remark text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g public.research_groups%ROWTYPE;
  v public.research_group_versions%ROWTYPE;
  member_role text;
BEGIN
  IF new_kind IS NULL OR new_kind NOT IN ('comment', 'approved', 'returned') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind'; END IF;
  member_role := public.research_require(CASE new_kind WHEN 'comment' THEN 'buy' ELSE 'members' END);
  g := public.research_group_own(list);
  SELECT * INTO v FROM public.research_group_versions WHERE group_id = g.id AND version_no = wanted FOR UPDATE;
  IF v.group_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Version not found'; END IF;
  IF new_kind <> 'approved' AND remark IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'remark'; END IF;
  IF new_kind <> 'comment' THEN
    IF v.status <> 'review' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The version is decided'; END IF;
    UPDATE public.research_group_versions SET status = new_kind WHERE group_id = g.id AND version_no = wanted;
  END IF;
  IF (SELECT count(*) FROM public.research_group_remarks WHERE group_id = g.id AND version_no = wanted) >= 200 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many remarks'; END IF;
  INSERT INTO public.research_group_remarks (group_id, version_no, kind, body, author, author_role) VALUES (g.id, wanted, new_kind, remark, nullif(current_setting('smpl.user_id', true), '')::uuid, member_role);
  PERFORM public.research_log(g.id, 'remarked', new_kind);
  RETURN public.research_group_version(list, wanted);
END;
$$;

/* The only way from a list to a price request. One regulated position, then or now, and nothing leaves. Publishes nothing. */
CREATE FUNCTION research_group_carry(list uuid, wanted integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  g public.research_groups%ROWTYPE;
  v public.research_group_versions%ROWTYPE;
BEGIN
  PERFORM public.research_require('buy');
  g := public.research_group_own(list);
  SELECT * INTO v FROM public.research_group_versions WHERE group_id = g.id AND version_no = wanted;
  IF v.group_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Version not found'; END IF;
  IF g.context <> 'commercial' OR EXISTS (SELECT 1 FROM jsonb_array_elements(v.positions) x JOIN public.research_versions p ON p.research_id = (x.value->>'id')::uuid AND p.version_no = (x.value->>'no')::integer
    JOIN public.researches r ON r.id = p.research_id WHERE p.context <> 'commercial' OR r.context <> 'commercial') THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'A regulated research stays inside'; END IF;
  IF v.status <> 'approved' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The version is not approved'; END IF;
  PERFORM public.research_log(g.id, 'carried', wanted::text);
  RETURN public.research_group_content(list, wanted);
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['research_group_list()', 'research_group_create(text, text)', 'research_group_add(uuid, jsonb)', 'research_group_read(uuid)', 'research_group_change(uuid, text, boolean)',
    'research_group_fix(uuid, jsonb, jsonb)', 'research_group_version(uuid, integer)', 'research_group_content(uuid, integer)', 'research_group_remark(uuid, integer, text, text)', 'research_group_carry(uuid, integer)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO smpl_app';
  END LOOP;
  FOREACH f IN ARRAY ARRAY['research_place(uuid)', 'research_group_own(uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
  END LOOP;
END;
$$;
