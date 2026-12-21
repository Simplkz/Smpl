-- Rollback of 063_passkeys_sessions.sql: run by hand with the owner role (psql -f). Passkeys and security
-- events are lost; sessions stay valid. The migration runner reads only migrations/*.sql, not this folder.
BEGIN;
DROP FUNCTION prune_security_events();
DROP FUNCTION passkey_for_login(bytea);
DROP TABLE security_events;
DROP TABLE passkey_challenges;
DROP TABLE passkey_credentials;
REVOKE UPDATE (last_seen_at) ON sessions FROM smpl_app;
ALTER TABLE sessions DROP COLUMN last_seen_at, DROP COLUMN device, DROP COLUMN method, DROP COLUMN id;
DELETE FROM smpl_schema_migrations WHERE version = '063_passkeys_sessions.sql';
COMMIT;
