-- TAP-145: what a pilot is judged by, and every plan in one list. Only counts and medians: no names, no prices, no texts.
-- A company counts only after the owner of the database has put it into pilot_companies, and only from that day: demo companies,
-- tests and anything invented are never taken for demand. There is no address that adds a company.
CREATE TABLE pilot_companies (
  company_id uuid PRIMARY KEY REFERENCES companies (id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE pilot_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE pilot_companies FORCE ROW LEVEL SECURITY;
CREATE POLICY pilot_companies_owner ON pilot_companies TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON pilot_companies FROM PUBLIC;

/* A median of fewer than five is a case, not a figure: then only the number of cases is given. */
CREATE FUNCTION pilot_median(hours numeric[]) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('n', count(x), 'hours', CASE WHEN count(x) >= 5 THEN round((percentile_cont(0.5) WITHIN GROUP (ORDER BY x))::numeric, 1) END) FROM unnest(hours) AS x;
$$;

CREATE FUNCTION pilot_report() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.rfq_require_moderator();
  RETURN (
    WITH requests AS (
      SELECT r.id, r.buyer_company_id AS company_id, r.created_at, r.published_at,
        (SELECT count(*) FROM public.offers o WHERE o.request_id = r.id AND o.status = 'active') AS offers,
        (SELECT min(d.created_at) FROM public.purchase_decisions d WHERE d.request_id = r.id) AS decided_at
      FROM public.purchase_requests r JOIN public.pilot_companies p ON p.company_id = r.buyer_company_id
      WHERE r.published_at IS NOT NULL AND r.created_at >= p.joined_at
    ), research AS (
      SELECT x.id, x.company_id, x.created_at, (SELECT min(v.created_at) FROM public.research_versions v WHERE v.research_id = x.id) AS fixed_at
      FROM public.researches x JOIN public.pilot_companies p ON p.company_id = x.company_id WHERE x.created_at >= p.joined_at
    ), journal AS (
      SELECT j.action, j.company_id, j.created_at FROM public.research_journal j JOIN public.pilot_companies p ON p.company_id = j.company_id
      WHERE j.created_at >= p.joined_at
    ), sent AS (
      SELECT o.supplier_company_id AS company_id, o.created_at FROM public.offers o JOIN public.pilot_companies p ON p.company_id = o.supplier_company_id
      WHERE o.created_at >= p.joined_at
    ), used AS (
      SELECT company_id, created_at FROM requests UNION ALL SELECT company_id, created_at FROM research UNION ALL SELECT company_id, created_at FROM sent
    )
    SELECT jsonb_build_object(
      'generatedAt', statement_timestamp(),
      'companies', (SELECT count(*) FROM public.pilot_companies),
      'since', (SELECT min(joined_at) FROM public.pilot_companies),
      'active30Days', (SELECT count(DISTINCT company_id) FROM (SELECT company_id, created_at FROM used UNION ALL SELECT company_id, created_at FROM journal) AS a
        WHERE created_at > statement_timestamp() - interval '30 days'),
      -- Came back: two pieces of work at least a week apart.
      'cameBack', (SELECT count(*) FROM (SELECT company_id FROM used GROUP BY company_id HAVING max(created_at) - min(created_at) >= interval '7 days') AS b),
      'requests', (SELECT count(*) FROM requests),
      'offers', (SELECT coalesce(sum(offers), 0) FROM requests),
      'requestsWith3Offers', (SELECT count(*) FROM requests WHERE offers >= 3),
      'researches', (SELECT count(*) FROM research),
      'researchesFixed', (SELECT count(*) FROM research WHERE fixed_at IS NOT NULL),
      'documentsUploaded', (SELECT count(*) FROM journal WHERE action = 'uploaded'),
      'documentsConfirmed', (SELECT count(*) FROM journal WHERE action = 'confirmed'),
      'requestToDecision', public.pilot_median((SELECT array_agg(extract(epoch FROM decided_at - created_at) / 3600) FROM requests WHERE decided_at IS NOT NULL)),
      'researchToReport', public.pilot_median((SELECT array_agg(extract(epoch FROM fixed_at - created_at) / 3600) FROM research WHERE fixed_at IS NOT NULL)),
      'suppliers', (SELECT count(*) FROM public.pilot_companies p JOIN public.companies c ON c.id = p.company_id WHERE c.is_supplier),
      'suppliersPaid', (SELECT count(DISTINCT y.company_id) FROM public.plan_payments y JOIN public.pilot_companies p ON p.company_id = y.company_id WHERE y.recorded_at >= p.joined_at),
      -- Calls of a paid outside service. There is none, so the cost of a research outside of our own server is nothing.
      'paidCalls', (SELECT coalesce(sum(u.used), 0) FROM public.intelligence_usage u JOIN public.pilot_companies p ON p.company_id = u.company_id WHERE u.what = 'ai'),
      'plans', (SELECT jsonb_build_array(
          jsonb_build_object('code', 'rfq_basic', 'priceMinor', '0', 'approved', true, 'limits', jsonb_build_object('offers', s.free_offers)),
          jsonb_build_object('code', 'supplier_pro', 'priceMinor', s.month_minor::text, 'approved', true, 'limits', jsonb_build_object('offers', NULL)))
        FROM public.plan_settings s)
        || (SELECT jsonb_agg(jsonb_build_object('code', CASE i.code WHEN 'enterprise' THEN 'enterprise' ELSE 'intelligence_' || i.code END, 'priceMinor', i.price_minor::text, 'approved', i.price_approved,
          'limits', jsonb_build_object('researches', i.researches, 'documents', i.documents, 'ocr', i.ocr, 'ai', i.ai, 'outside', i.outside_sources, 'members', i.members, 'exports', i.exports)) ORDER BY i.sort)
          FROM public.intelligence_plans i)
    ));
END;
$$;
REVOKE ALL ON FUNCTION pilot_median(numeric[]), pilot_report() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pilot_report() TO smpl_app;
