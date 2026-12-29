-- TAP-163 (ADR 0022): how long a company takes from the beginning of a preparation to its report and approval, and from a request to a
-- decision. Calendar time out of marks that are already kept; nothing new is stored. A median is given from five cases (pilot_median).
CREATE FUNCTION preparation_times(months integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  zone constant text := 'Asia/Aqtobe';
  since timestamptz;
BEGIN
  PERFORM public.rfq_require(buyer, 'read');
  IF months IS NULL OR months NOT IN (3, 6, 12) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'months'; END IF;
  since := (date_trunc('month', now() AT TIME ZONE zone) - make_interval(months => preparation_times.months - 1)) AT TIME ZONE zone;
  RETURN (
    -- A list of positions is one preparation, however many positions it has.
    WITH prepared AS (
      SELECT r.created_at, (SELECT min(v.created_at) FROM public.research_versions v WHERE v.research_id = r.id) AS reported_at,
        (SELECT min(m.created_at) FROM public.research_remarks m WHERE m.research_id = r.id AND m.kind = 'approved') AS approved_at
      FROM public.researches r WHERE r.company_id = buyer AND r.group_id IS NULL AND r.created_at >= since
      UNION ALL
      SELECT g.created_at, (SELECT min(v.created_at) FROM public.research_group_versions v WHERE v.group_id = g.id),
        (SELECT min(m.created_at) FROM public.research_group_remarks m WHERE m.group_id = g.id AND m.kind = 'approved')
      FROM public.research_groups g WHERE g.company_id = buyer AND g.created_at >= since),
    asked AS (
      SELECT p.created_at, (SELECT min(d.created_at) FROM public.purchase_decisions d WHERE d.request_id = p.id) AS decided_at
      FROM public.purchase_requests p WHERE p.buyer_company_id = buyer AND p.published_at IS NOT NULL AND p.created_at >= since)
    SELECT jsonb_build_object('months', preparation_times.months,
      'report', public.pilot_median((SELECT array_agg(extract(epoch FROM reported_at - created_at) / 3600) FROM prepared WHERE reported_at IS NOT NULL)) || jsonb_build_object('of', (SELECT count(*) FROM prepared)),
      'approval', public.pilot_median((SELECT array_agg(extract(epoch FROM approved_at - created_at) / 3600) FROM prepared WHERE approved_at IS NOT NULL)) || jsonb_build_object('of', (SELECT count(*) FROM prepared)),
      'decision', public.pilot_median((SELECT array_agg(extract(epoch FROM decided_at - created_at) / 3600) FROM asked WHERE decided_at IS NOT NULL)) || jsonb_build_object('of', (SELECT count(*) FROM asked))));
END;
$$;
REVOKE ALL ON FUNCTION preparation_times(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION preparation_times(integer) TO smpl_app;