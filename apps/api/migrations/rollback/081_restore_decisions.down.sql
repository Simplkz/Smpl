-- Rollback of 081. Blocks and hidden goods stay as they are, but a restore no longer repeats them.
DROP TRIGGER ws_listings_hidden_recorded ON ws_listings;
DROP TRIGGER company_blocks_recorded ON company_blocks;
DROP FUNCTION record_moderator_decision();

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
    WHERE id = r.listing_id AND hidden_at IS NULL;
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

DELETE FROM deletion_tombstones WHERE subject_kind IN ('goods_hidden', 'company_block');
ALTER TABLE deletion_tombstones DROP CONSTRAINT deletion_tombstones_subject_kind_check;
ALTER TABLE deletion_tombstones ADD CONSTRAINT deletion_tombstones_subject_kind_check
  CHECK (subject_kind IN ('user', 'company', 'request', 'contact_role', 'consent', 'disclosure'));
-- The block must stay, and the old column needs a name: the first moderator. Without any moderator this stops here.
UPDATE company_blocks SET blocked_by = (SELECT user_id FROM platform_moderators ORDER BY user_id LIMIT 1) WHERE blocked_by IS NULL;
ALTER TABLE company_blocks ALTER COLUMN blocked_by SET NOT NULL;
