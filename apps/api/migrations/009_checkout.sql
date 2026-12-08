ALTER TABLE products
  ADD COLUMN reserved_stock integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT products_reservations_fit CHECK (reserved_stock BETWEEN 0 AND stock);

CREATE OR REPLACE VIEW public_catalog_products WITH (security_barrier = true) AS
SELECT c.storefront_slug, coalesce(c.commercial_name, 'Магазин Smpl') AS storefront_name,
       p.sku, p.name, p.description, p.price_minor, p.stock > p.reserved_stock AS in_stock,
       p.public_ref, p.stock - p.reserved_stock AS stock_quantity
FROM companies AS c
JOIN products AS p ON p.company_id = c.id
WHERE c.verification_status = 'approved' AND c.published_at IS NOT NULL AND p.status = 'active';

CREATE POLICY products_checkout_reserve ON products FOR UPDATE TO CURRENT_USER
  USING (current_setting('smpl.checkout_mode', true) = 'on' AND status = 'active')
  WITH CHECK (current_setting('smpl.checkout_mode', true) = 'on' AND status = 'active');

CREATE TABLE cart_checkouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id uuid NOT NULL REFERENCES users (id),
  idempotency_key uuid NOT NULL,
  expected_items jsonb NOT NULL CHECK (jsonb_typeof(expected_items) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (buyer_id, idempotency_key),
  UNIQUE (id, buyer_id)
);

CREATE TABLE buyer_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checkout_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES companies (id),
  seller_slug text NOT NULL,
  seller_name text NOT NULL,
  total_minor numeric(20, 0) NOT NULL CHECK (total_minor >= 0),
  status text NOT NULL DEFAULT 'reserved' CHECK (status = 'reserved'),
  FOREIGN KEY (checkout_id, buyer_id) REFERENCES cart_checkouts (id, buyer_id),
  UNIQUE (checkout_id, company_id),
  UNIQUE (id, buyer_id)
);

CREATE TABLE buyer_order_items (
  order_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  product_ref uuid NOT NULL REFERENCES products (public_ref),
  sku text NOT NULL,
  name text NOT NULL,
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  FOREIGN KEY (order_id, buyer_id) REFERENCES buyer_orders (id, buyer_id),
  PRIMARY KEY (order_id, product_ref)
);

ALTER TABLE cart_checkouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cart_checkouts FORCE ROW LEVEL SECURITY;
ALTER TABLE buyer_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE buyer_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE buyer_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE buyer_order_items FORCE ROW LEVEL SECURITY;

CREATE POLICY cart_checkout_buyer ON cart_checkouts
  USING (buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
CREATE POLICY buyer_order_isolation ON buyer_orders
  USING (buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
CREATE POLICY buyer_order_item_isolation ON buyer_order_items
  USING (buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid);

CREATE FUNCTION read_cart_checkout(checkout_ref uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', c.id, 'currency', 'KZT', 'createdAt', c.created_at,
    'totalMinor', (SELECT coalesce(sum(o.total_minor), 0)::text FROM public.buyer_orders o WHERE o.checkout_id = c.id),
    'orders', (
      SELECT jsonb_agg(jsonb_build_object(
        'id', o.id, 'status', o.status, 'totalMinor', o.total_minor::text,
        'seller', jsonb_build_object('slug', o.seller_slug, 'name', o.seller_name),
        'items', (
          SELECT jsonb_agg(jsonb_build_object(
            'productRef', i.product_ref, 'sku', i.sku, 'name', i.name,
            'priceMinor', i.price_minor::text, 'quantity', i.quantity
          ) ORDER BY i.sku, i.product_ref)
          FROM public.buyer_order_items i WHERE i.order_id = o.id
        )
      ) ORDER BY o.seller_slug)
      FROM public.buyer_orders o WHERE o.checkout_id = c.id
    )
  )
  FROM public.cart_checkouts c
  WHERE c.id = checkout_ref AND c.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid;
$$;

CREATE FUNCTION checkout_cart(request_key uuid, expected jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  previous_id uuid;
  previous_expected jsonb;
  checkout_ref uuid;
  line record;
  cart_count integer;
  locked jsonb := '[]'::jsonb;
  current_quote jsonb;
BEGIN
  IF actor IS NULL OR request_key IS NULL OR expected IS NULL OR jsonb_typeof(expected) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM011', MESSAGE = 'Checkout requires a buyer and a cart quote';
  END IF;

  -- Serialize mutations of this buyer's cart, including concurrent retries of a successful checkout.
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text, 817423));
  SELECT id, expected_items INTO previous_id, previous_expected
  FROM public.cart_checkouts WHERE buyer_id = actor AND idempotency_key = request_key;
  IF FOUND THEN
    IF previous_expected IS DISTINCT FROM expected THEN
      RAISE EXCEPTION USING ERRCODE = 'SM010', MESSAGE = 'Checkout key belongs to a different cart quote';
    END IF;
    RETURN previous_id;
  END IF;

  SELECT count(*) INTO cart_count FROM public.cart_items WHERE user_id = actor;
  IF cart_count = 0 OR cart_count <> jsonb_array_length(expected) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM011', MESSAGE = 'Cart quote is outdated';
  END IF;

  PERFORM set_config('smpl.checkout_mode', 'on', true);
  -- All buyers lock inventory in the same order. Recheck stock after acquiring each lock.
  FOR line IN
    SELECT l.id, l.quantity, p.public_ref, p.company_id, p.sku, p.name, p.price_minor,
           p.stock - p.reserved_stock AS available,
           c.storefront_slug AS seller_slug, coalesce(c.commercial_name, 'Магазин Smpl') AS seller_name
    FROM public.cart_items l
    JOIN public.products p ON p.public_ref = l.product_ref
    JOIN public.companies c ON c.id = p.company_id
    WHERE l.user_id = actor AND p.status = 'active'
      AND c.verification_status = 'approved' AND c.published_at IS NOT NULL
    ORDER BY p.public_ref
    FOR NO KEY UPDATE OF p
  LOOP
    IF line.quantity > line.available THEN
      RAISE EXCEPTION USING ERRCODE = 'SM013', MESSAGE = 'Insufficient unreserved stock';
    END IF;
    locked := locked || to_jsonb(line);
  END LOOP;

  IF jsonb_array_length(locked) <> cart_count THEN
    RAISE EXCEPTION USING ERRCODE = 'SM012', MESSAGE = 'An item or storefront is no longer active';
  END IF;

  SELECT jsonb_agg(jsonb_build_object('id', quote.id, 'quantity', quote.quantity, 'priceMinor', quote.price_minor::text)
                   ORDER BY quote.id)
    INTO current_quote FROM jsonb_to_recordset(locked) AS quote(id uuid, quantity integer, price_minor bigint);
  IF current_quote IS DISTINCT FROM expected THEN
    RAISE EXCEPTION USING ERRCODE = 'SM011', MESSAGE = 'Cart quote is outdated';
  END IF;

  INSERT INTO public.cart_checkouts (buyer_id, idempotency_key, expected_items)
  VALUES (actor, request_key, expected)
  RETURNING id INTO checkout_ref;

  INSERT INTO public.buyer_orders (checkout_id, buyer_id, company_id, seller_slug, seller_name, total_minor)
  SELECT checkout_ref, actor, item.company_id, item.seller_slug, item.seller_name,
         sum(item.price_minor * item.quantity)
  FROM jsonb_to_recordset(locked) AS item(company_id uuid, seller_slug text, seller_name text, price_minor bigint, quantity integer)
  GROUP BY item.company_id, item.seller_slug, item.seller_name;

  INSERT INTO public.buyer_order_items (order_id, buyer_id, product_ref, sku, name, price_minor, quantity)
  SELECT o.id, actor, item.public_ref, item.sku, item.name, item.price_minor, item.quantity
  FROM jsonb_to_recordset(locked) AS item(company_id uuid, public_ref uuid, sku text, name text, price_minor bigint, quantity integer)
  JOIN public.buyer_orders o ON o.checkout_id = checkout_ref AND o.company_id = item.company_id;

  UPDATE public.products p SET reserved_stock = p.reserved_stock + item.quantity
  FROM jsonb_to_recordset(locked) AS item(public_ref uuid, quantity integer)
  WHERE p.public_ref = item.public_ref;

  DELETE FROM public.cart_items WHERE user_id = actor;
  PERFORM set_config('smpl.checkout_mode', 'off', true);
  RETURN checkout_ref;
END;
$$;

REVOKE ALL ON FUNCTION read_cart_checkout(uuid), checkout_cart(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_cart_checkout(uuid), checkout_cart(uuid, jsonb) TO smpl_app;
