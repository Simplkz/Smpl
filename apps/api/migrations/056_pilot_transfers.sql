-- C10 / TAP-027: pilot requests and suppliers move into the platform, only with their consent.
-- The pilot consent (046) covers the pilot, not the platform. So nothing is copied by the operator: the operator
-- invites an accepted lead with a one-time token (`npm run pilot -- transfer-invite`, sent by the operator through
-- the lead's own channel); the person signs in to the platform, sees what would be transferred and confirms it for
-- a company they own, with explicit consent. Then:
--   - a buyer lead becomes a draft request of that company (the buyer edits and publishes it, or not);
--   - a supplier lead adds its pilot category groups to that company's supplier profile.
-- Until that confirmation nothing reaches the platform. An invitation expires (14 days by default), can be revoked,
-- and is revoked automatically when the lead withdraws its pilot consent or is anonymized.
-- Reconciliation: pilot_transfer_reconciliation() counts every lead and transfer and lists mismatches; it shows no
-- personal data.
-- Only the token hash is stored. A wrong, used, expired or revoked token answers "Transfer not found".
-- Errors: SM140 field, SM142 not found, SM143 not a buyer, SM145 not a supplier, SM148 owner only.

CREATE TABLE pilot_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES pilot_leads (id),
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'claimed', 'revoked')),
  invited_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  claimed_by uuid REFERENCES users (id),
  company_id uuid REFERENCES companies (id),
  consent_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text CHECK (revoke_reason IN ('operator', 'consent_withdrawn', 'anonymized', 'reinvited')),
  CHECK (expires_at > invited_at),
  CHECK ((status = 'claimed') = (claimed_at IS NOT NULL AND claimed_by IS NOT NULL AND company_id IS NOT NULL AND consent_at IS NOT NULL)),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL AND revoke_reason IS NOT NULL))
);
-- One open invitation and at most one transfer per lead.
CREATE UNIQUE INDEX pilot_transfers_open ON pilot_transfers (lead_id) WHERE status = 'invited';
CREATE UNIQUE INDEX pilot_transfers_claimed ON pilot_transfers (lead_id) WHERE status = 'claimed';
ALTER TABLE pilot_transfers ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON pilot_transfers FROM PUBLIC, smpl_app;
CREATE POLICY pilot_owner ON pilot_transfers TO CURRENT_USER USING (true) WITH CHECK (true);

-- A claimed or revoked transfer stays as it is.
CREATE FUNCTION guard_pilot_transfer() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'invited' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'A finished transfer cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pilot_transfers_final BEFORE UPDATE OR DELETE ON pilot_transfers
  FOR EACH ROW EXECUTE FUNCTION guard_pilot_transfer();

-- The draft request made from a lead points to its transfer.
ALTER TABLE purchase_requests ADD COLUMN pilot_transfer_id uuid UNIQUE REFERENCES pilot_transfers (id);

-- Withdrawn consent or anonymization closes open invitations.
CREATE FUNCTION revoke_pilot_invitations(lead uuid, reason text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  UPDATE public.pilot_transfers SET status = 'revoked', revoked_at = statement_timestamp(), revoke_reason = reason
  WHERE lead_id = lead AND status = 'invited';
$$;
REVOKE ALL ON FUNCTION revoke_pilot_invitations(uuid, text) FROM PUBLIC;
CREATE FUNCTION revoke_invitations_on_anonymize() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.revoke_pilot_invitations(NEW.id, 'anonymized');
  RETURN NEW;
END;
$$;
CREATE FUNCTION revoke_invitations_on_withdrawal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.revoke_pilot_invitations(NEW.lead_id, 'consent_withdrawn');
  RETURN NEW;
END;
$$;
CREATE TRIGGER pilot_leads_revoke_invitations AFTER UPDATE OF anonymized_at ON pilot_leads
  FOR EACH ROW WHEN (NEW.anonymized_at IS NOT NULL AND OLD.anonymized_at IS NULL) EXECUTE FUNCTION revoke_invitations_on_anonymize();
CREATE TRIGGER pilot_consents_revoke_invitations AFTER UPDATE OF withdrawn_at ON pilot_consents
  FOR EACH ROW WHEN (NEW.withdrawn_at IS NOT NULL AND OLD.withdrawn_at IS NULL) EXECUTE FUNCTION revoke_invitations_on_withdrawal();

-- A lead may move while it is accepted, not anonymized and its pilot consent is not withdrawn.
CREATE FUNCTION pilot_lead_movable(lead public.pilot_leads) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT lead.status = 'accepted' AND lead.anonymized_at IS NULL
    AND EXISTS (SELECT 1 FROM public.pilot_consents c WHERE c.lead_id = lead.id)
    AND NOT EXISTS (SELECT 1 FROM public.pilot_consents c WHERE c.lead_id = lead.id AND c.withdrawn_at IS NOT NULL);
$$;
REVOKE ALL ON FUNCTION pilot_lead_movable(public.pilot_leads) FROM PUBLIC;

-- Operator (owner role): invite a lead with the hash of a token the command generated. Replaces an open invitation.
CREATE FUNCTION pilot_invite_transfer(lead_no bigint, hash bytea, days integer) RETURNS timestamptz
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  lead public.pilot_leads%ROWTYPE;
  until timestamptz;
BEGIN
  SELECT * INTO lead FROM public.pilot_leads WHERE no = lead_no FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Lead not found';
  END IF;
  IF NOT public.pilot_lead_movable(lead) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Only an accepted lead with its consent in force can be invited';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pilot_transfers WHERE lead_id = lead.id AND status = 'claimed') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The lead is already transferred';
  END IF;
  IF days IS NULL OR days NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'days';
  END IF;
  UPDATE public.pilot_transfers SET status = 'revoked', revoked_at = statement_timestamp(), revoke_reason = 'reinvited'
  WHERE lead_id = lead.id AND status = 'invited';
  until := statement_timestamp() + make_interval(days => days);
  INSERT INTO public.pilot_transfers (lead_id, token_hash, expires_at) VALUES (lead.id, hash, until);
  RETURN until;
END;
$$;
REVOKE ALL ON FUNCTION pilot_invite_transfer(bigint, bytea, integer) FROM PUBLIC;

CREATE FUNCTION pilot_revoke_transfer(lead_no bigint) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  revoked integer;
BEGIN
  UPDATE public.pilot_transfers t SET status = 'revoked', revoked_at = statement_timestamp(), revoke_reason = 'operator'
  FROM public.pilot_leads l WHERE l.id = t.lead_id AND l.no = lead_no AND t.status = 'invited';
  GET DIAGNOSTICS revoked = ROW_COUNT;
  RETURN revoked;
END;
$$;
REVOKE ALL ON FUNCTION pilot_revoke_transfer(bigint) FROM PUBLIC;

-- The open, unexpired invitation of a token, with a movable lead; otherwise "Transfer not found".
CREATE FUNCTION pilot_open_transfer(token text, lock boolean) RETURNS public.pilot_transfers
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_transfer public.pilot_transfers%ROWTYPE;
  lead public.pilot_leads%ROWTYPE;
BEGIN
  IF nullif(current_setting('smpl.user_id', true), '') IS NULL OR token IS NULL OR token !~ '^[A-Za-z0-9_-]{40,60}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Transfer not found';
  END IF;
  IF lock THEN
    SELECT * INTO found_transfer FROM public.pilot_transfers WHERE token_hash = sha256(convert_to(token, 'UTF8')) FOR UPDATE;
  ELSE
    SELECT * INTO found_transfer FROM public.pilot_transfers WHERE token_hash = sha256(convert_to(token, 'UTF8'));
  END IF;
  SELECT * INTO lead FROM public.pilot_leads WHERE id = found_transfer.lead_id;
  IF found_transfer.id IS NULL OR found_transfer.status <> 'invited' OR found_transfer.expires_at <= statement_timestamp()
     OR NOT public.pilot_lead_movable(lead) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Transfer not found';
  END IF;
  RETURN found_transfer;
END;
$$;
REVOKE ALL ON FUNCTION pilot_open_transfer(text, boolean) FROM PUBLIC;

-- What would be transferred: the lead as the person sent it, without the contact channel.
CREATE FUNCTION pilot_transfer_preview(token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_transfer public.pilot_transfers%ROWTYPE := public.pilot_open_transfer(token, false);
  lead public.pilot_leads%ROWTYPE;
BEGIN
  SELECT * INTO lead FROM public.pilot_leads WHERE id = found_transfer.lead_id;
  RETURN jsonb_build_object('kind', lead.kind, 'company', lead.company, 'receivedAt', lead.created_at,
    'expiresAt', found_transfer.expires_at) ||
    CASE WHEN lead.kind = 'buyer' THEN jsonb_build_object('need', lead.need, 'categoryGroup', lead.category,
      'qty', public.rfq_qty_text(lead.qty), 'unit', lead.unit, 'neededBy', lead.need_by::text,
      -- The pilot asked for a group; the request needs a category inside it, chosen by the buyer.
      'categoryChoices', (SELECT coalesce(jsonb_agg(c.code ORDER BY c.code), '[]'::jsonb) FROM public.rfq_categories c
                          WHERE c.active AND c.parent_code = lead.category))
    ELSE jsonb_build_object('categories', to_jsonb(lead.categories), 'stock', lead.stock) END;
END;
$$;
REVOKE ALL ON FUNCTION pilot_transfer_preview(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot_transfer_preview(text) TO smpl_app;

-- The person confirms the transfer for the context company (owner only), with consent.
-- Buyer form: {consent: true, categoryCode, unit?, qty?, neededBy?, offersDueAt?}; supplier form: {consent: true}.
CREATE FUNCTION pilot_claim_transfer(token text, form jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  found_transfer public.pilot_transfers%ROWTYPE := public.pilot_open_transfer(token, true);
  lead public.pilot_leads%ROWTYPE;
  needed date;
  request_form jsonb;
  request uuid;
  added integer := 0;
  field text;
BEGIN
  IF company IS NULL OR public.rfq_company_role(company) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  IF public.rfq_company_role(company) <> 'owner' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Only the owner accepts a transfer';
  END IF;
  IF form IS NULL OR jsonb_typeof(form) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  IF jsonb_typeof(form->'consent') IS DISTINCT FROM 'boolean' OR (form->>'consent')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'consent';
  END IF;
  SELECT * INTO lead FROM public.pilot_leads WHERE id = found_transfer.lead_id;
  FOR field IN SELECT jsonb_object_keys(form) LOOP
    IF field <> 'consent' AND (lead.kind = 'supplier' OR field NOT IN ('categoryCode', 'unit', 'qty', 'neededBy', 'offersDueAt')) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field;
    END IF;
  END LOOP;
  UPDATE public.pilot_transfers SET status = 'claimed', claimed_at = statement_timestamp(), claimed_by = actor,
    company_id = company, consent_at = statement_timestamp()
  WHERE id = found_transfer.id;
  IF lead.kind = 'buyer' THEN
    PERFORM public.rfq_buyer_company();
    needed := CASE WHEN jsonb_typeof(form->'neededBy') = 'string' AND pg_input_is_valid(form->>'neededBy', 'date')
                   THEN (form->>'neededBy')::date ELSE lead.need_by END;
    request_form := jsonb_build_object(
      'title', left(btrim(regexp_replace(lead.need, '\s+', ' ', 'g')), 120),
      'description', lead.need,
      'categoryCode', form->'categoryCode',
      'neededBy', coalesce(form->'neededBy', to_jsonb(needed::text)),
      'offersDueAt', coalesce(form->'offersDueAt', to_jsonb(least(statement_timestamp() + interval '3 days',
        (needed::timestamp + time '12:00') AT TIME ZONE 'Asia/Aqtobe'))),
      'items', jsonb_build_array(jsonb_build_object(
        'name', left(btrim(regexp_replace(lead.need, '\s+', ' ', 'g')), 200),
        'qty', coalesce(form->'qty', to_jsonb(public.rfq_qty_text(lead.qty))),
        'unit', coalesce(form->'unit', to_jsonb(lead.unit)))));
    IF form->'categoryCode' IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categoryCode';
    END IF;
    request := public.rfq_save_request(NULL, request_form);
    UPDATE public.purchase_requests SET pilot_transfer_id = found_transfer.id WHERE id = request;
    RETURN jsonb_build_object('kind', 'buyer', 'requestId', request, 'status', 'draft');
  END IF;
  PERFORM public.rfq_supplier_company();
  IF NOT EXISTS (SELECT 1 FROM public.supplier_profiles WHERE company_id = company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'supplierProfile', DETAIL = 'profile_missing';
  END IF;
  INSERT INTO public.supplier_categories (company_id, category_code)
  SELECT company, c FROM unnest(lead.categories) AS c ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;
  IF (SELECT count(*) FROM public.supplier_categories WHERE company_id = company) > 40 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'categories';
  END IF;
  RETURN jsonb_build_object('kind', 'supplier', 'companyId', company, 'categoriesAdded', added,
    'categories', (SELECT jsonb_agg(category_code ORDER BY category_code) FROM public.supplier_categories WHERE company_id = company));
END;
$$;
REVOKE ALL ON FUNCTION pilot_claim_transfer(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot_claim_transfer(text, jsonb) TO smpl_app;

-- Reconciliation for the operator: counts and mismatches, no personal data.
CREATE FUNCTION pilot_transfer_reconciliation() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'leads', (SELECT count(*) FROM public.pilot_leads),
    'accepted', (SELECT count(*) FROM public.pilot_leads WHERE status = 'accepted'),
    'invited', (SELECT count(*) FROM public.pilot_transfers WHERE status = 'invited' AND expires_at > statement_timestamp()),
    'expired', (SELECT count(*) FROM public.pilot_transfers WHERE status = 'invited' AND expires_at <= statement_timestamp()),
    'claimed', (SELECT count(*) FROM public.pilot_transfers WHERE status = 'claimed'),
    'claimedBuyers', (SELECT count(*) FROM public.pilot_transfers t JOIN public.pilot_leads l ON l.id = t.lead_id
                      WHERE t.status = 'claimed' AND l.kind = 'buyer'),
    'requestsFromPilot', (SELECT count(*) FROM public.purchase_requests WHERE pilot_transfer_id IS NOT NULL),
    'revoked', (SELECT count(*) FROM public.pilot_transfers WHERE status = 'revoked'),
    'mismatches', (SELECT coalesce(jsonb_agg(m ORDER BY m), '[]'::jsonb) FROM (
      SELECT 'P-' || lpad(l.no::text, 6, '0') || ': claimed buyer lead without a request' AS m
      FROM public.pilot_transfers t JOIN public.pilot_leads l ON l.id = t.lead_id
      WHERE t.status = 'claimed' AND l.kind = 'buyer'
        AND NOT EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.pilot_transfer_id = t.id AND p.buyer_company_id = t.company_id)
      UNION ALL
      SELECT 'request ' || p.public_no || ': made from a transfer that is not claimed'
      FROM public.purchase_requests p JOIN public.pilot_transfers t ON t.id = p.pilot_transfer_id
      WHERE t.status <> 'claimed' OR t.consent_at IS NULL
      UNION ALL
      SELECT 'P-' || lpad(l.no::text, 6, '0') || ': transfer claimed without a consent in force at that time'
      FROM public.pilot_transfers t JOIN public.pilot_leads l ON l.id = t.lead_id
      WHERE t.status = 'claimed' AND EXISTS (SELECT 1 FROM public.pilot_consents c
        WHERE c.lead_id = l.id AND c.withdrawn_at IS NOT NULL AND c.withdrawn_at <= t.claimed_at)
    ) AS x));
$$;
REVOKE ALL ON FUNCTION pilot_transfer_reconciliation() FROM PUBLIC;
