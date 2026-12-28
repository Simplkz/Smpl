-- Takes back 113. The rates already put into prices stay there with their day and source.
DROP FUNCTION official_rates_claim(), official_rates_save(date, jsonb), official_rates_last();
DROP TABLE official_rate_days;
