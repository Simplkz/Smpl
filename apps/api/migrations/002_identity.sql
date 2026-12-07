CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND length(email) <= 254),
  password_hash text NOT NULL,
  email_verified_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE email_verifications (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  email text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) <= 254),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX email_verifications_expires_idx ON email_verifications (expires_at);

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE auth_rate_limits (
  identity_hash text PRIMARY KEY CHECK (length(identity_hash) = 64),
  window_start bigint NOT NULL,
  attempts integer NOT NULL CHECK (attempts > 0)
);
CREATE INDEX auth_rate_limits_window_idx ON auth_rate_limits (window_start);

GRANT SELECT, INSERT ON users TO smpl_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON email_verifications TO smpl_app;
GRANT SELECT, INSERT, DELETE ON sessions TO smpl_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_rate_limits TO smpl_app;
