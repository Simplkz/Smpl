-- TAP-127 (KLICK_2.md): a price request remembers the approved preparation it came from, so the two are shown as one purchase.
-- Inside one company only: suppliers and the public feed read nothing from here, and neither side changes because of the link.
CREATE TABLE purchase_links (
  request_id uuid PRIMARY KEY REFERENCES purchase_requests (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id),
  research_id uuid,
  group_id uuid,
  version_no integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (research_id, version_no) REFERENCES research_versions (research_id, version_no) ON DELETE CASCADE,
  FOREIGN KEY (group_id, version_no) REFERENCES research_group_versions (group_id, version_no) ON DELETE CASCADE,
  CHECK (num_nonnulls(research_id, group_id) = 1)
);
CREATE INDEX purchase_links_company ON purchase_links (company_id);
CREATE INDEX purchase_links_research ON purchase_links (research_id, version_no);
CREATE INDEX purchase_links_group ON purchase_links (group_id, version_no);
ALTER TABLE purchase_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_links FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_links_owner ON purchase_links TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON purchase_links FROM PUBLIC;

/* Joins a request of the company to the version it was filled from: approved, commercial, its own. The first link stays. */
CREATE FUNCTION purchase_link(request uuid, place uuid, wanted integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  one public.research_versions%ROWTYPE;
  many public.research_group_versions%ROWTYPE;
  live text;
BEGIN
  PERFORM public.research_require('buy');
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = request AND buyer_company_id = company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  SELECT v.* INTO one FROM public.research_versions v JOIN public.researches r ON r.id = v.research_id WHERE v.research_id = place AND v.version_no = wanted AND r.company_id = company;
  IF one.research_id IS NULL THEN
    SELECT v.* INTO many FROM public.research_group_versions v JOIN public.research_groups g ON g.id = v.group_id WHERE v.group_id = place AND v.version_no = wanted AND g.company_id = company;
    IF many.group_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Version not found'; END IF;
    SELECT context INTO live FROM public.research_groups WHERE id = place;
  ELSE
    SELECT context INTO live FROM public.researches WHERE id = place;
  END IF;
  IF live <> 'commercial' OR one.context IS NOT NULL AND one.context <> 'commercial' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'A regulated research stays inside'; END IF;
  IF coalesce(one.status, many.status) <> 'approved' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The version is not approved'; END IF;
  INSERT INTO public.purchase_links (request_id, company_id, research_id, group_id, version_no) VALUES (request, company, one.research_id, many.group_id, wanted) ON CONFLICT (request_id) DO NOTHING;
END;
$$;

CREATE FUNCTION purchase_link_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('requestId', l.request_id, 'publicNo', p.public_no, 'status', p.status,
      'place', CASE WHEN l.group_id IS NULL THEN 'research' ELSE 'group' END, 'of', coalesce(l.research_id, l.group_id), 'no', l.version_no) ORDER BY l.created_at DESC, l.request_id), '[]'::jsonb)
    FROM public.purchase_links l JOIN public.purchase_requests p ON p.id = l.request_id
    WHERE l.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid);
END;
$$;

REVOKE ALL ON FUNCTION purchase_link(uuid, uuid, integer), purchase_link_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purchase_link(uuid, uuid, integer), purchase_link_list() TO smpl_app;
