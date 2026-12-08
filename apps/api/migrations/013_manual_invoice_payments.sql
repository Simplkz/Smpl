ALTER TABLE buyer_orders
  DROP CONSTRAINT buyer_orders_status_check,
  ADD CONSTRAINT buyer_orders_status_check CHECK (status IN ('reserved', 'confirmed', 'cancelled', 'paid'));

ALTER TABLE seller_order_events
  DROP CONSTRAINT seller_order_events_to_status_check,
  ADD CONSTRAINT seller_order_events_to_status_check CHECK (to_status IN ('confirmed', 'cancelled', 'paid'));

CREATE TABLE verified_order_payments (
  order_id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  reference text NOT NULL CHECK (reference ~ '^[A-Z0-9][A-Z0-9._/-]{0,79}$'),
  amount_minor numeric(20, 0) NOT NULL CHECK (amount_minor > 0),
  received_on date NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_by uuid NOT NULL REFERENCES users (id),
  CONSTRAINT verified_payment_company_reference_unique UNIQUE (company_id, reference),
  FOREIGN KEY (order_id, company_id) REFERENCES buyer_orders (id, company_id),
  FOREIGN KEY (order_id) REFERENCES order_invoices (order_id)
);

ALTER TABLE verified_order_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE verified_order_payments FORCE ROW LEVEL SECURITY;

CREATE POLICY verified_payment_seller_read ON verified_order_payments FOR SELECT TO CURRENT_USER USING (
  current_setting('smpl.order_scope', true) = 'seller'
  AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = verified_order_payments.company_id)
);
CREATE POLICY verified_payment_seller_record ON verified_order_payments FOR INSERT TO CURRENT_USER WITH CHECK (
  current_setting('smpl.order_scope', true) = 'seller'
  AND recorded_by = nullif(current_setting('smpl.user_id', true), '')::uuid
  AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = verified_order_payments.company_id AND role = 'owner')
);

CREATE FUNCTION read_seller_order_payment(order_ref uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(false);
  result jsonb;
BEGIN
  SELECT jsonb_build_object('amountMinor', p.amount_minor::text, 'reference', p.reference,
    'receivedOn', p.received_on, 'recordedAt', p.recorded_at)
  INTO result FROM public.verified_order_payments p
  WHERE p.order_id = order_ref AND p.company_id = company;
  RETURN result;
END;
$$;

CREATE FUNCTION verify_seller_order_payment(order_ref uuid, transfer_ref text, amount numeric, bank_date date)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  order_status text;
  previous_payment public.verified_order_payments%ROWTYPE;
  invoice_total numeric;
  recorded timestamptz;
BEGIN
  SELECT o.status INTO order_status
  FROM public.buyer_orders o WHERE o.id = order_ref AND o.company_id = company FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;

  SELECT p.* INTO previous_payment
  FROM public.verified_order_payments p WHERE p.order_id = order_ref AND p.company_id = company;
  IF FOUND THEN
    IF (previous_payment.reference, previous_payment.amount_minor, previous_payment.received_on)
       IS NOT DISTINCT FROM (transfer_ref, amount, bank_date) THEN
      RETURN;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'SM033', MESSAGE = 'Order already has a different payment';
  END IF;

  SELECT (i.snapshot->>'totalMinor')::numeric INTO invoice_total
  FROM public.order_invoices i WHERE i.order_id = order_ref AND i.company_id = company;
  IF order_status <> 'confirmed' OR invoice_total IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM031', MESSAGE = 'A confirmed order and issued invoice are required';
  END IF;
  IF amount IS NULL OR amount <= 0 OR amount IS DISTINCT FROM invoice_total THEN
    RAISE EXCEPTION USING ERRCODE = 'SM032', MESSAGE = 'Payment must match the full invoice amount';
  END IF;
  recorded := clock_timestamp();
  IF bank_date IS NULL OR bank_date > (recorded AT TIME ZONE 'Asia/Oral')::date THEN
    RAISE EXCEPTION USING ERRCODE = 'SM034', MESSAGE = 'A received date up to today is required';
  END IF;

  INSERT INTO public.verified_order_payments (order_id, company_id, reference, amount_minor, received_on, recorded_at, recorded_by)
  VALUES (order_ref, company, transfer_ref, amount, bank_date, recorded, actor);
  UPDATE public.buyer_orders SET status = 'paid', updated_at = recorded
  WHERE id = order_ref AND company_id = company;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  INSERT INTO public.seller_order_events (order_id, actor_id, from_status, to_status, occurred_at)
  VALUES (order_ref, actor, order_status, 'paid', recorded);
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
  IF next_status IS DISTINCT FROM 'confirmed' AND next_status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM023', MESSAGE = 'Unsupported order status';
  END IF;
  IF previous_status = next_status THEN RETURN; END IF;
  IF previous_status = 'paid' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM037', MESSAGE = 'Paid orders cannot be cancelled by the seller';
  END IF;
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

REVOKE ALL ON FUNCTION read_seller_order_payment(uuid), verify_seller_order_payment(uuid, text, numeric, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_seller_order_payment(uuid), verify_seller_order_payment(uuid, text, numeric, date) TO smpl_app;
