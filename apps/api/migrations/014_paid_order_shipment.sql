ALTER TABLE buyer_orders
  DROP CONSTRAINT buyer_orders_status_check,
  ADD CONSTRAINT buyer_orders_status_check CHECK (status IN ('reserved', 'confirmed', 'cancelled', 'paid', 'shipped'));

ALTER TABLE seller_order_events
  DROP CONSTRAINT seller_order_events_from_status_check,
  ADD CONSTRAINT seller_order_events_from_status_check CHECK (from_status IN ('reserved', 'confirmed', 'paid')),
  DROP CONSTRAINT seller_order_events_to_status_check,
  ADD CONSTRAINT seller_order_events_to_status_check CHECK (to_status IN ('confirmed', 'cancelled', 'paid', 'shipped'));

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
  IF previous_status = 'shipped' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM041', MESSAGE = 'Shipped orders cannot change through this action';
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
