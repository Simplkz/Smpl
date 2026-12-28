-- Takes back 116: the paid sums go; make a copy first. A decision saved by the weighed way cannot be named without it, so the rollback stops
-- while there are such decisions: nothing is deleted silently.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchase_decisions WHERE kind = 'balanced') THEN RAISE EXCEPTION 'There are decisions of the kind balanced: keep migration 116 or export them first'; END IF;
END;
$$;
DROP FUNCTION decision_paid(uuid, integer, bigint);
CREATE OR REPLACE FUNCTION decision_json(d purchase_decisions, my_role text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN jsonb_build_object('id', d.id, 'requestId', d.request_id, 'no', d.no, 'revision', d.revision_no, 'kind', d.kind, 'totalMinor', d.total_minor::text, 'body', d.body, 'status', d.status,
    'createdAt', d.created_at, 'by', public.approval_person(d.company_id, d.created_by, my_role), 'decidedAt', d.decided_at, 'decidedBy', public.approval_person(d.company_id, d.decided_by, my_role), 'remark', d.remark,
    'current', public.decision_current(d), 'last', NOT EXISTS (SELECT 1 FROM public.purchase_decisions x WHERE x.request_id = d.request_id AND x.no > d.no));
END;
$$;
DROP TABLE decision_results;
ALTER TABLE purchase_decisions DROP CONSTRAINT purchase_decisions_kind_check;
ALTER TABLE purchase_decisions ADD CONSTRAINT purchase_decisions_kind_check CHECK (kind IN ('cheapest', 'single', 'fastest', 'fewest', 'terms'));
