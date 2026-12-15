CREATE TABLE platform_auditors (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform_auditors ENABLE ROW LEVEL SECURITY;
CREATE POLICY auditor_self_read ON platform_auditors FOR SELECT TO smpl_app
  USING (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
GRANT SELECT (user_id) ON platform_auditors TO smpl_app;

ALTER TABLE moderator_factors DROP CONSTRAINT moderator_factors_user_id_fkey,
  ADD FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE;

CREATE FUNCTION drop_inactive_privileged_factor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_moderators WHERE user_id = OLD.user_id)
     AND NOT EXISTS (SELECT 1 FROM public.platform_auditors WHERE user_id = OLD.user_id) THEN
    DELETE FROM public.moderator_factors WHERE user_id = OLD.user_id;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION drop_inactive_privileged_factor() FROM PUBLIC, smpl_app;
CREATE TRIGGER moderator_factor_on_revoke AFTER DELETE ON platform_moderators
  FOR EACH ROW EXECUTE FUNCTION drop_inactive_privileged_factor();
CREATE TRIGGER auditor_factor_on_revoke AFTER DELETE ON platform_auditors
  FOR EACH ROW EXECUTE FUNCTION drop_inactive_privileged_factor();

-- The action check is found by its content, not by name: databases migrated from the marketplace
-- branches (039-041 applied without 038) already renamed it to moderator_audit_action_check and
-- hold review, question and claim decisions, so those actions stay allowed. See 045.
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.moderator_audit'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%mfa_invite%'
  LOOP
    EXECUTE format('ALTER TABLE public.moderator_audit DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END
$$;
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK (
  (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'auditor_grant', 'auditor_revoke', 'mfa_invite'))
  OR (actor_user_id IS NOT NULL AND action IN (
    'mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed', 'mfa_recovery_started', 'mfa_recovery_completed',
    'mfa_verify', 'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment',
    'review_queue', 'review_decision', 'question_queue', 'question_decision', 'claim_queue', 'claim_decision'
  ))
);

CREATE FUNCTION audit_auditor_role_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.moderator_audit (actor_db_role, action, target_id, outcome)
    VALUES (session_user, 'auditor_grant', NEW.user_id, 'succeeded');
  ELSE
    INSERT INTO public.moderator_audit (actor_db_role, action, target_id, outcome)
    VALUES (session_user, 'auditor_revoke', OLD.user_id, 'succeeded');
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION audit_auditor_role_change() FROM PUBLIC, smpl_app;
CREATE TRIGGER audit_auditor_role AFTER INSERT OR DELETE ON platform_auditors
  FOR EACH ROW EXECUTE FUNCTION audit_auditor_role_change();

CREATE FUNCTION privileged_mfa_active() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.moderator_sessions m
    JOIN public.sessions s ON s.token_hash = m.token_hash AND s.user_id = m.user_id
    WHERE m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
      AND m.token_hash = decode(nullif(current_setting('smpl.moderator_session', true), ''), 'hex')
      AND s.expires_at > statement_timestamp() AND m.verified_at > statement_timestamp() - interval '8 hours'
  );
$$;
REVOKE ALL ON FUNCTION privileged_mfa_active() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION privileged_mfa_active() TO smpl_app;

CREATE OR REPLACE FUNCTION moderator_mfa_active() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.privileged_mfa_active() AND EXISTS (
    SELECT 1 FROM public.platform_moderators WHERE user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  );
$$;

CREATE FUNCTION auditor_mfa_active() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.privileged_mfa_active() AND EXISTS (
    SELECT 1 FROM public.platform_auditors WHERE user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  );
$$;
REVOKE ALL ON FUNCTION auditor_mfa_active() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auditor_mfa_active() TO smpl_app;

CREATE FUNCTION read_moderator_audit(
  date_from date, date_to date, actor_user uuid, actor_role text, event_action text, event_outcome text, before_id bigint
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT public.auditor_mfa_active() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM088', MESSAGE = 'Audit access requires an authenticated auditor';
  END IF;

  RETURN (
    WITH page AS MATERIALIZED (
      SELECT id, occurred_at, actor_user_id, actor_db_role, action, target_id, outcome
      FROM public.moderator_audit
      WHERE (date_from IS NULL OR occurred_at >= date_from::timestamp AT TIME ZONE 'Asia/Oral')
        AND (date_to IS NULL OR occurred_at < (date_to + 1)::timestamp AT TIME ZONE 'Asia/Oral')
        AND (actor_user IS NULL OR actor_user_id = actor_user)
        AND (actor_role IS NULL OR actor_db_role::text = actor_role)
        AND (event_action IS NULL OR action = event_action)
        AND (event_outcome IS NULL OR outcome = event_outcome)
        AND (before_id IS NULL OR id < before_id)
      ORDER BY id DESC LIMIT 51
    ), visible AS (SELECT * FROM page ORDER BY id DESC LIMIT 50)
    SELECT jsonb_build_object(
      'items', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id', id::text, 'occurredAt', occurred_at, 'actorUserId', actor_user_id,
          'actorDbRole', actor_db_role, 'action', action, 'targetId', target_id, 'outcome', outcome
        ) ORDER BY id DESC) FROM visible
      ), '[]'::jsonb),
      'nextCursor', CASE WHEN (SELECT count(*) FROM page) = 51 THEN (SELECT min(id)::text FROM visible) END
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION read_moderator_audit(date, date, uuid, text, text, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_moderator_audit(date, date, uuid, text, text, text, bigint) TO smpl_app;
