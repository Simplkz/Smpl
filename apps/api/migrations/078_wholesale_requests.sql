-- TAP-058 (CR-001, W6-W8): Offerme Wholesale, part 2. The buyer's selection of goods and supply requests to sellers.
-- A request is a proposal to agree terms, not an order: no payment, no stock reservation, no shipping states.
-- Terms are immutable revisions; the state changes only in ws_act and ws_propose, under a lock on the request.

CREATE TABLE ws_basket_lines (
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  location_id uuid NOT NULL REFERENCES ws_locations (id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES ws_listings (id) ON DELETE CASCADE,
  qty numeric(18,3) NOT NULL CHECK (qty > 0),
  shown_price_minor bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, location_id, listing_id)
);
CREATE INDEX ws_basket_listing ON ws_basket_lines (listing_id);

CREATE TABLE ws_submissions (
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key ~ '^[A-Za-z0-9_-]{8,80}$'),
  form jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, key)
);

CREATE SEQUENCE ws_request_no;

CREATE TABLE ws_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_no text NOT NULL UNIQUE DEFAULT 'OFW-' || to_char(now() AT TIME ZONE 'Asia/Aqtobe', 'YYYY') || '-' || lpad(nextval('ws_request_no')::text, 6, '0'),
  buyer_company_id uuid NOT NULL REFERENCES companies (id),
  seller_company_id uuid NOT NULL REFERENCES companies (id),
  location_id uuid NOT NULL REFERENCES ws_locations (id),
  -- As it was when the request was sent; erased when the buyer's company closes.
  place jsonb NOT NULL,
  submission_key text NOT NULL,
  state text NOT NULL DEFAULT 'SUBMITTED' CHECK (state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED', 'SUPPLIER_CONFIRMED',
    'CLOSED_EXTERNALLY', 'REJECTED', 'CANCELLED', 'EXPIRED')),
  current_revision integer NOT NULL DEFAULT 1,
  reply_due_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (buyer_company_id, submission_key) REFERENCES ws_submissions (company_id, key),
  UNIQUE (buyer_company_id, submission_key, seller_company_id),
  CHECK (buyer_company_id <> seller_company_id)
);
CREATE INDEX ws_requests_buyer ON ws_requests (buyer_company_id, created_at DESC, id);
CREATE INDEX ws_requests_seller ON ws_requests (seller_company_id, created_at DESC, id);
CREATE INDEX ws_requests_due ON ws_requests (reply_due_at) WHERE state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED');

CREATE TABLE ws_revisions (
  request_id uuid NOT NULL REFERENCES ws_requests (id),
  revision_no integer NOT NULL CHECK (revision_no BETWEEN 1 AND 50),
  side text NOT NULL CHECK (side IN ('buyer', 'seller')),
  desired_date date NOT NULL,
  delivery_mode text NOT NULL CHECK (delivery_mode IN ('delivery', 'pickup')),
  delivery_cost_minor bigint CHECK (delivery_cost_minor BETWEEN 0 AND 1000000000000),
  comment text CHECK (char_length(comment) BETWEEN 1 AND 1000),
  total_minor bigint NOT NULL CHECK (total_minor > 0),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, revision_no)
);

-- The snapshot. It names the goods as they were sent; the listing may change or go away later.
CREATE TABLE ws_revision_lines (
  request_id uuid NOT NULL,
  revision_no integer NOT NULL,
  line_no integer NOT NULL CHECK (line_no BETWEEN 1 AND 200),
  listing_id uuid NOT NULL,
  sku text NOT NULL,
  name_ru text NOT NULL,
  name_kk text,
  sell_unit text NOT NULL,
  pack_size numeric(18,3) NOT NULL,
  base_unit text NOT NULL,
  qty numeric(18,3) NOT NULL CHECK (qty > 0),
  price_minor bigint NOT NULL CHECK (price_minor > 0),
  price_kind text NOT NULL CHECK (price_kind IN ('base', 'group', 'contract', 'proposed')),
  vat text NOT NULL,
  line_total_minor bigint NOT NULL CHECK (line_total_minor > 0),
  PRIMARY KEY (request_id, revision_no, line_no),
  FOREIGN KEY (request_id, revision_no) REFERENCES ws_revisions (request_id, revision_no)
);

CREATE TABLE ws_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES ws_requests (id),
  from_state text,
  to_state text NOT NULL,
  revision_no integer NOT NULL,
  side text NOT NULL CHECK (side IN ('buyer', 'seller', 'system')),
  actor_id uuid,
  reason text CHECK (char_length(reason) BETWEEN 1 AND 500),
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ws_events_request ON ws_events (request_id, id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ws_basket_lines', 'ws_submissions', 'ws_requests', 'ws_revisions', 'ws_revision_lines', 'ws_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, smpl_app', t);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', t || '_owner', t);
  END LOOP;
END;
$$;
REVOKE ALL ON SEQUENCE ws_request_no FROM PUBLIC, smpl_app;

CREATE FUNCTION ws_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Sent terms cannot be changed';
END;
$$;
CREATE TRIGGER ws_revisions_immutable BEFORE UPDATE OR DELETE ON ws_revisions FOR EACH ROW EXECUTE FUNCTION ws_immutable();
CREATE TRIGGER ws_revision_lines_immutable BEFORE UPDATE OR DELETE ON ws_revision_lines FOR EACH ROW EXECUTE FUNCTION ws_immutable();
CREATE TRIGGER ws_events_immutable BEFORE UPDATE OR DELETE ON ws_events FOR EACH ROW EXECUTE FUNCTION ws_immutable();

-- ---------- the selection of goods ----------

CREATE FUNCTION ws_my_location(place uuid, company uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.ws_locations WHERE id = place AND company_id = company AND archived_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Location not found';
  END IF;
END;
$$;

-- Every line of a selection with the price and the rules as they are now. The view and the sending both read this.
CREATE FUNCTION ws_basket_rows(company uuid, place uuid) RETURNS TABLE (listing ws_listings, qty numeric, shown bigint, kind text, price_minor bigint, vat text, total bigint, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g, b.qty, b.shown_price_minor, p.kind, p.price_minor, p.vat, round(p.price_minor * b.qty)::bigint,
    CASE WHEN NOT public.ws_visible(g, company) OR g.availability = 'unavailable' THEN 'unavailable'
      WHEN p.price_minor IS NULL THEN 'no_price'
      WHEN b.qty < g.min_qty OR mod(b.qty, g.order_multiple) <> 0 THEN 'quantity'
      WHEN p.price_minor <> b.shown_price_minor THEN 'price_changed'
      ELSE 'ok' END
  FROM public.ws_basket_lines b JOIN public.ws_listings g ON g.id = b.listing_id
  LEFT JOIN LATERAL public.ws_price(g.id, company, b.qty) p ON true
  WHERE b.company_id = company AND b.location_id = place;
$$;

CREATE FUNCTION ws_basket(place uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'read');
  city text;
BEGIN
  PERFORM public.ws_my_location(place, buyer);
  SELECT city_code INTO city FROM public.ws_locations WHERE id = place;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('seller', public.ws_party(s.seller), 'terms', t.terms, 'lines', s.lines, 'totalMinor', s.total::text,
      'missingMinor', greatest(0, coalesce((t.terms->>'minTotalMinor')::bigint, 0) - s.total)::text,
      'cityServed', coalesce(t.terms->'cityCodes' ? city, false),
      'ready', s.ready AND t.terms IS NOT NULL AND s.total >= (t.terms->>'minTotalMinor')::bigint
        AND ((t.terms->>'pickup')::boolean OR t.terms->'cityCodes' ? city)) ORDER BY s.seller), '[]'::jsonb)
    FROM (SELECT (r.listing).seller_company_id AS seller, coalesce(sum(r.total) FILTER (WHERE r.state IN ('ok', 'price_changed')), 0)::bigint AS total,
        bool_and(r.state = 'ok') AS ready,
        jsonb_agg(public.ws_listing_json(r.listing) - 'availabilityAt' || jsonb_build_object('qty', public.rfq_qty_text(r.qty), 'priceMinor', r.price_minor::text,
          'shownPriceMinor', r.shown::text, 'own', r.kind <> 'base', 'vat', r.vat, 'totalMinor', r.total::text, 'state', r.state)
          -- Goods that went out of sight keep their name only.
          - CASE WHEN r.state = 'unavailable' THEN ARRAY['priceMinor', 'totalMinor', 'vat', 'own'] ELSE '{}'::text[] END
          ORDER BY (r.listing).name_ru, (r.listing).id) AS lines
      FROM public.ws_basket_rows(buyer, place) r GROUP BY 1) s
    CROSS JOIN LATERAL (SELECT public.ws_terms_json(s.seller) AS terms) t);
END;
$$;

-- Puts goods into the selection, changes the quantity, accepts a new price (the same call again), or takes them out (qty null).
CREATE FUNCTION ws_basket_set(place uuid, target uuid, form jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
  g public.ws_listings%ROWTYPE;
  amount numeric;
  price bigint;
BEGIN
  PERFORM public.ws_my_location(place, buyer);
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-basket:' || buyer || place, 0));
  IF form->'qty' IS NULL OR jsonb_typeof(form->'qty') = 'null' THEN
    DELETE FROM public.ws_basket_lines WHERE company_id = buyer AND location_id = place AND listing_id = target;
    RETURN;
  END IF;
  SELECT * INTO g FROM public.ws_listings WHERE id = target;
  IF NOT FOUND OR NOT public.ws_visible(g, buyer) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
  IF g.availability = 'unavailable' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'unavailable'; END IF;
  amount := public.ws_form_qty(form, 'qty', g.sell_unit, NULL);
  IF amount < g.min_qty THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'qty', DETAIL = 'minimum'; END IF;
  IF mod(amount, g.order_multiple) <> 0 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'qty', DETAIL = 'multiple'; END IF;
  SELECT p.price_minor INTO price FROM public.ws_price(target, buyer, amount) p;
  IF price IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'no_price'; END IF;
  IF price * amount > 1000000000000000 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'qty', DETAIL = 'too_large'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ws_basket_lines WHERE company_id = buyer AND location_id = place AND listing_id = target)
     AND (SELECT count(*) FROM public.ws_basket_lines WHERE company_id = buyer AND location_id = place) >= 200 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'too_many_lines';
  END IF;
  INSERT INTO public.ws_basket_lines (company_id, location_id, listing_id, qty, shown_price_minor) VALUES (buyer, place, target, amount, price)
  ON CONFLICT (company_id, location_id, listing_id) DO UPDATE SET qty = EXCLUDED.qty, shown_price_minor = EXCLUDED.shown_price_minor, updated_at = now();
END;
$$;

-- A day the seller works on, not earlier than its cut-off allows and not later than 90 days.
CREATE FUNCTION ws_form_date(form jsonb, seller uuid) RETURNS date
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  terms jsonb := public.ws_terms_json(seller);
  value date;
BEGIN
  IF jsonb_typeof(form->'desiredDate') IS DISTINCT FROM 'string' OR form->>'desiredDate' !~ '^\d{4}-\d\d-\d\d$' OR NOT pg_input_is_valid(form->>'desiredDate', 'date') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'desiredDate';
  END IF;
  value := (form->>'desiredDate')::date;
  IF value < (terms->>'earliestDate')::date OR value > public.ws_today() + 90 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'desiredDate', DETAIL = 'range';
  END IF;
  IF NOT terms->'weekdays' @> to_jsonb(extract(isodow FROM value)::integer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'desiredDate', DETAIL = 'weekday';
  END IF;
  RETURN value;
END;
$$;

CREATE FUNCTION ws_event(request uuid, was text, became text, revision integer, by_side text, why text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.ws_events (request_id, from_state, to_state, revision_no, side, actor_id, reason)
  VALUES (request, was, became, revision, by_side, CASE WHEN by_side <> 'system' THEN nullif(current_setting('smpl.user_id', true), '')::uuid END, why);
$$;

-- form: {locationId, sellers: [{sellerId, totalMinor, desiredDate, deliveryMode, comment}]}. One transaction: each seller gets its own
-- request or nobody gets any. totalMinor is what the buyer saw; anything different now stops the sending.
CREATE FUNCTION ws_submit(form jsonb, submission text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
  place uuid;
  city text;
  place_card jsonb;
  earlier jsonb;
  part jsonb;
  shop uuid;
  terms jsonb;
  mode text;
  wanted date;
  total bigint;
  lines integer;
  bad integer;
  note text;
  request uuid;
BEGIN
  IF submission IS NULL OR submission !~ '^[A-Za-z0-9_-]{8,80}$' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'Idempotency-Key'; END IF;
  IF jsonb_typeof(form) <> 'object' OR NOT pg_input_is_valid(coalesce(form->>'locationId', ''), 'uuid') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'locationId';
  END IF;
  IF jsonb_typeof(form->'sellers') IS DISTINCT FROM 'array' OR jsonb_array_length(form->'sellers') NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'sellers';
  END IF;
  -- One sending at a time for a company: a repeated key waits here and then finds the first result.
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-submit:' || buyer, 0));
  SELECT s.form INTO earlier FROM public.ws_submissions s WHERE s.company_id = buyer AND s.key = submission;
  IF FOUND THEN
    IF earlier <> form THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'key_reused'; END IF;
    RETURN (SELECT jsonb_agg(r.id ORDER BY r.public_no) FROM public.ws_requests r WHERE r.buyer_company_id = buyer AND r.submission_key = submission);
  END IF;
  place := (form->>'locationId')::uuid;
  PERFORM public.ws_my_location(place, buyer);
  PERFORM pg_advisory_xact_lock(hashtextextended('ws-basket:' || buyer || place, 0));
  SELECT l.city_code, jsonb_build_object('name', l.name, 'cityCode', l.city_code, 'address', l.address) INTO city, place_card FROM public.ws_locations l WHERE l.id = place;
  PERFORM public.rfq_check_quota(buyer, 'supply_requests', (SELECT count(*) FROM public.ws_requests
    WHERE buyer_company_id = buyer AND created_at > statement_timestamp() - interval '24 hours') + jsonb_array_length(form->'sellers') - 1, 100);
  INSERT INTO public.ws_submissions (company_id, key, form, created_by)
  VALUES (buyer, submission, form, nullif(current_setting('smpl.user_id', true), '')::uuid);

  FOR part IN SELECT * FROM jsonb_array_elements(form->'sellers') LOOP
    IF jsonb_typeof(part) <> 'object' OR NOT pg_input_is_valid(coalesce(part->>'sellerId', ''), 'uuid') THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'sellerId';
    END IF;
    shop := (part->>'sellerId')::uuid;
    -- Prices and goods of this seller stand still until the commit.
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('ws-goods:' || shop, 0));
    PERFORM 1 FROM public.ws_listings g JOIN public.ws_basket_lines b ON b.listing_id = g.id
      WHERE b.company_id = buyer AND b.location_id = place AND g.seller_company_id = shop ORDER BY g.id FOR SHARE OF g;
    SELECT count(*), count(*) FILTER (WHERE r.state <> 'ok'), coalesce(sum(r.total), 0) INTO lines, bad, total
    FROM public.ws_basket_rows(buyer, place) r WHERE (r.listing).seller_company_id = shop;
    IF lines = 0 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'basket_changed'; END IF;
    IF bad > 0 OR part->>'totalMinor' IS DISTINCT FROM total::text THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'basket_changed'; END IF;
    terms := public.ws_terms_json(shop);
    IF terms IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'no_terms'; END IF;
    IF total < (terms->>'minTotalMinor')::bigint THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'below_minimum'; END IF;
    mode := public.rfq_form_choice(part, 'deliveryMode', ARRAY['delivery', 'pickup'], NULL);
    IF mode IS NULL OR NOT (terms->>mode)::boolean THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'deliveryMode'; END IF;
    IF mode = 'delivery' AND NOT terms->'cityCodes' ? city THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'city_not_served'; END IF;
    wanted := public.ws_form_date(part, shop);
    note := public.rfq_form_text(part, 'comment', 'comment', 1, 1000, false);

    INSERT INTO public.ws_clients (seller_company_id, buyer_company_id) VALUES (shop, buyer) ON CONFLICT DO NOTHING;
    INSERT INTO public.ws_requests (buyer_company_id, seller_company_id, location_id, place, submission_key, reply_due_at)
    VALUES (buyer, shop, place, place_card, submission, now() + interval '3 days') RETURNING id INTO request;
    INSERT INTO public.ws_revisions (request_id, revision_no, side, desired_date, delivery_mode, comment, total_minor, created_by)
    VALUES (request, 1, 'buyer', wanted, mode, note, total, nullif(current_setting('smpl.user_id', true), '')::uuid);
    INSERT INTO public.ws_revision_lines (request_id, revision_no, line_no, listing_id, sku, name_ru, name_kk, sell_unit, pack_size, base_unit,
      qty, price_minor, price_kind, vat, line_total_minor)
    SELECT request, 1, row_number() OVER (ORDER BY (r.listing).name_ru, (r.listing).id), (r.listing).id, (r.listing).sku, (r.listing).name_ru, (r.listing).name_kk,
      (r.listing).sell_unit, (r.listing).pack_size, (r.listing).base_unit, r.qty, r.price_minor, r.kind, r.vat, r.total
    FROM public.ws_basket_rows(buyer, place) r WHERE (r.listing).seller_company_id = shop;
    DELETE FROM public.ws_basket_lines b USING public.ws_listings g
    WHERE b.company_id = buyer AND b.location_id = place AND g.id = b.listing_id AND g.seller_company_id = shop;
    PERFORM public.ws_event(request, NULL, 'SUBMITTED', 1, 'buyer', NULL);
  END LOOP;
  RETURN (SELECT jsonb_agg(r.id ORDER BY r.public_no) FROM public.ws_requests r WHERE r.buyer_company_id = buyer AND r.submission_key = submission);
END;
$$;

-- ---------- reading requests ----------

CREATE FUNCTION ws_expire() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT id, state, current_revision FROM public.ws_requests
    WHERE reply_due_at < now() AND state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED')
    ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.ws_requests SET state = 'EXPIRED', updated_at = now() WHERE id = r.id;
    PERFORM public.ws_event(r.id, r.state, 'EXPIRED', r.current_revision, 'system', NULL);
  END LOOP;
END;
$$;

-- The side of the acting company in a request, or "not found": a stranger learns nothing.
CREATE FUNCTION ws_request_side(r ws_requests, permission_needed boolean) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  side text := CASE company WHEN r.buyer_company_id THEN 'buyer' WHEN r.seller_company_id THEN 'seller' END;
BEGIN
  IF side IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  PERFORM public.ws_side(side, CASE WHEN NOT permission_needed THEN 'read' WHEN side = 'buyer' THEN 'buy' ELSE 'sell' END);
  RETURN side;
END;
$$;

CREATE FUNCTION ws_revision_json(request uuid, revision integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('revision', v.revision_no, 'side', v.side, 'desiredDate', v.desired_date, 'deliveryMode', v.delivery_mode,
    'deliveryCostMinor', v.delivery_cost_minor::text, 'comment', v.comment, 'totalMinor', v.total_minor::text, 'at', v.created_at,
    'lines', (SELECT jsonb_agg(jsonb_build_object('lineNo', l.line_no, 'listingId', l.listing_id, 'sku', l.sku, 'nameRu', l.name_ru, 'nameKk', l.name_kk,
        'sellUnit', l.sell_unit, 'packSize', public.rfq_qty_text(l.pack_size), 'baseUnit', l.base_unit, 'qty', public.rfq_qty_text(l.qty),
        'priceMinor', l.price_minor::text, 'own', l.price_kind IN ('group', 'contract'), 'vat', l.vat, 'totalMinor', l.line_total_minor::text) ORDER BY l.line_no)
      FROM public.ws_revision_lines l WHERE l.request_id = v.request_id AND l.revision_no = v.revision_no))
  FROM public.ws_revisions v WHERE v.request_id = request AND v.revision_no = revision;
$$;

CREATE FUNCTION ws_request(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.ws_requests%ROWTYPE;
  side text;
BEGIN
  PERFORM public.ws_expire();
  SELECT * INTO r FROM public.ws_requests WHERE id = request;
  side := public.ws_request_side(r, false);
  RETURN jsonb_build_object('id', r.id, 'publicNo', r.public_no, 'side', side, 'state', r.state, 'revision', r.current_revision,
    'replyDueAt', r.reply_due_at, 'createdAt', r.created_at, 'updatedAt', r.updated_at,
    'party', public.ws_party(CASE side WHEN 'buyer' THEN r.seller_company_id ELSE r.buyer_company_id END),
    'location', r.place,
    'revisions', (SELECT jsonb_agg(public.ws_revision_json(r.id, v.revision_no) ORDER BY v.revision_no) FROM public.ws_revisions v WHERE v.request_id = r.id),
    'events', (SELECT jsonb_agg(jsonb_build_object('from', e.from_state, 'to', e.to_state, 'revision', e.revision_no, 'side', e.side, 'reason', e.reason, 'at', e.at) ORDER BY e.id)
      FROM public.ws_events e WHERE e.request_id = r.id));
END;
$$;

CREATE FUNCTION ws_my_requests(side text, wanted text, page integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid;
BEGIN
  IF side IS NULL OR side NOT IN ('buyer', 'seller') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'side'; END IF;
  company := public.ws_side(side, 'read');
  PERFORM public.ws_expire();
  RETURN (SELECT jsonb_build_object('total', coalesce(max(x.total), 0), 'items', coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'publicNo', x.public_no,
      'state', x.state, 'revision', x.current_revision, 'replyDueAt', x.reply_due_at, 'createdAt', x.created_at, 'party', public.ws_party(x.other),
      'locationName', x.place_name, 'desiredDate', x.desired_date, 'totalMinor', x.total_minor::text, 'lineCount', x.lines) ORDER BY x.created_at DESC, x.id), '[]'::jsonb))
    FROM (SELECT r.*, CASE ws_my_requests.side WHEN 'buyer' THEN r.seller_company_id ELSE r.buyer_company_id END AS other, r.place->>'name' AS place_name, v.desired_date, v.total_minor,
        (SELECT count(*) FROM public.ws_revision_lines n WHERE n.request_id = r.id AND n.revision_no = r.current_revision) AS lines, count(*) OVER () AS total
      FROM public.ws_requests r JOIN public.ws_revisions v ON v.request_id = r.id AND v.revision_no = r.current_revision
      WHERE company = CASE ws_my_requests.side WHEN 'buyer' THEN r.buyer_company_id ELSE r.seller_company_id END AND (wanted IS NULL OR r.state = wanted)
      ORDER BY r.created_at DESC, r.id LIMIT 50 OFFSET page * 50) x);
END;
$$;

-- ---------- moving a request ----------

-- Locks the request for one side and refuses an answer to terms that are no longer the current ones.
CREATE FUNCTION ws_take(request uuid, seen integer) RETURNS ws_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.ws_requests%ROWTYPE;
BEGIN
  PERFORM public.ws_expire();
  SELECT * INTO r FROM public.ws_requests WHERE id = request FOR UPDATE;
  PERFORM public.ws_request_side(r, true);
  IF seen IS DISTINCT FROM r.current_revision THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'revision_changed'; END IF;
  RETURN r;
END;
$$;

CREATE FUNCTION ws_act(request uuid, action text, seen integer, why text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.ws_requests := public.ws_take(request, seen);
  side text := public.ws_request_side(r, true);
  became text;
  reason text := public.rfq_form_text(jsonb_build_object('reason', why), 'reason', 'reason', 3, 500, action = 'reject');
BEGIN
  became := CASE
    WHEN side = 'seller' AND action = 'review' AND r.state = 'SUBMITTED' THEN 'UNDER_REVIEW'
    WHEN side = 'seller' AND action = 'confirm' AND r.state IN ('UNDER_REVIEW', 'BUYER_CONFIRMED') THEN 'SUPPLIER_CONFIRMED'
    WHEN side = 'buyer' AND action = 'confirm' AND r.state = 'PROPOSED_CHANGE' THEN 'BUYER_CONFIRMED'
    WHEN side = 'seller' AND action = 'reject' AND r.state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED') THEN 'REJECTED'
    WHEN side = 'buyer' AND action = 'cancel' AND r.state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED') THEN 'CANCELLED'
    WHEN action = 'close' AND r.state = 'SUPPLIER_CONFIRMED' THEN 'CLOSED_EXTERNALLY' END;
  IF became IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'state'; END IF;
  UPDATE public.ws_requests SET state = became, updated_at = now(),
    reply_due_at = CASE WHEN became IN ('UNDER_REVIEW', 'BUYER_CONFIRMED') THEN greatest(reply_due_at, now() + interval '3 days') ELSE reply_due_at END
  WHERE id = r.id;
  PERFORM public.ws_event(r.id, r.state, became, r.current_revision, side, reason);
END;
$$;

-- The seller's other terms: fewer goods (qty "0" takes a line out), another price, day or way of delivery. The buyer has to agree again.
CREATE FUNCTION ws_propose(request uuid, seen integer, form jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.ws_requests := public.ws_take(request, seen);
  v public.ws_revisions%ROWTYPE;
  l public.ws_revision_lines%ROWTYPE;
  change jsonb;
  used integer := 0;
  given integer;
  changed boolean := false;
  next_no integer := r.current_revision + 1;
  lines public.ws_revision_lines[] := '{}';
  total numeric := 0;
  terms jsonb;
BEGIN
  IF public.ws_request_side(r, true) <> 'seller' OR r.state NOT IN ('UNDER_REVIEW', 'BUYER_CONFIRMED') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'state';
  END IF;
  IF next_no > 50 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'too_many_revisions'; END IF;
  IF jsonb_typeof(form) IS DISTINCT FROM 'object' OR jsonb_typeof(coalesce(form->'lines', '[]')) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lines';
  END IF;
  given := jsonb_array_length(coalesce(form->'lines', '[]'));
  SELECT * INTO v FROM public.ws_revisions WHERE request_id = r.id AND revision_no = r.current_revision;
  FOR l IN SELECT * FROM public.ws_revision_lines WHERE request_id = r.id AND revision_no = r.current_revision ORDER BY line_no LOOP
    SELECT x INTO change FROM jsonb_array_elements(coalesce(form->'lines', '[]')) x WHERE x->'lineNo' = to_jsonb(l.line_no);
    IF FOUND THEN
      used := used + 1;
      IF change->>'qty' = '0' THEN changed := true; CONTINUE; END IF;
      IF change ? 'qty' THEN
        IF public.ws_form_qty(change, 'qty', l.sell_unit, NULL) > l.qty THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'qty', DETAIL = 'more_than_asked'; END IF;
        changed := changed OR (change->>'qty')::numeric <> l.qty;
        l.qty := (change->>'qty')::numeric;
      END IF;
      IF change ? 'priceMinor' THEN
        IF public.rfq_form_money(change, 'priceMinor', 'price', 1) <> l.price_minor THEN
          changed := true; l.price_minor := (change->>'priceMinor')::bigint; l.price_kind := 'proposed';
        END IF;
      END IF;
      IF l.price_minor * l.qty > 1000000000000000 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'price', DETAIL = 'too_large'; END IF;
      l.line_total_minor := round(l.price_minor * l.qty);
    END IF;
    l.revision_no := next_no;
    lines := lines || l;
    total := total + l.line_total_minor;
  END LOOP;
  -- A line number that does not exist or came twice.
  IF used <> given THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lines'; END IF;
  IF cardinality(lines) = 0 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'lines', DETAIL = 'empty'; END IF;
  IF form ? 'desiredDate' AND form->>'desiredDate' IS DISTINCT FROM v.desired_date::text THEN
    v.desired_date := public.ws_form_date(form, r.seller_company_id); changed := true;
  END IF;
  IF form ? 'deliveryMode' AND form->>'deliveryMode' IS DISTINCT FROM v.delivery_mode THEN
    v.delivery_mode := public.rfq_form_choice(form, 'deliveryMode', ARRAY['delivery', 'pickup'], v.delivery_mode); changed := true;
  END IF;
  IF nullif(form->'deliveryCostMinor', 'null') IS NOT NULL THEN
    IF public.rfq_form_money(form, 'deliveryCostMinor', 'deliveryCostMinor', 0) IS DISTINCT FROM v.delivery_cost_minor THEN
      v.delivery_cost_minor := (form->>'deliveryCostMinor')::bigint; changed := true;
    END IF;
  END IF;
  IF NOT changed THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'nothing_changed'; END IF;
  INSERT INTO public.ws_revisions (request_id, revision_no, side, desired_date, delivery_mode, delivery_cost_minor, comment, total_minor, created_by)
  VALUES (r.id, next_no, 'seller', v.desired_date, v.delivery_mode, CASE WHEN v.delivery_mode = 'delivery' THEN v.delivery_cost_minor END,
    public.rfq_form_text(form, 'comment', 'comment', 1, 1000, false), total, nullif(current_setting('smpl.user_id', true), '')::uuid);
  INSERT INTO public.ws_revision_lines SELECT (x).* FROM unnest(lines) AS x;
  UPDATE public.ws_requests SET state = 'PROPOSED_CHANGE', current_revision = next_no, updated_at = now(), reply_due_at = now() + interval '3 days' WHERE id = r.id;
  PERFORM public.ws_event(r.id, r.state, 'PROPOSED_CHANGE', next_no, 'seller', NULL);
END;
$$;

-- Puts the goods of an earlier request into the selection at today's prices. Says what could not be repeated and what costs differently.
CREATE FUNCTION ws_repeat(request uuid, place uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.ws_side('buyer', 'buy');
  r public.ws_requests%ROWTYPE;
  l public.ws_revision_lines%ROWTYPE;
  price bigint;
  why text;
  added integer := 0;
  skipped jsonb := '[]'::jsonb;
  repriced jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO r FROM public.ws_requests WHERE id = request AND buyer_company_id = buyer;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  PERFORM public.ws_my_location(place, buyer);
  FOR l IN SELECT * FROM public.ws_revision_lines WHERE request_id = r.id AND revision_no = r.current_revision ORDER BY line_no LOOP
    BEGIN
      PERFORM public.ws_basket_set(place, l.listing_id, jsonb_build_object('qty', public.rfq_qty_text(l.qty)));
      added := added + 1;
      SELECT b.shown_price_minor INTO price FROM public.ws_basket_lines b WHERE b.company_id = buyer AND b.location_id = place AND b.listing_id = l.listing_id;
      IF price <> l.price_minor THEN
        repriced := repriced || jsonb_build_array(jsonb_build_object('nameRu', l.name_ru, 'nameKk', l.name_kk, 'wasMinor', l.price_minor::text, 'nowMinor', price::text));
      END IF;
    EXCEPTION WHEN SQLSTATE 'SM140' OR SQLSTATE 'SM141' OR SQLSTATE 'SM142' THEN
      GET STACKED DIAGNOSTICS why = MESSAGE_TEXT;
      skipped := skipped || jsonb_build_array(jsonb_build_object('nameRu', l.name_ru, 'nameKk', l.name_kk,
        'reason', CASE why WHEN 'qty' THEN 'quantity' WHEN 'Listing not found' THEN 'unavailable' ELSE why END));
    END;
  END LOOP;
  RETURN jsonb_build_object('added', added, 'skipped', skipped, 'repriced', repriced);
END;
$$;

-- ---------- a company that closes ----------

-- As in migration 074, and its wholesale side goes too: goods are withdrawn, open requests end, addresses are erased.
CREATE OR REPLACE FUNCTION company_close(company uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE
  r record;
BEGIN
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company) THEN RETURN; END IF;
  UPDATE public.purchase_requests SET status = CASE WHEN published_at IS NULL THEN 'cancelled' ELSE 'closed' END, closed_at = now(),
    close_reason = CASE WHEN published_at IS NOT NULL THEN 'other' END, updated_at = now()
  WHERE buyer_company_id = company AND status IN ('draft', 'open', 'pending_moderation');
  UPDATE public.offers SET status = 'withdrawn', withdrawn_at = now(), updated_at = now() WHERE supplier_company_id = company AND status = 'active';
  DELETE FROM public.company_rfq_contacts WHERE company_id = company;
  FOR r IN SELECT id, state, current_revision, buyer_company_id FROM public.ws_requests WHERE company IN (buyer_company_id, seller_company_id)
      AND state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED') FOR UPDATE LOOP
    UPDATE public.ws_requests SET state = CASE WHEN r.buyer_company_id = company THEN 'CANCELLED' ELSE 'REJECTED' END, updated_at = now() WHERE id = r.id;
    PERFORM public.ws_event(r.id, r.state, CASE WHEN r.buyer_company_id = company THEN 'CANCELLED' ELSE 'REJECTED' END, r.current_revision, 'system', NULL);
  END LOOP;
  UPDATE public.ws_listings SET status = 'archived', version = version + 1, updated_at = now() WHERE seller_company_id = company AND status = 'active';
  UPDATE public.ws_locations SET address = NULL, name = '-', archived_at = coalesce(archived_at, now()) WHERE company_id = company;
  UPDATE public.ws_requests SET place = place || '{"name": "-", "address": null}' WHERE buyer_company_id = company;
  DELETE FROM public.ws_basket_lines WHERE company_id = company;
  DELETE FROM public.ws_clients WHERE company IN (seller_company_id, buyer_company_id);
  UPDATE public.companies SET legal_name = public.company_neutral_name(company), commercial_name = NULL, bin = NULL, authority_basis = NULL WHERE id = company;
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES ('company', company) ON CONFLICT DO NOTHING;
END;
$$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ws\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION ws_basket(uuid), ws_basket_set(uuid, uuid, jsonb), ws_submit(jsonb, text), ws_request(uuid), ws_my_requests(text, text, integer),
  ws_act(uuid, text, integer, text), ws_propose(uuid, integer, jsonb), ws_repeat(uuid, uuid) TO smpl_app;
