-- TAP-158 (ADR 0019): the plan and the result of all purchases of a company. What is confirmed by a paid sum and what is only expected are two
-- figures and are never added together. Nothing new is stored: the plan is a part of the decision, the paid sum stands beside it.
CREATE FUNCTION plan_results(months integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  zone constant text := 'Asia/Aqtobe';
BEGIN
  PERFORM public.rfq_require(buyer, 'read');
  IF months IS NULL OR months NOT IN (3, 6, 12) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'months'; END IF;
  RETURN (
    WITH last AS (
      SELECT DISTINCT ON (d.request_id) d.id, d.request_id, d.no, d.total_minor, d.decided_at, (d.body #>> '{baseline,minor}')::bigint AS plan, d.body #>> '{baseline,source}' AS source
      FROM public.purchase_decisions d WHERE d.company_id = buyer AND d.status = 'approved' ORDER BY d.request_id, d.no DESC),
    done AS (
      SELECT l.*, p.title, p.public_no, r.paid_minor AS paid FROM last l JOIN public.purchase_requests p ON p.id = l.request_id LEFT JOIN public.decision_results r ON r.decision_id = l.id
      WHERE l.decided_at >= (date_trunc('month', now() AT TIME ZONE zone) - make_interval(months => plan_results.months - 1)) AT TIME ZONE zone
        -- A purchase that was called off is not expected to save anything.
        AND (r.paid_minor IS NOT NULL OR p.status <> 'cancelled'))
    SELECT jsonb_build_object('months', plan_results.months,
      'confirmed', (SELECT jsonb_build_object('n', count(*), 'planMinor', coalesce(sum(plan), 0)::text, 'paidMinor', coalesce(sum(paid), 0)::text, 'over', count(*) FILTER (WHERE paid > plan)) FROM done WHERE plan IS NOT NULL AND paid IS NOT NULL),
      'expected', (SELECT jsonb_build_object('n', count(*), 'planMinor', coalesce(sum(plan), 0)::text, 'decidedMinor', coalesce(sum(total_minor), 0)::text) FROM done WHERE plan IS NOT NULL AND paid IS NULL),
      'noPlan', (SELECT count(*) FROM done WHERE plan IS NULL),
      'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('requestId', x.request_id, 'no', x.no, 'publicNo', x.public_no, 'title', x.title, 'planMinor', x.plan::text, 'source', x.source,
          'decidedMinor', x.total_minor::text, 'paidMinor', x.paid::text, 'decidedAt', x.decided_at) ORDER BY x.decided_at DESC, x.request_id), '[]'::jsonb)
        FROM (SELECT * FROM done WHERE plan IS NOT NULL ORDER BY decided_at DESC, request_id LIMIT 50) x)));
END;
$$;
REVOKE ALL ON FUNCTION plan_results(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plan_results(integer) TO smpl_app;
