-- Takes back 114. Only the list of the last searches is lost; offers, researches and purchases stay as they are.
DROP FUNCTION search_offers(), search_research_prices(), search_keep(jsonb, jsonb, bytea), search_list(), search_forget(uuid);
DROP TABLE purchase_searches;
