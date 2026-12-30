-- TAP-190 (ADR 0026): the workspace of a supplier. Why a request suits, a search among all open requests, a draft of an offer, what exactly is
-- offered with files, a private list of goods, questions with a topic, figures, reminders, papers of the company, an answer by a link taken
-- over by a checked company. Requests for invited suppliers only stay closed as before; nobody sees prices of others.
CREATE TABLE request_openings (
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  opened_by uuid NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, company_id)
);
CREATE INDEX request_openings_company ON request_openings (company_id, opened_at);

-- An unfinished offer, for the whole company. It is nobody else's business and goes when the offer is sent.
CREATE TABLE offer_drafts (
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  revision_no integer NOT NULL,
  body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'object' AND octet_length(body::text) <= 200000),
  saved_by uuid NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, company_id)
);
CREATE INDEX offer_drafts_company ON offer_drafts (company_id);

-- Files of an offer. A version of the offer names its files; one that was sent is never taken away.
CREATE TABLE offer_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  type text NOT NULL CHECK (type IN ('pdf', 'xlsx', 'csv', 'docx', 'image')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 4194304),
  digest bytea NOT NULL CHECK (octet_length(digest) = 32),
  added_by uuid NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (request_id, company_id, digest)
);
ALTER TABLE offer_versions ADD COLUMN files uuid[] CHECK (cardinality(files) BETWEEN 1 AND 5);
ALTER TABLE offer_items ADD COLUMN goods jsonb CHECK (jsonb_typeof(goods) = 'object'), ADD COLUMN deviation text CHECK (char_length(deviation) BETWEEN 1 AND 500);

-- The supplier's own list of goods: for its answers only. No buyer and no other company ever reads it.
CREATE TABLE supplier_goods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 300),
  maker text CHECK (char_length(maker) <= 120),
  model text CHECK (char_length(model) <= 120),
  article text CHECK (char_length(article) <= 120),
  specs text CHECK (char_length(specs) <= 2000),
  unit_code text NOT NULL REFERENCES rfq_units (code),
  price_minor bigint CHECK (price_minor > 0),
  vat_included boolean,
  price_at timestamptz,
  stock_qty numeric(15, 3) CHECK (stock_qty >= 0),
  stock_at timestamptz,
  lead_days integer CHECK (lead_days BETWEEN 0 AND 365),
  document text CHECK (char_length(document) <= 200),
  goods_key text NOT NULL,
  article_key text,
  model_key text,
  words text[] NOT NULL,
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((price_minor IS NULL) = (price_at IS NULL)),
  CHECK ((stock_qty IS NULL) = (stock_at IS NULL))
);
-- One article is one thing; without an article the description itself is the key.
CREATE UNIQUE INDEX supplier_goods_article ON supplier_goods (company_id, article_key) WHERE article_key IS NOT NULL;
CREATE UNIQUE INDEX supplier_goods_key ON supplier_goods (company_id, unit_code, md5(goods_key)) WHERE article_key IS NULL;
CREATE INDEX supplier_goods_model ON supplier_goods (company_id, model_key) WHERE model_key IS NOT NULL;
CREATE INDEX supplier_goods_words ON supplier_goods USING gin (words);

-- Papers of a company. A file stands behind each of them, and nobody at Klick has checked it: there is no "confirmed" here at all.
CREATE TABLE supplier_papers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('certificate', 'license', 'official', 'maker', 'other')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 2 AND 200),
  brand text CHECK (char_length(brand) <= 120),
  valid_until date,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  type text NOT NULL CHECK (type IN ('pdf', 'xlsx', 'csv', 'docx', 'image')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 4194304),
  digest bytea NOT NULL CHECK (octet_length(digest) = 32),
  added_by uuid NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind NOT IN ('official', 'maker') OR brand IS NOT NULL),
  UNIQUE (company_id, digest)
);
ALTER TABLE supplier_profiles ADD COLUMN brands text[] CHECK (cardinality(brands) <= 50), ADD COLUMN regions text[] CHECK (cardinality(regions) <= 20);
GRANT UPDATE (brands, regions) ON supplier_profiles TO smpl_app;

ALTER TABLE rfq_messages ADD COLUMN topic text CHECK (topic IN ('technical', 'quantity', 'delivery', 'documents', 'terms', 'new_offer'));
ALTER TABLE notification_settings ADD COLUMN email_reminders boolean NOT NULL DEFAULT true, ADD COLUMN matched_daily boolean NOT NULL DEFAULT false;
GRANT UPDATE (email_reminders, matched_daily) ON notification_settings TO smpl_app;
ALTER TABLE link_answers ADD COLUMN company_id uuid REFERENCES companies (id) ON DELETE SET NULL, ADD COLUMN bound_at timestamptz;

DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['request_openings', 'offer_drafts', 'offer_files', 'supplier_goods', 'supplier_papers'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;
ALTER TABLE rfq_notifications DROP CONSTRAINT rfq_notifications_kind_check;
ALTER TABLE rfq_notifications ADD CONSTRAINT rfq_notifications_kind_check CHECK (kind IN ('request_matched', 'request_invited', 'offer_received', 'supplier_selected', 'lines_allocated', 'request_rejected', 'report_resolved',
  'request_revised', 'contact_confirm', 'contacts_opened', 'contact_revoked', 'question_asked', 'question_answered', 'message_received', 'better_asked', 'better_answered', 'decision_asked', 'decision_approved', 'decision_returned', 'guest_answered', 'deadline_near', 'offer_ending'));

-- ---------- Which requests a supplier sees ----------
CREATE OR REPLACE FUNCTION rfq_supplier_scope(supplier uuid, OUT categories text[], OUT cities text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT ARRAY(SELECT c.code FROM public.rfq_categories c WHERE EXISTS (SELECT 1 FROM public.supplier_categories s
      WHERE s.company_id = supplier AND s.category_code IN (c.code, c.parent_code))),
    (SELECT CASE WHEN p.service_area IS DISTINCT FROM 'country' THEN ARRAY(SELECT x.code FROM public.cities x WHERE x.code = sc.city_code
        OR (p.service_area = 'region' AND x.region_code = (SELECT own.region_code FROM public.cities own WHERE own.code = sc.city_code)) OR x.region_code = ANY (coalesce(p.regions, '{}'::text[]))) END
     FROM public.companies sc LEFT JOIN public.supplier_profiles p ON p.company_id = sc.id WHERE sc.id = supplier);
$$;

CREATE OR REPLACE FUNCTION rfq_request_matches(supplier uuid, request purchase_requests) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOT public.rfq_company_blocked(request.buyer_company_id) AND NOT public.rfq_company_blocked(supplier)
    AND EXISTS (
      SELECT 1 FROM public.supplier_categories s JOIN public.rfq_categories c ON c.code = request.category_code
      WHERE s.company_id = supplier AND s.category_code IN (c.code, c.parent_code))
    AND EXISTS (
      SELECT 1 FROM public.companies sc LEFT JOIN public.supplier_profiles p ON p.company_id = sc.id
      WHERE sc.id = supplier AND (sc.city_code = request.city_code OR p.service_area = 'country'
        OR EXISTS (SELECT 1 FROM public.cities there WHERE there.code = request.city_code AND there.region_code = ANY (p.regions))
        OR (p.service_area = 'region' AND EXISTS (SELECT 1 FROM public.cities own JOIN public.cities there ON there.region_code = own.region_code
            WHERE own.code = sc.city_code AND there.code = request.city_code))));
$$;

/* An open request outside the profile is seen by a supplier that has opened it itself; one for invited suppliers only never is. */
CREATE OR REPLACE FUNCTION rfq_supplier_can_see(supplier uuid, request public.purchase_requests) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT request.buyer_company_id <> supplier AND NOT public.rfq_company_blocked(request.buyer_company_id) AND (
    EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = request.id AND i.supplier_company_id = supplier)
    OR (request.visibility = 'feed' AND (public.rfq_request_matches(supplier, request)
      OR EXISTS (SELECT 1 FROM public.request_openings x WHERE x.request_id = request.id AND x.company_id = supplier))));
$$;

CREATE FUNCTION request_open_up(request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  r public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  PERFORM public.rfq_expire_requests();
  SELECT * INTO r FROM public.purchase_requests p WHERE p.id = request_open_up.request AND p.status = 'open' AND p.visibility = 'feed' AND p.buyer_company_id <> supplier;
  IF r.id IS NULL OR public.rfq_company_blocked(r.buyer_company_id) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  IF public.rfq_supplier_can_see(supplier, r) THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rfq-quota:opening:' || supplier, 0));
  PERFORM public.rfq_check_quota(supplier, 'openings', (SELECT count(*) FROM public.request_openings WHERE company_id = supplier AND opened_at > statement_timestamp() - interval '24 hours'), 100);
  INSERT INTO public.request_openings (request_id, company_id, opened_by) VALUES (r.id, supplier, nullif(current_setting('smpl.user_id', true), '')::uuid) ON CONFLICT DO NOTHING;
END;
$$;

/* What is known about the supplier for the reasons below, once for a whole list. */
CREATE FUNCTION supplier_facts(supplier uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('city', c.city_code, 'region', (SELECT x.region_code FROM public.cities x WHERE x.code = c.city_code), 'delivery', coalesce(p.delivery, false),
    'brands', (SELECT coalesce(jsonb_agg(lower(btrim(b))), '[]'::jsonb) FROM unnest(p.brands) b),
    'categories', (SELECT coalesce(jsonb_agg(s.category_code), '[]'::jsonb) FROM public.supplier_categories s WHERE s.company_id = supplier),
    'goods', EXISTS (SELECT 1 FROM public.supplier_goods g WHERE g.company_id = supplier),
    'past', (SELECT coalesce(jsonb_object_agg(x.category_code, x.n), '{}'::jsonb) FROM (SELECT r.category_code, count(*) AS n FROM public.offers o JOIN public.purchase_requests r ON r.id = o.request_id
      WHERE o.supplier_company_id = supplier AND o.status <> 'withdrawn' GROUP BY 1) x),
    'lead', (SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY v.lead_days) FROM (SELECT v.lead_days FROM public.offers o JOIN public.offer_versions v ON v.offer_id = o.id AND v.version_no = o.current_version
      WHERE o.supplier_company_id = supplier ORDER BY o.created_at DESC LIMIT 50) v HAVING count(*) >= 3))
  FROM public.companies c LEFT JOIN public.supplier_profiles p ON p.company_id = c.id WHERE c.id = supplier
$$;

/* Spelling that means nothing in an article or a model: capitals, spaces, dashes, dots. */
CREATE FUNCTION goods_code(value text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT nullif(regexp_replace(lower(coalesce(value, '')), '[^[:alnum:]]+', '', 'g'), '') $$;
CREATE FUNCTION goods_words(value text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT coalesce(array_agg(DISTINCT w), '{}'::text[]) FROM regexp_split_to_table(lower(replace(coalesce(value, ''), 'ё', 'е')), '[^[:alnum:],.]+') AS w WHERE char_length(w) >= 3 $$;

/* Why this request is shown to this supplier: only facts, each with its number. The order of a list does not depend on a plan or a payment. */
CREATE FUNCTION request_why(r purchase_requests, supplier uuid, about jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH lines AS MATERIALIZED (SELECT i.* FROM public.request_items i WHERE i.request_id = r.id AND i.revision_no = r.current_revision),
  own AS MATERIALIZED (SELECT i.line_no, i.requested_qty, bool_or(g.stock_at > now() - interval '7 days' AND g.stock_qty >= i.requested_qty) AS enough FROM lines i JOIN public.supplier_goods g ON (about->>'goods')::boolean AND g.company_id = supplier AND g.unit_code = i.unit_code
      AND (g.model_key = public.goods_code(i.model) OR g.goods_key = public.own_goods_key(i.name, i.brand, i.model, i.specs)) GROUP BY 1, 2),
  x (n, fact) AS (
    SELECT 1, CASE WHEN about->'categories' ? r.category_code THEN jsonb_build_object('code', 'category')
      WHEN about->'categories' ? (SELECT c.parent_code FROM public.rfq_categories c WHERE c.code = r.category_code) THEN jsonb_build_object('code', 'section') END
    UNION ALL SELECT 2, (SELECT jsonb_build_object('code', 'goods', 'n', count(*), 'of', (SELECT count(*) FROM lines)) FROM own HAVING count(*) > 0)
    UNION ALL SELECT 3, (SELECT jsonb_build_object('code', 'stock', 'n', count(*)) FROM own WHERE enough HAVING count(*) > 0)
    UNION ALL SELECT 4, (SELECT jsonb_build_object('code', 'brand', 'text', min(i.brand)) FROM lines i WHERE about->'brands' ? lower(btrim(i.brand)) HAVING count(*) > 0)
    UNION ALL SELECT 5, CASE WHEN about->>'city' = r.city_code THEN jsonb_build_object('code', 'city')
      WHEN about->>'region' = (SELECT c.region_code FROM public.cities c WHERE c.code = r.city_code) THEN jsonb_build_object('code', 'region') END
    UNION ALL SELECT 6, CASE WHEN (about->>'delivery')::boolean AND about->>'city' IS DISTINCT FROM r.city_code THEN jsonb_build_object('code', 'delivery') END
    UNION ALL SELECT 7, CASE WHEN (about->>'lead') IS NOT NULL AND r.needed_by >= (now() AT TIME ZONE 'Asia/Aqtobe')::date + (about->>'lead')::integer THEN jsonb_build_object('code', 'lead', 'n', (about->>'lead')::integer) END
    UNION ALL SELECT 8, CASE WHEN about->'past' ? r.category_code THEN jsonb_build_object('code', 'past', 'n', (about->'past'->>r.category_code)::integer) END)
  SELECT coalesce(jsonb_agg(fact ORDER BY n), '[]'::jsonb) FROM x WHERE fact IS NOT NULL
$$;

/* Every open request of the feed, found by the supplier itself; "reach" says whether it is already open to the company. */
CREATE FUNCTION supplier_open_feed(q text, category text, region text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  about jsonb := public.supplier_facts(supplier);
  part text := '%' || replace(replace(replace(btrim(coalesce(q, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%';
BEGIN
  PERFORM public.rfq_require(supplier, 'read');
  PERFORM public.rfq_expire_requests();
  RETURN (SELECT coalesce(jsonb_agg(public.rfq_supplier_projection(p.r, supplier, false) || public.rfq_supplier_marks((p.r).id, supplier)
      || jsonb_build_object('reach', public.rfq_supplier_can_see(supplier, p.r), 'why', public.request_why(p.r, supplier, about)) ORDER BY (p.r).published_at DESC, (p.r).id), '[]'::jsonb)
    FROM (SELECT r FROM public.purchase_requests r JOIN public.rfq_categories c ON c.code = r.category_code JOIN public.cities t ON t.code = r.city_code
      WHERE r.status = 'open' AND r.visibility = 'feed' AND r.buyer_company_id <> supplier AND NOT public.rfq_company_blocked(r.buyer_company_id)
        AND (coalesce(category, '') = '' OR category IN (c.code, c.parent_code)) AND (coalesce(region, '') = '' OR t.region_code = region)
        AND (part = '%%' OR r.title ILIKE part OR r.public_no ILIKE part OR EXISTS (SELECT 1 FROM public.request_items i WHERE i.request_id = r.id AND i.revision_no = r.current_revision AND i.name ILIKE part))
      ORDER BY r.published_at DESC, r.id LIMIT 200) p);
END;
$$;

CREATE OR REPLACE FUNCTION public.rfq_supplier_marks(request uuid, supplier uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'saved', EXISTS (SELECT 1 FROM public.saved_requests s WHERE s.company_id = supplier AND s.request_id = request),
    'answered', EXISTS (SELECT 1 FROM public.offers o WHERE o.supplier_company_id = supplier AND o.request_id = request AND o.status = 'active'),
    'draft', EXISTS (SELECT 1 FROM public.offer_drafts d WHERE d.company_id = supplier AND d.request_id = request),
    'declined', public.decline_reason(request, supplier));
$function$;

CREATE OR REPLACE FUNCTION public.rfq_supplier_feed(scope text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  result jsonb;
  about jsonb;
BEGIN
  IF scope IS NULL OR scope NOT IN ('matching', 'invited', 'answered', 'finished') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'scope';
  END IF;
  PERFORM public.rfq_expire_requests();
  about := public.supplier_facts(supplier);
  IF scope IN ('answered', 'finished') THEN
    -- What the supplier has answered itself, whatever has become of the request: of a request that is over only what it knew already.
    SELECT coalesce(jsonb_agg(CASE WHEN p.status = 'open' AND public.rfq_supplier_can_see(supplier, p) THEN public.rfq_supplier_projection(p, supplier, false)
        ELSE jsonb_build_object('id', p.id, 'publicNo', p.public_no, 'title', p.title, 'categoryCode', p.category_code, 'cityCode', p.city_code, 'offersDueAt', p.offers_due_at) END
        || jsonb_build_object('status', p.status) || public.rfq_supplier_marks(p.id, supplier) ORDER BY p.offers_due_at DESC, p.id), '[]'::jsonb)
    INTO result FROM (SELECT r.* FROM public.offers o JOIN public.purchase_requests r ON r.id = o.request_id
      WHERE o.supplier_company_id = supplier AND CASE scope WHEN 'answered' THEN r.status = 'open' AND o.status = 'active' ELSE r.status IN ('expired', 'closed', 'cancelled') END
      ORDER BY r.offers_due_at DESC, r.id LIMIT 200) AS p;
    RETURN result;
  END IF;
  IF scope = 'matching' THEN
    SELECT coalesce(jsonb_agg(public.rfq_supplier_projection(p, supplier, false) || public.rfq_supplier_marks(p.id, supplier) || jsonb_build_object('why', public.request_why(p, supplier, about)) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
    INTO result FROM public.rfq_matching_requests(supplier, ARRAY['open'], NULL, 200) AS p;
    RETURN result;
  END IF;
  SELECT coalesce(jsonb_agg(public.rfq_supplier_projection(p, supplier, false) || public.rfq_supplier_marks(p.id, supplier) || jsonb_build_object('why', public.request_why(p, supplier, about)) ORDER BY p.published_at DESC, p.id), '[]'::jsonb)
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

-- ---------- What exactly is offered ----------
/* Maker, model, article. A long number is often a bar code, so only what reads as a phone, an address or a link is refused. */
CREATE FUNCTION offer_goods(item jsonb, field text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  key text;
  value text;
  result jsonb := '{}'::jsonb;
BEGIN
  IF item->'goods' IS NULL OR jsonb_typeof(item->'goods') = 'null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(item->'goods') <> 'object' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field; END IF;
  FOR key, value IN SELECT * FROM jsonb_each_text(item->'goods') LOOP
    value := btrim(value);
    IF key NOT IN ('maker', 'model', 'article') OR char_length(value) > 120 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field; END IF;
    IF regexp_replace(value, '\D', '', 'g') ~ '^[78]7\d{9}$' OR value ~* '[^\s@]+@[^\s@]+\.|https?:|www\.|t\.me|wa\.me' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field, DETAIL = 'contacts'; END IF;
    IF coalesce(value, '') <> '' THEN result := result || jsonb_build_object(key, value); END IF;
  END LOOP;
  RETURN nullif(result, '{}'::jsonb);
END;
$$;
CREATE FUNCTION offer_form_files(form jsonb, request uuid, supplier uuid) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE ids uuid[];
BEGIN
  IF form->'files' IS NULL OR jsonb_typeof(form->'files') = 'null' OR form->'files' = '[]'::jsonb THEN RETURN NULL; END IF;
  IF jsonb_typeof(form->'files') <> 'array' OR jsonb_array_length(form->'files') > 5 OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(form->'files') x WHERE NOT pg_input_is_valid(x, 'uuid')) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'files'; END IF;
  SELECT array_agg(f.id ORDER BY f.added_at, f.id) INTO ids FROM public.offer_files f WHERE f.request_id = offer_form_files.request AND f.company_id = supplier AND f.id IN (SELECT x::uuid FROM jsonb_array_elements_text(form->'files') x);
  IF coalesce(cardinality(ids), 0) <> jsonb_array_length(form->'files') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'files'; END IF;
  RETURN ids;
END;
$$;
CREATE FUNCTION offer_files_json(ids uuid[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'type', f.type, 'size', octet_length(f.content)) ORDER BY f.added_at, f.id), '[]'::jsonb) FROM public.offer_files f WHERE f.id = ANY (ids) $$;

CREATE OR REPLACE FUNCTION public.guard_restricted_text()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  field text;
  value text;
  record_text jsonb := to_jsonb(NEW);
BEGIN
  IF NOT public.legal_strict() THEN RETURN NEW; END IF;
  FOREACH field IN ARRAY TG_ARGV LOOP
    value := record_text->>field;
    IF value IS NOT NULL AND public.rfq_text_verdict(value) = 'prohibited' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', DETAIL = 'restricted',
        MESSAGE = CASE TG_TABLE_NAME WHEN 'request_items' THEN 'items.' || (record_text->>'line_no') || '.' || field
          WHEN 'offer_items' THEN 'items.' || (record_text->>'line_no') || '.'
            || CASE field WHEN 'analog_params' THEN 'analogParams' WHEN 'analog_document' THEN 'analogDocument' WHEN 'goods' THEN 'goods' WHEN 'deviation' THEN 'deviation' ELSE 'analogNote' END ELSE field END;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;
DROP TRIGGER offer_items_restricted ON offer_items;
CREATE TRIGGER offer_items_restricted BEFORE INSERT ON offer_items FOR EACH ROW EXECUTE FUNCTION guard_restricted_text('analog_note', 'analog_params', 'analog_document', 'goods', 'deviation');

/* The company has answered itself: its earlier answer by a link is erased, so that the buyer does not count one supplier twice. */
CREATE FUNCTION guest_replaced(request uuid, supplier uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE a record;
BEGIN
  FOR a IN SELECT x.id, x.link_id FROM public.link_answers x WHERE x.request_id = request AND x.company_id = supplier AND x.withdrawn_at IS NULL FOR UPDATE LOOP
    DELETE FROM public.link_answer_files WHERE answer_id = a.id;
    DELETE FROM public.link_answer_versions WHERE answer_id = a.id;
    UPDATE public.link_answers SET contact = NULL, withdrawn_at = now() WHERE id = a.id;
    UPDATE public.request_links SET used_at = now(), used_by_company = supplier WHERE id = a.link_id AND used_at IS NULL;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.rfq_offer_json(offer offers, with_items boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'id', offer.id, 'requestId', offer.request_id,
    'status', CASE WHEN offer.status = 'active' AND offer.valid_until <= statement_timestamp() THEN 'expired' ELSE offer.status END,
    'outcome', CASE WHEN s.offer_id = offer.id
                      OR EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.offer_id = offer.id AND a.cancelled_at IS NULL)
                    THEN 'selected'
                    WHEN s.offer_id IS NOT NULL OR p.close_reason = 'supplier_selected' THEN 'other_selected'
                    WHEN p.status IN ('closed', 'cancelled') THEN 'request_closed' END,
    'moderationReason', offer.hidden_reason,
    'version', v.version_no, 'requestRevision', v.request_revision, 'outdated', v.request_revision < p.current_revision,
    'deliveryMode', v.delivery_mode, 'deliveryCostMinor', v.delivery_cost_minor::text, 'leadDays', v.lead_days,
    'vatIncluded', v.vat_included, 'validUntil', v.valid_until, 'comment', v.comment,
    'warrantyMonths', v.warranty_months, 'paymentTerms', v.payment_terms, 'prepayPercent', v.prepay_percent, 'paymentDays', v.payment_days,
    'kit', v.kit, 'returnDays', v.return_days, 'documents', v.documents, 'files', public.offer_files_json(v.files),
    'itemsTotalMinor', v.items_total_minor::text, 'totalMinor', v.total_minor::text, 'currency', 'KZT',
    'submittedAt', v.created_at, 'firstSubmittedAt', offer.created_at, 'withdrawnAt', offer.withdrawn_at
  ) || CASE WHEN with_items THEN jsonb_build_object('items', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', x.line_no, 'availability', x.availability,
        'unitPriceMinor', x.unit_price_minor::text,
        'qty', trim(trailing '.' FROM trim(trailing '0' FROM x.offered_qty::text)),
        'lineTotalMinor', x.line_total_minor::text, 'analog', x.is_analog, 'analogNote', x.analog_note,
        'analogParams', x.analog_params, 'analogDocument', x.analog_document, 'goods', x.goods, 'deviation', x.deviation) ORDER BY x.line_no), '[]'::jsonb)
    FROM public.offer_items x WHERE x.offer_id = offer.id AND x.version_no = v.version_no)) ELSE '{}'::jsonb END
  FROM public.offer_versions v JOIN public.purchase_requests p ON p.id = offer.request_id
  LEFT JOIN public.request_selections s ON s.request_id = offer.request_id
  WHERE v.offer_id = offer.id AND v.version_no = offer.current_version;
$function$;

CREATE OR REPLACE FUNCTION public.rfq_submit_offer(request uuid, form jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  supplier uuid := public.rfq_supplier_company();
  found_request public.purchase_requests%ROWTYPE;
  revision public.request_revisions%ROWTYPE;
  offer public.offers%ROWTYPE;
  next public.offer_versions%ROWTYPE;
  wanted public.request_items%ROWTYPE;
  unit public.rfq_units%ROWTYPE;
  item jsonb;
  lines jsonb := '[]'::jsonb;
  seen integer[] := '{}';
  line integer;
  field text;
  availability text;
  price bigint;
  qty_text text;
  qty numeric;
  line_total numeric;
  analog boolean;
  note text;
  params jsonb;
  document text;
  made jsonb;
  differs text;
  priced integer := 0;
  items_total numeric := 0;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request FOR SHARE;
  IF NOT FOUND OR found_request.status NOT IN ('open', 'expired', 'closed', 'cancelled')
     OR NOT public.rfq_supplier_can_see(supplier, found_request) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  IF found_request.status <> 'open' OR found_request.offers_due_at <= statement_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The request no longer takes offers';
  END IF;
  IF form IS NULL OR jsonb_typeof(form) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'form';
  END IF;
  SELECT * INTO revision FROM public.request_revisions
  WHERE request_id = request AND revision_no = found_request.current_revision;

  next.request_revision := revision.revision_no;
  next.delivery_mode := public.rfq_form_choice(form, 'deliveryMode', ARRAY['delivery', 'pickup'], NULL);
  IF next.delivery_mode IS NULL
     OR (revision.delivery_mode = 'to_buyer' AND next.delivery_mode <> 'delivery')
     OR (revision.delivery_mode = 'pickup' AND next.delivery_mode <> 'pickup') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'deliveryMode';
  END IF;
  next.delivery_cost_minor := CASE
    WHEN form->'deliveryCostMinor' IS NULL OR jsonb_typeof(form->'deliveryCostMinor') = 'null' THEN 0
    ELSE public.rfq_form_money(form, 'deliveryCostMinor', 'deliveryCostMinor', 0) END;
  IF next.delivery_mode = 'pickup' AND next.delivery_cost_minor <> 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'deliveryCostMinor';
  END IF;
  IF jsonb_typeof(form->'leadDays') IS DISTINCT FROM 'number' OR form->>'leadDays' !~ '^\d{1,3}$'
     OR (form->>'leadDays')::integer > 365 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'leadDays';
  END IF;
  next.lead_days := (form->>'leadDays')::integer;
  IF jsonb_typeof(form->'vatIncluded') IS DISTINCT FROM 'boolean'
     OR (revision.vat_required AND NOT (form->'vatIncluded')::boolean) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'vatIncluded';
  END IF;
  next.vat_included := (form->'vatIncluded')::boolean;
  -- Valid at least until offers are due (so the buyer can compare) and at most 90 days.
  IF jsonb_typeof(form->'validUntil') IS DISTINCT FROM 'string'
     OR form->>'validUntil' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$'
     OR pg_input_is_valid(form->>'validUntil', 'timestamptz') IS NOT TRUE
     OR (form->>'validUntil')::timestamptz < found_request.offers_due_at
     OR (form->>'validUntil')::timestamptz > statement_timestamp() + interval '90 days' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'validUntil';
  END IF;
  next.valid_until := (form->>'validUntil')::timestamptz;
  next.comment := public.rfq_form_text(form, 'comment', 'comment', 1, 1000, false);

  -- TAP-106: what is not named stays unknown (null), it is never guessed.
  IF form ?| ARRAY['warrantyMonths', 'paymentTerms', 'prepayPercent', 'paymentDays'] AND NOT public.deals_enabled() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'paymentTerms';
  END IF;
  next.warranty_months := public.offer_number(form, 'warrantyMonths', 0, 120);
  next.payment_terms := public.rfq_form_choice(form, 'paymentTerms', ARRAY['prepay', 'partial', 'on_delivery', 'postpay'], NULL);
  next.prepay_percent := public.offer_number(form, 'prepayPercent', 1, 99);
  next.payment_days := public.offer_number(form, 'paymentDays', 1, 180);
  IF (next.prepay_percent IS NOT NULL) <> (next.payment_terms IS NOT DISTINCT FROM 'partial') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'prepayPercent'; END IF;
  IF next.payment_days IS NOT NULL AND next.payment_terms IS DISTINCT FROM 'postpay' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'paymentDays'; END IF;

  -- TAP-114: contents of the set, return of sound goods, documents with the goods. Not named stays null.
  IF form ?| ARRAY['kit', 'returnDays', 'documents'] AND NOT public.deals_enabled() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kit';
  END IF;
  next.kit := public.rfq_form_text(form, 'kit', 'kit', 1, 300, false);
  next.return_days := public.offer_number(form, 'returnDays', 0, 180);
  next.documents := public.offer_documents(form);
  -- TAP-190: files that this supplier has put to this request before; a version keeps its own list.
  next.files := public.offer_form_files(form, request, supplier);

  -- Every line of the current request revision is answered exactly once.
  IF jsonb_typeof(form->'items') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(form->'items') LOOP
    IF jsonb_typeof(item) <> 'object' OR jsonb_typeof(item->'lineNo') IS DISTINCT FROM 'number'
       OR item->>'lineNo' !~ '^\d{1,2}$' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items';
    END IF;
    line := (item->>'lineNo')::integer;
    field := 'items.' || line;
    SELECT * INTO wanted FROM public.request_items
    WHERE request_id = request AND revision_no = revision.revision_no AND line_no = line;
    IF NOT FOUND OR line = ANY (seen) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field;
    END IF;
    seen := seen || line;
    availability := CASE WHEN jsonb_typeof(item->'availability') = 'string' THEN item->>'availability' END;
    IF availability IS NULL OR availability NOT IN ('in_stock', 'to_order', 'unavailable') THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.availability';
    END IF;
    IF availability = 'unavailable' THEN
      IF NOT revision.partial_allowed THEN
        RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.availability', DETAIL = 'partial_not_allowed';
      END IF;
      lines := lines || jsonb_build_object('line', line, 'availability', availability, 'total', 0, 'analog', false);
      CONTINUE;
    END IF;
    price := public.rfq_form_money(item, 'unitPriceMinor', field || '.unitPriceMinor', 1);
    SELECT * INTO unit FROM public.rfq_units WHERE code = wanted.unit_code;
    IF item->'qty' IS NULL OR jsonb_typeof(item->'qty') = 'null' THEN
      qty := wanted.requested_qty;
    ELSE
      qty_text := CASE WHEN jsonb_typeof(item->'qty') IN ('string', 'number') THEN item->>'qty' END;
      IF qty_text IS NULL OR qty_text !~ '^\d{1,12}(\.\d{1,3})?$' THEN
        RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.qty';
      END IF;
      qty := qty_text::numeric;
      IF qty <= 0 OR qty <> round(qty, unit.scale) THEN
        RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.qty';
      END IF;
      IF NOT revision.partial_allowed AND qty < wanted.requested_qty THEN
        RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.qty', DETAIL = 'partial_not_allowed';
      END IF;
    END IF;
    analog := public.rfq_form_flag(item, 'analog', field || '.analog', false);
    IF analog AND NOT wanted.analogs_allowed THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.analog', DETAIL = 'analogs_not_allowed';
    END IF;
    note := public.rfq_form_text(item, 'analogNote', field || '.analogNote', 1, 300, analog);
    IF NOT analog AND note IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.analogNote';
    END IF;
    params := public.offer_analog_params(item, wanted.specs, field || '.analogParams', analog);
    document := public.rfq_form_text(item, 'analogDocument', field || '.analogDocument', 1, 200, false);
    IF document IS NOT NULL AND NOT (analog AND public.deals_enabled()) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = field || '.analogDocument';
    END IF;
    -- TAP-190: what exactly is offered, and in the supplier's own words where it differs from what was asked for.
    made := public.offer_goods(item, field || '.goods');
    differs := public.rfq_form_text(item, 'deviation', field || '.deviation', 1, 500, false);
    -- The server computes the line total: unit price × quantity, rounded to a whole tiyn.
    line_total := round(price * qty);
    items_total := items_total + line_total;
    priced := priced + 1;
    lines := lines || jsonb_build_object('line', line, 'availability', availability, 'price', price, 'qty', qty,
      'total', line_total, 'analog', analog, 'note', note, 'params', params, 'document', document, 'goods', made, 'deviation', differs);
  END LOOP;
  IF cardinality(seen) <> (SELECT count(*) FROM public.request_items
                           WHERE request_id = request AND revision_no = revision.revision_no) OR priced = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items';
  END IF;
  IF items_total + next.delivery_cost_minor >= 1000000000000000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'items', DETAIL = 'too_large';
  END IF;
  next.items_total_minor := items_total::bigint;
  next.total_minor := next.items_total_minor + next.delivery_cost_minor;

  SELECT * INTO offer FROM public.offers WHERE request_id = request AND supplier_company_id = supplier FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.offers (request_id, supplier_company_id, created_by, current_version, valid_until)
    VALUES (request, supplier, actor, 1, next.valid_until) RETURNING * INTO offer;
    next.version_no := 1;
  ELSE
    IF offer.current_version >= 20 THEN
      RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Too many versions of this offer';
    END IF;
    next.version_no := offer.current_version + 1;
  END IF;
  next.offer_id := offer.id;
  next.created_by := actor;
  next.created_at := statement_timestamp();
  INSERT INTO public.offer_versions SELECT next.*;
  INSERT INTO public.offer_items (offer_id, version_no, line_no, availability, unit_price_minor, offered_qty,
    line_total_minor, is_analog, analog_note, analog_params, analog_document, goods, deviation)
  SELECT offer.id, next.version_no, (l->>'line')::integer, l->>'availability', (l->>'price')::bigint,
    (l->>'qty')::numeric, (l->>'total')::bigint, (l->>'analog')::boolean, l->>'note',
    nullif(l->'params', 'null'::jsonb), l->>'document', nullif(l->'goods', 'null'::jsonb), l->>'deviation'
  FROM jsonb_array_elements(lines) AS l;
  -- A new version also brings a withdrawn offer back.
  UPDATE public.offers SET current_version = next.version_no, valid_until = next.valid_until, status = 'active',
    withdrawn_at = NULL, updated_at = statement_timestamp()
  WHERE id = offer.id RETURNING * INTO offer;
  DELETE FROM public.offer_drafts d WHERE d.request_id = request AND d.company_id = supplier;
  PERFORM public.guest_replaced(request, supplier);
  RETURN public.rfq_offer_json(offer, true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rfq_buyer_comparison(request uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  found_request public.purchase_requests%ROWTYPE;
  revision public.request_revisions%ROWTYPE;
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  SELECT * INTO revision FROM public.request_revisions
  WHERE request_id = request AND revision_no = found_request.current_revision;

  WITH numbered AS (
    SELECT o.id, o.status, o.current_version, o.valid_until, c.verification_status = 'approved' AS verified,
      row_number() OVER (ORDER BY o.created_at, o.id) AS supplier_no
    FROM public.offers o JOIN public.companies c ON c.id = o.supplier_company_id
    WHERE o.request_id = request
  ), active AS (
    SELECT n.*, v.request_revision, v.delivery_mode, v.delivery_cost_minor, v.lead_days, v.vat_included, v.comment, v.warranty_months, v.payment_terms, v.prepay_percent, v.payment_days, v.kit, v.return_days, v.documents, v.files,
      v.items_total_minor, v.total_minor, v.created_at AS submitted_at,
      n.valid_until <= statement_timestamp() AS expired,
      v.request_revision < found_request.current_revision AS outdated
    FROM numbered n JOIN public.offer_versions v ON v.offer_id = n.id AND v.version_no = n.current_version
    WHERE n.status = 'active'
  ), lines AS (
    SELECT * FROM public.request_items WHERE request_id = request AND revision_no = revision.revision_no
  ), cells AS (
    -- Outdated offers answer other lines: they are listed with their totals but not placed in the line table.
    SELECT a.supplier_no, a.expired, NOT a.expired AS comparable, x.line_no, x.availability, x.unit_price_minor,
      x.offered_qty, x.line_total_minor, x.is_analog, x.analog_note, x.analog_params, x.analog_document, x.goods, x.deviation,
      x.availability <> 'unavailable' AND x.offered_qty < l.requested_qty AS short
    FROM active a
    JOIN public.offer_items x ON x.offer_id = a.id AND x.version_no = a.current_version
    JOIN lines l ON l.line_no = x.line_no
    WHERE NOT a.outdated
  ), best AS (
    SELECT line_no, min(unit_price_minor) AS price FROM cells
    WHERE comparable AND availability <> 'unavailable' GROUP BY line_no
  ), coverage AS (
    SELECT supplier_no, count(*) FILTER (WHERE availability <> 'unavailable') AS offered,
      count(*) FILTER (WHERE availability <> 'unavailable' AND NOT short) AS full_lines
    FROM cells GROUP BY supplier_no
  ), offers AS (
    SELECT a.*, NOT a.expired AND NOT a.outdated AS comparable,
      CASE WHEN a.outdated THEN NULL ELSE coalesce(cv.full_lines, 0) = (SELECT count(*) FROM lines) END AS complete,
      CASE WHEN a.outdated THEN NULL ELSE coalesce(cv.offered, 0) END AS offered_lines
    FROM active a LEFT JOIN coverage cv ON cv.supplier_no = a.supplier_no
  ), marks AS (
    SELECT (SELECT min(total_minor) FROM offers WHERE comparable AND complete) AS lowest_total,
      (SELECT min(lead_days) FROM offers WHERE comparable) AS fastest
  )
  SELECT jsonb_build_object(
    'request', jsonb_build_object('id', found_request.id, 'publicNo', found_request.public_no, 'title', found_request.title,
      'status', found_request.status, 'revision', found_request.current_revision, 'offersDueAt', found_request.offers_due_at,
      'vatRequired', revision.vat_required, 'deliveryMode', revision.delivery_mode, 'partialAllowed', revision.partial_allowed,
      'lineCount', (SELECT count(*) FROM lines)),
    'currency', 'KZT',
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'lineNo', l.line_no, 'name', l.name, 'brand', l.brand, 'model', l.model, 'unit', l.unit_code,
        'qty', trim(trailing '.' FROM trim(trailing '0' FROM l.requested_qty::text)), 'analogsAllowed', l.analogs_allowed,
        'bestUnitPriceMinor', b.price::text,
        'offers', coalesce((SELECT jsonb_agg(jsonb_build_object(
            'supplierNo', c.supplier_no, 'availability', c.availability, 'unitPriceMinor', c.unit_price_minor::text,
            'qty', trim(trailing '.' FROM trim(trailing '0' FROM c.offered_qty::text)), 'lineTotalMinor', c.line_total_minor::text,
            'analog', c.is_analog, 'analogNote', c.analog_note,
            'analogParams', c.analog_params, 'analogDocument', c.analog_document, 'goods', c.goods, 'deviation', c.deviation, 'short', c.short, 'expired', c.expired,
            'best', c.comparable AND c.availability <> 'unavailable' AND c.unit_price_minor = b.price) ORDER BY c.supplier_no)
          FROM cells c WHERE c.line_no = l.line_no), '[]'::jsonb)
      ) ORDER BY l.line_no) FROM lines l LEFT JOIN best b ON b.line_no = l.line_no), '[]'::jsonb),
    'offers', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'supplierNo', o.supplier_no, 'supplierVerified', o.verified, 'version', o.current_version,
        'status', CASE WHEN o.expired THEN 'expired' ELSE 'active' END, 'outdated', o.outdated, 'comparable', o.comparable,
        'complete', o.complete, 'offeredLines', o.offered_lines, 'requestRevision', o.request_revision,
        'deliveryMode', o.delivery_mode, 'deliveryCostMinor', o.delivery_cost_minor::text,
        'itemsTotalMinor', o.items_total_minor::text, 'totalMinor', o.total_minor::text, 'vatIncluded', o.vat_included,
        'leadDays', o.lead_days, 'validUntil', o.valid_until, 'comment', o.comment,
        'warrantyMonths', o.warranty_months, 'paymentTerms', o.payment_terms, 'prepayPercent', o.prepay_percent, 'paymentDays', o.payment_days,
        'kit', o.kit, 'returnDays', o.return_days, 'documents', o.documents, 'files', public.offer_files_json(o.files), 'submittedAt', o.submitted_at,
        'lowestTotal', o.comparable AND o.complete AND o.total_minor = m.lowest_total,
        'fastest', o.comparable AND o.lead_days = m.fastest) ORDER BY o.supplier_no)
      FROM offers o CROSS JOIN marks m), '[]'::jsonb),
    'summary', (SELECT jsonb_build_object('offers', count(*), 'comparable', count(*) FILTER (WHERE comparable),
        'complete', count(*) FILTER (WHERE comparable AND complete), 'outdated', count(*) FILTER (WHERE outdated),
        'expired', count(*) FILTER (WHERE expired),
        'lowestCompleteTotalMinor', (SELECT lowest_total::text FROM marks), 'shortestLeadDays', (SELECT fastest FROM marks))
      FROM offers)
  ) INTO result;
  RETURN result;
END;
$function$;

/* All versions of the supplier's own offer, whole. Nothing of a sent offer is changed in silence: a change is a new version. */
CREATE FUNCTION offer_history(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  o public.offers%ROWTYPE;
  result jsonb := '[]'::jsonb;
BEGIN
  PERFORM public.rfq_require(supplier, 'read');
  SELECT x.* INTO o FROM public.offers x WHERE x.request_id = offer_history.request AND x.supplier_company_id = supplier;
  IF o.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Offer not found'; END IF;
  FOR n IN REVERSE o.current_version..1 LOOP
    o.current_version := n;
    result := result || jsonb_build_array(public.rfq_offer_json(o, true));
  END LOOP;
  RETURN result;
END;
$$;

-- ---------- The desk of one request ----------
/* An open request that this supplier may answer; everything of the desk goes through here. */
CREATE FUNCTION desk_request(request uuid, needed text) RETURNS purchase_requests
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  r public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(supplier, needed);
  SELECT * INTO r FROM public.purchase_requests p WHERE p.id = desk_request.request AND p.status = 'open' AND p.offers_due_at > statement_timestamp();
  IF r.id IS NULL OR NOT public.rfq_supplier_can_see(supplier, r) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found'; END IF;
  RETURN r;
END;
$$;

CREATE FUNCTION goods_json(g supplier_goods) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT jsonb_build_object('id', g.id, 'name', g.name, 'maker', g.maker, 'model', g.model, 'article', g.article, 'specs', g.specs, 'unit', g.unit_code, 'priceMinor', g.price_minor::text, 'vatIncluded', g.vat_included, 'priceAt', g.price_at,
  'priceOld', g.price_at < now() - interval '90 days', 'stock', trim_scale(g.stock_qty)::text, 'stockAt', g.stock_at, 'stockOld', g.stock_at < now() - interval '7 days', 'leadDays', g.lead_days, 'document', g.document, 'updatedAt', g.updated_at) $$;

/* The goods of the supplier that may answer a line, three at most: the same description, the same article or model, or only alike words. */
CREATE FUNCTION goods_for(r purchase_requests, supplier uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('lineNo', i.line_no, 'items', f.items) ORDER BY i.line_no), '[]'::jsonb)
  FROM (SELECT x.*, public.own_goods_key(x.name, x.brand, x.model, x.specs) AS key, public.goods_code(x.model) AS code, public.goods_code(concat_ws(' ', x.name, x.brand, x.model, x.specs)) AS whole, public.goods_words(x.name) AS words
    FROM public.request_items x WHERE x.request_id = r.id AND x.revision_no = r.current_revision) i
  CROSS JOIN LATERAL (SELECT jsonb_agg(public.goods_json(c.g) || jsonb_build_object('how', c.how) ORDER BY c.rank, c.same DESC, (c.g).name) AS items FROM (
      SELECT h.g, h.how, h.rank, h.same FROM (SELECT g, CASE WHEN g.goods_key = i.key THEN 'same' WHEN g.model_key = i.code THEN 'model' WHEN char_length(g.article_key) >= 4 AND strpos(i.whole, g.article_key) > 0 THEN 'article' ELSE 'words' END AS how,
          CASE WHEN g.goods_key = i.key THEN 1 WHEN g.model_key = i.code THEN 2 WHEN char_length(g.article_key) >= 4 AND strpos(i.whole, g.article_key) > 0 THEN 2 ELSE 3 END AS rank,
          (SELECT count(*) FROM unnest(g.words) w WHERE w = ANY (i.words)) AS same
        FROM public.supplier_goods g WHERE g.company_id = supplier AND g.unit_code = i.unit_code
          AND (g.goods_key = i.key OR g.model_key = i.code OR (char_length(g.article_key) >= 4 AND strpos(i.whole, g.article_key) > 0) OR g.words && i.words)) h
      WHERE h.rank < 3 OR (h.same >= 2 AND h.same * 2 >= cardinality(i.words)) ORDER BY h.rank, h.same DESC, (h.g).name LIMIT 3) c) f
  WHERE f.items IS NOT NULL
$$;

CREATE FUNCTION desk(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE := public.desk_request(request, 'read');
  supplier uuid := public.rfq_supplier_company();
  sells boolean := public.rfq_role_allows(public.rfq_company_role(supplier), 'sell');
BEGIN
  RETURN jsonb_build_object('why', public.request_why(r, supplier, public.supplier_facts(supplier)),
    'files', CASE WHEN sells THEN public.offer_files_json(ARRAY(SELECT f.id FROM public.offer_files f WHERE f.request_id = r.id AND f.company_id = supplier)) ELSE '[]'::jsonb END,
    'goods', CASE WHEN sells THEN public.goods_for(r, supplier) ELSE '[]'::jsonb END, 'hasGoods', EXISTS (SELECT 1 FROM public.supplier_goods g WHERE g.company_id = supplier),
    'papers', CASE WHEN sells THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title, 'brand', p.brand) ORDER BY p.added_at, p.id), '[]'::jsonb) FROM public.supplier_papers p WHERE p.company_id = supplier AND (p.valid_until IS NULL OR p.valid_until >= (now() AT TIME ZONE 'Asia/Aqtobe')::date)) ELSE '[]'::jsonb END,
    'draft', CASE WHEN sells THEN (SELECT jsonb_build_object('body', d.body, 'savedAt', d.saved_at, 'revision', d.revision_no,
        -- Lines that are not what they were when the draft was saved: their entries are not carried over.
        'changed', (SELECT coalesce(jsonb_agg(n.line_no ORDER BY n.line_no), '[]'::jsonb) FROM public.request_items n LEFT JOIN public.request_items w ON w.request_id = n.request_id AND w.revision_no = d.revision_no AND w.line_no = n.line_no
          WHERE n.request_id = r.id AND n.revision_no = r.current_revision AND d.revision_no <> r.current_revision AND (w.name, w.unit_code, w.brand, w.model, w.specs, w.analogs_allowed, w.requested_qty) IS DISTINCT FROM (n.name, n.unit_code, n.brand, n.model, n.specs, n.analogs_allowed, n.requested_qty)))
      FROM public.offer_drafts d WHERE d.request_id = r.id AND d.company_id = supplier) END);
END;
$$;

CREATE FUNCTION draft_save(request uuid, revision integer, content jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE := public.desk_request(request, 'sell');
  supplier uuid := public.rfq_supplier_company();
  saved timestamptz;
BEGIN
  IF revision IS NULL OR revision <> r.current_revision THEN RAISE EXCEPTION USING ERRCODE = 'SM154', MESSAGE = 'revision'; END IF;
  INSERT INTO public.offer_drafts (request_id, company_id, revision_no, body, saved_by) VALUES (r.id, supplier, revision, content, nullif(current_setting('smpl.user_id', true), '')::uuid)
  ON CONFLICT (request_id, company_id) DO UPDATE SET revision_no = excluded.revision_no, body = excluded.body, saved_by = excluded.saved_by, saved_at = now() RETURNING saved_at INTO saved;
  RETURN jsonb_build_object('savedAt', saved);
END;
$$;
CREATE FUNCTION draft_drop(request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE supplier uuid := public.rfq_supplier_company();
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  DELETE FROM public.offer_drafts d WHERE d.request_id = request AND d.company_id = supplier;
END;
$$;
/* Unfinished answers of the company. Of a request that is over only that it was so. */
CREATE FUNCTION draft_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE supplier uuid := public.rfq_supplier_company();
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('requestId', p.id, 'publicNo', p.public_no, 'title', p.title, 'categoryCode', p.category_code, 'savedAt', d.saved_at, 'offersDueAt', p.offers_due_at,
      'open', p.status = 'open' AND p.offers_due_at > statement_timestamp() AND public.rfq_supplier_can_see(supplier, p), 'old', d.revision_no <> p.current_revision) ORDER BY p.offers_due_at, p.id), '[]'::jsonb)
    FROM public.offer_drafts d JOIN public.purchase_requests p ON p.id = d.request_id WHERE d.company_id = supplier);
END;
$$;

CREATE FUNCTION offer_file_add(request uuid, called text, kind text, bytes bytea, mark bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE := public.desk_request(request, 'sell');
  supplier uuid := public.rfq_supplier_company();
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('offer-files:' || r.id || supplier, 0));
  IF NOT EXISTS (SELECT 1 FROM public.offer_files f WHERE f.request_id = r.id AND f.company_id = supplier AND f.digest = mark) THEN
    IF (SELECT count(*) FROM public.offer_files f WHERE f.request_id = r.id AND f.company_id = supplier) >= 20 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many files'; END IF;
    INSERT INTO public.offer_files (request_id, company_id, name, type, content, digest, added_by)
    VALUES (r.id, supplier, public.legal_clean_text(called, 'fileName', 1, 200), kind, bytes, mark, nullif(current_setting('smpl.user_id', true), '')::uuid);
  END IF;
  RETURN public.offer_files_json(ARRAY(SELECT f.id FROM public.offer_files f WHERE f.request_id = r.id AND f.company_id = supplier));
END;
$$;
CREATE FUNCTION offer_file_paper(request uuid, paper uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE p public.supplier_papers%ROWTYPE;
BEGIN
  SELECT * INTO p FROM public.supplier_papers x WHERE x.id = paper AND x.company_id = public.rfq_supplier_company();
  IF p.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
  RETURN public.offer_file_add(request, p.name, p.type, p.content, p.digest);
END;
$$;
/* A file that was sent with a version stays: the buyer has seen it. */
CREATE FUNCTION offer_file_drop(request uuid, file uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE supplier uuid := public.rfq_supplier_company();
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  IF EXISTS (SELECT 1 FROM public.offers o JOIN public.offer_versions v ON v.offer_id = o.id WHERE o.request_id = offer_file_drop.request AND o.supplier_company_id = supplier AND file = ANY (v.files)) THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The file was sent'; END IF;
  DELETE FROM public.offer_files f WHERE f.id = file AND f.request_id = offer_file_drop.request AND f.company_id = supplier;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
END;
$$;
/* For its supplier, and for the buyer once it stands in a sent version of an offer that is not hidden. Nobody else learns that it exists. */
CREATE FUNCTION offer_file(request uuid, file uuid) RETURNS TABLE (name text, type text, content bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  IF public.rfq_company_blocked(company) THEN RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked'; END IF;
  RETURN QUERY SELECT f.name, f.type, f.content FROM public.offer_files f WHERE f.id = file AND f.request_id = offer_file.request AND (f.company_id = company OR EXISTS (
    SELECT 1 FROM public.purchase_requests p JOIN public.offers o ON o.request_id = p.id AND o.supplier_company_id = f.company_id AND o.status = 'active' JOIN public.offer_versions v ON v.offer_id = o.id
    WHERE p.id = f.request_id AND p.buyer_company_id = company AND f.id = ANY (v.files)));
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
END;
$$;

-- ---------- The list of goods ----------

/* Rows are read by the server before; the same article, or without one the same description and unit, is the same goods. */
CREATE FUNCTION goods_save(rows jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  x record;
  mine uuid;
  added integer := 0;
  changed integer := 0;
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  PERFORM pg_advisory_xact_lock(hashtextextended('supplier-goods:' || supplier, 0));
  FOR x IN SELECT r.*, public.own_goods_key(r.name, r.maker, r.model, r.specs) AS key, public.goods_code(r.article) AS code
    FROM jsonb_to_recordset(rows) AS r (id uuid, name text, maker text, model text, article text, specs text, unit text, "priceMinor" bigint, "vatIncluded" boolean, stock numeric, "leadDays" integer, document text, fresh boolean) LOOP
    IF NOT EXISTS (SELECT 1 FROM public.rfq_units u WHERE u.code = x.unit) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'unit'; END IF;
    SELECT g.id INTO mine FROM public.supplier_goods g WHERE g.company_id = supplier AND CASE WHEN x.id IS NOT NULL THEN g.id = x.id WHEN x.code IS NOT NULL THEN g.article_key = x.code
      ELSE g.article_key IS NULL AND g.unit_code = x.unit AND md5(g.goods_key) = md5(x.key) END;
    IF x.id IS NOT NULL AND mine IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
    IF mine IS NULL THEN
      INSERT INTO public.supplier_goods (company_id, name, maker, model, article, specs, unit_code, price_minor, vat_included, price_at, stock_qty, stock_at, lead_days, document, goods_key, article_key, model_key, words, updated_by)
      VALUES (supplier, x.name, x.maker, x.model, x.article, x.specs, x.unit, x."priceMinor", x."vatIncluded", CASE WHEN x."priceMinor" IS NOT NULL THEN now() END, x.stock, CASE WHEN x.stock IS NOT NULL THEN now() END, x."leadDays", x.document,
        x.key, x.code, public.goods_code(x.model), public.goods_words(x.name), actor);
      added := added + 1;
    ELSE
      BEGIN
        -- A form says everything about the goods, so an empty field clears it. A row of a file says only what it names: the rest stays.
        -- The day of a price or a stock is new only when a person or a file has named it now.
        UPDATE public.supplier_goods g SET name = n.name, maker = n.maker, model = n.model, article = n.article, specs = n.specs, unit_code = x.unit, price_minor = n.price, vat_included = n.vat,
          price_at = CASE WHEN n.price IS NULL THEN NULL WHEN n.price IS DISTINCT FROM g.price_minor OR x.fresh OR (x.id IS NULL AND x."priceMinor" IS NOT NULL) THEN now() ELSE g.price_at END,
          stock_qty = n.stock, stock_at = CASE WHEN n.stock IS NULL THEN NULL WHEN n.stock IS DISTINCT FROM g.stock_qty OR x.fresh OR (x.id IS NULL AND x.stock IS NOT NULL) THEN now() ELSE g.stock_at END,
          lead_days = n.lead, document = n.document, goods_key = public.own_goods_key(n.name, n.maker, n.model, n.specs), article_key = public.goods_code(n.article), model_key = public.goods_code(n.model),
          words = public.goods_words(n.name), updated_by = actor, updated_at = now()
        FROM (SELECT w.id, x.name AS name, CASE WHEN x.id IS NULL THEN coalesce(x.maker, w.maker) ELSE x.maker END AS maker, CASE WHEN x.id IS NULL THEN coalesce(x.model, w.model) ELSE x.model END AS model,
            CASE WHEN x.id IS NULL THEN coalesce(x.article, w.article) ELSE x.article END AS article, CASE WHEN x.id IS NULL THEN coalesce(x.specs, w.specs) ELSE x.specs END AS specs,
            CASE WHEN x.id IS NULL THEN coalesce(x."priceMinor", w.price_minor) ELSE x."priceMinor" END AS price, CASE WHEN x.id IS NULL THEN coalesce(x."vatIncluded", w.vat_included) ELSE x."vatIncluded" END AS vat,
            CASE WHEN x.id IS NULL THEN coalesce(x.stock, w.stock_qty) ELSE x.stock END AS stock, CASE WHEN x.id IS NULL THEN coalesce(x."leadDays", w.lead_days) ELSE x."leadDays" END AS lead,
            CASE WHEN x.id IS NULL THEN coalesce(x.document, w.document) ELSE x.document END AS document FROM public.supplier_goods w WHERE w.id = mine) n WHERE g.id = n.id;
      EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'article', DETAIL = 'taken';
      END;
      changed := changed + 1;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM public.supplier_goods g WHERE g.company_id = supplier) > 5000 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many goods'; END IF;
  RETURN jsonb_build_object('added', added, 'changed', changed);
END;
$$;
CREATE FUNCTION goods_list(q text, skip integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  part text := lower(btrim(coalesce(q, '')));
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  RETURN jsonb_build_object('all', (SELECT count(*) FROM public.supplier_goods g WHERE g.company_id = supplier), 'items', (SELECT coalesce(jsonb_agg(public.goods_json(f.g) ORDER BY (f.g).name, (f.g).id), '[]'::jsonb)
    FROM (SELECT g FROM public.supplier_goods g WHERE g.company_id = supplier AND (part = '' OR strpos(lower(concat_ws(' ', g.name, g.maker, g.model, g.article, g.specs)), part) > 0) ORDER BY g.name, g.id OFFSET greatest(coalesce(skip, 0), 0) LIMIT 50) f));
END;
$$;
CREATE FUNCTION goods_drop(goods uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE supplier uuid := public.rfq_supplier_company();
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  DELETE FROM public.supplier_goods g WHERE g.id = goods AND g.company_id = supplier;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Listing not found'; END IF;
END;
$$;

-- ---------- Papers of the company ----------
CREATE FUNCTION paper_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE supplier uuid := public.rfq_supplier_company();
BEGIN
  PERFORM public.rfq_require(supplier, 'read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'title', p.title, 'brand', p.brand, 'validUntil', p.valid_until, 'over', p.valid_until < (now() AT TIME ZONE 'Asia/Aqtobe')::date, 'name', p.name, 'type', p.type, 'size', octet_length(p.content), 'addedAt', p.added_at)
    ORDER BY p.added_at, p.id), '[]'::jsonb) FROM public.supplier_papers p WHERE p.company_id = supplier);
END;
$$;
CREATE FUNCTION paper_add(about text, called text, of_brand text, until date, file_name text, file_type text, bytes bytea, mark bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE supplier uuid := public.rfq_supplier_company();
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  PERFORM pg_advisory_xact_lock(hashtextextended('supplier-papers:' || supplier, 0));
  IF about IN ('official', 'maker') AND of_brand IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'brand'; END IF;
  IF (SELECT count(*) FROM public.supplier_papers p WHERE p.company_id = supplier) >= 20 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many files'; END IF;
  INSERT INTO public.supplier_papers (company_id, kind, title, brand, valid_until, name, type, content, digest, added_by)
  VALUES (supplier, about, public.legal_clean_text(called, 'title', 2, 200), of_brand, until, public.legal_clean_text(file_name, 'fileName', 1, 200), file_type, bytes, mark, nullif(current_setting('smpl.user_id', true), '')::uuid) ON CONFLICT (company_id, digest) DO NOTHING;
  RETURN public.paper_list();
END;
$$;
CREATE FUNCTION paper_drop(paper uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE supplier uuid := public.rfq_supplier_company();
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  DELETE FROM public.supplier_papers p WHERE p.id = paper AND p.company_id = supplier;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
END;
$$;
CREATE FUNCTION paper_file(paper uuid) RETURNS TABLE (name text, type text, content bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE supplier uuid := public.rfq_supplier_company();
BEGIN
  PERFORM public.rfq_require(supplier, 'read');
  RETURN QUERY SELECT p.name, p.type, p.content FROM public.supplier_papers p WHERE p.id = paper AND p.company_id = supplier;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Document not found'; END IF;
END;
$$;

-- ---------- Questions with a topic ----------
/* The other side has asked for something by its name, and this company has neither written nor sent a new version since. */
CREATE FUNCTION message_waiting(offer uuid, company uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.rfq_messages m WHERE m.offer_id = offer AND m.topic IS NOT NULL AND m.author_company_id <> company
      AND NOT EXISTS (SELECT 1 FROM public.rfq_messages n WHERE n.offer_id = offer AND n.id > m.id AND n.author_company_id = company)
      AND NOT EXISTS (SELECT 1 FROM public.offers o JOIN public.offer_versions v ON v.offer_id = o.id WHERE o.id = offer AND o.supplier_company_id = company AND v.created_at > m.created_at))
    AND public.message_open(offer)
$$;
DROP FUNCTION message_send(uuid, text);
CREATE OR REPLACE FUNCTION message_send(offer uuid, value text, about text) RETURNS jsonb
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
  IF about IS NOT NULL AND about NOT IN ('technical', 'quantity', 'delivery', 'documents', 'terms', 'new_offer') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'topic'; END IF;
  IF NOT public.message_open(offer) THEN RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'The conversation is closed'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rfq-quota:message:' || company, 0));
  PERFORM public.rfq_check_quota(company, 'messages', (SELECT count(*) FROM public.rfq_messages
    WHERE author_company_id = company AND created_at > statement_timestamp() - interval '24 hours'), 300);
  INSERT INTO public.rfq_messages (offer_id, author_company_id, author_user_id, body, topic)
  VALUES (offer, company, me, public.legal_clean_text(value, 'body', 1, 1000), about) RETURNING * INTO made;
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
  RETURN jsonb_build_object('id', made.id, 'mine', true, 'body', made.body, 'topic', made.topic, 'at', made.created_at);
END;
$$;
CREATE OR REPLACE FUNCTION message_list(offer uuid, after bigint) RETURNS jsonb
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
      'items', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'mine', m.author_company_id = company, 'body', m.body, 'topic', m.topic, 'at', m.created_at) ORDER BY m.id), '[]'::jsonb)
        FROM (SELECT * FROM public.rfq_messages WHERE offer_id = offer AND id > coalesce(after, 0) ORDER BY id DESC LIMIT 200) m))
    FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.id = offer);
END;
$$;
CREATE OR REPLACE FUNCTION rfq_supplier_offers() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT coalesce(jsonb_agg(public.rfq_offer_json(o.offer_row, false)
      || jsonb_build_object('publicNo', p.public_no, 'title', p.title, 'requestStatus', p.status, 'categoryCode', p.category_code, 'asks', public.message_waiting(o.id, supplier), 'done', public.deal_result(p.id, supplier) = 'purchased')
      ORDER BY o.updated_at DESC, o.id), '[]'::jsonb)
  INTO result
  FROM (SELECT x AS offer_row, x.id, x.request_id, x.updated_at FROM public.offers x
        WHERE x.supplier_company_id = supplier ORDER BY x.updated_at DESC, x.id LIMIT 200) AS o
  JOIN public.purchase_requests p ON p.id = o.request_id;
  RETURN result;
END;
$$;

-- ---------- The overview and the figures ----------
/* What the first page of a supplier adds to rfq_home: counts and what waits. NULL for a company that does not supply. */
CREATE FUNCTION supplier_counts() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  my_role text := public.rfq_require(company, 'read');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = company AND c.is_supplier) THEN RETURN NULL; END IF;
  RETURN (WITH mine AS MATERIALIZED (SELECT o.*, p.status AS state, p.public_no, p.title, public.message_agreed(o.id) AS agreed FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.supplier_company_id = company),
    waits AS MATERIALIZED (SELECT m.* FROM mine m WHERE m.status = 'active' AND public.message_waiting(m.id, company))
    SELECT jsonb_build_object('invited', (SELECT count(*) FROM public.request_invitations i JOIN public.purchase_requests p ON p.id = i.request_id WHERE i.supplier_company_id = company AND p.status = 'open' AND public.rfq_supplier_can_see(company, p) AND NOT EXISTS (SELECT 1 FROM mine m WHERE m.request_id = p.id AND m.status = 'active')),
      'drafts', (SELECT count(*) FROM public.offer_drafts d JOIN public.purchase_requests p ON p.id = d.request_id WHERE d.company_id = company AND p.status = 'open'),
      'review', (SELECT count(*) FROM mine m WHERE m.status = 'active' AND m.state = 'expired' AND NOT m.agreed), 'chosen', (SELECT count(*) FROM mine m WHERE m.agreed), 'done', (SELECT count(*) FROM mine m WHERE m.agreed AND public.deal_result(m.request_id, company) = 'purchased'), 'asks', (SELECT count(*) FROM waits),
      'todo', CASE WHEN public.rfq_role_allows(my_role, 'sell') THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'requestId', x.id, 'publicNo', x.public_no, 'title', x.title, 'at', x.at, 'n', NULL)), '[]'::jsonb) FROM (
          SELECT 'clarify' AS kind, w.request_id AS id, w.public_no, w.title, NULL::timestamptz AS at FROM waits w
          UNION ALL SELECT 'draft_due', p.id, p.public_no, p.title, p.offers_due_at FROM public.offer_drafts d JOIN public.purchase_requests p ON p.id = d.request_id WHERE d.company_id = company AND p.status = 'open' AND p.offers_due_at > now()
          ORDER BY 5 NULLS FIRST, 2 LIMIT 20) x) ELSE '[]'::jsonb END));
END;
$$;

/* The supplier's own record. A chosen offer, opened contacts and a purchase confirmed by both sides are three different things and are never added up. */
CREATE FUNCTION supplier_figures(months integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  since timestamptz;
  whys jsonb;
BEGIN
  PERFORM public.rfq_require(supplier, 'read');
  IF months IS NULL OR months NOT IN (3, 6, 12) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'months'; END IF;
  since := (date_trunc('month', now() AT TIME ZONE 'Asia/Aqtobe') - make_interval(months => months - 1)) AT TIME ZONE 'Asia/Aqtobe';
  -- The same words as beside each offer (offer_feedback): neither prices nor names of others.
  SELECT coalesce(jsonb_object_agg(z.state, z.n), '{}'::jsonb) INTO whys FROM (
    SELECT l.value->>'state' AS state, count(*) AS n FROM (SELECT o.request_id FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
        WHERE o.supplier_company_id = supplier AND o.created_at >= since AND p.status = 'closed' ORDER BY o.created_at DESC LIMIT 100) o
      CROSS JOIN LATERAL jsonb_array_elements(coalesce(nullif(public.offer_feedback(o.request_id)->'why', 'null'::jsonb)->'lines', '[]'::jsonb)) l WHERE l.value->>'state' <> 'chosen' GROUP BY 1) z;
  RETURN (WITH sent AS MATERIALIZED (SELECT o.*, p.city_code, p.status AS state, public.message_agreed(o.id) AS agreed, public.deal_result(o.request_id, supplier) AS result,
      EXISTS (SELECT 1 FROM public.request_selections s WHERE s.offer_id = o.id) OR EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.offer_id = o.id AND a.cancelled_at IS NULL) AS chosen
      FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.supplier_company_id = supplier AND o.created_at >= since AND o.status <> 'hidden')
    SELECT jsonb_build_object('sent', (SELECT count(*) FROM sent), 'chosen', (SELECT count(*) FROM sent WHERE chosen), 'opened', (SELECT count(*) FROM sent WHERE agreed AND NOT chosen),
      'done', (SELECT count(*) FROM sent WHERE agreed AND result = 'purchased'), 'fell', (SELECT count(*) FROM sent WHERE agreed AND result = 'not_purchased'), 'unsaid', (SELECT count(*) FROM sent WHERE agreed AND result IN ('waiting', 'differs')),
      'withdrawn', (SELECT count(*) FROM sent WHERE status = 'withdrawn'), 'whyNot', whys,
      'declines', (SELECT coalesce(jsonb_agg(jsonb_build_object('reason', x.reason, 'n', x.n) ORDER BY x.n DESC, x.reason), '[]'::jsonb) FROM (SELECT d.reason, count(*) AS n FROM public.request_declines d WHERE d.supplier_company_id = supplier AND d.declined_at >= since GROUP BY 1) x),
      'regions', (SELECT coalesce(jsonb_agg(jsonb_build_object('code', x.region_code, 'n', x.n, 'agreed', x.agreed) ORDER BY x.n DESC, x.region_code), '[]'::jsonb) FROM (SELECT c.region_code, count(*) AS n, count(*) FILTER (WHERE s.agreed) AS agreed FROM sent s JOIN public.cities c ON c.code = s.city_code GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 20) x),
      'quality', jsonb_build_object('verified', (SELECT c.verification_status = 'approved' FROM public.companies c WHERE c.id = supplier), 'rating', public.rfq_company_rating(supplier),
        'whole', (SELECT count(*) FROM sent s WHERE NOT EXISTS (SELECT 1 FROM public.offer_versions v JOIN public.request_items i ON i.request_id = s.request_id AND i.revision_no = v.request_revision LEFT JOIN public.offer_items x ON x.offer_id = s.id AND x.version_no = v.version_no AND x.line_no = i.line_no
          WHERE v.offer_id = s.id AND v.version_no = s.current_version AND (x.line_no IS NULL OR x.availability = 'unavailable' OR x.offered_qty < i.requested_qty))),
        'asked', (SELECT count(*) FROM public.rfq_messages m JOIN sent s ON s.id = m.offer_id WHERE m.topic IS NOT NULL AND m.author_company_id <> supplier),
        'answerHours', (SELECT round((extract(epoch FROM percentile_cont(0.5) WITHIN GROUP (ORDER BY n.at - m.created_at)) / 3600)::numeric, 1) FROM public.rfq_messages m JOIN sent s ON s.id = m.offer_id
          CROSS JOIN LATERAL (SELECT min(q.created_at) AS at FROM public.rfq_messages q WHERE q.offer_id = m.offer_id AND q.id > m.id AND q.author_company_id = supplier) n WHERE m.topic IS NOT NULL AND m.author_company_id <> supplier AND n.at IS NOT NULL))));
END;
$$;

-- ---------- Reminders ----------
/* A day before the answers close: whoever was invited, has saved the request or has begun an answer. Two days before an own offer ends. Once each. */
CREATE FUNCTION supplier_remind() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE made integer;
BEGIN
  WITH due AS (
    SELECT x.company, 'deadline_near' AS kind, p.id AS request, 'deadline:' || p.id || ':' || p.current_revision || ':' || x.company AS event
    FROM public.purchase_requests p JOIN LATERAL (SELECT i.supplier_company_id AS company FROM public.request_invitations i WHERE i.request_id = p.id UNION SELECT s.company_id FROM public.saved_requests s WHERE s.request_id = p.id UNION SELECT d.company_id FROM public.offer_drafts d WHERE d.request_id = p.id) x ON true
    WHERE p.status = 'open' AND p.offers_due_at > now() AND p.offers_due_at < now() + interval '24 hours' AND public.rfq_supplier_can_see(x.company, p)
      AND NOT EXISTS (SELECT 1 FROM public.offers o WHERE o.request_id = p.id AND o.supplier_company_id = x.company AND o.status = 'active') AND public.decline_reason(p.id, x.company) IS NULL
    UNION ALL
    SELECT o.supplier_company_id, 'offer_ending', p.id, 'offer-ending:' || o.id || ':' || o.current_version FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id
    WHERE o.status = 'active' AND o.valid_until > now() AND o.valid_until < now() + interval '48 hours' AND p.status = 'open' AND public.rfq_supplier_can_see(o.supplier_company_id, p)),
  put AS (INSERT INTO public.rfq_notifications (recipient_id, company_id, kind, request_id, event_key)
    SELECT m.user_id, d.company, d.kind, d.request, d.event || ':' || m.user_id FROM due d JOIN public.service_roles m ON m.company_id = d.company AND m.service = 'rfq'
    JOIN public.service_enrollments e ON e.company_id = m.company_id AND e.service = m.service AND e.status = 'active' WHERE public.rfq_role_allows(m.role, 'sell') AND NOT public.rfq_company_blocked(d.company)
    ON CONFLICT (event_key) DO NOTHING RETURNING 1)
  SELECT count(*) INTO made FROM put;
  RETURN made;
END;
$$;
/* New requests once a day: one letter at nine in the morning, whatever their number. In the cabinet each of them stands at once. */
CREATE FUNCTION matched_once_a_day() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE nine timestamptz := (date_trunc('day', now() AT TIME ZONE 'Asia/Aqtobe') + interval '9 hours') AT TIME ZONE 'Asia/Aqtobe';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.notification_settings s WHERE s.user_id = NEW.recipient_id AND s.matched_daily) THEN RETURN NEW; END IF;
  IF nine <= now() THEN nine := nine + interval '1 day'; END IF;
  IF EXISTS (SELECT 1 FROM public.rfq_notifications n WHERE n.recipient_id = NEW.recipient_id AND n.kind = 'request_matched' AND n.email_state = 'pending' AND n.email_due_at = nine) THEN
    NEW.email_state := 'skipped'; NEW.email_done_at := now(); NEW.email_note := 'daily';
  ELSE NEW.email_due_at := nine; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rfq_notifications_daily BEFORE INSERT ON rfq_notifications FOR EACH ROW WHEN (NEW.kind = 'request_matched') EXECUTE FUNCTION matched_once_a_day();
CREATE OR REPLACE FUNCTION rfq_claim_notification_emails(batch integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  result jsonb;
BEGIN
  IF batch IS NULL OR batch NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'batch';
  END IF;
  UPDATE public.rfq_notifications SET email_state = 'failed', email_done_at = now(), email_note = 'attempts'
  WHERE email_state = 'sending' AND email_due_at <= now() AND email_attempts >= 5;

  WITH due AS (
    SELECT n.id, n.kind, n.request_id, n.recipient_id FROM public.rfq_notifications n
    WHERE n.email_state IN ('pending', 'sending') AND n.email_due_at <= now()
    ORDER BY n.email_due_at
    LIMIT batch
    FOR UPDATE SKIP LOCKED
  ), decided AS (
    SELECT d.*, u.email, coalesce(s.locale, 'ru') AS locale, p.public_no, r.title, r.offers_due_at,
      CASE
        WHEN d.kind IN ('request_matched', 'request_invited', 'request_revised') AND NOT coalesce(s.email_new_requests, true) THEN 'setting'
        WHEN d.kind IN ('deadline_near', 'offer_ending') AND NOT coalesce(s.email_reminders, true) THEN 'setting'
        WHEN d.kind = 'offer_received' AND NOT coalesce(s.email_offers, true) THEN 'setting'
        WHEN d.kind IN ('supplier_selected', 'lines_allocated') AND NOT coalesce(s.email_selection, true) THEN 'setting'
        WHEN d.kind IN ('request_matched', 'request_invited', 'request_revised') AND (p.status <> 'open' OR r.offers_due_at <= now()) THEN 'closed'
      END AS skip
    FROM due d
    JOIN public.users u ON u.id = d.recipient_id
    LEFT JOIN public.notification_settings s ON s.user_id = d.recipient_id
    JOIN public.purchase_requests p ON p.id = d.request_id
    JOIN public.request_revisions r ON r.request_id = p.id AND r.revision_no = p.current_revision
  ), skipped AS (
    UPDATE public.rfq_notifications n SET email_state = 'skipped', email_done_at = now(), email_note = d.skip
    FROM decided d WHERE n.id = d.id AND d.skip IS NOT NULL
  ), leased AS (
    UPDATE public.rfq_notifications n SET email_state = 'sending', email_attempts = n.email_attempts + 1,
      email_due_at = now() + interval '5 minutes'
    FROM decided d WHERE n.id = d.id AND d.skip IS NULL
    RETURNING n.id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'email', d.email, 'locale', d.locale,
      'requestId', d.request_id, 'publicNo', d.public_no, 'title', d.title, 'offersDueAt', d.offers_due_at)), '[]'::jsonb)
    INTO result
  FROM decided d JOIN leased l ON l.id = d.id;
  RETURN result;
END;
$$;

-- ---------- An answer by a link becomes the answer of a company ----------
/* The one who holds the link and the key of the browser, signed in for a checked company. The answer turns into a draft: the person looks it through and sends it. */
CREATE FUNCTION guest_bind(token bytea, secret bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  supplier uuid := public.rfq_supplier_company();
  l public.request_links%ROWTYPE;
  a public.link_answers%ROWTYPE;
  r public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(supplier, 'sell');
  PERFORM 1 FROM public.request_links k WHERE k.token_hash = token FOR UPDATE;
  SELECT * INTO l FROM public.guest_link(token, secret);
  SELECT * INTO a FROM public.link_answers x WHERE x.link_id = l.id FOR UPDATE;
  IF a.id IS NULL OR (a.company_id IS NOT NULL AND a.company_id <> supplier) THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Invitation not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = supplier AND c.verification_status = 'approved') THEN RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'COMPANY_NOT_CHECKED'; END IF;
  SELECT * INTO r FROM public.purchase_requests p WHERE p.id = l.request_id;
  IF r.buyer_company_id = supplier THEN RAISE EXCEPTION USING ERRCODE = 'SM146', MESSAGE = 'This company cannot be invited'; END IF;
  INSERT INTO public.company_suppliers (buyer_company_id, supplier_company_id, request_id, added_by) VALUES (r.buyer_company_id, supplier, r.id, l.created_by) ON CONFLICT DO NOTHING;
  INSERT INTO public.request_invitations (request_id, supplier_company_id, invited_by) VALUES (r.id, supplier, l.created_by) ON CONFLICT DO NOTHING;
  UPDATE public.link_answers SET company_id = supplier, bound_at = coalesce(bound_at, now()) WHERE id = a.id;
  INSERT INTO public.offer_files (request_id, company_id, name, type, content, digest, added_by) SELECT r.id, supplier, f.name, f.type, f.content, f.digest, nullif(current_setting('smpl.user_id', true), '')::uuid FROM public.link_answer_files f WHERE f.answer_id = a.id ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('requestId', r.id, 'revision', r.current_revision, 'answer', public.guest_answer_json(a.id), 'files', (SELECT coalesce(jsonb_agg(f.id), '[]'::jsonb) FROM public.offer_files f WHERE f.request_id = r.id AND f.company_id = supplier));
END;
$$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('request_open_up', 'supplier_facts', 'goods_code', 'goods_words', 'request_why', 'supplier_open_feed', 'offer_goods', 'offer_form_files', 'offer_files_json', 'guest_replaced',
    'offer_history', 'desk_request', 'goods_for', 'desk', 'draft_save', 'draft_drop', 'draft_list', 'offer_file_add', 'offer_file_paper', 'offer_file_drop', 'offer_file', 'goods_json', 'goods_save', 'goods_list', 'goods_drop', 'paper_list', 'paper_add', 'paper_drop', 'paper_file',
    'message_waiting', 'message_send', 'supplier_counts', 'supplier_figures', 'supplier_remind', 'matched_once_a_day', 'guest_bind') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION request_open_up(uuid), supplier_open_feed(text, text, text), offer_history(uuid), desk(uuid), draft_save(uuid, integer, jsonb), draft_drop(uuid), draft_list(), offer_file_add(uuid, text, text, bytea, bytea), offer_file_paper(uuid, uuid),
  offer_file_drop(uuid, uuid), offer_file(uuid, uuid), goods_save(jsonb), goods_list(text, integer), goods_drop(uuid), paper_list(), paper_add(text, text, text, date, text, text, bytea, bytea), paper_drop(uuid), paper_file(uuid), message_send(uuid, text, text),
  supplier_counts(), supplier_figures(integer), supplier_remind(), guest_bind(bytea, bytea) TO smpl_app;
