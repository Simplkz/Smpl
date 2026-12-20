-- D5 / TAP-034: security review findings in the database.
-- 1. Quotas on RFQ writes. Before D5 nothing limited how often a company writes: a verified buyer could publish
--    hundreds of requests, and since D3 each publication emails every suitable supplier, so the platform could be
--    used to send mass email. Per company and per rolling 24 hours:
--      30 publications (a request submitted or revised for publication),
--      100 new requests (drafts included),
--      100 new offers (a new version of the same offer is not counted; an offer has at most 20 versions anyway),
--      20 abuse reports.
--    The check takes a transaction lock per company and quota, so parallel requests cannot pass it together.
--    Exceeding a quota answers 429 (SM150) and writes nothing. A real buyer of the pilot publishes a few requests a
--    week; the numbers are far above that and may be changed here by a later migration.
-- 2. Trigger functions are no longer executable by PUBLIC (they could not be called directly, but EXECUTE should
--    be granted to nobody).

CREATE FUNCTION rfq_check_quota(company uuid, quota text, used bigint, allowed integer) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF used >= allowed THEN
    RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = quota,
      DETAIL = 'The company reached the daily limit for this action';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION rfq_check_quota(uuid, text, bigint, integer) FROM PUBLIC;

CREATE FUNCTION rfq_quota_publication() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid;
BEGIN
  SELECT buyer_company_id INTO company FROM public.purchase_requests WHERE id = NEW.request_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('rfq-quota:publication:' || company, 0));
  PERFORM public.rfq_check_quota(company, 'publications', (
    SELECT count(*) FROM public.request_events e JOIN public.purchase_requests p ON p.id = e.request_id
    WHERE p.buyer_company_id = company AND e.action IN ('submitted', 'revised')
      AND e.occurred_at > statement_timestamp() - interval '24 hours'), 30);
  RETURN NEW;
END;
$$;
CREATE TRIGGER request_events_quota BEFORE INSERT ON request_events
  FOR EACH ROW WHEN (NEW.action IN ('submitted', 'revised')) EXECUTE FUNCTION rfq_quota_publication();

CREATE FUNCTION rfq_quota_request() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rfq-quota:request:' || NEW.buyer_company_id, 0));
  PERFORM public.rfq_check_quota(NEW.buyer_company_id, 'requests', (
    SELECT count(*) FROM public.purchase_requests
    WHERE buyer_company_id = NEW.buyer_company_id AND created_at > statement_timestamp() - interval '24 hours'), 100);
  RETURN NEW;
END;
$$;
CREATE TRIGGER purchase_requests_quota BEFORE INSERT ON purchase_requests
  FOR EACH ROW EXECUTE FUNCTION rfq_quota_request();

CREATE FUNCTION rfq_quota_offer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rfq-quota:offer:' || NEW.supplier_company_id, 0));
  PERFORM public.rfq_check_quota(NEW.supplier_company_id, 'offers', (
    SELECT count(*) FROM public.offers
    WHERE supplier_company_id = NEW.supplier_company_id AND created_at > statement_timestamp() - interval '24 hours'), 100);
  RETURN NEW;
END;
$$;
CREATE TRIGGER offers_quota BEFORE INSERT ON offers FOR EACH ROW EXECUTE FUNCTION rfq_quota_offer();

CREATE FUNCTION rfq_quota_report() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rfq-quota:report:' || NEW.reporter_company_id, 0));
  PERFORM public.rfq_check_quota(NEW.reporter_company_id, 'reports', (
    SELECT count(*) FROM public.abuse_reports
    WHERE reporter_company_id = NEW.reporter_company_id AND created_at > statement_timestamp() - interval '24 hours'), 20);
  RETURN NEW;
END;
$$;
CREATE TRIGGER abuse_reports_quota BEFORE INSERT ON abuse_reports FOR EACH ROW EXECUTE FUNCTION rfq_quota_report();

CREATE INDEX request_events_quota_idx ON request_events (occurred_at) WHERE action IN ('submitted', 'revised');
CREATE INDEX purchase_requests_quota_idx ON purchase_requests (buyer_company_id, created_at);
CREATE INDEX offers_quota_idx ON offers (supplier_company_id, created_at);
CREATE INDEX abuse_reports_quota_idx ON abuse_reports (reporter_company_id, created_at);

-- 2. No trigger function is executable by anybody directly.
DO $$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prorettype = 'trigger'::regtype
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, smpl_app', fn);
  END LOOP;
END;
$$;
