-- TAP-206. Only confirmed supplier identities, never observations or files.
CREATE TABLE catalog_matches (
  company_id uuid NOT NULL REFERENCES companies(id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  pair_key text NOT NULL CHECK (pair_key ~ '^[0-9a-f]{64}$'),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object' AND octet_length(content::text) <= 16000),
  confirmed_by uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, pair_key),
  UNIQUE (company_id, id)
);
ALTER TABLE catalog_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_matches FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_matches_owner ON catalog_matches TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON catalog_matches FROM PUBLIC;

CREATE FUNCTION catalog_match_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('buy');
  RETURN coalesce((SELECT jsonb_agg(content || jsonb_build_object('id', id) ORDER BY confirmed_at DESC, id)
    FROM public.catalog_matches WHERE company_id = nullif(current_setting('smpl.company_id', true),'')::uuid), '[]'::jsonb);
END;
$$;

CREATE FUNCTION catalog_match_add(signature text, decision jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true),'')::uuid;
        saved public.catalog_matches%ROWTYPE;
BEGIN
  PERFORM public.research_require('buy');
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  SELECT * INTO saved FROM public.catalog_matches WHERE company_id = company AND pair_key = signature;
  IF FOUND THEN
    IF saved.content->>'kind' = decision->>'kind' THEN RETURN saved.id; END IF;
    RETURN NULL;
  END IF;
  IF (SELECT count(*) FROM public.catalog_matches WHERE company_id = company) >= 5000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many matches';
  END IF;
  INSERT INTO public.catalog_matches(company_id,pair_key,content,confirmed_by)
    VALUES(company,signature,decision,nullif(current_setting('smpl.user_id', true),'')::uuid) RETURNING id INTO saved.id;
  RETURN saved.id;
END;
$$;

CREATE FUNCTION catalog_match_remove(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('buy');
  DELETE FROM public.catalog_matches WHERE company_id = nullif(current_setting('smpl.company_id', true),'')::uuid AND id = target;
END;
$$;
REVOKE ALL ON FUNCTION catalog_match_list(), catalog_match_add(text,jsonb), catalog_match_remove(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog_match_list(), catalog_match_add(text,jsonb), catalog_match_remove(uuid) TO smpl_app;
