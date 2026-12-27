-- TAP-104: market research of a buyer (Procurement Intelligence, first slice). Private to the company: a supplier has no way to it.
-- Off until research_settings.enabled is set by the owner of the database: with it off nothing is shown and nothing is taken in.
-- A research is read and written as a whole, and a fixed version is an exact copy, so the content is one checked document (ADR 0007).
CREATE TABLE research_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO research_settings DEFAULT VALUES;

CREATE TABLE researches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 200),
  category_code text NOT NULL REFERENCES rfq_categories (code),
  -- Only a commercial purchase may later become a price request; everything else stays inside.
  context text NOT NULL CHECK (context IN ('commercial', 'state', 'quasi', 'subsoil', 'internal')),
  body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object' AND octet_length(body::text) <= 400000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  archived_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX researches_company ON researches (company_id, updated_at DESC);

CREATE TABLE research_versions (
  research_id uuid NOT NULL REFERENCES researches (id) ON DELETE CASCADE,
  version_no integer NOT NULL CHECK (version_no > 0),
  revision integer NOT NULL,
  title text NOT NULL,
  category_code text NOT NULL,
  context text NOT NULL,
  body jsonb NOT NULL,
  -- The figures as they were counted on that day.
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  status text NOT NULL DEFAULT 'review' CHECK (status IN ('review', 'approved', 'returned')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (research_id, version_no),
  UNIQUE (research_id, revision)
);

CREATE TABLE research_remarks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  research_id uuid NOT NULL,
  version_no integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('comment', 'approved', 'returned')),
  body text CHECK (char_length(body) BETWEEN 1 AND 2000),
  author uuid NOT NULL,
  author_role text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (research_id, version_no) REFERENCES research_versions (research_id, version_no) ON DELETE CASCADE,
  CHECK (kind = 'approved' OR body IS NOT NULL)
);
CREATE INDEX research_remarks_version ON research_remarks (research_id, version_no, id);

DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['research_settings', 'researches', 'research_versions', 'research_remarks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;

/* What was fixed as a version never changes: only its status does. */
CREATE FUNCTION guard_research_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') OR OLD.status <> 'review' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The version is fixed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER research_versions_fixed BEFORE UPDATE ON research_versions FOR EACH ROW EXECUTE FUNCTION guard_research_version();

CREATE FUNCTION research_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT coalesce((SELECT enabled FROM public.research_settings), false) $$;

/* The buying side only: a sales manager of the same company does not see what is being prepared. Returns the role. */
CREATE FUNCTION research_require(needed text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  member_role text;
BEGIN
  IF NOT public.research_enabled() THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Research not found'; END IF;
  member_role := public.rfq_require(company, needed);
  IF member_role = 'sales' THEN RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Your role does not allow this'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = company AND is_buyer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM143', MESSAGE = 'The company is not a buyer';
  END IF;
  IF needed <> 'read' AND public.rfq_company_blocked(company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked';
  END IF;
  RETURN member_role;
END;
$$;

CREATE FUNCTION research_own(research uuid) RETURNS researches
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE found_row public.researches%ROWTYPE;
BEGIN
  SELECT * INTO found_row FROM public.researches WHERE id = research AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid;
  IF found_row.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Research not found'; END IF;
  RETURN found_row;
END;
$$;

CREATE FUNCTION research_list() RETURNS jsonb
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

CREATE FUNCTION research_read(research uuid) RETURNS jsonb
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

/* Creates (research is null) or saves. The caller names the revision it has opened: a colleague's change is never overwritten. */
CREATE FUNCTION research_save(research uuid, opened integer, new_title text, category text, new_context text, content jsonb) RETURNS uuid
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

CREATE FUNCTION research_archive(research uuid, away boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.researches%ROWTYPE;
BEGIN
  PERFORM public.research_require('buy');
  r := public.research_own(research);
  UPDATE public.researches SET archived_at = CASE WHEN away THEN coalesce(archived_at, now()) END, updated_at = now() WHERE id = r.id;
END;
$$;

/* Fixes the saved content as the next version. The same revision is fixed once: a second click returns the same version. */
CREATE FUNCTION research_fix(research uuid, opened integer, counted jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.researches%ROWTYPE;
  made integer;
BEGIN
  PERFORM public.research_require('buy');
  r := public.research_own(research);
  SELECT * INTO r FROM public.researches WHERE id = research FOR UPDATE;
  IF r.archived_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The research is archived'; END IF;
  IF opened IS DISTINCT FROM r.revision THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Research changed by a colleague'; END IF;
  SELECT version_no INTO made FROM public.research_versions WHERE research_id = r.id AND revision = r.revision;
  IF made IS NOT NULL THEN RETURN made; END IF;
  SELECT coalesce(max(version_no), 0) + 1 INTO made FROM public.research_versions WHERE research_id = r.id;
  IF made > 100 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many versions'; END IF;
  INSERT INTO public.research_versions (research_id, version_no, revision, title, category_code, context, body, result, created_by)
  VALUES (r.id, made, r.revision, r.title, r.category_code, r.context, r.body, counted, nullif(current_setting('smpl.user_id', true), '')::uuid);
  RETURN made;
END;
$$;

CREATE FUNCTION research_version(research uuid, wanted integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.researches%ROWTYPE;
  v public.research_versions%ROWTYPE;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
BEGIN
  PERFORM public.research_require('read');
  r := public.research_own(research);
  SELECT * INTO v FROM public.research_versions WHERE research_id = r.id AND version_no = wanted;
  IF v.research_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Version not found'; END IF;
  RETURN jsonb_build_object('id', r.id, 'no', v.version_no, 'status', v.status, 'title', v.title, 'categoryCode', v.category_code, 'context', v.context,
    'body', v.body, 'result', v.result, 'createdAt', v.created_at, 'mine', v.created_by = me, 'current', v.revision = r.revision,
    'remarks', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', kind, 'body', body, 'role', author_role, 'mine', author = me, 'ownVersion', author = v.created_by, 'at', created_at) ORDER BY id)
      FROM public.research_remarks WHERE research_id = r.id AND version_no = v.version_no), '[]'::jsonb));
END;
$$;

/* A remark of anybody who prepares purchases; the decision belongs to the owner or an administrator. */
CREATE FUNCTION research_remark(research uuid, wanted integer, new_kind text, remark text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.researches%ROWTYPE;
  v public.research_versions%ROWTYPE;
  member_role text;
BEGIN
  IF new_kind IS NULL OR new_kind NOT IN ('comment', 'approved', 'returned') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind'; END IF;
  member_role := public.research_require(CASE new_kind WHEN 'comment' THEN 'buy' ELSE 'members' END);
  r := public.research_own(research);
  SELECT * INTO v FROM public.research_versions WHERE research_id = r.id AND version_no = wanted FOR UPDATE;
  IF v.research_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Version not found'; END IF;
  IF new_kind <> 'approved' AND remark IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'remark'; END IF;
  IF new_kind <> 'comment' THEN
    IF v.status <> 'review' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The version is decided'; END IF;
    UPDATE public.research_versions SET status = new_kind WHERE research_id = r.id AND version_no = wanted;
  END IF;
  IF (SELECT count(*) FROM public.research_remarks WHERE research_id = r.id AND version_no = wanted) >= 200 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many remarks';
  END IF;
  INSERT INTO public.research_remarks (research_id, version_no, kind, body, author, author_role)
  VALUES (r.id, wanted, new_kind, remark, nullif(current_setting('smpl.user_id', true), '')::uuid, member_role);
  RETURN public.research_version(research, wanted);
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['research_enabled()', 'research_list()', 'research_read(uuid)', 'research_save(uuid, integer, text, text, text, jsonb)',
    'research_archive(uuid, boolean)', 'research_fix(uuid, integer, jsonb)', 'research_version(uuid, integer)', 'research_remark(uuid, integer, text, text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO smpl_app';
  END LOOP;
  FOREACH f IN ARRAY ARRAY['research_require(text)', 'research_own(uuid)', 'guard_research_version()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
  END LOOP;
END;
$$;
