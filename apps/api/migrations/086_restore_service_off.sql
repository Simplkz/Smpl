-- TAP-068 (CR-003, S2): a service switched off after a copy was made is switched off again when the copy is restored.
-- Only the number of the company is on the list; connecting the service again takes it off.
ALTER TABLE deletion_tombstones DROP CONSTRAINT deletion_tombstones_subject_kind_check;
ALTER TABLE deletion_tombstones ADD CONSTRAINT deletion_tombstones_subject_kind_check
  CHECK (subject_kind IN ('user', 'company', 'request', 'contact_role', 'consent', 'disclosure', 'goods_hidden', 'company_block', 'rfq_off', 'wholesale_off'));

CREATE FUNCTION record_service_off() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.status = 'disconnected' THEN
    INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES (NEW.service || '_off', NEW.company_id)
    ON CONFLICT (subject_kind, subject_id) DO UPDATE SET deleted_at = excluded.deleted_at, expires_at = excluded.expires_at;
  ELSE
    DELETE FROM public.deletion_tombstones WHERE subject_kind = NEW.service || '_off' AND subject_id = NEW.company_id;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER service_enrollments_off_recorded AFTER UPDATE OF status ON service_enrollments FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION record_service_off();

-- Switched off before this migration and may be missing from a copy that is kept.
INSERT INTO deletion_tombstones (subject_kind, subject_id, deleted_at, expires_at)
SELECT service || '_off', company_id, disconnected_at, disconnected_at + interval '30 days' FROM service_enrollments
WHERE status = 'disconnected' AND disconnected_at > now() - interval '30 days'
ON CONFLICT DO NOTHING;

-- Ends the open RFQ work of a company. What was already agreed stays: a request with chosen suppliers is closed as such and
-- a chosen offer is not withdrawn. Without this the guards of the allocations stopped the whole list after a restore.
CREATE FUNCTION company_rfq_end(company uuid, drafts boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.purchase_requests SET status = CASE WHEN published_at IS NULL THEN 'cancelled' ELSE 'closed' END, closed_at = now(),
    close_reason = CASE WHEN published_at IS NOT NULL THEN CASE WHEN public.rfq_has_allocations(id) THEN 'supplier_selected' ELSE 'other' END END, updated_at = now()
  WHERE buyer_company_id = company AND (status IN ('open', 'pending_moderation') OR drafts AND status = 'draft');
  UPDATE public.offers o SET status = 'withdrawn', withdrawn_at = now(), updated_at = now()
  FROM public.purchase_requests p
  WHERE p.id = o.request_id AND o.supplier_company_id = company AND o.status = 'active' AND (drafts OR p.status IN ('open', 'expired'))
    AND NOT EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.offer_id = o.id AND a.cancelled_at IS NULL);
END;
$$;

-- Ends the supply requests of a company that still wait for an answer.
CREATE FUNCTION company_ws_end(company uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r record;
  ended text;
BEGIN
  FOR r IN SELECT id, state, current_revision, buyer_company_id FROM public.ws_requests WHERE company IN (buyer_company_id, seller_company_id)
      AND state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED') FOR UPDATE LOOP
    ended := CASE WHEN r.buyer_company_id = company THEN 'CANCELLED' ELSE 'REJECTED' END;
    UPDATE public.ws_requests SET state = ended, updated_at = now() WHERE id = r.id;
    PERFORM public.ws_event(r.id, r.state, ended, r.current_revision, 'system', NULL);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION record_service_off(), company_rfq_end(uuid, boolean), company_ws_end(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.company_close(company uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
 SET "smpl.company_roles" TO 'on'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company) THEN RETURN; END IF;
  PERFORM public.company_rfq_end(company, true);
  DELETE FROM public.company_rfq_contacts WHERE company_id = company;
  PERFORM public.company_ws_end(company);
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
  ELSIF kind IN ('rfq_off', 'wholesale_off') THEN
    PERFORM 1 FROM public.service_enrollments WHERE company_id = subject AND service = split_part(kind, '_', 1) AND status = 'active' FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    -- A service is never switched off while somebody waits, so what is still open in the copy had ended before that.
    IF kind = 'rfq_off' THEN PERFORM public.company_rfq_end(subject, false); ELSE PERFORM public.company_ws_end(subject); END IF;
    UPDATE public.service_enrollments SET status = 'disconnected', disconnected_at = now(), disconnected_by = NULL
    WHERE company_id = subject AND service = split_part(kind, '_', 1);
    PERFORM public.service_event(subject, 'service_disconnected', split_part(kind, '_', 1), NULL, NULL, NULL);
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind';
  END IF;
  RETURN true;
END;
$function$;
