-- Local development and CI only. Provision production roles and credentials separately.
DO $$
BEGIN
  CREATE ROLE smpl_app LOGIN PASSWORD 'smpl_local_app'
    NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END
$$;

GRANT USAGE ON SCHEMA public TO smpl_app;
