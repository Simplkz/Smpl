-- Takes back 115: answers by links, their files, the questions of buyers and the notices about them go. Offers, links, requests and decisions stay;
-- a decision that stood on an answer by a link is shown as out of date. Switching off (UPDATE guest_settings SET enabled = false) keeps the data.
CREATE OR REPLACE FUNCTION invite_open(token bytea) RETURNS request_links
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE l public.request_links%ROWTYPE;
BEGIN
  IF public.invites_enabled() AND nullif(current_setting('smpl.user_id', true), '') IS NOT NULL THEN
    SELECT x.* INTO l FROM public.request_links x JOIN public.purchase_requests p ON p.id = x.request_id
    WHERE x.token_hash = token AND x.used_at IS NULL AND x.revoked_at IS NULL AND x.expires_at > now()
      AND p.status = 'open' AND p.offers_due_at > now() AND NOT public.rfq_company_blocked(p.buyer_company_id) FOR UPDATE OF x;
  END IF;
  IF l.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found'; END IF;
  RETURN l;
END;
$$;

CREATE OR REPLACE FUNCTION invite_peek(token bytea) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('publicNo', p.public_no, 'categoryCode', p.category_code, 'offersDueAt', r.offers_due_at, 'expiresAt', l.expires_at) || CASE WHEN l.shows_lines THEN
    jsonb_build_object('title', r.title, 'cityCode', p.city_code, 'neededBy', r.needed_by, 'revision', r.revision_no, 'purpose', p.purpose, 'deliveryMode', r.delivery_mode, 'paymentTerms', r.payment_terms,
      'vatRequired', r.vat_required, 'partialAllowed', r.partial_allowed, 'description', r.description,
      'items', (SELECT jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'name', i.name, 'brand', i.brand, 'model', i.model, 'specs', i.specs, 'unit', i.unit_code, 'qty', trim_scale(i.requested_qty)::text, 'analogsAllowed', i.analogs_allowed) ORDER BY i.line_no)
        FROM public.request_items i WHERE i.request_id = p.id AND i.revision_no = r.revision_no)) ELSE '{}'::jsonb END
  FROM public.request_links l JOIN public.purchase_requests p ON p.id = l.request_id JOIN public.request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision
  WHERE public.invites_enabled() AND l.token_hash = token AND l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at > statement_timestamp()
    AND p.status = 'open' AND r.offers_due_at > statement_timestamp() AND NOT public.rfq_company_blocked(p.buyer_company_id)
$$;

CREATE OR REPLACE FUNCTION decision_current(d purchase_decisions) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.purchase_requests r WHERE r.id = d.request_id AND r.current_revision = d.revision_no)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(d.body->'option'->'suppliers') s
      WHERE NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = d.request_id AND o.status = 'active' AND o.valid_until > statement_timestamp()
        AND o.current_version = (s.value->>'offerVersion')::integer AND public.rfq_supplier_no(o.request_id, o.id) = (s.value->>'supplierNo')::integer))
$$;

DROP FUNCTION guest_questions(uuid, jsonb, jsonb), guest_file(uuid, uuid), guest_answers(uuid), guest_withdraw(bytea, bytea), guest_drop_file(bytea, bytea, uuid), guest_add_file(bytea, bytea, text, text, bytea, bytea), guest_own(bytea, bytea),
  guest_send(bytea, bytea, uuid, integer, integer, jsonb, jsonb, jsonb, timestamptz, text), guest_look(bytea, bytea), guest_answer_json(uuid), guest_link(bytea, bytea), link_facts(uuid), guests_enabled();
DROP TABLE request_questionnaires, link_answer_files, link_answer_versions, link_answers, guest_settings;
DELETE FROM rfq_notifications WHERE kind = 'guest_answered';
ALTER TABLE rfq_notifications DROP CONSTRAINT rfq_notifications_kind_check;
ALTER TABLE rfq_notifications ADD CONSTRAINT rfq_notifications_kind_check CHECK (kind IN ('request_matched', 'request_invited', 'offer_received', 'supplier_selected', 'lines_allocated', 'request_rejected', 'report_resolved',
  'request_revised', 'contact_confirm', 'contacts_opened', 'contact_revoked', 'question_asked', 'question_answered', 'message_received', 'better_asked', 'better_answered', 'decision_asked', 'decision_approved', 'decision_returned'));
