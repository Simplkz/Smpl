-- TAP-153: how long an invited supplier took to answer, one request at a time: a fact, not a score. The list tells the city and the sections
-- of those who agreed to show the profile, so that it can be searched.
DROP FUNCTION supplier_history(uuid, uuid);
CREATE FUNCTION supplier_history(buyer uuid, supplier uuid) RETURNS TABLE (request_id uuid, public_no text, title text, state text, reason text, at timestamptz, minutes integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, p.public_no, p.title,
    CASE WHEN s.offer_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.request_id = p.id AND a.supplier_company_id = supplier AND a.cancelled_at IS NULL) THEN 'chosen'
      WHEN o.status = 'active' THEN 'answered' WHEN o.id IS NOT NULL THEN 'withdrawn' WHEN d.reason IS NOT NULL THEN 'declined'
      WHEN i.viewed_at IS NOT NULL THEN 'seen' ELSE 'invited' END,
    CASE WHEN o.id IS NULL THEN d.reason END, coalesce(o.created_at, i.invited_at, p.published_at),
    -- Only after an invitation: from an open request nobody knows when the supplier saw it.
    CASE WHEN o.created_at >= i.invited_at THEN floor(extract(epoch FROM o.created_at - i.invited_at) / 60)::integer END
  FROM public.purchase_requests p
  LEFT JOIN public.request_invitations i ON i.request_id = p.id AND i.supplier_company_id = supplier
  LEFT JOIN LATERAL (SELECT x.id, x.status, x.created_at FROM public.offers x WHERE x.request_id = p.id AND x.supplier_company_id = supplier ORDER BY x.status = 'active' DESC, x.created_at DESC LIMIT 1) o ON true
  LEFT JOIN LATERAL (SELECT x.offer_id FROM public.request_selections x WHERE x.request_id = p.id AND x.supplier_company_id = supplier LIMIT 1) s ON true
  LEFT JOIN LATERAL (SELECT public.decline_reason(p.id, supplier) AS reason) d ON true
  WHERE p.buyer_company_id = buyer AND (i.request_id IS NOT NULL OR o.id IS NOT NULL OR d.reason IS NOT NULL);
$$;
REVOKE ALL ON FUNCTION supplier_history(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION supplier_card(connection uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE s public.company_suppliers%ROWTYPE := public.supplier_own(connection, 'read');
BEGIN
  RETURN (SELECT jsonb_build_object('id', s.id, 'name', c.legal_name, 'addedAt', s.added_at,
      'klick', jsonb_build_object('since', c.created_at, 'verified', c.verification_status = 'approved', 'verifiedAt', CASE WHEN c.verification_status = 'approved' THEN c.decided_at END),
      'profile', CASE WHEN s.profile_shared THEN (SELECT jsonb_build_object('cityCode', c.city_code, 'serviceArea', f.service_area, 'delivery', f.delivery, 'description', nullif(btrim(f.description), ''), 'updatedAt', f.updated_at,
          'categories', (SELECT coalesce(jsonb_agg(g.category_code ORDER BY g.category_code), '[]'::jsonb) FROM public.supplier_categories g WHERE g.company_id = c.id))
        FROM public.supplier_profiles f WHERE f.company_id = c.id) END,
      'profileShared', s.profile_shared,
      'own', jsonb_build_object('cooperation', s.cooperation, 'kind', s.kind, 'note', s.note, 'at', s.marked_at),
      'checks', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'register', k.register, 'url', k.url, 'result', k.result, 'checkedOn', k.checked_on) ORDER BY k.checked_on DESC, k.said_at DESC), '[]'::jsonb)
        FROM public.supplier_checks k WHERE k.connection_id = s.id),
      'counts', (SELECT jsonb_build_object('requests', count(*), 'answered', count(*) FILTER (WHERE h.state IN ('answered', 'chosen')), 'chosen', count(*) FILTER (WHERE h.state = 'chosen'),
          'declined', count(*) FILTER (WHERE h.state = 'declined')) FROM public.supplier_history(s.buyer_company_id, s.supplier_company_id) h),
      'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('requestId', h.request_id, 'publicNo', h.public_no, 'title', h.title, 'state', h.state, 'reason', h.reason, 'at', h.at, 'minutes', h.minutes) ORDER BY h.at DESC, h.public_no DESC), '[]'::jsonb)
        FROM (SELECT * FROM public.supplier_history(s.buyer_company_id, s.supplier_company_id) x ORDER BY x.at DESC, x.public_no DESC LIMIT 20) h))
    FROM public.companies c WHERE c.id = s.supplier_company_id);
END;
$$;

CREATE OR REPLACE FUNCTION supplier_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := public.invites_buyer('read');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', c.legal_name, 'addedAt', s.added_at, 'cooperation', s.cooperation, 'kind', s.kind,
      'cityCode', CASE WHEN s.profile_shared THEN c.city_code END,
      'categories', CASE WHEN s.profile_shared THEN (SELECT coalesce(jsonb_agg(g.category_code ORDER BY g.category_code), '[]'::jsonb) FROM public.supplier_categories g WHERE g.company_id = c.id) ELSE '[]'::jsonb END,
      'verified', c.verification_status = 'approved', 'checkedOn', (SELECT max(k.checked_on) FROM public.supplier_checks k WHERE k.connection_id = s.id),
      'answers', (SELECT count(*) FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.supplier_company_id = s.supplier_company_id AND o.status = 'active' AND p.buyer_company_id = company),
      'invitations', (SELECT count(*) FROM public.request_invitations i JOIN public.purchase_requests p ON p.id = i.request_id
       WHERE i.supplier_company_id = s.supplier_company_id AND p.buyer_company_id = company)) ORDER BY c.legal_name, s.id), '[]'::jsonb)
    FROM public.company_suppliers s JOIN public.companies c ON c.id = s.supplier_company_id WHERE s.buyer_company_id = company);
END;
$$;
