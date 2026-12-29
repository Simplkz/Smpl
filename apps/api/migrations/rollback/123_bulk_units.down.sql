-- Takes back 123. Refused by the foreign keys while a request or a past purchase is counted in these units: a quantity must not lose its unit.
-- A research keeps its text; its unit has to be chosen again before the next saving.
DELETE FROM rfq_units WHERE code IN ('t', 'm3', 'l');
