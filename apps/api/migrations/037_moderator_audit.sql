ALTER TABLE moderator_factors ADD COLUMN setup_source text
  CHECK (setup_source IS NULL OR (setup_source IN ('enrollment', 'recovery') AND setup_session_hash IS NOT NULL));
GRANT UPDATE (setup_source) ON moderator_factors TO smpl_app;

CREATE TABLE moderator_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_user_id uuid,
  actor_db_role name,
  action text NOT NULL,
  target_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('succeeded', 'unchanged', 'denied', 'failed')),
  CHECK ((actor_user_id IS NULL) <> (actor_db_role IS NULL)),
  CHECK (
    (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'mfa_invite'))
    OR (actor_user_id IS NOT NULL AND action IN (
      'mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed',
      'mfa_recovery_started', 'mfa_recovery_completed', 'mfa_verify',
      'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment'
    ))
  )
);
CREATE INDEX moderator_audit_time_idx ON moderator_audit (occurred_at DESC, id DESC);
CREATE INDEX moderator_audit_actor_idx ON moderator_audit (actor_user_id, occurred_at DESC);
CREATE INDEX moderator_audit_target_idx ON moderator_audit (target_id, occurred_at DESC);
REVOKE ALL ON moderator_audit FROM PUBLIC, smpl_app;

CREATE FUNCTION write_moderator_audit(event_action text, event_outcome text, event_target uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.moderator_audit (actor_user_id, action, target_id, outcome)
  VALUES (nullif(current_setting('smpl.user_id', true), '')::uuid, event_action, event_target, event_outcome);
$$;
REVOKE ALL ON FUNCTION write_moderator_audit(text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION write_moderator_audit(text, text, uuid) TO smpl_app;

CREATE FUNCTION audit_moderator_role_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.moderator_audit (actor_db_role, action, target_id, outcome)
    VALUES (session_user, 'role_grant', NEW.user_id, 'succeeded');
  ELSE
    INSERT INTO public.moderator_audit (actor_db_role, action, target_id, outcome)
    VALUES (session_user, 'role_revoke', OLD.user_id, 'succeeded');
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION audit_company_moderation_decision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_setting('smpl.moderation', true) = 'on' AND public.moderator_mfa_active() THEN
    PERFORM public.write_moderator_audit(
      CASE NEW.verification_status WHEN 'approved' THEN 'company_approve' ELSE 'company_reject' END,
      'succeeded', NEW.id);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER audit_moderator_role AFTER INSERT OR DELETE ON platform_moderators
  FOR EACH ROW EXECUTE FUNCTION audit_moderator_role_change();
CREATE TRIGGER audit_company_moderation AFTER UPDATE OF verification_status ON companies
  FOR EACH ROW WHEN (OLD.verification_status = 'pending' AND NEW.verification_status IN ('approved', 'rejected'))
  EXECUTE FUNCTION audit_company_moderation_decision();
REVOKE ALL ON FUNCTION audit_moderator_role_change(), audit_company_moderation_decision() FROM PUBLIC, smpl_app;

CREATE OR REPLACE FUNCTION verify_company_subscription_payment(payment_reference text, amount numeric, bank_date date)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  result jsonb;
BEGIN
  IF NOT public.moderator_mfa_active() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM087', MESSAGE = 'Moderator second factor required';
  END IF;
  result := public.verify_company_subscription_payment_verified(payment_reference, amount, bank_date);
  PERFORM public.write_moderator_audit('subscription_payment', 'succeeded',
    nullif(current_setting('smpl.company_id', true), '')::uuid);
  RETURN result;
END;
$$;
