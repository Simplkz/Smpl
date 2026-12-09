CREATE OR REPLACE VIEW public_catalog_products WITH (security_barrier = true) AS
SELECT c.storefront_slug, coalesce(c.commercial_name, 'Магазин Smpl') AS storefront_name,
       p.sku, p.name, p.description, p.price_minor, p.stock > p.reserved_stock AS in_stock,
       p.public_ref, p.stock - p.reserved_stock AS stock_quantity, p.photo_id,
       p.category_slug, category.name AS category_name, p.created_at
FROM companies AS c
JOIN products AS p ON p.company_id = c.id
LEFT JOIN product_categories AS category ON category.slug = p.category_slug
WHERE c.verification_status = 'approved' AND c.published_at IS NOT NULL AND p.status = 'active';

CREATE FUNCTION read_public_catalog(
  search_term text, min_price bigint, max_price bigint, available boolean,
  after_value numeric, after_sku text, after_slug text, selected_category text, sort_mode text
)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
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
  )
  SELECT jsonb_build_object(
    'items', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'ref', public_ref, 'sku', sku, 'name', name, 'description', description, 'priceMinor', price_minor::text, 'inStock', in_stock,
        'seller', jsonb_build_object('slug', storefront_slug, 'name', storefront_name)
      ) || CASE WHEN photo_id IS NULL THEN '{}'::jsonb ELSE
          jsonb_build_object('photoUrl', '/v1/catalog/photos/' || photo_id::text) END || CASE WHEN category_slug IS NULL THEN '{}'::jsonb ELSE
          jsonb_build_object('category', jsonb_build_object('slug', category_slug, 'name', category_name)) END
        ORDER BY sort_value, sku, storefront_slug) FROM visible
    ), '[]'::jsonb),
    'next', CASE WHEN (SELECT count(*) FROM page) > 50 THEN (
      SELECT jsonb_build_object('value', sort_value::text, 'sku', sku, 'slug', storefront_slug)
      FROM visible ORDER BY sort_value DESC, sku DESC, storefront_slug DESC LIMIT 1
    ) ELSE NULL END
  );
$$;

REVOKE ALL ON FUNCTION read_public_catalog(text, bigint, bigint, boolean, numeric, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_public_catalog(text, bigint, bigint, boolean, numeric, text, text, text, text) TO smpl_app;

-- Retain the previous function and its numeric relevance cursor for older callers.
CREATE OR REPLACE FUNCTION read_public_catalog(
  search_term text, min_price bigint, max_price bigint, available boolean,
  after_rank integer, after_sku text, after_slug text, selected_category text
)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH legacy AS (
    SELECT public.read_public_catalog(
      search_term, min_price, max_price, available, after_rank::numeric, after_sku, after_slug, selected_category, 'relevance'
    ) AS result
  )
  SELECT CASE WHEN jsonb_typeof(result->'next') = 'object' THEN
    jsonb_set(result, '{next}', ((result->'next') - 'value') || jsonb_build_object('rank', (result#>>'{next,value}')::integer))
    ELSE result END
  FROM legacy;
$$;
