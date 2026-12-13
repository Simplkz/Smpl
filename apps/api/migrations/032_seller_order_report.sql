CREATE FUNCTION read_seller_order_report(date_from date, date_to date)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(false);
  start_at timestamptz := date_from::timestamp AT TIME ZONE 'Asia/Oral';
  end_at timestamptz := (date_to + 1)::timestamp AT TIME ZONE 'Asia/Oral';
BEGIN
  RETURN jsonb_build_object(
    'counts', coalesce((
      SELECT jsonb_object_agg(status, total::text) FROM (
        SELECT status, count(*) AS total FROM public.buyer_orders
        WHERE company_id = company AND created_at >= start_at AND created_at < end_at
        GROUP BY status
      ) AS breakdown
    ), '{}'::jsonb),
    'completedTotalMinor', (
      SELECT coalesce(sum(o.total_minor), 0)::text
      FROM public.buyer_orders AS o
      WHERE o.company_id = company AND o.status = 'completed' AND EXISTS (
        SELECT 1 FROM public.seller_order_events e
        WHERE e.order_id = o.id AND e.to_status = 'completed'
          AND e.occurred_at >= start_at AND e.occurred_at < end_at
      )
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION read_seller_order_report(date, date) FROM PUBLIC, smpl_app;
GRANT EXECUTE ON FUNCTION read_seller_order_report(date, date) TO smpl_app;
