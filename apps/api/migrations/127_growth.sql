-- TAP-192 (ADR 0027): what the business is judged by. Almost everything is counted from what the product keeps anyway; new are only day
-- counters without a person, an address or a text, six marks of a company, and the founder's journal, where nothing is changed or deleted.

ALTER TABLE platform_moderators ADD COLUMN founder boolean NOT NULL DEFAULT false;
-- The row policy already shows everyone only their own row; changing it stays with the owner of the database.
GRANT SELECT (founder) ON platform_moderators TO smpl_app;

-- Visits and mistakes of the server: a day and a number. Nobody can be found by it.
CREATE TABLE product_counters (
  day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('home', 'signup_started', 'server_error')),
  times integer NOT NULL DEFAULT 1 CHECK (times > 0),
  PRIMARY KEY (day, kind)
);
-- That a company did something on a day. Not who, and not with what.
CREATE TABLE product_marks (
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('compared', 'tried', 'report', 'plan_seen')),
  day date NOT NULL,
  times integer NOT NULL DEFAULT 1 CHECK (times > 0),
  PRIMARY KEY (company_id, kind, day)
);

-- Which requests a supplier has looked at, the first day only: the share of looks that became offers is counted from it. No buyer sees it.
CREATE TABLE request_looks (
  request_id uuid NOT NULL REFERENCES purchase_requests (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  day date NOT NULL,
  PRIMARY KEY (company_id, request_id)
);
CREATE INDEX request_looks_request ON request_looks (request_id);

CREATE TABLE founder_journal (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- NULL: access itself was given or taken by the owner of the database.
  actor uuid,
  kind text NOT NULL CHECK (kind IN ('access', 'join', 'leave', 'stage', 'time', 'price', 'support', 'cost', 'cancel')),
  company_id uuid REFERENCES companies (id) ON DELETE SET NULL,
  body jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(body) = 'object' AND octet_length(body::text) <= 4000),
  cancels bigint UNIQUE REFERENCES founder_journal (id),
  CHECK ((kind = 'cancel') = (cancels IS NOT NULL)),
  CHECK ((kind = 'access') = (actor IS NULL))
);
CREATE INDEX founder_journal_company ON founder_journal (company_id, id DESC);

DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['product_counters', 'product_marks', 'request_looks', 'founder_journal'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;

/* A line of the journal stays as it was written. Only the link to a deleted company may go. */
CREATE FUNCTION founder_journal_keep() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.company_id IS NULL AND to_jsonb(NEW) - 'company_id' = to_jsonb(OLD) - 'company_id' THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'The founder journal is append-only';
END;
$$;
CREATE TRIGGER founder_journal_keep BEFORE UPDATE OR DELETE ON founder_journal FOR EACH ROW EXECUTE FUNCTION founder_journal_keep();

CREATE FUNCTION founder_access_note() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  INSERT INTO public.founder_journal (kind, body) VALUES ('access', jsonb_build_object('user', NEW.user_id, 'founder', NEW.founder, 'by', session_user));
  RETURN NULL;
END;
$$;
CREATE TRIGGER founder_access_given AFTER INSERT ON platform_moderators FOR EACH ROW WHEN (NEW.founder) EXECUTE FUNCTION founder_access_note();
CREATE TRIGGER founder_access_changed AFTER UPDATE OF founder ON platform_moderators FOR EACH ROW WHEN (NEW.founder IS DISTINCT FROM OLD.founder) EXECUTE FUNCTION founder_access_note();

CREATE FUNCTION growth_day(moment timestamptz) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT (moment AT TIME ZONE 'Asia/Aqtobe')::date $$;

CREATE FUNCTION product_count(what text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  INSERT INTO public.product_counters AS c (day, kind) VALUES (public.growth_day(now()), what)
  ON CONFLICT (day, kind) DO UPDATE SET times = least(c.times, 2000000000) + 1;
$$;

/* The company is the one the request works in; the right to read it is checked again. */
CREATE FUNCTION product_mark(what text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  INSERT INTO public.product_marks AS m (company_id, kind, day) VALUES (company, what, public.growth_day(now()))
  ON CONFLICT (company_id, kind, day) DO UPDATE SET times = least(m.times, 2000000000) + 1;
END;
$$;

/* A supplier looks at a request it is allowed to see; anything else leaves no trace. */
CREATE FUNCTION product_look(request uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  INSERT INTO public.request_looks (request_id, company_id, day)
  SELECT r.id, company, public.growth_day(now()) FROM public.purchase_requests r WHERE r.id = product_look.request AND r.status = 'open' AND public.rfq_supplier_can_see(company, r)
  ON CONFLICT DO NOTHING;
END;
$$;

/* A moderator with a second factor whom the owner of the database has named a founder. */
CREATE FUNCTION rfq_require_founder() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE person uuid := public.rfq_require_moderator();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_moderators WHERE user_id = person AND founder) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM144', MESSAGE = 'Founder access required';
  END IF;
  RETURN person;
END;
$$;

/* Lines that were not taken back. */
CREATE FUNCTION founder_lines() RETURNS SETOF founder_journal
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$ SELECT j.* FROM public.founder_journal j WHERE j.kind <> 'cancel' AND NOT EXISTS (SELECT 1 FROM public.founder_journal x WHERE x.cancels = j.id) $$;

CREATE FUNCTION founder_write(entry jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  person uuid := public.rfq_require_founder();
  what text := entry->>'kind';
  company uuid;
  note text := nullif(btrim(entry->>'note'), '');
  kept jsonb;
  made bigint;
  wrong text;
BEGIN
  IF what IS NULL OR what NOT IN ('join', 'leave', 'stage', 'time', 'price', 'support', 'cost') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'kind'; END IF;
  IF entry->>'companyId' IS NOT NULL THEN
    IF entry->>'companyId' !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'companyId'; END IF;
    company := (entry->>'companyId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = company) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'companyId'; END IF;
  END IF;
  IF company IS NULL AND what NOT IN ('cost', 'support') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'companyId'; END IF;
  -- No names and no contacts: those stay in the founder's own encrypted journal.
  IF note IS NOT NULL AND (char_length(note) > 300 OR public.pilot_text_has_contacts(note)) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'note'; END IF;
  wrong := CASE what
    WHEN 'stage' THEN CASE WHEN coalesce(entry->>'stage', '') NOT IN ('invited', 'started', 'result', 'repeat', 'paying', 'stopped') THEN 'stage'
      WHEN entry->>'stage' = 'stopped' AND coalesce(entry->>'reason', '') NOT IN ('no_need', 'no_offers', 'price', 'hard', 'time', 'other') THEN 'reason' END
    WHEN 'time' THEN CASE WHEN coalesce(entry->>'before', '') !~ '^[1-9][0-9]{0,4}$' THEN 'before' WHEN coalesce(entry->>'after', '') !~ '^[1-9][0-9]{0,4}$' THEN 'after' END
    WHEN 'price' THEN CASE WHEN coalesce(entry->>'plan', '') NOT IN ('buyer_pro', 'buyer_business', 'enterprise', 'supplier_pro', 'supplier_business') THEN 'plan'
      WHEN coalesce(entry->>'amountMinor', '') !~ '^[1-9][0-9]{0,12}$' THEN 'amountMinor' WHEN coalesce(entry->>'answer', '') NOT IN ('refused', 'thinks', 'agreed', 'paid') THEN 'answer' END
    WHEN 'support' THEN CASE WHEN coalesce(entry->>'topic', '') NOT IN ('access', 'request', 'offer', 'intelligence', 'plan', 'mistake', 'other') THEN 'topic' END
    WHEN 'cost' THEN CASE WHEN coalesce(entry->>'cost', '') NOT IN ('infrastructure', 'ai', 'marketing', 'support', 'development', 'other') THEN 'cost'
      WHEN coalesce(entry->>'amountMinor', '') !~ '^[1-9][0-9]{0,12}$' THEN 'amountMinor' END
  END;
  IF wrong IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = wrong; END IF;
  kept := jsonb_strip_nulls(CASE what
    WHEN 'stage' THEN jsonb_build_object('stage', entry->>'stage', 'reason', CASE WHEN entry->>'stage' = 'stopped' THEN entry->>'reason' END)
    WHEN 'time' THEN jsonb_build_object('before', (entry->>'before')::integer, 'after', (entry->>'after')::integer)
    WHEN 'price' THEN jsonb_build_object('plan', entry->>'plan', 'amountMinor', entry->>'amountMinor', 'answer', entry->>'answer')
    WHEN 'support' THEN jsonb_build_object('topic', entry->>'topic')
    WHEN 'cost' THEN jsonb_build_object('cost', entry->>'cost', 'amountMinor', entry->>'amountMinor')
    ELSE '{}'::jsonb END || jsonb_build_object('note', note));
  IF what = 'join' THEN
    INSERT INTO public.pilot_companies (company_id) VALUES (company) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already done'; END IF;
  ELSIF what = 'leave' THEN
    DELETE FROM public.pilot_companies WHERE company_id = company;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already done'; END IF;
  END IF;
  INSERT INTO public.founder_journal (actor, kind, company_id, body) VALUES (person, what, company, kept) RETURNING id INTO made;
  RETURN made;
END;
$$;

/* A mistake is taken back by one more line; joining and leaving have each other for that. */
CREATE FUNCTION founder_cancel(line bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  person uuid := public.rfq_require_founder();
  made bigint;
BEGIN
  INSERT INTO public.founder_journal (actor, kind, company_id, cancels)
    SELECT person, 'cancel', j.company_id, j.id FROM public.founder_lines() j WHERE j.id = line AND j.kind NOT IN ('access', 'join', 'leave') RETURNING id INTO made;
  IF made IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Already done'; END IF;
  RETURN made;
END;
$$;

CREATE FUNCTION founder_journal_read() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.rfq_require_founder();
  RETURN (SELECT coalesce(jsonb_agg(x.line ORDER BY x.id DESC), '[]') FROM (
    SELECT j.id, jsonb_build_object('id', j.id, 'at', j.created_at, 'kind', j.kind, 'company', coalesce(c.commercial_name, c.legal_name), 'body', j.body - 'user' - 'by', 'cancels', j.cancels,
      'cancelled', EXISTS (SELECT 1 FROM public.founder_journal y WHERE y.cancels = j.id)) AS line
    FROM public.founder_journal j LEFT JOIN public.companies c ON c.id = j.company_id ORDER BY j.id DESC LIMIT 100) AS x);
END;
$$;

/* Every purchase of a buyer once, whether it began as a request, a research or a list, and the day it gave something useful:
   two comparable offers, a decision, or a finished version of a research. */
CREATE FUNCTION growth_tasks() RETURNS TABLE (company_id uuid, kind text, id uuid, started_at timestamptz, useful_at timestamptz)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  WITH whole AS (
    SELECT o.request_id, v.created_at, row_number() OVER (PARTITION BY o.request_id ORDER BY v.created_at) AS n
    FROM public.offers o JOIN public.offer_versions v ON v.offer_id = o.id AND v.version_no = o.current_version
    JOIN public.purchase_requests r ON r.id = o.request_id AND r.current_revision = v.request_revision
    WHERE o.status = 'active' AND NOT EXISTS (SELECT 1 FROM public.request_items i
      LEFT JOIN public.offer_items x ON x.offer_id = o.id AND x.version_no = v.version_no AND x.line_no = i.line_no
      WHERE i.request_id = r.id AND i.revision_no = r.current_revision AND x.unit_price_minor IS NULL)
  ), prepared AS (
    SELECT x.company_id, 'research'::text AS kind, x.id, x.created_at, (SELECT min(v.created_at) FROM public.research_versions v WHERE v.research_id = x.id) AS done_at
    FROM public.researches x WHERE x.group_id IS NULL
    UNION ALL
    SELECT g.company_id, 'group', g.id, g.created_at, (SELECT min(v.created_at) FROM public.research_group_versions v WHERE v.group_id = g.id) FROM public.research_groups g
  )
  -- A request made out of a research is the same purchase: it began with the research. A second request out of it is another purchase.
  SELECT r.buyer_company_id, 'request', r.id, least(r.created_at, p.created_at),
    least((SELECT w.created_at FROM whole w WHERE w.request_id = r.id AND w.n = 2), (SELECT min(d.created_at) FROM public.purchase_decisions d WHERE d.request_id = r.id), p.done_at)
  FROM public.purchase_requests r
  LEFT JOIN LATERAL (SELECT l.research_id, l.group_id FROM public.purchase_links l WHERE l.request_id = r.id AND NOT EXISTS (
    SELECT 1 FROM public.purchase_links b WHERE (b.research_id = l.research_id OR b.group_id = l.group_id) AND (b.created_at, b.request_id) < (l.created_at, l.request_id))) AS f ON true
  LEFT JOIN prepared p ON p.id = coalesce(f.research_id, f.group_id)
  WHERE r.published_at IS NOT NULL
  UNION ALL
  SELECT p.company_id, p.kind, p.id, p.created_at, p.done_at FROM prepared p
  WHERE NOT EXISTS (SELECT 1 FROM public.purchase_links l JOIN public.purchase_requests r ON r.id = l.request_id AND r.published_at IS NOT NULL WHERE l.research_id = p.id OR l.group_id = p.id)
$$;

/* days: the period of flows (30, 90, 365). everyone: all companies of the base and not only the pilot; on a test stand they are invented. */
CREATE FUNCTION growth_report(days integer, everyone boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  since timestamptz;
  first_day date;
BEGIN
  PERFORM public.rfq_require_founder();
  IF days IS NULL OR days NOT IN (30, 90, 365) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'days'; END IF;
  since := now() - make_interval(days => growth_report.days);
  first_day := public.growth_day(since);
  RETURN (
    WITH chosen AS MATERIALIZED (
      SELECT c.id, c.is_buyer, c.is_supplier, c.created_at, coalesce(p.joined_at, c.created_at) AS from_at
      FROM public.companies c LEFT JOIN public.pilot_companies p ON p.company_id = c.id WHERE growth_report.everyone OR p.company_id IS NOT NULL
    ), task AS MATERIALIZED (
      SELECT t.* FROM public.growth_tasks() t JOIN chosen c ON c.id = t.company_id WHERE t.started_at >= c.from_at
    ), first_task AS (SELECT company_id, min(started_at) AS at FROM task GROUP BY company_id),
    request AS MATERIALIZED (
      SELECT r.id, r.buyer_company_id AS company_id, r.published_at, (r.status IN ('closed', 'cancelled', 'expired') OR r.offers_due_at < now()) AS over,
        (SELECT count(*) FROM public.offers o WHERE o.request_id = r.id AND o.status = 'active') + (SELECT count(*) FROM public.link_answers a WHERE a.request_id = r.id AND a.withdrawn_at IS NULL) AS offers,
        (SELECT count(*) FROM public.offers o JOIN public.offer_versions v ON v.offer_id = o.id AND v.version_no = o.current_version WHERE o.request_id = r.id AND o.status = 'active' AND v.request_revision = r.current_revision
          AND NOT EXISTS (SELECT 1 FROM public.request_items i LEFT JOIN public.offer_items x ON x.offer_id = o.id AND x.version_no = v.version_no AND x.line_no = i.line_no
            WHERE i.request_id = r.id AND i.revision_no = r.current_revision AND x.unit_price_minor IS NULL)) AS comparable,
        (SELECT min(o.created_at) FROM public.offers o WHERE o.request_id = r.id AND o.status <> 'hidden') AS first_at
      FROM public.purchase_requests r JOIN chosen c ON c.id = r.buyer_company_id WHERE r.published_at IS NOT NULL AND r.created_at >= c.from_at
    ), answer AS MATERIALIZED (
      SELECT o.supplier_company_id AS company_id, o.request_id, o.created_at FROM public.offers o JOIN chosen c ON c.id = o.supplier_company_id WHERE o.created_at >= c.from_at
    ), opened AS (
      SELECT x.company_id, x.request_id FROM public.request_looks x JOIN chosen c ON c.id = x.company_id WHERE x.day >= greatest(first_day, public.growth_day(c.from_at))
    ), mark AS (SELECT m.* FROM public.product_marks m JOIN chosen c ON c.id = m.company_id WHERE m.day >= first_day),
    line AS MATERIALIZED (SELECT j.*, j.body->>'answer' AS said FROM public.founder_lines() j WHERE j.kind IN ('stage', 'time', 'price', 'support', 'cost') AND (j.company_id IS NULL OR j.company_id IN (SELECT id FROM chosen))),
    paid AS (SELECT y.* FROM public.plan_payments y JOIN chosen c ON c.id = y.company_id),
    now_paid AS (SELECT DISTINCT ON (company_id) company_id, CASE period WHEN 'year' THEN amount_minor / 12.0 ELSE amount_minor END AS month_minor FROM paid WHERE starts_at <= now() AND ends_at > now() ORDER BY company_id, ends_at DESC),
    spent AS (SELECT body->>'cost' AS what, sum((body->>'amountMinor')::numeric) AS minor FROM line WHERE kind = 'cost' AND created_at >= since GROUP BY 1),
    kept AS (SELECT n, (SELECT count(*) FROM first_task f WHERE f.at <= now() - make_interval(days => n)) AS total,
        (SELECT count(*) FROM first_task f WHERE f.at <= now() - make_interval(days => n)
          AND EXISTS (SELECT 1 FROM task t WHERE t.company_id = f.company_id AND t.started_at > f.at + interval '1 day' AND t.started_at <= f.at + make_interval(days => n))) AS back
      FROM unnest(ARRAY[30, 60, 90]) AS n)
    SELECT jsonb_build_object(
      'generatedAt', statement_timestamp(), 'days', growth_report.days, 'everyone', growth_report.everyone,
      'northStar', jsonb_build_object('period', (SELECT count(*) FROM task WHERE useful_at >= since), 'total', (SELECT count(*) FROM task WHERE useful_at IS NOT NULL), 'tasks', (SELECT count(*) FROM task)),
      -- Visits belong to nobody, so they are the same for both choices.
      'visits', (SELECT jsonb_build_object('home', coalesce(sum(times) FILTER (WHERE kind = 'home'), 0), 'signupStarted', coalesce(sum(times) FILTER (WHERE kind = 'signup_started'), 0)) FROM public.product_counters WHERE day >= first_day)
        || jsonb_build_object('signedUp', (SELECT count(*) FROM public.users WHERE created_at >= since AND deleted_at IS NULL)),
      'buyers', (SELECT jsonb_build_object('companies', count(*), 'new', count(*) FILTER (WHERE from_at >= since)) FROM chosen WHERE is_buyer) || jsonb_build_object(
        'activated', (SELECT count(*) FROM first_task), 'published', (SELECT count(DISTINCT company_id) FROM request), 'gotOffer', (SELECT count(DISTINCT company_id) FROM request WHERE offers > 0),
        'compared', (SELECT count(DISTINCT company_id) FROM mark WHERE kind = 'compared'), 'tried', (SELECT count(DISTINCT company_id) FROM mark WHERE kind = 'tried'),
        'decided', (SELECT count(DISTINCT d.company_id) FROM public.purchase_decisions d JOIN chosen c ON c.id = d.company_id WHERE d.created_at >= c.from_at),
        'reported', (SELECT count(DISTINCT company_id) FROM mark WHERE kind = 'report'),
        'repeated', (SELECT count(*) FROM first_task f WHERE EXISTS (SELECT 1 FROM task t WHERE t.company_id = f.company_id AND t.started_at > f.at + interval '1 day')),
        'toFirstTask', public.pilot_median((SELECT array_agg(extract(epoch FROM f.at - c.from_at) / 3600) FROM first_task f JOIN chosen c ON c.id = f.company_id)),
        'kept', (SELECT jsonb_agg(jsonb_build_object('days', n, 'back', back, 'of', total) ORDER BY n) FROM kept)),
      'requests', (SELECT jsonb_build_object('published', count(*) FILTER (WHERE published_at >= since), 'total', count(*), 'offers', coalesce(sum(offers), 0), 'over', count(*) FILTER (WHERE over),
        'overWithOffer', count(*) FILTER (WHERE over AND offers > 0), 'overComparable', count(*) FILTER (WHERE over AND comparable >= 2),
        'toFirstOffer', public.pilot_median(array_agg(extract(epoch FROM first_at - published_at) / 3600) FILTER (WHERE first_at IS NOT NULL))) FROM request),
      'suppliers', (SELECT jsonb_build_object('companies', count(*), 'new', count(*) FILTER (WHERE from_at >= since)) FROM chosen WHERE is_supplier) || jsonb_build_object(
        'active', (SELECT count(DISTINCT company_id) FROM answer WHERE created_at >= since), 'opened', (SELECT count(*) FROM opened),
        'openedAnswered', (SELECT count(*) FROM opened x WHERE EXISTS (SELECT 1 FROM answer a WHERE a.company_id = x.company_id AND a.request_id = x.request_id)),
        'answered', (SELECT count(DISTINCT company_id) FROM answer), 'repeated', (SELECT count(*) FROM (SELECT company_id FROM answer GROUP BY company_id HAVING count(*) >= 2) AS z),
        'invited', (SELECT count(*) FROM public.request_invitations i JOIN request r ON r.id = i.request_id WHERE i.invited_at >= since) + (SELECT count(*) FROM public.request_links l JOIN request r ON r.id = l.request_id WHERE l.created_at >= since)),
      'intelligence', jsonb_build_object(
        'searches', (SELECT count(*) FROM public.purchase_searches s JOIN chosen c ON c.id = s.company_id WHERE s.searched_at >= greatest(since, c.from_at)),
        'researches', (SELECT count(*) FROM public.researches r JOIN chosen c ON c.id = r.company_id WHERE r.created_at >= greatest(since, c.from_at)),
        'finished', (SELECT count(DISTINCT v.research_id) FROM public.research_versions v JOIN public.researches r ON r.id = v.research_id JOIN chosen c ON c.id = r.company_id WHERE v.created_at >= greatest(since, c.from_at)),
        'comparisons', (SELECT coalesce(sum(times), 0) FROM mark WHERE kind = 'compared'), 'trials', (SELECT coalesce(sum(times), 0) FROM mark WHERE kind = 'tried'),
        'reports', (SELECT coalesce(sum(times), 0) FROM mark WHERE kind = 'report') + (SELECT count(*) FROM public.research_journal j JOIN chosen c ON c.id = j.company_id WHERE j.action = 'exported' AND j.created_at >= greatest(since, c.from_at)),
        'companies', (SELECT count(DISTINCT company_id) FROM task WHERE kind <> 'request'), 'repeated', (SELECT count(*) FROM (SELECT company_id FROM task WHERE kind <> 'request' GROUP BY company_id HAVING count(*) >= 2) AS z),
        -- Useful without any supplier on the site.
        'usefulAlone', (SELECT count(*) FROM task WHERE kind <> 'request' AND useful_at IS NOT NULL),
        'savedTime', (SELECT jsonb_build_object('n', count(*), 'before', CASE WHEN count(*) >= 5 THEN round((percentile_cont(0.5) WITHIN GROUP (ORDER BY (body->>'before')::integer))::numeric) END,
          'after', CASE WHEN count(*) >= 5 THEN round((percentile_cont(0.5) WITHIN GROUP (ORDER BY (body->>'after')::integer))::numeric) END) FROM line WHERE kind = 'time')),
      'money', jsonb_build_object(
        'payers', (SELECT count(*) FROM now_paid), 'mrrMinor', (SELECT coalesce(round(sum(month_minor)), 0)::text FROM now_paid), 'arrMinor', (SELECT coalesce(round(sum(month_minor) * 12), 0)::text FROM now_paid),
        'arpuMinor', (SELECT round(avg(month_minor))::text FROM now_paid), 'everPaid', (SELECT count(*) FROM (SELECT company_id FROM paid UNION SELECT company_id FROM line WHERE kind = 'price' AND said = 'paid') AS z),
        'planSeen', (SELECT count(DISTINCT company_id) FROM mark WHERE kind = 'plan_seen'), 'planChosen', (SELECT count(*) FROM public.company_plans p JOIN chosen c ON c.id = p.company_id),
        'newPayers', (SELECT count(*) FROM (SELECT company_id FROM paid GROUP BY company_id HAVING min(recorded_at) >= since) AS z),
        -- Paid thirty days ago and pays no more.
        'lost', jsonb_build_object('n', (SELECT count(DISTINCT company_id) FROM paid x WHERE x.starts_at <= now() - interval '30 days' AND x.ends_at > now() - interval '30 days' AND x.company_id NOT IN (SELECT company_id FROM now_paid)),
          'of', (SELECT count(DISTINCT company_id) FROM paid WHERE starts_at <= now() - interval '30 days' AND ends_at > now() - interval '30 days')),
        'since', (SELECT min(recorded_at) FROM paid),
        'costs', (SELECT coalesce(jsonb_object_agg(what, minor::text), '{}') FROM spent),
        'aiCalls', (SELECT coalesce(sum(u.used), 0) FROM public.intelligence_usage u JOIN chosen c ON c.id = u.company_id WHERE u.what = 'ai'),
        'prices', (SELECT coalesce(jsonb_agg(z.x ORDER BY z.plan, z.amount), '[]') FROM (SELECT body->>'plan' AS plan, (body->>'amountMinor')::numeric AS amount, jsonb_build_object('plan', body->>'plan', 'amountMinor', body->>'amountMinor', 'asked', count(DISTINCT company_id),
          'agreed', count(DISTINCT company_id) FILTER (WHERE said = 'agreed'), 'paid', count(DISTINCT company_id) FILTER (WHERE said = 'paid')) AS x FROM line WHERE kind = 'price' GROUP BY 1, 2, body->>'amountMinor') AS z)),
      'support', jsonb_build_object('asked', (SELECT count(*) FROM line WHERE kind = 'support' AND created_at >= since), 'complaints', (SELECT count(*) FROM public.abuse_reports WHERE status = 'open'),
        'appeals', (SELECT count(*) FROM public.block_appeals WHERE status = 'open'), 'privacy', (SELECT count(*) FROM public.privacy_requests WHERE status = 'open'),
        'errors', (SELECT coalesce(sum(times), 0) FROM public.product_counters WHERE kind = 'server_error' AND day >= first_day)),
      'clients', (SELECT coalesce(jsonb_agg(z.x ORDER BY z.joined_at DESC), '[]') FROM (SELECT p.joined_at, jsonb_build_object('id', c.id, 'name', coalesce(c.commercial_name, c.legal_name), 'buyer', c.is_buyer, 'supplier', c.is_supplier, 'joinedAt', p.joined_at,
          'stage', s.body->>'stage', 'reason', s.body->>'reason', 'tasks', (SELECT count(*) FROM task t WHERE t.company_id = c.id), 'useful', (SELECT count(*) FROM task t WHERE t.company_id = c.id AND t.useful_at IS NOT NULL),
          'answers', (SELECT count(*) FROM answer a WHERE a.company_id = c.id), 'lastAt', greatest((SELECT max(t.started_at) FROM task t WHERE t.company_id = c.id), (SELECT max(a.created_at) FROM answer a WHERE a.company_id = c.id))) AS x
        FROM public.pilot_companies p JOIN public.companies c ON c.id = p.company_id
        LEFT JOIN LATERAL (SELECT l.body FROM line l WHERE l.kind = 'stage' AND l.company_id = c.id ORDER BY l.id DESC LIMIT 1) AS s ON true ORDER BY p.joined_at DESC LIMIT 200) AS z)
    ));
END;
$$;

/* Companies the founder may take into the pilot: found by a part of the name. */
CREATE FUNCTION founder_companies(part text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.rfq_require_founder();
  IF part IS NULL OR char_length(btrim(part)) NOT BETWEEN 2 AND 100 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'q'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'buyer', z.is_buyer, 'supplier', z.is_supplier) ORDER BY z.name), '[]') FROM (
    SELECT c.id, coalesce(c.commercial_name, c.legal_name) AS name, c.is_buyer, c.is_supplier FROM public.companies c
    WHERE strpos(lower(c.legal_name || ' ' || coalesce(c.commercial_name, '')), lower(btrim(part))) > 0 AND NOT EXISTS (SELECT 1 FROM public.pilot_companies p WHERE p.company_id = c.id)
    ORDER BY 2 LIMIT 20) AS z);
END;
$$;

REVOKE ALL ON FUNCTION founder_journal_keep(), founder_access_note(), growth_day(timestamptz), product_count(text), product_mark(text), product_look(uuid), rfq_require_founder(), founder_lines(), founder_write(jsonb), founder_cancel(bigint),
  founder_journal_read(), growth_tasks(), growth_report(integer, boolean), founder_companies(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION product_count(text), product_mark(text), product_look(uuid), founder_write(jsonb), founder_cancel(bigint), founder_journal_read(), growth_report(integer, boolean), founder_companies(text) TO smpl_app;
