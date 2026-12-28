-- Takes back 104: the lists with their versions, remarks, documents and journal go; their positions stay as ordinary researches.
-- Make a copy first. Switching off (UPDATE research_settings SET enabled = false) hides everything and keeps the data.
DROP FUNCTION research_group_carry(uuid, integer), research_group_remark(uuid, integer, text, text), research_group_content(uuid, integer), research_group_version(uuid, integer), research_group_fix(uuid, jsonb, jsonb),
  research_group_change(uuid, text, boolean), research_group_read(uuid), research_group_add(uuid, jsonb), research_group_create(text, text), research_group_list();
DROP TABLE research_group_remarks, research_group_versions;
DELETE FROM research_documents WHERE group_id IS NOT NULL;
DELETE FROM research_journal WHERE group_id IS NOT NULL;
ALTER TABLE research_journal DROP COLUMN group_id, ALTER COLUMN research_id SET NOT NULL;
ALTER TABLE research_documents DROP COLUMN group_id, ALTER COLUMN research_id SET NOT NULL;

-- The functions as they were in 096 and 103.
CREATE OR REPLACE FUNCTION research_log(research uuid, did text, about text) RETURNS void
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

CREATE OR REPLACE FUNCTION research_history(research uuid) RETURNS jsonb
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

CREATE OR REPLACE FUNCTION research_documents_of(research uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('read');
  r := public.research_own(research);
  RETURN coalesce((SELECT jsonb_agg(public.research_document_part(d) ORDER BY d.created_at, d.id) FROM public.research_documents d WHERE d.research_id = r.id), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION research_may_upload(research uuid, bytes integer, digest bytea) RETURNS void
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

CREATE OR REPLACE FUNCTION research_add_document(research uuid, new_kind text, new_name text, new_type text, bytes bytea, digest bytea, facts jsonb) RETURNS uuid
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

CREATE OR REPLACE FUNCTION research_document(research uuid, document uuid) RETURNS jsonb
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

CREATE OR REPLACE FUNCTION research_document_file(research uuid, document uuid) RETURNS TABLE (name text, type text, content bytea)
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

CREATE OR REPLACE FUNCTION research_confirm_document(research uuid, document uuid, added integer) RETURNS void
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

CREATE OR REPLACE FUNCTION research_remove_document(research uuid, document uuid) RETURNS void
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

CREATE OR REPLACE FUNCTION research_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'categoryCode', r.category_code, 'context', r.context,
      'archived', r.archived_at IS NOT NULL, 'updatedAt', r.updated_at, 'prices', jsonb_array_length(r.body->'prices'),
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
    'archived', r.archived_at IS NOT NULL, 'updatedAt', r.updated_at,
    'versions', coalesce((SELECT jsonb_agg(jsonb_build_object('no', version_no, 'status', status, 'createdAt', created_at, 'current', revision = r.revision) ORDER BY version_no DESC)
      FROM public.research_versions WHERE research_id = r.id), '[]'::jsonb));
END;
$$;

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
    IF (SELECT count(*) FROM public.researches WHERE company_id = company) >= 500 THEN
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

DROP FUNCTION research_group_own(uuid), research_place(uuid);
ALTER TABLE researches DROP COLUMN group_id, DROP COLUMN group_no;
DROP TABLE research_groups;
