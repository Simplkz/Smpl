CREATE TABLE password_resets (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes'),
  consumed_at timestamptz
);
CREATE INDEX password_resets_user_idx ON password_resets (user_id) WHERE consumed_at IS NULL;
CREATE INDEX password_resets_expiry_idx ON password_resets (expires_at);
GRANT SELECT, INSERT, DELETE ON password_resets TO smpl_app;
GRANT UPDATE (consumed_at) ON password_resets TO smpl_app;
GRANT UPDATE (password_hash) ON users TO smpl_app;
