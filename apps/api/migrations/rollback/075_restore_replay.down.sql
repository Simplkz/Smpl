-- Rollback of 075_restore_replay.sql: the list keeps deletions only, as in 074.
-- Save the list first (privacy-cli tombstones export): after this a restored copy would bring withdrawn permissions back.
DROP TRIGGER user_consents_ended ON user_consents;
DROP TRIGGER contact_roles_ended ON contact_roles;
DROP TRIGGER disclosures_ended ON disclosures;
DROP FUNCTION record_ended_permission();
DELETE FROM deletion_tombstones WHERE subject_kind IN ('contact_role', 'consent', 'disclosure');
ALTER TABLE deletion_tombstones DROP CONSTRAINT deletion_tombstones_subject_kind_check;
ALTER TABLE deletion_tombstones ADD CONSTRAINT deletion_tombstones_subject_kind_check CHECK (subject_kind IN ('user', 'company', 'request'));
CREATE OR REPLACE FUNCTION tombstone_replay(kind text, subject uuid) RETURNS boolean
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
CREATE OR REPLACE FUNCTION consent_withdraw(consent uuid, session uuid) RETURNS jsonb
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
