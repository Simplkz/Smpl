-- Takes back 117: the company's marks on its suppliers and the checks it wrote down go; make a copy first. The list of suppliers stays.
DROP FUNCTION supplier_check_remove(uuid, uuid), supplier_check_add(uuid, text, text, text, date), supplier_mark(uuid, text, text, text), supplier_card(uuid), supplier_history(uuid, uuid), supplier_own(uuid, text);
DROP TABLE supplier_checks;
CREATE OR REPLACE FUNCTION supplier_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := public.invites_buyer('read');
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', c.legal_name, 'addedAt', s.added_at, 'invitations',
      (SELECT count(*) FROM public.request_invitations i JOIN public.purchase_requests p ON p.id = i.request_id
       WHERE i.supplier_company_id = s.supplier_company_id AND p.buyer_company_id = company)) ORDER BY c.legal_name, s.id), '[]'::jsonb)
    FROM public.company_suppliers s JOIN public.companies c ON c.id = s.supplier_company_id WHERE s.buyer_company_id = company);
END;
$$;
ALTER TABLE company_suppliers DROP COLUMN profile_shared, DROP COLUMN cooperation, DROP COLUMN kind, DROP COLUMN note, DROP COLUMN marked_at;
