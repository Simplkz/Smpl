-- TAP-107: a buyer may say where the goods are needed. Without it a request keeps the city of the company, as before.
-- Suppliers are matched by this city, so it is fixed once the request has left the draft.
CREATE FUNCTION rfq_set_request_city(request uuid, value text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE r public.purchase_requests%ROWTYPE;
BEGIN
  PERFORM public.rfq_require(public.rfq_buyer_company(), 'buy');
  r := public.rfq_lock_request(request);
  IF value IS NULL OR NOT EXISTS (SELECT 1 FROM public.cities c WHERE c.code = value AND c.served) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'cityCode';
  END IF;
  IF value = r.city_code THEN RETURN; END IF;
  IF r.status <> 'draft' THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'The city is fixed after publication'; END IF;
  UPDATE public.purchase_requests SET city_code = value, updated_at = statement_timestamp() WHERE id = r.id;
END;
$$;
REVOKE ALL ON FUNCTION rfq_set_request_city(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_set_request_city(uuid, text) TO smpl_app;
