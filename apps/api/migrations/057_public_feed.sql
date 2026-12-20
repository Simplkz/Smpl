-- D2 / TAP-032: the public request feed, a separate minimal projection for visitors without an account.
-- It names no company, no contact, no budget, no payment terms, no description and no brand, model or specification:
-- only what a supplier needs to decide to sign in and answer. It never reads the tables directly for a visitor; the
-- API calls these SECURITY DEFINER functions, which build the projection field by field (an allowlist, so a new
-- column of purchase_requests never leaks by itself).
-- A request is public only after moderation and while it takes offers:
--   * status open, visibility feed (invitation-only requests stay private), offers due in the future;
--   * the current revision was approved by a moderator, or the buyer company was verified by a moderator;
--   * the buyer company is not blocked;
--   * the title and every line name pass the contact check of the request form (phone, email, link, 12-digit BIN or
--     IIN) and have no messenger link. The form refuses such text already; a request whose text got past it is left
--     out of the public feed (it stays visible to matching suppliers as before).

CREATE FUNCTION rfq_public_text_ok(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
  -- The same rule the request form already applies to every text (phone, email, link, BIN or IIN), plus messenger
  -- links; checked again here so that text written past the form (an old revision, a data fix) never goes public.
  SELECT value IS NULL OR NOT (public.pilot_text_has_contacts(value) OR value ~* '(t\.me/|wa\.me/)');
$$;
REVOKE ALL ON FUNCTION rfq_public_text_ok(text) FROM PUBLIC;

CREATE FUNCTION rfq_public_visible(request public.purchase_requests) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT request.status = 'open' AND request.visibility = 'feed' AND request.published_at IS NOT NULL
    AND r.offers_due_at > statement_timestamp()
    AND NOT public.rfq_company_blocked(request.buyer_company_id)
    AND (EXISTS (SELECT 1 FROM public.companies c WHERE c.id = request.buyer_company_id AND c.verification_status = 'approved')
         OR EXISTS (SELECT 1 FROM public.request_events e WHERE e.request_id = request.id AND e.action = 'approved'
                      AND e.actor_kind = 'moderator' AND e.revision_no = request.current_revision))
    AND public.rfq_public_text_ok(r.title)
    AND NOT EXISTS (SELECT 1 FROM public.request_items i WHERE i.request_id = request.id AND i.revision_no = request.current_revision
                      AND NOT public.rfq_public_text_ok(i.name))
  FROM public.request_revisions r
  WHERE r.request_id = request.id AND r.revision_no = request.current_revision;
$$;
REVOKE ALL ON FUNCTION rfq_public_visible(public.purchase_requests) FROM PUBLIC;

CREATE FUNCTION rfq_public_projection(request public.purchase_requests, with_items boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', request.id, 'publicNo', request.public_no, 'title', r.title, 'categoryCode', request.category_code,
    'cityCode', request.city_code, 'neededBy', r.needed_by, 'offersDueAt', r.offers_due_at,
    'publishedAt', request.published_at, 'deliveryMode', r.delivery_mode, 'vatRequired', r.vat_required,
    'partialAllowed', r.partial_allowed,
    'itemCount', (SELECT count(*) FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)
  ) || CASE WHEN with_items THEN jsonb_build_object('items', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', x.line_no, 'name', x.name,
             'qty', trim(trailing '.' FROM trim(trailing '0' FROM x.requested_qty::text)), 'unit', x.unit_code,
             'analogsAllowed', x.analogs_allowed) ORDER BY x.line_no), '[]'::jsonb)
    FROM public.request_items x WHERE x.request_id = request.id AND x.revision_no = r.revision_no)) ELSE '{}'::jsonb END
  FROM public.request_revisions r
  WHERE r.request_id = request.id AND r.revision_no = request.current_revision;
$$;
REVOKE ALL ON FUNCTION rfq_public_projection(public.purchase_requests, boolean) FROM PUBLIC;

-- The feed: newest first, optional category (a group code takes its leaves) and city, at most 100 per page,
-- keyset paging by publication time (before = the publishedAt of the last item seen).
CREATE FUNCTION rfq_public_feed(category text, city text, before timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(public.rfq_public_projection(p, false) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
  FROM (
    SELECT * FROM public.purchase_requests p
    WHERE p.status = 'open' AND p.visibility = 'feed'
      AND (category IS NULL OR p.category_code = category
           OR p.category_code IN (SELECT code FROM public.rfq_categories WHERE parent_code = category))
      AND (city IS NULL OR p.city_code = city)
      AND (before IS NULL OR p.published_at < before)
      AND public.rfq_public_visible(p)
    ORDER BY p.published_at DESC, p.id
    LIMIT 100
  ) AS p;
$$;
REVOKE ALL ON FUNCTION rfq_public_feed(text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_public_feed(text, text, timestamptz) TO smpl_app;

-- One public request by its public number; NULL when it is not public (the API answers 404 alike for every reason).
CREATE FUNCTION rfq_public_request(public_no text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.rfq_public_projection(p, true)
  FROM public.purchase_requests p
  WHERE p.public_no = rfq_public_request.public_no AND public.rfq_public_visible(p);
$$;
REVOKE ALL ON FUNCTION rfq_public_request(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_public_request(text) TO smpl_app;
