-- T-002: the seller of every catalog card carries a reputation summary: level, status, average rating and
-- rating count. Subscriptions and promotion play no part in it (D-004).
--
-- One pass for the whole page: the order counts behind ADR-002 move into the set-based
-- seller_reputation_inputs(companies, as_of), which both compute_seller_reputation and the catalog use, so
-- the card always matches GET /v1/storefronts/{slug}/reputation. The formula and the level thresholds
-- (seller_reputation_score) and the rating summary keep their bodies word for word; only their language
-- becomes plpgsql. SQL functions with a SET clause cannot be inlined and PostgreSQL plans them again in every
-- statement; plpgsql keeps the plan for the life of the pooled connection.

-- Counts for any set of sellers, exactly as compute_seller_reputation counted them in 041_order_claims.sql.
-- Sellers without orders get zeros.
CREATE FUNCTION seller_reputation_inputs(companies uuid[], as_of timestamptz)
RETURNS TABLE (seller uuid, sales integer, cancel_x integer, late_x integer, late_n integer,
  claim_x integer, claim_n integer, completion_x integer, completion_n integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  -- MATERIALIZED: each order's facts are looked up once, not once per counter below.
  WITH orders AS MATERIALIZED (
    SELECT o.company_id, o.id, o.status, o.created_at, o.ship_by,
      (SELECT min(e.occurred_at) FROM public.seller_order_events e WHERE e.order_id = o.id AND e.to_status = 'shipped') AS shipped_at,
      EXISTS (SELECT 1 FROM public.order_cancellations c WHERE c.order_id = o.id
        AND (c.reason = 'no_payment' OR (c.reason = 'buyer_request' AND c.buyer_confirmed_at IS NOT NULL))) AS neutral,
      (SELECT r.requires_goods FROM public.order_returns r WHERE r.order_id = o.id) AS return_requires_goods,
      (SELECT c.outcome FROM public.order_claims c WHERE c.order_id = o.id AND c.closed_at <= as_of) AS claim_outcome
    FROM public.buyer_orders o
    WHERE o.company_id = ANY (companies) AND o.created_at > as_of - interval '180 days' AND o.created_at <= as_of
  ),
  sold AS (
    SELECT s.*,
      s.ship_by IS NOT NULL AND s.return_requires_goods IS DISTINCT FROM false
        AND (s.shipped_at IS NOT NULL OR s.ship_by < as_of) AS in_delivery,
      s.created_at <= as_of - interval '30 days' AND s.return_requires_goods IS NULL AS is_mature
    FROM orders s WHERE NOT s.neutral
  ),
  counts AS (
    SELECT s.company_id,
      count(*)::int AS sales,
      (count(*) FILTER (WHERE s.status = 'cancelled'))::int AS cancel_x,
      (count(*) FILTER (WHERE s.in_delivery AND coalesce(s.shipped_at, as_of) > s.ship_by))::int AS late_x,
      (count(*) FILTER (WHERE s.in_delivery))::int AS late_n,
      (count(*) FILTER (WHERE s.claim_outcome = 'buyer_favour'))::int AS claim_x,
      (count(*) FILTER (WHERE s.shipped_at IS NOT NULL OR s.claim_outcome = 'buyer_favour'))::int AS claim_n,
      (count(*) FILTER (WHERE s.is_mature AND s.status = 'completed'))::int AS completion_x,
      (count(*) FILTER (WHERE s.is_mature))::int AS completion_n
    FROM sold s GROUP BY s.company_id
  )
  SELECT requested.id, coalesce(k.sales, 0), coalesce(k.cancel_x, 0), coalesce(k.late_x, 0), coalesce(k.late_n, 0),
    coalesce(k.claim_x, 0), coalesce(k.claim_n, 0), coalesce(k.completion_x, 0), coalesce(k.completion_n, 0)
  FROM (SELECT DISTINCT unnest(companies) AS id) AS requested
  LEFT JOIN counts k ON k.company_id = requested.id;
END;
$$;

-- ADR-002 formula version 1, body unchanged from 039_seller_reputation.sql.
CREATE OR REPLACE FUNCTION seller_reputation_score(
  sales integer, cancel_x integer, cancel_n integer, late_x integer, late_n integer,
  claim_x integer, claim_n integer, completion_x integer, completion_n integer
) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN (
  WITH smoothed AS (
    SELECT (cancel_x + 10 * 0.05) / (cancel_n + 10.0) AS cancel,
           (late_x + 10 * 0.10) / (late_n + 10.0) AS late,
           (claim_x + 10 * 0.03) / (claim_n + 10.0) AS claim,
           (completion_x + 10 * 0.85) / (completion_n + 10.0) AS completion
  ),
  scored AS (
    SELECT *, round(100 * (0.35 * completion + 0.25 * (1 - late) + 0.25 * (1 - claim) + 0.15 * (1 - cancel)), 1) AS score
    FROM smoothed
  )
  SELECT jsonb_build_object(
    'formulaVersion', 1,
    'index', score::text,
    'level', CASE
      WHEN sales < 10 THEN NULL
      -- Claims are not measured before buyer protection (M3); their gate applies once they are.
      WHEN score >= 95 AND cancel <= 0.02 AND late <= 0.08 AND (claim_n = 0 OR claim <= 0.02) THEN 5
      WHEN score >= 90 THEN 4
      WHEN score >= 80 THEN 3
      WHEN score >= 65 THEN 2
      ELSE 1 END,
    'smoothed', jsonb_build_object('cancellations', round(cancel, 4)::text, 'lateShipments', round(late, 4)::text,
      'claims', round(claim, 4)::text, 'completion', round(completion, 4)::text)
  ) FROM scored);
END;
$$;

-- Body unchanged from 039_seller_reputation.sql.
CREATE OR REPLACE FUNCTION review_rating_summary(ratings smallint[]) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN (
  SELECT jsonb_build_object(
    'count', coalesce(cardinality(ratings), 0),
    'average', CASE WHEN coalesce(cardinality(ratings), 0) = 0 THEN NULL
      ELSE round((SELECT avg(value) FROM unnest(ratings) value), 1)::text END,
    'distribution', jsonb_build_object(
      '5', (SELECT count(*) FROM unnest(ratings) value WHERE value = 5),
      '4', (SELECT count(*) FROM unnest(ratings) value WHERE value = 4),
      '3', (SELECT count(*) FROM unnest(ratings) value WHERE value = 3),
      '2', (SELECT count(*) FROM unnest(ratings) value WHERE value = 2),
      '1', (SELECT count(*) FROM unnest(ratings) value WHERE value = 1))
  ));
END;
$$;

-- The one place that says when a seller has enough sales to be rated (ADR-002: 10 sales in 180 days).
CREATE FUNCTION seller_reputation_status(sales integer) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN CASE WHEN sales < 10 THEN 'insufficient' ELSE 'rated' END;

-- Same output as 041_order_claims.sql; the counts now come from seller_reputation_inputs.
CREATE OR REPLACE FUNCTION compute_seller_reputation(company uuid, as_of timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN (
  SELECT public.seller_reputation_score(i.sales, i.cancel_x, i.sales, i.late_x, i.late_n, i.claim_x, i.claim_n,
      i.completion_x, i.completion_n)
    || jsonb_build_object(
      'windowDays', 180, 'asOf', as_of, 'sales', i.sales,
      'status', public.seller_reputation_status(i.sales),
      'metrics', jsonb_build_object(
        'cancellations', jsonb_build_object('count', i.cancel_x, 'total', i.sales),
        'lateShipments', jsonb_build_object('count', i.late_x, 'total', i.late_n),
        'completion', jsonb_build_object('count', i.completion_x, 'total', i.completion_n),
        'claims', jsonb_build_object('count', i.claim_x, 'total', i.claim_n, 'measured', true)),
      'ratings', public.review_rating_summary(ARRAY(
        SELECT r.rating FROM public.product_reviews r WHERE r.company_id = company AND r.hidden_at IS NULL)),
      'handlingDays', (SELECT c.handling_days FROM public.companies c WHERE c.id = company))
  FROM public.seller_reputation_inputs(ARRAY[company], as_of) AS i);
END;
$$;

REVOKE ALL ON FUNCTION seller_reputation_inputs(uuid[], timestamptz), seller_reputation_status(integer)
  FROM PUBLIC, smpl_app;

CREATE OR REPLACE FUNCTION read_public_catalog(
  search_term text, min_price bigint, max_price bigint, available boolean,
  after_value numeric, after_sku text, after_slug text, selected_category text, sort_mode text
)
RETURNS jsonb
-- plpgsql keeps the plan of this query for the pooled connection; as an SQL function it was planned on
-- every request, which the seller summary made noticeably dearer.
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN (
  WITH matches AS (
    SELECT p.*,
      CASE sort_mode
        WHEN 'price-asc' THEN p.price_minor::numeric
        WHEN 'price-desc' THEN -p.price_minor::numeric
        -- Preserve the full precision of the PostgreSQL timestamp in the cursor.
        WHEN 'newest' THEN -trunc(extract(epoch FROM p.created_at) * 1000000)
        ELSE CASE WHEN lower(p.sku) = lower(search_term) THEN 0 ELSE 1 END
      END AS sort_value
    FROM public.public_catalog_products p
    WHERE (selected_category IS NULL OR p.category_slug = selected_category)
      AND (search_term IS NULL OR strpos(lower(p.name), lower(search_term)) > 0
           OR strpos(lower(p.sku), lower(search_term)) > 0)
      AND (min_price IS NULL OR p.price_minor >= min_price)
      AND (max_price IS NULL OR p.price_minor <= max_price)
      AND (available IS NULL OR p.in_stock = available)
  ),
  page AS (
    SELECT * FROM matches
    WHERE after_value IS NULL OR (sort_value, sku, storefront_slug) > (after_value, after_sku, after_slug)
    ORDER BY sort_value, sku, storefront_slug
    LIMIT 51
  ),
  visible AS (
    SELECT * FROM page ORDER BY sort_value, sku, storefront_slug LIMIT 50
  ),
  sellers AS MATERIALIZED (
    SELECT c.id, c.storefront_slug FROM public.companies AS c
    WHERE c.storefront_slug IN (SELECT storefront_slug FROM visible)
  ),
  -- One pass over the sellers of the page: one call for all their order counts, one scan of their reviews.
  inputs AS MATERIALIZED (
    SELECT * FROM public.seller_reputation_inputs(ARRAY(SELECT id FROM sellers), statement_timestamp())
  ),
  ratings AS MATERIALIZED (
    SELECT r.company_id, array_agg(r.rating) AS ratings
    FROM public.product_reviews AS r
    WHERE r.company_id IN (SELECT id FROM sellers) AND r.hidden_at IS NULL
    GROUP BY r.company_id
  ),
  -- MATERIALIZED: one summary per seller; otherwise the planner may rebuild it for every card of that seller.
  seller_summary AS MATERIALIZED (
    SELECT s.storefront_slug, jsonb_build_object(
      'status', public.seller_reputation_status(i.sales),
      'level', public.seller_reputation_score(i.sales, i.cancel_x, i.sales, i.late_x, i.late_n, i.claim_x, i.claim_n,
        i.completion_x, i.completion_n)->'level',
      'ratings', (public.review_rating_summary(coalesce(r.ratings, '{}'::smallint[])) - 'distribution')
    ) AS summary
    FROM sellers AS s
    JOIN inputs AS i ON i.seller = s.id
    LEFT JOIN ratings AS r ON r.company_id = s.id
  )
  SELECT jsonb_build_object(
    'items', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'ref', v.public_ref, 'sku', v.sku, 'name', v.name, 'description', v.description,
        'priceMinor', v.price_minor::text, 'inStock', v.in_stock,
        'seller', jsonb_build_object('slug', v.storefront_slug, 'name', v.storefront_name, 'reputation', ss.summary)
      ) || CASE WHEN v.photo_id IS NULL THEN '{}'::jsonb ELSE
          jsonb_build_object('photoUrl', '/v1/catalog/photos/' || v.photo_id::text) END || CASE WHEN v.category_slug IS NULL THEN '{}'::jsonb ELSE
          jsonb_build_object('category', jsonb_build_object('slug', v.category_slug, 'name', v.category_name)) END
        ORDER BY v.sort_value, v.sku, v.storefront_slug)
      FROM visible AS v LEFT JOIN seller_summary AS ss ON ss.storefront_slug = v.storefront_slug
    ), '[]'::jsonb),
    'next', CASE WHEN (SELECT count(*) FROM page) > 50 THEN (
      SELECT jsonb_build_object('value', sort_value::text, 'sku', sku, 'slug', storefront_slug)
      FROM visible ORDER BY sort_value DESC, sku DESC, storefront_slug DESC LIMIT 1
    ) ELSE NULL END
  ));
END;
$$;
