ALTER TABLE companies
  ADD COLUMN storefront_slug text NOT NULL DEFAULT ('shop-' || replace(gen_random_uuid()::text, '-', '')),
  ADD CONSTRAINT companies_storefront_slug_format CHECK (storefront_slug ~ '^shop-[0-9a-f]{32}$'),
  ADD CONSTRAINT companies_storefront_slug_unique UNIQUE (storefront_slug);

-- The function owner can read the eligible rows even when FORCE RLS is in use.
-- The runtime role still has only its original policies on the underlying tables.
CREATE POLICY storefront_company_projection ON companies FOR SELECT TO CURRENT_USER
  USING (verification_status = 'approved' AND published_at IS NOT NULL);

CREATE POLICY storefront_product_projection ON products FOR SELECT TO CURRENT_USER
  USING (status = 'active');

CREATE FUNCTION read_public_storefront(slug text, after_sku text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH shop AS (
    SELECT id, storefront_slug, coalesce(commercial_name, 'Магазин Smpl') AS name
    FROM public.companies
    WHERE storefront_slug = slug AND verification_status = 'approved' AND published_at IS NOT NULL
  ),
  page AS (
    SELECT p.sku, p.name, p.description, p.price_minor, p.stock > 0 AS in_stock
    FROM public.products AS p
    JOIN shop ON shop.id = p.company_id
    WHERE p.status = 'active' AND (after_sku IS NULL OR p.sku > after_sku)
    ORDER BY p.sku
    LIMIT 51
  ),
  visible AS (
    SELECT * FROM page ORDER BY sku LIMIT 50
  )
  SELECT jsonb_build_object(
    'storefront', jsonb_build_object('slug', shop.storefront_slug, 'name', shop.name),
    'items', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'sku', sku, 'name', name, 'description', description,
        'priceMinor', price_minor::text, 'inStock', in_stock
      ) ORDER BY sku) FROM visible
    ), '[]'::jsonb),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 50
      THEN (SELECT max(sku) FROM visible) ELSE NULL END
  )
  FROM shop;
$$;

REVOKE ALL ON FUNCTION read_public_storefront(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_public_storefront(text, text) TO smpl_app;
