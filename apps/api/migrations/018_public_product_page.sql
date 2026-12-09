CREATE FUNCTION read_public_product(requested_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'ref', p.public_ref, 'sku', p.sku, 'name', p.name, 'description', p.description,
    'priceMinor', p.price_minor::text, 'inStock', p.in_stock,
    'seller', jsonb_build_object('slug', p.storefront_slug, 'name', p.storefront_name)
  ) || CASE WHEN p.photo_id IS NULL THEN '{}'::jsonb ELSE
    jsonb_build_object('photoUrl', '/v1/catalog/photos/' || p.photo_id::text) END
  FROM public.public_catalog_products AS p
  WHERE p.public_ref = requested_ref;
$$;

REVOKE ALL ON FUNCTION read_public_product(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_public_product(uuid) TO smpl_app;
