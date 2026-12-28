-- TAP-123 (ADR 0011): a fixed version of a research or of a list goes to a chosen colleague, who approves it or returns it with a remark.
-- The decision itself stays where it was (research_remark, research_group_remark) and still belongs to the owner or an administrator:
-- here are who asked whom, how it ended and the notices about it. Inside one company only, nothing goes to suppliers.
CREATE TABLE research_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id),
  research_id uuid,
  group_id uuid,
  version_no integer NOT NULL,
  sent_by uuid NOT NULL,
  sent_to uuid NOT NULL,
  note text CHECK (char_length(note) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  outcome text CHECK (outcome IN ('approved', 'returned', 'recalled')),
  closed_by uuid,
  closed_at timestamptz,
  FOREIGN KEY (research_id, version_no) REFERENCES research_versions (research_id, version_no) ON DELETE CASCADE,
  FOREIGN KEY (group_id, version_no) REFERENCES research_group_versions (group_id, version_no) ON DELETE CASCADE,
  CHECK (num_nonnulls(research_id, group_id) = 1),
  CHECK (sent_by <> sent_to),
  CHECK ((outcome IS NULL) = (closed_at IS NULL))
);
-- One question at a time about one purchase.
CREATE UNIQUE INDEX research_approvals_open ON research_approvals (coalesce(research_id, group_id)) WHERE outcome IS NULL;
CREATE INDEX research_approvals_company ON research_approvals (company_id, created_at DESC);
CREATE INDEX research_approvals_research ON research_approvals (research_id, version_no);
CREATE INDEX research_approvals_group ON research_approvals (group_id, version_no);

CREATE TABLE approval_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL,
  company_id uuid NOT NULL,
  approval_id uuid NOT NULL REFERENCES research_approvals (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('approval_asked', 'approval_approved', 'approval_returned', 'approval_recalled', 'approval_comment')),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  -- Whoever leaves the company takes the notices along.
  FOREIGN KEY (company_id, recipient_id) REFERENCES company_members (company_id, user_id) ON DELETE CASCADE
);
CREATE INDEX approval_notices_recipient ON approval_notices (recipient_id, created_at DESC, id DESC);
CREATE INDEX approval_notices_member ON approval_notices (company_id, recipient_id);
CREATE INDEX approval_notices_approval ON approval_notices (approval_id);

DO $$
DECLARE x text;
BEGIN
  FOREACH x IN ARRAY ARRAY['research_approvals', 'approval_notices'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', x);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', x);
    EXECUTE format('CREATE POLICY %I ON %I TO CURRENT_USER USING (true) WITH CHECK (true)', x || '_owner', x);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', x);
  END LOOP;
END;
$$;

ALTER TABLE research_journal DROP CONSTRAINT research_journal_action_check;
ALTER TABLE research_journal ADD CONSTRAINT research_journal_action_check CHECK (action IN ('created', 'saved', 'archived', 'unarchived', 'uploaded', 'opened', 'confirmed',
  'removed', 'fixed', 'remarked', 'exported', 'carried', 'sent', 'recalled'));

/* May this person of the company decide about purchases now: the owner or an administrator of the service. */
CREATE FUNCTION approval_able(company uuid, person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  SELECT EXISTS (SELECT 1 FROM public.service_roles r JOIN public.service_enrollments e ON e.company_id = r.company_id AND e.service = r.service AND e.status = 'active'
    WHERE r.company_id = company AND r.user_id = person AND r.service = 'rfq' AND public.rfq_role_allows(r.role, 'members'))
$$;

/* A colleague as the team page shows them: by the address, hidden from a viewer. Nobody else's address is given. */
CREATE FUNCTION approval_person(company uuid, person uuid, my_role text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  SELECT CASE WHEN person IS NOT NULL THEN jsonb_build_object('me', person = nullif(current_setting('smpl.user_id', true), '')::uuid,
    'name', (SELECT CASE WHEN my_role = 'viewer' AND u.id <> nullif(current_setting('smpl.user_id', true), '')::uuid THEN left(u.email, 1) || '***@' || split_part(u.email, '@', 2) ELSE u.email END
      FROM public.company_members m JOIN public.users u ON u.id = m.user_id WHERE m.company_id = company AND m.user_id = person)) END
$$;

/* Tells one person of the company, except the one who did it and those who do not see purchases. Unread remarks do not pile up. */
CREATE FUNCTION approval_tell(a research_approvals, person uuid, what text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  INSERT INTO public.approval_notices (recipient_id, company_id, approval_id, kind)
  SELECT m.user_id, a.company_id, a.id, what FROM public.company_members m
  JOIN public.service_roles r ON r.company_id = m.company_id AND r.user_id = m.user_id AND r.service = 'rfq' AND r.role <> 'sales'
  WHERE m.company_id = a.company_id AND m.user_id = person AND m.user_id IS DISTINCT FROM nullif(current_setting('smpl.user_id', true), '')::uuid
    AND NOT (what = 'approval_comment' AND EXISTS (SELECT 1 FROM public.approval_notices n WHERE n.approval_id = a.id AND n.recipient_id = person AND n.kind = what AND n.read_at IS NULL));
$$;

CREATE FUNCTION approval_json(a research_approvals, my_role text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('id', a.id, 'place', CASE WHEN a.group_id IS NULL THEN 'research' ELSE 'group' END, 'of', coalesce(a.research_id, a.group_id), 'no', a.version_no,
    'title', coalesce((SELECT v.title FROM public.research_versions v WHERE v.research_id = a.research_id AND v.version_no = a.version_no),
      (SELECT v.title FROM public.research_group_versions v WHERE v.group_id = a.group_id AND v.version_no = a.version_no)),
    'from', public.approval_person(a.company_id, a.sent_by, my_role), 'to', public.approval_person(a.company_id, a.sent_to, my_role), 'able', public.approval_able(a.company_id, a.sent_to),
    'note', a.note, 'at', a.created_at, 'outcome', a.outcome, 'by', public.approval_person(a.company_id, a.closed_by, my_role), 'closedAt', a.closed_at)
$$;

/* Whom a purchase can be sent to: everybody who may decide, except oneself. */
CREATE FUNCTION approval_people() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.research_require('buy');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.user_id, 'name', u.email, 'role', m.role) ORDER BY m.role = 'owner' DESC, m.created_at), '[]'::jsonb)
    FROM public.company_members m JOIN public.users u ON u.id = m.user_id
    WHERE m.company_id = company AND m.user_id <> nullif(current_setting('smpl.user_id', true), '')::uuid AND public.approval_able(company, m.user_id));
END;
$$;

CREATE FUNCTION approval_close(a research_approvals, ended text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.research_approvals SET outcome = ended, closed_by = nullif(current_setting('smpl.user_id', true), '')::uuid, closed_at = now() WHERE id = a.id AND outcome IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM public.approval_tell(a, a.sent_by, 'approval_' || ended);
  PERFORM public.approval_tell(a, a.sent_to, 'approval_' || ended);
END;
$$;

/* Sends the last fixed version to a colleague. Sent again to another person or as a newer version, the earlier question is taken back. */
CREATE FUNCTION approval_send(place uuid, wanted integer, person uuid, words text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  my_role text;
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  p record;
  state text;
  last integer;
  earlier public.research_approvals%ROWTYPE;
  made public.research_approvals%ROWTYPE;
BEGIN
  my_role := public.research_require('buy');
  SELECT * INTO p FROM public.research_place(place);
  IF p.of_group IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Send the whole list'; END IF;
  -- The same row the versions are made under: two people sending at once stand in a queue.
  IF p.group_id IS NULL THEN PERFORM 1 FROM public.researches WHERE id = place FOR UPDATE;
  ELSE PERFORM 1 FROM public.research_groups WHERE id = place FOR UPDATE; END IF;
  IF p.archived THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The research is archived'; END IF;
  IF p.group_id IS NULL THEN
    SELECT status INTO state FROM public.research_versions WHERE research_id = place AND version_no = wanted FOR UPDATE;
    SELECT max(version_no) INTO last FROM public.research_versions WHERE research_id = place;
  ELSE
    SELECT status INTO state FROM public.research_group_versions WHERE group_id = place AND version_no = wanted FOR UPDATE;
    SELECT max(version_no) INTO last FROM public.research_group_versions WHERE group_id = place;
  END IF;
  IF state IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Version not found'; END IF;
  IF state <> 'review' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The version is decided'; END IF;
  IF last <> wanted THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'There is a newer version'; END IF;
  IF person IS NULL OR person = me OR NOT public.approval_able(p.company_id, person) THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'to'; END IF;

  SELECT * INTO earlier FROM public.research_approvals WHERE coalesce(research_id, group_id) = place AND outcome IS NULL FOR UPDATE;
  IF earlier.id IS NOT NULL THEN
    IF earlier.version_no = wanted AND earlier.sent_to = person THEN RETURN public.approval_json(earlier, my_role); END IF;
    PERFORM public.approval_close(earlier, 'recalled');
  END IF;
  IF (SELECT count(*) FROM public.research_approvals WHERE company_id = p.company_id AND created_at > now() - interval '1 day') >= 200 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = 'approvals';
  END IF;
  INSERT INTO public.research_approvals (company_id, research_id, group_id, version_no, sent_by, sent_to, note)
  VALUES (p.company_id, p.research_id, p.group_id, wanted, me, person, words) RETURNING * INTO made;
  PERFORM public.approval_tell(made, person, 'approval_asked');
  PERFORM public.research_log(place, 'sent', wanted::text);
  RETURN public.approval_json(made, my_role);
END;
$$;

/* Taken back by the person who sent it, or by anybody who may decide. */
CREATE FUNCTION approval_recall(approval uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  my_role text;
  a public.research_approvals%ROWTYPE;
BEGIN
  my_role := public.research_require('buy');
  SELECT * INTO a FROM public.research_approvals WHERE id = approval AND company_id = nullif(current_setting('smpl.company_id', true), '')::uuid FOR UPDATE;
  IF a.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Approval not found'; END IF;
  IF a.sent_by <> nullif(current_setting('smpl.user_id', true), '')::uuid AND NOT public.rfq_role_allows(my_role, 'members') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Your role does not allow this';
  END IF;
  IF a.outcome IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The version is decided'; END IF;
  PERFORM public.approval_close(a, 'recalled');
  PERFORM public.research_log(coalesce(a.research_id, a.group_id), 'recalled', a.version_no::text);
END;
$$;

/* Every question about one version, the last one first; group: the list the research stands in, which is sent as a whole. */
CREATE FUNCTION approval_of(place uuid, wanted integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  my_role text := public.research_require('read');
  p record;
BEGIN
  SELECT * INTO p FROM public.research_place(place);
  RETURN jsonb_build_object('group', p.of_group, 'items', (SELECT coalesce(jsonb_agg(public.approval_json(a, my_role) ORDER BY a.created_at DESC, a.id), '[]'::jsonb)
    FROM public.research_approvals a WHERE coalesce(a.research_id, a.group_id) = place AND a.version_no = wanted));
END;
$$;

/* What waits for me, what I am waiting for, and the last thirty that ended and concern me. An archived purchase waits for nobody. */
CREATE FUNCTION approval_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  my_role text := public.research_require('read');
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  RETURN (WITH own AS (SELECT a, a.sent_to = me AND public.approval_able(company, me) AS mine FROM public.research_approvals a
      LEFT JOIN public.researches r ON r.id = a.research_id LEFT JOIN public.research_groups g ON g.id = a.group_id
      WHERE a.company_id = company AND me IN (a.sent_by, a.sent_to, a.closed_by) AND (a.outcome IS NOT NULL OR coalesce(r.archived_at, g.archived_at) IS NULL))
    SELECT jsonb_build_object(
      'waiting', (SELECT coalesce(jsonb_agg(public.approval_json(o.a, my_role) ORDER BY (o.a).created_at), '[]'::jsonb) FROM own o WHERE (o.a).outcome IS NULL AND o.mine),
      'sent', (SELECT coalesce(jsonb_agg(public.approval_json(o.a, my_role) ORDER BY (o.a).created_at DESC), '[]'::jsonb) FROM own o WHERE (o.a).outcome IS NULL AND (o.a).sent_by = me),
      'done', (SELECT coalesce(jsonb_agg(public.approval_json(d.a, my_role) ORDER BY (d.a).closed_at DESC), '[]'::jsonb)
        FROM (SELECT o.a FROM own o WHERE (o.a).outcome IS NOT NULL ORDER BY (o.a).closed_at DESC LIMIT 30) d)));
END;
$$;

/* The number beside the section of the menu. */
CREATE FUNCTION approval_waiting() RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  RETURN jsonb_array_length(public.approval_list()->'waiting');
END;
$$;

/* However a version was decided, the question about it is answered. */
CREATE FUNCTION approval_decided() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE a public.research_approvals%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.research_approvals WHERE coalesce(research_id, group_id) = (to_jsonb(NEW)->>TG_ARGV[0])::uuid AND version_no = NEW.version_no AND outcome IS NULL FOR UPDATE;
  IF a.id IS NOT NULL THEN PERFORM public.approval_close(a, NEW.status); END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER research_versions_approval AFTER UPDATE OF status ON research_versions FOR EACH ROW WHEN (NEW.status <> 'review') EXECUTE FUNCTION approval_decided('research_id');
CREATE TRIGGER research_group_versions_approval AFTER UPDATE OF status ON research_group_versions FOR EACH ROW WHEN (NEW.status <> 'review') EXECUTE FUNCTION approval_decided('group_id');

/* A remark while the question is open reaches both sides of it. */
CREATE FUNCTION approval_commented() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE a public.research_approvals%ROWTYPE;
BEGIN
  SELECT * INTO a FROM public.research_approvals WHERE coalesce(research_id, group_id) = (to_jsonb(NEW)->>TG_ARGV[0])::uuid AND version_no = NEW.version_no AND outcome IS NULL;
  IF a.id IS NOT NULL THEN
    PERFORM public.approval_tell(a, a.sent_by, 'approval_comment');
    PERFORM public.approval_tell(a, a.sent_to, 'approval_comment');
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER research_remarks_approval AFTER INSERT ON research_remarks FOR EACH ROW WHEN (NEW.kind = 'comment') EXECUTE FUNCTION approval_commented('research_id');
CREATE TRIGGER research_group_remarks_approval AFTER INSERT ON research_group_remarks FOR EACH ROW WHEN (NEW.kind = 'comment') EXECUTE FUNCTION approval_commented('group_id');

-- ---------- In the same list of notifications ----------
/* My notices about approvals. A person who no longer sees purchases, or a section switched off, sees none: the title is inside information. */
CREATE FUNCTION approval_my_notices() RETURNS SETOF approval_notices
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  SELECT n.* FROM public.approval_notices n
  WHERE n.recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND public.research_enabled()
    AND EXISTS (SELECT 1 FROM public.service_roles r JOIN public.service_enrollments e ON e.company_id = r.company_id AND e.service = r.service AND e.status = 'active'
      WHERE r.company_id = n.company_id AND r.user_id = n.recipient_id AND r.service = 'rfq' AND r.role <> 'sales')
$$;

CREATE OR REPLACE FUNCTION with_service_notices(before timestamptz, own jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  SELECT jsonb_build_object(
    'unread', (own->>'unread')::integer + (SELECT count(*) FROM public.service_notices WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND read_at IS NULL)
      + (SELECT count(*) FROM public.approval_my_notices() WHERE read_at IS NULL),
    'items', (SELECT coalesce(jsonb_agg(l.item ORDER BY l.at DESC, l.id DESC), '[]'::jsonb) FROM (
      SELECT x.item, x.at, x.id FROM (
        SELECT i.item, (i.item->>'createdAt')::timestamptz AS at, (i.item->>'id')::uuid AS id FROM jsonb_array_elements(own->'items') AS i(item)
        UNION ALL
        (SELECT jsonb_build_object('id', n.id, 'kind', n.kind, 'service', n.service, 'companyId', n.company_id,
            'title', coalesce(c.commercial_name, c.legal_name), 'createdAt', n.created_at, 'readAt', n.read_at), n.created_at, n.id
          FROM public.service_notices n JOIN public.companies c ON c.id = n.company_id
          WHERE n.recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND (before IS NULL OR n.created_at < before)
          ORDER BY n.created_at DESC, n.id DESC LIMIT 50)
        UNION ALL
        (SELECT jsonb_build_object('id', n.id, 'kind', n.kind, 'companyId', n.company_id, 'approval', jsonb_build_object('place', j->'place', 'of', j->'of', 'no', j->'no'),
            'title', j->'title', 'createdAt', n.created_at, 'readAt', n.read_at), n.created_at, n.id
          FROM (SELECT * FROM public.approval_my_notices() m WHERE before IS NULL OR m.created_at < before ORDER BY m.created_at DESC, m.id DESC LIMIT 50) n
          JOIN public.research_approvals a ON a.id = n.approval_id CROSS JOIN LATERAL public.approval_json(a, 'viewer') j)
      ) x ORDER BY x.at DESC, x.id DESC LIMIT 50) l));
$$;

CREATE OR REPLACE FUNCTION service_notices_read(notice uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  me uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  n integer;
  more integer;
BEGIN
  UPDATE public.service_notices SET read_at = coalesce(read_at, now()) WHERE recipient_id = me AND (id = notice OR notice IS NULL AND read_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.approval_notices SET read_at = coalesce(read_at, now()) WHERE recipient_id = me AND (id = notice OR notice IS NULL AND read_at IS NULL);
  GET DIAGNOSTICS more = ROW_COUNT;
  RETURN n + more;
END;
$$;

CREATE OR REPLACE FUNCTION service_notices_prune(dry boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  n integer;
  more integer;
BEGIN
  IF dry THEN
    SELECT (SELECT count(*) FROM public.service_notices WHERE created_at < now() - interval '6 months') + (SELECT count(*) FROM public.approval_notices WHERE created_at < now() - interval '6 months') INTO n;
    RETURN n;
  END IF;
  DELETE FROM public.service_notices WHERE created_at < now() - interval '6 months';
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM public.approval_notices WHERE created_at < now() - interval '6 months';
  GET DIAGNOSTICS more = ROW_COUNT;
  RETURN n + more;
END;
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['approval_people()', 'approval_send(uuid, integer, uuid, text)', 'approval_recall(uuid)', 'approval_of(uuid, integer)', 'approval_list()', 'approval_waiting()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || f || ' TO smpl_app';
  END LOOP;
  FOREACH f IN ARRAY ARRAY['approval_able(uuid, uuid)', 'approval_person(uuid, uuid, text)', 'approval_tell(research_approvals, uuid, text)', 'approval_json(research_approvals, text)',
    'approval_close(research_approvals, text)', 'approval_decided()', 'approval_commented()', 'approval_my_notices()'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
  END LOOP;
END;
$$;
