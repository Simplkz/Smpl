-- Takes back 103: the uploaded files, the journal, the plans and the counters go. The researches and their versions stay.
DROP FUNCTION research_carry(uuid, integer), research_past_prices(uuid), research_remove_document(uuid, uuid), research_confirm_document(uuid, uuid, integer),
  research_document_file(uuid, uuid), research_document(uuid, uuid), research_add_document(uuid, text, text, text, bytea, bytea, jsonb), research_may_upload(uuid, integer, bytea),
  research_documents_of(uuid), research_document_part(research_documents), intelligence_state(), intelligence_spend(text), research_history(uuid), research_log(uuid, text, text);
DROP TABLE intelligence_usage, company_intelligence, intelligence_plans, research_journal, research_documents;
DROP FUNCTION guard_research_journal();
ALTER TABLE research_settings DROP COLUMN limits_enforced, DROP COLUMN company_bytes, DROP COLUMN daily_uploads;
