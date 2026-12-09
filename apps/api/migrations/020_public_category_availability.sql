CREATE FUNCTION read_public_category_availability()
RETURNS TABLE (slug text, name text, available_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH availability AS (
    SELECT p.category_slug, count(*) AS available_count
    FROM public.public_catalog_products AS p
    WHERE p.in_stock AND p.category_slug IS NOT NULL
    GROUP BY p.category_slug
  )
  SELECT category.slug, category.name, coalesce(availability.available_count, 0)
  FROM public.product_categories AS category
  LEFT JOIN availability ON availability.category_slug = category.slug
  ORDER BY category.display_order;
$$;

REVOKE ALL ON FUNCTION read_public_category_availability() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_public_category_availability() TO smpl_app;
