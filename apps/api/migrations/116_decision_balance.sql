-- TAP-150 (ADR 0015): a way weighed by the buyer's own weights, and what was really paid. The plan a decision is compared with is a part of its
-- body and never changes; the paid sum comes later and is kept apart, so that an expected saving is never taken for a real one.
ALTER TABLE purchase_decisions DROP CONSTRAINT purchase_decisions_kind_check;
ALTER TABLE purchase_decisions ADD CONSTRAINT purchase_decisions_kind_check CHECK (kind IN ('cheapest', 'single', 'fastest', 'fewest', 'terms', 'balanced'));

CREATE TABLE decision_results (
  decision_id uuid PRIMARY KEY REFERENCES purchase_decisions (id) ON DELETE CASCADE,
  paid_minor bigint NOT NULL CHECK (paid_minor > 0),
  said_by uuid NOT NULL,
  said_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE decision_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE decision_results FORCE ROW LEVEL SECURITY;
CREATE POLICY decision_results_owner ON decision_results TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON decision_results FROM PUBLIC;

CREATE OR REPLACE FUNCTION decision_json(d purchase_decisions, my_role text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RETURN jsonb_build_object('id', d.id, 'requestId', d.request_id, 'no', d.no, 'revision', d.revision_no, 'kind', d.kind, 'totalMinor', d.total_minor::text, 'body', d.body, 'status', d.status,
    'createdAt', d.created_at, 'by', public.approval_person(d.company_id, d.created_by, my_role), 'decidedAt', d.decided_at, 'decidedBy', public.approval_person(d.company_id, d.decided_by, my_role), 'remark', d.remark,
    'paid', (SELECT jsonb_build_object('minor', p.paid_minor::text, 'at', p.said_at, 'by', public.approval_person(d.company_id, p.said_by, my_role)) FROM public.decision_results p WHERE p.decision_id = d.id),
    'current', public.decision_current(d), 'last', NOT EXISTS (SELECT 1 FROM public.purchase_decisions x WHERE x.request_id = d.request_id AND x.no > d.no));
END;
$$;

/* What the purchase cost in the end, in the buyer's own words. Only of an approved decision; no sum takes the entry back. */
CREATE FUNCTION decision_paid(request uuid, wanted integer, paid bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE := public.decision_request(request, 'buy');
  d public.purchase_decisions%ROWTYPE;
BEGIN
  SELECT * INTO d FROM public.purchase_decisions WHERE request_id = r.id AND no = wanted FOR UPDATE;
  IF d.id IS NULL THEN RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Decision not found'; END IF;
  IF d.status <> 'approved' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Only an approved decision has a result'; END IF;
  IF paid IS NULL THEN DELETE FROM public.decision_results WHERE decision_id = d.id;
  ELSIF paid <= 0 THEN RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'paidMinor';
  ELSE
    INSERT INTO public.decision_results (decision_id, paid_minor, said_by) VALUES (d.id, paid, nullif(current_setting('smpl.user_id', true), '')::uuid)
    ON CONFLICT (decision_id) DO UPDATE SET paid_minor = excluded.paid_minor, said_by = excluded.said_by, said_at = now();
  END IF;
  RETURN public.decision_json(d, public.rfq_company_role(r.buyer_company_id));
END;
$$;
REVOKE ALL ON FUNCTION decision_paid(uuid, integer, bigint), decision_json(purchase_decisions, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION decision_paid(uuid, integer, bigint) TO smpl_app;
