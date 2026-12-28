-- Takes back 105: the loaded past purchases and the joined names go. Make a copy first. Researches, requests and offers stay as they are.
DROP FUNCTION past_purchase_same(text, text), past_purchase_remove(uuid), past_purchases_add(jsonb), purchase_history();
DROP TABLE past_purchase_names, past_purchases;
