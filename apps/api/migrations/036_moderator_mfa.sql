CREATE TABLE moderator_factors (
  user_id uuid PRIMARY KEY REFERENCES platform_moderators (user_id) ON DELETE CASCADE,
  secret bytea,
  enrollment_hash bytea CHECK (octet_length(enrollment_hash) = 32),
  enrollment_until timestamptz NOT NULL,
  setup_session_hash bytea CHECK (octet_length(setup_session_hash) = 32),
  last_step bigint CHECK (last_step >= 0),
  CHECK (
    (secret IS NULL AND enrollment_hash IS NOT NULL AND setup_session_hash IS NULL AND last_step IS NULL)
    OR (secret IS NOT NULL AND enrollment_hash IS NULL AND ((setup_session_hash IS NULL) = (last_step IS NOT NULL)))
  )
);

CREATE TABLE moderator_recovery_codes (
  user_id uuid NOT NULL REFERENCES moderator_factors (user_id) ON DELETE CASCADE,
  code_hash bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE moderator_sessions (
  token_hash bytea PRIMARY KEY REFERENCES sessions (token_hash) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES moderator_factors (user_id) ON DELETE CASCADE,
  verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX moderator_sessions_user_idx ON moderator_sessions (user_id);

ALTER TABLE moderator_factors ENABLE ROW LEVEL SECURITY;
ALTER TABLE moderator_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE moderator_sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY moderator_factor_self ON moderator_factors TO smpl_app
  USING (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
CREATE POLICY moderator_recovery_self ON moderator_recovery_codes TO smpl_app
  USING (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
CREATE POLICY moderator_session_self ON moderator_sessions TO smpl_app
  USING (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid);

GRANT SELECT, UPDATE (secret, enrollment_hash, enrollment_until, setup_session_hash, last_step)
  ON moderator_factors TO smpl_app;
GRANT SELECT, INSERT, DELETE ON moderator_recovery_codes, moderator_sessions TO smpl_app;

CREATE FUNCTION moderator_mfa_active() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.moderator_sessions m
    JOIN public.sessions s ON s.token_hash = m.token_hash AND s.user_id = m.user_id
    WHERE m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
      AND m.token_hash = decode(nullif(current_setting('smpl.moderator_session', true), ''), 'hex')
      AND s.expires_at > statement_timestamp() AND m.verified_at > statement_timestamp() - interval '8 hours'
  );
$$;
REVOKE ALL ON FUNCTION moderator_mfa_active() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION moderator_mfa_active() TO smpl_app;

ALTER POLICY company_moderation_read ON companies USING (
  current_setting('smpl.moderation', true) = 'on' AND verification_status <> 'draft'
  AND public.moderator_mfa_active()
  AND NOT EXISTS (SELECT 1 FROM company_members WHERE company_id = companies.id)
);
ALTER POLICY company_moderation_update ON companies USING (
  current_setting('smpl.moderation', true) = 'on'
  AND id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND public.moderator_mfa_active()
  AND NOT EXISTS (SELECT 1 FROM company_members WHERE company_id = companies.id)
);

ALTER FUNCTION verify_company_subscription_payment(text, numeric, date)
  RENAME TO verify_company_subscription_payment_verified;
REVOKE ALL ON FUNCTION verify_company_subscription_payment_verified(text, numeric, date) FROM PUBLIC, smpl_app;

CREATE FUNCTION verify_company_subscription_payment(payment_reference text, amount numeric, bank_date date)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT public.moderator_mfa_active() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM087', MESSAGE = 'Moderator second factor required';
  END IF;
  RETURN public.verify_company_subscription_payment_verified(payment_reference, amount, bank_date);
END;
$$;
REVOKE ALL ON FUNCTION verify_company_subscription_payment(text, numeric, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION verify_company_subscription_payment(text, numeric, date) TO smpl_app;
