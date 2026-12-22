-- Rollback of 074_legal_privacy.sql: no privacy requests, holds, incidents, questions, review replies or retention job; the
-- functions of 072 and 073. Written from the schema difference of the two migrations.
-- Export privacy_requests, security_incidents, legal_holds and deletion_tombstones first (the founder approves it).
-- deletion_tombstones protects people from coming back with a restored copy: keep that file outside the database.
-- Reports and audit records that 073 has no place for.
DELETE FROM abuse_reports WHERE target IN ('supplier', 'question', 'review');
UPDATE abuse_reports SET category = 'other' WHERE category IN ('restricted', 'personal_data', 'rules');
ALTER TABLE moderator_audit DISABLE TRIGGER USER;
DELETE FROM moderator_audit WHERE action IN ('officer_grant', 'officer_revoke', 'legal_publish', 'legal_retire', 'retention_run', 'hold_set',
  'hold_release', 'tombstones_replay', 'incident_open', 'incident_update', 'privacy_queue', 'privacy_decision', 'incident_queue');
ALTER TABLE moderator_audit ENABLE TRIGGER USER;
DROP TRIGGER users_deleted ON users;
ALTER TABLE abuse_reports DROP CONSTRAINT abuse_reports_target_check;
ALTER TABLE abuse_reports DROP CONSTRAINT abuse_reports_review_id_fkey;
ALTER TABLE abuse_reports DROP CONSTRAINT abuse_reports_question_id_fkey;
ALTER TABLE company_reviews DROP CONSTRAINT company_reviews_reply_check;
ALTER TABLE abuse_reports DROP CONSTRAINT abuse_reports_category_check;
ALTER TABLE moderator_audit DROP CONSTRAINT moderator_audit_action_check;
DROP INDEX public.abuse_reports_one_open;
DROP FUNCTION public.account_wipe(uuid) CASCADE;
DROP FUNCTION public.company_close(uuid) CASCADE;
DROP FUNCTION public.company_neutral_name(uuid) CASCADE;
DROP FUNCTION public.consent_withdraw(uuid,uuid) CASCADE;
DROP FUNCTION public.legal_clean_text(text,text,integer,integer) CASCADE;
DROP FUNCTION public.legal_held(text,uuid) CASCADE;
DROP FUNCTION public.privacy_decide(uuid,text,text,text) CASCADE;
DROP FUNCTION public.privacy_due(text,timestamp with time zone) CASCADE;
DROP FUNCTION public.privacy_file(text,text,text) CASCADE;
DROP FUNCTION public.privacy_mine() CASCADE;
DROP FUNCTION public.privacy_queue(text) CASCADE;
DROP FUNCTION public.privacy_require_officer() CASCADE;
DROP FUNCTION public.question_answer(uuid,text) CASCADE;
DROP FUNCTION public.question_ask(uuid,text) CASCADE;
DROP FUNCTION public.question_list(uuid) CASCADE;
DROP FUNCTION public.request_erase(uuid) CASCADE;
DROP FUNCTION public.retention_run(boolean) CASCADE;
DROP FUNCTION public.review_appeal(uuid,text) CASCADE;
DROP FUNCTION public.review_appeal_decide(uuid,boolean,text) CASCADE;
DROP FUNCTION public.review_appeals_queue() CASCADE;
DROP FUNCTION public.review_edit(uuid,integer,text) CASCADE;
DROP FUNCTION public.review_interaction(uuid,uuid,uuid) CASCADE;
DROP FUNCTION public.review_reply(uuid,text) CASCADE;
DROP FUNCTION public.risk_explain() CASCADE;
DROP FUNCTION public.tombstone_replay(text,uuid) CASCADE;
DROP FUNCTION public.users_deleted() CASCADE;
DROP FUNCTION public.work_days_after(timestamp with time zone,integer) CASCADE;
ALTER TABLE abuse_reports DROP COLUMN target, DROP COLUMN review_id, DROP COLUMN question_id, DROP COLUMN due_at;
ALTER TABLE company_reviews DROP COLUMN version, DROP COLUMN edited_at, DROP COLUMN reply, DROP COLUMN replied_at;
ALTER TABLE platform_moderators DROP COLUMN privacy_officer;
DROP TABLE company_review_versions, deletion_tombstones, kz_holidays, legal_holds, privacy_requests, request_questions, review_appeals, security_incidents;
DROP SEQUENCE privacy_request_numbers;
DROP SEQUENCE request_question_numbers;
DROP SEQUENCE security_incident_numbers;
DROP SEQUENCE legal_hold_numbers;
ALTER TABLE abuse_reports ADD CONSTRAINT abuse_reports_category_check CHECK ((category = ANY (ARRAY['spam'::text, 'fraud'::text, 'contacts'::text, 'inappropriate'::text, 'fake'::text, 'other'::text])));
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK ((((actor_db_role IS NOT NULL) AND (action = ANY (ARRAY['role_grant'::text, 'role_revoke'::text, 'auditor_grant'::text, 'auditor_revoke'::text, 'mfa_invite'::text]))) OR ((actor_user_id IS NOT NULL) AND (action = ANY (ARRAY['mfa_setup'::text, 'mfa_enrollment_started'::text, 'mfa_enrollment_completed'::text, 'mfa_recovery_started'::text, 'mfa_recovery_completed'::text, 'mfa_verify'::text, 'moderation_queue'::text, 'company_decision'::text, 'company_approve'::text, 'company_reject'::text, 'subscription_payment'::text, 'review_queue'::text, 'review_decision'::text, 'question_queue'::text, 'question_decision'::text, 'claim_queue'::text, 'claim_decision'::text, 'request_queue'::text, 'request_approve'::text, 'request_reject'::text, 'request_open_list'::text, 'request_candidates'::text, 'request_invite'::text, 'report_queue'::text, 'report_decision'::text, 'company_block'::text, 'company_unblock'::text, 'offer_view'::text, 'metrics_view'::text, 'risk_queue'::text, 'risk_decision'::text, 'appeal_queue'::text, 'appeal_decision'::text])))));
CREATE UNIQUE INDEX abuse_reports_one_open ON public.abuse_reports USING btree (reporter_company_id, request_id, COALESCE(offer_id, request_id)) WHERE (status = 'open'::text);
CREATE OR REPLACE FUNCTION public.consent_withdraw(consent uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  target public.user_consents%ROWTYPE;
  member_role text;
  taken_back integer := 0;
BEGIN
  SELECT * INTO target FROM public.user_consents WHERE id = consent;
  IF target.company_id IS NOT NULL THEN
    SELECT m.role INTO member_role FROM public.company_members m WHERE m.company_id = target.company_id AND m.user_id = me;
  END IF;
  IF target.id IS NULL OR me IS NULL OR NOT (CASE WHEN target.company_id IS NULL THEN target.user_id = me
      ELSE coalesce(member_role = 'owner' OR (member_role IS NOT NULL AND target.user_id = me), false) END) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Consent not found';
  END IF;
  IF target.kind NOT IN ('signup', 'buyer_contact', 'supplier_contact') OR target.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'This consent cannot be withdrawn';
  END IF;
  -- The request row first, as a selection does, so both cannot pass each other.
  IF target.request_id IS NOT NULL THEN
    PERFORM 1 FROM public.purchase_requests WHERE id = target.request_id FOR UPDATE;
  END IF;
  UPDATE public.user_consents c SET withdrawn_at = statement_timestamp(), withdrawn_by = me
  WHERE c.withdrawn_at IS NULL AND c.kind = target.kind
    AND CASE WHEN target.company_id IS NULL THEN c.user_id = target.user_id
      ELSE c.company_id = target.company_id AND c.request_id = target.request_id AND c.offer_id IS NOT DISTINCT FROM target.offer_id END;
  IF target.kind = 'supplier_contact' THEN
    UPDATE public.offers o SET status = 'withdrawn', withdrawn_at = statement_timestamp(), updated_at = statement_timestamp()
    FROM public.purchase_requests p
    WHERE p.id = o.request_id AND o.request_id = target.request_id AND o.supplier_company_id = target.company_id
      AND o.status = 'active' AND p.status IN ('open', 'expired')
      AND NOT EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.offer_id = o.id AND a.cancelled_at IS NULL);
    GET DIAGNOSTICS taken_back = ROW_COUNT;
  END IF;
  RETURN jsonb_build_object('id', consent, 'kind', target.kind, 'offerWithdrawn', taken_back > 0);
END;
$function$;
CREATE OR REPLACE FUNCTION public.account_delete()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
 SET "smpl.account_delete" TO 'on'
AS $function$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  blockers jsonb;
  old_email text;
  emptied uuid[];
BEGIN
  SELECT email INTO old_email FROM public.users WHERE id = me AND deleted_at IS NULL FOR UPDATE;
  IF old_email IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Account not found';
  END IF;
  blockers := public.account_deletion_blockers();
  IF (blockers->>'staff')::boolean THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'staff';
  END IF;
  IF jsonb_array_length(blockers->'ownerWithMembers') > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'ownerWithMembers';
  END IF;
  IF jsonb_array_length(blockers->'liveWork') > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'liveWork';
  END IF;
  SELECT coalesce(array_agg(m.company_id), '{}') INTO emptied FROM public.company_members m
  WHERE m.user_id = me AND NOT EXISTS (SELECT 1 FROM public.company_members x WHERE x.company_id = m.company_id AND x.user_id <> me);
  DELETE FROM public.sessions WHERE user_id = me;
  DELETE FROM public.passkey_credentials WHERE user_id = me;
  DELETE FROM public.passkey_challenges WHERE user_id = me;
  DELETE FROM public.password_resets WHERE user_id = me;
  DELETE FROM public.email_verifications WHERE email = old_email;
  DELETE FROM public.notification_settings WHERE user_id = me;
  DELETE FROM public.rfq_notifications WHERE recipient_id = me;
  DELETE FROM public.security_events WHERE user_id = me;
  UPDATE public.company_invitations SET revoked_at = now()
  WHERE email = old_email AND accepted_at IS NULL AND revoked_at IS NULL;
  DELETE FROM public.company_members WHERE user_id = me;
  DELETE FROM public.company_rfq_contacts WHERE company_id = ANY (emptied);
  UPDATE public.users SET email = 'deleted-' || id::text || '@deleted.invalid', password_hash = 'deleted',
    deleted_at = now()
  WHERE id = me;
END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_allocation_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.cancelled_at IS NOT NULL
     OR (to_jsonb(NEW) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') <> (to_jsonb(OLD) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'An allocation cannot be changed';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_company_verification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  is_owner boolean;
  is_member boolean;
  is_moderator boolean;
  identity_changed boolean;
BEGIN
  identity_changed := (NEW.legal_name, NEW.business_type, NEW.commercial_name)
    IS DISTINCT FROM (OLD.legal_name, OLD.business_type, OLD.commercial_name);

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
$function$;
CREATE OR REPLACE FUNCTION public.guard_offer_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Offer versions cannot be changed';
END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_selection_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'purchase_outcome' - 'outcome_at') <> (to_jsonb(OLD) - 'purchase_outcome' - 'outcome_at') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'A selection cannot be changed';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_submitted_items()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  item public.request_items%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN item := NEW; ELSE item := OLD; END IF;
  IF EXISTS (SELECT 1 FROM public.request_revisions
             WHERE request_id = item.request_id AND revision_no = item.revision_no AND submitted_at IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM public.request_revisions
             WHERE request_id = NEW.request_id AND revision_no = NEW.revision_no AND submitted_at IS NOT NULL)) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Submitted revisions do not change';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.guard_submitted_revision()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF OLD.submitted_at IS NULL THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    IF (NEW.request_id, NEW.revision_no, NEW.title, NEW.description, NEW.needed_by, NEW.offers_due_at, NEW.budget_minor,
        NEW.budget_visible, NEW.payment_terms, NEW.vat_required, NEW.delivery_mode, NEW.partial_allowed, NEW.created_by,
        NEW.created_at) IS NOT DISTINCT FROM
       (OLD.request_id, OLD.revision_no, OLD.title, OLD.description, OLD.needed_by, OLD.offers_due_at, OLD.budget_minor,
        OLD.budget_visible, OLD.payment_terms, OLD.vat_required, OLD.delivery_mode, OLD.partial_allowed, OLD.created_by,
        OLD.created_at) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Submitted revisions do not change';
END;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_company_reports()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'requestId', r.request_id, 'publicNo', p.public_no,
      'offerId', r.offer_id, 'category', r.category, 'status', r.status, 'createdAt', r.created_at, 'decidedAt', r.decided_at)
      ORDER BY r.created_at DESC), '[]'::jsonb)
    FROM (SELECT * FROM public.abuse_reports WHERE reporter_company_id = company ORDER BY created_at DESC LIMIT 200) AS r
    JOIN public.purchase_requests p ON p.id = r.request_id);
END;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_company_reviews()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  RETURN public.rfq_company_rating(company) || jsonb_build_object('items', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'rating', v.rating, 'body', v.body, 'side', v.side,
        'requestNo', p.public_no, 'createdAt', v.created_at) ORDER BY v.created_at DESC), '[]'::jsonb)
    FROM (SELECT * FROM public.company_reviews WHERE subject_company_id = company AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 200) v
    JOIN public.purchase_requests p ON p.id = v.request_id));
END;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_decide_report(report uuid, decision text, reason text, block_company boolean, hide_offer boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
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
  IF hide_offer AND found_report.offer_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'hideOffer';
  END IF;
  UPDATE public.abuse_reports SET status = CASE WHEN decision = 'resolve' THEN 'resolved' ELSE 'dismissed' END,
    decision_reason = btrim(reason), decided_by = moderator, decided_at = statement_timestamp()
  WHERE id = report;
  IF hide_offer THEN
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
$function$;
CREATE OR REPLACE FUNCTION public.rfq_file_report(form jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  report public.abuse_reports%ROWTYPE;
  found_offer public.offers%ROWTYPE;
  found_request public.purchase_requests%ROWTYPE;
  existing uuid;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  IF form IS NULL OR jsonb_typeof(form) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  report.category := public.rfq_form_choice(form, 'category', ARRAY['spam', 'fraud', 'contacts', 'inappropriate', 'fake', 'other'], NULL);
  IF report.category IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'category';
  END IF;
  IF jsonb_typeof(form->'details') IS DISTINCT FROM 'string' OR char_length(btrim(form->>'details')) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'details';
  END IF;
  report.details := btrim(form->>'details');
  IF (form ? 'offerId') = (form ? 'requestId') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'target';
  END IF;
  IF form ? 'offerId' THEN
    IF jsonb_typeof(form->'offerId') <> 'string' OR pg_input_is_valid(form->>'offerId', 'uuid') IS NOT TRUE THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'offerId';
    END IF;
    -- Only the buyer of the request sees the offer.
    SELECT o.* INTO found_offer FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
    WHERE o.id = (form->>'offerId')::uuid AND p.buyer_company_id = company AND o.status <> 'withdrawn';
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found';
    END IF;
    report.offer_id := found_offer.id;
    report.request_id := found_offer.request_id;
    report.subject_company_id := found_offer.supplier_company_id;
  ELSE
    IF jsonb_typeof(form->'requestId') <> 'string' OR pg_input_is_valid(form->>'requestId', 'uuid') IS NOT TRUE THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'requestId';
    END IF;
    SELECT * INTO found_request FROM public.purchase_requests WHERE id = (form->>'requestId')::uuid;
    -- A supplier that can see the open request now, or that answered it.
    IF NOT FOUND OR found_request.buyer_company_id = company OR NOT (
         (found_request.status = 'open' AND public.rfq_supplier_can_see(company, found_request))
         OR EXISTS (SELECT 1 FROM public.offers WHERE request_id = found_request.id AND supplier_company_id = company)) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
    END IF;
    report.request_id := found_request.id;
    report.subject_company_id := found_request.buyer_company_id;
  END IF;
  SELECT id INTO existing FROM public.abuse_reports
  WHERE reporter_company_id = company AND request_id = report.request_id
    AND coalesce(offer_id, request_id) = coalesce(report.offer_id, report.request_id) AND status = 'open';
  IF FOUND THEN
    RETURN jsonb_build_object('id', existing, 'status', 'open', 'created', false);
  END IF;
  IF (SELECT count(*) FROM public.abuse_reports WHERE reporter_company_id = company
      AND created_at > statement_timestamp() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Too many reports today';
  END IF;
  INSERT INTO public.abuse_reports (reporter_company_id, reporter_user_id, subject_company_id, request_id, offer_id, category, details)
  VALUES (company, actor, report.subject_company_id, report.request_id, report.offer_id, report.category, report.details)
  RETURNING * INTO report;
  RETURN jsonb_build_object('id', report.id, 'status', report.status, 'created', true);
END;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_report_queue(state text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  moderator uuid := public.rfq_require_moderator();
BEGIN
  IF state IS NULL OR state NOT IN ('open', 'resolved', 'dismissed') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'status';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'category', r.category, 'details', r.details, 'status', r.status, 'createdAt', r.created_at,
      'decisionReason', r.decision_reason, 'decidedAt', r.decided_at,
      'target', CASE WHEN r.offer_id IS NULL THEN 'request' ELSE 'offer' END, 'requestId', r.request_id,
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
$function$;
CREATE OR REPLACE FUNCTION public.rfq_request_reviews(request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'subjectCompanyId', p.subject, 'subjectName', coalesce(c.commercial_name, c.legal_name), 'side', p.side,
      'review', (SELECT jsonb_build_object('id', v.id, 'rating', v.rating, 'body', v.body, 'createdAt', v.created_at, 'hidden', v.hidden_at IS NOT NULL)
        FROM public.company_reviews v WHERE v.request_id = request AND v.author_company_id = company AND v.subject_company_id = p.subject)
    ) ORDER BY c.legal_name, p.subject), '[]'::jsonb)
    FROM public.rfq_review_counterparties(request, company) p JOIN public.companies c ON c.id = p.subject);
END;
$function$;
REVOKE ALL ON FUNCTION public.consent_withdraw(uuid) FROM PUBLIC, smpl_app; GRANT EXECUTE ON FUNCTION public.consent_withdraw(uuid) TO smpl_app;
