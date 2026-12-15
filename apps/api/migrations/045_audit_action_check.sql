-- One definition of the moderator_audit action check on every database (T-003).
-- 038 was first published with a narrower list and a fixed constraint name; databases that applied
-- that version keep it, because applied migrations are never re-run. This migration replaces whatever
-- action check exists with the same list the current 038 creates, so clean databases, databases that
-- applied the first 038 and databases upgraded from the marketplace branches (039-043 without 038)
-- end up identical. Existing rows are kept: the list only grows.
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.moderator_audit'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%mfa_invite%'
  LOOP
    EXECUTE format('ALTER TABLE public.moderator_audit DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END
$$;
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK (
  (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'auditor_grant', 'auditor_revoke', 'mfa_invite'))
  OR (actor_user_id IS NOT NULL AND action IN (
    'mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed', 'mfa_recovery_started', 'mfa_recovery_completed',
    'mfa_verify', 'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment',
    'review_queue', 'review_decision', 'question_queue', 'question_decision', 'claim_queue', 'claim_decision'
  ))
);
