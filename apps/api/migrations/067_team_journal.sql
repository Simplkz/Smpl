-- M8 security review (ADR-0003, threat T4 "who changed a role or the owner"): every change of a company's team is
-- written to a journal that nobody edits, and the owner and admins read it. The journal keeps ids, roles and the
-- time, never an email: the email is read from the account when shown, so a deleted account shows as deleted.
-- Also: a company left without people keeps no contact person (their name and phone are personal data).
-- Rollback: migrations/rollback/067_team_journal.down.sql.

CREATE TABLE company_team_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id),
  action text NOT NULL CHECK (action IN ('joined', 'role_changed', 'removed', 'left', 'invited', 'invitation_revoked')),
  target_user_id uuid REFERENCES users(id),
  old_role text,
  new_role text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX company_team_events_company ON company_team_events (company_id, occurred_at DESC);
ALTER TABLE company_team_events ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON company_team_events FROM PUBLIC, smpl_app;
-- Written only by the trigger below and read only by rfq_company_team_events(); both open it for themselves.
CREATE POLICY company_team_events_journal ON company_team_events TO CURRENT_USER
  USING (current_setting('smpl.team_journal', true) = 'on') WITH CHECK (current_setting('smpl.team_journal', true) = 'on');

CREATE FUNCTION company_team_journal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.team_journal = 'on'
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
BEGIN
  IF TG_TABLE_NAME = 'company_members' THEN
    IF TG_OP = 'INSERT' THEN
      INSERT INTO public.company_team_events (company_id, actor_id, action, target_user_id, new_role)
      VALUES (NEW.company_id, coalesce(actor, NEW.user_id), 'joined', NEW.user_id, NEW.role);
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.role IS DISTINCT FROM OLD.role THEN
        INSERT INTO public.company_team_events (company_id, actor_id, action, target_user_id, old_role, new_role)
        VALUES (NEW.company_id, actor, 'role_changed', NEW.user_id, OLD.role, NEW.role);
      END IF;
    ELSE
      -- A company being deleted takes its journal with it; nothing to write then.
      IF EXISTS (SELECT 1 FROM public.companies WHERE id = OLD.company_id) THEN
        INSERT INTO public.company_team_events (company_id, actor_id, action, target_user_id, old_role)
        VALUES (OLD.company_id, actor, CASE WHEN actor = OLD.user_id THEN 'left' ELSE 'removed' END, OLD.user_id, OLD.role);
      END IF;
    END IF;
  ELSE
    IF TG_OP = 'INSERT' THEN
      INSERT INTO public.company_team_events (company_id, actor_id, action, new_role)
      VALUES (NEW.company_id, actor, 'invited', NEW.role);
    ELSIF NEW.revoked_at IS NOT NULL AND OLD.revoked_at IS NULL AND actor IS DISTINCT FROM NULL
          AND EXISTS (SELECT 1 FROM public.company_members WHERE company_id = NEW.company_id AND user_id = actor) THEN
      -- Only a revocation by a member of the company; a replaced or deleted-account invitation is not a decision.
      INSERT INTO public.company_team_events (company_id, actor_id, action, old_role)
      VALUES (NEW.company_id, actor, 'invitation_revoked', NEW.role);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION company_team_journal() FROM PUBLIC;
CREATE TRIGGER company_members_journal AFTER INSERT OR UPDATE OF role OR DELETE ON company_members
  FOR EACH ROW EXECUTE FUNCTION company_team_journal();
CREATE TRIGGER company_invitations_journal AFTER INSERT OR UPDATE OF revoked_at ON company_invitations
  FOR EACH ROW EXECUTE FUNCTION company_team_journal();

-- The last 200 changes, for the owner and admins.
CREATE FUNCTION rfq_company_team_events() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.team_journal = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'members');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('action', e.action, 'at', e.occurred_at,
      'actor', CASE WHEN a.deleted_at IS NULL THEN a.email END, 'actorDeleted', a.deleted_at IS NOT NULL,
      'target', CASE WHEN t.deleted_at IS NULL THEN t.email END, 'targetDeleted', t.deleted_at IS NOT NULL,
      'oldRole', e.old_role, 'newRole', e.new_role) ORDER BY e.occurred_at DESC, e.id DESC), '[]'::jsonb)
    FROM (SELECT * FROM public.company_team_events WHERE company_id = company ORDER BY occurred_at DESC, id DESC LIMIT 200) e
    LEFT JOIN public.users a ON a.id = e.actor_id
    LEFT JOIN public.users t ON t.id = e.target_user_id);
END;
$$;
REVOKE ALL ON FUNCTION rfq_company_team_events() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_company_team_events() TO smpl_app;

-- Deleting an account also clears the contact person of every company it leaves empty.
CREATE OR REPLACE FUNCTION account_delete() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
SET smpl.account_delete = 'on'
AS $$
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
$$;

-- Periods [hypothesis, lawyer]: as in 066, plus the team journal - 24 months.
CREATE OR REPLACE FUNCTION prune_personal_data() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.risk = 'on'
SET smpl.team_journal = 'on'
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
  DELETE FROM public.company_team_events WHERE id IN (
    SELECT id FROM public.company_team_events WHERE occurred_at < now() - interval '24 months' LIMIT 1000);
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  RETURN total;
END;
$$;
