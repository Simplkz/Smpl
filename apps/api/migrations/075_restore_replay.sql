-- TAP-054: what has to be repeated after a restore is more than deletions. A copy made before a withdrawal brings back the
-- permission and the open contacts, so ended consents, contact cards and disclosures go on the same list, identifiers only.
-- A closed company is closed again even when the copy still has people in it.
ALTER TABLE deletion_tombstones DROP CONSTRAINT deletion_tombstones_subject_kind_check;
ALTER TABLE deletion_tombstones ADD CONSTRAINT deletion_tombstones_subject_kind_check
  CHECK (subject_kind IN ('user', 'company', 'request', 'contact_role', 'consent', 'disclosure'));

CREATE FUNCTION record_ended_permission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES (TG_ARGV[0], NEW.id) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION record_ended_permission() FROM PUBLIC;
CREATE TRIGGER user_consents_ended AFTER UPDATE OF withdrawn_at ON user_consents FOR EACH ROW
  WHEN (OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL) EXECUTE FUNCTION record_ended_permission('consent');
CREATE TRIGGER contact_roles_ended AFTER UPDATE OF status ON contact_roles FOR EACH ROW
  WHEN (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL) EXECUTE FUNCTION record_ended_permission('contact_role');
CREATE TRIGGER disclosures_ended AFTER UPDATE OF status ON disclosures FOR EACH ROW
  WHEN (OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL) EXECUTE FUNCTION record_ended_permission('disclosure');

-- What ended before this migration and may still be open in a copy that is kept.
INSERT INTO deletion_tombstones (subject_kind, subject_id, deleted_at, expires_at)
SELECT kind, id, at, at + interval '30 days' FROM (
  SELECT 'consent' AS kind, id, withdrawn_at AS at FROM user_consents
  UNION ALL SELECT 'contact_role', id, ended_at FROM contact_roles
  UNION ALL SELECT 'disclosure', id, ended_at FROM disclosures) ended
WHERE at > now() - interval '30 days'
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION tombstone_replay(kind text, subject uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on' SET smpl.retention = 'on'
AS $$
DECLARE
  consent public.user_consents%ROWTYPE;
BEGIN
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES (kind, subject) ON CONFLICT DO NOTHING;
  IF kind = 'user' THEN
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = subject AND deleted_at IS NULL) THEN RETURN false; END IF;
    PERFORM public.account_wipe(subject);
  ELSIF kind = 'company' THEN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = subject AND legal_name <> public.company_neutral_name(subject)) THEN RETURN false; END IF;
    -- A company is closed when its last member has left: whoever the copy still has there had left as well.
    DELETE FROM public.company_members WHERE company_id = subject;
    PERFORM public.company_close(subject);
  ELSIF kind = 'request' THEN
    IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = subject) THEN RETURN false; END IF;
    PERFORM public.request_erase(subject);
  ELSIF kind = 'contact_role' THEN
    IF NOT EXISTS (SELECT 1 FROM public.contact_roles WHERE id = subject AND ended_at IS NULL) THEN RETURN false; END IF;
    PERFORM public.contact_role_end(subject, 'REVOKED', 'restored_copy');
  ELSIF kind = 'disclosure' THEN
    IF NOT EXISTS (SELECT 1 FROM public.disclosures WHERE id = subject AND ended_at IS NULL) THEN RETURN false; END IF;
    PERFORM public.disclosure_end(subject, 'REVOKED', 'restored_copy', NULL);
  ELSIF kind = 'consent' THEN
    UPDATE public.user_consents SET withdrawn_at = statement_timestamp(), withdrawn_by = user_id, withdraw_reason = 'restored_copy'
    WHERE id = subject AND withdrawn_at IS NULL RETURNING * INTO consent;
    IF consent.id IS NULL THEN RETURN false; END IF;
    -- Without the sign-up consent the account stays restricted, as consent_withdraw leaves it.
    IF consent.kind = 'signup' THEN
      UPDATE public.users SET restricted_at = coalesce(restricted_at, now()) WHERE id = consent.user_id AND deleted_at IS NULL;
    END IF;
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind';
  END IF;
  RETURN true;
END;
$$;

-- Found by the restore test: the consent of a contact person has no contact_role_id (the card is made in the same step),
-- so its withdrawal in "My consents" was always refused. The card is the person's current one in that company.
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
    SELECT r.id INTO card FROM public.contact_roles r WHERE r.user_id = me AND r.company_id = target.company_id AND r.status = 'CONFIRMED';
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
