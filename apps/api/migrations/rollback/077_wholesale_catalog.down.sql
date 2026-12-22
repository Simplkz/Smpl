-- Rollback of 077_wholesale_catalog.sql (after 078). Removes locations, goods and price lists: export them first if they matter.
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
    'ws_side', 'ws_may_sell', 'ws_today', 'ws_gtin_ok', 'ws_form_qty', 'ws_category_open', 'ws_party',
    'ws_locations_list', 'ws_location_save', 'ws_location_archive', 'ws_terms_json', 'ws_my_terms', 'ws_terms_save', 'ws_listing_json',
    'ws_tiers_json', 'ws_listing_write', 'ws_base_list', 'ws_prices_write', 'ws_listing_save', 'ws_my_listings', 'ws_group_save',
    'ws_my_clients', 'ws_client_group', 'ws_introduce', 'ws_my_price_lists', 'ws_price_list_save', 'ws_set_prices', 'ws_list_prices',
    'ws_price', 'ws_seller_open', 'ws_visible', 'ws_offer_json', 'ws_catalog', 'ws_catalog_item', 'ws_import',
    'ws_my_imports', 'ws_import_undo') LOOP
    EXECUTE format('DROP FUNCTION %s CASCADE', f);
  END LOOP;
END;
$$;
DROP POLICY companies_wholesale ON companies;
DROP TABLE ws_imports, ws_terms, ws_prices, ws_price_lists, ws_clients, ws_groups, ws_listings, ws_locations;
