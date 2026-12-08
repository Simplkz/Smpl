ALTER TABLE buyer_orders
  DROP CONSTRAINT buyer_orders_status_check,
  ADD CONSTRAINT buyer_orders_status_check CHECK (status IN ('reserved', 'confirmed', 'cancelled')),
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

-- The migration runs in one transaction under the table owner. Preserve original checkout dates.
ALTER TABLE cart_checkouts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE buyer_orders NO FORCE ROW LEVEL SECURITY;
UPDATE buyer_orders o SET created_at = c.created_at, updated_at = c.created_at
FROM cart_checkouts c WHERE c.id = o.checkout_id;
ALTER TABLE cart_checkouts FORCE ROW LEVEL SECURITY;
ALTER TABLE buyer_orders FORCE ROW LEVEL SECURITY;

CREATE INDEX buyer_orders_seller_list_idx ON buyer_orders (company_id, created_at DESC, id DESC);
CREATE INDEX buyer_orders_seller_status_idx ON buyer_orders (company_id, status, created_at DESC, id DESC);

CREATE TABLE seller_order_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES buyer_orders (id),
  actor_id uuid NOT NULL REFERENCES users (id),
  from_status text NOT NULL CHECK (from_status IN ('reserved', 'confirmed')),
  to_status text NOT NULL CHECK (to_status IN ('confirmed', 'cancelled')),
  occurred_at timestamptz NOT NULL
);
CREATE INDEX seller_order_events_order_idx ON seller_order_events (order_id, id);

ALTER TABLE seller_order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE seller_order_events FORCE ROW LEVEL SECURITY;

CREATE POLICY seller_order_read ON buyer_orders FOR SELECT TO CURRENT_USER USING (
  current_setting('smpl.order_scope', true) = 'seller'
  AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = buyer_orders.company_id)
);
CREATE POLICY seller_order_write ON buyer_orders FOR UPDATE TO CURRENT_USER USING (
  current_setting('smpl.order_scope', true) = 'seller'
  AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = buyer_orders.company_id AND role = 'owner')
);
CREATE POLICY seller_order_items_read ON buyer_order_items FOR SELECT TO CURRENT_USER USING (
  current_setting('smpl.order_scope', true) = 'seller'
  AND EXISTS (SELECT 1 FROM buyer_orders WHERE id = buyer_order_items.order_id
    AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid)
);
CREATE POLICY seller_order_events_read ON seller_order_events FOR SELECT TO CURRENT_USER USING (
  current_setting('smpl.order_scope', true) = 'seller'
  AND EXISTS (SELECT 1 FROM buyer_orders WHERE id = seller_order_events.order_id
    AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid)
);
CREATE POLICY seller_order_events_write ON seller_order_events FOR INSERT TO CURRENT_USER WITH CHECK (
  current_setting('smpl.order_scope', true) = 'seller'
  AND actor_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  AND EXISTS (
    SELECT 1 FROM buyer_orders o JOIN company_members m ON m.company_id = o.company_id
    WHERE o.id = seller_order_events.order_id AND m.role = 'owner'
      AND o.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  )
);

CREATE FUNCTION seller_order_company(owner_only boolean)
RETURNS uuid
LANGUAGE plpgsql VOLATILE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  membership text;
BEGIN
  SELECT role INTO membership FROM public.company_members WHERE user_id = actor AND company_id = company;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM020', MESSAGE = 'Company not found';
  END IF;
  IF owner_only AND membership <> 'owner' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM021', MESSAGE = 'Company owner required';
  END IF;
  PERFORM set_config('smpl.order_scope', 'seller', true);
  RETURN company;
END;
$$;

CREATE FUNCTION list_seller_orders(filter_status text, before_order uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(false);
  result jsonb;
BEGIN
  WITH page AS (
    SELECT o.id, o.status, o.total_minor, o.created_at, o.updated_at FROM public.buyer_orders o
    WHERE o.company_id = company AND (filter_status IS NULL OR o.status = filter_status)
      AND (before_order IS NULL OR (o.created_at, o.id) < (
        SELECT cursor_order.created_at, cursor_order.id FROM public.buyer_orders cursor_order
        WHERE cursor_order.id = before_order AND cursor_order.company_id = company
      ))
    ORDER BY o.created_at DESC, o.id DESC
    LIMIT 51
  ),
  visible AS (SELECT * FROM page ORDER BY created_at DESC, id DESC LIMIT 50)
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id', id, 'status', status, 'totalMinor', total_minor::text,
      'createdAt', created_at, 'updatedAt', updated_at
    ) ORDER BY created_at DESC, id DESC) FROM visible), '[]'::jsonb),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 50 THEN
      (SELECT id FROM visible ORDER BY created_at, id LIMIT 1) ELSE NULL END
  ) INTO result;
  RETURN result;
END;
$$;

CREATE FUNCTION read_seller_order(order_ref uuid)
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
        SELECT e.id, e.from_status, e.to_status, e.occurred_at, 'seller'
        FROM public.seller_order_events e WHERE e.order_id = o.id
      ) event
    )
  ) INTO result FROM public.buyer_orders o WHERE o.id = order_ref AND o.company_id = company;
  RETURN result;
END;
$$;

CREATE FUNCTION change_seller_order(order_ref uuid, next_status text)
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
  IF next_status IS DISTINCT FROM 'confirmed' AND next_status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM023', MESSAGE = 'Unsupported order status';
  END IF;
  IF previous_status = next_status THEN RETURN; END IF;
  IF previous_status = 'cancelled' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM023', MESSAGE = 'Order cannot change after cancellation';
  END IF;

  IF next_status = 'cancelled' THEN
    -- Use the same product lock order as checkout, including items archived since the sale.
    FOR line IN
      SELECT p.public_ref, i.quantity
      FROM public.buyer_order_items i JOIN public.products p ON p.public_ref = i.product_ref
      WHERE i.order_id = order_ref AND p.company_id = company
      ORDER BY p.public_ref FOR NO KEY UPDATE OF p
    LOOP
      UPDATE public.products p SET reserved_stock = p.reserved_stock - line.quantity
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

REVOKE ALL ON FUNCTION seller_order_company(boolean), list_seller_orders(text, uuid),
  read_seller_order(uuid), change_seller_order(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_seller_orders(text, uuid), read_seller_order(uuid),
  change_seller_order(uuid, text) TO smpl_app;
