CREATE TABLE order_returns (
  order_id uuid PRIMARY KEY REFERENCES buyer_orders (id),
  requires_goods boolean NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  received_at timestamptz,
  refunded_at timestamptz,
  refund_reference text CHECK (refund_reference ~ '^[A-Z0-9][A-Z0-9._/-]{0,79}$'),
  refund_amount_minor numeric(20, 0) CHECK (refund_amount_minor > 0),
  refund_on date,
  CHECK (received_at IS NULL OR requires_goods),
  CHECK (refunded_at IS NULL OR NOT requires_goods OR received_at IS NOT NULL),
  CHECK ((refunded_at IS NULL AND refund_reference IS NULL AND refund_amount_minor IS NULL AND refund_on IS NULL)
    OR (refunded_at IS NOT NULL AND refund_reference IS NOT NULL AND refund_amount_minor IS NOT NULL AND refund_on IS NOT NULL))
);

ALTER TABLE order_returns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON order_returns FROM PUBLIC, smpl_app;

CREATE FUNCTION guard_order_status_during_return() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.status <> OLD.status AND EXISTS (SELECT 1 FROM public.order_returns WHERE order_id = OLD.id) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM080', MESSAGE = 'Use the return process for this order';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER buyer_orders_return_status_guard BEFORE UPDATE OF status ON buyer_orders
  FOR EACH ROW EXECUTE FUNCTION guard_order_status_during_return();

CREATE FUNCTION request_buyer_order_return(order_ref uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  order_status text;
BEGIN
  SELECT status INTO order_status FROM public.buyer_orders
  WHERE id = order_ref AND buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  IF order_status NOT IN ('paid', 'shipped', 'completed') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM081', MESSAGE = 'A verified payment is required';
  END IF;
  INSERT INTO public.order_returns (order_id, requires_goods)
  VALUES (order_ref, order_status <> 'paid') ON CONFLICT (order_id) DO NOTHING;
END;
$$;

CREATE FUNCTION update_seller_order_return(
  order_ref uuid, operation text, transfer_ref text, amount numeric, bank_date date
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
  existing public.order_returns%ROWTYPE;
  paid_total numeric;
  event_time timestamptz;
  line record;
  changed integer := 0;
BEGIN
  PERFORM 1 FROM public.buyer_orders WHERE id = order_ref AND company_id = company FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  SELECT * INTO existing FROM public.order_returns WHERE order_id = order_ref;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM082', MESSAGE = 'Return request required';
  END IF;

  event_time := clock_timestamp();
  IF operation = 'receive' THEN
    IF NOT existing.requires_goods THEN
      RAISE EXCEPTION USING ERRCODE = 'SM083', MESSAGE = 'Order never shipped';
    END IF;
    IF existing.received_at IS NOT NULL THEN RETURN; END IF;
  ELSIF operation = 'refund' THEN
    IF existing.refunded_at IS NOT NULL THEN
      IF (existing.refund_reference, existing.refund_amount_minor, existing.refund_on)
         IS NOT DISTINCT FROM (transfer_ref, amount, bank_date) THEN RETURN; END IF;
      RAISE EXCEPTION USING ERRCODE = 'SM084', MESSAGE = 'Refund already recorded with different details';
    END IF;
    IF existing.requires_goods AND existing.received_at IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM085', MESSAGE = 'Confirm returned goods first';
    END IF;
    SELECT amount_minor INTO paid_total FROM public.verified_order_payments
    WHERE order_id = order_ref AND company_id = company;
    IF amount IS DISTINCT FROM paid_total OR amount IS NULL OR
      transfer_ref IS NULL OR transfer_ref !~ '^[A-Z0-9][A-Z0-9._/-]{0,79}$' OR
      bank_date IS NULL OR NOT isfinite(bank_date) OR bank_date > (event_time AT TIME ZONE 'Asia/Oral')::date THEN
      RAISE EXCEPTION USING ERRCODE = 'SM086', MESSAGE = 'Invalid refund transfer or amount';
    END IF;
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'SM082', MESSAGE = 'Unsupported return operation';
  END IF;

  IF operation = 'receive' OR NOT existing.requires_goods THEN
    FOR line IN
      SELECT p.public_ref, i.quantity
      FROM public.buyer_order_items i JOIN public.products p ON p.public_ref = i.product_ref
      WHERE i.order_id = order_ref AND p.company_id = company
      ORDER BY p.public_ref FOR NO KEY UPDATE OF p
    LOOP
      UPDATE public.products
      SET stock = stock + CASE WHEN operation = 'receive' THEN line.quantity ELSE 0 END,
          reserved_stock = reserved_stock - CASE WHEN operation = 'refund' THEN line.quantity ELSE 0 END,
          updated_at = event_time
      WHERE public_ref = line.public_ref AND company_id = company
        AND (operation = 'receive' OR reserved_stock >= line.quantity);
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'SM024', MESSAGE = 'Order inventory is inconsistent';
      END IF;
      changed := changed + 1;
    END LOOP;
    IF changed = 0 OR changed <> (SELECT count(*) FROM public.buyer_order_items WHERE order_id = order_ref) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM024', MESSAGE = 'Order inventory is incomplete';
    END IF;
  END IF;

  IF operation = 'receive' THEN
    UPDATE public.order_returns SET received_at = event_time WHERE order_id = order_ref;
  ELSE
    UPDATE public.order_returns
    SET refunded_at = event_time, refund_reference = transfer_ref, refund_amount_minor = amount, refund_on = bank_date
    WHERE order_id = order_ref;
  END IF;
END;
$$;

CREATE FUNCTION read_order_return(order_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'requiresGoods', r.requires_goods, 'requestedAt', r.requested_at, 'receivedAt', r.received_at,
    'refundedAt', r.refunded_at, 'refundOn', r.refund_on, 'refundAmountMinor', r.refund_amount_minor::text,
    'status', CASE WHEN r.refunded_at IS NOT NULL THEN 'refunded'
                   WHEN r.received_at IS NOT NULL THEN 'received' ELSE 'requested' END
  )
  FROM public.order_returns r JOIN public.buyer_orders o ON o.id = r.order_id
  WHERE r.order_id = order_ref AND (
    (nullif(current_setting('smpl.company_id', true), '') IS NULL
      AND o.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
    OR (o.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid AND EXISTS (
      SELECT 1 FROM public.company_members m WHERE m.company_id = o.company_id
        AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    ))
  );
$$;

REVOKE ALL ON FUNCTION guard_order_status_during_return(), request_buyer_order_return(uuid),
  update_seller_order_return(uuid, text, text, numeric, date), read_order_return(uuid) FROM PUBLIC, smpl_app;
GRANT EXECUTE ON FUNCTION request_buyer_order_return(uuid), update_seller_order_return(uuid, text, text, numeric, date),
  read_order_return(uuid) TO smpl_app;
