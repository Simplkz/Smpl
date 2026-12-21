-- M2 / TAP-041 (ADR-0003): passkeys, the list of a user's sessions and security events.
-- Passkeys: only the public key, the credential id and a counter are kept; biometrics never leave the device.
-- Sessions get an id (the token hash stays secret), the sign-in method, a short device label and the last activity.
-- Security events: what happened to a user's sign-in, kept 12 months, visible only to that user.
-- Rollback: migrations/rollback/063_passkeys_sessions.down.sql.

ALTER TABLE sessions
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN method text NOT NULL DEFAULT 'password'
    CHECK (method IN ('password', 'passkey', 'email_link', 'password_reset')),
  ADD COLUMN device text CHECK (length(device) BETWEEN 1 AND 80),
  ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();
GRANT UPDATE (last_seen_at) ON sessions TO smpl_app;

CREATE TABLE passkey_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  credential_id bytea NOT NULL UNIQUE CHECK (octet_length(credential_id) BETWEEN 16 AND 1023),
  public_key bytea NOT NULL CHECK (octet_length(public_key) BETWEEN 32 AND 1100),
  algorithm integer NOT NULL CHECK (algorithm IN (-7, -8, -257)),
  sign_count bigint NOT NULL DEFAULT 0 CHECK (sign_count BETWEEN 0 AND 4294967295),
  backed_up boolean NOT NULL DEFAULT false,
  transports text[] NOT NULL DEFAULT '{}' CHECK (cardinality(transports) <= 6),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX passkey_credentials_user ON passkey_credentials (user_id, created_at);

-- One-time challenges, kept as hashes. A registration challenge belongs to a signed-in user and session;
-- a sign-in challenge belongs to the browser that asked for it (a short-lived cookie, its hash here).
CREATE TABLE passkey_challenges (
  challenge_hash bytea PRIMARY KEY CHECK (octet_length(challenge_hash) = 32),
  purpose text NOT NULL CHECK (purpose IN ('register', 'login')),
  user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  browser_hash bytea NOT NULL CHECK (octet_length(browser_hash) = 32),
  expires_at timestamptz NOT NULL,
  CHECK ((purpose = 'register') = (user_id IS NOT NULL))
);
CREATE INDEX passkey_challenges_expires ON passkey_challenges (expires_at);

CREATE TABLE security_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('login_password', 'login_passkey', 'passkey_added', 'passkey_removed',
    'passkey_clone_suspected', 'session_revoked', 'other_sessions_revoked', 'password_reset')),
  device text CHECK (length(device) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_events_user ON security_events (user_id, created_at DESC);

ALTER TABLE passkey_credentials ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE security_events ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY passkey_self ON passkey_credentials TO smpl_app
  USING (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
CREATE POLICY security_event_self ON security_events TO smpl_app
  USING (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE ON passkey_credentials TO smpl_app;
GRANT UPDATE (sign_count, backed_up, last_used_at) ON passkey_credentials TO smpl_app;
-- The user cannot erase their own security events; only the retention function below removes old ones.
GRANT SELECT, INSERT ON security_events TO smpl_app;
-- Challenges are reached before sign-in, like email_verifications: only hashes, one use, five minutes.
GRANT SELECT, INSERT, DELETE ON passkey_challenges TO smpl_app;

-- Sign-in with a passkey starts without a user: the credential id leads to its owner and public key, nothing else.
CREATE FUNCTION passkey_for_login(credential bytea)
RETURNS TABLE (id uuid, user_id uuid, public_key bytea, algorithm integer, sign_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.id, p.user_id, p.public_key, p.algorithm, p.sign_count
  FROM public.passkey_credentials p WHERE p.credential_id = credential;
$$;
REVOKE ALL ON FUNCTION passkey_for_login(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION passkey_for_login(bytea) TO smpl_app;

-- Retention: security events older than 12 months are removed in batches by the periodic cleanup.
CREATE FUNCTION prune_security_events() RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH old AS (
    DELETE FROM public.security_events WHERE id IN (
      SELECT id FROM public.security_events WHERE created_at < now() - interval '12 months' ORDER BY id LIMIT 1000
    ) RETURNING 1
  )
  SELECT count(*)::integer FROM old;
$$;
REVOKE ALL ON FUNCTION prune_security_events() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION prune_security_events() TO smpl_app;
