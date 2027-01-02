-- TAP-207. Offered prices, separate from accounting and confirmed purchases.
CREATE TABLE supplier_quotes (
  company_id uuid NOT NULL REFERENCES companies(id),
  series text NOT NULL CHECK (series ~ '^[0-9a-f]{64}$'),
  observed date NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object' AND octet_length(content::text) <= 10000),
  recorded_by uuid NOT NULL,
  PRIMARY KEY(company_id, series, observed),
  UNIQUE(company_id,id)
);
ALTER TABLE supplier_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_quotes FORCE ROW LEVEL SECURITY;
CREATE POLICY supplier_quotes_owner ON supplier_quotes TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON supplier_quotes FROM PUBLIC;

CREATE FUNCTION supplier_quote_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('buy');
  RETURN coalesce((SELECT jsonb_agg(content || jsonb_build_object('date',observed,'id',id) ORDER BY observed DESC,id)
    FROM public.supplier_quotes WHERE company_id = nullif(current_setting('smpl.company_id',true),'')::uuid), '[]'::jsonb);
END;
$$;

CREATE FUNCTION supplier_quote_save(as_of date, entries jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id',true),'')::uuid;
        written integer;
BEGIN
  PERFORM public.research_require('buy');
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  INSERT INTO public.supplier_quotes(company_id,series,observed,content,recorded_by)
    SELECT company, x->>'series', as_of, x-'series', nullif(current_setting('smpl.user_id',true),'')::uuid
    FROM jsonb_array_elements(entries) AS x
  ON CONFLICT(company_id,series,observed) DO UPDATE SET content = excluded.content, id = excluded.id, recorded_by = excluded.recorded_by
    WHERE supplier_quotes.content IS DISTINCT FROM excluded.content;
  GET DIAGNOSTICS written = ROW_COUNT;
  IF (SELECT count(*) FROM public.supplier_quotes WHERE company_id = company) > 20000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many observations';
  END IF;
  RETURN written;
END;
$$;

CREATE FUNCTION supplier_quote_remove(target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('buy');
  DELETE FROM public.supplier_quotes WHERE company_id = nullif(current_setting('smpl.company_id',true),'')::uuid AND id = target;
END;
$$;
REVOKE ALL ON FUNCTION supplier_quote_list(), supplier_quote_save(date,jsonb), supplier_quote_remove(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION supplier_quote_list(), supplier_quote_save(date,jsonb), supplier_quote_remove(uuid) TO smpl_app;
