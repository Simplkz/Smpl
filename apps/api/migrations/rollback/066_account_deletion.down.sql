-- Rollback of 066_account_deletion.sql: run by hand with the owner role (psql -f). Accounts already deleted stay
-- de-identified (their email and password cannot come back); only the marker column goes.
BEGIN;
DROP FUNCTION prune_personal_data();
DROP FUNCTION account_delete();
DROP POLICY security_events_delete ON security_events;
DROP POLICY passkey_credentials_delete ON passkey_credentials;
DROP FUNCTION account_deletion_blockers();
DROP FUNCTION rfq_transfer_ownership(uuid);
ALTER TABLE users DROP COLUMN deleted_at;
DELETE FROM smpl_schema_migrations WHERE version = '066_account_deletion.sql';
COMMIT;
