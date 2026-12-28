-- Takes back TAP-123: who sent a version to whom and the notices about it are deleted; the versions, remarks and decisions stay.
DROP TRIGGER research_versions_approval ON research_versions;
DROP TRIGGER research_group_versions_approval ON research_group_versions;
DROP TRIGGER research_remarks_approval ON research_remarks;
DROP TRIGGER research_group_remarks_approval ON research_group_remarks;
CREATE OR REPLACE FUNCTION with_service_notices(before timestamptz, own jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
  SELECT jsonb_build_object(
    'unread', (own->>'unread')::integer + (SELECT count(*) FROM public.service_notices WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND read_at IS NULL),
    'items', (SELECT coalesce(jsonb_agg(l.item ORDER BY l.at DESC, l.id DESC), '[]'::jsonb) FROM (
      SELECT x.item, x.at, x.id FROM (
        SELECT i.item, (i.item->>'createdAt')::timestamptz AS at, (i.item->>'id')::uuid AS id FROM jsonb_array_elements(own->'items') AS i(item)
        UNION ALL
        (SELECT jsonb_build_object('id', n.id, 'kind', n.kind, 'service', n.service, 'companyId', n.company_id,
            'title', coalesce(c.commercial_name, c.legal_name), 'createdAt', n.created_at, 'readAt', n.read_at), n.created_at, n.id
          FROM public.service_notices n JOIN public.companies c ON c.id = n.company_id
          WHERE n.recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND (before IS NULL OR n.created_at < before)
          ORDER BY n.created_at DESC, n.id DESC LIMIT 50)
      ) x ORDER BY x.at DESC, x.id DESC LIMIT 50) l));
$$;
CREATE OR REPLACE FUNCTION service_notices_read(notice uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.service_notices SET read_at = coalesce(read_at, now())
  WHERE recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid AND (id = notice OR notice IS NULL AND read_at IS NULL);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
CREATE OR REPLACE FUNCTION service_notices_prune(dry boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  n integer;
BEGIN
  IF dry THEN
    SELECT count(*) INTO n FROM public.service_notices WHERE created_at < now() - interval '6 months';
  ELSE
    DELETE FROM public.service_notices WHERE created_at < now() - interval '6 months';
    GET DIAGNOSTICS n = ROW_COUNT;
  END IF;
  RETURN n;
END;
$$;
DROP FUNCTION approval_my_notices();
DROP FUNCTION approval_commented();
DROP FUNCTION approval_decided();
DROP FUNCTION approval_waiting();
DROP FUNCTION approval_list();
DROP FUNCTION approval_of(uuid, integer);
DROP FUNCTION approval_recall(uuid);
DROP FUNCTION approval_send(uuid, integer, uuid, text);
DROP FUNCTION approval_close(research_approvals, text);
DROP FUNCTION approval_people();
DROP FUNCTION approval_json(research_approvals, text);
DROP FUNCTION approval_tell(research_approvals, uuid, text);
DROP FUNCTION approval_person(uuid, uuid, text);
DROP FUNCTION approval_able(uuid, uuid);
DROP TABLE approval_notices;
DROP TABLE research_approvals;
DELETE FROM research_journal WHERE action IN ('sent', 'recalled');
ALTER TABLE research_journal DROP CONSTRAINT research_journal_action_check;
ALTER TABLE research_journal ADD CONSTRAINT research_journal_action_check CHECK (action IN ('created', 'saved', 'archived', 'unarchived', 'uploaded', 'opened', 'confirmed', 'removed', 'fixed', 'remarked', 'exported', 'carried'));
