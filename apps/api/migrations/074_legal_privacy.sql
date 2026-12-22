-- TAP-051, Offerme_KZ_Legal_Compliance_v1.0, second part: privacy requests with deadlines in working days, legal holds,
-- retention, tombstones for restored backups, incidents, closed questions, reports, review versions, replies and appeals.
-- docs/legal/RETENTION_MAP.md maps every table to a row of the retention register (section 9 of the specification).

-- ---------- working days ----------
-- Fixed public holidays only. Moved days off and Kurban Ait are left out on purpose: without them a deadline comes
-- earlier, never later. Extended once a year (docs/legal/PROD_HOLD.md).
CREATE TABLE kz_holidays (day date PRIMARY KEY);
INSERT INTO kz_holidays (day)
SELECT make_date(y, split_part(d, '-', 1)::integer, split_part(d, '-', 2)::integer) FROM generate_series(2026, 2030) y,
  unnest(ARRAY['1-1', '1-2', '1-7', '3-8', '3-21', '3-22', '3-23', '5-1', '5-7', '5-9', '7-6', '8-30', '10-25', '12-16']) d;

-- The end of the n-th working day after the day of the event, in Kazakhstan time (UTC+5 for the whole country).
CREATE FUNCTION work_days_after(moment timestamptz, days integer) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT ((day + 1)::timestamp - interval '5 hours') AT TIME ZONE 'UTC' FROM (
    SELECT d::date AS day FROM generate_series((moment AT TIME ZONE 'UTC' + interval '5 hours')::date + 1,
      (moment AT TIME ZONE 'UTC' + interval '5 hours')::date + 60, interval '1 day') d
    WHERE extract(isodow FROM d) < 6 AND NOT EXISTS (SELECT 1 FROM public.kz_holidays h WHERE h.day = d::date)
    ORDER BY d OFFSET days - 1 LIMIT 1) x;
$$;

-- ---------- texts written by people ----------
-- No contacts, no 12-digit numbers (IIN, BIN), no messenger names with a handle, nothing prohibited.
CREATE FUNCTION legal_clean_text(value text, field text, shortest integer, longest integer) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  clean text := btrim(coalesce(value, ''));
BEGIN
  IF char_length(clean) NOT BETWEEN shortest AND longest THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field;
  END IF;
  IF public.pilot_text_has_contacts(clean) OR clean ~* '(t\.me|wa\.me|instagram\.com|(^|\W)@[a-z0-9_]{4,})' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field, DETAIL = 'contacts';
  END IF;
  IF public.rfq_text_verdict(clean) = 'prohibited' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field, DETAIL = 'restricted';
  END IF;
  RETURN clean;
END;
$$;

-- ---------- the person responsible for personal data ----------
ALTER TABLE platform_moderators ADD COLUMN privacy_officer boolean NOT NULL DEFAULT false;
CREATE FUNCTION privacy_require_officer() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_moderators WHERE user_id = moderator AND privacy_officer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM144', MESSAGE = 'Privacy officer access required';
  END IF;
  RETURN moderator;
END;
$$;

ALTER TABLE moderator_audit DROP CONSTRAINT moderator_audit_action_check;
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK (
  (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'auditor_grant', 'auditor_revoke', 'mfa_invite',
    'officer_grant', 'officer_revoke', 'legal_publish', 'legal_retire', 'retention_run', 'hold_set', 'hold_release', 'tombstones_replay',
    'incident_open', 'incident_update'))
  OR (actor_user_id IS NOT NULL AND action IN ('mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed', 'mfa_recovery_started',
    'mfa_recovery_completed', 'mfa_verify', 'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment',
    'review_queue', 'review_decision', 'question_queue', 'question_decision', 'claim_queue', 'claim_decision', 'request_queue', 'request_approve',
    'request_reject', 'request_open_list', 'request_candidates', 'request_invite', 'report_queue', 'report_decision', 'company_block',
    'company_unblock', 'offer_view', 'metrics_view', 'risk_queue', 'risk_decision', 'appeal_queue', 'appeal_decision',
    'privacy_queue', 'privacy_decision', 'incident_queue')));

-- ---------- privacy requests ----------
CREATE SEQUENCE privacy_request_numbers;
CREATE TABLE privacy_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  no text NOT NULL UNIQUE DEFAULT 'PD-' || lpad(nextval('privacy_request_numbers')::text, 6, '0'),
  kind text NOT NULL CHECK (kind IN ('access', 'correction', 'violation', 'withdrawal', 'deletion', 'objection', 'other')),
  user_id uuid REFERENCES users (id),
  -- How to answer a person without an account; cleared with the retention of the request.
  contact text CHECK (char_length(contact) BETWEEN 5 AND 254),
  message text NOT NULL CHECK (char_length(message) <= 2000),
  identity text NOT NULL CHECK (identity IN ('session', 'unverified', 'verified')),
  received_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'refused')),
  assignee uuid REFERENCES users (id),
  answer text CHECK (char_length(answer) BETWEEN 10 AND 4000),
  -- A refusal always names the law, never "our rules".
  legal_basis text CHECK (char_length(legal_basis) BETWEEN 5 AND 500),
  decided_at timestamptz,
  CHECK (user_id IS NOT NULL OR contact IS NOT NULL),
  CHECK ((status = 'open') = (decided_at IS NULL) AND (status = 'open') = (answer IS NULL)),
  CHECK (status <> 'refused' OR legal_basis IS NOT NULL)
);
CREATE INDEX privacy_requests_queue ON privacy_requests (status, due_at);
CREATE INDEX privacy_requests_user ON privacy_requests (user_id) WHERE user_id IS NOT NULL;

CREATE FUNCTION privacy_due(kind text, moment timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT public.work_days_after(moment, CASE kind WHEN 'correction' THEN 1 WHEN 'violation' THEN 1 WHEN 'withdrawal' THEN 15 WHEN 'deletion' THEN 15 ELSE 3 END); $$;

-- From the cabinet or without an account. Nothing is said about whether an address is known.
CREATE FUNCTION privacy_file(request_kind text, text_value text, reply_to text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  clean text := btrim(coalesce(text_value, ''));
  address text := nullif(btrim(coalesce(reply_to, '')), '');
  made public.privacy_requests%ROWTYPE;
BEGIN
  IF request_kind IS NULL OR request_kind NOT IN ('access', 'correction', 'violation', 'withdrawal', 'deletion', 'objection', 'other') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind';
  END IF;
  IF char_length(clean) NOT BETWEEN 10 AND 2000 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'message'; END IF;
  -- An IIN has no place in a form, even when a person offers it.
  IF clean ~ '(^|\D)\d{12}(\D|$)' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'message', DETAIL = 'iin'; END IF;
  IF me IS NULL AND (address IS NULL OR address !~ '^([^@\s]+@[^@\s]+\.[^@\s]+|\+?[\d\s()-]{10,20})$' OR address ~ '^\d{12}$') OR char_length(address) > 254 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'contact';
  END IF;
  IF me IS NOT NULL AND (SELECT count(*) FROM public.privacy_requests WHERE user_id = me AND received_at > now() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = 'requests';
  END IF;
  INSERT INTO public.privacy_requests (kind, user_id, contact, message, identity, due_at)
  VALUES (request_kind, me, address, clean, CASE WHEN me IS NULL THEN 'unverified' ELSE 'session' END, public.privacy_due(request_kind, now()))
  RETURNING * INTO made;
  RETURN jsonb_build_object('no', made.no, 'receivedAt', made.received_at, 'dueAt', made.due_at);
END;
$$;

CREATE FUNCTION privacy_mine() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  WITH me AS (SELECT * FROM public.users WHERE id = nullif(current_setting('smpl.user_id', true), '')::uuid)
  SELECT jsonb_build_object(
    'data', (SELECT jsonb_build_object('fullName', me.full_name, 'email', me.email, 'createdAt', me.created_at, 'restrictedAt', me.restricted_at,
        'phone', (SELECT jsonb_build_object('value', value, 'verifiedAt', verified_at) FROM public.user_channels WHERE user_id = me.id AND channel = 'phone'),
        'workEmail', (SELECT jsonb_build_object('value', value, 'verifiedAt', verified_at) FROM public.user_channels WHERE user_id = me.id AND channel = 'email'),
        'companies', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', c.legal_name, 'role', m.role, 'since', m.created_at,
            'contact', EXISTS (SELECT 1 FROM public.contact_roles r WHERE r.company_id = c.id AND r.user_id = me.id AND r.status = 'CONFIRMED')) ORDER BY m.created_at), '[]'::jsonb)
          FROM public.company_members m JOIN public.companies c ON c.id = m.company_id WHERE m.user_id = me.id),
        'sessions', (SELECT count(*) FROM public.sessions s WHERE s.user_id = me.id AND s.expires_at > now()),
        'passkeys', (SELECT count(*) FROM public.passkey_credentials k WHERE k.user_id = me.id)) FROM me),
    'disclosures', (SELECT coalesce(jsonb_agg(x ORDER BY x->>'at' DESC), '[]'::jsonb) FROM (
      SELECT DISTINCT jsonb_build_object('at', e.occurred_at, 'action', e.action, 'requestNo', p.public_no, 'lines', d.lines,
        'recipient', public.legal_alias(c.recipient_company_id, d.request_id)) AS x
      FROM me JOIN public.user_consents c ON c.user_id = me.id AND c.kind IN ('supplier_contact', 'buyer_contact', 'contact_deal')
      JOIN public.disclosures d ON d.id = c.disclosure_id OR c.disclosure_id IS NULL AND d.offer_id = c.offer_id
      JOIN public.disclosure_events e ON e.disclosure_id = d.id AND (e.action IN ('OPENED', 'REVOKED', 'EXPIRED') OR e.viewer_company_id = c.recipient_company_id)
      LEFT JOIN public.purchase_requests p ON p.id = d.request_id
      LIMIT 200) y),
    'requests', (SELECT coalesce(jsonb_agg(jsonb_build_object('no', r.no, 'kind', r.kind, 'message', r.message, 'receivedAt', r.received_at, 'dueAt', r.due_at,
        'status', r.status, 'answer', r.answer, 'legalBasis', r.legal_basis, 'decidedAt', r.decided_at) ORDER BY r.received_at DESC), '[]'::jsonb)
      FROM public.privacy_requests r, me WHERE r.user_id = me.id));
$$;

CREATE FUNCTION privacy_queue(state text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.privacy_require_officer();
  RETURN jsonb_build_object(
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'no', r.no, 'kind', r.kind, 'message', r.message, 'identity', r.identity,
        'contact', coalesce(r.contact, u.email), 'hasAccount', r.user_id IS NOT NULL, 'restricted', u.restricted_at IS NOT NULL, 'receivedAt', r.received_at,
        'dueAt', r.due_at, 'overdue', r.status = 'open' AND r.due_at < now(), 'soon', r.status = 'open' AND r.due_at < now() + interval '1 day',
        'status', r.status, 'answer', r.answer, 'legalBasis', r.legal_basis, 'decidedAt', r.decided_at) ORDER BY r.due_at), '[]'::jsonb)
      FROM (SELECT * FROM public.privacy_requests WHERE (status = 'open') = (coalesce(state, 'open') = 'open') ORDER BY due_at LIMIT 200) r
      LEFT JOIN public.users u ON u.id = r.user_id),
    'incidents', (SELECT coalesce(jsonb_agg(jsonb_build_object('no', i.no, 'summary', i.summary, 'severity', i.severity, 'detectedAt', i.detected_at,
        'dueAt', i.due_at, 'overdue', i.authority_notified_at IS NULL AND i.due_at < now(), 'authorityNotifiedAt', i.authority_notified_at,
        'subjectsNotifiedAt', i.subjects_notified_at, 'closedAt', i.closed_at) ORDER BY i.detected_at DESC), '[]'::jsonb)
      FROM public.security_incidents i WHERE i.closed_at IS NULL),
    'holds', (SELECT coalesce(jsonb_agg(jsonb_build_object('no', h.no, 'basis', h.basis, 'endsAt', h.ends_at, 'checkAt', h.check_at,
        'overdue', h.check_at < now()) ORDER BY h.check_at), '[]'::jsonb) FROM public.legal_holds h WHERE h.released_at IS NULL));
END;
$$;

CREATE FUNCTION privacy_decide(request uuid, decision text, answer_text text, basis text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  officer uuid := public.privacy_require_officer();
  target public.privacy_requests%ROWTYPE;
BEGIN
  SELECT * INTO target FROM public.privacy_requests WHERE id = request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  IF target.status <> 'open' THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The request is already decided'; END IF;
  IF decision IN ('restrict', 'unrestrict') THEN
    IF target.user_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision'; END IF;
    UPDATE public.users SET restricted_at = CASE decision WHEN 'restrict' THEN now() END WHERE id = target.user_id;
    UPDATE public.privacy_requests SET assignee = officer WHERE id = request;
    RETURN 'open';
  END IF;
  IF decision IS NULL OR decision NOT IN ('done', 'refused') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision'; END IF;
  IF answer_text IS NULL OR char_length(btrim(answer_text)) NOT BETWEEN 10 AND 4000 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'answer'; END IF;
  IF decision = 'refused' AND (basis IS NULL OR char_length(btrim(basis)) NOT BETWEEN 5 AND 500) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'legalBasis'; END IF;
  UPDATE public.privacy_requests SET status = decision, answer = btrim(answer_text), legal_basis = nullif(btrim(basis), ''), assignee = officer, decided_at = now()
  WHERE id = request;
  RETURN decision;
END;
$$;

-- ---------- holds, tombstones, incidents (operated from the command line with the owner role) ----------
CREATE SEQUENCE legal_hold_numbers;
CREATE TABLE legal_holds (
  no text PRIMARY KEY DEFAULT 'LH-' || lpad(nextval('legal_hold_numbers')::text, 4, '0'),
  subject_kind text NOT NULL CHECK (subject_kind IN ('user', 'company', 'request')),
  subject_id uuid NOT NULL,
  fields text NOT NULL CHECK (char_length(fields) BETWEEN 3 AND 300),
  basis text NOT NULL CHECK (char_length(basis) BETWEEN 10 AND 500),
  responsible text NOT NULL CHECK (char_length(responsible) BETWEEN 3 AND 150),
  started_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz NOT NULL,
  check_at timestamptz NOT NULL DEFAULT now() + interval '30 days',
  released_at timestamptz,
  CHECK (ends_at > started_at AND ends_at <= started_at + interval '3 years'),
  CHECK (check_at <= started_at + interval '3 years')
);
CREATE FUNCTION legal_held(kind text, subject uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM public.legal_holds WHERE subject_kind = kind AND subject_id = subject AND released_at IS NULL AND ends_at > now()); $$;

-- Only an identifier and a date, kept until every backup made before the deletion is gone (14 days, with a margin).
CREATE TABLE deletion_tombstones (
  subject_kind text NOT NULL CHECK (subject_kind IN ('user', 'company', 'request')),
  subject_id uuid NOT NULL,
  deleted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days',
  PRIMARY KEY (subject_kind, subject_id)
);

CREATE SEQUENCE security_incident_numbers;
CREATE TABLE security_incidents (
  no text PRIMARY KEY DEFAULT 'IN-' || lpad(nextval('security_incident_numbers')::text, 4, '0'),
  detected_at timestamptz NOT NULL,
  -- One working day from the detection, not from the report about it.
  due_at timestamptz NOT NULL,
  severity text NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  -- What happened, without personal data.
  summary text NOT NULL CHECK (char_length(summary) BETWEEN 10 AND 2000),
  responsible text NOT NULL CHECK (char_length(responsible) BETWEEN 3 AND 150),
  measures text CHECK (char_length(measures) <= 2000),
  authority_notified_at timestamptz,
  authority_ref text,
  subjects_notified_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (detected_at <= created_at + interval '5 minutes'),
  CHECK (closed_at IS NULL OR authority_notified_at IS NOT NULL OR measures IS NOT NULL)
);

-- ---------- withdrawal ----------
DROP FUNCTION consent_withdraw(uuid);
-- Takes effect at once: the request row is locked first, as opening and viewing do, so whichever comes first wins.
CREATE FUNCTION consent_withdraw(consent uuid, session uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  target public.user_consents%ROWTYPE;
  shared uuid;
  card uuid;
  filed jsonb;
BEGIN
  SELECT * INTO target FROM public.user_consents WHERE id = consent AND user_id = me;
  IF target.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Consent not found'; END IF;
  IF target.kind IN ('rules', 'privacy') THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'This consent cannot be withdrawn'; END IF;
  IF target.request_id IS NOT NULL THEN PERFORM 1 FROM public.purchase_requests WHERE id = target.request_id FOR UPDATE; END IF;
  IF target.kind = 'contact_role' THEN
    SELECT r.id INTO card FROM public.contact_roles r WHERE r.id = target.contact_role_id AND r.status = 'CONFIRMED';
    IF card IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Already withdrawn'; END IF;
    PERFORM public.contact_role_end(card, 'REVOKED', 'withdrawn');
    RETURN jsonb_build_object('id', consent, 'kind', target.kind);
  END IF;
  UPDATE public.user_consents SET withdrawn_at = statement_timestamp(), withdrawn_by = me, withdraw_reason = 'withdrawn' WHERE id = consent AND withdrawn_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Already withdrawn'; END IF;
  IF target.kind = 'signup' THEN
    FOR card IN SELECT r.id FROM public.contact_roles r WHERE r.user_id = me AND r.status IN ('PENDING', 'CONFIRMED') LOOP
      PERFORM public.contact_role_end(card, 'REVOKED', 'withdrawn');
    END LOOP;
    UPDATE public.users SET restricted_at = now() WHERE id = me;
    DELETE FROM public.sessions WHERE user_id = me AND id IS DISTINCT FROM session;
    filed := public.privacy_file('withdrawal', 'Отзыв согласия при регистрации через кабинет / Тіркелу кезіндегі келісімді қайтарып алу', NULL);
    RETURN jsonb_build_object('id', consent, 'kind', target.kind, 'request', filed);
  END IF;
  FOR shared IN SELECT d.id FROM public.disclosures d WHERE d.status = 'CONTACTS_OPENED'
      AND (d.id = target.disclosure_id OR target.kind = 'supplier_contact' AND d.offer_id = target.offer_id) ORDER BY d.id LOOP
    PERFORM public.disclosure_end(shared, 'REVOKED', 'withdrawn', target.company_id);
  END LOOP;
  RETURN jsonb_build_object('id', consent, 'kind', target.kind);
END;
$$;

-- ---------- a deleted person, a closed individual enterprise ----------
CREATE OR REPLACE FUNCTION guard_company_verification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  is_owner boolean;
  is_member boolean;
  is_moderator boolean;
  identity_changed boolean;
BEGIN
  identity_changed := (NEW.legal_name, NEW.business_type, NEW.commercial_name)
    IS DISTINCT FROM (OLD.legal_name, OLD.business_type, OLD.commercial_name);

  -- The only change allowed on a checked company: its name becomes a neutral number when it is closed.
  IF identity_changed AND NEW.legal_name = public.company_neutral_name(OLD.id) AND NEW.commercial_name IS NULL AND NEW.business_type = OLD.business_type
     AND NOT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = OLD.id) THEN
    RETURN NEW;
  END IF;

  IF identity_changed AND (OLD.verification_status IN ('pending', 'approved')
      OR current_setting('smpl.moderation', true) = 'on') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM001', MESSAGE = 'Company profile is locked during and after verification';
  END IF;

  IF (NEW.verification_status, NEW.verification_reason, NEW.submitted_at, NEW.decided_at, NEW.published_at)
     IS NOT DISTINCT FROM
     (OLD.verification_status, OLD.verification_reason, OLD.submitted_at, OLD.decided_at, OLD.published_at) THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.company_members
                 WHERE company_id = OLD.id AND user_id = actor AND role = 'owner'),
         EXISTS (SELECT 1 FROM public.company_members WHERE company_id = OLD.id AND user_id = actor),
         EXISTS (SELECT 1 FROM public.platform_moderators WHERE user_id = actor)
    INTO is_owner, is_member, is_moderator;

  IF NEW.verification_status = 'pending' AND OLD.verification_status IN ('draft', 'rejected')
     AND is_owner AND current_setting('smpl.moderation', true) IS DISTINCT FROM 'on'
     AND NEW.published_at IS NULL AND NEW.verification_reason IS NULL
     AND NEW.decided_at IS NULL AND NEW.submitted_at IS NOT NULL THEN
    INSERT INTO public.company_verification_events (company_id, actor_id, action)
      VALUES (OLD.id, actor, 'pending');
  ELSIF OLD.verification_status = 'pending' AND NEW.verification_status IN ('approved', 'rejected')
     AND is_moderator AND NOT is_member AND current_setting('smpl.moderation', true) = 'on'
     AND NOT identity_changed AND NEW.published_at IS NULL
     AND NEW.submitted_at IS NOT DISTINCT FROM OLD.submitted_at AND NEW.decided_at IS NOT NULL THEN
    INSERT INTO public.company_verification_events (company_id, actor_id, action, reason)
      VALUES (OLD.id, actor, NEW.verification_status, NEW.verification_reason);
  ELSIF OLD.verification_status = 'approved' AND NEW.verification_status = 'approved'
     AND is_owner AND current_setting('smpl.moderation', true) IS DISTINCT FROM 'on'
     AND OLD.published_at IS NULL AND NEW.published_at IS NOT NULL
     AND (NEW.verification_reason, NEW.submitted_at, NEW.decided_at)
        IS NOT DISTINCT FROM (OLD.verification_reason, OLD.submitted_at, OLD.decided_at) THEN
    INSERT INTO public.company_verification_events (company_id, actor_id, action)
      VALUES (OLD.id, actor, 'published');
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'SM002', MESSAGE = 'Company verification transition is not allowed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION company_neutral_name(company uuid) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT 'Закрытая компания ' || upper(substr(encode(sha256(convert_to(company::text, 'UTF8')), 'hex'), 1, 10)); $$;

-- The last member has left: the name, the trade name and the BIN go, with a tombstone for restored backups.
CREATE FUNCTION company_close(company uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company) THEN RETURN; END IF;
  UPDATE public.purchase_requests SET status = CASE WHEN published_at IS NULL THEN 'cancelled' ELSE 'closed' END, closed_at = now(),
    close_reason = CASE WHEN published_at IS NOT NULL THEN 'other' END, updated_at = now()
  WHERE buyer_company_id = company AND status IN ('draft', 'open', 'pending_moderation');
  UPDATE public.offers SET status = 'withdrawn', withdrawn_at = now(), updated_at = now() WHERE supplier_company_id = company AND status = 'active';
  DELETE FROM public.company_rfq_contacts WHERE company_id = company;
  UPDATE public.companies SET legal_name = public.company_neutral_name(company), commercial_name = NULL, bin = NULL, authority_basis = NULL WHERE id = company;
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES ('company', company) ON CONFLICT DO NOTHING;
END;
$$;

CREATE FUNCTION users_deleted() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  card uuid;
BEGIN
  FOR card IN SELECT id FROM public.contact_roles WHERE user_id = NEW.id AND status IN ('PENDING', 'CONFIRMED') LOOP
    PERFORM public.contact_role_end(card, 'REVOKED', 'account_deleted');
  END LOOP;
  UPDATE public.user_consents SET withdrawn_at = statement_timestamp(), withdrawn_by = NEW.id, withdraw_reason = 'account_deleted'
  WHERE user_id = NEW.id AND withdrawn_at IS NULL;
  DELETE FROM public.sessions WHERE user_id = NEW.id;
  DELETE FROM public.user_channels WHERE user_id = NEW.id;
  DELETE FROM public.channel_codes WHERE user_id = NEW.id;
  DELETE FROM public.legal_forms WHERE user_id = NEW.id;
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES ('user', NEW.id) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER users_deleted AFTER UPDATE OF deleted_at ON users FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION users_deleted();

CREATE FUNCTION account_wipe(person uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on' SET smpl.account_delete = 'on'
AS $$
DECLARE
  old_email text := (SELECT email FROM public.users WHERE id = person FOR UPDATE);
  emptied uuid[] := ARRAY(SELECT m.company_id FROM public.company_members m WHERE m.user_id = person
    AND NOT EXISTS (SELECT 1 FROM public.company_members x WHERE x.company_id = m.company_id AND x.user_id <> person));
  company uuid;
BEGIN
  DELETE FROM public.sessions WHERE user_id = person;
  DELETE FROM public.passkey_credentials WHERE user_id = person;
  DELETE FROM public.passkey_challenges WHERE user_id = person;
  DELETE FROM public.password_resets WHERE user_id = person;
  DELETE FROM public.email_verifications WHERE email = old_email;
  DELETE FROM public.notification_settings WHERE user_id = person;
  DELETE FROM public.rfq_notifications WHERE recipient_id = person;
  DELETE FROM public.security_events WHERE user_id = person;
  UPDATE public.company_invitations SET revoked_at = now() WHERE email = old_email AND accepted_at IS NULL AND revoked_at IS NULL;
  DELETE FROM public.company_members WHERE user_id = person;
  DELETE FROM public.company_rfq_contacts WHERE company_id = ANY (emptied);
  UPDATE public.users SET email = 'deleted-' || id::text || '@deleted.invalid', password_hash = 'deleted', full_name = NULL,
    deleted_at = coalesce(deleted_at, now()) WHERE id = person;
  IF public.legal_strict() THEN
    FOREACH company IN ARRAY emptied LOOP PERFORM public.company_close(company); END LOOP;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION account_delete() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on' SET smpl.account_delete = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  blockers jsonb;
BEGIN
  PERFORM 1 FROM public.users WHERE id = me AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Account not found';
  END IF;
  blockers := public.account_deletion_blockers();
  IF (blockers->>'staff')::boolean THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'staff';
  END IF;
  IF jsonb_array_length(blockers->'ownerWithMembers') > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'ownerWithMembers';
  END IF;
  -- Under the strict rules nothing keeps a person here: account_wipe closes the requests and offers of an emptied company.
  IF NOT public.legal_strict() AND jsonb_array_length(blockers->'liveWork') > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'liveWork';
  END IF;
  PERFORM public.account_wipe(me);
END;
$$;

-- After a backup is restored and before anyone is let in: everything deleted since the backup is deleted again.
CREATE FUNCTION tombstone_replay(kind text, subject uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on' SET smpl.retention = 'on'
AS $$
BEGIN
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES (kind, subject) ON CONFLICT DO NOTHING;
  IF kind = 'user' THEN
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = subject AND deleted_at IS NULL) THEN RETURN false; END IF;
    PERFORM public.account_wipe(subject);
  ELSIF kind = 'company' THEN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = subject AND legal_name <> public.company_neutral_name(subject)) THEN RETURN false; END IF;
    PERFORM public.company_close(subject);
  ELSE
    IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = subject) THEN RETURN false; END IF;
    PERFORM public.request_erase(subject);
  END IF;
  RETURN true;
END;
$$;

-- ---------- retention ----------
-- History that nobody may change can still be deleted by the retention job, and by nothing else.
DO $$
DECLARE
  name text;
  body text;
BEGIN
  FOREACH name IN ARRAY ARRAY['guard_offer_history', 'guard_allocation_change', 'guard_submitted_items', 'guard_submitted_revision', 'guard_selection_change'] LOOP
    SELECT pg_get_functiondef(p.oid) INTO STRICT body FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = name;
    IF body !~ '\nBEGIN\s' THEN RAISE EXCEPTION 'Unexpected body of %', name; END IF;
    EXECUTE regexp_replace(body, '\nBEGIN\s', E'\nBEGIN\n  IF TG_OP = ''DELETE'' AND public.retention_active() THEN RETURN OLD; END IF;\n');
  END LOOP;
END;
$$;

CREATE FUNCTION request_erase(request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.retention = 'on' SET smpl.risk = 'on'
AS $$
BEGIN
  DELETE FROM public.company_reviews WHERE request_id = request;
  DELETE FROM public.request_questions WHERE request_id = request;
  DELETE FROM public.rfq_notifications WHERE request_id = request;
  DELETE FROM public.contact_disclosures WHERE request_id = request;
  DELETE FROM public.offer_access_log WHERE offer_id IN (SELECT id FROM public.offers WHERE request_id = request);
  UPDATE public.company_blocks SET report_id = NULL WHERE report_id IN (SELECT id FROM public.abuse_reports WHERE request_id = request);
  DELETE FROM public.abuse_reports WHERE request_id = request;
  DELETE FROM public.request_allocations WHERE request_id = request;
  DELETE FROM public.request_selections WHERE request_id = request;
  DELETE FROM public.offer_items WHERE offer_id IN (SELECT id FROM public.offers WHERE request_id = request);
  DELETE FROM public.offer_versions WHERE offer_id IN (SELECT id FROM public.offers WHERE request_id = request);
  DELETE FROM public.offers WHERE request_id = request;
  DELETE FROM public.request_items WHERE request_id = request;
  DELETE FROM public.request_revisions WHERE request_id = request;
  DELETE FROM public.purchase_requests WHERE id = request;
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES ('request', request) ON CONFLICT DO NOTHING;
END;
$$;

-- One pass over every term. dry: the same work, counted and rolled back. Safe to repeat; batches keep it short.
CREATE FUNCTION retention_run(dry boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  SET smpl.retention = 'on' SET smpl.company_roles = 'on' SET smpl.risk = 'on' SET smpl.team_journal = 'on'
AS $$
DECLARE
  done jsonb := '{}'::jsonb;
  n integer;
  target uuid;
BEGIN
  BEGIN
    DELETE FROM public.channel_codes WHERE expires_at < now(); GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('codes', n);
    DELETE FROM public.email_verifications WHERE expires_at < now(); GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('signups', n);
    DELETE FROM public.password_resets WHERE expires_at < now(); GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('passwordResets', n);
    DELETE FROM public.sessions WHERE expires_at < now(); GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('sessions', n);
    DELETE FROM public.auth_rate_limits WHERE window_start < floor(extract(epoch FROM now()) / 900) - 672; GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('rateLimits', n);
    DELETE FROM public.legal_forms WHERE expires_at < now() - interval '1 day'; GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('forms', n);
    n := public.prune_security_events(); done := done || jsonb_build_object('securityEvents', n);
    n := public.prune_personal_data(); done := done || jsonb_build_object('invitationsRiskTeam', n);

    -- A contact confirmed 12 months ago has to be confirmed again by the person.
    n := 0;
    FOR target IN SELECT id FROM public.contact_roles WHERE status = 'CONFIRMED' AND last_verified_at < now() - interval '12 months' LIMIT 500 LOOP
      PERFORM public.contact_role_end(target, 'EXPIRED', 'time'); n := n + 1;
    END LOOP;
    done := done || jsonb_build_object('contactRoles', n);
    n := public.disclosures_expire(NULL); done := done || jsonb_build_object('disclosuresExpired', n);

    n := 0;
    FOR target IN SELECT p.id FROM public.purchase_requests p WHERE NOT public.legal_held('request', p.id) AND NOT public.legal_held('company', p.buyer_company_id)
        AND (p.status = 'draft' AND p.updated_at < now() - interval '30 days'
          OR p.status NOT IN ('draft', 'open', 'pending_moderation') AND coalesce(p.closed_at, p.offers_due_at) < now() - interval '24 months')
        AND NOT EXISTS (SELECT 1 FROM public.disclosures d WHERE d.request_id = p.id AND d.status IN ('PENDING_CONSENT', 'CONTACTS_OPENED'))
        LIMIT 200 LOOP
      PERFORM public.request_erase(target); n := n + 1;
    END LOOP;
    done := done || jsonb_build_object('requests', n);

    DELETE FROM public.company_reviews WHERE created_at < now() - interval '24 months' AND NOT public.legal_held('request', request_id);
    GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('reviews', n);
    DELETE FROM public.privacy_requests WHERE decided_at < now() - interval '24 months' AND (user_id IS NULL OR NOT public.legal_held('user', user_id));
    GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('privacyRequests', n);
    DELETE FROM public.rfq_notifications WHERE created_at < now() - interval '6 months'; GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('notifications', n);
    UPDATE public.rfq_notifications SET email_note = NULL WHERE email_note IS NOT NULL AND email_done_at < now() - interval '30 days';
    GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('mailNotes', n);
    DELETE FROM public.moderator_audit WHERE occurred_at < now() - interval '24 months'; GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('moderatorAudit', n);

    -- Proofs: at most three years after the permission ended, earlier when the operator's register says so.
    DELETE FROM public.user_consents c WHERE c.withdrawn_at < now() - interval '3 years' AND NOT public.legal_held('user', c.user_id);
    GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('consents', n);
    n := 0;
    FOR target IN SELECT d.id FROM public.disclosures d WHERE d.ended_at < now() - interval '3 years' AND NOT public.legal_held('request', d.request_id) LIMIT 500 LOOP
      DELETE FROM public.user_consents WHERE disclosure_id = target;
      DELETE FROM public.disclosure_events WHERE disclosure_id = target;
      DELETE FROM public.disclosures WHERE id = target;
      n := n + 1;
    END LOOP;
    done := done || jsonb_build_object('disclosures', n);
    DELETE FROM public.contact_roles r WHERE r.ended_at < now() - interval '24 months' AND NOT EXISTS (SELECT 1 FROM public.user_consents c WHERE c.contact_role_id = r.id);
    GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('endedContactRoles', n);
    DELETE FROM public.deletion_tombstones WHERE expires_at < now(); GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('tombstones', n);
    UPDATE public.legal_holds SET released_at = now() WHERE released_at IS NULL AND ends_at < now(); GET DIAGNOSTICS n = ROW_COUNT; done := done || jsonb_build_object('holdsEnded', n);
    IF dry THEN RAISE EXCEPTION USING ERRCODE = 'SM999', MESSAGE = 'dry run'; END IF;
  EXCEPTION WHEN SQLSTATE 'SM999' THEN NULL;
  END;
  -- For a person to decide, never deleted by itself.
  RETURN jsonb_build_object('dry', dry, 'done', done, 'attention', jsonb_build_object(
    'inactiveAccounts', (SELECT count(*) FROM public.users u WHERE u.deleted_at IS NULL AND u.created_at < now() - interval '24 months'
      AND NOT EXISTS (SELECT 1 FROM public.security_events e WHERE e.user_id = u.id) AND NOT EXISTS (SELECT 1 FROM public.sessions s WHERE s.user_id = u.id)),
    'holdsToCheck', (SELECT count(*) FROM public.legal_holds WHERE released_at IS NULL AND check_at < now()),
    'privacyOverdue', (SELECT count(*) FROM public.privacy_requests WHERE status = 'open' AND due_at < now()),
    'incidentsOverdue', (SELECT count(*) FROM public.security_incidents WHERE authority_notified_at IS NULL AND closed_at IS NULL AND due_at < now()),
    'holidaysUntil', (SELECT max(day) FROM public.kz_holidays)));
END;
$$;

-- ---------- closed questions ----------
CREATE SEQUENCE request_question_numbers;
CREATE TABLE request_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  no text NOT NULL UNIQUE DEFAULT 'Q-' || lpad(nextval('request_question_numbers')::text, 6, '0'),
  request_id uuid NOT NULL REFERENCES purchase_requests (id),
  supplier_company_id uuid NOT NULL REFERENCES companies (id),
  asked_by uuid NOT NULL REFERENCES users (id),
  question text NOT NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  answered_by uuid REFERENCES users (id),
  answer text,
  answered_at timestamptz,
  hidden_at timestamptz,
  hidden_reason text,
  CHECK ((answer IS NULL) = (answered_at IS NULL))
);
CREATE INDEX request_questions_request ON request_questions (request_id, asked_at);

CREATE FUNCTION question_ask(request uuid, value text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  target public.purchase_requests%ROWTYPE;
  made public.request_questions%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  SELECT * INTO target FROM public.purchase_requests WHERE id = request;
  IF target.id IS NULL OR target.status <> 'open' OR NOT public.rfq_supplier_can_see(supplier, target) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  IF (SELECT count(*) FROM public.request_questions WHERE request_id = request AND supplier_company_id = supplier) >= 5 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = 'questions';
  END IF;
  INSERT INTO public.request_questions (request_id, supplier_company_id, asked_by, question)
  VALUES (request, supplier, nullif(current_setting('smpl.user_id', true), '')::uuid, public.legal_clean_text(value, 'question', 5, 1000)) RETURNING * INTO made;
  PERFORM public.rfq_notify_company(target.buyer_company_id, 'question_asked', request, 'question_asked:' || made.id);
  RETURN jsonb_build_object('id', made.id, 'no', made.no);
END;
$$;

CREATE FUNCTION question_answer(question_id uuid, value text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  target public.request_questions%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(buyer, 'buy');
  SELECT q.* INTO target FROM public.request_questions q JOIN public.purchase_requests p ON p.id = q.request_id
  WHERE q.id = question_id AND p.buyer_company_id = buyer AND q.hidden_at IS NULL FOR UPDATE OF q;
  IF target.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Question not found'; END IF;
  IF target.answer IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already answered'; END IF;
  UPDATE public.request_questions SET answer = public.legal_clean_text(value, 'answer', 2, 1000), answered_at = now(),
    answered_by = nullif(current_setting('smpl.user_id', true), '')::uuid WHERE id = target.id;
  PERFORM public.rfq_notify_company(target.supplier_company_id, 'question_answered', target.request_id, 'question_answered:' || target.id);
END;
$$;

-- The buyer sees every question under a number that means nothing outside this request; a supplier sees only its own.
CREATE FUNCTION question_list(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  mine boolean;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  mine := EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = request AND buyer_company_id = company);
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'no', q.no, 'question', q.question, 'askedAt', q.asked_at, 'answer', q.answer,
      'answeredAt', q.answered_at) || CASE WHEN mine THEN jsonb_build_object('alias', public.legal_alias(q.supplier_company_id, q.request_id)) ELSE '{}'::jsonb END
      ORDER BY q.asked_at, q.id), '[]'::jsonb)
    FROM public.request_questions q WHERE q.request_id = request AND q.hidden_at IS NULL AND (mine OR q.supplier_company_id = company));
END;
$$;

-- ---------- reports: a supplier, a question, a review as well ----------
ALTER TABLE company_reviews ADD COLUMN version integer NOT NULL DEFAULT 1, ADD COLUMN edited_at timestamptz,
  ADD COLUMN reply text CHECK (char_length(reply) BETWEEN 3 AND 1000), ADD COLUMN replied_at timestamptz;
ALTER TABLE abuse_reports DROP CONSTRAINT abuse_reports_category_check;
ALTER TABLE abuse_reports ADD CONSTRAINT abuse_reports_category_check
  CHECK (category IN ('spam', 'fraud', 'contacts', 'inappropriate', 'fake', 'other', 'restricted', 'personal_data', 'rules'));
ALTER TABLE abuse_reports ADD COLUMN target text NOT NULL DEFAULT 'request' CHECK (target IN ('request', 'offer', 'supplier', 'question', 'review')),
  ADD COLUMN review_id uuid REFERENCES company_reviews (id) ON DELETE CASCADE,
  ADD COLUMN question_id uuid REFERENCES request_questions (id) ON DELETE CASCADE,
  ADD COLUMN due_at timestamptz;
UPDATE abuse_reports SET target = 'offer' WHERE offer_id IS NOT NULL;
UPDATE abuse_reports SET due_at = work_days_after(created_at, 5);
ALTER TABLE abuse_reports ALTER COLUMN due_at SET NOT NULL, ALTER COLUMN due_at SET DEFAULT work_days_after(now(), 5);
DROP INDEX abuse_reports_one_open;
CREATE UNIQUE INDEX abuse_reports_one_open ON abuse_reports (reporter_company_id, request_id, target, coalesce(review_id, question_id, offer_id, request_id)) WHERE status = 'open';

CREATE OR REPLACE FUNCTION rfq_file_report(form jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  report public.abuse_reports%ROWTYPE;
  found_offer public.offers%ROWTYPE;
  found_request public.purchase_requests%ROWTYPE;
  found_review public.company_reviews%ROWTYPE;
  found_question public.request_questions%ROWTYPE;
  key text;
  existing uuid;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  IF form IS NULL OR jsonb_typeof(form) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  report.category := public.rfq_form_choice(form, 'category', ARRAY['spam', 'fraud', 'contacts', 'inappropriate', 'fake', 'other', 'restricted', 'personal_data', 'rules'], NULL);
  IF report.category IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'category';
  END IF;
  IF jsonb_typeof(form->'details') IS DISTINCT FROM 'string' OR char_length(btrim(form->>'details')) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'details';
  END IF;
  report.details := btrim(form->>'details');
  IF (SELECT count(*) FROM unnest(ARRAY['offerId', 'requestId', 'supplierOfferId', 'questionId', 'reviewId']) k WHERE form ? k) <> 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'target';
  END IF;
  SELECT k INTO key FROM unnest(ARRAY['offerId', 'requestId', 'supplierOfferId', 'questionId', 'reviewId']) k WHERE form ? k;
  IF jsonb_typeof(form->key) <> 'string' OR pg_input_is_valid(form->>key, 'uuid') IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = key;
  END IF;
  IF key IN ('offerId', 'supplierOfferId') THEN
    -- Only the buyer of the request sees the offer.
    SELECT o.* INTO found_offer FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
    WHERE o.id = (form->>key)::uuid AND p.buyer_company_id = company AND o.status <> 'withdrawn';
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
    END IF;
    report.target := CASE key WHEN 'offerId' THEN 'offer' ELSE 'supplier' END;
    report.offer_id := found_offer.id;
    report.request_id := found_offer.request_id;
    report.subject_company_id := found_offer.supplier_company_id;
  ELSIF key = 'reviewId' THEN
    -- The company a review is about may dispute it.
    SELECT * INTO found_review FROM public.company_reviews WHERE id = (form->>key)::uuid AND subject_company_id = company AND hidden_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Review not found'; END IF;
    report.target := 'review';
    report.review_id := found_review.id;
    report.request_id := found_review.request_id;
    report.subject_company_id := found_review.author_company_id;
  ELSIF key = 'questionId' THEN
    SELECT q.* INTO found_question FROM public.request_questions q JOIN public.purchase_requests p ON p.id = q.request_id
    WHERE q.id = (form->>key)::uuid AND q.hidden_at IS NULL AND (p.buyer_company_id = company OR q.supplier_company_id = company AND q.answer IS NOT NULL);
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Question not found'; END IF;
    report.target := 'question';
    report.question_id := found_question.id;
    report.request_id := found_question.request_id;
    report.subject_company_id := CASE WHEN found_question.supplier_company_id = company
      THEN (SELECT buyer_company_id FROM public.purchase_requests WHERE id = found_question.request_id) ELSE found_question.supplier_company_id END;
  ELSE
    SELECT * INTO found_request FROM public.purchase_requests WHERE id = (form->>'requestId')::uuid;
    -- A supplier that can see the open request now, or that answered it.
    IF NOT FOUND OR found_request.buyer_company_id = company OR NOT (
         (found_request.status = 'open' AND public.rfq_supplier_can_see(company, found_request))
         OR EXISTS (SELECT 1 FROM public.offers WHERE request_id = found_request.id AND supplier_company_id = company)) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
    END IF;
    report.target := 'request';
    report.request_id := found_request.id;
    report.subject_company_id := found_request.buyer_company_id;
  END IF;
  SELECT id INTO existing FROM public.abuse_reports r
  WHERE r.reporter_company_id = company AND r.request_id = report.request_id AND r.target = report.target
    AND coalesce(r.review_id, r.question_id, r.offer_id, r.request_id) = coalesce(report.review_id, report.question_id, report.offer_id, report.request_id) AND r.status = 'open';
  IF FOUND THEN
    RETURN jsonb_build_object('id', existing, 'status', 'open', 'created', false);
  END IF;
  IF (SELECT count(*) FROM public.abuse_reports WHERE reporter_company_id = company
      AND created_at > statement_timestamp() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Too many reports today';
  END IF;
  INSERT INTO public.abuse_reports (reporter_company_id, reporter_user_id, subject_company_id, request_id, offer_id, category, details, target, review_id, question_id, due_at)
  VALUES (company, actor, report.subject_company_id, report.request_id, report.offer_id, report.category, report.details, report.target, report.review_id, report.question_id,
    public.work_days_after(now(), 5))
  RETURNING * INTO report;
  RETURN jsonb_build_object('id', report.id, 'status', report.status, 'created', true, 'dueAt', report.due_at);
END;
$$;

CREATE OR REPLACE FUNCTION rfq_company_reports() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'requestId', r.request_id, 'publicNo', p.public_no,
      'offerId', r.offer_id, 'target', r.target, 'category', r.category, 'status', r.status, 'createdAt', r.created_at, 'dueAt', r.due_at,
      'decidedAt', r.decided_at, 'decisionReason', r.decision_reason) ORDER BY r.created_at DESC), '[]'::jsonb)
    FROM (SELECT * FROM public.abuse_reports WHERE reporter_company_id = company ORDER BY created_at DESC LIMIT 200) AS r
    JOIN public.purchase_requests p ON p.id = r.request_id);
END;
$$;

CREATE OR REPLACE FUNCTION rfq_report_queue(state text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
BEGIN
  IF state IS NULL OR state NOT IN ('open', 'resolved', 'dismissed') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'status';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'category', r.category, 'details', r.details, 'status', r.status, 'createdAt', r.created_at,
      'decisionReason', r.decision_reason, 'decidedAt', r.decided_at, 'dueAt', r.due_at, 'overdue', r.status = 'open' AND r.due_at < now(),
      'target', r.target, 'requestId', r.request_id,
      'content', CASE r.target WHEN 'review' THEN (SELECT v.rating || ' / 5. ' || coalesce(v.body, '') FROM public.company_reviews v WHERE v.id = r.review_id)
        WHEN 'question' THEN (SELECT concat_ws(' / ', q.question, q.answer) FROM public.request_questions q WHERE q.id = r.question_id) END,
      'publicNo', p.public_no, 'requestTitle', p.title, 'offerId', r.offer_id,
      'reporter', jsonb_build_object('companyId', rc.id, 'legalName', rc.legal_name),
      'subject', jsonb_build_object('companyId', sc.id, 'legalName', sc.legal_name,
        'verified', sc.verification_status = 'approved', 'blocked', public.rfq_company_blocked(sc.id),
        'openReports', (SELECT count(*) FROM public.abuse_reports x WHERE x.subject_company_id = sc.id AND x.status = 'open')))
      ORDER BY r.created_at, r.id), '[]'::jsonb)
    FROM (SELECT * FROM public.abuse_reports WHERE status = state
          ORDER BY CASE WHEN state = 'open' THEN created_at END, created_at DESC LIMIT 200) AS r
    JOIN public.purchase_requests p ON p.id = r.request_id
    JOIN public.companies rc ON rc.id = r.reporter_company_id
    JOIN public.companies sc ON sc.id = r.subject_company_id
    WHERE NOT EXISTS (SELECT 1 FROM public.company_members m
                      WHERE m.user_id = moderator AND m.company_id IN (r.reporter_company_id, r.subject_company_id)));
END;
$$;

CREATE OR REPLACE FUNCTION rfq_decide_report(report uuid, decision text, reason text, block_company boolean, hide_offer boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  found_report public.abuse_reports%ROWTYPE := public.rfq_moderator_report(report);
  blocked text;
  hidden boolean := false;
BEGIN
  IF decision IS NULL OR decision NOT IN ('resolve', 'dismiss') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision';
  END IF;
  IF reason IS NULL OR char_length(btrim(reason)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  IF decision = 'dismiss' AND (block_company OR hide_offer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision';
  END IF;
  -- hide_offer hides what the report is about: an offer, a question with its answer, or a review.
  IF hide_offer AND coalesce(found_report.review_id, found_report.question_id, found_report.offer_id) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'hideOffer';
  END IF;
  UPDATE public.abuse_reports SET status = CASE WHEN decision = 'resolve' THEN 'resolved' ELSE 'dismissed' END,
    decision_reason = btrim(reason), decided_by = moderator, decided_at = statement_timestamp()
  WHERE id = report;
  IF hide_offer AND found_report.review_id IS NOT NULL THEN
    hidden := public.rfq_review_hide(found_report.review_id, reason) = 'hidden';
  ELSIF hide_offer AND found_report.question_id IS NOT NULL THEN
    UPDATE public.request_questions SET hidden_at = now(), hidden_reason = btrim(reason) WHERE id = found_report.question_id AND hidden_at IS NULL;
    hidden := FOUND;
  ELSIF hide_offer THEN
    UPDATE public.offers SET status = 'hidden', hidden_at = statement_timestamp(), hidden_reason = btrim(reason),
      updated_at = statement_timestamp()
    WHERE id = found_report.offer_id AND status = 'active';
    hidden := FOUND;
  END IF;
  IF block_company THEN
    blocked := public.rfq_apply_block(found_report.subject_company_id, reason, report);
  END IF;
  RETURN jsonb_build_object('id', report, 'status', CASE WHEN decision = 'resolve' THEN 'resolved' ELSE 'dismissed' END,
    'offerHidden', hidden, 'companyBlocked', blocked, 'subjectCompanyId', found_report.subject_company_id);
END;
$$;

-- ---------- reviews: versions, a reply, an appeal ----------
CREATE TABLE company_review_versions (
  review_id uuid NOT NULL REFERENCES company_reviews (id) ON DELETE CASCADE,
  version integer NOT NULL,
  rating smallint NOT NULL,
  body text,
  replaced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (review_id, version)
);
CREATE TABLE review_appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES company_reviews (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id),
  text text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'kept', 'changed')),
  due_at timestamptz NOT NULL,
  decision_reason text,
  decided_by uuid REFERENCES users (id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (review_id, company_id),
  CHECK ((status = 'open') = (decided_at IS NULL) AND (decided_at IS NULL) = (decision_reason IS NULL))
);

-- Talks, or a purchase the buyer itself reported. Never proof of a contract.
CREATE FUNCTION review_interaction(request uuid, buyer uuid, supplier uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.disclosures d WHERE d.request_id = request AND d.buyer_company_id = buyer
      AND d.supplier_company_id = supplier AND d.self_reported = 'purchased')
    OR EXISTS (SELECT 1 FROM public.request_selections s WHERE s.request_id = request AND s.supplier_company_id = supplier AND s.purchase_outcome = 'purchased')
  THEN 'purchase' ELSE 'talks' END;
$$;

CREATE FUNCTION review_edit(review uuid, new_rating integer, new_body text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  old public.company_reviews%ROWTYPE;
  clean text := CASE WHEN nullif(btrim(new_body), '') IS NOT NULL THEN public.legal_clean_text(new_body, 'body', 3, 1000) END;
BEGIN
  SELECT * INTO old FROM public.company_reviews WHERE id = review AND author_company_id = company AND hidden_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Review not found'; END IF;
  PERFORM public.rfq_require(company, CASE old.side WHEN 'buyer' THEN 'buy' ELSE 'sell' END);
  IF public.rfq_company_blocked(company) THEN RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked'; END IF;
  IF new_rating IS NULL OR new_rating NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'rating'; END IF;
  IF old.version >= 10 THEN RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = 'versions'; END IF;
  INSERT INTO public.company_review_versions (review_id, version, rating, body) VALUES (old.id, old.version, old.rating, old.body);
  UPDATE public.company_reviews SET rating = new_rating, body = clean, version = old.version + 1, edited_at = now() WHERE id = review;
END;
$$;

CREATE FUNCTION review_reply(review uuid, value text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'act');
  UPDATE public.company_reviews SET reply = public.legal_clean_text(value, 'reply', 3, 1000), replied_at = now()
  WHERE id = review AND subject_company_id = company AND hidden_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Review not found'; END IF;
END;
$$;

-- The author of a hidden review, or the company whose dispute was dismissed, asks for a second look, once.
CREATE FUNCTION review_appeal(review uuid, value text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  result uuid;
BEGIN
  PERFORM public.rfq_require(company, 'act');
  IF NOT EXISTS (SELECT 1 FROM public.company_reviews v WHERE v.id = review AND (v.author_company_id = company AND v.hidden_at IS NOT NULL
      OR v.subject_company_id = company AND v.hidden_at IS NULL AND EXISTS (SELECT 1 FROM public.abuse_reports r WHERE r.review_id = v.id AND r.status = 'dismissed'))) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Review not found';
  END IF;
  INSERT INTO public.review_appeals (review_id, company_id, text, due_at) VALUES (review, company, public.legal_clean_text(value, 'text', 10, 1000), public.work_days_after(now(), 5))
  ON CONFLICT DO NOTHING RETURNING id INTO result;
  IF result IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already appealed'; END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION review_appeals_queue() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'text', a.text, 'dueAt', a.due_at, 'overdue', a.due_at < now(), 'rating', v.rating, 'body', v.body,
      'hidden', v.hidden_at IS NOT NULL, 'hiddenReason', v.hidden_reason, 'by', CASE WHEN a.company_id = v.author_company_id THEN 'author' ELSE 'subject' END,
      'requestNo', p.public_no) ORDER BY a.due_at), '[]'::jsonb)
    FROM public.review_appeals a JOIN public.company_reviews v ON v.id = a.review_id JOIN public.purchase_requests p ON p.id = v.request_id
    WHERE a.status = 'open' AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.user_id = moderator AND m.company_id IN (v.author_company_id, v.subject_company_id)));
END;
$$;

CREATE FUNCTION review_appeal_decide(appeal uuid, changed boolean, reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  target public.review_appeals%ROWTYPE;
BEGIN
  SELECT a.* INTO target FROM public.review_appeals a JOIN public.company_reviews v ON v.id = a.review_id
  WHERE a.id = appeal AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.user_id = moderator AND m.company_id IN (v.author_company_id, v.subject_company_id)) FOR UPDATE OF a, v;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Appeal not found'; END IF;
  IF target.status <> 'open' THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The appeal is already decided'; END IF;
  IF reason IS NULL OR char_length(btrim(reason)) NOT BETWEEN 3 AND 500 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason'; END IF;
  IF changed THEN
    UPDATE public.company_reviews SET hidden_at = CASE WHEN hidden_at IS NULL THEN now() END, hidden_by = CASE WHEN hidden_at IS NULL THEN moderator END,
      hidden_reason = CASE WHEN hidden_at IS NULL THEN btrim(reason) END WHERE id = target.review_id;
  END IF;
  UPDATE public.review_appeals SET status = CASE WHEN changed THEN 'changed' ELSE 'kept' END, decision_reason = btrim(reason), decided_by = moderator, decided_at = now() WHERE id = appeal;
  RETURN CASE WHEN changed THEN 'changed' ELSE 'kept' END;
END;
$$;

CREATE OR REPLACE FUNCTION rfq_company_reviews() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  RETURN public.rfq_company_rating(company) || jsonb_build_object('items', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'rating', v.rating, 'body', v.body, 'side', v.side,
        'requestNo', p.public_no, 'createdAt', v.created_at, 'editedAt', v.edited_at, 'reply', v.reply, 'repliedAt', v.replied_at,
        'interaction', public.review_interaction(v.request_id, p.buyer_company_id, CASE v.side WHEN 'buyer' THEN v.subject_company_id ELSE v.author_company_id END),
        'dispute', (SELECT jsonb_build_object('status', r.status, 'reason', r.decision_reason, 'dueAt', r.due_at) FROM public.abuse_reports r
          WHERE r.review_id = v.id AND r.reporter_company_id = company ORDER BY r.created_at DESC LIMIT 1),
        'appeal', (SELECT jsonb_build_object('status', a.status, 'reason', a.decision_reason, 'dueAt', a.due_at) FROM public.review_appeals a
          WHERE a.review_id = v.id AND a.company_id = company)) ORDER BY v.created_at DESC), '[]'::jsonb)
    FROM (SELECT * FROM public.company_reviews WHERE subject_company_id = company AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 200) v
    JOIN public.purchase_requests p ON p.id = v.request_id));
END;
$$;

CREATE OR REPLACE FUNCTION rfq_request_reviews(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'subjectCompanyId', p.subject, 'subjectName', CASE WHEN public.legal_strict() THEN public.legal_alias(p.subject, request) ELSE coalesce(c.commercial_name, c.legal_name) END,
      'side', p.side, 'interaction', CASE p.side WHEN 'buyer' THEN public.review_interaction(request, company, p.subject) ELSE public.review_interaction(request, p.subject, company) END,
      'review', (SELECT jsonb_build_object('id', v.id, 'rating', v.rating, 'body', v.body, 'createdAt', v.created_at, 'editedAt', v.edited_at, 'version', v.version,
          'reply', v.reply, 'hidden', v.hidden_at IS NOT NULL, 'hiddenReason', v.hidden_reason,
          'appeal', (SELECT jsonb_build_object('status', a.status, 'reason', a.decision_reason) FROM public.review_appeals a WHERE a.review_id = v.id AND a.company_id = company))
        FROM public.company_reviews v WHERE v.request_id = request AND v.author_company_id = company AND v.subject_company_id = p.subject)
    ) ORDER BY c.legal_name, p.subject), '[]'::jsonb)
    FROM public.rfq_review_counterparties(request, company) p JOIN public.companies c ON c.id = p.subject);
END;
$$;

-- What was counted about my company, why, and what a person decided. The counters never block anyone by themselves.
CREATE FUNCTION risk_explain() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.risk = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'members');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('rule', s.rule, 'status', s.status, 'createdAt', s.created_at, 'decidedAt', s.decided_at,
      'decisionReason', s.decision_reason) ORDER BY s.created_at DESC), '[]'::jsonb) FROM public.risk_signals s WHERE s.company_id = company);
END;
$$;

-- ---------- access ----------
DO $$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['kz_holidays', 'privacy_requests', 'legal_holds', 'deletion_tombstones', 'security_incidents', 'request_questions',
    'company_review_versions', 'review_appeals'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', name);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, smpl_app', name);
    EXECUTE format('CREATE POLICY legal_owner ON public.%I TO CURRENT_USER USING (true) WITH CHECK (true)', name);
  END LOOP;
  FOR name IN SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
    'work_days_after', 'legal_clean_text', 'privacy_require_officer', 'privacy_due', 'privacy_file', 'privacy_mine', 'privacy_queue', 'privacy_decide', 'legal_held',
    'consent_withdraw', 'company_neutral_name', 'company_close', 'users_deleted', 'account_wipe', 'tombstone_replay', 'request_erase', 'retention_run',
    'question_ask', 'question_answer', 'question_list', 'review_interaction', 'review_edit', 'review_reply', 'review_appeal', 'review_appeals_queue',
    'review_appeal_decide', 'risk_explain') LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || name || ' FROM PUBLIC';
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION privacy_file(text, text, text), privacy_mine(), privacy_queue(text), privacy_decide(uuid, text, text, text), consent_withdraw(uuid, uuid),
  retention_run(boolean), question_ask(uuid, text), question_answer(uuid, text), question_list(uuid), review_edit(uuid, integer, text), review_reply(uuid, text),
  review_appeal(uuid, text), review_appeals_queue(), review_appeal_decide(uuid, boolean, text), risk_explain() TO smpl_app;
