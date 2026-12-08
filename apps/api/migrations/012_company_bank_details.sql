CREATE TABLE company_bank_details (
  company_id uuid PRIMARY KEY REFERENCES companies (id) ON DELETE CASCADE,
  bank_name text NOT NULL CHECK (length(btrim(bank_name)) BETWEEN 1 AND 160),
  iban text NOT NULL CHECK (iban ~ '^KZ[0-9]{5}[A-Z0-9]{13}$'),
  bic text NOT NULL CHECK (bic ~ '^[A-Z0-9]{4}KZ[A-Z0-9]{2}([A-Z0-9]{3})?$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_bank_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_bank_details FORCE ROW LEVEL SECURITY;

CREATE POLICY company_bank_owner ON company_bank_details USING (
  company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members
    WHERE company_id = company_bank_details.company_id AND role = 'owner')
);

GRANT SELECT ON company_bank_details TO smpl_app;
GRANT INSERT (company_id, bank_name, iban, bic) ON company_bank_details TO smpl_app;
GRANT UPDATE (bank_name, iban, bic, updated_at) ON company_bank_details TO smpl_app;

-- Previously issued invoices retain their snapshot, including the absence of bank details.
CREATE OR REPLACE FUNCTION issue_order_invoice(order_ref uuid)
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
    'bankDetails', (
      SELECT jsonb_build_object('bankName', b.bank_name, 'iban', b.iban, 'bic', b.bic)
      FROM public.company_bank_details b WHERE b.company_id = company
    ),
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
