-- Rollback of 084: the list as before, without search, file and summary. No data is touched.
DROP FUNCTION ws_seller_summary(jsonb);
DROP FUNCTION ws_seller_lines(jsonb);
DROP FUNCTION ws_my_requests(text, jsonb, integer);
DROP FUNCTION ws_found_requests(uuid, text, jsonb);

CREATE OR REPLACE FUNCTION public.ws_my_requests(side text, wanted text, page integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  company uuid;
BEGIN
  IF side IS NULL OR side NOT IN ('buyer', 'seller') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'side'; END IF;
  company := public.ws_side(side, 'read');
  PERFORM public.ws_expire();
  RETURN (SELECT jsonb_build_object('total', coalesce(max(x.total), 0), 'items', coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'publicNo', x.public_no,
      'state', x.state, 'revision', x.current_revision, 'replyDueAt', x.reply_due_at, 'createdAt', x.created_at, 'party', public.ws_party(x.other),
      'locationName', x.place_name, 'desiredDate', x.desired_date, 'totalMinor', x.total_minor::text, 'lineCount', x.lines) ORDER BY x.created_at DESC, x.id), '[]'::jsonb))
    FROM (SELECT r.*, CASE ws_my_requests.side WHEN 'buyer' THEN r.seller_company_id ELSE r.buyer_company_id END AS other, r.place->>'name' AS place_name, v.desired_date, v.total_minor,
        (SELECT count(*) FROM public.ws_revision_lines n WHERE n.request_id = r.id AND n.revision_no = r.current_revision) AS lines, count(*) OVER () AS total
      FROM public.ws_requests r JOIN public.ws_revisions v ON v.request_id = r.id AND v.revision_no = r.current_revision
      WHERE company = CASE ws_my_requests.side WHEN 'buyer' THEN r.buyer_company_id ELSE r.seller_company_id END AND (wanted IS NULL OR r.state = wanted)
      ORDER BY r.created_at DESC, r.id LIMIT 50 OFFSET page * 50) x);
END;
$function$;
REVOKE ALL ON FUNCTION ws_my_requests(text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ws_my_requests(text, text, integer) TO smpl_app;
