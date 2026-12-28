-- Takes back 108: the saved decisions and what was said about them go. Make a copy first. Requests, offers, selections and contacts stay as they are.
DROP FUNCTION decision_list(), decision_decide(uuid, integer, text, text), decision_read(uuid, integer), decision_save(uuid, integer, text, bigint, jsonb), decision_json(purchase_decisions, text), decision_current(purchase_decisions),
  decision_request(uuid, text);
DROP TABLE purchase_decisions;
DROP FUNCTION guard_purchase_decision();
