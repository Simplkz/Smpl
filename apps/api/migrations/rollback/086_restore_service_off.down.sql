-- Rollback of 086: services switched off are no longer on the list; nothing is switched on.
DROP TRIGGER service_enrollments_off_recorded ON service_enrollments;
CREATE OR REPLACE FUNCTION public.tombstone_replay(kind text, subject uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
 SET "smpl.retention" TO 'on'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.company_close(company uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
DECLARE
  r record;
BEGIN
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company) THEN RETURN; END IF;
  UPDATE public.purchase_requests SET status = CASE WHEN published_at IS NULL THEN 'cancelled' ELSE 'closed' END, closed_at = now(),
    close_reason = CASE WHEN published_at IS NOT NULL THEN 'other' END, updated_at = now()
  WHERE buyer_company_id = company AND status IN ('draft', 'open', 'pending_moderation');
  UPDATE public.offers SET status = 'withdrawn', withdrawn_at = now(), updated_at = now() WHERE supplier_company_id = company AND status = 'active';
  DELETE FROM public.company_rfq_contacts WHERE company_id = company;
  FOR r IN SELECT id, state, current_revision, buyer_company_id FROM public.ws_requests WHERE company IN (buyer_company_id, seller_company_id)
      AND state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED') FOR UPDATE LOOP
    UPDATE public.ws_requests SET state = CASE WHEN r.buyer_company_id = company THEN 'CANCELLED' ELSE 'REJECTED' END, updated_at = now() WHERE id = r.id;
    PERFORM public.ws_event(r.id, r.state, CASE WHEN r.buyer_company_id = company THEN 'CANCELLED' ELSE 'REJECTED' END, r.current_revision, 'system', NULL);
  END LOOP;
  UPDATE public.ws_listings SET status = 'archived', version = version + 1, updated_at = now() WHERE seller_company_id = company AND status = 'active';
  UPDATE public.ws_locations SET address = NULL, name = '-', archived_at = coalesce(archived_at, now()) WHERE company_id = company;
  UPDATE public.ws_requests SET place = place || '{"name": "-", "address": null}' WHERE buyer_company_id = company;
  DELETE FROM public.ws_basket_lines WHERE company_id = company;
  DELETE FROM public.ws_favorites WHERE company_id = company;
  DELETE FROM public.ws_templates WHERE company_id = company;
  DELETE FROM public.ws_clients WHERE company IN (seller_company_id, buyer_company_id);
  UPDATE public.companies SET legal_name = public.company_neutral_name(company), commercial_name = NULL, bin = NULL, authority_basis = NULL WHERE id = company;
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES ('company', company) ON CONFLICT DO NOTHING;
END;
$function$;

DROP FUNCTION company_ws_end(uuid), company_rfq_end(uuid, boolean), record_service_off();
DELETE FROM deletion_tombstones WHERE subject_kind IN ('rfq_off', 'wholesale_off');
ALTER TABLE deletion_tombstones DROP CONSTRAINT deletion_tombstones_subject_kind_check;
ALTER TABLE deletion_tombstones ADD CONSTRAINT deletion_tombstones_subject_kind_check
  CHECK (subject_kind IN ('user', 'company', 'request', 'contact_role', 'consent', 'disclosure', 'goods_hidden', 'company_block'));
