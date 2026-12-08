ALTER TABLE buyer_orders
  DROP CONSTRAINT buyer_orders_status_check,
  ADD CONSTRAINT buyer_orders_status_check CHECK (status IN ('reserved', 'confirmed', 'cancelled', 'paid', 'shipped', 'completed'));

ALTER TABLE seller_order_events
  DROP CONSTRAINT seller_order_events_from_status_check,
  ADD CONSTRAINT seller_order_events_from_status_check CHECK (from_status IN ('reserved', 'confirmed', 'paid', 'shipped')),
  DROP CONSTRAINT seller_order_events_to_status_check,
  ADD CONSTRAINT seller_order_events_to_status_check CHECK (to_status IN ('confirmed', 'cancelled', 'paid', 'shipped', 'completed')),
  ADD COLUMN actor_kind text NOT NULL DEFAULT 'seller',
  ADD CONSTRAINT order_completion_requires_buyer CHECK (
    (actor_kind = 'buyer' AND from_status = 'shipped' AND to_status = 'completed')
    OR (actor_kind = 'seller' AND from_status <> 'shipped' AND to_status <> 'completed')
  );

CREATE POLICY order_completion_buyer_write ON seller_order_events FOR INSERT TO CURRENT_USER WITH CHECK (
  actor_kind = 'buyer'
  AND actor_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM buyer_orders o WHERE o.id = seller_order_events.order_id
    AND o.buyer_id = seller_order_events.actor_id AND o.status = 'completed')
);

CREATE FUNCTION confirm_order_receipt(checkout_ref uuid, order_ref uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  previous_status text;
  event_time timestamptz;
BEGIN
  SELECT o.status INTO previous_status FROM public.buyer_orders o
  WHERE o.id = order_ref AND o.checkout_id = checkout_ref AND o.buyer_id = actor
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  IF previous_status = 'completed' THEN RETURN; END IF;
  IF previous_status <> 'shipped' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM050', MESSAGE = 'Only shipped orders can be completed';
  END IF;

  event_time := clock_timestamp();
  UPDATE public.buyer_orders SET status = 'completed', updated_at = event_time
  WHERE id = order_ref AND checkout_id = checkout_ref AND buyer_id = actor;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  INSERT INTO public.seller_order_events (order_id, actor_id, actor_kind, from_status, to_status, occurred_at)
  VALUES (order_ref, actor, 'buyer', previous_status, 'completed', event_time);
END;
$$;

CREATE OR REPLACE FUNCTION read_seller_order(order_ref uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(false);
  result jsonb;
BEGIN
  SELECT jsonb_build_object(
    'id', o.id, 'status', o.status, 'totalMinor', o.total_minor::text,
    'createdAt', o.created_at, 'updatedAt', o.updated_at,
    'items', (SELECT jsonb_agg(jsonb_build_object(
      'sku', i.sku, 'name', i.name, 'priceMinor', i.price_minor::text, 'quantity', i.quantity
    ) ORDER BY i.sku, i.product_ref) FROM public.buyer_order_items i WHERE i.order_id = o.id),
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
  ) INTO result FROM public.buyer_orders o WHERE o.id = order_ref AND o.company_id = company;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION change_seller_order(order_ref uuid, next_status text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  previous_status text;
  event_time timestamptz;
  line record;
  released integer := 0;
BEGIN
  SELECT o.status INTO previous_status FROM public.buyer_orders o
  WHERE o.id = order_ref AND o.company_id = company FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  IF next_status IS NULL OR next_status NOT IN ('confirmed', 'cancelled', 'shipped') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM023', MESSAGE = 'Unsupported order status';
  END IF;
  IF previous_status = next_status THEN RETURN; END IF;
  IF previous_status IN ('shipped', 'completed') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM041', MESSAGE = 'Shipped or completed orders cannot change through this action';
  END IF;
  IF next_status = 'shipped' AND previous_status <> 'paid' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM040', MESSAGE = 'Payment is required before shipping';
  END IF;
  IF previous_status = 'paid' AND next_status <> 'shipped' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM037', MESSAGE = 'Paid orders cannot be cancelled by the seller';
  END IF;
  IF previous_status = 'cancelled' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM023', MESSAGE = 'Order cannot change after cancellation';
  END IF;

  IF next_status IN ('cancelled', 'shipped') THEN
    -- Use the same product lock order as checkout, including items archived since the sale.
    FOR line IN
      SELECT p.public_ref, i.quantity
      FROM public.buyer_order_items i JOIN public.products p ON p.public_ref = i.product_ref
      WHERE i.order_id = order_ref AND p.company_id = company
      ORDER BY p.public_ref FOR NO KEY UPDATE OF p
    LOOP
      UPDATE public.products p
      SET reserved_stock = p.reserved_stock - line.quantity,
          stock = p.stock - CASE WHEN next_status = 'shipped' THEN line.quantity ELSE 0 END,
          updated_at = CASE WHEN next_status = 'shipped' THEN clock_timestamp() ELSE p.updated_at END
      WHERE p.public_ref = line.public_ref AND p.company_id = company AND p.reserved_stock >= line.quantity;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'SM024', MESSAGE = 'Order reservation is inconsistent';
      END IF;
      released := released + 1;
    END LOOP;
    IF released = 0 OR released <> (SELECT count(*) FROM public.buyer_order_items WHERE order_id = order_ref) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM024', MESSAGE = 'Order reservation is incomplete';
    END IF;
  END IF;

  event_time := clock_timestamp();
  UPDATE public.buyer_orders SET status = next_status, updated_at = event_time
  WHERE id = order_ref AND company_id = company;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  INSERT INTO public.seller_order_events (order_id, actor_id, from_status, to_status, occurred_at)
  VALUES (order_ref, actor, previous_status, next_status, event_time);
END;
$$;

REVOKE ALL ON FUNCTION confirm_order_receipt(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION confirm_order_receipt(uuid, uuid) TO smpl_app;
