-- Takes back 122. Only published figures are lost: they are read again from the Bureau of National Statistics.
DROP FUNCTION official_prices_claim(), official_prices_save(jsonb), official_prices_last(), official_prices_there();
DROP TABLE official_price_tables, official_price_asks;
