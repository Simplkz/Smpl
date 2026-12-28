-- TAP-148 (ADR 0015): a search over what the company already has - offers it received, prices of its researches, its purchases - and the
-- list of its last searches. Behind research_settings.enabled, the buying side only. Nothing goes to suppliers or outside.
CREATE TABLE purchase_searches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id),
  query jsonb NOT NULL CHECK (jsonb_typeof(query) = 'object' AND octet_length(query::text) <= 60000),
  -- How many were found and how every source answered: no names and no prices.
  outcome jsonb NOT NULL CHECK (jsonb_typeof(outcome) = 'object' AND octet_length(outcome::text) <= 5000),
  mark bytea NOT NULL CHECK (octet_length(mark) = 32),
  searched_by uuid NOT NULL,
  searched_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, mark)
);
CREATE INDEX purchase_searches_company ON purchase_searches (company_id, searched_at DESC);
ALTER TABLE purchase_searches ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_searches FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_searches_owner ON purchase_searches TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON purchase_searches FROM PUBLIC;

/* Priced lines of the offers the company has received. The supplier stays a number, as on the page of the request: `party` tells suppliers
   apart for the count and is taken away by the application before anything is shown. */
CREATE FUNCTION search_offers() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.research_require('read');
  RETURN coalesce((SELECT jsonb_agg(x.r) FROM (
    SELECT jsonb_build_object('id', o.id || ':' || i.line_no, 'requestId', q.id, 'publicNo', q.public_no, 'supplierNo', public.rfq_supplier_no(q.id, o.id), 'party', o.supplier_company_id,
      'name', CASE WHEN i.is_analog THEN coalesce(i.analog_note, '') ELSE l.name END, 'brand', CASE WHEN i.is_analog THEN NULL ELSE l.brand END, 'model', CASE WHEN i.is_analog THEN NULL ELSE l.model END,
      'specs', CASE WHEN i.is_analog THEN NULL ELSE l.specs END, 'answers', i.analog_params, 'priceMinor', i.unit_price_minor::text, 'unit', l.unit_code, 'qty', trim_scale(i.offered_qty)::text,
      'vat', CASE WHEN v.vat_included THEN 'included' ELSE 'excluded' END, 'delivery', CASE WHEN v.delivery_mode = 'delivery' AND v.delivery_cost_minor = 0 THEN 'included' ELSE 'excluded' END,
      'date', (v.created_at AT TIME ZONE 'Asia/Almaty')::date, 'validUntil', (o.valid_until AT TIME ZONE 'Asia/Almaty')::date, 'cityCode', q.city_code, 'verified', c.verification_status = 'approved') AS r
    FROM public.purchase_requests q JOIN public.offers o ON o.request_id = q.id AND o.status = 'active' JOIN public.companies c ON c.id = o.supplier_company_id
    JOIN public.offer_versions v ON v.offer_id = o.id AND v.version_no = o.current_version
    JOIN public.offer_items i ON i.offer_id = v.offer_id AND i.version_no = v.version_no AND i.unit_price_minor IS NOT NULL
    JOIN public.request_items l ON l.request_id = q.id AND l.revision_no = v.request_revision AND l.line_no = i.line_no
    WHERE q.buyer_company_id = company ORDER BY v.created_at DESC LIMIT 5000) x), '[]'::jsonb);
END;
$$;

/* Prices of the company's own researches that are not its purchases: those come with the history. Only what a person called the same goods. */
CREATE FUNCTION search_research_prices() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.research_require('read');
  RETURN coalesce((SELECT jsonb_agg(x.r) FROM (
    SELECT jsonb_build_object('id', r.id || ':' || p.no, 'researchId', r.id, 'name', r.title, 'price', p.value) AS r
    FROM public.researches r, jsonb_array_elements(r.body->'prices') WITH ORDINALITY AS p(value, no)
    WHERE r.company_id = company AND r.archived_at IS NULL AND p.value->>'kind' NOT IN ('own', 'contract') AND p.value->>'match' = 'same' AND p.value->>'skip' IS NULL
    ORDER BY p.value->>'date' DESC LIMIT 5000) x), '[]'::jsonb);
END;
$$;

/* The same question again moves to the top; the oldest of more than fifty go away. */
CREATE FUNCTION search_keep(asked jsonb, given jsonb, digest bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.research_require('read');
  INSERT INTO public.purchase_searches (company_id, query, outcome, mark, searched_by) VALUES (company, asked, given, digest, nullif(current_setting('smpl.user_id', true), '')::uuid)
  ON CONFLICT (company_id, mark) DO UPDATE SET outcome = excluded.outcome, searched_by = excluded.searched_by, searched_at = now();
  DELETE FROM public.purchase_searches WHERE id IN (SELECT s.id FROM public.purchase_searches s WHERE s.company_id = company ORDER BY s.searched_at DESC, s.id OFFSET 50);
END;
$$;

CREATE FUNCTION search_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'query', query, 'outcome', outcome, 'at', searched_at) ORDER BY searched_at DESC, id)
    FROM public.purchase_searches WHERE company_id = nullif(current_setting('smpl.company_id', true), '')::uuid), '[]'::jsonb);
END;
$$;

CREATE FUNCTION search_forget(search uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('buy');
  DELETE FROM public.purchase_searches WHERE id = search AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Search not found'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION search_offers(), search_research_prices(), search_keep(jsonb, jsonb, bytea), search_list(), search_forget(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_offers(), search_research_prices(), search_keep(jsonb, jsonb, bytea), search_list(), search_forget(uuid) TO smpl_app;
