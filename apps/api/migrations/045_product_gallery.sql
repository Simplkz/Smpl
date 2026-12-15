-- M4 follow-up: a product gallery (the main photo plus up to 7 more) and seller-defined attributes
-- ("Материал: сталь"). The main photo stays in products.photo_id / photo_content, so catalog cards,
-- carts and the storefront keep working unchanged; the extra photos live in product_photos.

-- Attributes -----------------------------------------------------------------------------------------

-- Up to 20 pairs {"name", "value"}: a name of 1–60 characters, a value of 1–200, names unique ignoring case,
-- no surrounding spaces and no control characters. The API checks the same rules with readable messages.
CREATE FUNCTION product_attributes_valid(attributes jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_typeof(attributes) = 'array' AND jsonb_array_length(attributes) <= 20 AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(attributes) AS item
    WHERE jsonb_typeof(item) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 2
       OR jsonb_typeof(item->'name') IS DISTINCT FROM 'string'
       OR jsonb_typeof(item->'value') IS DISTINCT FROM 'string'
       OR char_length(item->>'name') NOT BETWEEN 1 AND 60
       OR char_length(item->>'value') NOT BETWEEN 1 AND 200
       OR item->>'name' <> btrim(item->>'name') OR item->>'value' <> btrim(item->>'value')
       OR (item->>'name') ~ '[[:cntrl:]]' OR (item->>'value') ~ '[[:cntrl:]]'
  ) AND (
    SELECT count(DISTINCT lower(item->>'name')) = jsonb_array_length(attributes)
    FROM jsonb_array_elements(attributes) AS item
  );
$$;

ALTER TABLE products
  ADD COLUMN attributes jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT products_attributes_valid CHECK (public.product_attributes_valid(attributes));
GRANT INSERT (attributes), UPDATE (attributes) ON products TO smpl_app;

-- Gallery --------------------------------------------------------------------------------------------

-- Lets product_photos reference the product together with its company, so a photo can never sit under
-- another company's product.
ALTER TABLE products ADD CONSTRAINT products_id_company_unique UNIQUE (id, company_id);

CREATE TABLE product_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL,
  company_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 1 AND 32000),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 5242880),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (product_id, company_id) REFERENCES products (id, company_id) ON DELETE CASCADE,
  UNIQUE (product_id, position)
);

ALTER TABLE product_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_photos FORCE ROW LEVEL SECURITY;

CREATE POLICY product_photo_read ON product_photos FOR SELECT USING (
  company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = product_photos.company_id)
);
CREATE POLICY product_photo_create ON product_photos FOR INSERT WITH CHECK (
  company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = product_photos.company_id AND role = 'owner')
);
CREATE POLICY product_photo_delete ON product_photos FOR DELETE USING (
  company_id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM company_members WHERE company_id = product_photos.company_id AND role = 'owner')
);
-- Lets the SECURITY DEFINER readers below (owned by the migration role) see gallery rows under FORCE RLS,
-- as storefront_product_projection does for products. They only return photos of publicly visible products.
CREATE POLICY product_photo_public_projection ON product_photos FOR SELECT TO CURRENT_USER USING (true);
GRANT SELECT, DELETE ON product_photos TO smpl_app;
GRANT INSERT (product_id, company_id, position, content) ON product_photos TO smpl_app;

-- At most 7 extra photos (8 with the main one), and only next to a main photo. The product row is locked,
-- so two uploads at once cannot both take the last place.
CREATE FUNCTION check_product_photo_limit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  has_main boolean;
BEGIN
  SELECT p.photo_id IS NOT NULL INTO has_main FROM public.products p
  WHERE p.id = NEW.product_id AND p.company_id = NEW.company_id FOR UPDATE;
  -- A product the caller cannot see: row security or the foreign key refuses the row after this trigger.
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NOT has_main THEN
    RAISE EXCEPTION 'An extra photo needs a main photo' USING ERRCODE = 'SM071';
  END IF;
  IF (SELECT count(*) FROM public.product_photos ph WHERE ph.product_id = NEW.product_id) >= 7 THEN
    RAISE EXCEPTION 'A product has at most 8 photos' USING ERRCODE = 'SM070';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER product_photos_limit BEFORE INSERT ON product_photos
  FOR EACH ROW EXECUTE FUNCTION check_product_photo_limit();

-- Public reads ---------------------------------------------------------------------------------------

-- Any photo of a product that is visible in the public catalog: the main one or one from the gallery.
CREATE OR REPLACE FUNCTION read_public_product_photo(requested_photo uuid) RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.photo_content
  FROM public.public_catalog_products AS visible
  JOIN public.products AS p ON p.public_ref = visible.public_ref
  WHERE visible.photo_id = requested_photo
  UNION ALL
  SELECT ph.content
  FROM public.product_photos AS ph
  JOIN public.products AS p ON p.id = ph.product_id
  JOIN public.public_catalog_products AS visible ON visible.public_ref = p.public_ref
  WHERE ph.id = requested_photo
  LIMIT 1;
$$;

-- The product page: "photos" lists every photo URL, main first; "attributes" appears when the seller set any.
-- photoUrl and the other fields stay as in 019_product_categories.sql.
CREATE OR REPLACE FUNCTION read_public_product(requested_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'ref', p.public_ref, 'sku', p.sku, 'name', p.name, 'description', p.description,
    'priceMinor', p.price_minor::text, 'inStock', p.in_stock,
    'seller', jsonb_build_object('slug', p.storefront_slug, 'name', p.storefront_name)
  ) || CASE WHEN p.photo_id IS NULL THEN '{}'::jsonb ELSE
    jsonb_build_object('photoUrl', '/v1/catalog/photos/' || p.photo_id::text,
      'photos', jsonb_build_array('/v1/catalog/photos/' || p.photo_id::text) || coalesce((
        SELECT jsonb_agg('/v1/catalog/photos/' || ph.id::text ORDER BY ph.position)
        FROM public.product_photos AS ph WHERE ph.product_id = product.id
      ), '[]'::jsonb)) END
    || CASE WHEN p.category_slug IS NULL THEN '{}'::jsonb ELSE
    jsonb_build_object('category', jsonb_build_object('slug', p.category_slug, 'name', p.category_name)) END
    || CASE WHEN product.attributes = '[]'::jsonb THEN '{}'::jsonb ELSE
    jsonb_build_object('attributes', product.attributes) END
  FROM public.public_catalog_products AS p
  JOIN public.products AS product ON product.public_ref = p.public_ref
  WHERE p.public_ref = requested_ref;
$$;
