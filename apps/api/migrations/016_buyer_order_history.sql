CREATE INDEX buyer_orders_account_list_idx ON buyer_orders (buyer_id, created_at DESC, id DESC);
CREATE INDEX buyer_orders_account_status_idx ON buyer_orders (buyer_id, status, created_at DESC, id DESC);

CREATE POLICY buyer_order_history_read ON seller_order_events FOR SELECT TO CURRENT_USER USING (
  EXISTS (
    SELECT 1 FROM buyer_orders o
    WHERE o.id = seller_order_events.order_id AND o.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  )
);

CREATE FUNCTION buyer_order_summary(order_row public.buyer_orders)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', (order_row).id, 'status', (order_row).status, 'totalMinor', (order_row).total_minor::text,
    'createdAt', (order_row).created_at, 'updatedAt', (order_row).updated_at,
    'seller', jsonb_build_object('slug', (order_row).seller_slug, 'name', (order_row).seller_name),
    'invoiceNumber', (
      SELECT public.format_invoice_number(i.number) FROM public.order_invoices i
      WHERE i.order_id = (order_row).id AND i.buyer_id = (order_row).buyer_id
    )
  );
$$;

CREATE FUNCTION list_buyer_orders(filter_status text, before_order uuid, from_day date, to_day date)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH account AS (
    SELECT nullif(current_setting('smpl.user_id', true), '')::uuid AS buyer_id
  ),
  page AS (
    SELECT o AS row_data, o.id, o.created_at FROM public.buyer_orders o
    JOIN account a ON a.buyer_id = o.buyer_id
    WHERE (filter_status IS NULL OR o.status = filter_status)
      AND (from_day IS NULL OR o.created_at >= (from_day::timestamp AT TIME ZONE 'Asia/Oral'))
      AND (to_day IS NULL OR o.created_at < ((to_day + 1)::timestamp AT TIME ZONE 'Asia/Oral'))
      AND (before_order IS NULL OR (o.created_at, o.id) < (
        SELECT cursor_order.created_at, cursor_order.id FROM public.buyer_orders cursor_order
        WHERE cursor_order.id = before_order AND cursor_order.buyer_id = a.buyer_id
      ))
    ORDER BY o.created_at DESC, o.id DESC LIMIT 51
  ),
  visible AS (
    SELECT * FROM page ORDER BY created_at DESC, id DESC LIMIT 50
  )
  SELECT jsonb_build_object(
    'items', coalesce((
      SELECT jsonb_agg(public.buyer_order_summary(row_data) ORDER BY created_at DESC, id DESC) FROM visible
    ), '[]'::jsonb),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 50
      THEN (SELECT id FROM visible ORDER BY created_at, id LIMIT 1) ELSE NULL END
  );
$$;

CREATE FUNCTION read_buyer_order(order_ref uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.buyer_order_summary(o) || jsonb_build_object(
    'checkoutId', o.checkout_id,
    'items', (SELECT jsonb_agg(jsonb_build_object(
      'sku', i.sku, 'name', i.name, 'priceMinor', i.price_minor::text, 'quantity', i.quantity
    ) ORDER BY i.sku, i.product_ref) FROM public.buyer_order_items i WHERE i.order_id = o.id AND i.buyer_id = o.buyer_id),
    'history', (
      SELECT jsonb_agg(jsonb_build_object(
        'from', event.from_status, 'to', event.to_status, 'at', event.occurred_at, 'actor', event.actor
      ) ORDER BY event.id)
      FROM (
        SELECT 0::bigint AS id, NULL::text AS from_status, 'reserved' AS to_status,
          o.created_at AS occurred_at, 'buyer' AS actor
        UNION ALL
        SELECT e.id, e.from_status, e.to_status, e.occurred_at, e.actor_kind
        FROM public.seller_order_events e WHERE e.order_id = o.id
      ) event
    )
  )
  FROM public.buyer_orders o
  WHERE o.id = order_ref AND o.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid;
$$;

REVOKE ALL ON FUNCTION buyer_order_summary(public.buyer_orders), list_buyer_orders(text, uuid, date, date), read_buyer_order(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_buyer_orders(text, uuid, date, date), read_buyer_order(uuid) TO smpl_app;
