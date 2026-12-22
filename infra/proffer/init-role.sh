#!/bin/sh
# Runs once, when the database volume is created. The application connects as smpl_app: no superuser, no new roles or
# databases, no way around row-level security. Long or hanging statements of the application are cut off, so one bad
# request cannot hold the database. Nobody but the owner and smpl_app may connect.
set -eu
psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
\getenv app_password PROFFER_APP_PASSWORD
CREATE ROLE smpl_app LOGIN PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 40;
ALTER ROLE smpl_app SET statement_timeout = '15s';
ALTER ROLE smpl_app SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE smpl_app SET lock_timeout = '5s';
GRANT USAGE ON SCHEMA public TO smpl_app;
REVOKE ALL ON DATABASE smpl FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
GRANT CONNECT ON DATABASE smpl TO smpl_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
