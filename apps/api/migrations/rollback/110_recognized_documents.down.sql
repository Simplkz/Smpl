-- Takes back 110: the counter of readings and the new columns of the plans go. Documents that were read stay as they are, with their values.
DROP FUNCTION research_recognize_document(uuid, uuid, jsonb);
CREATE OR REPLACE FUNCTION intelligence_spend(kind text) RETURNS void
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
CREATE OR REPLACE FUNCTION intelligence_state() RETURNS jsonb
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
DELETE FROM intelligence_usage WHERE what = 'ocr';
ALTER TABLE intelligence_usage DROP CONSTRAINT intelligence_usage_what_check;
ALTER TABLE intelligence_usage ADD CONSTRAINT intelligence_usage_what_check CHECK (what IN ('researches', 'documents', 'ai', 'exports'));
ALTER TABLE intelligence_plans DROP COLUMN ocr, DROP COLUMN outside_sources, DROP COLUMN members, DROP COLUMN price_minor, DROP COLUMN price_approved;
