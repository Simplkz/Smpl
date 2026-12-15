-- Standard sign-up: the password is chosen in the registration form and kept only as an Argon2 hash
-- on the pending verification. The account is created when the emailed link is opened.
-- Verifications without a hash keep the earlier flow (the password is set after opening the link).
ALTER TABLE email_verifications
  ADD COLUMN password_hash text CHECK (password_hash IS NULL OR length(password_hash) BETWEEN 20 AND 512);
