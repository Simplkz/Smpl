-- English for the pilot landing page forms. Like ru and kk, an English form stays closed until the
-- operator registers an approved English consent text (after GATE 0). Only the language list changes.

ALTER TABLE pilot_consent_texts DROP CONSTRAINT pilot_consent_texts_lang_check,
  ADD CONSTRAINT pilot_consent_texts_lang_check CHECK (lang IN ('ru', 'kk', 'en'));
ALTER TABLE pilot_leads DROP CONSTRAINT pilot_leads_lang_check,
  ADD CONSTRAINT pilot_leads_lang_check CHECK (lang IN ('ru', 'kk', 'en'));

-- Same body as in 046, with 'en' accepted. CREATE OR REPLACE keeps the grants made in 046.
CREATE OR REPLACE FUNCTION submit_pilot_lead(form jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  form_kind text := form->>'kind';
  form_lang text := form->>'lang';
  consent text;
  lead public.pilot_leads%ROWTYPE;
  today date := (statement_timestamp() AT TIME ZONE 'Asia/Aqtobe')::date;
  field text;
BEGIN
  IF form_kind IS NULL OR form_kind NOT IN ('buyer', 'supplier') OR form_lang IS NULL OR form_lang NOT IN ('ru', 'kk', 'en') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'form';
  END IF;
  SELECT version INTO consent FROM public.pilot_consent_texts
  WHERE kind = form_kind AND lang = form_lang AND retired_at IS NULL;
  IF consent IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM121', MESSAGE = 'Pilot intake is closed';
  END IF;
  IF form->>'consentVersion' IS DISTINCT FROM consent THEN
    RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'consent';
  END IF;

  FOREACH field IN ARRAY ARRAY['company', 'contact', 'channel'] || CASE WHEN form_kind = 'buyer' THEN ARRAY['need'] ELSE ARRAY[]::text[] END LOOP
    IF jsonb_typeof(form->field) IS DISTINCT FROM 'string' OR btrim(form->>field) = '' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = field;
    END IF;
  END LOOP;
  IF length(btrim(form->>'company')) NOT BETWEEN 2 AND 250 OR public.pilot_text_has_contacts(form->>'company') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'company';
  END IF;
  IF length(btrim(form->>'contact')) NOT BETWEEN 2 AND 120 OR public.pilot_text_has_contacts(form->>'contact') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'contact';
  END IF;
  IF length(btrim(form->>'channel')) NOT BETWEEN 5 AND 120 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'channel';
  END IF;

  lead.kind := form_kind;
  lead.lang := form_lang;
  lead.company := btrim(form->>'company');
  lead.contact_name := btrim(form->>'contact');
  lead.contact_channel := btrim(form->>'channel');

  IF form_kind = 'buyer' THEN
    IF length(btrim(form->>'need')) NOT BETWEEN 3 AND 2000 OR public.pilot_text_has_contacts(form->>'need') THEN
      RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'need';
    END IF;
    IF form->>'category' IS NULL OR form->>'category' NOT IN ('electrical', 'fasteners', 'tools', 'other') THEN
      RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'category';
    END IF;
    IF form->>'unit' IS NULL OR form->>'unit' NOT IN ('pcs', 'm', 'kg', 'pack', 'set') THEN
      RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'unit';
    END IF;
    IF coalesce(form->>'qty', '') !~ '^\d{1,11}(\.\d{1,3})?$' OR (form->>'qty')::numeric <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'qty';
    END IF;
    IF coalesce(form->>'needBy', '') !~ '^\d{4}-\d{2}-\d{2}$' OR pg_input_is_valid(form->>'needBy', 'date') IS NOT TRUE
       OR (form->>'needBy')::date < today OR (form->>'needBy')::date > today + 366 THEN
      RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'needBy';
    END IF;
    lead.need := btrim(form->>'need');
    lead.category := form->>'category';
    lead.unit := form->>'unit';
    lead.qty := (form->>'qty')::numeric;
    lead.need_by := (form->>'needBy')::date;
  ELSE
    IF jsonb_typeof(form->'categories') IS DISTINCT FROM 'array' OR jsonb_array_length(form->'categories') NOT BETWEEN 1 AND 3
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(form->'categories') AS c(value)
                  WHERE jsonb_typeof(c.value) <> 'string' OR c.value #>> '{}' NOT IN ('electrical', 'fasteners', 'tools')) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'categories';
    END IF;
    IF form->>'stock' IS NULL OR form->>'stock' NOT IN ('local', 'order', 'long') THEN
      RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'stock';
    END IF;
    lead.categories := ARRAY(SELECT DISTINCT value FROM jsonb_array_elements_text(form->'categories') ORDER BY 1);
    lead.stock := form->>'stock';
  END IF;

  INSERT INTO public.pilot_leads (kind, lang, company, contact_name, contact_channel, need, category, qty, unit, need_by, categories, stock)
  VALUES (lead.kind, lead.lang, lead.company, lead.contact_name, lead.contact_channel, lead.need, lead.category,
          lead.qty, lead.unit, lead.need_by, lead.categories, lead.stock)
  RETURNING id, no INTO lead.id, lead.no;
  INSERT INTO public.pilot_consents (lead_id, consent_version) VALUES (lead.id, consent);
  RETURN 'P-' || lpad(lead.no::text, 6, '0');
END;
$$;
