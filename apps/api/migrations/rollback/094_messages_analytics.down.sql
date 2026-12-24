-- Rollback of 094: no messages and no figures. The conversations and their notices are deleted: take a copy first if there are any.
DROP FUNCTION rfq_analytics(text, integer), message_report(bigint, text, text), message_send(uuid, text), message_list(uuid, bigint), message_threads(text),
  message_side(uuid, boolean), message_open(uuid), message_agreed(uuid);
DROP TABLE rfq_message_reads, rfq_messages;
DELETE FROM rfq_notifications WHERE kind = 'message_received';
ALTER TABLE rfq_notifications DROP CONSTRAINT rfq_notifications_kind_check;
ALTER TABLE rfq_notifications ADD CONSTRAINT rfq_notifications_kind_check CHECK (kind IN ('request_matched', 'request_invited', 'offer_received',
  'supplier_selected', 'lines_allocated', 'request_rejected', 'report_resolved', 'request_revised', 'contact_confirm', 'contacts_opened',
  'contact_revoked', 'question_asked', 'question_answered'));
