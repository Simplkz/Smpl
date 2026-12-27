-- Takes back 098_closed_requests.sql. The lists of own suppliers and the links are lost; requests, invitations and offers stay, closed ones
-- stay closed, their purpose is lost. Switching off (UPDATE invite_settings SET enabled = false) keeps the data. The code before TAP-105 must be running.
CREATE OR REPLACE FUNCTION public.rfq_invite_supplier(request uuid, supplier uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  operator uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  found_request public.purchase_requests%ROWTYPE := public.rfq_operator_request(request);
BEGIN
  IF supplier IS NULL OR supplier = found_request.buyer_company_id
     OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = supplier AND is_supplier AND public.service_connected('rfq', id))
     OR NOT EXISTS (SELECT 1 FROM public.company_members WHERE company_id = supplier) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM146', MESSAGE = 'This company cannot be invited';
  END IF;
  INSERT INTO public.request_invitations (request_id, supplier_company_id, invited_by) VALUES (request, supplier, operator)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'already';
  END IF;
  -- The buyer's history shows that an invitation was sent, not to whom.
  PERFORM public.rfq_request_event(request, operator, 'moderator', 'invited', 'open', 'open', found_request.current_revision, NULL);
  RETURN 'invited';
END;
$function$;
CREATE OR REPLACE FUNCTION public.rfq_supplier_projection(request purchase_requests, supplier uuid, with_items boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'id', request.id, 'publicNo', request.public_no, 'title', r.title, 'categoryCode', request.category_code,
    'cityCode', request.city_code, 'neededBy', r.needed_by, 'offersDueAt', r.offers_due_at, 'revision', r.revision_no,
    'budgetMinor', CASE WHEN r.budget_visible THEN r.budget_minor::text END,
    'invited', i.request_id IS NOT NULL, 'publishedAt', request.published_at,
    'itemCount', (SELECT count(*) FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)
  ) || CASE WHEN with_items THEN jsonb_build_object(
    'description', r.description, 'paymentTerms', r.payment_terms, 'vatRequired', r.vat_required,
    'deliveryMode', r.delivery_mode, 'partialAllowed', r.partial_allowed,
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', x.line_no, 'name', x.name, 'brand', x.brand,
                'model', x.model, 'specs', x.specs, 'qty', trim(trailing '.' FROM trim(trailing '0' FROM x.requested_qty::text)),
                'unit', x.unit_code, 'analogsAllowed', x.analogs_allowed) ORDER BY x.line_no), '[]'::jsonb)
              FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)
  ) ELSE '{}'::jsonb END
  FROM public.request_revisions r
  LEFT JOIN public.request_invitations i ON i.request_id = request.id AND i.supplier_company_id = supplier
  WHERE r.request_id = request.id AND r.revision_no = request.current_revision;
$function$;
DROP FUNCTION rfq_set_request_purpose(uuid, text);
DROP FUNCTION invite_leave(uuid);
DROP FUNCTION invite_buyers();
DROP FUNCTION invite_accept(bytea);
DROP FUNCTION invite_look(bytea);
DROP FUNCTION invite_open(bytea);
DROP FUNCTION invite_own(uuid, uuid, boolean);
DROP FUNCTION invite_link_revoke(uuid);
DROP FUNCTION invite_link(uuid, text, bytea);
DROP FUNCTION invite_board(uuid);
DROP FUNCTION supplier_remove(uuid);
DROP FUNCTION supplier_part(company_suppliers);
DROP FUNCTION supplier_list();
DROP FUNCTION invites_request(uuid);
DROP FUNCTION invites_buyer(text);
DROP FUNCTION invites_enabled();
DROP TABLE request_links;
DROP TABLE company_suppliers;
DROP TABLE invite_settings;
ALTER TABLE purchase_requests DROP COLUMN purpose;
