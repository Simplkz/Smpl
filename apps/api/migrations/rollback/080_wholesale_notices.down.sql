-- Rollback of 080. Notifications and complaints of Wholesale are lost; goods hidden by a moderator stay withdrawn, but their seller can show them again.
DROP TRIGGER company_members_ws_forget ON company_members;
DROP TRIGGER ws_events_notify ON ws_events;
DROP TRIGGER ws_clients_notify ON ws_clients;
DROP TRIGGER ws_listings_hidden ON ws_listings;
DROP FUNCTION ws_all_notices(timestamptz), ws_notices_read(uuid), ws_claim_emails(integer), ws_finish_email(uuid, boolean, text), ws_report_file(jsonb),
  ws_my_reports(), ws_report_queue(text), ws_report_decide(uuid, text, text, boolean, boolean), ws_report_restore(uuid, text), ws_prune(boolean),
  ws_moderator_report(uuid, text);
DROP TABLE ws_notices, ws_reports;
DROP FUNCTION ws_notify_event(), ws_notify_asked(), ws_notify_report(), ws_forget_member(), ws_listing_stays_hidden(),
  ws_notify(uuid, text, text, text, uuid, uuid, uuid);

CREATE OR REPLACE FUNCTION ws_introduce(seller uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
BEGIN
  IF seller = buyer OR public.rfq_company_blocked(seller)
     OR NOT EXISTS (SELECT 1 FROM public.ws_listings g WHERE g.seller_company_id = seller AND g.status = 'active') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found';
  END IF;
  INSERT INTO public.ws_clients (seller_company_id, buyer_company_id) VALUES (seller, buyer) ON CONFLICT DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION ws_my_listing(listing uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  seller uuid := public.ws_side('seller', 'read');
  g public.ws_listings%ROWTYPE;
BEGIN
  SELECT * INTO g FROM public.ws_listings WHERE id = listing AND seller_company_id = seller;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
  RETURN public.ws_listing_json(g) || jsonb_build_object('status', g.status, 'basePrices', public.ws_tiers_json(
    (SELECT l.id FROM public.ws_price_lists l WHERE l.seller_company_id = seller AND l.kind = 'base' AND l.active), g.id));
END;
$$;

ALTER TABLE ws_listings DROP COLUMN hidden_at, DROP COLUMN hidden_reason;
ALTER TABLE ws_clients DROP COLUMN asked_at;
