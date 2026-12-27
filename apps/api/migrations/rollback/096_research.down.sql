-- Takes back 096_research.sql. All researches, versions and remarks are lost: make a copy first. Switching the service off
-- (UPDATE research_settings SET enabled = false) hides it and keeps the data. The code before TAP-104 must be running.
DROP FUNCTION research_remark(uuid, integer, text, text);
DROP FUNCTION research_version(uuid, integer);
DROP FUNCTION research_fix(uuid, integer, jsonb);
DROP FUNCTION research_archive(uuid, boolean);
DROP FUNCTION research_save(uuid, integer, text, text, text, jsonb);
DROP FUNCTION research_read(uuid);
DROP FUNCTION research_list();
DROP FUNCTION research_own(uuid);
DROP FUNCTION research_require(text);
DROP FUNCTION research_enabled();
DROP TABLE research_remarks;
DROP TABLE research_versions;
DROP FUNCTION guard_research_version();
DROP TABLE researches;
DROP TABLE research_settings;
