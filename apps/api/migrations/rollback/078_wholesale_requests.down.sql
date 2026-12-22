-- Rollback of 078_wholesale_requests.sql. Removes every supply request and selection: export them first if they matter.
-- The free RFQ does not use these tables. CASCADE reaches only the triggers of the ws_ tables.
CREATE OR REPLACE FUNCTION company_close(company uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET smpl.company_roles = 'on'
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.company_members WHERE company_id = company) THEN RETURN; END IF;
  UPDATE public.purchase_requests SET status = CASE WHEN published_at IS NULL THEN 'cancelled' ELSE 'closed' END, closed_at = now(),
    close_reason = CASE WHEN published_at IS NOT NULL THEN 'other' END, updated_at = now()
  WHERE buyer_company_id = company AND status IN ('draft', 'open', 'pending_moderation');
  UPDATE public.offers SET status = 'withdrawn', withdrawn_at = now(), updated_at = now() WHERE supplier_company_id = company AND status = 'active';
  DELETE FROM public.company_rfq_contacts WHERE company_id = company;
  UPDATE public.companies SET legal_name = public.company_neutral_name(company), commercial_name = NULL, bin = NULL, authority_basis = NULL WHERE id = company;
  INSERT INTO public.deletion_tombstones (subject_kind, subject_id) VALUES ('company', company) ON CONFLICT DO NOTHING;
END;
$$;
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
    'ws_immutable', 'ws_my_location', 'ws_basket_rows', 'ws_basket', 'ws_basket_set', 'ws_form_date', 'ws_event',
    'ws_submit', 'ws_expire', 'ws_request_side', 'ws_revision_json', 'ws_request', 'ws_my_requests', 'ws_take',
    'ws_act', 'ws_propose', 'ws_repeat') LOOP
    EXECUTE format('DROP FUNCTION %s CASCADE', f);
  END LOOP;
END;
$$;
DROP TABLE ws_events, ws_revision_lines, ws_revisions, ws_requests, ws_submissions, ws_basket_lines;
DROP SEQUENCE ws_request_no;
