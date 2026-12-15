-- B1 / T-004: requests and supplier interest from the pilot landing page.
-- The API role can only submit through submit_pilot_lead(); it cannot read, change or delete
-- anything here. The operator works with the migration role through `npm run pilot`.
-- Nothing is accepted until the operator registers an approved consent text (after GATE 0).

CREATE TABLE pilot_consent_texts (
  version text PRIMARY KEY CHECK (version ~ '^[a-z0-9][a-z0-9.-]{0,39}$'),
  kind text NOT NULL CHECK (kind IN ('buyer', 'supplier')),
  lang text NOT NULL CHECK (lang IN ('ru', 'kk')),
  body_sha256 bytea NOT NULL CHECK (octet_length(body_sha256) = 32),
  registered_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz
);
-- One current text per form and language.
CREATE UNIQUE INDEX pilot_consent_texts_current ON pilot_consent_texts (kind, lang) WHERE retired_at IS NULL;

CREATE TABLE pilot_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  no bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  kind text NOT NULL CHECK (kind IN ('buyer', 'supplier')),
  lang text NOT NULL CHECK (lang IN ('ru', 'kk')),
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'accepted', 'rejected')),
  -- Personal and company data: cleared by anonymization, the rest stays for pilot metrics.
  company text CHECK (length(company) BETWEEN 2 AND 250),
  contact_name text CHECK (length(contact_name) BETWEEN 2 AND 120),
  contact_channel text CHECK (length(contact_channel) BETWEEN 5 AND 120),
  need text CHECK (length(need) BETWEEN 3 AND 2000),
  -- Buyer request.
  category text CHECK (category IN ('electrical', 'fasteners', 'tools', 'other')),
  qty numeric(14, 3) CHECK (qty > 0),
  unit text CHECK (unit IN ('pcs', 'm', 'kg', 'pack', 'set')),
  need_by date,
  -- Supplier interest.
  categories text[] CHECK (categories <@ ARRAY['electrical', 'fasteners', 'tools']::text[] AND cardinality(categories) > 0),
  stock text CHECK (stock IN ('local', 'order', 'long')),
  anonymized_at timestamptz,
  CHECK (anonymized_at IS NOT NULL OR (company IS NOT NULL AND contact_name IS NOT NULL AND contact_channel IS NOT NULL)),
  CHECK (anonymized_at IS NULL OR (company IS NULL AND contact_name IS NULL AND contact_channel IS NULL AND need IS NULL)),
  CHECK (kind <> 'buyer' OR (category IS NOT NULL AND qty IS NOT NULL AND unit IS NOT NULL AND need_by IS NOT NULL
    AND categories IS NULL AND stock IS NULL AND (need IS NOT NULL OR anonymized_at IS NOT NULL))),
  CHECK (kind <> 'supplier' OR (categories IS NOT NULL AND stock IS NOT NULL
    AND category IS NULL AND qty IS NULL AND unit IS NULL AND need_by IS NULL AND need IS NULL))
);
CREATE INDEX pilot_leads_retention ON pilot_leads (created_at) WHERE anonymized_at IS NULL;

-- The consent record outlives the lead's personal data: it proves what was agreed and when.
CREATE TABLE pilot_consents (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id uuid NOT NULL,
  consent_version text NOT NULL REFERENCES pilot_consent_texts (version),
  channel text NOT NULL DEFAULT 'web_form' CHECK (channel IN ('web_form')),
  given_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz CHECK (withdrawn_at >= given_at)
);
CREATE INDEX pilot_consents_lead ON pilot_consents (lead_id);

ALTER TABLE pilot_consent_texts ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE pilot_leads ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE pilot_consents ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON pilot_consent_texts, pilot_leads, pilot_consents FROM PUBLIC, smpl_app;
-- The owner (migration role) reads and maintains the tables from the operator command.
CREATE POLICY pilot_owner ON pilot_consent_texts TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY pilot_owner ON pilot_leads TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY pilot_owner ON pilot_consents TO CURRENT_USER USING (true) WITH CHECK (true);

-- Same rule as the landing page and the mock-ups: no phone numbers, e-mails, links or
-- 12-digit BIN/IIN in free text; contacts go only into the contact fields.
CREATE FUNCTION pilot_text_has_contacts(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT value ~ '\+?\d[\d\s()-]{8,}\d' OR value ~ '[^\s@]+@[^\s@]+\.[^\s@]+'
    OR value ~* '(https?://|www\.)' OR value ~ '(^|\D)\d{12}(\D|$)';
$$;

CREATE FUNCTION submit_pilot_lead(form jsonb) RETURNS text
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
  IF form_kind IS NULL OR form_kind NOT IN ('buyer', 'supplier') OR form_lang IS NULL OR form_lang NOT IN ('ru', 'kk') THEN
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
REVOKE ALL ON FUNCTION submit_pilot_lead(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION submit_pilot_lead(jsonb) TO smpl_app;

-- Which consent text the form must show. Only version names leave the database.
CREATE FUNCTION current_pilot_consents() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_object_agg(kind || ':' || lang, version), '{}'::jsonb)
  FROM public.pilot_consent_texts WHERE retired_at IS NULL;
$$;
REVOKE ALL ON FUNCTION current_pilot_consents() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION current_pilot_consents() TO smpl_app;

-- Clears personal and company data; numbers, categories and dates stay for aggregates.
-- Used for the retention period and for a withdrawn consent (the consent row is kept, marked withdrawn).
CREATE FUNCTION anonymize_pilot_lead(lead uuid, withdrawn boolean) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  cleared boolean;
BEGIN
  UPDATE public.pilot_leads
  SET company = NULL, contact_name = NULL, contact_channel = NULL, need = NULL, anonymized_at = statement_timestamp()
  WHERE id = lead AND anonymized_at IS NULL;
  cleared := FOUND;
  IF withdrawn THEN
    UPDATE public.pilot_consents SET withdrawn_at = statement_timestamp() WHERE lead_id = lead AND withdrawn_at IS NULL;
  END IF;
  RETURN cleared;
END;
$$;
REVOKE ALL ON FUNCTION anonymize_pilot_lead(uuid, boolean) FROM PUBLIC, smpl_app;
