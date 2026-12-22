-- TAP-061: a copy of the database also forgets what a moderator decided after it was made. Hidden goods would be on sale again
-- and a blocked company would work again, so both go on the list that is repeated after a restore: numbers only, no reasons.
-- A decision that was taken back leaves the list.
ALTER TABLE deletion_tombstones DROP CONSTRAINT deletion_tombstones_subject_kind_check;
ALTER TABLE deletion_tombstones ADD CONSTRAINT deletion_tombstones_subject_kind_check
  CHECK (subject_kind IN ('user', 'company', 'request', 'contact_role', 'consent', 'disclosure', 'goods_hidden', 'company_block'));
-- Empty: repeated after a restore; who had decided is not on the list and must not be made up.
ALTER TABLE company_blocks ALTER COLUMN blocked_by DROP NOT NULL;

CREATE FUNCTION record_moderator_decision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  subject uuid;
  in_force boolean;
BEGIN
  IF TG_ARGV[0] = 'company_block' THEN subject := NEW.company_id; in_force := NEW.lifted_at IS NULL;
  ELSE subject := NEW.id; in_force := NEW.hidden_at IS NOT NULL; END IF;
  IF in_force THEN
    INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES (TG_ARGV[0], subject)
    ON CONFLICT (subject_kind, subject_id) DO UPDATE SET deleted_at = excluded.deleted_at, expires_at = excluded.expires_at;
  ELSE
    DELETE FROM public.deletion_tombstones WHERE subject_kind = TG_ARGV[0] AND subject_id = subject;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION record_moderator_decision() FROM PUBLIC;
CREATE TRIGGER company_blocks_recorded AFTER INSERT OR UPDATE OF lifted_at ON company_blocks FOR EACH ROW
  EXECUTE FUNCTION record_moderator_decision('company_block');
CREATE TRIGGER ws_listings_hidden_recorded AFTER UPDATE OF hidden_at ON ws_listings FOR EACH ROW
  WHEN (OLD.hidden_at IS DISTINCT FROM NEW.hidden_at) EXECUTE FUNCTION record_moderator_decision('goods_hidden');

-- What was decided before this migration and may be missing from a copy that is kept.
INSERT INTO deletion_tombstones (subject_kind, subject_id, deleted_at, expires_at)
SELECT kind, id, at, at + interval '30 days' FROM (
  SELECT 'company_block' AS kind, company_id AS id, blocked_at AS at FROM company_blocks WHERE lifted_at IS NULL
  UNION ALL SELECT 'goods_hidden', id, hidden_at FROM ws_listings WHERE hidden_at IS NOT NULL) decided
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
  ELSIF kind = 'goods_hidden' THEN
    UPDATE public.ws_listings SET status = 'archived', hidden_at = now(), version = version + 1, updated_at = now(),
      hidden_reason = 'Решение модератора повторено после восстановления базы / Модератор шешімі дерекқор қалпына келтірілгеннен кейін қайталанды'
    WHERE id = subject AND hidden_at IS NULL;
    RETURN FOUND;
  ELSIF kind = 'company_block' THEN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = subject) OR public.rfq_company_blocked(subject) THEN RETURN false; END IF;
    INSERT INTO public.company_blocks (company_id, reason, blocked_by) VALUES (subject, 'Решение модератора повторено после восстановления базы / Модератор шешімі дерекқор қалпына келтірілгеннен кейін қайталанды', NULL);
    -- As rfq_apply_block does.
    UPDATE public.offers o SET status = 'hidden', hidden_at = statement_timestamp(), hidden_reason = 'company_blocked', updated_at = statement_timestamp()
    FROM public.purchase_requests p
    WHERE p.id = o.request_id AND o.supplier_company_id = subject AND o.status = 'active' AND p.status IN ('open', 'expired');
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind';
  END IF;
  RETURN true;
END;
$$;

-- Goods hidden by the replay belong to no complaint. When the complaint is still open in the copy and the moderator decides
-- it again, the hiding is taken over by it and can be taken back as usual.
CREATE OR REPLACE FUNCTION ws_report_decide(report uuid, decision text, reason text, block_company boolean, hide boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.ws_reports%ROWTYPE := public.ws_moderator_report(report, reason);
  blocked text;
  hidden boolean := false;
BEGIN
  IF r.status <> 'open' THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The report is already decided'; END IF;
  IF decision IS NULL OR decision NOT IN ('resolve', 'dismiss') OR decision = 'dismiss' AND (block_company OR hide) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'decision';
  END IF;
  IF hide AND r.listing_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'hideOffer'; END IF;
  IF hide THEN
    UPDATE public.ws_listings SET status = 'archived', hidden_at = now(), hidden_reason = btrim(reason), version = version + 1, updated_at = now()
    WHERE id = r.listing_id AND (hidden_at IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.ws_reports h WHERE h.listing_id = r.listing_id AND h.hid_listing AND h.restored_at IS NULL));
    hidden := FOUND;
  END IF;
  UPDATE public.ws_reports SET status = CASE decision WHEN 'resolve' THEN 'resolved' ELSE 'dismissed' END, decision_reason = btrim(reason),
    decided_by = nullif(current_setting('smpl.user_id', true), '')::uuid, decided_at = now(), hid_listing = hidden WHERE id = report;
  -- The block belongs to the company, not to one module; it does not point at this report, whose table is another one.
  IF block_company THEN blocked := public.rfq_apply_block(r.subject_company_id, reason, NULL); END IF;
  RETURN jsonb_build_object('id', report, 'status', CASE decision WHEN 'resolve' THEN 'resolved' ELSE 'dismissed' END, 'hidden', hidden,
    'companyBlocked', blocked, 'subjectCompanyId', r.subject_company_id);
END;
$$;
