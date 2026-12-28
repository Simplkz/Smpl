-- TAP-153 (ADR 0016): the card of an own supplier. Every fact says who stated it: Klick, the supplier or the buyer's own company.
-- Klick asks no register. A buyer may write down a check it made itself, with the date and the address; the words are the buyer's, not a verdict.
ALTER TABLE company_suppliers
  -- Those who agreed before were told that only the name is shown: for them it stays so.
  ADD COLUMN profile_shared boolean NOT NULL DEFAULT false,
  ADD COLUMN cooperation text NOT NULL DEFAULT 'new' CHECK (cooperation IN ('new', 'active', 'paused')),
  ADD COLUMN kind text CHECK (kind IN ('maker', 'dealer', 'reseller')),
  ADD COLUMN note text CHECK (char_length(note) BETWEEN 1 AND 500),
  ADD COLUMN marked_at timestamptz;
ALTER TABLE company_suppliers ALTER COLUMN profile_shared SET DEFAULT true;

CREATE TABLE supplier_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES company_suppliers (id) ON DELETE CASCADE,
  register text NOT NULL CHECK (char_length(register) BETWEEN 3 AND 150),
  url text CHECK (char_length(url) <= 500),
  result text NOT NULL CHECK (result IN ('found', 'not_found', 'unavailable')),
  checked_on date NOT NULL,
  said_by uuid NOT NULL,
  said_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX supplier_checks_connection ON supplier_checks (connection_id, checked_on DESC);
ALTER TABLE supplier_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_checks FORCE ROW LEVEL SECURITY;
CREATE POLICY supplier_checks_owner ON supplier_checks TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON supplier_checks FROM PUBLIC;

/* An own supplier of the buyer's company; somebody else's is an unknown one. */
CREATE FUNCTION supplier_own(connection uuid, needed text) RETURNS company_suppliers
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.invites_buyer(needed);
  s public.company_suppliers%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.company_suppliers WHERE id = connection AND buyer_company_id = company;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found'; END IF;
  RETURN s;
END;
$$;

/* What was between these two companies only: requests of this buyer the supplier was invited to, answered or declined. */
CREATE FUNCTION supplier_history(buyer uuid, supplier uuid) RETURNS TABLE (request_id uuid, public_no text, title text, state text, reason text, at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, p.public_no, p.title,
    CASE WHEN s.offer_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.request_allocations a WHERE a.request_id = p.id AND a.supplier_company_id = supplier AND a.cancelled_at IS NULL) THEN 'chosen'
      WHEN o.status = 'active' THEN 'answered' WHEN o.id IS NOT NULL THEN 'withdrawn' WHEN d.reason IS NOT NULL THEN 'declined'
      WHEN i.viewed_at IS NOT NULL THEN 'seen' ELSE 'invited' END,
    CASE WHEN o.id IS NULL THEN d.reason END, coalesce(o.created_at, i.invited_at, p.published_at)
  FROM public.purchase_requests p
  LEFT JOIN public.request_invitations i ON i.request_id = p.id AND i.supplier_company_id = supplier
  LEFT JOIN LATERAL (SELECT x.id, x.status, x.created_at FROM public.offers x WHERE x.request_id = p.id AND x.supplier_company_id = supplier ORDER BY x.status = 'active' DESC, x.created_at DESC LIMIT 1) o ON true
  LEFT JOIN LATERAL (SELECT x.offer_id FROM public.request_selections x WHERE x.request_id = p.id AND x.supplier_company_id = supplier LIMIT 1) s ON true
  LEFT JOIN LATERAL (SELECT public.decline_reason(p.id, supplier) AS reason) d ON true
  WHERE p.buyer_company_id = buyer AND (i.request_id IS NOT NULL OR o.id IS NOT NULL OR d.reason IS NOT NULL);
$$;

/* The business number is not here: for a sole trader it is a personal one. Contacts open by the choice of an offer, as before. */
CREATE FUNCTION supplier_card(connection uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE s public.company_suppliers%ROWTYPE := public.supplier_own(connection, 'read');
BEGIN
  RETURN (SELECT jsonb_build_object('id', s.id, 'name', c.legal_name, 'addedAt', s.added_at,
      'klick', jsonb_build_object('since', c.created_at, 'verified', c.verification_status = 'approved', 'verifiedAt', CASE WHEN c.verification_status = 'approved' THEN c.decided_at END),
      'profile', CASE WHEN s.profile_shared THEN (SELECT jsonb_build_object('cityCode', c.city_code, 'serviceArea', f.service_area, 'delivery', f.delivery, 'description', nullif(btrim(f.description), ''), 'updatedAt', f.updated_at,
          'categories', (SELECT coalesce(jsonb_agg(g.category_code ORDER BY g.category_code), '[]'::jsonb) FROM public.supplier_categories g WHERE g.company_id = c.id))
        FROM public.supplier_profiles f WHERE f.company_id = c.id) END,
      'profileShared', s.profile_shared,
      'own', jsonb_build_object('cooperation', s.cooperation, 'kind', s.kind, 'note', s.note, 'at', s.marked_at),
      'checks', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'register', k.register, 'url', k.url, 'result', k.result, 'checkedOn', k.checked_on) ORDER BY k.checked_on DESC, k.said_at DESC), '[]'::jsonb)
        FROM public.supplier_checks k WHERE k.connection_id = s.id),
      'counts', (SELECT jsonb_build_object('requests', count(*), 'answered', count(*) FILTER (WHERE h.state IN ('answered', 'chosen')), 'chosen', count(*) FILTER (WHERE h.state = 'chosen'),
          'declined', count(*) FILTER (WHERE h.state = 'declined')) FROM public.supplier_history(s.buyer_company_id, s.supplier_company_id) h),
      'history', (SELECT coalesce(jsonb_agg(jsonb_build_object('requestId', h.request_id, 'publicNo', h.public_no, 'title', h.title, 'state', h.state, 'reason', h.reason, 'at', h.at) ORDER BY h.at DESC, h.public_no DESC), '[]'::jsonb)
        FROM (SELECT * FROM public.supplier_history(s.buyer_company_id, s.supplier_company_id) x ORDER BY x.at DESC, x.public_no DESC LIMIT 20) h))
    FROM public.companies c WHERE c.id = s.supplier_company_id);
END;
$$;

/* The company's own mark. The supplier never sees it, and it changes neither the comparison nor who may answer. */
CREATE FUNCTION supplier_mark(connection uuid, new_cooperation text, new_kind text, new_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE s public.company_suppliers%ROWTYPE := public.supplier_own(connection, 'buy');
BEGIN
  IF new_cooperation IS NULL OR new_cooperation NOT IN ('new', 'active', 'paused') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'cooperation'; END IF;
  IF new_kind IS NOT NULL AND new_kind NOT IN ('maker', 'dealer', 'reseller') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'supplierKind'; END IF;
  UPDATE public.company_suppliers SET cooperation = new_cooperation, kind = new_kind, marked_at = now(),
    note = CASE WHEN nullif(btrim(new_note), '') IS NOT NULL THEN public.legal_clean_text(new_note, 'supplierNote', 1, 500) END
  WHERE id = s.id;
END;
$$;

CREATE FUNCTION supplier_check_add(connection uuid, new_register text, new_url text, new_result text, new_date date) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  s public.company_suppliers%ROWTYPE := public.supplier_own(connection, 'buy');
  address text := nullif(btrim(new_url), '');
  made uuid;
BEGIN
  IF new_result IS NULL OR new_result NOT IN ('found', 'not_found', 'unavailable') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'result'; END IF;
  IF new_date IS NULL OR new_date > (now() AT TIME ZONE 'Asia/Almaty')::date OR new_date < date '2000-01-01' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'checkedOn'; END IF;
  IF address IS NOT NULL AND (char_length(address) > 500 OR address !~ '^https?://[^\s@"<>]+$') THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'registerUrl'; END IF;
  -- An address of a search often carries the number that was looked for, and it may be a personal one.
  IF address ~ '\d{12}' THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'registerUrl', DETAIL = 'number'; END IF;
  PERFORM 1 FROM public.company_suppliers WHERE id = s.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found'; END IF;
  IF (SELECT count(*) FROM public.supplier_checks k WHERE k.connection_id = s.id) >= 50 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many checks'; END IF;
  INSERT INTO public.supplier_checks (connection_id, register, url, result, checked_on, said_by)
  VALUES (s.id, public.legal_clean_text(new_register, 'register', 3, 150), address, new_result, new_date, nullif(current_setting('smpl.user_id', true), '')::uuid) RETURNING id INTO made;
  RETURN made;
END;
$$;

CREATE FUNCTION supplier_check_remove(connection uuid, entry uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE s public.company_suppliers%ROWTYPE := public.supplier_own(connection, 'buy');
BEGIN
  DELETE FROM public.supplier_checks WHERE id = entry AND connection_id = s.id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Company not found'; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION supplier_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := public.invites_buyer('read');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', c.legal_name, 'addedAt', s.added_at, 'cooperation', s.cooperation, 'kind', s.kind,
      'verified', c.verification_status = 'approved', 'checkedOn', (SELECT max(k.checked_on) FROM public.supplier_checks k WHERE k.connection_id = s.id),
      'answers', (SELECT count(*) FROM public.offers o JOIN public.purchase_requests p ON p.id = o.request_id WHERE o.supplier_company_id = s.supplier_company_id AND o.status = 'active' AND p.buyer_company_id = company),
      'invitations', (SELECT count(*) FROM public.request_invitations i JOIN public.purchase_requests p ON p.id = i.request_id
       WHERE i.supplier_company_id = s.supplier_company_id AND p.buyer_company_id = company)) ORDER BY c.legal_name, s.id), '[]'::jsonb)
    FROM public.company_suppliers s JOIN public.companies c ON c.id = s.supplier_company_id WHERE s.buyer_company_id = company);
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['supplier_card(uuid)', 'supplier_mark(uuid, text, text, text)', 'supplier_check_add(uuid, text, text, text, date)', 'supplier_check_remove(uuid, uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO smpl_app';
  END LOOP;
  FOREACH f IN ARRAY ARRAY['supplier_own(uuid, text)', 'supplier_history(uuid, uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
  END LOOP;
END;
$$;
