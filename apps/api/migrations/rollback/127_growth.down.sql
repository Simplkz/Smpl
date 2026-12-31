-- Takes back 127. Lost are the counters, the marks and the founder's journal (stages, prices, costs): export it first. Companies, requests,
-- offers and the list of the pilot stay.
DROP FUNCTION growth_report(integer, boolean), growth_tasks(), founder_companies(text), founder_journal_read(), founder_cancel(bigint), founder_write(jsonb), founder_lines(),
  rfq_require_founder(), product_mark(text), product_look(uuid), product_count(text), growth_day(timestamptz);
DROP TRIGGER founder_access_given ON platform_moderators;
DROP TRIGGER founder_access_changed ON platform_moderators;
DROP FUNCTION founder_access_note();
DROP TABLE founder_journal, request_looks, product_marks, product_counters;
DROP FUNCTION founder_journal_keep();
ALTER TABLE platform_moderators DROP COLUMN founder;
