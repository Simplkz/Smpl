-- M8 follow-ups (docs/security/AUTH_REVIEW_M8.md, section 4):
-- 1. A viewer sees colleagues' emails masked (first letter and domain); the owner, admins, procurement and sales
--    still see them in full, everyone sees their own.
-- 2. A supplier company with no people left is not offered to the operator and cannot be invited to a request:
--    nobody would read the invitation.
-- Only function bodies change. Rollback: migrations/rollback/068_team_privacy.down.sql.

CREATE OR REPLACE FUNCTION rfq_company_members() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET smpl.company_roles = 'on'
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'read');
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
BEGIN
  RETURN jsonb_build_object(
    'myRole', my_role,
    'members', (SELECT coalesce(jsonb_agg(jsonb_build_object('userId', m.user_id,
        'email', CASE WHEN my_role = 'viewer' AND m.user_id <> me
          THEN left(u.email, 1) || '***@' || split_part(u.email, '@', 2) ELSE u.email END,
        'role', m.role, 'since', m.created_at, 'me', m.user_id = me) ORDER BY m.role = 'owner' DESC, m.created_at), '[]'::jsonb)
      FROM public.company_members m JOIN public.users u ON u.id = m.user_id WHERE m.company_id = company),
    'invitations', CASE WHEN public.rfq_role_allows(my_role, 'members') THEN
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'email', i.email, 'role', i.role, 'createdAt', i.created_at,
          'expiresAt', i.expires_at) ORDER BY i.created_at), '[]'::jsonb)
        FROM public.company_invitations i
        WHERE i.company_id = company AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now())
      ELSE '[]'::jsonb END);
END;
$$;

CREATE OR REPLACE FUNCTION rfq_invitation_candidates(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_request public.purchase_requests%ROWTYPE;
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  found_request := public.rfq_operator_request(request);
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'companyId', c.id, 'legalName', c.legal_name, 'commercialName', c.commercial_name,
      'verification', c.verification_status, 'serviceArea', coalesce(p.service_area, 'city'),
      'delivery', coalesce(p.delivery, false),
      'invited', EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = request AND i.supplier_company_id = c.id)
    ) ORDER BY (c.verification_status = 'approved') DESC, c.legal_name, c.id), '[]'::jsonb)
  INTO result
  FROM public.companies c LEFT JOIN public.supplier_profiles p ON p.company_id = c.id
  WHERE c.is_supplier AND c.id <> found_request.buyer_company_id AND public.rfq_request_matches(c.id, found_request)
    AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = c.id);
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION rfq_invite_supplier(request uuid, supplier uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  operator uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  found_request public.purchase_requests%ROWTYPE := public.rfq_operator_request(request);
BEGIN
  IF supplier IS NULL OR supplier = found_request.buyer_company_id
     OR NOT EXISTS (SELECT 1 FROM public.companies WHERE id = supplier AND is_supplier)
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
$$;
