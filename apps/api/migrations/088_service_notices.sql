-- TAP-070 (CR-003, S3): colleagues learn that a service was connected or disconnected.
-- Shown in the cabinet only, no letters. The list of either service has it: a person may be able to open just one of them.
CREATE TABLE service_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL,
  company_id uuid NOT NULL,
  service text NOT NULL CHECK (service IN ('rfq', 'wholesale')),
  kind text NOT NULL CHECK (kind IN ('service_connected', 'service_disconnected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  -- Whoever leaves the company takes the notices along.
  FOREIGN KEY (company_id, recipient_id) REFERENCES company_members (company_id, user_id) ON DELETE CASCADE
);
CREATE INDEX service_notices_recipient ON service_notices (recipient_id, created_at DESC, id DESC);
CREATE INDEX service_notices_member ON service_notices (company_id, recipient_id);
ALTER TABLE service_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY service_notices_owner ON service_notices TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON service_notices FROM PUBLIC;

-- The journal is written by the same action, so the notice cannot get lost; a restore from a copy writes no journal and tells nobody.
CREATE FUNCTION service_notify() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
BEGIN
  INSERT INTO public.service_notices (recipient_id, company_id, service, kind)
  SELECT m.user_id, NEW.company_id, NEW.service, NEW.action FROM public.company_members m
  WHERE m.company_id = NEW.company_id AND m.user_id IS DISTINCT FROM NEW.actor_id
    AND (m.role IN ('owner', 'admin') OR EXISTS (SELECT 1 FROM public.service_roles r WHERE r.company_id = m.company_id AND r.user_id = m.user_id AND r.service = NEW.service));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION service_notify() FROM PUBLIC;
CREATE TRIGGER company_team_events_service_notice AFTER INSERT ON company_team_events
  FOR EACH ROW WHEN (NEW.action IN ('service_connected', 'service_disconnected')) EXECUTE FUNCTION service_notify();

/* Adds these notices to the list of a service, newest first, 50 at a time as before. */
CREATE FUNCTION with_service_notices(before timestamptz, own jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  SELECT jsonb_build_object(
    'unread', (own->>'unread')::integer + (SELECT count(*) FROM public.service_notices WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND read_at IS NULL),
    'items', (SELECT coalesce(jsonb_agg(l.item ORDER BY l.at DESC, l.id DESC), '[]'::jsonb) FROM (
      SELECT x.item, x.at, x.id FROM (
        SELECT i.item, (i.item->>'createdAt')::timestamptz AS at, (i.item->>'id')::uuid AS id FROM jsonb_array_elements(own->'items') AS i(item)
        UNION ALL
        (SELECT jsonb_build_object('id', n.id, 'kind', n.kind, 'service', n.service, 'companyId', n.company_id,
            'title', coalesce(c.commercial_name, c.legal_name), 'createdAt', n.created_at, 'readAt', n.read_at), n.created_at, n.id
          FROM public.service_notices n JOIN public.companies c ON c.id = n.company_id
          WHERE n.recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND (before IS NULL OR n.created_at < before)
          ORDER BY n.created_at DESC, n.id DESC LIMIT 50)
      ) x ORDER BY x.at DESC, x.id DESC LIMIT 50) l));
$$;
REVOKE ALL ON FUNCTION with_service_notices(timestamptz, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION rfq_my_notifications(before timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.with_service_notices(before, jsonb_build_object(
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
      JOIN public.request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision), '[]'::jsonb)));
$$;

CREATE OR REPLACE FUNCTION ws_my_notices(before timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.with_service_notices(before, jsonb_build_object(
    'unread', (SELECT count(*) FROM public.ws_notices WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND read_at IS NULL),
    'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'companyId', n.company_id, 'requestId', n.request_id, 'listingId', n.listing_id,
        'side', CASE n.company_id WHEN r.buyer_company_id THEN 'buyer' WHEN r.seller_company_id THEN 'seller' END,
        'publicNo', coalesce(r.public_no, g.sku), 'title', coalesce(g.name_ru, public.ws_party(n.party_id)->>'name'),
        'createdAt', n.created_at, 'readAt', n.read_at) ORDER BY n.created_at DESC, n.id DESC), '[]'::jsonb)
      FROM (SELECT * FROM public.ws_notices WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND (before IS NULL OR created_at < before)
        ORDER BY created_at DESC, id DESC LIMIT 50) n
      LEFT JOIN public.ws_requests r ON r.id = n.request_id
      LEFT JOIN public.ws_listings g ON g.id = n.listing_id)));
$$;

CREATE FUNCTION service_notices_read(notice uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.service_notices SET read_at = coalesce(read_at, now())
  WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND (id = notice OR notice IS NULL AND read_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION service_notices_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION service_notices_read(uuid) TO smpl_app;

-- Kept for 6 months, like the other notifications.
CREATE FUNCTION service_notices_prune(dry boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  IF dry THEN
    SELECT count(*) INTO n FROM public.service_notices WHERE created_at < now() - interval '6 months';
  ELSE
    DELETE FROM public.service_notices WHERE created_at < now() - interval '6 months';
    GET DIAGNOSTICS n = ROW_COUNT;
  END IF;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION service_notices_prune(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION service_notices_prune(boolean) TO smpl_app;
