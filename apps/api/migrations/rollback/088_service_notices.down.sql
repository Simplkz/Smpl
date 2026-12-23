-- Rollback of 088: the lists of both services as they were; the notices about services are deleted.
CREATE OR REPLACE FUNCTION rfq_my_notifications(before timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'unread', (SELECT count(*) FROM public.rfq_notifications
               WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND read_at IS NULL),
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'companyId', n.company_id,
        'requestId', n.request_id, 'publicNo', p.public_no, 'title', r.title, 'createdAt', n.created_at, 'readAt', n.read_at)
        ORDER BY n.created_at DESC, n.id DESC)
      FROM (SELECT * FROM public.rfq_notifications
            WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid
              AND (before IS NULL OR created_at < before)
            ORDER BY created_at DESC, id DESC LIMIT 50) n
      JOIN public.purchase_requests p ON p.id = n.request_id
      JOIN public.request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision), '[]'::jsonb));
$$;

CREATE OR REPLACE FUNCTION ws_my_notices(before timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'unread', (SELECT count(*) FROM public.ws_notices WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND read_at IS NULL),
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'companyId', n.company_id, 'requestId', n.request_id, 'listingId', n.listing_id,
        'side', CASE n.company_id WHEN r.buyer_company_id THEN 'buyer' WHEN r.seller_company_id THEN 'seller' END,
        'publicNo', coalesce(r.public_no, g.sku), 'title', coalesce(g.name_ru, public.ws_party(n.party_id)->>'name'),
        'createdAt', n.created_at, 'readAt', n.read_at) ORDER BY n.created_at DESC, n.id DESC), '[]'::jsonb)
      FROM (SELECT * FROM public.ws_notices WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND (before IS NULL OR created_at < before)
        ORDER BY created_at DESC, id DESC LIMIT 50) n
      LEFT JOIN public.ws_requests r ON r.id = n.request_id
      LEFT JOIN public.ws_listings g ON g.id = n.listing_id));
$$;

DROP TRIGGER company_team_events_service_notice ON company_team_events;
DROP FUNCTION service_notify();
DROP FUNCTION with_service_notices(timestamptz, jsonb);
DROP FUNCTION service_notices_read(uuid);
DROP FUNCTION service_notices_prune(boolean);
DROP TABLE service_notices;
