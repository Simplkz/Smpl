-- Rollback of 065_risk_appeals.sql: run by hand with the owner role (psql -f). Risk signals, appeals and their
-- moderator journal rows are lost (the journal check is restored without the four M6 actions).
BEGIN;
DELETE FROM moderator_audit WHERE action IN ('risk_queue', 'risk_decision', 'appeal_queue', 'appeal_decision');
ALTER TABLE moderator_audit DROP CONSTRAINT moderator_audit_action_check;
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK (
  (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'auditor_grant', 'auditor_revoke', 'mfa_invite'))
  OR (actor_user_id IS NOT NULL AND action IN (
    'mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed', 'mfa_recovery_started', 'mfa_recovery_completed',
    'mfa_verify', 'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment',
    'review_queue', 'review_decision', 'question_queue', 'question_decision', 'claim_queue', 'claim_decision',
    'request_queue', 'request_approve', 'request_reject', 'request_open_list', 'request_candidates', 'request_invite',
    'report_queue', 'report_decision', 'company_block', 'company_unblock', 'offer_view', 'metrics_view'
  ))
);
DROP FUNCTION rfq_decide_appeal(uuid, text, text);
DROP FUNCTION rfq_appeal_queue();
DROP FUNCTION rfq_file_appeal(text);
DROP FUNCTION rfq_company_block_status();
DROP FUNCTION rfq_decide_risk(uuid, text, text, boolean);
DROP FUNCTION rfq_risk_queue();
DROP FUNCTION rfq_risk_scan();
DROP POLICY companies_risk ON companies;
DROP POLICY company_members_risk ON company_members;
DROP POLICY security_events_risk ON security_events;
DROP TABLE block_appeals;
DROP TABLE risk_signals;
DELETE FROM smpl_schema_migrations WHERE version = '065_risk_appeals.sql';
COMMIT;
