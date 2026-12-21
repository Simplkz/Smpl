-- M7 (ADR-0003): a person deletes their account; an owner hands the company over first; personal data is pruned
-- on fixed periods. Periods are a hypothesis until the lawyer sets them (docs/DATA_MINIMIZATION.md).
-- Deletion de-identifies the person at once: the email is replaced, the password and every way in are removed, the
-- person leaves every company. Business records of companies (requests, offers, selections, the audit) stay and
-- point to the de-identified id, so nobody can tell who it was from the platform alone.
-- Rollback: migrations/rollback/066_account_deletion.down.sql (de-identified accounts stay de-identified).

ALTER TABLE users ADD COLUMN deleted_at timestamptz;

-- The owner hands the company to another member, who becomes the owner; the former owner becomes an admin.
CREATE FUNCTION rfq_transfer_ownership(new_owner uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'read');
BEGIN
  IF my_role <> 'owner' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the owner hands the company over';
  END IF;
  IF new_owner IS NULL OR new_owner = me
     OR NOT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company AND user_id = new_owner) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Member not found';
  END IF;
  UPDATE public.company_members SET role = 'admin' WHERE company_id = company AND user_id = me;
  UPDATE public.company_members SET role = 'owner' WHERE company_id = company AND user_id = new_owner;
END;
$$;
REVOKE ALL ON FUNCTION rfq_transfer_ownership(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_transfer_ownership(uuid) TO smpl_app;

-- What stops a deletion, so the page can say what to do first. A company never loses its last owner while others
-- work in it, and a company left without people has no live request or offer that others wait for.
CREATE FUNCTION account_deletion_blockers() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
BEGIN
  IF me IS NULL OR NOT EXISTS (SELECT 1 FROM public.users WHERE id = me AND deleted_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Account not found';
  END IF;
  RETURN jsonb_build_object(
    'staff', EXISTS (SELECT 1 FROM public.platform_moderators WHERE user_id = me)
      OR EXISTS (SELECT 1 FROM public.platform_auditors WHERE user_id = me),
    'ownerWithMembers', (SELECT coalesce(jsonb_agg(jsonb_build_object('companyId', c.id,
        'name', coalesce(c.commercial_name, c.legal_name)) ORDER BY c.created_at), '[]'::jsonb)
      FROM public.company_members m JOIN public.companies c ON c.id = m.company_id
      WHERE m.user_id = me AND m.role = 'owner'
        AND EXISTS (SELECT 1 FROM public.company_members x WHERE x.company_id = m.company_id AND x.user_id <> me)),
    'liveWork', (SELECT coalesce(jsonb_agg(jsonb_build_object('companyId', c.id,
        'name', coalesce(c.commercial_name, c.legal_name)) ORDER BY c.created_at), '[]'::jsonb)
      FROM public.company_members m JOIN public.companies c ON c.id = m.company_id
      WHERE m.user_id = me
        AND NOT EXISTS (SELECT 1 FROM public.company_members x WHERE x.company_id = m.company_id AND x.user_id <> me)
        AND (EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.buyer_company_id = c.id
                     AND p.status IN ('pending_moderation', 'open'))
          OR EXISTS (SELECT 1 FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
                     WHERE o.supplier_company_id = c.id AND o.status = 'active' AND p.status = 'open'))));
END;
$$;
REVOKE ALL ON FUNCTION account_deletion_blockers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_deletion_blockers() TO smpl_app;

-- The person's own traces that are not business records: every way in, settings, notifications, their security
-- events, invitations addressed to them. RLS forces these tables for the owner too, so the function opens them only
-- for itself (smpl.account_delete, reset when it returns).
CREATE POLICY passkey_credentials_delete ON passkey_credentials FOR ALL TO CURRENT_USER
  USING (current_setting('smpl.account_delete', true) = 'on');
CREATE POLICY security_events_delete ON security_events FOR ALL TO CURRENT_USER
  USING (current_setting('smpl.account_delete', true) = 'on');

CREATE FUNCTION account_delete() RETURNS void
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
REVOKE ALL ON FUNCTION account_delete() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION account_delete() TO smpl_app;

-- Periods [hypothesis, lawyer]: used, revoked or expired invitations - 30 days; decided risk signals - 12 months;
-- decided appeals - 24 months after the decision. Security events stay at 12 months (063).
CREATE FUNCTION prune_personal_data() RETURNS integer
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
REVOKE ALL ON FUNCTION prune_personal_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_personal_data() TO smpl_app;
