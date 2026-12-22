-- TAP-051, Offerme_KZ_Legal_Compliance_v1.0: legal releases, proof of consent, verified phone and second factor, the
-- contact person, the two-sided disclosure of contacts, the category allowlist and restricted words.
-- The strict rules apply while a legal release is current (npm run legal -- publish). Without one (development only:
-- the API refuses real work in production, src/legal/legal-gate.ts) the earlier flow of 049-072 stays as it was.
-- Errors: SM140 field, SM141 state, SM142 not found, SM147 not allowed now, SM148 role, SM151 the legal text changed
-- between showing and sending, SM152 a phone, a second factor or a consent is needed first.

-- ---------- releases and texts ----------
CREATE TABLE legal_releases (
  version text PRIMARY KEY CHECK (version ~ '^[a-z0-9][a-z0-9.-]{0,39}$'),
  -- Marked synthetic operator details, for development only.
  sample boolean NOT NULL,
  -- Operator details and places of processing, as put into the texts (public by law, never real in this repository).
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  approved_at date,
  approval_ref text CHECK (char_length(approval_ref) BETWEEN 3 AND 200),
  effective_at timestamptz NOT NULL DEFAULT now(),
  registered_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz CHECK (retired_at >= registered_at),
  CHECK (sample OR (approved_at IS NOT NULL AND approval_ref IS NOT NULL))
);
CREATE UNIQUE INDEX legal_releases_current ON legal_releases ((true)) WHERE retired_at IS NULL;

ALTER TABLE consent_editions DROP CONSTRAINT consent_editions_kind_check;
ALTER TABLE consent_editions ADD CONSTRAINT consent_editions_kind_check CHECK (kind IN ('rules', 'privacy', 'signup', 'contact_role',
  'supplier_contact', 'buyer_contact', 'contact_deal', 'pilot_migration', 'reviews', 'restricted'));

CREATE FUNCTION legal_strict() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM public.legal_releases WHERE retired_at IS NULL AND effective_at <= now()); $$;

-- What the interface and the production gate need to know. Operator details are public: the law wants them shown.
CREATE FUNCTION legal_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce((SELECT jsonb_build_object('strict', effective_at <= now(), 'version', version, 'sample', sample,
      'effectiveAt', effective_at, 'config', config) FROM public.legal_releases WHERE retired_at IS NULL),
    jsonb_build_object('strict', false));
$$;

-- Russian and Kazakh are equal; without an English text English readers get the Russian one.
CREATE FUNCTION legal_text_lang(text_kind text, text_version text, wanted text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT CASE WHEN EXISTS (SELECT 1 FROM public.consent_texts WHERE kind = text_kind AND version = text_version AND lang = wanted)
  THEN wanted ELSE 'ru' END; $$;

CREATE OR REPLACE FUNCTION consent_current(text_lang text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', e.kind, 'version', e.version, 'lang', t.lang, 'title', t.title,
      'label', t.label, 'registeredAt', e.registered_at)
    ORDER BY array_position(ARRAY['rules', 'privacy', 'signup', 'contact_role', 'supplier_contact', 'buyer_contact',
      'contact_deal', 'pilot_migration', 'reviews', 'restricted'], e.kind)), '[]'::jsonb)
  FROM public.consent_editions e JOIN public.consent_texts t ON t.kind = e.kind AND t.version = e.version
    AND t.lang = public.legal_text_lang(e.kind, e.version, text_lang)
  WHERE e.retired_at IS NULL;
$$;

CREATE OR REPLACE FUNCTION consent_text(text_kind text, text_version text, text_lang text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('kind', e.kind, 'version', e.version, 'lang', t.lang, 'title', t.title, 'body', t.body,
    'label', t.label, 'registeredAt', e.registered_at, 'current', e.retired_at IS NULL)
  FROM public.consent_editions e JOIN public.consent_texts t ON t.kind = e.kind AND t.version = e.version
    AND t.lang = public.legal_text_lang(e.kind, e.version, text_lang)
  WHERE e.kind = text_kind AND CASE WHEN text_version IS NULL THEN e.retired_at IS NULL ELSE e.version = text_version END;
$$;

-- Puts the values of one action into a text; a text with a gap can never be agreed to.
CREATE FUNCTION legal_render(template text, vars jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  name text;
  result text := template;
BEGIN
  FOR name IN SELECT jsonb_object_keys(vars) LOOP
    IF nullif(btrim(vars->>name), '') IS NOT NULL THEN
      result := replace(result, '{{' || name || '}}', replace(vars->>name, '{{', '{ {'));
    END IF;
  END LOOP;
  IF strpos(result, '{{') > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The legal text has an empty field';
  END IF;
  RETURN result;
END;
$$;

-- ---------- people: full name, restriction, verified phone and work email, second factor ----------
ALTER TABLE users ADD COLUMN full_name text CHECK (char_length(full_name) BETWEEN 3 AND 150);
ALTER TABLE users ADD COLUMN restricted_at timestamptz;
ALTER TABLE email_verifications ADD COLUMN full_name text;
ALTER TABLE sessions ADD COLUMN second_factor_at timestamptz;

CREATE FUNCTION legal_full_name(value text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  clean text := btrim(regexp_replace(coalesce(value, ''), '\s+', ' ', 'g'));
BEGIN
  -- Letters, hyphens, apostrophes and dots; at least a surname and a first name. No digits: an IIN is never a name.
  IF char_length(clean) NOT BETWEEN 3 AND 150 OR clean !~ ' ' OR clean ~ '[0-9@<>{}/\\_:;,!?"#$%^&*()=+|~\[\]]' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'fullName';
  END IF;
  RETURN clean;
END;
$$;

CREATE TABLE user_channels (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('phone', 'email')),
  value text NOT NULL,
  proof_id uuid NOT NULL DEFAULT gen_random_uuid(),
  verified_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel),
  CHECK (channel <> 'phone' OR value ~ '^\+77\d{9}$')
);
-- Only a keyed hash of a code is kept, for five minutes.
CREATE TABLE channel_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('phone', 'email')),
  purpose text NOT NULL CHECK (purpose IN ('verify', 'second_factor')),
  value text NOT NULL,
  session_id uuid NOT NULL,
  code_hash bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '5 minutes',
  consumed_at timestamptz
);
CREATE INDEX channel_codes_user ON channel_codes (user_id, created_at);

-- ---------- contact person ----------
CREATE TABLE contact_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id),
  user_id uuid NOT NULL REFERENCES users (id),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CONFIRMED', 'REVOKED', 'EXPIRED')),
  -- Filled only by the person, only while confirmed; cleared when the role ends.
  person_name text,
  phone text,
  email text,
  field_version integer NOT NULL DEFAULT 0,
  offered_by uuid NOT NULL REFERENCES users (id),
  offered_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  last_verified_at timestamptz,
  ended_at timestamptz,
  end_reason text,
  CHECK ((status = 'CONFIRMED') = (person_name IS NOT NULL AND phone IS NOT NULL AND email IS NOT NULL)),
  CHECK (status = 'CONFIRMED' OR (person_name IS NULL AND phone IS NULL AND email IS NULL)),
  CHECK ((status IN ('REVOKED', 'EXPIRED')) = (ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX contact_roles_confirmed ON contact_roles (company_id) WHERE status = 'CONFIRMED';
CREATE UNIQUE INDEX contact_roles_pending ON contact_roles (company_id, user_id) WHERE status = 'PENDING';
CREATE INDEX contact_roles_user ON contact_roles (user_id);

-- ---------- disclosure of contacts between exactly two companies ----------
-- request_id and offer_id carry no foreign key: the record outlives the request in the limited archive of proofs.
CREATE TABLE disclosures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  offer_id uuid NOT NULL,
  buyer_company_id uuid NOT NULL REFERENCES companies (id),
  supplier_company_id uuid NOT NULL REFERENCES companies (id),
  lines integer[] NOT NULL CHECK (cardinality(lines) > 0),
  status text NOT NULL DEFAULT 'PENDING_CONSENT' CHECK (status IN ('PENDING_CONSENT', 'CONTACTS_OPENED', 'REVOKED', 'EXPIRED')),
  requested_by uuid NOT NULL REFERENCES users (id),
  requested_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  opened_at timestamptz,
  expires_at timestamptz,
  ended_at timestamptz,
  end_reason text,
  -- What the buyer says about itself; never a contract.
  self_reported text CHECK (self_reported IN ('purchased', 'not_purchased')),
  self_reported_at timestamptz,
  CHECK (buyer_company_id <> supplier_company_id),
  CHECK ((opened_at IS NULL) = (expires_at IS NULL) AND expires_at <= opened_at + interval '90 days'),
  CHECK ((status IN ('REVOKED', 'EXPIRED')) = (ended_at IS NOT NULL)),
  CHECK (status <> 'CONTACTS_OPENED' OR opened_at IS NOT NULL)
);
CREATE INDEX disclosures_request ON disclosures (request_id);
CREATE INDEX disclosures_buyer ON disclosures (buyer_company_id);
CREATE INDEX disclosures_supplier ON disclosures (supplier_company_id);

CREATE TABLE disclosure_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  disclosure_id uuid NOT NULL REFERENCES disclosures (id),
  action text NOT NULL CHECK (action IN ('REQUESTED', 'GRANTED', 'OPENED', 'VIEWED', 'REVOKED', 'EXPIRED', 'NOTICE_SENT')),
  actor_user_id uuid REFERENCES users (id),
  viewer_company_id uuid REFERENCES companies (id),
  -- Which fields in which version, never their values.
  fields jsonb,
  tx bigint NOT NULL DEFAULT txid_current(),
  occurred_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
CREATE INDEX disclosure_events_disclosure ON disclosure_events (disclosure_id, id);

-- ---------- consent forms: the exact text one person was shown, and the proof ----------
CREATE TABLE legal_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind text NOT NULL,
  version text NOT NULL,
  lang text NOT NULL,
  context jsonb NOT NULL,
  snapshot text NOT NULL,
  offered_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '2 hours',
  used_at timestamptz,
  FOREIGN KEY (kind, version, lang) REFERENCES consent_texts (kind, version, lang)
);
CREATE INDEX legal_forms_user ON legal_forms (user_id, offered_at);

ALTER TABLE user_consents DROP CONSTRAINT user_consents_check2, DROP CONSTRAINT user_consents_check3, DROP CONSTRAINT user_consents_check4,
  DROP CONSTRAINT user_consents_request_id_fkey, DROP CONSTRAINT user_consents_offer_id_fkey;
ALTER TABLE user_consents
  ADD COLUMN subject_name text,
  ADD COLUMN snapshot text,
  ADD COLUMN snapshot_sha256 bytea CHECK (octet_length(snapshot_sha256) = 32),
  ADD COLUMN policy_version text,
  ADD COLUMN offered_at timestamptz,
  ADD COLUMN method text CHECK (method IN ('checkbox_and_email_link', 'checkbox_in_session')),
  ADD COLUMN session_id uuid,
  ADD COLUMN recipient_company_id uuid REFERENCES companies (id),
  ADD COLUMN disclosure_id uuid REFERENCES disclosures (id),
  ADD COLUMN contact_role_id uuid REFERENCES contact_roles (id),
  ADD COLUMN field_version integer,
  ADD COLUMN lines integer[],
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN withdraw_reason text;
DROP INDEX user_consents_active;
CREATE UNIQUE INDEX user_consents_active ON user_consents
  (user_id, kind, version, company_id, request_id, offer_id, disclosure_id, contact_role_id, field_version)
  NULLS NOT DISTINCT WHERE withdrawn_at IS NULL;
CREATE INDEX user_consents_disclosure ON user_consents (disclosure_id) WHERE disclosure_id IS NOT NULL;

-- The retention job (074) is the only thing that deletes proofs, history and closed requests.
CREATE FUNCTION retention_active() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT coalesce(current_setting('smpl.retention', true), '') = 'on' AND current_user <> 'smpl_app'; $$;

CREATE OR REPLACE FUNCTION guard_consent_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  open_fields text[] := CASE TG_TABLE_NAME WHEN 'consent_editions' THEN ARRAY['retired_at'] WHEN 'legal_releases' THEN ARRAY['retired_at']
    WHEN 'user_consents' THEN ARRAY['withdrawn_at', 'withdrawn_by', 'withdraw_reason'] ELSE '{}'::text[] END;
BEGIN
  IF TG_OP = 'DELETE' AND public.retention_active() THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - open_fields) <> (to_jsonb(OLD) - open_fields)
     OR to_jsonb(OLD)->>open_fields[1] IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Consent records cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER legal_releases_final BEFORE UPDATE OR DELETE ON legal_releases FOR EACH ROW EXECUTE FUNCTION guard_consent_history();
CREATE TRIGGER disclosure_events_final BEFORE UPDATE OR DELETE ON disclosure_events FOR EACH ROW EXECUTE FUNCTION guard_consent_history();

-- ---------- identifiers shown to the other side ----------
-- Stable inside one request and useless outside it, so nobody can follow a company from request to request.
CREATE FUNCTION legal_alias(company uuid, request uuid) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT upper(substr(encode(sha256(convert_to(company::text || ':' || request::text, 'UTF8')), 'hex'), 1, 10)); $$;
CREATE FUNCTION legal_offer_no(offer uuid) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT upper(substr(offer::text, 1, 8)); $$;

-- ---------- sign-up ----------
DROP FUNCTION consent_signup_check(jsonb, text);
-- given: {"rules": version, "signup": version, "lang": "ru"|"kk"}. Returns what to record when the emailed link is opened.
CREATE FUNCTION legal_signup(given jsonb, ui_lang text, person_name text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  edition record;
  clean_name text;
  result jsonb := '[]'::jsonb;
BEGIN
  IF NOT public.legal_strict() THEN
    RETURN jsonb_build_object('fullName', CASE WHEN nullif(btrim(person_name), '') IS NOT NULL THEN public.legal_full_name(person_name) END, 'consents', NULL);
  END IF;
  clean_name := public.legal_full_name(person_name);
  FOR edition IN SELECT e.kind, e.version, t.lang, t.title, t.label, t.body FROM public.consent_editions e
      JOIN public.consent_texts t ON t.kind = e.kind AND t.version = e.version AND t.lang = public.legal_text_lang(e.kind, e.version, ui_lang)
      WHERE e.retired_at IS NULL AND e.kind IN ('rules', 'signup') ORDER BY e.kind LOOP
    IF given IS NULL OR jsonb_typeof(given) <> 'object' OR jsonb_typeof(given->edition.kind) IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consents.' || edition.kind, DETAIL = 'missing';
    END IF;
    IF given->>edition.kind <> edition.version OR given->>'lang' IS DISTINCT FROM edition.lang THEN
      RAISE EXCEPTION USING ERRCODE = 'SM151', MESSAGE = edition.kind;
    END IF;
    result := result || jsonb_build_object('kind', edition.kind, 'version', edition.version, 'lang', edition.lang, 'at', statement_timestamp(),
      'snapshot', public.legal_render(edition.title || E'\n\n' || edition.body || E'\n\n[x] ' || edition.label,
        jsonb_build_object('SUBJECT_FULL_NAME', clean_name)));
  END LOOP;
  RETURN jsonb_build_object('fullName', clean_name, 'consents', result);
END;
$$;

CREATE OR REPLACE FUNCTION record_signup_consents() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.users u SET full_name = v.full_name FROM public.email_verifications v
  WHERE u.id = NEW.id AND v.email = NEW.email AND v.consumed_at = now() AND v.full_name IS NOT NULL;
  INSERT INTO public.user_consents (user_id, kind, version, lang, given_at, offered_at, subject_name, snapshot, snapshot_sha256, policy_version, method)
  SELECT NEW.id, c->>'kind', c->>'version', c->>'lang', (c->>'at')::timestamptz, (c->>'at')::timestamptz, v.full_name, c->>'snapshot',
    sha256(convert_to(c->>'snapshot', 'UTF8')), c->>'version', 'checkbox_and_email_link'
  FROM public.email_verifications v CROSS JOIN LATERAL jsonb_array_elements(v.consents) AS c
  WHERE v.email = NEW.email AND v.consumed_at = now() AND jsonb_typeof(v.consents) = 'array'
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;

-- ---------- phone, work email and the second factor ----------
CREATE FUNCTION channel_code_start(code_channel text, code_purpose text, address text, session uuid, hash bytea) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  target text;
BEGIN
  IF code_purpose = 'second_factor' THEN
    SELECT value INTO target FROM public.user_channels WHERE user_id = me AND channel = 'phone';
    IF target IS NULL OR code_channel <> 'phone' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'PHONE_REQUIRED';
    END IF;
  ELSIF code_channel = 'phone' THEN
    target := regexp_replace(coalesce(address, ''), '[\s()-]', '', 'g');
    target := CASE WHEN target ~ '^8\d{10}$' THEN '+7' || substr(target, 2) ELSE target END;
    IF target !~ '^\+77\d{9}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'phone';
    END IF;
  ELSE
    target := lower(btrim(coalesce(address, '')));
    IF char_length(target) > 254 OR target !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'email';
    END IF;
  END IF;
  PERFORM 1 FROM public.users WHERE id = me FOR UPDATE;
  IF (SELECT count(*) FROM public.channel_codes WHERE user_id = me AND created_at > now() - interval '1 hour') >= 6 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = 'codes';
  END IF;
  UPDATE public.channel_codes SET consumed_at = now() WHERE user_id = me AND channel = code_channel AND consumed_at IS NULL;
  INSERT INTO public.channel_codes (user_id, channel, purpose, value, session_id, code_hash)
  VALUES (me, code_channel, code_purpose, target, session, hash);
  RETURN target;
END;
$$;

-- true: accepted. false: wrong, used, expired or too many tries (the caller answers 400 after the commit, so tries count).
CREATE FUNCTION channel_code_check(code_channel text, code_purpose text, session uuid, hash bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  code public.channel_codes%ROWTYPE;
  ended uuid;
BEGIN
  SELECT * INTO code FROM public.channel_codes WHERE user_id = me AND channel = code_channel AND purpose = code_purpose
    AND session_id = session AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF code.id IS NULL OR code.expires_at <= clock_timestamp() OR code.attempts >= 5 THEN
    RETURN false;
  END IF;
  IF code.code_hash <> hash THEN
    UPDATE public.channel_codes SET attempts = attempts + 1 WHERE id = code.id;
    RETURN false;
  END IF;
  DELETE FROM public.channel_codes WHERE id = code.id;
  IF code_purpose = 'verify' THEN
    INSERT INTO public.user_channels (user_id, channel, value) VALUES (me, code_channel, code.value)
    ON CONFLICT (user_id, channel) DO UPDATE SET value = EXCLUDED.value, verified_at = now(), proof_id = gen_random_uuid();
    -- A changed phone or email ends the card made with the old one, with every permission given for it.
    FOR ended IN SELECT id FROM public.contact_roles WHERE user_id = me AND status = 'CONFIRMED'
        AND (code_channel = 'phone' AND phone <> code.value OR code_channel = 'email' AND email <> code.value
             AND email <> (SELECT u.email FROM public.users u WHERE u.id = me)) LOOP
      PERFORM public.contact_role_end(ended, 'REVOKED', 'fields_changed');
    END LOOP;
  END IF;
  IF code_channel = 'phone' THEN
    UPDATE public.sessions SET second_factor_at = now() WHERE id = session AND user_id = me;
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION legal_person_state(session uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('strict', public.legal_strict(), 'fullName', u.full_name, 'restricted', u.restricted_at IS NOT NULL,
    'phone', (SELECT value FROM public.user_channels WHERE user_id = u.id AND channel = 'phone'),
    'workEmail', (SELECT value FROM public.user_channels WHERE user_id = u.id AND channel = 'email'),
    'secondFactor', EXISTS (SELECT 1 FROM public.sessions s WHERE s.id = session AND s.user_id = u.id
      AND (s.second_factor_at IS NOT NULL OR s.method = 'passkey')),
    'agreed', NOT EXISTS (SELECT 1 FROM public.consent_editions e WHERE e.retired_at IS NULL AND e.kind IN ('rules', 'signup')
      AND NOT EXISTS (SELECT 1 FROM public.user_consents c WHERE c.user_id = u.id AND c.kind = e.kind AND c.version = e.version AND c.withdrawn_at IS NULL)))
  FROM public.users u WHERE u.id = nullif(current_setting('smpl.user_id', true), '')::uuid;
$$;

-- Before anything is published, offered, asked or opened (section 1, answer 11 of the specification).
CREATE FUNCTION legal_require_publisher(session uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  state jsonb := public.legal_person_state(session);
BEGIN
  IF NOT (state->>'strict')::boolean THEN
    RETURN;
  END IF;
  IF (state->>'restricted')::boolean THEN RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'PROCESSING_RESTRICTED'; END IF;
  IF NOT (state->>'agreed')::boolean THEN RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'CONSENT_REQUIRED'; END IF;
  IF state->>'phone' IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'PHONE_REQUIRED'; END IF;
  IF NOT (state->>'secondFactor')::boolean THEN RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'SECOND_FACTOR_REQUIRED'; END IF;
END;
$$;

-- ---------- forms ----------
-- Shows one person the full text for one action and remembers exactly what was shown. context by kind:
--   rules, signup {}; contact_role {email: login|work}; supplier_contact {requestId}; buyer_contact {requestId, offerId, lines};
--   contact_deal {disclosureId}. pilot_migration has no form: the import is switched off.
CREATE FUNCTION legal_form_open(form_kind text, ui_lang text, input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  person public.users%ROWTYPE;
  card public.contact_roles%ROWTYPE;
  shared public.disclosures%ROWTYPE;
  found_request public.purchase_requests%ROWTYPE;
  found_offer public.offers%ROWTYPE;
  edition record;
  context jsonb := '{}'::jsonb;
  vars jsonb;
  fields jsonb;
  offer_id uuid;
  chosen integer[];
  result public.legal_forms%ROWTYPE;
BEGIN
  SELECT e.kind, e.version, t.lang, t.title, t.label, t.body INTO edition FROM public.consent_editions e
  JOIN public.consent_texts t ON t.kind = e.kind AND t.version = e.version AND t.lang = public.legal_text_lang(e.kind, e.version, ui_lang)
  WHERE e.retired_at IS NULL AND e.kind = form_kind;
  IF NOT FOUND OR form_kind NOT IN ('rules', 'signup', 'contact_role', 'supplier_contact', 'buyer_contact', 'contact_deal') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind';
  END IF;
  SELECT * INTO person FROM public.users WHERE id = me AND deleted_at IS NULL;
  IF person.full_name IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'fullName';
  END IF;
  vars := jsonb_build_object('SUBJECT_FULL_NAME', person.full_name);
  IF form_kind = 'contact_role' THEN
    PERFORM public.rfq_require(company, 'read');
    fields := public.contact_fields(me, input->>'email');
    context := jsonb_build_object('companyId', company, 'phone', fields->>'phone', 'email', fields->>'email');
    vars := vars || (SELECT jsonb_build_object('COMPANY_NAME', c.legal_name) FROM public.companies c WHERE c.id = company);
  ELSIF form_kind = 'supplier_contact' THEN
    PERFORM public.rfq_require(company, 'sell');
    SELECT * INTO found_request FROM public.purchase_requests p WHERE p.id = (input->>'requestId')::uuid;
    IF found_request.id IS NULL OR NOT public.rfq_supplier_can_see(company, found_request) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
    END IF;
    SELECT * INTO card FROM public.contact_roles r WHERE r.company_id = company AND r.user_id = me AND r.status = 'CONFIRMED';
    IF card.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the contact person agrees'; END IF;
    -- The number of a first offer is reserved here, so that the text names it before the offer exists.
    SELECT o.id INTO offer_id FROM public.offers o WHERE o.request_id = found_request.id AND o.supplier_company_id = company;
    offer_id := coalesce(offer_id, gen_random_uuid());
    context := jsonb_build_object('companyId', company, 'requestId', found_request.id, 'offerId', offer_id, 'roleId', card.id, 'fieldVersion', card.field_version);
  ELSIF form_kind = 'buyer_contact' THEN
    PERFORM public.rfq_require(company, 'buy');
    SELECT * INTO found_request FROM public.purchase_requests p WHERE p.id = (input->>'requestId')::uuid AND p.buyer_company_id = company;
    SELECT * INTO found_offer FROM public.offers o WHERE o.id = (input->>'offerId')::uuid AND o.request_id = found_request.id AND o.status = 'active';
    IF found_offer.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found'; END IF;
    SELECT * INTO card FROM public.contact_roles r WHERE r.company_id = company AND r.user_id = me AND r.status = 'CONFIRMED';
    IF card.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the contact person agrees'; END IF;
    chosen := public.disclosure_lines(found_offer, input->'lines');
    context := jsonb_build_object('companyId', company, 'requestId', found_request.id, 'offerId', found_offer.id, 'lines', to_jsonb(chosen),
      'roleId', card.id, 'fieldVersion', card.field_version);
  ELSIF form_kind = 'contact_deal' THEN
    SELECT * INTO shared FROM public.disclosures d WHERE d.id = (input->>'disclosureId')::uuid AND d.status = 'PENDING_CONSENT';
    SELECT m.company_id INTO company FROM public.disclosure_missing(shared.id) m WHERE m.person = me LIMIT 1;
    IF shared.id IS NULL OR company IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Disclosure not found'; END IF;
    SELECT * INTO found_request FROM public.purchase_requests p WHERE p.id = shared.request_id;
    SELECT * INTO found_offer FROM public.offers o WHERE o.id = shared.offer_id;
    SELECT * INTO card FROM public.contact_roles r WHERE r.company_id = company AND r.user_id = me AND r.status = 'CONFIRMED';
    context := jsonb_build_object('companyId', company, 'disclosureId', shared.id, 'lines', to_jsonb(shared.lines), 'roleId', card.id, 'fieldVersion', card.field_version);
    vars := vars || jsonb_build_object('YOUR_COMPANY', (SELECT c.legal_name FROM public.companies c WHERE c.id = company),
      'COUNTERPARTY_ALIAS_OR_NON_PD_NAME', CASE WHEN company = shared.buyer_company_id THEN public.disclosure_supplier_alias(shared.request_id, shared.offer_id)
        ELSE public.legal_alias(shared.buyer_company_id, shared.request_id) END,
      'COUNTERPARTY_COMPANY_ID', public.legal_alias(CASE WHEN company = shared.buyer_company_id THEN shared.supplier_company_id ELSE shared.buyer_company_id END, shared.request_id));
  END IF;
  IF found_request.id IS NOT NULL THEN
    offer_id := coalesce(offer_id, found_offer.id);
    vars := vars || jsonb_build_object('RFQ_ID', found_request.public_no, 'OFFER_ID', public.legal_offer_no(offer_id),
      'POSITIONS', array_to_string(coalesce(chosen, shared.lines), ', '),
      'BUYER_COMPANY_ID', public.legal_alias(found_request.buyer_company_id, found_request.id),
      'SUPPLIER_ALIAS', public.disclosure_supplier_alias(found_request.id, found_offer.id),
      'SUPPLIER_COMPANY_ID', public.legal_alias(found_offer.supplier_company_id, found_request.id));
  END IF;
  -- The owner of an individual enterprise who is not the contact person shares only the name of the business.
  vars := vars || jsonb_build_object('CONTACT_VALUES', coalesce(
    CASE WHEN card.id IS NOT NULL THEN concat_ws(', ', card.person_name, card.phone, card.email) WHEN fields IS NOT NULL
      THEN concat_ws(', ', person.full_name, fields->>'phone', fields->>'email') END,
    (SELECT c.legal_name FROM public.companies c WHERE c.id = company), person.full_name));
  INSERT INTO public.legal_forms (user_id, kind, version, lang, context, snapshot)
  VALUES (me, form_kind, edition.version, edition.lang, context,
    public.legal_render(edition.title || E'\n\n' || edition.body || E'\n\n[x] ' || edition.label, vars))
  RETURNING * INTO result;
  RETURN jsonb_build_object('formId', result.id, 'kind', form_kind, 'version', edition.version, 'lang', edition.lang,
    'title', public.legal_render(edition.title, vars), 'body', public.legal_render(edition.body, vars), 'label', public.legal_render(edition.label, vars),
    'offerId', context->>'offerId');
END;
$$;

-- Turns a shown form into a consent, inside the transaction of the action. A form of another version or language, an
-- expired one, or one shown for other fields, lines or another recipient has to be read again (LEGAL_VERSION_CHANGED).
CREATE FUNCTION legal_form_use(form uuid, form_kind text, expected jsonb, disclosure uuid, recipient uuid, session uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  shown public.legal_forms%ROWTYPE;
  result uuid;
BEGIN
  IF form IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'formId', DETAIL = 'missing';
  END IF;
  SELECT * INTO shown FROM public.legal_forms WHERE id = form AND user_id = me AND kind = form_kind FOR UPDATE;
  IF shown.id IS NULL OR shown.used_at IS NOT NULL OR shown.expires_at <= now() OR shown.context <> expected
     OR NOT EXISTS (SELECT 1 FROM public.consent_editions WHERE kind = shown.kind AND version = shown.version AND retired_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM151', MESSAGE = form_kind;
  END IF;
  UPDATE public.legal_forms SET used_at = now() WHERE id = shown.id;
  INSERT INTO public.user_consents (user_id, kind, version, lang, company_id, request_id, offer_id, offered_at, subject_name, snapshot, snapshot_sha256,
    policy_version, method, session_id, recipient_company_id, disclosure_id, contact_role_id, field_version, lines)
  SELECT me, shown.kind, shown.version, shown.lang, (expected->>'companyId')::uuid,
    coalesce((expected->>'requestId')::uuid, d.request_id), coalesce((expected->>'offerId')::uuid, d.offer_id),
    shown.offered_at, u.full_name, shown.snapshot, sha256(convert_to(shown.snapshot, 'UTF8')),
    (SELECT version FROM public.consent_editions WHERE kind = 'privacy' AND retired_at IS NULL), 'checkbox_in_session', session,
    recipient, disclosure, (expected->>'roleId')::uuid, (expected->>'fieldVersion')::integer,
    CASE WHEN jsonb_typeof(expected->'lines') = 'array' THEN ARRAY(SELECT x::integer FROM jsonb_array_elements_text(expected->'lines') x) END
  FROM public.users u LEFT JOIN public.disclosures d ON d.id = disclosure WHERE u.id = me
  ON CONFLICT DO NOTHING RETURNING id INTO result;
  RETURN result;
END;
$$;

-- rules and signup again: a new version, or after a withdrawal.
CREATE FUNCTION legal_accept(form uuid, form_kind text, session uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF form_kind NOT IN ('rules', 'signup') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind'; END IF;
  PERFORM public.legal_form_use(form, form_kind, '{}'::jsonb, NULL, NULL, session);
END;
$$;

CREATE FUNCTION legal_set_name(person_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  clean text := public.legal_full_name(person_name);
  card uuid;
BEGIN
  UPDATE public.users SET full_name = clean WHERE id = me AND deleted_at IS NULL AND full_name IS DISTINCT FROM clean;
  IF FOUND THEN
    FOR card IN SELECT id FROM public.contact_roles WHERE user_id = me AND status = 'CONFIRMED' LOOP
      PERFORM public.contact_role_end(card, 'REVOKED', 'fields_changed');
    END LOOP;
  END IF;
END;
$$;

-- ---------- contact person ----------
CREATE FUNCTION contact_fields(person uuid, choice text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  phone_value text := (SELECT value FROM public.user_channels WHERE user_id = person AND channel = 'phone');
  email_value text := CASE choice WHEN 'login' THEN (SELECT email FROM public.users WHERE id = person)
    WHEN 'work' THEN (SELECT value FROM public.user_channels WHERE user_id = person AND channel = 'email') END;
BEGIN
  IF phone_value IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'PHONE_REQUIRED'; END IF;
  IF email_value IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'email'; END IF;
  RETURN jsonb_build_object('phone', phone_value, 'email', email_value);
END;
$$;

CREATE FUNCTION contact_state() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'read');
BEGIN
  RETURN jsonb_build_object('strict', public.legal_strict(),
    'canOffer', public.rfq_role_allows(my_role, 'members'),
    'current', (SELECT jsonb_build_object('id', r.id, 'mine', r.user_id = me, 'personName', r.person_name, 'phone', r.phone, 'email', r.email,
        'confirmedAt', r.confirmed_at, 'verifiedAt', r.last_verified_at) FROM public.contact_roles r WHERE r.company_id = company AND r.status = 'CONFIRMED'),
    'offeredToMe', EXISTS (SELECT 1 FROM public.contact_roles r WHERE r.company_id = company AND r.user_id = me AND r.status = 'PENDING'),
    'pending', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'userId', r.user_id, 'offeredAt', r.offered_at) ORDER BY r.offered_at), '[]'::jsonb)
      FROM public.contact_roles r WHERE r.company_id = company AND r.status = 'PENDING'));
END;
$$;

CREATE FUNCTION contact_offer(member uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  result uuid;
BEGIN
  PERFORM public.rfq_require(company, 'members');
  IF NOT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company AND user_id = member) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Member not found';
  END IF;
  INSERT INTO public.contact_roles (company_id, user_id, offered_by)
  VALUES (company, member, nullif(current_setting('smpl.user_id', true), '')::uuid)
  ON CONFLICT (company_id, user_id) WHERE status = 'PENDING' DO UPDATE SET offered_at = now() RETURNING id INTO result;
  RETURN result;
END;
$$;

CREATE FUNCTION contact_confirm(choice text, form uuid, session uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'read');
  fields jsonb := public.contact_fields(me, choice);
  person text := (SELECT full_name FROM public.users WHERE id = me);
  offered uuid;
  old public.contact_roles%ROWTYPE;
  next_version integer;
  card uuid;
BEGIN
  IF NOT public.legal_strict() THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'No legal release is current'; END IF;
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  SELECT id INTO offered FROM public.contact_roles WHERE company_id = company AND user_id = me AND status = 'PENDING' FOR UPDATE;
  SELECT * INTO old FROM public.contact_roles WHERE company_id = company AND status = 'CONFIRMED' FOR UPDATE;
  IF offered IS NULL AND old.user_id IS DISTINCT FROM me AND NOT public.rfq_role_allows(my_role, 'members') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Your role does not allow this';
  END IF;
  IF old.id IS NOT NULL THEN
    PERFORM public.contact_role_end(old.id, 'REVOKED', CASE WHEN old.user_id = me THEN 'fields_changed' ELSE 'replaced' END);
  END IF;
  SELECT coalesce(max(field_version), 0) + 1 INTO next_version FROM public.contact_roles WHERE company_id = company;
  IF offered IS NULL THEN
    INSERT INTO public.contact_roles (company_id, user_id, offered_by) VALUES (company, me, me) RETURNING id INTO offered;
  END IF;
  card := offered;
  UPDATE public.contact_roles SET status = 'CONFIRMED', person_name = person, phone = fields->>'phone', email = fields->>'email',
    field_version = next_version, confirmed_at = now(), last_verified_at = now() WHERE id = card;
  PERFORM public.legal_form_use(form, 'contact_role', jsonb_build_object('companyId', company, 'phone', fields->>'phone', 'email', fields->>'email'), NULL, NULL, session);
  RETURN public.contact_state();
END;
$$;

-- Ends a card at once: the fields go, every permission given for it goes, open contacts close and the other side is told.
CREATE FUNCTION contact_role_end(card uuid, next_status text, reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  target public.contact_roles%ROWTYPE;
  shared record;
BEGIN
  SELECT * INTO target FROM public.contact_roles WHERE id = card AND status IN ('PENDING', 'CONFIRMED') FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  -- Request rows first and in one order, as opening and viewing do.
  PERFORM 1 FROM public.purchase_requests p WHERE p.id IN (SELECT d.request_id FROM public.disclosures d
    WHERE target.company_id IN (d.buyer_company_id, d.supplier_company_id) AND d.status IN ('PENDING_CONSENT', 'CONTACTS_OPENED')) ORDER BY p.id FOR UPDATE;
  UPDATE public.contact_roles SET status = next_status, person_name = NULL, phone = NULL, email = NULL, ended_at = statement_timestamp(), end_reason = reason
  WHERE id = card;
  UPDATE public.user_consents c SET withdrawn_at = statement_timestamp(), withdrawn_by = coalesce(nullif(current_setting('smpl.user_id', true), '')::uuid, target.user_id),
    withdraw_reason = reason
  WHERE c.user_id = target.user_id AND c.company_id = target.company_id AND c.withdrawn_at IS NULL
    AND c.kind IN ('contact_role', 'supplier_contact', 'buyer_contact', 'contact_deal');
  IF target.status = 'CONFIRMED' THEN
    FOR shared IN SELECT d.id FROM public.disclosures d WHERE target.company_id IN (d.buyer_company_id, d.supplier_company_id)
        AND d.status = 'CONTACTS_OPENED' ORDER BY d.id LOOP
      PERFORM public.disclosure_end(shared.id, 'REVOKED', reason, target.company_id);
    END LOOP;
  END IF;
END;
$$;

-- The person leaves the role, or an owner or admin ends it. Nobody has to say why.
CREATE FUNCTION contact_leave(card uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'read');
  target public.contact_roles%ROWTYPE;
BEGIN
  SELECT * INTO target FROM public.contact_roles WHERE id = card AND company_id = company AND status IN ('PENDING', 'CONFIRMED');
  IF NOT FOUND OR (target.user_id <> me AND NOT public.rfq_role_allows(my_role, 'members')) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Contact not found';
  END IF;
  PERFORM public.contact_role_end(card, 'REVOKED', CASE WHEN target.user_id = me THEN 'person_left' ELSE 'ended_by_company' END);
  RETURN public.contact_state();
END;
$$;

-- Leaving the company, being removed or getting another role ends the contact role.
CREATE FUNCTION company_members_contact_end() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  card uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.role = OLD.role THEN RETURN NULL; END IF;
  FOR card IN SELECT id FROM public.contact_roles WHERE company_id = OLD.company_id AND user_id = OLD.user_id AND status IN ('PENDING', 'CONFIRMED') LOOP
    PERFORM public.contact_role_end(card, 'REVOKED', CASE TG_OP WHEN 'DELETE' THEN 'left_company' ELSE 'role_changed' END);
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER company_members_contact_end AFTER UPDATE OF role OR DELETE ON company_members FOR EACH ROW EXECUTE FUNCTION company_members_contact_end();

-- Under the strict rules nobody types in a contact, their own or a colleague's.
CREATE FUNCTION guard_typed_contact() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF public.legal_strict() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Only the person confirms their own contact';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER company_rfq_contacts_strict BEFORE INSERT OR UPDATE ON company_rfq_contacts FOR EACH ROW EXECUTE FUNCTION guard_typed_contact();

-- ---------- invitations by link: no email of a person who has not agreed ----------
ALTER TABLE company_invitations ALTER COLUMN email DROP NOT NULL;
ALTER TABLE company_invitations ADD COLUMN as_contact boolean NOT NULL DEFAULT false;

CREATE FUNCTION guard_invitation_email() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.email IS NOT NULL AND public.legal_strict() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'email', DETAIL = 'link_only';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER company_invitations_link_only BEFORE INSERT ON company_invitations FOR EACH ROW EXECUTE FUNCTION guard_invitation_email();

CREATE FUNCTION rfq_invite_link(invite_role text, contact boolean, token bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'members');
  created public.company_invitations;
BEGIN
  IF invite_role IS NULL OR invite_role NOT IN ('admin', 'member', 'procurement', 'sales', 'viewer') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'role';
  END IF;
  IF invite_role = 'admin' AND my_role <> 'owner' THEN RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the owner appoints admins'; END IF;
  IF public.rfq_company_blocked(company) THEN RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked'; END IF;
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  IF (SELECT count(*) FROM public.company_members WHERE company_id = company) >= 50 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many members';
  END IF;
  IF (SELECT count(*) FROM public.company_invitations WHERE company_id = company AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()) >= 20 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many open invitations';
  END IF;
  INSERT INTO public.company_invitations (company_id, role, token_hash, invited_by, expires_at, as_contact)
  VALUES (company, invite_role, token, nullif(current_setting('smpl.user_id', true), '')::uuid, now() + interval '7 days', coalesce(contact, false)) RETURNING * INTO created;
  RETURN jsonb_build_object('id', created.id, 'email', NULL, 'role', created.role, 'asContact', created.as_contact, 'expiresAt', created.expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION rfq_invitation_preview(token bytea) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  invitation_row public.company_invitations;
BEGIN
  SELECT i.* INTO invitation_row FROM public.company_invitations i JOIN public.users u ON u.id = me AND (i.email IS NULL OR u.email = i.email)
  WHERE i.token_hash = token AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now();
  IF invitation_row.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found';
  END IF;
  RETURN (SELECT jsonb_build_object('companyName', coalesce(c.commercial_name, c.legal_name), 'role', invitation_row.role,
      'asContact', invitation_row.as_contact, 'expiresAt', invitation_row.expires_at) FROM public.companies c WHERE c.id = invitation_row.company_id);
END;
$$;

CREATE OR REPLACE FUNCTION rfq_accept_invitation(token bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  invitation_row public.company_invitations;
BEGIN
  SELECT i.* INTO invitation_row FROM public.company_invitations i JOIN public.users u ON u.id = me AND (i.email IS NULL OR u.email = i.email)
  WHERE i.token_hash = token AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
  FOR UPDATE OF i;
  IF invitation_row.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = invitation_row.company_id AND user_id = me) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already a member';
  END IF;
  INSERT INTO public.company_members (company_id, user_id, role) VALUES (invitation_row.company_id, me, invitation_row.role);
  UPDATE public.company_invitations SET accepted_by = me, accepted_at = now() WHERE id = invitation_row.id;
  IF invitation_row.as_contact THEN
    INSERT INTO public.contact_roles (company_id, user_id, offered_by) VALUES (invitation_row.company_id, me, invitation_row.invited_by);
  END IF;
  RETURN invitation_row.company_id;
END;
$$;

-- ---------- disclosures ----------
CREATE FUNCTION disclosure_supplier_alias(request uuid, offer uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT '№ ' || n.no FROM (SELECT o.id, row_number() OVER (ORDER BY o.created_at, o.id) AS no FROM public.offers o WHERE o.request_id = request) n
  WHERE n.id = offer;
$$;

-- The lines a buyer wants to talk about: given ones, or every line the supplier can deliver.
CREATE FUNCTION disclosure_lines(offer public.offers, wanted jsonb) RETURNS integer[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  available integer[] := ARRAY(SELECT i.line_no FROM public.offer_items i WHERE i.offer_id = offer.id AND i.version_no = offer.current_version
    AND i.availability <> 'unavailable' ORDER BY i.line_no);
  chosen integer[];
BEGIN
  IF wanted IS NULL OR jsonb_typeof(wanted) = 'null' THEN RETURN available; END IF;
  IF jsonb_typeof(wanted) <> 'array' OR jsonb_array_length(wanted) NOT BETWEEN 1 AND 50
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(wanted) x WHERE jsonb_typeof(x) <> 'number' OR x::text !~ '^\d{1,2}$') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lines';
  END IF;
  chosen := ARRAY(SELECT DISTINCT x::integer FROM jsonb_array_elements_text(wanted) x ORDER BY 1);
  IF NOT chosen <@ available THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lines'; END IF;
  RETURN chosen;
END;
$$;

-- Whose agreement is still missing. No rows: both sides agreed, for these people, these fields and this recipient.
CREATE FUNCTION disclosure_missing(disclosure uuid) RETURNS TABLE (company_id uuid, person uuid, why text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  WITH d AS (SELECT * FROM public.disclosures WHERE id = disclosure),
  sides AS (
    SELECT d.buyer_company_id AS company, d.supplier_company_id AS recipient FROM d
    UNION ALL SELECT d.supplier_company_id, d.buyer_company_id FROM d),
  people AS (
    SELECT s.company, s.recipient, r.id AS role_id, r.field_version, r.user_id,
      r.id IS NOT NULL AND r.last_verified_at > now() - interval '12 months' AND u.restricted_at IS NULL AND u.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = s.company AND m.user_id = r.user_id) AS usable
    FROM sides s LEFT JOIN public.contact_roles r ON r.company_id = s.company AND r.status = 'CONFIRMED'
    LEFT JOIN public.users u ON u.id = r.user_id),
  valid AS (
    SELECT c.* FROM public.user_consents c, d
    WHERE c.withdrawn_at IS NULL AND (c.expires_at IS NULL OR c.expires_at > now())
      AND (c.kind IN ('buyer_contact', 'contact_deal') AND c.disclosure_id = d.id
        OR c.kind = 'supplier_contact' AND c.offer_id = d.offer_id AND c.company_id = d.supplier_company_id))
  SELECT p.company, CASE WHEN p.usable THEN p.user_id END, CASE WHEN p.usable THEN 'contact' ELSE 'no_contact' END
  FROM people p WHERE NOT p.usable OR NOT EXISTS (SELECT 1 FROM valid v WHERE v.user_id = p.user_id AND v.company_id = p.company
    AND v.recipient_company_id = p.recipient AND v.contact_role_id = p.role_id AND v.field_version = p.field_version)
  UNION ALL
  -- The name of an individual enterprise names its owner: an employee cannot agree for them.
  SELECT s.company, m.user_id, 'ip_owner'
  FROM sides s JOIN public.companies c ON c.id = s.company AND c.business_type = 'IP'
  JOIN public.company_members m ON m.company_id = s.company AND m.role = 'owner'
  JOIN people p ON p.company = s.company
  WHERE p.user_id IS DISTINCT FROM m.user_id
    AND NOT EXISTS (SELECT 1 FROM valid v WHERE v.user_id = m.user_id AND v.company_id = s.company AND v.recipient_company_id = s.recipient);
$$;

CREATE FUNCTION rfq_notify_person(person uuid, company uuid, notice_kind text, request uuid, event text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.rfq_notifications (recipient_id, company_id, kind, request_id, event_key)
  VALUES (person, company, notice_kind, request, event || ':' || person) ON CONFLICT (event_key) DO NOTHING;
$$;

ALTER TABLE rfq_notifications DROP CONSTRAINT rfq_notifications_kind_check;
ALTER TABLE rfq_notifications ADD CONSTRAINT rfq_notifications_kind_check CHECK (kind IN ('request_matched', 'request_invited', 'offer_received',
  'supplier_selected', 'lines_allocated', 'request_rejected', 'report_resolved', 'request_revised',
  'contact_confirm', 'contacts_opened', 'contact_revoked', 'question_asked', 'question_answered'));

CREATE OR REPLACE FUNCTION rfq_notify_company(company uuid, notice_kind text, request uuid, event text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.rfq_notifications (recipient_id, company_id, kind, request_id, event_key)
  SELECT m.user_id, company, notice_kind, request, event || ':' || m.user_id
  FROM public.company_members m
  WHERE m.company_id = company
    AND (m.role = 'viewer' OR CASE
      WHEN notice_kind IN ('offer_received', 'request_rejected', 'question_asked') THEN public.rfq_role_allows(m.role, 'buy')
      WHEN notice_kind IN ('request_matched', 'request_invited', 'request_revised', 'supplier_selected', 'lines_allocated', 'question_answered')
        THEN public.rfq_role_allows(m.role, 'sell')
      ELSE true END)
  ON CONFLICT (event_key) DO NOTHING;
$$;

-- Under the request lock: opens when nothing is missing, otherwise asks the people whose agreement is missing.
CREATE FUNCTION disclosure_refresh(disclosure uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  d public.disclosures%ROWTYPE;
  gap record;
BEGIN
  SELECT * INTO d FROM public.disclosures WHERE id = disclosure AND status = 'PENDING_CONSENT' FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.disclosure_missing(d.id)) THEN
    FOR gap IN SELECT DISTINCT m.company_id, m.person FROM public.disclosure_missing(d.id) m WHERE m.person IS NOT NULL LOOP
      PERFORM public.rfq_notify_person(gap.person, gap.company_id, 'contact_confirm', d.request_id, 'contact_confirm:' || d.id);
    END LOOP;
    RETURN 'PENDING_CONSENT';
  END IF;
  UPDATE public.disclosures SET status = 'CONTACTS_OPENED', opened_at = statement_timestamp(), expires_at = statement_timestamp() + interval '90 days' WHERE id = d.id;
  INSERT INTO public.disclosure_events (disclosure_id, action, actor_user_id, fields)
  SELECT d.id, 'OPENED', nullif(current_setting('smpl.user_id', true), '')::uuid,
    jsonb_object_agg(CASE WHEN r.company_id = d.buyer_company_id THEN 'buyer' ELSE 'supplier' END,
      jsonb_build_object('fields', jsonb_build_array('personName', 'phone', 'email'), 'version', r.field_version))
  FROM public.contact_roles r WHERE r.company_id IN (d.buyer_company_id, d.supplier_company_id) AND r.status = 'CONFIRMED';
  PERFORM public.rfq_notify_company(d.buyer_company_id, 'contacts_opened', d.request_id, 'contacts_opened:' || d.id);
  PERFORM public.rfq_notify_company(d.supplier_company_id, 'contacts_opened', d.request_id, 'contacts_opened:' || d.id);
  INSERT INTO public.disclosure_events (disclosure_id, action) VALUES (d.id, 'NOTICE_SENT');
  RETURN 'CONTACTS_OPENED';
END;
$$;

CREATE FUNCTION disclosure_end(disclosure uuid, next_status text, reason text, by_company uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  d public.disclosures%ROWTYPE;
  other uuid;
BEGIN
  SELECT * INTO d FROM public.disclosures WHERE id = disclosure AND status IN ('PENDING_CONSENT', 'CONTACTS_OPENED') FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.disclosures SET status = next_status, ended_at = statement_timestamp(), end_reason = reason WHERE id = d.id;
  INSERT INTO public.disclosure_events (disclosure_id, action, actor_user_id) VALUES (d.id, next_status, nullif(current_setting('smpl.user_id', true), '')::uuid);
  -- Whoever has seen the contact is asked to stop using it.
  IF d.status = 'CONTACTS_OPENED' AND next_status = 'REVOKED' THEN
    FOREACH other IN ARRAY ARRAY[d.buyer_company_id, d.supplier_company_id] LOOP
      IF other IS DISTINCT FROM by_company THEN
        PERFORM public.rfq_notify_company(other, 'contact_revoked', d.request_id, 'contact_revoked:' || d.id);
        INSERT INTO public.disclosure_events (disclosure_id, action, viewer_company_id) VALUES (d.id, 'NOTICE_SENT', other);
      END IF;
    END LOOP;
  END IF;
END;
$$;

-- Time runs out for opened contacts after 90 days, for a waiting one with its offer or request.
CREATE FUNCTION disclosures_expire(request uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  old uuid;
  total integer := 0;
BEGIN
  FOR old IN SELECT d.id FROM public.disclosures d
      LEFT JOIN public.offers o ON o.id = d.offer_id LEFT JOIN public.purchase_requests p ON p.id = d.request_id
      WHERE (request IS NULL OR d.request_id = request)
        AND (d.status = 'CONTACTS_OPENED' AND d.expires_at <= now()
          OR d.status = 'PENDING_CONSENT' AND (o.id IS NULL OR o.status <> 'active' OR o.valid_until <= now() OR p.status NOT IN ('open', 'expired')))
      ORDER BY d.request_id, d.id LIMIT 500 LOOP
    PERFORM public.disclosure_end(old, 'EXPIRED', 'time', NULL);
    total := total + 1;
  END LOOP;
  RETURN total;
END;
$$;

CREATE FUNCTION disclosure_request(request uuid, offer uuid, wanted jsonb, negotiation boolean, form uuid, session uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  buyer uuid := public.rfq_buyer_company();
  found_request public.purchase_requests%ROWTYPE;
  found_offer public.offers%ROWTYPE;
  card public.contact_roles%ROWTYPE;
  chosen integer[];
  result uuid;
BEGIN
  PERFORM public.rfq_require(buyer, 'buy');
  IF NOT public.legal_strict() THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'No legal release is current'; END IF;
  PERFORM public.rfq_expire_requests();
  found_request := public.rfq_lock_request(request);
  PERFORM public.disclosures_expire(request);
  SELECT * INTO found_offer FROM public.offers WHERE id = offer AND request_id = request;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found'; END IF;
  IF found_request.status NOT IN ('open', 'expired') OR found_offer.status <> 'active' OR found_offer.valid_until <= statement_timestamp()
     OR public.rfq_company_blocked(found_offer.supplier_company_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The offer is no longer open for talks';
  END IF;
  -- The person confirms: this starts talks, it accepts nothing.
  IF negotiation IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'negotiation'; END IF;
  chosen := public.disclosure_lines(found_offer, wanted);
  IF EXISTS (SELECT 1 FROM public.disclosures d WHERE d.offer_id = offer AND d.status IN ('PENDING_CONSENT', 'CONTACTS_OPENED') AND d.lines && chosen) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'These lines are already requested';
  END IF;
  INSERT INTO public.disclosures (request_id, offer_id, buyer_company_id, supplier_company_id, lines, requested_by)
  VALUES (request, offer, buyer, found_offer.supplier_company_id, chosen, me) RETURNING id INTO result;
  INSERT INTO public.disclosure_events (disclosure_id, action, actor_user_id, viewer_company_id) VALUES (result, 'REQUESTED', me, buyer);
  IF form IS NOT NULL THEN
    SELECT * INTO card FROM public.contact_roles r WHERE r.company_id = buyer AND r.user_id = me AND r.status = 'CONFIRMED';
    PERFORM public.legal_form_use(form, 'buyer_contact', jsonb_build_object('companyId', buyer, 'requestId', request, 'offerId', offer, 'lines', to_jsonb(chosen),
      'roleId', card.id, 'fieldVersion', card.field_version), result, found_offer.supplier_company_id, session);
    INSERT INTO public.disclosure_events (disclosure_id, action, actor_user_id) VALUES (result, 'GRANTED', me);
  END IF;
  PERFORM public.disclosure_refresh(result);
  RETURN result;
END;
$$;

-- The contact person, or the owner of an individual enterprise, answers a request about their own data.
CREATE FUNCTION disclosure_answer(disclosure uuid, agree boolean, form uuid, session uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  d public.disclosures%ROWTYPE;
  side uuid;
  card public.contact_roles%ROWTYPE;
BEGIN
  SELECT * INTO d FROM public.disclosures WHERE id = disclosure;
  PERFORM 1 FROM public.purchase_requests WHERE id = d.request_id FOR UPDATE;
  PERFORM public.disclosures_expire(d.request_id);
  SELECT m.company_id INTO side FROM public.disclosures x CROSS JOIN LATERAL public.disclosure_missing(x.id) m
  WHERE x.id = disclosure AND x.status = 'PENDING_CONSENT' AND m.person = me LIMIT 1;
  IF side IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Disclosure not found'; END IF;
  IF agree IS NOT TRUE THEN
    PERFORM public.disclosure_end(d.id, 'REVOKED', 'declined', side);
    RETURN 'REVOKED';
  END IF;
  SELECT * INTO card FROM public.contact_roles r WHERE r.company_id = side AND r.user_id = me AND r.status = 'CONFIRMED';
  PERFORM public.legal_form_use(form, 'contact_deal', jsonb_build_object('companyId', side, 'disclosureId', d.id, 'lines', to_jsonb(d.lines),
    'roleId', card.id, 'fieldVersion', card.field_version), d.id, CASE WHEN side = d.buyer_company_id THEN d.supplier_company_id ELSE d.buyer_company_id END, session);
  INSERT INTO public.disclosure_events (disclosure_id, action, actor_user_id) VALUES (d.id, 'GRANTED', me);
  RETURN public.disclosure_refresh(d.id);
END;
$$;

CREATE FUNCTION disclosure_side(d public.disclosures) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  IF d.id IS NULL OR company IS NULL OR company NOT IN (d.buyer_company_id, d.supplier_company_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Disclosure not found';
  END IF;
  PERFORM public.rfq_require(company, CASE WHEN company = d.buyer_company_id THEN 'buy' ELSE 'sell' END);
  IF public.rfq_company_blocked(company) THEN RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked'; END IF;
  RETURN company;
END;
$$;

-- States for one request and the context company, without a single name or contact.
CREATE FUNCTION disclosure_list(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  PERFORM public.disclosures_expire(request);
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'offerId', CASE WHEN company = d.buyer_company_id THEN d.offer_id END,
      'offerNo', public.legal_offer_no(d.offer_id), 'side', CASE WHEN company = d.buyer_company_id THEN 'buyer' ELSE 'supplier' END,
      'alias', CASE WHEN company = d.buyer_company_id THEN public.disclosure_supplier_alias(d.request_id, d.offer_id) ELSE public.legal_alias(d.buyer_company_id, d.request_id) END,
      'lines', d.lines, 'status', d.status, 'requestedAt', d.requested_at, 'openedAt', d.opened_at, 'expiresAt', d.expires_at, 'endedAt', d.ended_at,
      'endReason', CASE WHEN d.end_reason IN ('time', 'closed', 'declined') THEN d.end_reason WHEN d.end_reason IS NOT NULL THEN 'revoked' END,
      'selfReported', CASE WHEN company = d.buyer_company_id THEN d.self_reported END,
      'waitingOurs', d.status = 'PENDING_CONSENT' AND EXISTS (SELECT 1 FROM public.disclosure_missing(d.id) m WHERE m.company_id = company),
      'waitingNoContact', d.status = 'PENDING_CONSENT' AND EXISTS (SELECT 1 FROM public.disclosure_missing(d.id) m WHERE m.company_id = company AND m.why = 'no_contact'),
      'waitingMe', d.status = 'PENDING_CONSENT' AND EXISTS (SELECT 1 FROM public.disclosure_missing(d.id) m WHERE m.person = me)) ORDER BY d.requested_at, d.id), '[]'::jsonb)
    FROM public.disclosures d WHERE d.request_id = request AND company IN (d.buyer_company_id, d.supplier_company_id));
END;
$$;

-- The card itself. Checked again under a lock at every view: a withdrawal that came first always wins. Written down as VIEWED.
CREATE FUNCTION disclosure_view(disclosure uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  d public.disclosures%ROWTYPE;
  company uuid;
  other uuid;
  card public.contact_roles%ROWTYPE;
BEGIN
  SELECT * INTO d FROM public.disclosures WHERE id = disclosure;
  company := public.disclosure_side(d);
  PERFORM 1 FROM public.purchase_requests WHERE id = d.request_id FOR UPDATE;
  SELECT * INTO d FROM public.disclosures WHERE id = disclosure FOR UPDATE;
  IF d.status <> 'CONTACTS_OPENED' OR d.expires_at <= clock_timestamp() OR EXISTS (SELECT 1 FROM public.disclosure_missing(d.id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Contacts are not open';
  END IF;
  other := CASE WHEN company = d.buyer_company_id THEN d.supplier_company_id ELSE d.buyer_company_id END;
  IF public.rfq_company_blocked(other) THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Contacts are not open'; END IF;
  SELECT * INTO card FROM public.contact_roles WHERE company_id = other AND status = 'CONFIRMED';
  INSERT INTO public.disclosure_events (disclosure_id, action, actor_user_id, viewer_company_id, fields)
  VALUES (d.id, 'VIEWED', nullif(current_setting('smpl.user_id', true), '')::uuid, company,
    jsonb_build_object('fields', jsonb_build_array('personName', 'phone', 'email'), 'version', card.field_version));
  RETURN (SELECT jsonb_build_object('id', d.id, 'lines', d.lines, 'openedAt', d.opened_at, 'expiresAt', d.expires_at,
      'company', jsonb_build_object('legalName', c.legal_name, 'commercialName', c.commercial_name, 'businessType', c.business_type,
        'cityCode', c.city_code, 'verified', c.verification_status = 'approved'),
      'contact', jsonb_build_object('personName', card.person_name, 'phone', card.phone, 'email', card.email))
    FROM public.companies c WHERE c.id = other);
END;
$$;

-- Either side ends the talks; the buyer may add what it says about the purchase. Neither is a contract.
CREATE FUNCTION disclosure_finish(disclosure uuid, outcome text, ending boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  d public.disclosures%ROWTYPE;
  company uuid;
BEGIN
  SELECT * INTO d FROM public.disclosures WHERE id = disclosure;
  company := public.disclosure_side(d);
  PERFORM 1 FROM public.purchase_requests WHERE id = d.request_id FOR UPDATE;
  IF outcome IS NOT NULL THEN
    IF outcome NOT IN ('purchased', 'not_purchased') OR company <> d.buyer_company_id OR d.opened_at IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'outcome';
    END IF;
    UPDATE public.disclosures SET self_reported = outcome, self_reported_at = now() WHERE id = d.id;
  END IF;
  IF ending THEN PERFORM public.disclosure_end(d.id, 'EXPIRED', 'closed', company); END IF;
END;
$$;

-- What waits for me: requests to agree to share my own data.
CREATE FUNCTION disclosure_inbox() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'companyId', m.company_id, 'requestNo', p.public_no, 'offerNo', public.legal_offer_no(d.offer_id),
      'lines', d.lines, 'why', m.why, 'requestedAt', d.requested_at) ORDER BY d.requested_at), '[]'::jsonb)
  FROM public.disclosures d CROSS JOIN LATERAL public.disclosure_missing(d.id) m JOIN public.purchase_requests p ON p.id = d.request_id
  JOIN public.offers o ON o.id = d.offer_id
  WHERE d.status = 'PENDING_CONSENT' AND o.status = 'active' AND o.valid_until > now() AND p.status IN ('open', 'expired')
    AND (d.buyer_company_id IN (SELECT company_id FROM public.company_members WHERE user_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
      OR d.supplier_company_id IN (SELECT company_id FROM public.company_members WHERE user_id = nullif(current_setting('smpl.user_id', true), '')::uuid))
    AND m.person = nullif(current_setting('smpl.user_id', true), '')::uuid;
$$;

-- An offer sent with the contact person's own agreement: before it, the reserved number; after it, the consent.
CREATE FUNCTION offer_consent_reserve(form uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT set_config('smpl.reserved_offer', coalesce((SELECT context->>'offerId' FROM public.legal_forms WHERE id = form AND kind = 'supplier_contact'
    AND user_id = nullif(current_setting('smpl.user_id', true), '')::uuid), ''), true);
$$;
CREATE FUNCTION offers_reserved_number() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  reserved text := nullif(current_setting('smpl.reserved_offer', true), '');
BEGIN
  IF reserved IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.offers WHERE id = reserved::uuid) THEN NEW.id := reserved::uuid; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER offers_reserved_number BEFORE INSERT ON offers FOR EACH ROW EXECUTE FUNCTION offers_reserved_number();

CREATE FUNCTION offer_consent_give(form uuid, request uuid, session uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  mine public.offers%ROWTYPE;
  card public.contact_roles%ROWTYPE;
  waiting uuid;
BEGIN
  PERFORM public.rfq_require(company, 'sell');
  PERFORM 1 FROM public.purchase_requests WHERE id = request FOR UPDATE;
  SELECT * INTO mine FROM public.offers WHERE request_id = request AND supplier_company_id = company;
  SELECT * INTO card FROM public.contact_roles WHERE company_id = company AND user_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND status = 'CONFIRMED';
  PERFORM public.legal_form_use(form, 'supplier_contact', jsonb_build_object('companyId', company, 'requestId', request, 'offerId', mine.id,
    'roleId', card.id, 'fieldVersion', card.field_version), NULL, (SELECT buyer_company_id FROM public.purchase_requests WHERE id = request), session);
  FOR waiting IN SELECT id FROM public.disclosures WHERE offer_id = mine.id AND status = 'PENDING_CONSENT' LOOP
    PERFORM public.disclosure_refresh(waiting);
  END LOOP;
END;
$$;

-- ---------- the earlier flow under the strict rules ----------
CREATE OR REPLACE FUNCTION guard_offer_contact() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  -- Strict: an offer may wait for its contact person; nothing is shared before that person agrees.
  IF NOT public.legal_strict() AND NOT EXISTS (SELECT 1 FROM public.company_rfq_contacts WHERE company_id = NEW.supplier_company_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'contact', DETAIL = 'contact_missing';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION guard_contact_consent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT public.legal_strict() THEN RETURN NEW; END IF;
  -- A final selection and an allocation of lines have no place in talks between companies.
  IF TG_TABLE_NAME <> 'offer_versions' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Open contacts for talks instead';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.user_channels WHERE user_id = NEW.created_by AND channel = 'phone') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'PHONE_REQUIRED';
  END IF;
  RETURN NEW;
END;
$$;

-- Contacts shared under the earlier rules are not shown again: they need new agreements of the people themselves.
CREATE OR REPLACE FUNCTION rfq_contact_withheld(company uuid, request uuid, offer uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.legal_strict(); $$;
DROP FUNCTION consent_give(text, text, text, uuid, uuid);

CREATE OR REPLACE FUNCTION rfq_review_counterparties(request uuid, company uuid) RETURNS TABLE (subject uuid, side text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH r AS (SELECT buyer_company_id FROM public.purchase_requests WHERE id = request),
  chosen AS (
    SELECT s.supplier_company_id AS supplier FROM public.request_selections s WHERE s.request_id = request
    UNION
    SELECT a.supplier_company_id FROM public.request_allocations a WHERE a.request_id = request AND a.cancelled_at IS NULL
    UNION
    SELECT d.supplier_company_id FROM public.disclosures d WHERE d.request_id = request AND d.opened_at IS NOT NULL)
  SELECT chosen.supplier, 'buyer' FROM chosen, r WHERE r.buyer_company_id = company
  UNION
  SELECT r.buyer_company_id, 'supplier' FROM r WHERE company IN (SELECT supplier FROM chosen);
$$;

-- ---------- the person's own consents ----------
CREATE OR REPLACE FUNCTION consent_list(text_lang text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  WITH me AS (SELECT nullif(current_setting('smpl.user_id', true), '')::uuid AS id)
  SELECT jsonb_build_object(
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'version', c.version, 'lang', c.lang, 'title', t.title,
        'givenAt', c.given_at, 'withdrawnAt', c.withdrawn_at, 'expiresAt', c.expires_at,
        'company', (SELECT x.legal_name FROM public.companies x WHERE x.id = c.company_id),
        'recipient', CASE WHEN c.recipient_company_id IS NOT NULL THEN public.legal_alias(c.recipient_company_id, c.request_id) END,
        'requestNo', p.public_no, 'lines', c.lines, 'hasText', c.snapshot IS NOT NULL,
        'canWithdraw', c.withdrawn_at IS NULL AND c.kind NOT IN ('rules', 'privacy')) ORDER BY c.given_at DESC, c.id), '[]'::jsonb)
      FROM (SELECT x.* FROM public.user_consents x, me WHERE x.user_id = me.id ORDER BY x.given_at DESC LIMIT 200) c
      JOIN public.consent_texts t ON t.kind = c.kind AND t.version = c.version AND t.lang = public.legal_text_lang(c.kind, c.version, text_lang)
      LEFT JOIN public.purchase_requests p ON p.id = c.request_id),
    'pending', (SELECT coalesce(jsonb_agg(x ORDER BY o), '[]'::jsonb)
      FROM jsonb_array_elements(public.consent_current(text_lang)) WITH ORDINALITY AS a(x, o)
      WHERE x->>'kind' IN ('rules', 'signup') AND NOT EXISTS (
        SELECT 1 FROM public.user_consents c, me WHERE c.user_id = me.id AND c.kind = x->>'kind'
          AND c.version = x->>'version' AND c.withdrawn_at IS NULL)));
$$;

-- The proof: exactly what this person agreed to. Only for the person.
CREATE FUNCTION consent_proof(consent uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  c public.user_consents%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.user_consents WHERE id = consent AND user_id = nullif(current_setting('smpl.user_id', true), '')::uuid;
  IF NOT FOUND OR c.snapshot IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Consent not found'; END IF;
  RETURN jsonb_build_object('id', c.id, 'kind', c.kind, 'version', c.version, 'policyVersion', c.policy_version, 'lang', c.lang,
    'subject', c.subject_name, 'text', c.snapshot, 'sha256', encode(c.snapshot_sha256, 'hex'), 'offeredAt', c.offered_at, 'givenAt', c.given_at,
    'method', c.method, 'recipient', CASE WHEN c.recipient_company_id IS NOT NULL THEN public.legal_alias(c.recipient_company_id, c.request_id) END,
    'lines', c.lines, 'expiresAt', c.expires_at, 'withdrawnAt', c.withdrawn_at);
END;
$$;

-- ---------- categories: an allowlist ----------
ALTER TABLE rfq_categories ADD COLUMN status text NOT NULL DEFAULT 'DISABLED_PENDING_REVIEW'
  CHECK (status IN ('ALLOWED', 'DISABLED_PENDING_REVIEW', 'PROHIBITED'));
ALTER TABLE rfq_categories ADD COLUMN reviewed_at timestamptz, ADD COLUMN review_note text;

-- active follows the status; a category cannot be open inside a closed section.
CREATE FUNCTION rfq_category_active() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  NEW.active := NEW.status = 'ALLOWED' AND (NEW.parent_code IS NULL
    OR EXISTS (SELECT 1 FROM public.rfq_categories WHERE code = NEW.parent_code AND status = 'ALLOWED'));
  RETURN NEW;
END;
$$;
CREATE TRIGGER rfq_categories_active BEFORE INSERT OR UPDATE ON rfq_categories FOR EACH ROW EXECUTE FUNCTION rfq_category_active();
CREATE FUNCTION rfq_category_section_closed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.rfq_categories SET status = status WHERE parent_code = NEW.code;
  RETURN NULL;
END;
$$;
CREATE TRIGGER rfq_categories_section AFTER UPDATE ON rfq_categories FOR EACH ROW
  WHEN (NEW.parent_code IS NULL AND NEW.status IS DISTINCT FROM OLD.status) EXECUTE FUNCTION rfq_category_section_closed();

-- Working list for development (section 8.2); the owner approves the catalogue before launch.
UPDATE rfq_categories SET status = 'PROHIBITED' WHERE code IN ('fertilisers', 'plant_protection', 'industrial_chemicals', 'gases', 'water_chemicals',
  'diesel', 'petrol', 'lpg', 'phones', 'svc_accounting', 'svc_legal', 'svc_guarding', 'chemicals', 'fuel');
UPDATE rfq_categories SET status = 'ALLOWED' WHERE code IN (
  'agro', 'farm_machinery', 'irrigation', 'landscaping',
  'appliances', 'large_appliances', 'small_appliances', 'coolers', 'tv_audio', 'heaters',
  'auto', 'car_parts', 'truck_parts', 'tyres', 'automation', 'sensors', 'controllers', 'drives',
  'building', 'cement', 'bricks', 'aggregates', 'lumber', 'sheets', 'roofing', 'insulation', 'doors', 'flooring',
  'cleaning', 'cleaning_tools', 'paper_hygiene', 'bin_bags', 'cleaning_machines',
  'components', 'bearings', 'belts', 'seals', 'hydraulics', 'pneumatics', 'industrial_filters',
  'electrical', 'cables', 'breakers', 'sockets', 'lighting', 'wiring', 'power', 'solar',
  'fasteners', 'screws', 'bolts', 'anchors', 'nails', 'clamps',
  'furniture', 'office_furniture', 'chairs', 'metal_furniture', 'industrial_furniture', 'hospitality_furniture', 'school_furniture',
  'horeca', 'shop_equipment', 'refrigeration', 'kitchen_equipment', 'tableware', 'disposables',
  'it', 'computers', 'displays', 'printers', 'peripherals', 'servers',
  'leisure', 'sport', 'outdoor', 'books', 'machinery', 'machine_tools', 'woodworking', 'packing_machines', 'motors',
  'metal', 'rebar', 'steel_pipes', 'sheet_metal', 'steel_sections', 'mesh', 'nonferrous',
  'office', 'paper', 'stationery', 'cartridges', 'archive', 'forms',
  'plumbing', 'pipes_fittings', 'valves', 'sanitary', 'heating', 'pumps', 'hvac', 'water_treatment',
  'printing', 'print', 'signage', 'merch', 'exhibition',
  'safety', 'workwear', 'safety_footwear', 'gloves', 'head_eye', 'fall_protection', 'safety_signs',
  'textile', 'fabrics', 'bedding', 'clothing', 'curtains',
  'tools', 'power_tools', 'hand_tools', 'measuring', 'tool_accessories', 'pneumatic', 'tool_storage',
  'warehouse', 'racks', 'handling', 'pallets', 'packaging', 'containers', 'labels',
  'svc_business', 'svc_translation', 'svc_facility', 'svc_office_cleaning', 'svc_post_renovation', 'svc_snow', 'svc_landscaping',
  'svc_it', 'svc_it_support', 'svc_software', 'svc_accounting_software', 'svc_logistics', 'svc_loading', 'svc_relocation',
  'svc_manufacturing', 'svc_metalwork', 'svc_custom_furniture', 'svc_sewing', 'svc_3d_print',
  'svc_marketing', 'svc_design', 'svc_printing', 'svc_photo_video', 'svc_events',
  'svc_rental', 'svc_rent_scaffolding', 'svc_rent_generators', 'svc_rent_tools', 'svc_rent_containers',
  'svc_repair', 'svc_machine_repair', 'svc_vehicle_service', 'svc_motor_rewind', 'svc_office_equipment', 'svc_appliance_repair');
-- Recompute for the rows no update touched.
UPDATE rfq_categories SET status = status;

-- ---------- restricted words ----------
-- prohibited: refused at once. review: ordinary words that may hide something; a person looks first.
CREATE TABLE restricted_terms (
  pattern text PRIMARY KEY,
  verdict text NOT NULL CHECK (verdict IN ('prohibited', 'review')),
  topic text NOT NULL
);
INSERT INTO restricted_terms (pattern, verdict, topic) VALUES
  ('боеприпас|огнестрел|взрывчат|тротил|пиротехн|оқ-дәрі|жарылғыш', 'prohibited', 'weapons'),
  ('наркот|психотроп|прекурсор|есірткі', 'prohibited', 'drugs'),
  ('пестицид|гербицид|инсектицид|агрохимикат|ядохимикат|аммиачн\S* селитр|радиоактив', 'prohibited', 'chemicals'),
  ('дизельн\S* топлив|дизтоплив|солярк|сжиженн\S* газ|газ\S* в баллон|бензин\s*(аи|а-)|дизель отын', 'prohibited', 'fuel'),
  ('алкогол|водк[аиу]|коньяк|сигарет|табачн|никотин|вейп|темекі|арақ', 'prohibited', 'alcohol_tobacco'),
  ('лекарств|медикамент|фармацевт|медицинск\S* издели|(^|\W)бад(\W|$)|дәрі-дәрмек', 'prohibited', 'medicine'),
  ('криптовалют|биткоин|казино|букмекер|лотере|микрокредит|займ\S* под|ломбард', 'prohibited', 'finance_gambling'),
  ('баз\S* (клиентов|телефонов|персональн\S* данных)|обналич|поддельн|контрафакт|взлом\S* (аккаунт|парол|почт)', 'prohibited', 'illegal'),
  ('оружи|патрон|(^|\W)нож(и|ей)?(\W|$)|кислот|реагент|химикат|удобрени|тыңайтқыш|топлив|бензин|солидол|керосин|пропан|ацетилен', 'review', 'possible'),
  ('охран\S* (услуг|объект|предприят)|детектив|юридическ|бухгалтерск|аудит|лицензи|страхов|кредит', 'review', 'services'),
  ('продукт\S* питани|корм\S* для|мяс[оа]|молок|напитк|азық-түлік', 'review', 'food'),
  ('паспорт\S* (гражд|удостов|данн)|удостоверени\S* личност|(^|\W)иин(\W|$)|(^|\W)жсн(\W|$)', 'review', 'personal_data');

-- Latin letters that look Cyrillic do not get past the list.
CREATE FUNCTION rfq_text_verdict(value text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce((SELECT CASE WHEN bool_or(verdict = 'prohibited') THEN 'prohibited' ELSE 'review' END FROM public.restricted_terms
    WHERE lower(value) ~ pattern OR translate(lower(value), 'aeopcxykmtbh', 'аеорсхукмтвн') ~ pattern HAVING count(*) > 0), 'ok');
$$;

CREATE FUNCTION guard_restricted_text() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  field text;
  value text;
  record_text jsonb := to_jsonb(NEW);
BEGIN
  IF NOT public.legal_strict() THEN RETURN NEW; END IF;
  FOREACH field IN ARRAY TG_ARGV LOOP
    value := record_text->>field;
    IF value IS NOT NULL AND public.rfq_text_verdict(value) = 'prohibited' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', DETAIL = 'restricted',
        MESSAGE = CASE TG_TABLE_NAME WHEN 'request_items' THEN 'items.' || (record_text->>'line_no') || '.' || field
          WHEN 'offer_items' THEN 'items.' || (record_text->>'line_no') || '.analogNote' ELSE field END;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_revisions_restricted BEFORE INSERT ON request_revisions FOR EACH ROW EXECUTE FUNCTION guard_restricted_text('title', 'description');
CREATE TRIGGER request_items_restricted BEFORE INSERT ON request_items FOR EACH ROW EXECUTE FUNCTION guard_restricted_text('name', 'brand', 'model', 'specs');
CREATE TRIGGER offer_versions_restricted BEFORE INSERT ON offer_versions FOR EACH ROW EXECUTE FUNCTION guard_restricted_text('comment');
CREATE TRIGGER offer_items_restricted BEFORE INSERT ON offer_items FOR EACH ROW EXECUTE FUNCTION guard_restricted_text('analog_note');

-- Where a request goes next: open only for a checked company, an allowed category and a text without doubts.
CREATE FUNCTION rfq_next_status(request public.purchase_requests, revision integer) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rfq_categories WHERE code = request.category_code AND active) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categoryCode', DETAIL = 'restricted';
  END IF;
  IF public.legal_strict() AND NOT EXISTS (SELECT 1 FROM public.user_channels WHERE channel = 'phone'
      AND user_id = nullif(current_setting('smpl.user_id', true), '')::uuid) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'PHONE_REQUIRED';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = request.buyer_company_id AND verification_status = 'approved') THEN
    RETURN 'pending_moderation';
  END IF;
  IF public.legal_strict() AND (
      (SELECT public.rfq_text_verdict(concat_ws(' ', r.title, r.description)) FROM public.request_revisions r WHERE r.request_id = request.id AND r.revision_no = revision) <> 'ok'
      OR EXISTS (SELECT 1 FROM public.request_items i WHERE i.request_id = request.id AND i.revision_no = revision
        AND public.rfq_text_verdict(concat_ws(' ', i.name, i.brand, i.model, i.specs)) <> 'ok')) THEN
    RETURN 'pending_moderation';
  END IF;
  RETURN 'open';
END;
$$;

CREATE OR REPLACE FUNCTION rfq_publish_request(request uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  current_request public.purchase_requests%ROWTYPE := public.rfq_lock_request(request);
  next_status text;
BEGIN
  IF current_request.status <> 'draft' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only a draft can be submitted';
  END IF;
  PERFORM public.rfq_check_dates(current_request.needed_by, current_request.offers_due_at);
  next_status := public.rfq_next_status(current_request, current_request.current_revision);
  UPDATE public.request_revisions SET submitted_at = statement_timestamp()
  WHERE request_id = request AND revision_no = current_request.current_revision;
  UPDATE public.purchase_requests
  SET status = next_status, moderation_reason = NULL, updated_at = statement_timestamp(),
      published_at = CASE WHEN next_status = 'open' THEN coalesce(published_at, statement_timestamp()) ELSE published_at END
  WHERE id = request;
  PERFORM public.rfq_request_event(request, actor, 'buyer', 'submitted', 'draft', next_status, current_request.current_revision, NULL);
  RETURN next_status;
END;
$$;

CREATE OR REPLACE FUNCTION rfq_revise_request(request uuid, form jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  current_request public.purchase_requests%ROWTYPE := public.rfq_lock_request(request);
  revision public.request_revisions%ROWTYPE;
  next_status text;
BEGIN
  IF current_request.status NOT IN ('open', 'pending_moderation') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only an open or waiting request can be revised';
  END IF;
  IF jsonb_typeof(form) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  IF form ? 'categoryCode' AND form->>'categoryCode' IS DISTINCT FROM current_request.category_code THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categoryCode';
  END IF;
  revision := public.rfq_write_revision(request, current_request.current_revision + 1, form, actor, true);
  PERFORM public.rfq_apply_revision(request, revision);
  next_status := public.rfq_next_status(current_request, revision.revision_no);
  UPDATE public.purchase_requests
  SET status = next_status,
      published_at = CASE WHEN next_status = 'open' THEN coalesce(published_at, statement_timestamp()) ELSE published_at END
  WHERE id = request;
  PERFORM public.rfq_request_event(request, actor, 'buyer', 'revised', current_request.status, next_status, revision.revision_no, NULL);
  RETURN next_status;
END;
$$;

-- The open feed under the strict rules: category, quantity, unit, city and dates. The interface names the category.
CREATE OR REPLACE FUNCTION rfq_public_projection(request purchase_requests, with_items boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', request.id, 'publicNo', request.public_no, 'categoryCode', request.category_code,
    'cityCode', request.city_code, 'neededBy', r.needed_by, 'offersDueAt', r.offers_due_at, 'publishedAt', request.published_at,
    'itemCount', (SELECT count(*) FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)
  ) || CASE WHEN public.legal_strict() THEN '{}'::jsonb ELSE jsonb_build_object('title', r.title, 'deliveryMode', r.delivery_mode,
    'vatRequired', r.vat_required, 'partialAllowed', r.partial_allowed) END
  || CASE WHEN with_items THEN jsonb_build_object('items', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', x.line_no,
             'qty', trim(trailing '.' FROM trim(trailing '0' FROM x.requested_qty::text)), 'unit', x.unit_code)
             || CASE WHEN public.legal_strict() THEN '{}'::jsonb ELSE jsonb_build_object('name', x.name, 'analogsAllowed', x.analogs_allowed) END
             ORDER BY x.line_no), '[]'::jsonb)
    FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)) ELSE '{}'::jsonb END
  FROM public.request_revisions r
  WHERE r.request_id = request.id AND r.revision_no = request.current_revision;
$$;

-- Searching the open feed must not confirm hidden words of a request.
ALTER FUNCTION rfq_public_feed(text, text, timestamptz, text) RENAME TO rfq_public_feed_all;
REVOKE ALL ON FUNCTION rfq_public_feed_all(text, text, timestamptz, text) FROM PUBLIC, smpl_app;
CREATE FUNCTION rfq_public_feed(category text, city text, before timestamptz, search text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.rfq_public_feed_all(category, city, before, CASE WHEN public.legal_strict() THEN NULL ELSE search END); $$;

-- ---------- access ----------
DO $$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['legal_releases', 'user_channels', 'channel_codes', 'contact_roles', 'disclosures', 'disclosure_events', 'legal_forms', 'restricted_terms'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', name);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, smpl_app', name);
    EXECUTE format('CREATE POLICY legal_owner ON public.%I TO CURRENT_USER USING (true) WITH CHECK (true)', name);
  END LOOP;
  FOR name IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
    'legal_strict', 'legal_status', 'legal_text_lang', 'legal_render', 'legal_full_name', 'retention_active', 'legal_alias', 'legal_offer_no', 'legal_signup',
    'channel_code_start', 'channel_code_check', 'legal_person_state', 'legal_require_publisher', 'legal_form_open', 'legal_form_use', 'legal_accept', 'legal_set_name',
    'contact_fields', 'contact_state', 'contact_offer', 'contact_confirm', 'contact_role_end', 'contact_leave', 'company_members_contact_end', 'guard_typed_contact',
    'guard_invitation_email', 'rfq_invite_link', 'disclosure_supplier_alias', 'disclosure_lines', 'disclosure_missing', 'rfq_notify_person', 'disclosure_refresh',
    'disclosure_end', 'disclosures_expire', 'disclosure_request', 'disclosure_answer', 'disclosure_side', 'disclosure_list', 'disclosure_view', 'disclosure_finish',
    'disclosure_inbox', 'offer_consent_reserve', 'offers_reserved_number', 'offer_consent_give', 'consent_proof', 'rfq_category_active', 'rfq_category_section_closed',
    'rfq_text_verdict', 'guard_restricted_text', 'rfq_next_status', 'rfq_public_feed') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || name || ' FROM PUBLIC';
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION legal_strict(), legal_status(), retention_active(), legal_signup(jsonb, text, text), channel_code_start(text, text, text, uuid, bytea),
  channel_code_check(text, text, uuid, bytea), legal_person_state(uuid), legal_require_publisher(uuid), legal_form_open(text, text, jsonb),
  legal_accept(uuid, text, uuid), legal_set_name(text), contact_state(), contact_offer(uuid), contact_confirm(text, uuid, uuid), contact_leave(uuid),
  rfq_invite_link(text, boolean, bytea), disclosure_request(uuid, uuid, jsonb, boolean, uuid, uuid), disclosure_answer(uuid, boolean, uuid, uuid),
  disclosure_list(uuid), disclosure_view(uuid), disclosure_finish(uuid, text, boolean), disclosure_inbox(), offer_consent_reserve(uuid),
  offer_consent_give(uuid, uuid, uuid), consent_proof(uuid), rfq_public_feed(text, text, timestamptz, text) TO smpl_app;
