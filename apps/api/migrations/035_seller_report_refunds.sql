CREATE INDEX order_returns_refund_on_idx ON order_returns (refund_on) WHERE refunded_at IS NOT NULL;

CREATE OR REPLACE FUNCTION read_seller_order_report(date_from date, date_to date)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(false);
  start_at timestamptz := date_from::timestamp AT TIME ZONE 'Asia/Oral';
  end_at timestamptz := (date_to + 1)::timestamp AT TIME ZONE 'Asia/Oral';
BEGIN
  RETURN (
    WITH totals AS (
      SELECT (
        SELECT coalesce(sum(o.total_minor), 0)
        FROM public.buyer_orders o
        WHERE o.company_id = company AND o.status = 'completed' AND EXISTS (
          SELECT 1 FROM public.seller_order_events e
          WHERE e.order_id = o.id AND e.to_status = 'completed'
            AND e.occurred_at >= start_at AND e.occurred_at < end_at
        )
      ) AS completed, (
        SELECT coalesce(sum(r.refund_amount_minor), 0)
        FROM public.order_returns r JOIN public.buyer_orders o ON o.id = r.order_id
        WHERE o.company_id = company AND r.refunded_at IS NOT NULL
          AND r.refund_on BETWEEN date_from AND date_to
      ) AS refunded
    )
    SELECT jsonb_build_object(
      'counts', coalesce((
        SELECT jsonb_object_agg(status, total::text) FROM (
          SELECT status, count(*) AS total FROM public.buyer_orders
          WHERE company_id = company AND created_at >= start_at AND created_at < end_at
          GROUP BY status
        ) AS breakdown
      ), '{}'::jsonb),
      'completedTotalMinor', completed::text,
      'refundedTotalMinor', refunded::text,
      'netRevenueMinor', (completed - refunded)::text
    )
    FROM totals
  );
END;
$$;
