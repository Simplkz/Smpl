-- TAP-180: average prices of producers published by the Bureau of National Statistics (the founder's permission of 30.12.2026).
-- Public figures only: nothing of a company is stored here, and nothing of a company goes into the question.
CREATE TABLE official_price_tables (
  period date PRIMARY KEY CHECK (extract(day FROM period) = 1),
  published date NOT NULL,
  -- The day the Bureau itself has named for the next table.
  next_on date NOT NULL CHECK (next_on > published),
  -- [{"name": "Портландцемент", "unit": "tonne", "country": "2650000", "regions": [["Актюбинская", "2710000"]]}], prices in tiyn.
  goods jsonb NOT NULL CHECK (jsonb_typeof(goods) = 'array' AND jsonb_array_length(goods) BETWEEN 20 AND 2000 AND octet_length(goods::text) <= 1000000)
);
CREATE TABLE official_price_asks (day date PRIMARY KEY);
ALTER TABLE official_price_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE official_price_tables FORCE ROW LEVEL SECURITY;
CREATE POLICY official_price_tables_owner ON official_price_tables TO CURRENT_USER USING (true) WITH CHECK (true);
ALTER TABLE official_price_asks ENABLE ROW LEVEL SECURITY;
ALTER TABLE official_price_asks FORCE ROW LEVEL SECURITY;
CREATE POLICY official_price_asks_owner ON official_price_asks TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON official_price_tables, official_price_asks FROM PUBLIC;

/* Whether to ask the Bureau now: a new table is due and nobody has asked today. Of many callers at once only one gets true. */
CREATE FUNCTION official_prices_claim() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE today date := (now() AT TIME ZONE 'Asia/Almaty')::date; got date;
BEGIN
  PERFORM public.research_require('read');
  IF EXISTS (SELECT 1 FROM public.official_price_tables WHERE next_on > today) THEN RETURN false; END IF;
  INSERT INTO public.official_price_asks (day) VALUES (today) ON CONFLICT (day) DO NOTHING RETURNING day INTO got;
  RETURN got IS NOT NULL;
END;
$$;

/* A table is written once; a published month is not changed later. */
CREATE FUNCTION official_prices_save(given jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE month date := (given->>'period')::date; out_on date := (given->>'published')::date; today date := (now() AT TIME ZONE 'Asia/Almaty')::date;
BEGIN
  PERFORM public.research_require('read');
  IF month IS NULL OR out_on IS NULL OR month >= out_on OR out_on > today OR jsonb_typeof(given->'goods') IS DISTINCT FROM 'array' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(given->'goods') AS x WHERE jsonb_typeof(x) <> 'object' OR coalesce(length(x->>'name'), 0) NOT BETWEEN 2 AND 600 OR coalesce(x->>'unit', '') !~ '^[a-z0-9_]{1,12}$'
      OR coalesce(x->>'country', '1') !~ '^[1-9][0-9]{0,14}$' OR jsonb_typeof(x->'regions') IS DISTINCT FROM 'array') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unfit table';
  END IF;
  INSERT INTO public.official_price_tables (period, published, next_on, goods) VALUES (month, out_on, (given->>'next')::date, given->'goods') ON CONFLICT (period) DO NOTHING;
END;
$$;

/* The last table there is, with its own month: an older one is never called today's. */
CREATE FUNCTION official_prices_last() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  RETURN (SELECT jsonb_build_object('period', to_char(period, 'YYYY-MM-DD'), 'published', to_char(published, 'YYYY-MM-DD'), 'goods', goods) FROM public.official_price_tables ORDER BY period DESC LIMIT 1);
END;
$$;

/* Only whether there is a table at all, for the list of sources. */
CREATE FUNCTION official_prices_there() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  RETURN EXISTS (SELECT 1 FROM public.official_price_tables);
END;
$$;
REVOKE ALL ON FUNCTION official_prices_claim(), official_prices_save(jsonb), official_prices_last(), official_prices_there() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION official_prices_claim(), official_prices_save(jsonb), official_prices_last(), official_prices_there() TO smpl_app;
