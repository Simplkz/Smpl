-- M2: public questions to the seller on product pages, answers, reports and moderation.
-- Unanswered questions are visible only to their author and to the seller's company.
-- Rate limits are starting hypotheses (5 per hour, 20 per day, 3 open per product and author).

CREATE TABLE product_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_ref uuid NOT NULL REFERENCES products (public_ref),
  company_id uuid NOT NULL REFERENCES companies (id),
  asker_id uuid NOT NULL REFERENCES users (id),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL,
  withdrawn_at timestamptz,
  answer text CHECK (length(answer) BETWEEN 1 AND 1000),
  answered_at timestamptz,
  answer_updated_at timestamptz,
  answered_by uuid REFERENCES users (id),
  hidden_at timestamptz,
  hidden_reason text CHECK (length(hidden_reason) BETWEEN 1 AND 1000),
  hidden_by uuid REFERENCES users (id),
  CHECK ((answer IS NULL) = (answered_at IS NULL) AND (answer IS NULL) = (answered_by IS NULL)
    AND (answer IS NULL) = (answer_updated_at IS NULL)),
  CHECK ((hidden_at IS NULL) = (hidden_reason IS NULL) AND (hidden_at IS NULL) = (hidden_by IS NULL)),
  CHECK (withdrawn_at IS NULL OR answer IS NULL)
);
CREATE INDEX product_questions_public_idx ON product_questions (product_ref, answered_at DESC, id DESC)
  WHERE answer IS NOT NULL AND hidden_at IS NULL AND withdrawn_at IS NULL;
CREATE INDEX product_questions_company_idx ON product_questions (company_id, created_at DESC, id DESC) WHERE withdrawn_at IS NULL;
CREATE INDEX product_questions_asker_idx ON product_questions (asker_id, created_at DESC);

CREATE TABLE product_question_reports (
  question_id uuid NOT NULL REFERENCES product_questions (id),
  reporter_id uuid NOT NULL REFERENCES users (id),
  reason text NOT NULL CHECK (reason IN ('spam', 'offensive', 'personal_data', 'not_about_product', 'other')),
  reported_at timestamptz NOT NULL,
  resolved_at timestamptz,
  PRIMARY KEY (question_id, reporter_id)
);
CREATE INDEX product_question_reports_open_idx ON product_question_reports (reported_at) WHERE resolved_at IS NULL;

CREATE TABLE product_question_decisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  question_id uuid NOT NULL REFERENCES product_questions (id),
  moderator_id uuid NOT NULL REFERENCES users (id),
  decision text NOT NULL CHECK (decision IN ('hide', 'keep', 'restore')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  decided_at timestamptz NOT NULL
);

ALTER TABLE product_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_question_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_question_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON product_questions, product_question_reports, product_question_decisions FROM PUBLIC, smpl_app;

-- JSON views -------------------------------------------------------------------------------------

CREATE FUNCTION product_question_json(question public.product_questions) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', (question).id, 'text', (question).body, 'createdAt', (question).created_at,
    'answer', CASE WHEN (question).answer IS NULL THEN NULL ELSE jsonb_build_object(
      'text', (question).answer, 'at', (question).answered_at,
      'edited', (question).answer_updated_at > (question).answered_at) END
  );
$$;

-- Asking -----------------------------------------------------------------------------------------

CREATE FUNCTION ask_product_question(product uuid, question_text text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  seller uuid;
  event_time timestamptz := clock_timestamp();
  created public.product_questions%ROWTYPE;
BEGIN
  IF actor IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM120', MESSAGE = 'Sign in to ask a question';
  END IF;
  SELECT p.company_id INTO seller FROM public.products p
  WHERE p.public_ref = product AND EXISTS (SELECT 1 FROM public.public_catalog_products c WHERE c.public_ref = product);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM121', MESSAGE = 'Product not found';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = seller AND m.user_id = actor) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM124', MESSAGE = 'Company members cannot ask their own company';
  END IF;
  IF question_text IS NULL OR length(question_text) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM133', MESSAGE = 'Question must contain 1-500 characters';
  END IF;
  -- Serialize one author's questions so concurrent requests cannot pass the limits together.
  PERFORM pg_advisory_xact_lock(hashtextextended('product_question:' || actor::text, 0));
  IF (SELECT count(*) FROM public.product_questions q WHERE q.asker_id = actor AND q.created_at > event_time - interval '1 hour') >= 5
    OR (SELECT count(*) FROM public.product_questions q WHERE q.asker_id = actor AND q.created_at > event_time - interval '1 day') >= 20 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM122', MESSAGE = 'Too many questions, try again later';
  END IF;
  IF (SELECT count(*) FROM public.product_questions q
      WHERE q.asker_id = actor AND q.product_ref = product AND q.answer IS NULL
        AND q.withdrawn_at IS NULL AND q.hidden_at IS NULL) >= 3 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM123', MESSAGE = 'Wait for answers to your open questions about this product';
  END IF;
  INSERT INTO public.product_questions (product_ref, company_id, asker_id, body, created_at)
  VALUES (product, seller, actor, question_text, event_time)
  RETURNING * INTO created;
  RETURN public.product_question_json(created) || jsonb_build_object('hidden', false);
END;
$$;

CREATE FUNCTION withdraw_product_question(question uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  existing public.product_questions%ROWTYPE;
BEGIN
  SELECT * INTO existing FROM public.product_questions q
  WHERE q.id = question AND q.asker_id = actor AND q.withdrawn_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM125', MESSAGE = 'Question not found';
  END IF;
  IF existing.answer IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM126', MESSAGE = 'Answered questions cannot be withdrawn';
  END IF;
  UPDATE public.product_questions SET withdrawn_at = clock_timestamp() WHERE id = question;
END;
$$;

-- Reading ----------------------------------------------------------------------------------------

CREATE FUNCTION read_public_product_questions(product uuid, before_question uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH visible_product AS (
    SELECT 1 FROM public.public_catalog_products p WHERE p.public_ref = product
  ),
  answered AS (
    SELECT q FROM public.product_questions q
    WHERE q.product_ref = product AND q.answer IS NOT NULL AND q.hidden_at IS NULL AND q.withdrawn_at IS NULL
  ),
  cursor_question AS (
    SELECT (q).answered_at, (q).id FROM answered WHERE (q).id = before_question
  ),
  page AS (
    SELECT q FROM answered
    WHERE before_question IS NULL OR ((q).answered_at, (q).id) < (SELECT answered_at, id FROM cursor_question)
    ORDER BY (q).answered_at DESC, (q).id DESC LIMIT 11
  ),
  visible AS (SELECT q FROM page ORDER BY (q).answered_at DESC, (q).id DESC LIMIT 10)
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM answered),
    'items', coalesce((SELECT jsonb_agg(public.product_question_json(q) ORDER BY (q).answered_at DESC, (q).id DESC) FROM visible), '[]'::jsonb),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 10
      THEN (SELECT (q).id FROM visible ORDER BY (q).answered_at, (q).id LIMIT 1) ELSE NULL END
  )
  WHERE EXISTS (SELECT 1 FROM visible_product);
$$;

-- The signed-in author's own questions about a product, including unanswered and hidden ones.
CREATE FUNCTION read_my_product_questions(product uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(
    public.product_question_json(q) || jsonb_build_object('hidden', q.hidden_at IS NOT NULL)
    ORDER BY q.created_at DESC, q.id DESC), '[]'::jsonb))
  FROM public.product_questions q
  WHERE q.product_ref = product AND q.withdrawn_at IS NULL
    AND q.asker_id = nullif(current_setting('smpl.user_id', true), '')::uuid;
$$;

CREATE FUNCTION list_seller_questions(question_state text, before_question uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(false);
  result jsonb;
BEGIN
  IF question_state IS NULL OR question_state NOT IN ('unanswered', 'answered', 'all') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM134', MESSAGE = 'Unsupported question filter';
  END IF;
  WITH matching AS (
    SELECT q FROM public.product_questions q
    WHERE q.company_id = company AND q.withdrawn_at IS NULL
      AND (question_state = 'all' OR (question_state = 'answered') = (q.answer IS NOT NULL))
  ),
  page AS (
    SELECT q FROM matching
    WHERE before_question IS NULL OR ((q).created_at, (q).id) < (
      SELECT (c.q).created_at, (c.q).id FROM matching c WHERE (c.q).id = before_question)
    ORDER BY (q).created_at DESC, (q).id DESC LIMIT 51
  ),
  visible AS (SELECT q FROM page ORDER BY (q).created_at DESC, (q).id DESC LIMIT 50)
  SELECT jsonb_build_object(
    'unansweredCount', (SELECT count(*) FROM public.product_questions q
      WHERE q.company_id = company AND q.withdrawn_at IS NULL AND q.answer IS NULL AND q.hidden_at IS NULL),
    'items', coalesce((SELECT jsonb_agg(public.product_question_json(q) || jsonb_build_object(
      'hidden', (q).hidden_at IS NOT NULL,
      'product', (SELECT jsonb_build_object('ref', p.public_ref, 'name', p.name, 'sku', p.sku)
                  FROM public.products p WHERE p.public_ref = (q).product_ref))
      ORDER BY (q).created_at DESC, (q).id DESC) FROM visible), '[]'::jsonb),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 50
      THEN (SELECT (q).id FROM visible ORDER BY (q).created_at, (q).id LIMIT 1) ELSE NULL END
  ) INTO result;
  RETURN result;
END;
$$;

-- Answering --------------------------------------------------------------------------------------

CREATE FUNCTION answer_product_question(question uuid, answer_text text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(false);
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  existing public.product_questions%ROWTYPE;
  event_time timestamptz := clock_timestamp();
BEGIN
  IF answer_text IS NULL OR length(answer_text) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM135', MESSAGE = 'Answer must contain 1-1000 characters';
  END IF;
  SELECT * INTO existing FROM public.product_questions q
  WHERE q.id = question AND q.company_id = company AND q.withdrawn_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM125', MESSAGE = 'Question not found';
  END IF;
  IF existing.hidden_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM136', MESSAGE = 'Hidden questions cannot be answered';
  END IF;
  IF existing.answer IS DISTINCT FROM answer_text THEN
    UPDATE public.product_questions SET
      answer = answer_text, answered_by = actor,
      answered_at = coalesce(answered_at, event_time), answer_updated_at = event_time
    WHERE id = question
    RETURNING * INTO existing;
  END IF;
  RETURN public.product_question_json(existing);
END;
$$;

-- Reports and moderation -------------------------------------------------------------------------

CREATE FUNCTION report_product_question(question uuid, report_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  existing public.product_questions%ROWTYPE;
BEGIN
  -- Only questions the reporter can see: public answered ones, or their own company's questions.
  SELECT * INTO existing FROM public.product_questions q
  WHERE q.id = question AND q.hidden_at IS NULL AND q.withdrawn_at IS NULL
    AND (q.answer IS NOT NULL OR EXISTS (
      SELECT 1 FROM public.company_members m WHERE m.company_id = q.company_id AND m.user_id = actor));
  IF NOT FOUND OR actor IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM125', MESSAGE = 'Question not found';
  END IF;
  IF existing.asker_id = actor THEN
    RAISE EXCEPTION USING ERRCODE = 'SM127', MESSAGE = 'Authors cannot report their own questions';
  END IF;
  IF report_reason IS NULL OR report_reason NOT IN ('spam', 'offensive', 'personal_data', 'not_about_product', 'other') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM128', MESSAGE = 'Unsupported report reason';
  END IF;
  INSERT INTO public.product_question_reports (question_id, reporter_id, reason, reported_at)
  VALUES (question, actor, report_reason, clock_timestamp())
  ON CONFLICT (question_id, reporter_id) DO UPDATE SET reason = EXCLUDED.reason, reported_at = EXCLUDED.reported_at, resolved_at = NULL;
END;
$$;

DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT conname INTO STRICT constraint_name FROM pg_constraint
  WHERE conrelid = 'moderator_audit'::regclass AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%subscription_payment%';
  EXECUTE format('ALTER TABLE moderator_audit DROP CONSTRAINT %I', constraint_name);
END
$$;
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK (
  (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'mfa_invite'))
  OR (actor_user_id IS NOT NULL AND action IN (
    'mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed',
    'mfa_recovery_started', 'mfa_recovery_completed', 'mfa_verify',
    'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment',
    'review_queue', 'review_decision', 'question_queue', 'question_decision'
  ))
);

CREATE FUNCTION list_question_moderation_queue() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  result jsonb;
BEGIN
  IF NOT public.moderator_mfa_active() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM087', MESSAGE = 'Moderator second factor required';
  END IF;
  WITH queued AS (
    SELECT q.*, (SELECT min(r.reported_at) FROM public.product_question_reports r
                 WHERE r.question_id = q.id AND r.resolved_at IS NULL) AS queued_at
    FROM public.product_questions q
    WHERE q.withdrawn_at IS NULL
      AND EXISTS (SELECT 1 FROM public.product_question_reports r WHERE r.question_id = q.id AND r.resolved_at IS NULL)
      AND q.asker_id <> actor
      AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = q.company_id AND m.user_id = actor)
    ORDER BY queued_at, q.id LIMIT 50
  )
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(jsonb_build_object(
    'id', q.id, 'text', q.body, 'answer', q.answer, 'createdAt', q.created_at, 'queuedAt', q.queued_at,
    'hidden', q.hidden_at IS NOT NULL,
    'product', (SELECT jsonb_build_object('ref', p.public_ref, 'name', p.name) FROM public.products p WHERE p.public_ref = q.product_ref),
    'seller', (SELECT jsonb_build_object('slug', c.storefront_slug, 'name', coalesce(c.commercial_name, c.legal_name))
               FROM public.companies c WHERE c.id = q.company_id),
    'reports', (SELECT coalesce(jsonb_object_agg(reason, total), '{}'::jsonb) FROM (
      SELECT r.reason, count(*) AS total FROM public.product_question_reports r
      WHERE r.question_id = q.id AND r.resolved_at IS NULL GROUP BY r.reason) counts)
  ) ORDER BY q.queued_at, q.id), '[]'::jsonb)) INTO result FROM queued q;
  PERFORM public.write_moderator_audit('question_queue', 'succeeded', NULL);
  RETURN result;
END;
$$;

CREATE FUNCTION decide_product_question(question uuid, decision text, decision_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  existing public.product_questions%ROWTYPE;
  event_time timestamptz := clock_timestamp();
BEGIN
  IF NOT public.moderator_mfa_active() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM087', MESSAGE = 'Moderator second factor required';
  END IF;
  IF decision IS NULL OR decision NOT IN ('hide', 'keep', 'restore') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM129', MESSAGE = 'Unsupported question decision';
  END IF;
  IF decision_reason IS NULL OR length(decision_reason) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM130', MESSAGE = 'A decision reason is required';
  END IF;
  SELECT * INTO existing FROM public.product_questions WHERE id = question AND withdrawn_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM125', MESSAGE = 'Question not found';
  END IF;
  IF existing.asker_id = actor OR EXISTS (
    SELECT 1 FROM public.company_members m WHERE m.company_id = existing.company_id AND m.user_id = actor
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM131', MESSAGE = 'Moderators cannot decide on their own questions or companies';
  END IF;
  IF decision = 'restore' AND existing.hidden_at IS NULL OR decision = 'hide' AND existing.hidden_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM132', MESSAGE = 'The question is already in this state';
  END IF;
  UPDATE public.product_questions SET
    hidden_at = CASE decision WHEN 'hide' THEN event_time WHEN 'restore' THEN NULL ELSE hidden_at END,
    hidden_reason = CASE decision WHEN 'hide' THEN decision_reason WHEN 'restore' THEN NULL ELSE hidden_reason END,
    hidden_by = CASE decision WHEN 'hide' THEN actor WHEN 'restore' THEN NULL ELSE hidden_by END
  WHERE id = question;
  UPDATE public.product_question_reports SET resolved_at = event_time WHERE question_id = question AND resolved_at IS NULL;
  INSERT INTO public.product_question_decisions (question_id, moderator_id, decision, reason, decided_at)
  VALUES (question, actor, decision, decision_reason, event_time);
  PERFORM public.write_moderator_audit('question_decision', 'succeeded', question);
  RETURN jsonb_build_object('id', question, 'decision', decision, 'hidden', decision = 'hide'
    OR (decision = 'keep' AND existing.hidden_at IS NOT NULL));
END;
$$;

-- Notifications: the seller's members learn about a new question, the author about the first answer.

ALTER TABLE order_notifications ADD COLUMN question_id uuid REFERENCES product_questions (id);
CREATE INDEX order_notifications_question_idx ON order_notifications (question_id) WHERE question_id IS NOT NULL;

DO $$
DECLARE
  definition text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
  WHERE conrelid = 'order_notifications'::regclass AND conname = 'order_notifications_kind_check';
  EXECUTE 'ALTER TABLE order_notifications DROP CONSTRAINT order_notifications_kind_check';
  -- Keep every existing rule; question kinds carry only a question (and the company for sellers).
  EXECUTE 'ALTER TABLE order_notifications ADD CONSTRAINT order_notifications_kind_check CHECK (('
    || regexp_replace(definition, '^CHECK \((.*)\)$', '\1')
    || ' AND question_id IS NULL) OR (kind IN (''question_asked'', ''question_answered'')'
    || ' AND question_id IS NOT NULL AND (kind = ''question_asked'') = (company_id IS NOT NULL)'
    || ' AND order_id IS NULL AND order_status IS NULL AND order_event_id IS NULL'
    || ' AND subscription_period_start IS NULL AND subscription_deadline IS NULL))';
END
$$;

CREATE UNIQUE INDEX order_notifications_question_once_idx
  ON order_notifications (question_id, recipient_id, kind) WHERE question_id IS NOT NULL;

CREATE POLICY order_notifications_question_insert ON order_notifications FOR INSERT TO CURRENT_USER WITH CHECK (
  pg_trigger_depth() > 0
  AND question_id = nullif(current_setting('smpl.question_notification', true), '')::uuid
);

CREATE POLICY company_members_question_notification ON company_members FOR SELECT TO CURRENT_USER USING (
  pg_trigger_depth() > 0
  AND company_id = nullif(current_setting('smpl.question_notification_company', true), '')::uuid
);

CREATE FUNCTION notify_product_question() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.question_notification = ''
SET smpl.question_notification_company = ''
AS $$
BEGIN
  PERFORM set_config('smpl.question_notification', NEW.id::text, true);
  IF TG_OP = 'INSERT' THEN
    PERFORM set_config('smpl.question_notification_company', NEW.company_id::text, true);
    INSERT INTO public.order_notifications (recipient_id, kind, company_id, question_id, created_at)
    SELECT m.user_id, 'question_asked', NEW.company_id, NEW.id, NEW.created_at
    FROM public.company_members m WHERE m.company_id = NEW.company_id
    ON CONFLICT DO NOTHING;
  ELSIF OLD.answered_at IS NULL AND NEW.answered_at IS NOT NULL THEN
    INSERT INTO public.order_notifications (recipient_id, kind, question_id, created_at)
    VALUES (NEW.asker_id, 'question_answered', NEW.id, NEW.answered_at)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER product_questions_notify AFTER INSERT OR UPDATE OF answered_at ON product_questions
FOR EACH ROW EXECUTE FUNCTION notify_product_question();

-- The notification feed links a question to its product page.
CREATE FUNCTION question_notification_product(question uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('ref', p.public_ref, 'name', p.name)
  FROM public.order_notifications n
  JOIN public.product_questions q ON q.id = n.question_id
  JOIN public.products p ON p.public_ref = q.product_ref
  WHERE n.question_id = question
    AND n.recipient_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION product_question_json(public.product_questions), ask_product_question(uuid, text),
  withdraw_product_question(uuid), read_public_product_questions(uuid, uuid), read_my_product_questions(uuid),
  list_seller_questions(text, uuid), answer_product_question(uuid, text), report_product_question(uuid, text),
  list_question_moderation_queue(), decide_product_question(uuid, text, text), notify_product_question(),
  question_notification_product(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ask_product_question(uuid, text), withdraw_product_question(uuid),
  read_public_product_questions(uuid, uuid), read_my_product_questions(uuid), list_seller_questions(text, uuid),
  answer_product_question(uuid, text), report_product_question(uuid, text), list_question_moderation_queue(),
  decide_product_question(uuid, text, text), question_notification_product(uuid) TO smpl_app;
