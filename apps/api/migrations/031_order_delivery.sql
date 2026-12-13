ALTER TABLE buyer_orders
  ADD COLUMN delivery_method text CHECK (length(btrim(delivery_method)) BETWEEN 1 AND 80),
  ADD COLUMN tracking_number text CHECK (tracking_number ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$'),
  ADD CONSTRAINT order_delivery_status CHECK (
    (delivery_method IS NULL OR status IN ('shipped', 'completed'))
    AND (tracking_number IS NULL OR delivery_method IS NOT NULL)
  );

CREATE FUNCTION ship_seller_order(order_ref uuid, method text, tracking text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
BEGIN
  PERFORM public.change_seller_order(order_ref, 'shipped');
  UPDATE public.buyer_orders
  SET delivery_method = coalesce(delivery_method, method), tracking_number = coalesce(tracking_number, tracking)
  WHERE id = order_ref AND company_id = company
    AND (delivery_method IS NULL OR delivery_method = method)
    AND (tracking_number IS NULL OR tracking_number = tracking);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM077', MESSAGE = 'Shipment details already recorded';
  END IF;
END;
$$;

CREATE FUNCTION read_buyer_order_delivery(order_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('method', delivery_method, 'trackingNumber', tracking_number)
  FROM public.buyer_orders
  WHERE id = order_ref AND buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    AND status IN ('shipped', 'completed') AND delivery_method IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION ship_seller_order(uuid, text, text), read_buyer_order_delivery(uuid) FROM PUBLIC, smpl_app;
GRANT EXECUTE ON FUNCTION ship_seller_order(uuid, text, text), read_buyer_order_delivery(uuid) TO smpl_app;
