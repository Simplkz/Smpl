-- TAP-103: the same answers, found faster. On 20 000 requests and 108 000 offers the supplier's figures took 8 s and the home page 2.3 s,
-- while the server gives a query 2 s: both pages would have stopped opening. The reason: "does this request suit this supplier"
-- was asked separately about every request. Now the supplier's categories and cities are found once and the requests are filtered by them.
-- No data changes; what each side may see stays as it was (test/speed.mjs compares the new way with rfq_supplier_can_see).

-- The open requests, newest first: the public feed and the supplier's feed read the first ones and stop.
CREATE INDEX purchase_requests_open_newest ON purchase_requests (published_at DESC, id) WHERE status = 'open';
-- Looked up on every erasure of a request, and in moderation.
CREATE INDEX rfq_notifications_request ON rfq_notifications (request_id);
CREATE INDEX abuse_reports_request ON abuse_reports (request_id);
CREATE INDEX request_questions_supplier ON request_questions (supplier_company_id);
-- "Did the buyer choose this offer" is asked for every conversation and in the figures.
CREATE INDEX request_allocations_offer ON request_allocations (offer_id) WHERE cancelled_at IS NULL;
CREATE INDEX disclosures_offer ON disclosures (offer_id);
-- Two pairs of indexes did the same work: each write paid for both.
DROP INDEX purchase_requests_quota_idx, abuse_reports_quota_idx;

-- What a supplier's profile covers: the categories with their subcategories, and the cities (NULL: the whole country).
CREATE FUNCTION rfq_supplier_scope(supplier uuid, OUT categories text[], OUT cities text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY(SELECT c.code FROM public.rfq_categories c WHERE EXISTS (SELECT 1 FROM public.supplier_categories s
      WHERE s.company_id = supplier AND s.category_code IN (c.code, c.parent_code))),
    (SELECT CASE WHEN p.service_area IS DISTINCT FROM 'country' THEN ARRAY(SELECT x.code FROM public.cities x WHERE x.code = sc.city_code
        OR (p.service_area = 'region' AND x.region_code = (SELECT own.region_code FROM public.cities own WHERE own.code = sc.city_code))) END
     FROM public.companies sc LEFT JOIN public.supplier_profiles p ON p.company_id = sc.id WHERE sc.id = supplier);
$$;

-- The requests of the feed that suit the supplier, newest first: rfq_request_matches for many requests at once.
CREATE FUNCTION rfq_matching_requests(supplier uuid, statuses text[], since timestamptz, most integer) RETURNS SETOF purchase_requests
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  covered record;
BEGIN
  IF public.rfq_company_blocked(supplier) THEN RETURN; END IF;
  SELECT * INTO covered FROM public.rfq_supplier_scope(supplier);
  RETURN QUERY SELECT p.* FROM public.purchase_requests p
    WHERE p.status = ANY (statuses) AND p.visibility = 'feed' AND p.buyer_company_id <> supplier
      AND (since IS NULL OR p.published_at >= since)
      AND p.category_code = ANY (covered.categories) AND (covered.cities IS NULL OR p.city_code = ANY (covered.cities))
      AND NOT EXISTS (SELECT 1 FROM public.company_blocks b WHERE b.company_id = p.buyer_company_id AND b.lifted_at IS NULL)
    ORDER BY p.published_at DESC, p.id LIMIT most;
END;
$$;
REVOKE ALL ON FUNCTION rfq_supplier_scope(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION rfq_matching_requests(uuid, text[], timestamptz, integer) FROM PUBLIC;

-- Whether the server has plans: goes with the list of companies instead of a separate question.
CREATE FUNCTION plans_enabled() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$ SELECT coalesce((SELECT enabled FROM public.plan_settings), false) $$;
REVOKE ALL ON FUNCTION plans_enabled() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION plans_enabled() TO smpl_app;

-- The offers of the requests on the page only, not of every request the buyer ever made.
CREATE FUNCTION rfq_offer_counts(requests uuid[]) RETURNS TABLE (request_id uuid, offers integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  buyer uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(buyer, 'read');
  RETURN QUERY SELECT o.request_id, count(*)::integer FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
    WHERE o.request_id = ANY (requests) AND p.buyer_company_id = buyer AND o.status = 'active' GROUP BY o.request_id;
END;
$$;
REVOKE ALL ON FUNCTION rfq_offer_counts(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_offer_counts(uuid[]) TO smpl_app;

CREATE OR REPLACE FUNCTION public.rfq_supplier_feed(scope text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  result jsonb;
BEGIN
  IF scope IS NULL OR scope NOT IN ('matching', 'invited') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'scope';
  END IF;
  PERFORM public.rfq_expire_requests();
  IF scope = 'matching' THEN
    SELECT coalesce(jsonb_agg(public.rfq_supplier_projection(p, supplier, false) || public.rfq_supplier_marks(p.id, supplier) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
    INTO result FROM public.rfq_matching_requests(supplier, ARRAY['open'], NULL, 200) AS p;
    RETURN result;
  END IF;
  SELECT coalesce(jsonb_agg(public.rfq_supplier_projection(p, supplier, false) || public.rfq_supplier_marks(p.id, supplier) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
  INTO result
  FROM (
    SELECT * FROM public.purchase_requests p
    WHERE p.status = 'open' AND p.buyer_company_id <> supplier AND NOT public.rfq_company_blocked(p.buyer_company_id)
      AND EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = p.id AND i.supplier_company_id = supplier)
    ORDER BY p.published_at DESC, p.id
    LIMIT 200
  ) AS p;
  RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rfq_home()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  member_role text := public.rfq_require(company, 'read');
  c public.companies%ROWTYPE;
  buys boolean;
  sells boolean;
  soon timestamptz := now() + interval '48 hours';
  buyer jsonb;
  supplier jsonb;
  todo jsonb := '[]'::jsonb;
  part jsonb;
BEGIN
  IF public.rfq_company_blocked(company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked';
  END IF;
  SELECT * INTO c FROM public.companies WHERE id = company;
  buys := c.is_buyer AND public.rfq_role_allows(member_role, 'buy');
  sells := c.is_supplier AND public.rfq_role_allows(member_role, 'sell');
  PERFORM public.rfq_expire_requests();

  IF c.is_buyer THEN
    SELECT jsonb_build_object('open', count(*) FILTER (WHERE p.status = 'open'), 'draft', count(*) FILTER (WHERE p.status = 'draft'),
      'moderation', count(*) FILTER (WHERE p.status = 'pending_moderation'), 'expired', count(*) FILTER (WHERE p.status = 'expired'),
      'offers', (SELECT count(*) FROM public.offers o JOIN public.purchase_requests q ON q.id = o.request_id
        WHERE q.buyer_company_id = company AND q.status IN ('open', 'expired') AND o.status = 'active'))
    INTO buyer FROM public.purchase_requests p WHERE p.buyer_company_id = company;
  END IF;
  IF c.is_supplier THEN
    SELECT jsonb_build_object(
      'matching', (SELECT count(*) FROM public.rfq_matching_requests(company, ARRAY['open'], NULL, 200) m
        WHERE NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.supplier_company_id = company AND o.request_id = m.id AND o.status = 'active')),
      'saved', (SELECT count(*) FROM public.saved_requests s JOIN public.purchase_requests p ON p.id = s.request_id
        WHERE s.company_id = company AND p.status = 'open' AND public.rfq_supplier_can_see(company, p)),
      'offers', (SELECT count(*) FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
        WHERE o.supplier_company_id = company AND o.status = 'active' AND p.status IN ('open', 'expired')))
    INTO supplier;
  END IF;

  IF buys THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'requestId', x.id, 'publicNo', x.public_no, 'title', x.title, 'at', x.at, 'n', x.n)), '[]'::jsonb)
    INTO part FROM (
      SELECT p.id, p.public_no, p.title, k.kind, k.n, CASE WHEN p.status = 'draft' THEN NULL ELSE p.offers_due_at END AS at
      FROM public.purchase_requests p
      CROSS JOIN LATERAL (SELECT (SELECT count(*)::integer FROM public.offers o WHERE o.request_id = p.id AND o.status = 'active') AS offers,
        (SELECT count(*)::integer FROM public.request_questions q WHERE q.request_id = p.id AND q.answer IS NULL AND q.hidden_at IS NULL) AS asked,
        EXISTS (SELECT 1 FROM public.request_selections s WHERE s.request_id = p.id)
          OR EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.request_id = p.id AND a.cancelled_at IS NULL) AS decided) f
      CROSS JOIN LATERAL (VALUES
        ('returned', p.status = 'draft' AND p.moderation_reason IS NOT NULL, NULL::integer),
        ('question', p.status = 'open' AND f.asked > 0, f.asked),
        ('decide', p.status = 'expired' AND NOT f.decided, f.offers),
        ('compare', p.status = 'open' AND f.offers > 0 AND NOT f.decided, f.offers),
        ('no_offers', p.status = 'open' AND f.offers = 0 AND p.offers_due_at < soon, NULL)) AS k (kind, applies, n)
      WHERE p.buyer_company_id = company AND p.status IN ('draft', 'open', 'expired') AND k.applies
      ORDER BY p.offers_due_at, p.id LIMIT 20) x;
    todo := todo || part;
  END IF;
  IF sells THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'requestId', x.id, 'publicNo', x.public_no, 'title', x.title, 'at', x.at, 'n', NULL)), '[]'::jsonb)
    INTO part FROM (
      -- The few requests that may call for action are found first; whether the supplier sees them is asked only about these.
      WITH near AS MATERIALIZED (SELECT i.request_id FROM public.request_invitations i WHERE i.supplier_company_id = company
        UNION SELECT s.request_id FROM public.saved_requests s WHERE s.company_id = company),
      ending AS MATERIALIZED (SELECT o.request_id, o.valid_until FROM public.offers o WHERE o.supplier_company_id = company AND o.status = 'active' AND o.valid_until < soon)
      SELECT p.id, p.public_no, p.title, p.offers_due_at AS at, CASE WHEN i.request_id IS NOT NULL THEN 'invited' ELSE 'saved_due' END AS kind
      FROM near n JOIN public.purchase_requests p ON p.id = n.request_id
      LEFT JOIN public.request_invitations i ON i.request_id = p.id AND i.supplier_company_id = company
      LEFT JOIN public.saved_requests s ON s.request_id = p.id AND s.company_id = company
      WHERE p.status = 'open' AND (i.request_id IS NOT NULL OR (s.request_id IS NOT NULL AND p.offers_due_at < soon))
        AND public.rfq_supplier_can_see(company, p)
        AND NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = p.id AND o.supplier_company_id = company)
      UNION ALL
      SELECT p.id, p.public_no, p.title, o.valid_until, 'offer_ends'
      FROM ending o JOIN public.purchase_requests p ON p.id = o.request_id
      WHERE p.status = 'open' AND public.rfq_supplier_can_see(company, p)
      ORDER BY 4, 1 LIMIT 20) x;
    todo := todo || part;
  END IF;

  RETURN jsonb_build_object('buyer', buyer, 'supplier', supplier, 'todo', todo, 'setup', jsonb_build_object(
    'contact', CASE WHEN public.legal_strict() THEN EXISTS (SELECT 1 FROM public.contact_roles r WHERE r.company_id = company AND r.status = 'CONFIRMED')
      ELSE EXISTS (SELECT 1 FROM public.company_rfq_contacts r WHERE r.company_id = company) END,
    'profile', EXISTS (SELECT 1 FROM public.supplier_categories s WHERE s.company_id = company),
    'request', EXISTS (SELECT 1 FROM public.purchase_requests p WHERE p.buyer_company_id = company AND p.status <> 'draft'),
    'offer', EXISTS (SELECT 1 FROM public.offers o WHERE o.supplier_company_id = company),
    'verification', c.verification_status));
END;
$function$;

CREATE OR REPLACE FUNCTION public.rfq_analytics(cabinet text, months integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  zone constant text := 'Asia/Aqtobe';
  first_month timestamp;
  since timestamptz;
BEGIN
  IF months IS NULL OR months NOT IN (3, 6, 12) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'months'; END IF;
  first_month := date_trunc('month', now() AT TIME ZONE zone) - make_interval(months => months - 1);
  since := first_month AT TIME ZONE zone;

  IF cabinet = 'buyer' THEN
    company := public.rfq_buyer_company();
    RETURN (
      WITH mine AS (SELECT p.* FROM public.purchase_requests p WHERE p.buyer_company_id = company AND p.published_at >= since AND p.status IN ('open', 'expired', 'closed', 'cancelled')),
      got AS (SELECT o.id, o.request_id, o.created_at, o.current_version, m.published_at FROM public.offers o JOIN mine m ON m.id = o.request_id WHERE o.status = 'active'),
      firsts AS (SELECT request_id, min(created_at - published_at) AS wait FROM got GROUP BY request_id),
      -- What the buyer moved on with, line by line.
      taken AS (
        SELECT DISTINCT ON (l.offer_id, l.line_no) l.* FROM (
          SELECT a.offer_id, a.line_no, a.qty, a.line_total_minor AS total, g.request_id FROM public.request_allocations a JOIN got g ON g.id = a.offer_id WHERE a.cancelled_at IS NULL
          UNION ALL SELECT i.offer_id, i.line_no, i.offered_qty, i.line_total_minor, s.request_id FROM public.request_selections s JOIN got g ON g.id = s.offer_id
            JOIN public.offer_items i ON i.offer_id = s.offer_id AND i.version_no = s.offer_version
          UNION ALL SELECT i.offer_id, i.line_no, i.offered_qty, i.line_total_minor, d.request_id FROM public.disclosures d JOIN got g ON g.id = d.offer_id
            JOIN public.offer_items i ON i.offer_id = g.id AND i.version_no = g.current_version AND i.line_no = ANY (d.lines) WHERE d.opened_at IS NOT NULL
        ) l WHERE l.total IS NOT NULL ORDER BY l.offer_id, l.line_no),
      compared AS (
        SELECT t.total, t.qty * a.price AS usual FROM taken t
        CROSS JOIN LATERAL (SELECT avg(i.unit_price_minor) AS price, count(i.unit_price_minor) AS n FROM got g
          JOIN public.offer_items i ON i.offer_id = g.id AND i.version_no = g.current_version AND i.line_no = t.line_no WHERE g.request_id = t.request_id) a
        WHERE a.n >= 2)
      SELECT jsonb_build_object('cabinet', cabinet, 'months', months,
        'requests', (SELECT count(*) FROM mine), 'offers', (SELECT count(*) FROM got), 'answered', (SELECT count(*) FROM firsts),
        'agreed', (SELECT count(DISTINCT request_id) FROM taken),
        'firstHours', (SELECT round((extract(epoch FROM percentile_cont(0.5) WITHIN GROUP (ORDER BY wait)) / 3600)::numeric, 1) FROM firsts),
        'agreedMinor', (SELECT coalesce(sum(total), 0)::bigint::text FROM taken),
        'comparedLines', (SELECT count(*) FROM compared), 'savedMinor', (SELECT coalesce(round(sum(usual - total)), 0)::bigint::text FROM compared),
        'byMonth', (SELECT jsonb_agg(jsonb_build_object('month', to_char(x.at, 'YYYY-MM'),
            'a', (SELECT count(*) FROM mine WHERE date_trunc('month', published_at AT TIME ZONE zone) = x.at),
            'b', (SELECT count(*) FROM got WHERE date_trunc('month', created_at AT TIME ZONE zone) = x.at)) ORDER BY x.at)
          FROM generate_series(first_month, first_month + make_interval(months => months - 1), interval '1 month') AS x(at)),
        'categories', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', c.category_code, 'n', c.n) ORDER BY c.n DESC, c.category_code), '[]'::jsonb)
          FROM (SELECT category_code, count(*) AS n FROM mine GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 5) c)));
  ELSIF cabinet = 'supplier' THEN
    company := public.rfq_supplier_company();
    RETURN (
      WITH sent AS (SELECT o.id, o.request_id, o.created_at, o.current_version, p.published_at, p.category_code, public.message_agreed(o.id) AS agreed
          FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.supplier_company_id = company AND o.created_at >= since AND o.status <> 'hidden'),
      priced AS (SELECT s.id, s.agreed, v.total_minor FROM sent s JOIN public.offer_versions v ON v.offer_id = s.id AND v.version_no = s.current_version),
      seen AS (SELECT m.id FROM public.rfq_matching_requests(company, ARRAY['open', 'expired', 'closed'], since, NULL) m
        UNION SELECT p.id FROM public.request_invitations i JOIN public.purchase_requests p ON p.id = i.request_id
          WHERE i.supplier_company_id = company AND p.published_at >= since AND p.status IN ('open', 'expired', 'closed') AND public.rfq_supplier_can_see(company, p)
        UNION SELECT request_id FROM sent)
      SELECT jsonb_build_object('cabinet', cabinet, 'months', months,
        'seen', (SELECT count(*) FROM seen), 'offers', (SELECT count(*) FROM sent), 'agreed', (SELECT count(*) FROM sent WHERE agreed),
        'firstHours', (SELECT round((extract(epoch FROM percentile_cont(0.5) WITHIN GROUP (ORDER BY created_at - published_at)) / 3600)::numeric, 1) FROM sent WHERE created_at >= published_at),
        'offersMinor', (SELECT coalesce(sum(total_minor), 0)::bigint::text FROM priced), 'agreedMinor', (SELECT coalesce(sum(total_minor) FILTER (WHERE agreed), 0)::bigint::text FROM priced),
        'byMonth', (SELECT jsonb_agg(jsonb_build_object('month', to_char(x.at, 'YYYY-MM'),
            'a', (SELECT count(*) FROM sent WHERE date_trunc('month', created_at AT TIME ZONE zone) = x.at),
            'b', (SELECT count(*) FROM sent WHERE agreed AND date_trunc('month', created_at AT TIME ZONE zone) = x.at)) ORDER BY x.at)
          FROM generate_series(first_month, first_month + make_interval(months => months - 1), interval '1 month') AS x(at)),
        'categories', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', c.category_code, 'n', c.n) ORDER BY c.n DESC, c.category_code), '[]'::jsonb)
          FROM (SELECT category_code, count(*) AS n FROM sent GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 5) c)));
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'side';
END;
$function$;

CREATE OR REPLACE FUNCTION public.message_threads(cabinet text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  IF cabinet IS NULL OR cabinet NOT IN ('buyer', 'supplier') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'side'; END IF;
  IF public.rfq_company_blocked(company) THEN RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('offerId', x.id, 'requestId', x.request_id, 'publicNo', x.public_no, 'title', x.title,
      'supplierNo', CASE cabinet WHEN 'buyer' THEN public.rfq_supplier_no(x.request_id, x.id) END, 'open', x.open,
      'last', x.body, 'lastMine', x.author_company_id = company, 'lastAt', x.at, 'unread', x.unread) ORDER BY x.at DESC NULLS LAST, x.updated_at DESC, x.id), '[]'::jsonb)
    FROM (
      SELECT t.*, public.message_open(t.id) AS open,
        (SELECT count(*) FROM public.rfq_messages n WHERE n.offer_id = t.id AND n.author_company_id <> company
          AND n.id > coalesce((SELECT r.last_id FROM public.rfq_message_reads r WHERE r.offer_id = t.id AND r.user_id = me AND r.company_id = company), 0)) AS unread
      FROM (
        -- The last conversations, then the offers that nobody has written about yet: a hundred of each is enough for a list of a hundred.
        (SELECT o.id, o.request_id, o.updated_at, p.public_no, p.title, m.body, m.author_company_id, m.created_at AS at
          FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
          JOIN LATERAL (SELECT * FROM public.rfq_messages l WHERE l.offer_id = o.id ORDER BY l.id DESC LIMIT 1) m ON true
          WHERE (cabinet = 'buyer' AND p.buyer_company_id = company OR cabinet = 'supplier' AND o.supplier_company_id = company)
          ORDER BY m.created_at DESC, o.updated_at DESC, o.id LIMIT 100)
        UNION ALL
        (SELECT q.id, q.request_id, q.updated_at, q.public_no, q.title, NULL, NULL, NULL FROM (
            SELECT o.id, o.request_id, o.updated_at, p.public_no, p.title FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
            WHERE (cabinet = 'buyer' AND p.buyer_company_id = company OR cabinet = 'supplier' AND o.supplier_company_id = company)
              AND o.status = 'active' AND p.status IN ('open', 'expired', 'closed')
              AND NOT EXISTS (SELECT 1 FROM public.rfq_messages l WHERE l.offer_id = o.id)
            ORDER BY o.updated_at DESC, o.id OFFSET 0) q
          WHERE public.message_open(q.id) LIMIT 100)
      ) t ORDER BY t.at DESC NULLS LAST, t.updated_at DESC, t.id LIMIT 100) x);
END;
$function$;
