-- TAP-146: official exchange rates of the National Bank, asked for at most once a day (the founder's permission of 29.12.2026).
-- Public figures only: nothing of a company is stored here, and nothing of a company goes into the question.
CREATE TABLE official_rate_days (
  day date PRIMARY KEY,
  asked_at timestamptz NOT NULL DEFAULT now(),
  -- Tenge for one unit of a currency: {"USD": "456.13"}. NULL: asked, and no fit answer came.
  rates jsonb CHECK (jsonb_typeof(rates) = 'object' AND octet_length(rates::text) <= 5000)
);
ALTER TABLE official_rate_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE official_rate_days FORCE ROW LEVEL SECURITY;
CREATE POLICY official_rate_days_owner ON official_rate_days TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON official_rate_days FROM PUBLIC;

/* The day to ask about, or NULL: today has been asked about already. Of many callers at once only one gets the day. */
CREATE FUNCTION official_rates_claim() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE claimed date;
BEGIN
  PERFORM public.research_require('read');
  INSERT INTO public.official_rate_days (day) VALUES ((now() AT TIME ZONE 'Asia/Almaty')::date) ON CONFLICT (day) DO NOTHING RETURNING day INTO claimed;
  RETURN to_char(claimed, 'YYYY-MM-DD');
END;
$$;

/* The answer is written once, only for a day that was asked about. */
CREATE FUNCTION official_rates_save(asked date, given jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  IF jsonb_typeof(given) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_each(given) AS x WHERE x.key !~ '^[A-Z]{3}$' OR jsonb_typeof(x.value) <> 'string'
    OR x.value #>> '{}' !~ '^[0-9]{1,6}([.][0-9]{1,6})?$' OR x.value #>> '{}' !~ '[1-9]') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Unfit rates';
  END IF;
  UPDATE public.official_rate_days SET rates = given WHERE day = asked AND rates IS NULL;
END;
$$;

/* The last rates there are, with their own day: an older day is never called today. */
CREATE FUNCTION official_rates_last() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  RETURN (SELECT jsonb_build_object('date', to_char(day, 'YYYY-MM-DD'), 'rates', rates) FROM public.official_rate_days WHERE rates IS NOT NULL ORDER BY day DESC LIMIT 1);
END;
$$;
REVOKE ALL ON FUNCTION official_rates_claim(), official_rates_save(date, jsonb), official_rates_last() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION official_rates_claim(), official_rates_save(date, jsonb), official_rates_last() TO smpl_app;
