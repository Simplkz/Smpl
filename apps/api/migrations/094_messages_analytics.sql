-- TAP-099: messages between the buyer and the supplier of an offer, and the figures of the cabinet.
-- A conversation belongs to an offer. The sides see each other as before (a number, not a name); phones, emails and links
-- are refused in the text, because contacts open only when both sides agree. Everything goes with the request (request_erase).
CREATE TABLE rfq_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  offer_id uuid NOT NULL REFERENCES offers (id) ON DELETE CASCADE,
  author_company_id uuid NOT NULL REFERENCES companies (id),
  author_user_id uuid NOT NULL REFERENCES users (id),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rfq_messages_offer ON rfq_messages (offer_id, id);
CREATE INDEX rfq_messages_quota ON rfq_messages (author_company_id, created_at);

CREATE TABLE rfq_message_reads (
  offer_id uuid NOT NULL REFERENCES offers (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id),
  last_id bigint NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (offer_id, user_id, company_id)
);

DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['rfq_messages', 'rfq_message_reads'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;

ALTER TABLE rfq_notifications DROP CONSTRAINT rfq_notifications_kind_check;
ALTER TABLE rfq_notifications ADD CONSTRAINT rfq_notifications_kind_check CHECK (kind IN ('request_matched', 'request_invited', 'offer_received',
  'supplier_selected', 'lines_allocated', 'request_rejected', 'report_resolved', 'request_revised', 'contact_confirm', 'contacts_opened',
  'contact_revoked', 'question_asked', 'question_answered', 'message_received'));

/* The two sides came to an agreement to talk: a selection, a line given, or contacts opened. */
CREATE FUNCTION message_agreed(offer uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.request_selections s WHERE s.offer_id = offer)
    OR EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.offer_id = offer AND a.cancelled_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.disclosures d WHERE d.offer_id = offer AND d.opened_at IS NOT NULL)
$$;

/* New messages are taken while the offer is alive; after the request is closed only with the supplier it ended with. */
CREATE FUNCTION message_open(offer uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
    WHERE o.id = offer AND o.status = 'active' AND (p.status IN ('open', 'expired') OR p.status = 'closed' AND public.message_agreed(o.id))
      AND NOT public.rfq_company_blocked(o.supplier_company_id) AND NOT public.rfq_company_blocked(p.buyer_company_id))
$$;

/* Which side the current company is on. Anyone else learns only that there is no such offer. */
CREATE FUNCTION message_side(offer uuid, writing boolean) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  side text;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  SELECT CASE company WHEN p.buyer_company_id THEN 'buyer' WHEN o.supplier_company_id THEN 'supplier' END INTO side
  FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.id = offer;
  IF side IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found'; END IF;
  IF writing THEN PERFORM public.rfq_require(company, CASE side WHEN 'buyer' THEN 'buy' ELSE 'sell' END); END IF;
  IF public.rfq_company_blocked(company) THEN RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked'; END IF;
  RETURN side;
END;
$$;

/* The conversations of one cabinet: those with messages, and the offers that can be written about. */
CREATE FUNCTION message_threads(cabinet text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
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
      SELECT o.id, o.request_id, o.updated_at, p.public_no, p.title, public.message_open(o.id) AS open, m.body, m.author_company_id, m.created_at AS at,
        (SELECT count(*) FROM public.rfq_messages n WHERE n.offer_id = o.id AND n.author_company_id <> company
          AND n.id > coalesce((SELECT r.last_id FROM public.rfq_message_reads r WHERE r.offer_id = o.id AND r.user_id = me AND r.company_id = company), 0)) AS unread
      FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
      LEFT JOIN LATERAL (SELECT * FROM public.rfq_messages l WHERE l.offer_id = o.id ORDER BY l.id DESC LIMIT 1) m ON true
      WHERE CASE cabinet WHEN 'buyer' THEN p.buyer_company_id ELSE o.supplier_company_id END = company
        AND (m.id IS NOT NULL OR public.message_open(o.id))
      ORDER BY m.created_at DESC NULLS LAST, o.updated_at DESC, o.id LIMIT 100) x);
END;
$$;

/* One conversation: the last 200 messages, or only what came after a known one. What is shown is read. */
CREATE FUNCTION message_list(offer uuid, after bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  side text := public.message_side(offer, false);
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  last bigint := (SELECT max(id) FROM public.rfq_messages WHERE offer_id = offer);
BEGIN
  IF last IS NOT NULL THEN
    INSERT INTO public.rfq_message_reads AS r (offer_id, user_id, company_id, last_id) VALUES (offer, me, company, last)
    ON CONFLICT (offer_id, user_id, company_id) DO UPDATE SET last_id = greatest(r.last_id, EXCLUDED.last_id), read_at = now();
  END IF;
  RETURN (SELECT jsonb_build_object('offerId', o.id, 'side', side, 'requestId', p.id, 'publicNo', p.public_no, 'title', p.title, 'open', public.message_open(o.id),
      'supplierNo', CASE side WHEN 'buyer' THEN public.rfq_supplier_no(p.id, o.id) END,
      'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'mine', m.author_company_id = company, 'body', m.body, 'at', m.created_at) ORDER BY m.id), '[]'::jsonb)
        FROM (SELECT * FROM public.rfq_messages WHERE offer_id = offer AND id > coalesce(after, 0) ORDER BY id DESC LIMIT 200) m))
    FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.id = offer);
END;
$$;

CREATE FUNCTION message_send(offer uuid, value text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  side text := public.message_side(offer, true);
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  other uuid;
  request uuid;
  made public.rfq_messages%ROWTYPE;
BEGIN
  IF NOT public.message_open(offer) THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The conversation is closed'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rfq-quota:message:' || company, 0));
  PERFORM public.rfq_check_quota(company, 'messages', (SELECT count(*) FROM public.rfq_messages
    WHERE author_company_id = company AND created_at > statement_timestamp() - interval '24 hours'), 300);
  INSERT INTO public.rfq_messages (offer_id, author_company_id, author_user_id, body)
  VALUES (offer, company, me, public.legal_clean_text(value, 'body', 1, 1000)) RETURNING * INTO made;
  INSERT INTO public.rfq_message_reads AS r (offer_id, user_id, company_id, last_id) VALUES (offer, me, company, made.id)
  ON CONFLICT (offer_id, user_id, company_id) DO UPDATE SET last_id = greatest(r.last_id, EXCLUDED.last_id), read_at = now();

  SELECT p.id, CASE side WHEN 'buyer' THEN o.supplier_company_id ELSE p.buyer_company_id END INTO request, other
  FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.id = offer;
  -- At most one notice an hour for a conversation, and none for a person who has it open now.
  INSERT INTO public.rfq_notifications (recipient_id, company_id, kind, request_id, event_key)
  SELECT m.user_id, other, 'message_received', request, 'message:' || offer || ':' || floor(extract(epoch FROM now()) / 3600)::bigint || ':' || m.user_id
  FROM public.service_roles m JOIN public.service_enrollments e ON e.company_id = m.company_id AND e.service = m.service AND e.status = 'active'
  WHERE m.company_id = other AND m.service = 'rfq' AND public.rfq_role_allows(m.role, CASE side WHEN 'buyer' THEN 'sell' ELSE 'buy' END)
    AND NOT EXISTS (SELECT 1 FROM public.rfq_message_reads r WHERE r.offer_id = offer AND r.user_id = m.user_id AND r.company_id = other AND r.read_at > now() - interval '1 minute')
  ON CONFLICT (event_key) DO NOTHING;
  RETURN jsonb_build_object('id', made.id, 'mine', true, 'body', made.body, 'at', made.created_at);
END;
$$;

/* A complaint about a message of the other side: the moderator gets the real text, not a retelling. */
CREATE FUNCTION message_report(message bigint, category text, details text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found public.rfq_messages%ROWTYPE;
  side text;
  about text := btrim(coalesce(details, ''));
BEGIN
  SELECT * INTO found FROM public.rfq_messages WHERE id = message;
  IF found.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Message not found'; END IF;
  side := public.message_side(found.offer_id, true);
  IF found.author_company_id = nullif(current_setting('smpl.company_id', true), '')::uuid THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Message not found';
  END IF;
  IF char_length(about) NOT BETWEEN 10 AND 400 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'details'; END IF;
  RETURN public.rfq_file_report(jsonb_build_object('category', category, 'details',
      about || E'\n\n[' || to_char(found.created_at AT TIME ZONE 'Asia/Aqtobe', 'DD.MM.YYYY HH24:MI') || '] ' || left(found.body, 500))
    || CASE side WHEN 'buyer' THEN jsonb_build_object('supplierOfferId', found.offer_id)
      ELSE (SELECT jsonb_build_object('requestId', request_id) FROM public.offers WHERE id = found.offer_id) END);
END;
$$;

/* The figures of one cabinet for the last 3, 6 or 12 calendar months. A supplier sees only its own prices, never those of others. */
CREATE FUNCTION rfq_analytics(cabinet text, months integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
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
      seen AS (SELECT p.id FROM public.purchase_requests p WHERE p.published_at >= since AND p.status IN ('open', 'expired', 'closed') AND public.rfq_supplier_can_see(company, p)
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
$$;

REVOKE ALL ON FUNCTION message_agreed(uuid), message_open(uuid), message_side(uuid, boolean), message_threads(text), message_list(uuid, bigint),
  message_send(uuid, text), message_report(bigint, text, text), rfq_analytics(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION message_threads(text), message_list(uuid, bigint), message_send(uuid, text), message_report(bigint, text, text), rfq_analytics(text, integer) TO smpl_app;
