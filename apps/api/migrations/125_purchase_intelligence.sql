-- TAP-189 (ADR 0025): the way with the fewest marks of risk, and the history of a purchase in one list.
ALTER TABLE purchase_decisions DROP CONSTRAINT purchase_decisions_kind_check;
ALTER TABLE purchase_decisions ADD CONSTRAINT purchase_decisions_kind_check CHECK (kind IN ('cheapest', 'single', 'fastest', 'fewest', 'terms', 'balanced', 'safest'));

/* What has happened around a purchase, for its buyer: offers and their versions with the sums the buyer has seen, answers by links, decisions
   with their answers. Suppliers are named by their numbers, as everywhere on the page of a request. */
CREATE FUNCTION purchase_trail(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r public.purchase_requests%ROWTYPE := public.decision_request(request, 'read');
  my_role text := public.rfq_company_role(r.buyer_company_id);
BEGIN
  RETURN jsonb_build_object(
    'revisions', coalesce((SELECT jsonb_agg(jsonb_build_object('no', v.revision_no, 'at', coalesce(v.submitted_at, v.created_at)) ORDER BY v.revision_no) FROM public.request_revisions v
      WHERE v.request_id = r.id AND (v.submitted_at IS NOT NULL OR v.revision_no = r.current_revision)), '[]'::jsonb),
    'events', coalesce((SELECT jsonb_agg(e.x ORDER BY e.at DESC) FROM (
        SELECT v.created_at AS at, jsonb_build_object('at', v.created_at, 'what', CASE WHEN v.version_no = 1 THEN 'offer' ELSE 'offer_changed' END, 'supplierNo', public.rfq_supplier_no(o.request_id, o.id), 'version', v.version_no,
            'totalMinor', v.total_minor::text, 'wasMinor', (SELECT p.total_minor::text FROM public.offer_versions p WHERE p.offer_id = v.offer_id AND p.version_no = v.version_no - 1)) AS x
          FROM public.offers o JOIN public.offer_versions v ON v.offer_id = o.id WHERE o.request_id = r.id
        UNION ALL SELECT o.withdrawn_at, jsonb_build_object('at', o.withdrawn_at, 'what', 'offer_withdrawn', 'supplierNo', public.rfq_supplier_no(o.request_id, o.id)) FROM public.offers o WHERE o.request_id = r.id AND o.withdrawn_at IS NOT NULL
        UNION ALL SELECT v.created_at, jsonb_build_object('at', v.created_at, 'what', CASE WHEN v.version_no = 1 THEN 'offer' ELSE 'offer_changed' END, 'supplierNo', a.no + 1000, 'version', v.version_no)
          FROM public.link_answers a JOIN public.link_answer_versions v ON v.answer_id = a.id WHERE a.request_id = r.id
        UNION ALL SELECT a.withdrawn_at, jsonb_build_object('at', a.withdrawn_at, 'what', 'offer_withdrawn', 'supplierNo', a.no + 1000) FROM public.link_answers a WHERE a.request_id = r.id AND a.withdrawn_at IS NOT NULL
        UNION ALL SELECT d.created_at, jsonb_build_object('at', d.created_at, 'what', 'decision', 'no', d.no, 'kind', d.kind, 'totalMinor', d.total_minor::text, 'by', public.approval_person(d.company_id, d.created_by, my_role))
          FROM public.purchase_decisions d WHERE d.request_id = r.id
        UNION ALL SELECT d.decided_at, jsonb_build_object('at', d.decided_at, 'what', d.status, 'no', d.no, 'remark', d.remark, 'by', public.approval_person(d.company_id, d.decided_by, my_role)) FROM public.purchase_decisions d
          WHERE d.request_id = r.id AND d.decided_at IS NOT NULL
        UNION ALL SELECT p.said_at, jsonb_build_object('at', p.said_at, 'what', 'paid', 'no', d.no, 'totalMinor', p.paid_minor::text, 'by', public.approval_person(d.company_id, p.said_by, my_role)) FROM public.purchase_decisions d
          JOIN public.decision_results p ON p.decision_id = d.id WHERE d.request_id = r.id
        ORDER BY at DESC LIMIT 300) e), '[]'::jsonb));
END;
$$;
REVOKE ALL ON FUNCTION purchase_trail(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purchase_trail(uuid) TO smpl_app;
