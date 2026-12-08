CREATE TABLE platform_moderators (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  granted_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE platform_moderators ENABLE ROW LEVEL SECURITY;
CREATE POLICY moderator_self_read ON platform_moderators FOR SELECT
  USING (user_id = nullif(current_setting('smpl.user_id', true), '')::uuid);
GRANT SELECT (user_id) ON platform_moderators TO smpl_app;

ALTER TABLE companies
  ADD COLUMN verification_status text NOT NULL DEFAULT 'draft'
    CHECK (verification_status IN ('draft', 'pending', 'approved', 'rejected')),
  ADD COLUMN verification_reason text CHECK (length(btrim(verification_reason)) BETWEEN 1 AND 1000),
  ADD COLUMN submitted_at timestamptz,
  ADD COLUMN decided_at timestamptz,
  ADD COLUMN published_at timestamptz,
  ADD CONSTRAINT company_publication_requires_approval
    CHECK (published_at IS NULL OR verification_status = 'approved'),
  ADD CONSTRAINT company_verification_dates CHECK (
    (verification_status = 'draft' AND submitted_at IS NULL AND decided_at IS NULL)
    OR (verification_status = 'pending' AND submitted_at IS NOT NULL AND decided_at IS NULL)
    OR (verification_status IN ('approved', 'rejected') AND submitted_at IS NOT NULL AND decided_at IS NOT NULL)
  ),
  ADD CONSTRAINT company_rejection_requires_reason CHECK (
    verification_status <> 'rejected' OR verification_reason IS NOT NULL
  );

CREATE INDEX companies_verification_queue_idx ON companies (verification_status, submitted_at, id)
  WHERE verification_status <> 'draft';

CREATE TABLE company_verification_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies (id),
  actor_id uuid NOT NULL REFERENCES users (id),
  action text NOT NULL CHECK (action IN ('pending', 'approved', 'rejected', 'published')),
  reason text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE POLICY company_moderation_read ON companies FOR SELECT USING (
  current_setting('smpl.moderation', true) = 'on'
  AND verification_status <> 'draft'
  AND EXISTS (SELECT 1 FROM platform_moderators)
  AND NOT EXISTS (SELECT 1 FROM company_members WHERE company_id = companies.id)
);

CREATE POLICY company_moderation_update ON companies FOR UPDATE USING (
  current_setting('smpl.moderation', true) = 'on'
  AND id = nullif(current_setting('smpl.company_id', true), '')::uuid
  AND EXISTS (SELECT 1 FROM platform_moderators)
  AND NOT EXISTS (SELECT 1 FROM company_members WHERE company_id = companies.id)
);

GRANT UPDATE (verification_status, verification_reason, submitted_at, decided_at, published_at)
  ON companies TO smpl_app;

CREATE FUNCTION guard_company_verification() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  is_owner boolean;
  is_member boolean;
  is_moderator boolean;
  identity_changed boolean;
BEGIN
  identity_changed := (NEW.legal_name, NEW.business_type, NEW.commercial_name)
    IS DISTINCT FROM (OLD.legal_name, OLD.business_type, OLD.commercial_name);

  IF identity_changed AND (OLD.verification_status IN ('pending', 'approved')
      OR current_setting('smpl.moderation', true) = 'on') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM001', MESSAGE = 'Company profile is locked during and after verification';
  END IF;

  IF (NEW.verification_status, NEW.verification_reason, NEW.submitted_at, NEW.decided_at, NEW.published_at)
     IS NOT DISTINCT FROM
     (OLD.verification_status, OLD.verification_reason, OLD.submitted_at, OLD.decided_at, OLD.published_at) THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.company_members
                 WHERE company_id = OLD.id AND user_id = actor AND role = 'owner'),
         EXISTS (SELECT 1 FROM public.company_members WHERE company_id = OLD.id AND user_id = actor),
         EXISTS (SELECT 1 FROM public.platform_moderators WHERE user_id = actor)
    INTO is_owner, is_member, is_moderator;

  IF NEW.verification_status = 'pending' AND OLD.verification_status IN ('draft', 'rejected')
     AND is_owner AND current_setting('smpl.moderation', true) IS DISTINCT FROM 'on'
     AND NEW.published_at IS NULL AND NEW.verification_reason IS NULL
     AND NEW.decided_at IS NULL AND NEW.submitted_at IS NOT NULL THEN
    INSERT INTO public.company_verification_events (company_id, actor_id, action)
      VALUES (OLD.id, actor, 'pending');
  ELSIF OLD.verification_status = 'pending' AND NEW.verification_status IN ('approved', 'rejected')
     AND is_moderator AND NOT is_member AND current_setting('smpl.moderation', true) = 'on'
     AND NOT identity_changed AND NEW.published_at IS NULL
     AND NEW.submitted_at IS NOT DISTINCT FROM OLD.submitted_at AND NEW.decided_at IS NOT NULL THEN
    INSERT INTO public.company_verification_events (company_id, actor_id, action, reason)
      VALUES (OLD.id, actor, NEW.verification_status, NEW.verification_reason);
  ELSIF OLD.verification_status = 'approved' AND NEW.verification_status = 'approved'
     AND is_owner AND current_setting('smpl.moderation', true) IS DISTINCT FROM 'on'
     AND OLD.published_at IS NULL AND NEW.published_at IS NOT NULL
     AND (NEW.verification_reason, NEW.submitted_at, NEW.decided_at)
        IS NOT DISTINCT FROM (OLD.verification_reason, OLD.submitted_at, OLD.decided_at) THEN
    INSERT INTO public.company_verification_events (company_id, actor_id, action)
      VALUES (OLD.id, actor, 'published');
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'SM002', MESSAGE = 'Company verification transition is not allowed';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION guard_company_verification() FROM PUBLIC;

CREATE TRIGGER company_verification_guard BEFORE UPDATE ON companies
  FOR EACH ROW EXECUTE FUNCTION guard_company_verification();
