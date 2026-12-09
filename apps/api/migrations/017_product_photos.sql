ALTER TABLE products
  ADD COLUMN photo_id uuid UNIQUE,
  ADD COLUMN photo_content bytea,
  ADD CONSTRAINT products_photo_pair CHECK ((photo_id IS NULL) = (photo_content IS NULL)),
  ADD CONSTRAINT products_photo_size CHECK (octet_length(photo_content) BETWEEN 1 AND 5242880);

GRANT UPDATE (photo_id, photo_content) ON products TO smpl_app;

CREATE OR REPLACE VIEW public_catalog_products WITH (security_barrier = true) AS
SELECT c.storefront_slug, coalesce(c.commercial_name, 'Магазин Smpl') AS storefront_name,
       p.sku, p.name, p.description, p.price_minor, p.stock > p.reserved_stock AS in_stock,
       p.public_ref, p.stock - p.reserved_stock AS stock_quantity, p.photo_id
FROM companies AS c
JOIN products AS p ON p.company_id = c.id
WHERE c.verification_status = 'approved' AND c.published_at IS NOT NULL AND p.status = 'active';

CREATE OR REPLACE FUNCTION read_public_storefront(slug text, after_sku text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH shop AS (
    SELECT storefront_slug, coalesce(commercial_name, 'Магазин Smpl') AS name
    FROM public.companies
    WHERE storefront_slug = slug AND verification_status = 'approved' AND published_at IS NOT NULL
  ),
  page AS (
    SELECT p.sku, p.name, p.description, p.price_minor, p.in_stock, p.public_ref, p.photo_id
    FROM public.public_catalog_products AS p
    JOIN shop ON shop.storefront_slug = p.storefront_slug
    WHERE after_sku IS NULL OR p.sku > after_sku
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
        'ref', public_ref, 'sku', sku, 'name', name, 'description', description,
        'priceMinor', price_minor::text, 'inStock', in_stock
      ) || CASE WHEN photo_id IS NULL THEN '{}'::jsonb ELSE
          jsonb_build_object('photoUrl', '/v1/catalog/photos/' || photo_id::text) END
        ORDER BY sku) FROM visible
    ), '[]'::jsonb),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 50
      THEN (SELECT max(sku) FROM visible) ELSE NULL END
  )
  FROM shop;
$$;

CREATE OR REPLACE FUNCTION read_public_catalog(
  search_term text, min_price bigint, max_price bigint, available boolean,
  after_rank integer, after_sku text, after_slug text
)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH matches AS (
    SELECT p.*,
      CASE WHEN lower(p.sku) = lower(search_term) THEN 0 ELSE 1 END AS match_rank
    FROM public.public_catalog_products p
    WHERE (search_term IS NULL OR strpos(lower(p.name), lower(search_term)) > 0
           OR strpos(lower(p.sku), lower(search_term)) > 0)
      AND (min_price IS NULL OR p.price_minor >= min_price)
      AND (max_price IS NULL OR p.price_minor <= max_price)
      AND (available IS NULL OR p.in_stock = available)
  ),
  page AS (
    SELECT * FROM matches
    WHERE after_rank IS NULL OR (match_rank, sku, storefront_slug) > (after_rank, after_sku, after_slug)
    ORDER BY match_rank, sku, storefront_slug
    LIMIT 51
  ),
  visible AS (
    SELECT * FROM page ORDER BY match_rank, sku, storefront_slug LIMIT 50
  )
  SELECT jsonb_build_object(
    'items', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'ref', public_ref, 'sku', sku, 'name', name, 'description', description, 'priceMinor', price_minor::text, 'inStock', in_stock,
        'seller', jsonb_build_object('slug', storefront_slug, 'name', storefront_name)
      ) || CASE WHEN photo_id IS NULL THEN '{}'::jsonb ELSE
          jsonb_build_object('photoUrl', '/v1/catalog/photos/' || photo_id::text) END
        ORDER BY match_rank, sku, storefront_slug) FROM visible
    ), '[]'::jsonb),
    'next', CASE WHEN (SELECT count(*) FROM page) > 50 THEN (
      SELECT jsonb_build_object('rank', match_rank, 'sku', sku, 'slug', storefront_slug)
      FROM visible ORDER BY match_rank DESC, sku DESC, storefront_slug DESC LIMIT 1
    ) ELSE NULL END
  );
$$;

CREATE FUNCTION read_public_product_photo(requested_photo uuid) RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.photo_content
  FROM public.public_catalog_products AS visible
  JOIN public.products AS p ON p.public_ref = visible.public_ref
  WHERE visible.photo_id = requested_photo;
$$;

REVOKE ALL ON FUNCTION read_public_product_photo(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_public_product_photo(uuid) TO smpl_app;
