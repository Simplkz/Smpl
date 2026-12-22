-- Rollback of 073_legal_contacts.sql (after 074): the functions, checks and indexes of 072, no legal releases, contact
-- persons, disclosures or phone codes. Written from the schema difference of the two migrations.
-- Consents and disclosures are the proof the operator keeps by law: export user_consents, disclosures, disclosure_events,
-- contact_roles and legal_releases first (the founder approves it), this script removes what 072 has no place for.
DROP TRIGGER rfq_categories_active ON rfq_categories;
DROP TRIGGER rfq_categories_section ON rfq_categories;
DROP TRIGGER request_revisions_restricted ON request_revisions;
DROP TRIGGER request_items_restricted ON request_items;
DROP TRIGGER offer_versions_restricted ON offer_versions;
DROP TRIGGER offer_items_restricted ON offer_items;
DROP TRIGGER company_rfq_contacts_strict ON company_rfq_contacts;
DROP TRIGGER offers_reserved_number ON offers;
DROP TRIGGER company_members_contact_end ON company_members;
DROP TRIGGER company_invitations_link_only ON company_invitations;
ALTER TABLE rfq_categories DROP CONSTRAINT rfq_categories_status_check;
ALTER TABLE users DROP CONSTRAINT users_full_name_check;
ALTER TABLE user_consents DROP CONSTRAINT user_consents_contact_role_id_fkey;
ALTER TABLE user_consents DROP CONSTRAINT user_consents_snapshot_sha256_check;
ALTER TABLE user_consents DROP CONSTRAINT user_consents_method_check;
ALTER TABLE user_consents DROP CONSTRAINT user_consents_recipient_company_id_fkey;
ALTER TABLE user_consents DROP CONSTRAINT user_consents_disclosure_id_fkey;
ALTER TABLE rfq_notifications DROP CONSTRAINT rfq_notifications_kind_check;
ALTER TABLE consent_editions DROP CONSTRAINT consent_editions_kind_check;
DROP INDEX public.user_consents_disclosure;
DROP INDEX public.user_consents_active;
DROP FUNCTION public.channel_code_check(text,text,uuid,bytea) CASCADE;
DROP FUNCTION public.channel_code_start(text,text,text,uuid,bytea) CASCADE;
DROP FUNCTION public.company_members_contact_end() CASCADE;
DROP FUNCTION public.consent_proof(uuid) CASCADE;
DROP FUNCTION public.contact_confirm(text,uuid,uuid) CASCADE;
DROP FUNCTION public.contact_fields(uuid,text) CASCADE;
DROP FUNCTION public.contact_leave(uuid) CASCADE;
DROP FUNCTION public.contact_offer(uuid) CASCADE;
DROP FUNCTION public.contact_role_end(uuid,text,text) CASCADE;
DROP FUNCTION public.contact_state() CASCADE;
DROP FUNCTION public.disclosure_answer(uuid,boolean,uuid,uuid) CASCADE;
DROP FUNCTION public.disclosure_end(uuid,text,text,uuid) CASCADE;
DROP FUNCTION public.disclosure_finish(uuid,text,boolean) CASCADE;
DROP FUNCTION public.disclosure_inbox() CASCADE;
DROP FUNCTION public.disclosure_lines(public.offers,jsonb) CASCADE;
DROP FUNCTION public.disclosure_list(uuid) CASCADE;
DROP FUNCTION public.disclosure_missing(uuid) CASCADE;
DROP FUNCTION public.disclosure_refresh(uuid) CASCADE;
DROP FUNCTION public.disclosure_request(uuid,uuid,jsonb,boolean,uuid,uuid) CASCADE;
DROP FUNCTION public.disclosure_side(public.disclosures) CASCADE;
DROP FUNCTION public.disclosure_supplier_alias(uuid,uuid) CASCADE;
DROP FUNCTION public.disclosure_view(uuid) CASCADE;
DROP FUNCTION public.disclosures_expire(uuid) CASCADE;
DROP FUNCTION public.guard_invitation_email() CASCADE;
DROP FUNCTION public.guard_restricted_text() CASCADE;
DROP FUNCTION public.guard_typed_contact() CASCADE;
DROP FUNCTION public.legal_accept(uuid,text,uuid) CASCADE;
DROP FUNCTION public.legal_alias(uuid,uuid) CASCADE;
DROP FUNCTION public.legal_form_open(text,text,jsonb) CASCADE;
DROP FUNCTION public.legal_form_use(uuid,text,jsonb,uuid,uuid,uuid) CASCADE;
DROP FUNCTION public.legal_full_name(text) CASCADE;
DROP FUNCTION public.legal_offer_no(uuid) CASCADE;
DROP FUNCTION public.legal_person_state(uuid) CASCADE;
DROP FUNCTION public.legal_render(text,jsonb) CASCADE;
DROP FUNCTION public.legal_require_publisher(uuid) CASCADE;
DROP FUNCTION public.legal_set_name(text) CASCADE;
DROP FUNCTION public.legal_signup(jsonb,text,text) CASCADE;
DROP FUNCTION public.legal_status() CASCADE;
DROP FUNCTION public.legal_strict() CASCADE;
DROP FUNCTION public.legal_text_lang(text,text,text) CASCADE;
DROP FUNCTION public.offer_consent_give(uuid,uuid,uuid) CASCADE;
DROP FUNCTION public.offer_consent_reserve(uuid) CASCADE;
DROP FUNCTION public.offers_reserved_number() CASCADE;
DROP FUNCTION public.retention_active() CASCADE;
DROP FUNCTION public.rfq_category_active() CASCADE;
DROP FUNCTION public.rfq_category_section_closed() CASCADE;
DROP FUNCTION public.rfq_invite_link(text,boolean,bytea) CASCADE;
DROP FUNCTION public.rfq_next_status(public.purchase_requests,integer) CASCADE;
DROP FUNCTION public.rfq_notify_person(uuid,uuid,text,uuid,text) CASCADE;
DROP FUNCTION public.rfq_public_feed_all(text,text,timestamp with time zone,text) CASCADE;
DROP FUNCTION public.rfq_text_verdict(text) CASCADE;
ALTER TABLE rfq_categories DROP COLUMN status, DROP COLUMN reviewed_at, DROP COLUMN review_note;
ALTER TABLE sessions DROP COLUMN second_factor_at;
ALTER TABLE users DROP COLUMN full_name, DROP COLUMN restricted_at;
ALTER TABLE company_invitations DROP COLUMN as_contact;
ALTER TABLE email_verifications DROP COLUMN full_name;
ALTER TABLE user_consents DROP COLUMN subject_name, DROP COLUMN snapshot, DROP COLUMN snapshot_sha256, DROP COLUMN policy_version, DROP COLUMN offered_at, DROP COLUMN method, DROP COLUMN session_id, DROP COLUMN recipient_company_id, DROP COLUMN disclosure_id, DROP COLUMN contact_role_id, DROP COLUMN field_version, DROP COLUMN lines, DROP COLUMN expires_at, DROP COLUMN withdraw_reason;
DROP TABLE legal_releases, user_channels, channel_codes, contact_roles, disclosures, disclosure_events, legal_forms, restricted_terms;
-- Rows that 072 has no place for.
ALTER TABLE user_consents DISABLE TRIGGER user_consents_final;
ALTER TABLE consent_editions DISABLE TRIGGER USER;
ALTER TABLE consent_texts DISABLE TRIGGER USER;
DELETE FROM user_consents WHERE kind NOT IN ('rules', 'privacy', 'signup', 'buyer_contact', 'supplier_contact')
  OR (kind IN ('buyer_contact', 'supplier_contact')) <> (company_id IS NOT NULL AND request_id IS NOT NULL)
  OR (company_id IS NULL) <> (request_id IS NULL) OR (kind = 'buyer_contact') <> (offer_id IS NOT NULL)
  OR (request_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM purchase_requests r WHERE r.id = request_id))
  OR (offer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.id = offer_id));
DELETE FROM user_consents a USING user_consents b WHERE a.withdrawn_at IS NULL AND b.withdrawn_at IS NULL AND a.id <> b.id
  AND (a.user_id, a.kind, a.version) = (b.user_id, b.kind, b.version) AND a.company_id IS NOT DISTINCT FROM b.company_id
  AND a.request_id IS NOT DISTINCT FROM b.request_id AND a.offer_id IS NOT DISTINCT FROM b.offer_id AND (a.given_at, a.id) < (b.given_at, b.id);
DELETE FROM consent_texts WHERE kind NOT IN ('rules', 'privacy', 'signup', 'buyer_contact', 'supplier_contact');
DELETE FROM consent_editions WHERE kind NOT IN ('rules', 'privacy', 'signup', 'buyer_contact', 'supplier_contact');
ALTER TABLE user_consents ENABLE TRIGGER user_consents_final;
ALTER TABLE consent_editions ENABLE TRIGGER USER;
ALTER TABLE consent_texts ENABLE TRIGGER USER;
DELETE FROM company_invitations WHERE email IS NULL;
DELETE FROM rfq_notifications WHERE kind NOT IN ('request_matched', 'request_invited', 'offer_received', 'supplier_selected',
  'lines_allocated', 'request_rejected', 'report_resolved', 'request_revised');
UPDATE rfq_categories SET active = true;
ALTER TABLE company_invitations ALTER COLUMN email SET NOT NULL;
ALTER TABLE user_consents ADD CONSTRAINT user_consents_check2 CHECK (((kind = ANY (ARRAY['buyer_contact'::text, 'supplier_contact'::text])) = ((company_id IS NOT NULL) AND (request_id IS NOT NULL))));
ALTER TABLE user_consents ADD CONSTRAINT user_consents_check3 CHECK (((company_id IS NULL) = (request_id IS NULL)));
ALTER TABLE user_consents ADD CONSTRAINT user_consents_check4 CHECK (((kind = 'buyer_contact'::text) = (offer_id IS NOT NULL)));
ALTER TABLE user_consents ADD CONSTRAINT user_consents_request_id_fkey FOREIGN KEY (request_id) REFERENCES public.purchase_requests(id);
ALTER TABLE user_consents ADD CONSTRAINT user_consents_offer_id_fkey FOREIGN KEY (offer_id) REFERENCES public.offers(id);
ALTER TABLE rfq_notifications ADD CONSTRAINT rfq_notifications_kind_check CHECK ((kind = ANY (ARRAY['request_matched'::text, 'request_invited'::text, 'offer_received'::text, 'supplier_selected'::text, 'lines_allocated'::text, 'request_rejected'::text, 'report_resolved'::text, 'request_revised'::text])));
ALTER TABLE consent_editions ADD CONSTRAINT consent_editions_kind_check CHECK ((kind = ANY (ARRAY['rules'::text, 'privacy'::text, 'signup'::text, 'buyer_contact'::text, 'supplier_contact'::text])));
CREATE UNIQUE INDEX user_consents_active ON public.user_consents USING btree (user_id, kind, version, company_id, request_id, offer_id) NULLS NOT DISTINCT WHERE (withdrawn_at IS NULL);
CREATE OR REPLACE FUNCTION public.consent_give(consent_kind text, consent_version text, text_lang text, request uuid, offer uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  current_version text;
BEGIN
  SELECT e.version INTO current_version FROM public.consent_editions e WHERE e.kind = consent_kind AND e.retired_at IS NULL;
  IF current_version IS NULL THEN
    RETURN;
  END IF;
  IF me IS NULL OR text_lang IS NULL OR text_lang NOT IN ('ru', 'kk', 'en') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consentLang';
  END IF;
  IF consent_version IS DISTINCT FROM current_version THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consentVersion',
      DETAIL = CASE WHEN consent_version IS NULL THEN 'missing' ELSE 'outdated' END;
  END IF;
  IF consent_kind = 'buyer_contact' THEN
    PERFORM public.rfq_require(company, 'buy');
    IF NOT EXISTS (SELECT 1 FROM public.purchase_requests p JOIN public.offers o ON o.request_id = p.id
                   WHERE p.id = request AND p.buyer_company_id = company AND o.id = offer) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
    END IF;
  ELSIF consent_kind = 'supplier_contact' THEN
    PERFORM public.rfq_require(company, 'sell');
    IF offer IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.id = request) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
    END IF;
  ELSE
    company := NULL;
    request := NULL;
    offer := NULL;
  END IF;
  INSERT INTO public.user_consents (user_id, kind, version, lang, company_id, request_id, offer_id)
  VALUES (me, consent_kind, current_version, text_lang, company, request, offer)
  ON CONFLICT DO NOTHING;
END;
$function$;
CREATE OR REPLACE FUNCTION public.consent_signup_check(given jsonb, text_lang text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  edition record;
  result jsonb := '[]'::jsonb;
BEGIN
  FOR edition IN SELECT kind, version FROM public.consent_editions
                 WHERE retired_at IS NULL AND kind IN ('rules', 'privacy', 'signup') ORDER BY kind LOOP
    IF given IS NULL OR jsonb_typeof(given) <> 'object' OR jsonb_typeof(given->edition.kind) IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consents', DETAIL = 'missing';
    END IF;
    IF given->>edition.kind <> edition.version THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consents', DETAIL = 'outdated';
    END IF;
    result := result || jsonb_build_object('kind', edition.kind, 'version', edition.version, 'lang', text_lang, 'at', statement_timestamp());
  END LOOP;
  RETURN CASE WHEN jsonb_array_length(result) > 0 THEN result END;
END;
$function$;
CREATE OR REPLACE FUNCTION public.consent_current(text_lang text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', e.kind, 'version', e.version, 'lang', t.lang, 'title', t.title,
      'label', t.label, 'registeredAt', e.registered_at)
    ORDER BY array_position(ARRAY['rules', 'privacy', 'signup', 'buyer_contact', 'supplier_contact'], e.kind)), '[]'::jsonb)
  FROM public.consent_editions e JOIN public.consent_texts t ON t.kind = e.kind AND t.version = e.version AND t.lang = text_lang
  WHERE e.retired_at IS NULL;
$function$;
CREATE OR REPLACE FUNCTION public.consent_list(text_lang text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
  WITH me AS (SELECT nullif(current_setting('smpl.user_id', true), '')::uuid AS id),
  mine AS (
    SELECT c.*, c.user_id = me.id AS own FROM public.user_consents c CROSS JOIN me
    LEFT JOIN public.company_members m ON m.company_id = c.company_id AND m.user_id = me.id
    WHERE CASE WHEN c.company_id IS NULL THEN c.user_id = me.id ELSE m.role = 'owner' OR (m.role IS NOT NULL AND c.user_id = me.id) END
    ORDER BY c.given_at DESC, c.id LIMIT 200)
  SELECT jsonb_build_object(
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'version', m.version, 'title', t.title,
        'givenAt', m.given_at, 'withdrawnAt', m.withdrawn_at, 'own', m.own,
        'company', CASE WHEN m.company_id IS NOT NULL THEN public.rfq_company_card(m.company_id)->>'legalName' END,
        'requestNo', p.public_no, 'requestTitle', p.title,
        'canWithdraw', m.withdrawn_at IS NULL AND m.kind IN ('signup', 'buyer_contact', 'supplier_contact'))
        ORDER BY m.given_at DESC, m.id), '[]'::jsonb)
      FROM mine m JOIN public.consent_texts t ON t.kind = m.kind AND t.version = m.version AND t.lang = text_lang
      LEFT JOIN public.purchase_requests p ON p.id = m.request_id),
    -- Current documents and the sign-up consent this person has not accepted yet: shown, never forced.
    'pending', (SELECT coalesce(jsonb_agg(x ORDER BY o), '[]'::jsonb)
      FROM jsonb_array_elements(public.consent_current(text_lang)) WITH ORDINALITY AS a(x, o)
      WHERE x->>'kind' IN ('rules', 'privacy', 'signup') AND NOT EXISTS (
        SELECT 1 FROM public.user_consents c, me WHERE c.user_id = me.id AND c.kind = x->>'kind'
          AND c.version = x->>'version' AND c.withdrawn_at IS NULL)));
$function$;
CREATE OR REPLACE FUNCTION public.consent_text(text_kind text, text_version text, text_lang text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('kind', e.kind, 'version', e.version, 'lang', t.lang, 'title', t.title, 'body', t.body,
    'registeredAt', e.registered_at, 'current', e.retired_at IS NULL)
  FROM public.consent_editions e JOIN public.consent_texts t ON t.kind = e.kind AND t.version = e.version AND t.lang = text_lang
  WHERE e.kind = text_kind AND CASE WHEN text_version IS NULL THEN e.retired_at IS NULL ELSE e.version = text_version END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_consent_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  open_fields text[] := CASE TG_TABLE_NAME WHEN 'consent_editions' THEN ARRAY['retired_at']
    WHEN 'user_consents' THEN ARRAY['withdrawn_at', 'withdrawn_by'] ELSE '{}'::text[] END;
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - open_fields) <> (to_jsonb(OLD) - open_fields)
     OR to_jsonb(OLD)->>open_fields[1] IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Consent records cannot be changed';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_contact_consent()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  wanted text := CASE TG_TABLE_NAME WHEN 'offer_versions' THEN 'supplier_contact' ELSE 'buyer_contact' END;
  answered public.offers%ROWTYPE;
  side uuid;
  current_version text;
BEGIN
  SELECT * INTO answered FROM public.offers WHERE id = NEW.offer_id;
  IF TG_TABLE_NAME <> 'offer_versions' AND public.rfq_contact_withheld(answered.supplier_company_id, answered.request_id, NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The supplier no longer shares its contact';
  END IF;
  SELECT e.version INTO current_version FROM public.consent_editions e WHERE e.kind = wanted AND e.retired_at IS NULL;
  IF current_version IS NULL THEN
    RETURN NEW;
  END IF;
  side := CASE wanted WHEN 'supplier_contact' THEN answered.supplier_company_id
    ELSE (SELECT p.buyer_company_id FROM public.purchase_requests p WHERE p.id = answered.request_id) END;
  IF NOT EXISTS (SELECT 1 FROM public.user_consents c
                 WHERE c.company_id = side AND c.request_id = answered.request_id AND c.kind = wanted AND c.version = current_version
                   AND c.withdrawn_at IS NULL AND (c.offer_id IS NULL OR c.offer_id = NEW.offer_id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consentVersion', DETAIL = 'missing';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_offer_contact()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.company_rfq_contacts WHERE company_id = NEW.supplier_company_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'contact', DETAIL = 'contact_missing';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.record_signup_consents()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO public.user_consents (user_id, kind, version, lang, given_at)
  SELECT NEW.id, c->>'kind', c->>'version', c->>'lang', (c->>'at')::timestamptz
  FROM public.email_verifications v CROSS JOIN LATERAL jsonb_array_elements(v.consents) AS c
  WHERE v.email = NEW.email AND v.consumed_at = now() AND v.consents IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_accept_invitation(token bytea)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  invitation_row public.company_invitations;
BEGIN
  SELECT i.* INTO invitation_row FROM public.company_invitations i JOIN public.users u ON u.email = i.email AND u.id = me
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
  RETURN invitation_row.company_id;
END;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_contact_withheld(company uuid, request uuid, offer uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT coalesce(bool_and(c.withdrawn_at IS NOT NULL), false) FROM public.user_consents c
  WHERE c.company_id = company AND c.request_id = request AND (c.offer_id IS NULL OR c.offer_id = offer);
$function$;
CREATE OR REPLACE FUNCTION public.rfq_invitation_preview(token bytea)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  invitation_row public.company_invitations;
BEGIN
  SELECT i.* INTO invitation_row FROM public.company_invitations i JOIN public.users u ON u.email = i.email AND u.id = me
  WHERE i.token_hash = token AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now();
  IF invitation_row.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found';
  END IF;
  RETURN (SELECT jsonb_build_object('companyName', coalesce(c.commercial_name, c.legal_name), 'role', invitation_row.role,
      'expiresAt', invitation_row.expires_at) FROM public.companies c WHERE c.id = invitation_row.company_id);
END;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_notify_company(company uuid, notice_kind text, request uuid, event text)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  INSERT INTO public.rfq_notifications (recipient_id, company_id, kind, request_id, event_key)
  SELECT m.user_id, company, notice_kind, request, event || ':' || m.user_id
  FROM public.company_members m
  WHERE m.company_id = company
    AND (m.role = 'viewer' OR CASE
      WHEN notice_kind IN ('offer_received', 'request_rejected') THEN public.rfq_role_allows(m.role, 'buy')
      WHEN notice_kind IN ('request_matched', 'request_invited', 'request_revised', 'supplier_selected', 'lines_allocated')
        THEN public.rfq_role_allows(m.role, 'sell')
      ELSE true END)
  ON CONFLICT (event_key) DO NOTHING;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_public_feed(category text, city text, before timestamp with time zone, search text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(public.rfq_public_projection(p, false) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
  FROM (
    SELECT * FROM public.purchase_requests p
    WHERE p.status = 'open' AND p.visibility = 'feed'
      AND (category IS NULL OR p.category_code = category
           OR p.category_code IN (SELECT code FROM public.rfq_categories WHERE parent_code = category))
      AND (city IS NULL OR p.city_code = city)
      AND (before IS NULL OR p.published_at < before)
      AND (search IS NULL OR NOT EXISTS (
        SELECT 1 FROM unnest(regexp_split_to_array(lower(btrim(search)), '\s+')) AS w(word)
        WHERE w.word <> ''
          AND NOT EXISTS (SELECT 1 FROM public.request_revisions r
                          WHERE r.request_id = p.id AND r.revision_no = p.current_revision AND strpos(lower(r.title), w.word) > 0)
          AND NOT EXISTS (SELECT 1 FROM public.request_items i
                          WHERE i.request_id = p.id AND i.revision_no = p.current_revision AND strpos(lower(i.name), w.word) > 0)))
      AND public.rfq_public_visible(p)
    ORDER BY p.published_at DESC, p.id
    LIMIT 100
  ) AS p;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_public_projection(request public.purchase_requests, with_items boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'id', request.id, 'publicNo', request.public_no, 'title', r.title, 'categoryCode', request.category_code,
    'cityCode', request.city_code, 'neededBy', r.needed_by, 'offersDueAt', r.offers_due_at,
    'publishedAt', request.published_at, 'deliveryMode', r.delivery_mode, 'vatRequired', r.vat_required,
    'partialAllowed', r.partial_allowed,
    'itemCount', (SELECT count(*) FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)
  ) || CASE WHEN with_items THEN jsonb_build_object('items', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', x.line_no, 'name', x.name,
             'qty', trim(trailing '.' FROM trim(trailing '0' FROM x.requested_qty::text)), 'unit', x.unit_code,
             'analogsAllowed', x.analogs_allowed) ORDER BY x.line_no), '[]'::jsonb)
    FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)) ELSE '{}'::jsonb END
  FROM public.request_revisions r
  WHERE r.request_id = request.id AND r.revision_no = request.current_revision;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_publish_request(request uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  current_request public.purchase_requests%ROWTYPE := public.rfq_lock_request(request);
  next_status text;
BEGIN
  IF current_request.status <> 'draft' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only a draft can be submitted';
  END IF;
  PERFORM public.rfq_check_dates(current_request.needed_by, current_request.offers_due_at);
  next_status := CASE WHEN EXISTS (SELECT 1 FROM public.companies WHERE id = current_request.buyer_company_id
                                   AND verification_status = 'approved') THEN 'open' ELSE 'pending_moderation' END;
  UPDATE public.request_revisions SET submitted_at = statement_timestamp()
  WHERE request_id = request AND revision_no = current_request.current_revision;
  UPDATE public.purchase_requests
  SET status = next_status, moderation_reason = NULL, updated_at = statement_timestamp(),
      published_at = CASE WHEN next_status = 'open' THEN coalesce(published_at, statement_timestamp()) ELSE published_at END
  WHERE id = request;
  PERFORM public.rfq_request_event(request, actor, 'buyer', 'submitted', 'draft', next_status, current_request.current_revision, NULL);
  RETURN next_status;
END;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_review_counterparties(request uuid, company uuid)
 RETURNS TABLE(subject uuid, side text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  WITH r AS (SELECT buyer_company_id FROM public.purchase_requests WHERE id = request),
  chosen AS (
    SELECT s.supplier_company_id AS supplier FROM public.request_selections s WHERE s.request_id = request
    UNION
    SELECT a.supplier_company_id FROM public.request_allocations a WHERE a.request_id = request AND a.cancelled_at IS NULL)
  SELECT chosen.supplier, 'buyer' FROM chosen, r WHERE r.buyer_company_id = company
  UNION
  SELECT r.buyer_company_id, 'supplier' FROM r WHERE company IN (SELECT supplier FROM chosen);
$function$;
CREATE OR REPLACE FUNCTION public.rfq_revise_request(request uuid, form jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
  next_status := CASE WHEN EXISTS (SELECT 1 FROM public.companies WHERE id = current_request.buyer_company_id
                                   AND verification_status = 'approved') THEN 'open' ELSE 'pending_moderation' END;
  UPDATE public.purchase_requests
  SET status = next_status,
      published_at = CASE WHEN next_status = 'open' THEN coalesce(published_at, statement_timestamp()) ELSE published_at END
  WHERE id = request;
  PERFORM public.rfq_request_event(request, actor, 'buyer', 'revised', current_request.status, next_status, revision.revision_no, NULL);
  RETURN next_status;
END;
$function$;
REVOKE ALL ON FUNCTION public.consent_give(text,text,text,uuid,uuid) FROM PUBLIC, smpl_app; GRANT EXECUTE ON FUNCTION public.consent_give(text,text,text,uuid,uuid) TO smpl_app;
REVOKE ALL ON FUNCTION public.consent_signup_check(jsonb,text) FROM PUBLIC, smpl_app; GRANT EXECUTE ON FUNCTION public.consent_signup_check(jsonb,text) TO smpl_app;
