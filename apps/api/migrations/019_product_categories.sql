CREATE TABLE product_categories (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z][a-z0-9-]{0,31}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  display_order integer UNIQUE NOT NULL
);

INSERT INTO product_categories (slug, name, display_order) VALUES
  ('electronics', 'Электроника', 10),
  ('appliances', 'Бытовая техника', 20),
  ('home', 'Дом и сад', 30),
  ('fashion', 'Одежда и обувь', 40),
  ('beauty', 'Красота и уход', 50),
  ('kids', 'Детские товары', 60),
  ('sports', 'Спорт и отдых', 70),
  ('auto', 'Автотовары', 80),
  ('other', 'Другое', 90);

REVOKE ALL ON product_categories FROM PUBLIC;
GRANT SELECT ON product_categories TO smpl_app;

ALTER TABLE products ADD COLUMN category_slug text
  CONSTRAINT products_category_fk REFERENCES product_categories (slug);
GRANT INSERT (category_slug), UPDATE (category_slug) ON products TO smpl_app;
CREATE INDEX products_active_category_idx ON products (category_slug, sku)
  WHERE status = 'active' AND category_slug IS NOT NULL;

CREATE OR REPLACE VIEW public_catalog_products WITH (security_barrier = true) AS
SELECT c.storefront_slug, coalesce(c.commercial_name, 'Магазин Smpl') AS storefront_name,
       p.sku, p.name, p.description, p.price_minor, p.stock > p.reserved_stock AS in_stock,
       p.public_ref, p.stock - p.reserved_stock AS stock_quantity, p.photo_id,
       p.category_slug, category.name AS category_name
FROM companies AS c
JOIN products AS p ON p.company_id = c.id
LEFT JOIN product_categories AS category ON category.slug = p.category_slug
WHERE c.verification_status = 'approved' AND c.published_at IS NOT NULL AND p.status = 'active';

CREATE OR REPLACE FUNCTION read_public_product(requested_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'ref', p.public_ref, 'sku', p.sku, 'name', p.name, 'description', p.description,
    'priceMinor', p.price_minor::text, 'inStock', p.in_stock,
    'seller', jsonb_build_object('slug', p.storefront_slug, 'name', p.storefront_name)
  ) || CASE WHEN p.photo_id IS NULL THEN '{}'::jsonb ELSE
    jsonb_build_object('photoUrl', '/v1/catalog/photos/' || p.photo_id::text) END || CASE WHEN p.category_slug IS NULL THEN '{}'::jsonb ELSE
    jsonb_build_object('category', jsonb_build_object('slug', p.category_slug, 'name', p.category_name)) END
  FROM public.public_catalog_products AS p
  WHERE p.public_ref = requested_ref;
$$;

CREATE FUNCTION read_public_catalog(
  search_term text, min_price bigint, max_price bigint, available boolean,
  after_rank integer, after_sku text, after_slug text, selected_category text
)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH matches AS (
    SELECT p.*,
      CASE WHEN lower(p.sku) = lower(search_term) THEN 0 ELSE 1 END AS match_rank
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
          jsonb_build_object('photoUrl', '/v1/catalog/photos/' || photo_id::text) END || CASE WHEN category_slug IS NULL THEN '{}'::jsonb ELSE
          jsonb_build_object('category', jsonb_build_object('slug', category_slug, 'name', category_name)) END
        ORDER BY match_rank, sku, storefront_slug) FROM visible
    ), '[]'::jsonb),
    'next', CASE WHEN (SELECT count(*) FROM page) > 50 THEN (
      SELECT jsonb_build_object('rank', match_rank, 'sku', sku, 'slug', storefront_slug)
      FROM visible ORDER BY match_rank DESC, sku DESC, storefront_slug DESC LIMIT 1
    ) ELSE NULL END
  );
$$;

REVOKE ALL ON FUNCTION read_public_catalog(text, bigint, bigint, boolean, integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_public_catalog(text, bigint, bigint, boolean, integer, text, text, text) TO smpl_app;

-- Keep the existing function available to callers during deployment.
CREATE OR REPLACE FUNCTION read_public_catalog(
  search_term text, min_price bigint, max_price bigint, available boolean,
  after_rank integer, after_sku text, after_slug text
)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.read_public_catalog(search_term, min_price, max_price, available, after_rank, after_sku, after_slug, NULL);
$$;
