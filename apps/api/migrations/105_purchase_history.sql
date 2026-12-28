-- TAP-121: what the company itself has paid before (ADR 0010). Its own table of past purchases, the names a person has said mean
-- the same goods, and one reading of every source the company already has here. Behind research_settings.enabled, the buying side only.
CREATE TABLE past_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  supplier text NOT NULL CHECK (char_length(supplier) BETWEEN 2 AND 200),
  kind text NOT NULL CHECK (kind IN ('own', 'contract')),
  bought_on date NOT NULL CHECK (bought_on >= '2000-01-01'),
  price_minor bigint NOT NULL CHECK (price_minor > 0),
  qty numeric(18, 3) CHECK (qty > 0),
  unit_code text NOT NULL REFERENCES rfq_units (code),
  currency text NOT NULL CHECK (currency IN ('KZT', 'USD', 'EUR', 'RUB', 'CNY')),
  vat text NOT NULL CHECK (vat IN ('included', 'excluded', 'unknown')),
  delivery text NOT NULL CHECK (delivery IN ('included', 'excluded', 'unknown')),
  -- The same row of the same table sent twice is one purchase.
  mark bytea NOT NULL CHECK (octet_length(mark) = 32),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, mark)
);

-- "This name is that goods": said by a person, never guessed. One step only, a name does not lead to a name that leads further.
CREATE TABLE past_purchase_names (
  company_id uuid NOT NULL REFERENCES companies (id),
  goods text NOT NULL CHECK (goods ~ '^[0-9a-f]{32}$'),
  same_as text NOT NULL CHECK (same_as ~ '^[0-9a-f]{32}$' AND same_as <> goods),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, goods)
);

DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['past_purchases', 'past_purchase_names'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;

/* Everything the company knows about its own purchases, as it is; the figures are counted by the application (history.ts).
   file - its own table; research - an internal price or a contract written into a research for exactly these goods;
   klick - an offer the buyer chose here and marked as bought: the price is the one of the offer, the final one is between the sides. */
CREATE FUNCTION purchase_history() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.research_require('read');
  RETURN jsonb_build_object(
    'names', coalesce((SELECT jsonb_object_agg(goods, same_as) FROM public.past_purchase_names WHERE company_id = company), '{}'::jsonb),
    'rows', coalesce((SELECT jsonb_agg(x.r) FROM (
      SELECT jsonb_build_object('from', 'file', 'id', p.id, 'name', p.name, 'supplier', p.supplier, 'kind', p.kind, 'date', p.bought_on, 'priceMinor', p.price_minor::text, 'per', '1', 'qty', trim_scale(p.qty)::text,
        'unit', p.unit_code, 'currency', p.currency, 'vat', p.vat, 'delivery', p.delivery, 'match', 'same') AS r
      FROM public.past_purchases p WHERE p.company_id = company
      UNION ALL
      SELECT jsonb_build_object('from', 'research', 'id', r.id, 'name', r.title, 'supplier', p.value->>'source', 'kind', p.value->>'kind', 'date', p.value->>'date', 'priceMinor', p.value->>'priceMinor', 'per', p.value->>'qty', 'qty', p.value->>'offered',
        'unit', p.value->>'unit', 'currency', coalesce(p.value->>'currency', 'KZT'), 'vat', p.value->>'vat', 'delivery', p.value->>'delivery', 'match', p.value->>'match')
      FROM public.researches r, jsonb_array_elements(r.body->'prices') p
      WHERE r.company_id = company AND r.archived_at IS NULL AND p.value->>'kind' IN ('own', 'contract') AND p.value->>'skip' IS NULL
      UNION ALL
      SELECT jsonb_build_object('from', 'klick', 'id', b.request_id, 'name', concat_ws(' ', i.name, i.brand, i.model), 'supplier', c.legal_name, 'kind', 'klick', 'date', (b.at AT TIME ZONE 'Asia/Almaty')::date, 'priceMinor', o.unit_price_minor::text, 'per', '1',
        'qty', trim_scale(coalesce(b.qty, o.offered_qty))::text, 'unit', i.unit_code, 'currency', 'KZT', 'vat', CASE WHEN v.vat_included THEN 'included' ELSE 'excluded' END,
        'delivery', CASE WHEN v.delivery_mode = 'delivery' AND v.delivery_cost_minor = 0 THEN 'included' ELSE 'excluded' END, 'match', CASE WHEN o.is_analog THEN 'analog' ELSE 'same' END,
        'agreed', public.deal_result(b.request_id, b.supplier) = 'purchased')
      FROM (
        SELECT s.request_id, s.supplier_company_id AS supplier, s.offer_id, s.offer_version, NULL::integer AS line_no, NULL::numeric AS qty, s.selected_at AS at
        FROM public.request_selections s JOIN public.purchase_requests q ON q.id = s.request_id AND q.buyer_company_id = company
        UNION ALL
        SELECT a.request_id, a.supplier_company_id, a.offer_id, a.offer_version, a.line_no, a.qty, a.created_at
        FROM public.request_allocations a JOIN public.purchase_requests q ON q.id = a.request_id AND q.buyer_company_id = company
        WHERE a.cancelled_at IS NULL AND NOT EXISTS (SELECT 1 FROM public.request_selections s WHERE s.request_id = a.request_id)
      ) b
      JOIN public.companies c ON c.id = b.supplier
      JOIN public.offer_versions v ON v.offer_id = b.offer_id AND v.version_no = b.offer_version
      JOIN public.offer_items o ON o.offer_id = v.offer_id AND o.version_no = v.version_no AND o.unit_price_minor IS NOT NULL AND (b.line_no IS NULL OR o.line_no = b.line_no)
      JOIN public.request_items i ON i.request_id = b.request_id AND i.revision_no = v.request_revision AND i.line_no = o.line_no
      -- The buyer's own answer that it did buy; without it a chosen offer is not a purchase.
      WHERE coalesce((SELECT s.purchase_outcome FROM public.request_selections s WHERE s.request_id = b.request_id AND s.supplier_company_id = b.supplier),
        (SELECT d.self_reported FROM public.disclosures d WHERE d.request_id = b.request_id AND d.supplier_company_id = b.supplier AND d.self_reported IS NOT NULL ORDER BY d.self_reported_at DESC LIMIT 1)) = 'purchased'
    ) x), '[]'::jsonb));
END;
$$;

/* Rows of the company's own table. What is there already is passed over, so a file may be sent again. */
CREATE FUNCTION past_purchases_add(rows jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  added integer;
BEGIN
  PERFORM public.research_require('buy');
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  INSERT INTO public.past_purchases (company_id, name, supplier, kind, bought_on, price_minor, qty, unit_code, currency, vat, delivery, mark, created_by)
  SELECT company, x.name, x.supplier, x.kind, x.date, x."priceMinor", x.qty, x.unit, x.currency, x.vat, x.delivery, decode(x.mark, 'hex'), nullif(current_setting('smpl.user_id', true), '')::uuid
  FROM jsonb_to_recordset(rows) AS x(name text, supplier text, kind text, date date, "priceMinor" bigint, qty numeric, unit text, currency text, vat text, delivery text, mark text)
  ON CONFLICT (company_id, mark) DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;
  IF (SELECT count(*) FROM public.past_purchases WHERE company_id = company) > 5000 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many purchases'; END IF;
  RETURN added;
END;
$$;

CREATE FUNCTION past_purchase_remove(purchase uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('buy');
  DELETE FROM public.past_purchases WHERE id = purchase AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Purchase not found'; END IF;
END;
$$;

/* target NULL: the name is on its own again. */
CREATE FUNCTION past_purchase_same(name_key text, target text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.research_require('buy');
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  DELETE FROM public.past_purchase_names WHERE company_id = company AND goods = name_key;
  IF target IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.past_purchase_names WHERE company_id = company AND goods = target) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Choose the main name'; END IF;
  -- What led to this name goes along with it.
  UPDATE public.past_purchase_names SET same_as = target WHERE company_id = company AND same_as = name_key;
  INSERT INTO public.past_purchase_names (company_id, goods, same_as, created_by) VALUES (company, name_key, target, nullif(current_setting('smpl.user_id', true), '')::uuid);
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['purchase_history()', 'past_purchases_add(jsonb)', 'past_purchase_remove(uuid)', 'past_purchase_same(text, text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO smpl_app';
  END LOOP;
END;
$$;
