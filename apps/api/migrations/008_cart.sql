ALTER TABLE products
  ADD COLUMN public_ref uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD CONSTRAINT products_public_ref_unique UNIQUE (public_ref);

CREATE OR REPLACE VIEW public_catalog_products WITH (security_barrier = true) AS
SELECT c.storefront_slug, coalesce(c.commercial_name, 'Магазин Smpl') AS storefront_name,
       p.sku, p.name, p.description, p.price_minor, p.stock > 0 AS in_stock,
       p.public_ref, p.stock AS stock_quantity
FROM companies AS c
JOIN products AS p ON p.company_id = c.id
WHERE c.verification_status = 'approved' AND c.published_at IS NOT NULL AND p.status = 'active';

REVOKE ALL ON public_catalog_products FROM PUBLIC, smpl_app;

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
    SELECT p.sku, p.name, p.description, p.price_minor, p.in_stock, p.public_ref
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
      ) ORDER BY sku) FROM visible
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
      ) ORDER BY match_rank, sku, storefront_slug) FROM visible
    ), '[]'::jsonb),
    'next', CASE WHEN (SELECT count(*) FROM page) > 50 THEN (
      SELECT jsonb_build_object('rank', match_rank, 'sku', sku, 'slug', storefront_slug)
      FROM visible ORDER BY match_rank DESC, sku DESC, storefront_slug DESC LIMIT 1
    ) ELSE NULL END
  );
$$;

REVOKE ALL ON FUNCTION read_public_catalog(text, bigint, bigint, boolean, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_public_catalog(text, bigint, bigint, boolean, integer, text, text) TO smpl_app;

CREATE TABLE cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  product_ref uuid NOT NULL REFERENCES products (public_ref) ON DELETE CASCADE,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 999),
  price_at_addition bigint NOT NULL CHECK (price_at_addition BETWEEN 0 AND 99999999999999),
  product_name text NOT NULL CHECK (length(product_name) BETWEEN 1 AND 250),
  product_sku text NOT NULL CHECK (length(product_sku) BETWEEN 1 AND 64),
  seller_slug text NOT NULL CHECK (seller_slug ~ '^shop-[0-9a-f]{32}$'),
  seller_name text NOT NULL CHECK (length(seller_name) BETWEEN 1 AND 250),
  added_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cart_items_user_product_unique UNIQUE (user_id, product_ref)
);

CREATE INDEX cart_items_product_idx ON cart_items (product_ref);

ALTER TABLE cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE cart_items FORCE ROW LEVEL SECURITY;

CREATE POLICY cart_isolation ON cart_items
  USING (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid);

GRANT SELECT, DELETE ON cart_items TO smpl_app;
GRANT INSERT (user_id, product_ref, quantity, price_at_addition, product_name, product_sku, seller_slug, seller_name)
  ON cart_items TO smpl_app;
GRANT UPDATE (quantity) ON cart_items TO smpl_app;

CREATE FUNCTION read_cart_offers(refs uuid[])
RETURNS TABLE (
  ref uuid, sku text, name text, price_minor bigint,
  stock_quantity integer, seller_slug text, seller_name text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.public_ref, p.sku, p.name, p.price_minor, p.stock_quantity, p.storefront_slug, p.storefront_name
  FROM public.public_catalog_products p
  WHERE p.public_ref = ANY(refs);
$$;

REVOKE ALL ON FUNCTION read_cart_offers(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_cart_offers(uuid[]) TO smpl_app;
