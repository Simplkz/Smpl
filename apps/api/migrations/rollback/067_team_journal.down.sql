-- Rollback of 067_team_journal.sql: run by hand with the owner role (psql -f). The journal is lost; contacts already
-- cleared stay cleared. account_delete and prune_personal_data go back to their 066 versions.
BEGIN;
DROP TRIGGER company_invitations_journal ON company_invitations;
DROP TRIGGER company_members_journal ON company_members;
DROP FUNCTION rfq_company_team_events();
DROP FUNCTION company_team_journal();
DROP TABLE company_team_events;
CREATE OR REPLACE FUNCTION account_delete() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
SET smpl.account_delete = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  blockers jsonb;
  old_email text;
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
  UPDATE public.users SET email = 'deleted-' || id::text || '@deleted.invalid', password_hash = 'deleted',
    deleted_at = now()
  WHERE id = me;
END;
$$;

CREATE OR REPLACE FUNCTION prune_personal_data() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.risk = 'on'
AS $$
DECLARE
  total integer := 0;
  n integer;
BEGIN
  DELETE FROM public.company_invitations WHERE id IN (
    SELECT id FROM public.company_invitations
    WHERE coalesce(accepted_at, revoked_at, expires_at) < now() - interval '30 days' LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM public.risk_signals WHERE id IN (
    SELECT id FROM public.risk_signals WHERE status <> 'open' AND decided_at < now() - interval '12 months' LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM public.block_appeals WHERE id IN (
    SELECT id FROM public.block_appeals WHERE status <> 'open' AND decided_at < now() - interval '24 months' LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  RETURN total;
END;
$$;

DELETE FROM smpl_schema_migrations WHERE version = '067_team_journal.sql';
COMMIT;
