-- Takes back 100_request_city.sql. Requests keep the city they have. The code before TAP-107 must be running.
DROP FUNCTION rfq_set_request_city(uuid, text);
