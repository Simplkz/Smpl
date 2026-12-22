-- TAP-066 (CR-003, W12): finding supply requests, one file with what was found, and a simple summary for the seller.
-- The list, the file and the summary take their requests from one place, so they cannot disagree and never leave the company's own requests.

-- form: q - a number, the other side's name as it is shown, goods or SKU of the current terms; state; from, to - days of sending by Aktobe time.
CREATE FUNCTION ws_found_requests(company uuid, side text, form jsonb) RETURNS SETOF ws_requests
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.wholesale = 'on'
AS $$
DECLARE
  needle text := nullif(replace(replace(replace(lower(btrim(coalesce(form->>'q', ''))), '\', '\\'), '%', '\%'), '_', '\_'), '');
  first_day date := (form->>'from')::date;
  last_day date := (form->>'to')::date;
BEGIN
  IF first_day > last_day THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'to', DETAIL = 'range'; END IF;
  RETURN QUERY SELECT r.* FROM public.ws_requests r
    WHERE company = CASE side WHEN 'buyer' THEN r.buyer_company_id ELSE r.seller_company_id END
      AND (form->>'state' IS NULL OR r.state = form->>'state')
      AND (first_day IS NULL OR r.created_at >= first_day::timestamp AT TIME ZONE 'Asia/Aqtobe')
      AND (last_day IS NULL OR r.created_at < (last_day + 1)::timestamp AT TIME ZONE 'Asia/Aqtobe')
      AND (needle IS NULL OR lower(r.public_no) LIKE '%' || needle || '%'
        -- The name on the screen only: a search must not tell what the page does not show.
        OR EXISTS (SELECT 1 FROM public.companies c WHERE c.id = CASE side WHEN 'buyer' THEN r.seller_company_id ELSE r.buyer_company_id END
          AND lower(coalesce(c.commercial_name, c.legal_name)) LIKE '%' || needle || '%')
        OR EXISTS (SELECT 1 FROM public.ws_revision_lines n WHERE n.request_id = r.id AND n.revision_no = r.current_revision
          AND lower(concat_ws(' ', n.name_ru, n.name_kk, n.sku)) LIKE '%' || needle || '%'));
END;
$$;

DROP FUNCTION ws_my_requests(text, text, integer);
CREATE FUNCTION ws_my_requests(side text, form jsonb, page integer) RETURNS jsonb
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
      FROM public.ws_found_requests(company, ws_my_requests.side, form) r JOIN public.ws_revisions v ON v.request_id = r.id AND v.revision_no = r.current_revision
      ORDER BY r.created_at DESC, r.id LIMIT 50 OFFSET page * 50) x);
END;
$$;

-- What was found, line by line, for a file. More than 5000 lines are refused, not cut: a file with a part of the lines would look complete.
CREATE FUNCTION ws_seller_lines(form jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.ws_side('seller', 'read');
  result jsonb;
BEGIN
  PERFORM public.ws_expire();
  SELECT coalesce(jsonb_agg(jsonb_build_object('publicNo', x.public_no, 'sentOn', (x.created_at AT TIME ZONE 'Asia/Aqtobe')::date, 'state', x.state, 'buyer', public.ws_party(x.buyer_company_id)->>'name',
      'place', x.place->>'name', 'cityCode', x.place->>'cityCode', 'desiredDate', x.desired_date, 'deliveryMode', x.delivery_mode, 'revision', x.current_revision, 'lineNo', x.line_no,
      'deliveryCostMinor', x.delivery_cost_minor::text, 'sku', x.sku, 'nameRu', x.name_ru, 'sellUnit', x.sell_unit, 'qty', public.rfq_qty_text(x.qty),
      'priceMinor', x.price_minor::text, 'vat', x.vat, 'totalMinor', x.line_total_minor::text) ORDER BY x.created_at DESC, x.id, x.line_no), '[]'::jsonb) INTO result
  FROM (SELECT r.*, v.desired_date, v.delivery_mode, v.delivery_cost_minor, n.line_no, n.sku, n.name_ru, n.sell_unit, n.qty, n.price_minor, n.vat, n.line_total_minor
    FROM public.ws_found_requests(company, 'seller', form) r
    JOIN public.ws_revisions v ON v.request_id = r.id AND v.revision_no = r.current_revision
    JOIN public.ws_revision_lines n ON n.request_id = r.id AND n.revision_no = r.current_revision
    ORDER BY r.created_at DESC, r.id, n.line_no LIMIT 5001) x;
  IF jsonb_array_length(result) > 5000 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'too_many_rows'; END IF;
  RETURN result;
END;
$$;

-- The seller's numbers for a period, the last 30 days by default. "Agreed" is what the seller confirmed: a preliminary agreement, not a sale.
CREATE FUNCTION ws_seller_summary(form jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.ws_side('seller', 'read');
  last_day date := coalesce((form->>'to')::date, public.ws_today());
  first_day date := coalesce((form->>'from')::date, last_day - 29);
  result jsonb;
BEGIN
  PERFORM public.ws_expire();
  WITH found AS MATERIALIZED (
    SELECT r.id, r.state, r.buyer_company_id, r.created_at, r.current_revision, v.total_minor, r.state IN ('SUPPLIER_CONFIRMED', 'CLOSED_EXTERNALLY') AS agreed
    FROM public.ws_found_requests(company, 'seller', jsonb_build_object('from', first_day, 'to', last_day)) r
    JOIN public.ws_revisions v ON v.request_id = r.id AND v.revision_no = r.current_revision
  ), goods AS (
    SELECT n.listing_id, n.sell_unit, (array_agg(n.sku ORDER BY f.created_at DESC))[1] AS sku, (array_agg(n.name_ru ORDER BY f.created_at DESC))[1] AS name_ru,
      (array_agg(n.name_kk ORDER BY f.created_at DESC))[1] AS name_kk, count(DISTINCT f.id) AS requests,
      coalesce(sum(n.qty) FILTER (WHERE f.agreed), 0) AS qty, coalesce(sum(n.line_total_minor) FILTER (WHERE f.agreed), 0) AS total
    FROM found f JOIN public.ws_revision_lines n ON n.request_id = f.id AND n.revision_no = f.current_revision GROUP BY n.listing_id, n.sell_unit
  ), clients AS (
    SELECT f.buyer_company_id, count(*) AS requests, count(*) FILTER (WHERE f.agreed) AS agreed, coalesce(sum(f.total_minor) FILTER (WHERE f.agreed), 0) AS total
    FROM found f GROUP BY f.buyer_company_id
  )
  SELECT jsonb_build_object('from', first_day, 'to', last_day, 'total', (SELECT count(*) FROM found),
    'open', (SELECT count(*) FROM found WHERE state IN ('SUBMITTED', 'UNDER_REVIEW', 'PROPOSED_CHANGE', 'BUYER_CONFIRMED')),
    'agreed', (SELECT count(*) FROM found WHERE agreed), 'lost', (SELECT count(*) FROM found WHERE state IN ('REJECTED', 'CANCELLED', 'EXPIRED')),
    'expired', (SELECT count(*) FROM found WHERE state = 'EXPIRED'),
    'agreedMinor', (SELECT coalesce(sum(total_minor) FILTER (WHERE agreed), 0)::text FROM found),
    'goodsCount', (SELECT count(*) FROM goods), 'clientCount', (SELECT count(*) FROM clients),
    'goods', (SELECT coalesce(jsonb_agg(jsonb_build_object('listingId', x.listing_id, 'sku', x.sku, 'nameRu', x.name_ru, 'nameKk', x.name_kk, 'sellUnit', x.sell_unit,
        'requests', x.requests, 'agreedQty', public.rfq_qty_text(x.qty), 'agreedMinor', x.total::text) ORDER BY x.total DESC, x.requests DESC, x.sku, x.listing_id), '[]'::jsonb)
      FROM (SELECT * FROM goods ORDER BY total DESC, requests DESC, sku, listing_id LIMIT 20) x),
    'clients', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', public.ws_party(x.buyer_company_id)->>'name', 'requests', x.requests, 'agreed', x.agreed, 'agreedMinor', x.total::text)
        ORDER BY x.total DESC, x.requests DESC, x.buyer_company_id), '[]'::jsonb)
      FROM (SELECT * FROM clients ORDER BY total DESC, requests DESC, buyer_company_id LIMIT 20) x)) INTO result;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION ws_found_requests(uuid, text, jsonb), ws_my_requests(text, jsonb, integer), ws_seller_lines(jsonb), ws_seller_summary(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ws_my_requests(text, jsonb, integer), ws_seller_lines(jsonb), ws_seller_summary(jsonb) TO smpl_app;
