-- TAP-037: "Find a purchase" in the account menu. The public feed takes optional search words.
-- The words are looked for only in what the feed already shows: the request title and the line names of the current
-- revision (never in the description, brands, models or specifications, which stay private). Every word must occur
-- (in the title or in some line), case does not matter; strpos, not LIKE, so % and _ in the words mean themselves.
-- The API trims the text, keeps at most 100 characters and 5 words. Same visibility rule, order and paging as 057.

DROP FUNCTION rfq_public_feed(text, text, timestamptz);

CREATE FUNCTION rfq_public_feed(category text, city text, before timestamptz, search text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(public.rfq_public_projection(p, false) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
  FROM (
    SELECT * FROM public.purchase_requests p
    WHERE p.status = 'open' AND p.visibility = 'feed'
      AND (category IS NULL OR p.category_code = category
           OR p.category_code IN (SELECT code FROM public.rfq_categories WHERE parent_code = category))
      AND (city IS NULL OR p.city_code = city)
      AND (before IS NULL OR p.published_at < before)
      AND (search IS NULL OR NOT EXISTS (
        SELECT 1 FROM unnest(regexp_split_to_array(lower(btrim(search)), '\s+')) AS w(word)
        WHERE w.word <> ''
          AND NOT EXISTS (SELECT 1 FROM public.request_revisions r
                          WHERE r.request_id = p.id AND r.revision_no = p.current_revision AND strpos(lower(r.title), w.word) > 0)
          AND NOT EXISTS (SELECT 1 FROM public.request_items i
                          WHERE i.request_id = p.id AND i.revision_no = p.current_revision AND strpos(lower(i.name), w.word) > 0)))
      AND public.rfq_public_visible(p)
    ORDER BY p.published_at DESC, p.id
    LIMIT 100
  ) AS p;
$$;
REVOKE ALL ON FUNCTION rfq_public_feed(text, text, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_public_feed(text, text, timestamptz, text) TO smpl_app;
