ALTER TABLE buyer_orders ADD CONSTRAINT buyer_orders_order_company_unique UNIQUE (id, company_id);

CREATE TABLE company_invoice_counters (
  company_id uuid PRIMARY KEY REFERENCES companies (id),
  last_number bigint NOT NULL CHECK (last_number > 0)
);

CREATE TABLE order_invoices (
  order_id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  number bigint NOT NULL CHECK (number > 0),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  UNIQUE (company_id, number),
  FOREIGN KEY (order_id, company_id) REFERENCES buyer_orders (id, company_id),
  FOREIGN KEY (order_id, buyer_id) REFERENCES buyer_orders (id, buyer_id)
);

ALTER TABLE company_invoice_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_invoice_counters FORCE ROW LEVEL SECURITY;
ALTER TABLE order_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_invoices FORCE ROW LEVEL SECURITY;

CREATE POLICY company_invoice_counter_scope ON company_invoice_counters TO CURRENT_USER USING (
  current_setting('smpl.order_scope', true) = 'seller'
  AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = company_invoice_counters.company_id AND role = 'owner')
);
CREATE POLICY order_invoice_buyer ON order_invoices FOR SELECT TO CURRENT_USER USING (
  buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid
);
CREATE POLICY order_invoice_seller_read ON order_invoices FOR SELECT TO CURRENT_USER USING (
  current_setting('smpl.order_scope', true) = 'seller'
  AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = order_invoices.company_id)
);
CREATE POLICY order_invoice_seller_create ON order_invoices FOR INSERT TO CURRENT_USER WITH CHECK (
  current_setting('smpl.order_scope', true) = 'seller'
  AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = order_invoices.company_id AND role = 'owner')
);

CREATE FUNCTION format_invoice_number(serial_number bigint)
RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp
AS $$
  SELECT 'INV-' || lpad(serial_number::text, greatest(6, length(serial_number::text)), '0');
$$;

CREATE FUNCTION read_order_invoice(order_ref uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  result jsonb;
BEGIN
  IF company IS NOT NULL THEN
    company := public.seller_order_company(false);
  END IF;
  SELECT i.snapshot || jsonb_build_object('number', public.format_invoice_number(i.number), 'issuedAt', i.issued_at)
  INTO result
  FROM public.order_invoices i
  WHERE i.order_id = order_ref
    AND ((company IS NOT NULL AND i.company_id = company) OR (company IS NULL AND i.buyer_id = actor));
  RETURN result;
END;
$$;

CREATE FUNCTION issue_order_invoice(order_ref uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
  chosen public.buyer_orders%ROWTYPE;
  sequence_number bigint;
  result jsonb;
BEGIN
  SELECT o.* INTO chosen FROM public.buyer_orders o
  WHERE o.id = order_ref AND o.company_id = company FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  result := public.read_order_invoice(order_ref);
  IF result IS NOT NULL THEN RETURN result; END IF;

  IF chosen.status <> 'confirmed' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM030', MESSAGE = 'A confirmed order is required';
  END IF;

  INSERT INTO public.company_invoice_counters (company_id, last_number)
  VALUES (company, 1)
  ON CONFLICT (company_id) DO UPDATE SET last_number = company_invoice_counters.last_number + 1
  RETURNING last_number INTO sequence_number;

  INSERT INTO public.order_invoices (order_id, company_id, buyer_id, number, snapshot)
  SELECT chosen.id, company, chosen.buyer_id, sequence_number, jsonb_build_object(
    'orderId', chosen.id, 'sellerName', c.legal_name, 'buyerEmail', u.email, 'totalMinor', chosen.total_minor::text,
    'items', (
      SELECT jsonb_agg(jsonb_build_object(
        'sku', i.sku, 'name', i.name, 'priceMinor', i.price_minor::text, 'quantity', i.quantity
      ) ORDER BY i.sku, i.product_ref)
      FROM public.buyer_order_items i WHERE i.order_id = chosen.id
    )
  )
  FROM public.companies c, public.users u WHERE c.id = company AND u.id = chosen.buyer_id;

  RETURN public.read_order_invoice(order_ref);
END;
$$;

CREATE OR REPLACE FUNCTION read_cart_checkout(checkout_ref uuid)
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
        'invoiceNumber', (SELECT public.format_invoice_number(i.number) FROM public.order_invoices i WHERE i.order_id = o.id),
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

REVOKE ALL ON FUNCTION format_invoice_number(bigint), read_order_invoice(uuid), issue_order_invoice(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_order_invoice(uuid), issue_order_invoice(uuid) TO smpl_app;
