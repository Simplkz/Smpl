-- Takes back 109: requests for a better price and the notices about them and about decisions go. Offers, links, requests and decisions stay;
-- links show again only the number and the section before they are accepted.
DROP TRIGGER purchase_decisions_answered ON purchase_decisions;
DROP TRIGGER purchase_decisions_asked ON purchase_decisions;
DROP TRIGGER offer_versions_better ON offer_versions;
DROP FUNCTION decision_told(), offer_feedback(uuid), chosen_lines(uuid), better_was_answered(), better_board(uuid), better_ask(uuid, uuid, integer[]), answer_tell(uuid, text, text, uuid, text), invite_peek(bytea);
DROP TABLE better_asks;
DELETE FROM rfq_notifications WHERE kind IN ('better_asked', 'better_answered', 'decision_asked', 'decision_approved', 'decision_returned');
ALTER TABLE rfq_notifications DROP CONSTRAINT rfq_notifications_kind_check;
ALTER TABLE rfq_notifications ADD CONSTRAINT rfq_notifications_kind_check CHECK (kind IN ('request_matched', 'request_invited', 'offer_received', 'supplier_selected', 'lines_allocated', 'request_rejected', 'report_resolved',
  'request_revised', 'contact_confirm', 'contacts_opened', 'contact_revoked', 'question_asked', 'question_answered', 'message_received'));
ALTER TABLE request_links DROP COLUMN shows_lines;
