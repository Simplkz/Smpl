CREATE TABLE buyer_favorites (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  product_ref uuid NOT NULL REFERENCES products (public_ref) ON DELETE CASCADE,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_ref)
);

CREATE INDEX buyer_favorites_order_idx ON buyer_favorites (user_id, saved_at DESC, product_ref DESC);
CREATE INDEX buyer_favorites_product_idx ON buyer_favorites (product_ref);

ALTER TABLE buyer_favorites ENABLE ROW LEVEL SECURITY;
ALTER TABLE buyer_favorites FORCE ROW LEVEL SECURITY;

CREATE POLICY buyer_favorite_isolation ON buyer_favorites
  USING (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
  WITH CHECK (
    user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    AND public.read_public_product(product_ref) IS NOT NULL
  );

GRANT SELECT, DELETE ON buyer_favorites TO smpl_app;
GRANT INSERT (user_id, product_ref) ON buyer_favorites TO smpl_app;

CREATE FUNCTION read_buyer_favorites(before_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH actor AS (
    SELECT nullif(current_setting('smpl.user_id', true), '')::uuid AS id
  ),
  page AS (
    SELECT f.saved_at, f.product_ref
    FROM public.buyer_favorites AS f
    JOIN actor ON actor.id = f.user_id
    JOIN public.public_catalog_products AS p ON p.public_ref = f.product_ref
    WHERE before_ref IS NULL OR (f.saved_at, f.product_ref) < (
      SELECT anchor.saved_at, anchor.product_ref
      FROM public.buyer_favorites AS anchor
      WHERE anchor.user_id = actor.id AND anchor.product_ref = before_ref
    )
    ORDER BY f.saved_at DESC, f.product_ref DESC
    LIMIT 51
  ),
  visible AS (
    SELECT * FROM page ORDER BY saved_at DESC, product_ref DESC LIMIT 50
  )
  SELECT jsonb_build_object(
    'items', coalesce((
      SELECT jsonb_agg(public.read_public_product(product_ref) ORDER BY saved_at DESC, product_ref DESC)
      FROM visible
    ), '[]'::jsonb),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 50 THEN (
      SELECT product_ref FROM visible ORDER BY saved_at, product_ref LIMIT 1
    ) ELSE NULL END
  );
$$;

REVOKE ALL ON FUNCTION read_buyer_favorites(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_buyer_favorites(uuid) TO smpl_app;
