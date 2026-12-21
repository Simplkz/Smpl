-- M6 (ADR-0003): risk rules, a moderator queue and appeals against a block.
-- A risk signal is only a reason for a human check: nothing is blocked automatically. Signals keep counts, not texts
-- or personal data. Appeals: a company owner or admin asks to lift a block once per block; the moderator decides with
-- a reason. Rollback: migrations/rollback/065_risk_appeals.down.sql.

CREATE TABLE risk_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  rule text NOT NULL CHECK (rule IN ('request_burst', 'offer_burst', 'duplicate_title', 'report_cluster',
    'company_burst', 'passkey_clone')),
  score integer NOT NULL CHECK (score BETWEEN 1 AND 100),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object' AND octet_length(evidence::text) <= 500),
  window_key text NOT NULL CHECK (char_length(window_key) BETWEEN 1 AND 80),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'confirmed')),
  decided_by uuid REFERENCES users (id),
  decided_at timestamptz,
  decision_reason text CHECK (char_length(decision_reason) BETWEEN 3 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule, company_id, window_key),
  CHECK ((status = 'open') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL)
    AND (decided_at IS NULL) = (decision_reason IS NULL))
);
CREATE INDEX risk_signals_open ON risk_signals (status, score DESC, created_at);

CREATE TABLE block_appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  block_id bigint NOT NULL UNIQUE REFERENCES company_blocks (id),
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  filed_by uuid NOT NULL REFERENCES users (id),
  text text NOT NULL CHECK (char_length(text) BETWEEN 20 AND 2000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'lifted', 'kept')),
  decided_by uuid REFERENCES users (id),
  decided_at timestamptz,
  decision_reason text CHECK (char_length(decision_reason) BETWEEN 3 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'open') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL)
    AND (decided_at IS NULL) = (decision_reason IS NULL))
);

ALTER TABLE risk_signals ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE block_appeals ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON risk_signals, block_appeals FROM PUBLIC, smpl_app;
-- Reached only through the functions below, which run as the owner and switch smpl.risk on for their own duration
-- (SET on the function); the tables they read across companies get a read under the same switch.
CREATE POLICY risk_signals_owner ON risk_signals TO CURRENT_USER
  USING (current_setting('smpl.risk', true) = 'on') WITH CHECK (current_setting('smpl.risk', true) = 'on');
CREATE POLICY block_appeals_owner ON block_appeals TO CURRENT_USER
  USING (current_setting('smpl.risk', true) = 'on') WITH CHECK (current_setting('smpl.risk', true) = 'on');
CREATE POLICY security_events_risk ON security_events FOR SELECT TO CURRENT_USER USING (current_setting('smpl.risk', true) = 'on');
CREATE POLICY company_members_risk ON company_members FOR SELECT TO CURRENT_USER USING (current_setting('smpl.risk', true) = 'on');
CREATE POLICY companies_risk ON companies FOR SELECT TO CURRENT_USER USING (current_setting('smpl.risk', true) = 'on');

-- ---------- rules ----------
-- Thresholds are deliberately plain; each signal is one row per company, rule and time window (a rescan adds nothing).
CREATE FUNCTION rfq_risk_scan() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.risk = 'on'
AS $$
DECLARE
  added integer := 0;
  n integer;
BEGIN
  -- Many publications in one hour (the daily quota of 059 stops volume; this flags the pattern).
  INSERT INTO public.risk_signals (company_id, rule, score, evidence, window_key)
  SELECT p.buyer_company_id, 'request_burst', 40, jsonb_build_object('requests', count(*)),
    to_char(date_trunc('hour', now()), 'YYYY-MM-DD"T"HH24')
  FROM public.request_events e JOIN public.purchase_requests p ON p.id = e.request_id
  WHERE e.action = 'submitted' AND e.occurred_at > now() - interval '1 hour'
  GROUP BY p.buyer_company_id HAVING count(*) >= 5
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; added := added + n;

  -- Offers to many requests in one hour.
  INSERT INTO public.risk_signals (company_id, rule, score, evidence, window_key)
  SELECT o.supplier_company_id, 'offer_burst', 40, jsonb_build_object('requests', count(DISTINCT o.request_id)),
    to_char(date_trunc('hour', now()), 'YYYY-MM-DD"T"HH24')
  FROM public.offer_versions v JOIN public.offers o ON o.id = v.offer_id
  WHERE v.created_at > now() - interval '1 hour'
  GROUP BY o.supplier_company_id HAVING count(DISTINCT o.request_id) >= 20
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; added := added + n;

  -- The same request title from different companies within a week (copied spam).
  INSERT INTO public.risk_signals (company_id, rule, score, evidence, window_key)
  SELECT DISTINCT p.buyer_company_id, 'duplicate_title', 30, jsonb_build_object('companies', d.companies),
    left(md5(d.title_key), 16) || ':' || to_char(date_trunc('week', now()), 'YYYY-MM-DD')
  FROM (
    SELECT lower(regexp_replace(btrim(r.title), '\s+', ' ', 'g')) AS title_key, count(DISTINCT p.buyer_company_id) AS companies
    FROM public.request_revisions r JOIN public.purchase_requests p ON p.id = r.request_id
    WHERE r.submitted_at > now() - interval '7 days'
    GROUP BY 1 HAVING count(DISTINCT p.buyer_company_id) >= 2
  ) AS d
  JOIN public.request_revisions r ON lower(regexp_replace(btrim(r.title), '\s+', ' ', 'g')) = d.title_key
    AND r.submitted_at > now() - interval '7 days'
  JOIN public.purchase_requests p ON p.id = r.request_id
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; added := added + n;

  -- Open reports from three or more different companies.
  INSERT INTO public.risk_signals (company_id, rule, score, evidence, window_key)
  SELECT subject_company_id, 'report_cluster', 50, jsonb_build_object('reporters', count(DISTINCT reporter_company_id)),
    'open:' || count(DISTINCT reporter_company_id)
  FROM public.abuse_reports WHERE status = 'open'
  GROUP BY subject_company_id HAVING count(DISTINCT reporter_company_id) >= 3
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; added := added + n;

  -- One person creating three or more companies in a day.
  INSERT INTO public.risk_signals (company_id, rule, score, evidence, window_key)
  SELECT c.id, 'company_burst', 30, jsonb_build_object('companies', b.companies), to_char(now(), 'YYYY-MM-DD')
  FROM (
    SELECT m.user_id, count(*) AS companies FROM public.company_members m JOIN public.companies c ON c.id = m.company_id
    WHERE m.role = 'owner' AND c.created_at > now() - interval '24 hours'
    GROUP BY m.user_id HAVING count(*) >= 3
  ) AS b
  JOIN public.company_members m ON m.user_id = b.user_id AND m.role = 'owner'
  JOIN public.companies c ON c.id = m.company_id AND c.created_at > now() - interval '24 hours'
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; added := added + n;

  -- A refused sign-in with a copied passkey (M2) by a member of the company.
  INSERT INTO public.risk_signals (company_id, rule, score, evidence, window_key)
  SELECT m.company_id, 'passkey_clone', 60, jsonb_build_object('events', count(*)), to_char(now(), 'YYYY-MM-DD')
  FROM public.security_events s JOIN public.company_members m ON m.user_id = s.user_id
  WHERE s.kind = 'passkey_clone_suspected' AND s.created_at > now() - interval '7 days'
  GROUP BY m.company_id
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; added := added + n;
  RETURN added;
END;
$$;
REVOKE ALL ON FUNCTION rfq_risk_scan() FROM PUBLIC;

-- Moderator (2FA): scans, then lists open signals by company with the total score; never its own companies.
CREATE FUNCTION rfq_risk_queue() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.risk = 'on'
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
BEGIN
  PERFORM public.rfq_risk_scan();
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'rule', s.rule, 'score', s.score, 'evidence', s.evidence, 'createdAt', s.created_at,
      'company', jsonb_build_object('companyId', c.id, 'legalName', c.legal_name, 'verified', c.verification_status = 'approved',
        'blocked', public.rfq_company_blocked(c.id),
        'totalScore', (SELECT least(100, sum(x.score))::int FROM public.risk_signals x WHERE x.company_id = c.id AND x.status = 'open')))
      ORDER BY (SELECT sum(x.score) FROM public.risk_signals x WHERE x.company_id = c.id AND x.status = 'open') DESC, s.created_at), '[]'::jsonb)
    FROM public.risk_signals s JOIN public.companies c ON c.id = s.company_id
    WHERE s.status = 'open'
      AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = s.company_id AND m.user_id = moderator));
END;
$$;
REVOKE ALL ON FUNCTION rfq_risk_queue() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_risk_queue() TO smpl_app;

-- dismiss: nothing wrong; confirm: the moderator saw abuse and may block the company in the same step.
CREATE FUNCTION rfq_decide_risk(signal uuid, decision text, reason text, block_company boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.risk = 'on'
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  found_signal public.risk_signals;
  blocked text;
BEGIN
  IF decision IS NULL OR decision NOT IN ('dismiss', 'confirm') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision';
  END IF;
  IF reason IS NULL OR char_length(btrim(reason)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  SELECT * INTO found_signal FROM public.risk_signals WHERE id = signal FOR UPDATE;
  IF found_signal.id IS NULL OR found_signal.status <> 'open' OR EXISTS (
      SELECT 1 FROM public.company_members WHERE company_id = found_signal.company_id AND user_id = moderator) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Signal not found';
  END IF;
  IF decision = 'dismiss' AND block_company THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'blockCompany';
  END IF;
  UPDATE public.risk_signals SET status = CASE WHEN decision = 'dismiss' THEN 'dismissed' ELSE 'confirmed' END,
    decided_by = moderator, decided_at = now(), decision_reason = btrim(reason)
  WHERE id = signal;
  IF block_company THEN
    blocked := public.rfq_apply_block(found_signal.company_id, reason, NULL);
  END IF;
  RETURN jsonb_build_object('id', signal, 'companyId', found_signal.company_id,
    'status', CASE WHEN decision = 'dismiss' THEN 'dismissed' ELSE 'confirmed' END, 'companyBlocked', blocked);
END;
$$;
REVOKE ALL ON FUNCTION rfq_decide_risk(uuid, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_decide_risk(uuid, text, text, boolean) TO smpl_app;

-- ---------- appeals ----------
-- The company sees its block (reason, date) and its appeals; works while blocked, since it is the way out.
CREATE FUNCTION rfq_company_block_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.risk = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'read');
  active public.company_blocks;
BEGIN
  SELECT * INTO active FROM public.company_blocks WHERE company_id = company AND lifted_at IS NULL;
  RETURN jsonb_build_object(
    'blocked', active.id IS NOT NULL,
    'reason', active.reason, 'blockedAt', active.blocked_at,
    'canAppeal', active.id IS NOT NULL AND public.rfq_role_allows(my_role, 'members')
      AND NOT EXISTS (SELECT 1 FROM public.block_appeals a WHERE a.block_id = active.id),
    'appeals', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'status', a.status, 'text', a.text,
        'createdAt', a.created_at, 'decidedAt', a.decided_at, 'decisionReason', a.decision_reason) ORDER BY a.created_at DESC), '[]'::jsonb)
      FROM public.block_appeals a WHERE a.company_id = company));
END;
$$;
REVOKE ALL ON FUNCTION rfq_company_block_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_company_block_status() TO smpl_app;

CREATE FUNCTION rfq_file_appeal(appeal_text text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.risk = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'members');
  active public.company_blocks;
  created public.block_appeals;
BEGIN
  IF appeal_text IS NULL OR char_length(btrim(appeal_text)) NOT BETWEEN 20 AND 2000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'text';
  END IF;
  SELECT * INTO active FROM public.company_blocks WHERE company_id = company AND lifted_at IS NULL FOR UPDATE;
  IF active.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The company is not blocked';
  END IF;
  IF EXISTS (SELECT 1 FROM public.block_appeals WHERE block_id = active.id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'An appeal was already filed';
  END IF;
  INSERT INTO public.block_appeals (block_id, company_id, filed_by, text) VALUES (active.id, company, me, btrim(appeal_text))
  RETURNING * INTO created;
  RETURN jsonb_build_object('id', created.id, 'status', created.status, 'createdAt', created.created_at);
END;
$$;
REVOKE ALL ON FUNCTION rfq_file_appeal(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_file_appeal(text) TO smpl_app;

CREATE FUNCTION rfq_appeal_queue() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.risk = 'on'
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'text', a.text, 'createdAt', a.created_at,
      'block', jsonb_build_object('reason', b.reason, 'blockedAt', b.blocked_at),
      'company', jsonb_build_object('companyId', c.id, 'legalName', c.legal_name)) ORDER BY a.created_at), '[]'::jsonb)
    FROM public.block_appeals a JOIN public.company_blocks b ON b.id = a.block_id JOIN public.companies c ON c.id = a.company_id
    WHERE a.status = 'open'
      AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = a.company_id AND m.user_id = moderator));
END;
$$;
REVOKE ALL ON FUNCTION rfq_appeal_queue() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_appeal_queue() TO smpl_app;

-- lift: the block ends with the moderator's reason; keep: the block stays, the reason is shown to the company.
CREATE FUNCTION rfq_decide_appeal(appeal uuid, decision text, decision_text text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.risk = 'on'
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  found_appeal public.block_appeals;
BEGIN
  IF decision IS NULL OR decision NOT IN ('lift', 'keep') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision';
  END IF;
  IF decision_text IS NULL OR char_length(btrim(decision_text)) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  SELECT * INTO found_appeal FROM public.block_appeals WHERE id = appeal FOR UPDATE;
  IF found_appeal.id IS NULL OR found_appeal.status <> 'open' OR EXISTS (
      SELECT 1 FROM public.company_members WHERE company_id = found_appeal.company_id AND user_id = moderator) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Appeal not found';
  END IF;
  UPDATE public.block_appeals SET status = CASE WHEN decision = 'lift' THEN 'lifted' ELSE 'kept' END,
    decided_by = moderator, decided_at = now(), decision_reason = btrim(decision_text)
  WHERE id = appeal;
  IF decision = 'lift' THEN
    UPDATE public.company_blocks SET lifted_at = statement_timestamp(), lifted_by = moderator, lift_reason = btrim(decision_text)
    WHERE id = found_appeal.block_id AND lifted_at IS NULL;
  END IF;
  RETURN jsonb_build_object('id', appeal, 'companyId', found_appeal.company_id,
    'status', CASE WHEN decision = 'lift' THEN 'lifted' ELSE 'kept' END);
END;
$$;
REVOKE ALL ON FUNCTION rfq_decide_appeal(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_decide_appeal(uuid, text, text) TO smpl_app;

ALTER TABLE moderator_audit DROP CONSTRAINT moderator_audit_action_check;
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK (
  (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'auditor_grant', 'auditor_revoke', 'mfa_invite'))
  OR (actor_user_id IS NOT NULL AND action IN (
    'mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed', 'mfa_recovery_started', 'mfa_recovery_completed',
    'mfa_verify', 'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment',
    'review_queue', 'review_decision', 'question_queue', 'question_decision', 'claim_queue', 'claim_decision',
    'request_queue', 'request_approve', 'request_reject', 'request_open_list', 'request_candidates', 'request_invite',
    'report_queue', 'report_decision', 'company_block', 'company_unblock', 'offer_view', 'metrics_view',
    'risk_queue', 'risk_decision', 'appeal_queue', 'appeal_decision'
  ))
);
