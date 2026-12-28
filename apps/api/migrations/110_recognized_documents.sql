-- TAP-141: text recognised in the browser of the buyer, its counter, and plans that can be set without code (ADR 0014).
-- Nothing is charged and nothing is limited: limits_enforced stays off, a price here is a hypothesis until price_approved.
ALTER TABLE intelligence_usage DROP CONSTRAINT intelligence_usage_what_check;
ALTER TABLE intelligence_usage ADD CONSTRAINT intelligence_usage_what_check CHECK (what IN ('researches', 'documents', 'ai', 'exports', 'ocr'));
ALTER TABLE intelligence_plans
  ADD COLUMN ocr integer CHECK (ocr >= 0),
  ADD COLUMN outside_sources integer CHECK (outside_sources >= 0),
  ADD COLUMN members integer CHECK (members > 0),
  ADD COLUMN price_minor bigint CHECK (price_minor >= 0),
  ADD COLUMN price_approved boolean NOT NULL DEFAULT false;
UPDATE intelligence_plans SET ocr = 10, outside_sources = 0, members = 3, price_minor = 0 WHERE code = 'basic';
UPDATE intelligence_plans SET ocr = 200, outside_sources = 100, members = 10, price_minor = 2990000 WHERE code = 'pro';
UPDATE intelligence_plans SET ocr = 2000, outside_sources = 1000, members = 50, price_minor = 4990000 WHERE code = 'business';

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
  SELECT CASE kind WHEN 'researches' THEN p.researches WHEN 'documents' THEN p.documents WHEN 'ai' THEN p.ai WHEN 'ocr' THEN p.ocr ELSE p.exports END INTO most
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
      'limits', jsonb_build_object('researches', p.researches, 'documents', p.documents, 'ai', p.ai, 'exports', p.exports, 'ocr', p.ocr),
      'used', coalesce((SELECT jsonb_object_agg(what, used) FROM public.intelligence_usage WHERE company_id = company AND month = date_trunc('month', now() AT TIME ZONE 'Asia/Almaty')::date), '{}'::jsonb))
    FROM public.intelligence_plans p, public.research_settings s WHERE p.code = own LIMIT 1);
END;
$$;

/* What was read from a picture takes the place of the empty reading. Never after a person has confirmed the document, never for a file with its own text. */
CREATE FUNCTION research_recognize_document(research uuid, document uuid, facts jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  p record;
  d public.research_documents%ROWTYPE;
BEGIN
  PERFORM public.research_require('buy');
  SELECT * INTO p FROM public.research_place(research);
  IF p.archived THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The research is archived'; END IF;
  SELECT x.* INTO d FROM public.research_documents x WHERE x.id = document AND (x.research_id = p.research_id OR x.group_id = p.group_id) FOR UPDATE;
  IF d.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
  IF d.confirmed_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Document already confirmed'; END IF;
  IF NOT (d.found->'notes' ?| ARRAY['scan', 'unreadable', 'recognized']) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The document has its own text'; END IF;
  UPDATE public.research_documents SET found = facts WHERE id = d.id;
  PERFORM public.intelligence_spend('ocr');
END;
$$;
REVOKE ALL ON FUNCTION research_recognize_document(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION research_recognize_document(uuid, uuid, jsonb) TO smpl_app;
