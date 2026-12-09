CREATE TABLE company_waybill_counters (
  company_id uuid PRIMARY KEY REFERENCES companies (id),
  last_number bigint NOT NULL CHECK (last_number > 0)
);

CREATE TABLE order_waybills (
  order_id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  number bigint NOT NULL CHECK (number > 0),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  shipped_at timestamptz NOT NULL,
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  UNIQUE (company_id, number),
  FOREIGN KEY (order_id, company_id) REFERENCES buyer_orders (id, company_id),
  FOREIGN KEY (order_id, buyer_id) REFERENCES buyer_orders (id, buyer_id)
);

ALTER TABLE company_waybill_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_waybill_counters FORCE ROW LEVEL SECURITY;
ALTER TABLE order_waybills ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_waybills FORCE ROW LEVEL SECURITY;

CREATE POLICY company_waybill_counter_scope ON company_waybill_counters TO CURRENT_USER USING (
  current_setting('smpl.order_scope', true) = 'seller'
  AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = company_waybill_counters.company_id AND role = 'owner')
);

CREATE POLICY order_waybill_buyer ON order_waybills FOR SELECT TO CURRENT_USER USING (
  buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid
);

CREATE POLICY order_waybill_seller_read ON order_waybills FOR SELECT TO CURRENT_USER USING (
  current_setting('smpl.order_scope', true) = 'seller'
  AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = order_waybills.company_id)
);

CREATE POLICY order_waybill_seller_create ON order_waybills FOR INSERT TO CURRENT_USER WITH CHECK (
  current_setting('smpl.order_scope', true) = 'seller'
  AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = order_waybills.company_id AND role = 'owner')
);

CREATE FUNCTION format_waybill_number(serial_number bigint)
RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp
AS $$
  SELECT 'WB-' || lpad(serial_number::text, greatest(6, length(serial_number::text)), '0');
$$;

CREATE FUNCTION read_order_waybill(order_ref uuid)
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
  SELECT w.snapshot || jsonb_build_object(
    'number', public.format_waybill_number(w.number), 'issuedAt', w.issued_at, 'shippedAt', w.shipped_at
  )
  INTO result
  FROM public.order_waybills w
  WHERE w.order_id = order_ref
    AND ((company IS NOT NULL AND w.company_id = company) OR (company IS NULL AND w.buyer_id = actor));
  RETURN result;
END;
$$;

CREATE FUNCTION issue_order_waybill(order_ref uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
  chosen public.buyer_orders%ROWTYPE;
  shipment_time timestamptz;
  sequence_number bigint;
  result jsonb;
BEGIN
  SELECT o.* INTO chosen FROM public.buyer_orders o
  WHERE o.id = order_ref AND o.company_id = company FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  result := public.read_order_waybill(order_ref);
  IF result IS NOT NULL THEN RETURN result; END IF;

  IF chosen.status NOT IN ('shipped', 'completed') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM051', MESSAGE = 'A shipped order is required';
  END IF;
  SELECT e.occurred_at INTO shipment_time FROM public.seller_order_events e
  WHERE e.order_id = chosen.id AND e.from_status = 'paid' AND e.to_status = 'shipped' AND e.actor_kind = 'seller'
  ORDER BY e.id DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM051', MESSAGE = 'Shipment event not found';
  END IF;

  INSERT INTO public.company_waybill_counters (company_id, last_number)
  VALUES (company, 1)
  ON CONFLICT (company_id) DO UPDATE SET last_number = company_waybill_counters.last_number + 1
  RETURNING last_number INTO sequence_number;

  INSERT INTO public.order_waybills (order_id, company_id, buyer_id, number, shipped_at, snapshot)
  SELECT chosen.id, company, chosen.buyer_id, sequence_number, shipment_time, jsonb_build_object(
    'orderId', chosen.id, 'sellerName', c.legal_name, 'buyerEmail', u.email,
    'items', (
      SELECT jsonb_agg(jsonb_build_object('sku', i.sku, 'name', i.name, 'quantity', i.quantity) ORDER BY i.sku, i.product_ref)
      FROM public.buyer_order_items i
      WHERE i.order_id = chosen.id AND i.buyer_id = chosen.buyer_id
    )
  )
  FROM public.companies c, public.users u WHERE c.id = company AND u.id = chosen.buyer_id;

  RETURN public.read_order_waybill(order_ref);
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
    'waybillNumber', (
      SELECT public.format_waybill_number(w.number) FROM public.order_waybills w
      WHERE w.order_id = o.id AND w.company_id = o.company_id
    ),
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

CREATE OR REPLACE FUNCTION buyer_order_summary(order_row public.buyer_orders)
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
    ),
    'waybillNumber', (
      SELECT public.format_waybill_number(w.number) FROM public.order_waybills w
      WHERE w.order_id = (order_row).id AND w.buyer_id = (order_row).buyer_id AND w.company_id = (order_row).company_id
    )
  );
$$;

REVOKE ALL ON FUNCTION format_waybill_number(bigint), read_order_waybill(uuid), issue_order_waybill(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_order_waybill(uuid), issue_order_waybill(uuid) TO smpl_app;
