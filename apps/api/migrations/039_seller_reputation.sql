-- M1: shipping deadlines, cancellation reasons, verified product reviews and seller reputation (ADR-002 v1).
-- Error codes SM100-SM119 belong to this migration.

-- Shipping deadline -------------------------------------------------------------------------------

ALTER TABLE companies
  ADD COLUMN handling_days smallint NOT NULL DEFAULT 2 CHECK (handling_days BETWEEN 1 AND 10);

ALTER TABLE buyer_orders ADD COLUMN ship_by timestamptz;

-- End of the Nth working day (Monday-Friday) after the local day of start_at. Public holidays are not
-- excluded yet; see docs/marketplace-roadmap.md.
CREATE FUNCTION shipping_deadline(start_at timestamptz, days integer) RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  local_day date := (start_at AT TIME ZONE 'Asia/Oral')::date;
  remaining integer := days;
BEGIN
  IF start_at IS NULL OR days IS NULL OR days < 1 THEN
    RETURN NULL;
  END IF;
  WHILE remaining > 0 LOOP
    local_day := local_day + 1;
    IF extract(isodow FROM local_day) < 6 THEN
      remaining := remaining - 1;
    END IF;
  END LOOP;
  RETURN (local_day + 1)::timestamp AT TIME ZONE 'Asia/Oral';
END;
$$;

-- The deadline is fixed when the seller records the payment, using the handling time in force at
-- that moment. Orders paid before this migration keep no deadline and are not counted as late.
CREATE FUNCTION set_order_shipping_deadline() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid' AND NEW.ship_by IS NULL THEN
    NEW.ship_by := public.shipping_deadline(NEW.updated_at,
      (SELECT c.handling_days FROM public.companies c WHERE c.id = NEW.company_id));
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER buyer_orders_shipping_deadline BEFORE UPDATE OF status ON buyer_orders
  FOR EACH ROW EXECUTE FUNCTION set_order_shipping_deadline();

CREATE FUNCTION set_company_handling_days(days integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
BEGIN
  IF days IS NULL OR days NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM100', MESSAGE = 'Handling time must be 1-10 working days';
  END IF;
  UPDATE public.companies SET handling_days = days WHERE id = company;
  RETURN days;
END;
$$;

-- Cancellation reasons ----------------------------------------------------------------------------

CREATE TABLE order_cancellations (
  order_id uuid PRIMARY KEY REFERENCES buyer_orders (id),
  company_id uuid NOT NULL REFERENCES companies (id),
  reason text NOT NULL CHECK (reason IN ('buyer_request', 'no_payment', 'out_of_stock', 'cannot_fulfil', 'other')),
  previous_status text NOT NULL CHECK (previous_status IN ('reserved', 'confirmed')),
  cancelled_at timestamptz NOT NULL,
  buyer_confirmed_at timestamptz,
  CHECK (buyer_confirmed_at IS NULL OR reason = 'buyer_request')
);
ALTER TABLE order_cancellations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON order_cancellations FROM PUBLIC, smpl_app;

CREATE FUNCTION cancel_seller_order(order_ref uuid, cancel_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
  previous text;
  invoiced timestamptz;
BEGIN
  IF cancel_reason IS NULL OR cancel_reason NOT IN ('buyer_request', 'no_payment', 'out_of_stock', 'cannot_fulfil', 'other') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM101', MESSAGE = 'Unsupported cancellation reason';
  END IF;
  SELECT o.status INTO previous FROM public.buyer_orders o
  WHERE o.id = order_ref AND o.company_id = company FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  IF previous = 'cancelled' THEN
    RETURN;
  END IF;
  IF cancel_reason = 'no_payment' THEN
    SELECT i.issued_at INTO invoiced FROM public.order_invoices i WHERE i.order_id = order_ref AND i.company_id = company;
    IF previous <> 'confirmed' OR invoiced IS NULL OR invoiced > clock_timestamp() - interval '3 days' THEN
      RAISE EXCEPTION USING ERRCODE = 'SM102', MESSAGE = 'Invoice payment term has not expired';
    END IF;
  END IF;
  PERFORM public.change_seller_order(order_ref, 'cancelled');
  INSERT INTO public.order_cancellations (order_id, company_id, reason, previous_status, cancelled_at)
  VALUES (order_ref, company, cancel_reason, previous, clock_timestamp());
END;
$$;

CREATE FUNCTION confirm_order_cancellation_request(order_ref uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  UPDATE public.order_cancellations c SET buyer_confirmed_at = coalesce(c.buyer_confirmed_at, clock_timestamp())
  FROM public.buyer_orders o
  WHERE c.order_id = order_ref AND o.id = c.order_id AND c.reason = 'buyer_request'
    AND o.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM103', MESSAGE = 'No cancellation request to confirm';
  END IF;
END;
$$;

-- Shipping deadline and cancellation reason, readable by the buyer or by members of the seller company.
CREATE FUNCTION read_order_service_terms(order_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'shipBy', o.ship_by,
    'cancellation', (SELECT jsonb_build_object('reason', c.reason, 'cancelledAt', c.cancelled_at,
      'buyerConfirmedAt', c.buyer_confirmed_at) FROM public.order_cancellations c WHERE c.order_id = o.id)
  )
  FROM public.buyer_orders o
  WHERE o.id = order_ref AND (
    (nullif(current_setting('smpl.company_id', true), '') IS NULL
      AND o.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
    OR (o.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid AND EXISTS (
      SELECT 1 FROM public.company_members m WHERE m.company_id = o.company_id
        AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    ))
  );
$$;

-- Verified product reviews ------------------------------------------------------------------------

CREATE TABLE product_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  product_ref uuid NOT NULL,
  buyer_id uuid NOT NULL REFERENCES users (id),
  company_id uuid NOT NULL REFERENCES companies (id),
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body text CHECK (body IS NULL OR length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  auto_flag text CHECK (auto_flag IN ('repeat_buyer', 'duplicate_text')),
  flag_resolved_at timestamptz,
  hidden_at timestamptz,
  hidden_reason text CHECK (length(hidden_reason) BETWEEN 1 AND 1000),
  hidden_by uuid REFERENCES users (id),
  seller_reply text CHECK (length(seller_reply) BETWEEN 1 AND 1000),
  seller_replied_at timestamptz,
  replied_by uuid REFERENCES users (id),
  FOREIGN KEY (order_id, product_ref) REFERENCES buyer_order_items (order_id, product_ref),
  UNIQUE (order_id, product_ref),
  CHECK ((hidden_at IS NULL) = (hidden_reason IS NULL) AND (hidden_at IS NULL) = (hidden_by IS NULL)),
  CHECK ((seller_reply IS NULL) = (seller_replied_at IS NULL) AND (seller_reply IS NULL) = (replied_by IS NULL)),
  CHECK (flag_resolved_at IS NULL OR auto_flag IS NOT NULL)
);
CREATE INDEX product_reviews_product_idx ON product_reviews (product_ref, created_at DESC, id DESC) WHERE hidden_at IS NULL;
CREATE INDEX product_reviews_company_idx ON product_reviews (company_id, created_at DESC, id DESC);
CREATE INDEX product_reviews_buyer_idx ON product_reviews (buyer_id, company_id, created_at DESC);
CREATE INDEX product_reviews_flag_idx ON product_reviews (created_at) WHERE auto_flag IS NOT NULL AND flag_resolved_at IS NULL;

CREATE TABLE product_review_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  review_id uuid NOT NULL REFERENCES product_reviews (id),
  rating smallint NOT NULL,
  body text,
  recorded_at timestamptz NOT NULL
);
CREATE INDEX product_review_versions_review_idx ON product_review_versions (review_id, id);

CREATE TABLE product_review_reports (
  review_id uuid NOT NULL REFERENCES product_reviews (id),
  reporter_id uuid NOT NULL REFERENCES users (id),
  reason text NOT NULL CHECK (reason IN ('spam', 'offensive', 'personal_data', 'not_about_product', 'fake', 'other')),
  reported_at timestamptz NOT NULL,
  resolved_at timestamptz,
  PRIMARY KEY (review_id, reporter_id)
);
CREATE INDEX product_review_reports_open_idx ON product_review_reports (reported_at) WHERE resolved_at IS NULL;

CREATE TABLE product_review_decisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  review_id uuid NOT NULL REFERENCES product_reviews (id),
  moderator_id uuid NOT NULL REFERENCES users (id),
  decision text NOT NULL CHECK (decision IN ('hide', 'keep', 'restore')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  decided_at timestamptz NOT NULL
);

ALTER TABLE product_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_review_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_review_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_review_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON product_reviews, product_review_versions, product_review_reports, product_review_decisions FROM PUBLIC, smpl_app;

CREATE FUNCTION submit_product_review(order_ref uuid, product uuid, stars integer, review_text text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  target public.buyer_orders%ROWTYPE;
  completed timestamptz;
  created uuid;
  flag text;
  event_time timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO target FROM public.buyer_orders o WHERE o.id = order_ref AND o.buyer_id = actor;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  IF target.status <> 'completed' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM104', MESSAGE = 'Only completed orders can be reviewed';
  END IF;
  SELECT max(e.occurred_at) INTO completed FROM public.seller_order_events e
  WHERE e.order_id = order_ref AND e.to_status = 'completed';
  IF completed IS NULL OR completed < event_time - interval '90 days' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM105', MESSAGE = 'The review period has ended';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.buyer_order_items i WHERE i.order_id = order_ref AND i.product_ref = product) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM106', MESSAGE = 'The product is not part of this order';
  END IF;
  IF EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = target.company_id AND m.user_id = actor) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM107', MESSAGE = 'Company members cannot review their own products';
  END IF;
  IF stars IS NULL OR stars NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM108', MESSAGE = 'Rating must be 1-5';
  END IF;

  -- Signals queue a review for moderation; they never hide it automatically.
  IF review_text IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.product_reviews r
    WHERE r.company_id = target.company_id AND r.buyer_id <> actor AND r.body IS NOT NULL
      AND lower(btrim(r.body)) = lower(btrim(review_text))
  ) THEN
    flag := 'duplicate_text';
  ELSIF (SELECT count(*) FROM public.product_reviews r
         WHERE r.company_id = target.company_id AND r.buyer_id = actor
           AND r.created_at > event_time - interval '30 days') >= 2 THEN
    flag := 'repeat_buyer';
  END IF;

  INSERT INTO public.product_reviews (order_id, product_ref, buyer_id, company_id, rating, body, created_at, updated_at, auto_flag)
  VALUES (order_ref, product, actor, target.company_id, stars, review_text, event_time, event_time, flag)
  ON CONFLICT (order_id, product_ref) DO NOTHING
  RETURNING id INTO created;
  IF created IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM109', MESSAGE = 'This product is already reviewed for this order';
  END IF;
  INSERT INTO public.product_review_versions (review_id, rating, body, recorded_at)
  VALUES (created, stars, review_text, event_time);
  RETURN created;
END;
$$;

CREATE FUNCTION update_product_review(review_ref uuid, stars integer, review_text text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  existing public.product_reviews%ROWTYPE;
  event_time timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO existing FROM public.product_reviews r
  WHERE r.id = review_ref AND r.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM110', MESSAGE = 'Review not found';
  END IF;
  IF stars IS NULL OR stars NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM108', MESSAGE = 'Rating must be 1-5';
  END IF;
  IF (existing.rating, existing.body) IS NOT DISTINCT FROM (stars::smallint, review_text) THEN
    RETURN;
  END IF;
  IF existing.hidden_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM111', MESSAGE = 'Hidden reviews cannot be edited';
  END IF;
  IF existing.created_at < event_time - interval '30 days' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM112', MESSAGE = 'The edit period has ended';
  END IF;
  UPDATE public.product_reviews SET rating = stars, body = review_text, updated_at = event_time WHERE id = review_ref;
  INSERT INTO public.product_review_versions (review_id, rating, body, recorded_at)
  VALUES (review_ref, stars, review_text, event_time);
END;
$$;

CREATE FUNCTION reply_to_product_review(review_ref uuid, reply text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
BEGIN
  IF reply IS NULL OR length(reply) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM113', MESSAGE = 'Reply must contain 1-1000 characters';
  END IF;
  UPDATE public.product_reviews
  SET seller_reply = reply, seller_replied_at = clock_timestamp(),
      replied_by = nullif(current_setting('smpl.user_id', true), '')::uuid
  WHERE id = review_ref AND company_id = company AND seller_reply IS DISTINCT FROM reply;
  IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM public.product_reviews WHERE id = review_ref AND company_id = company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM110', MESSAGE = 'Review not found';
  END IF;
END;
$$;

CREATE FUNCTION report_product_review(review_ref uuid, report_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  author uuid;
BEGIN
  SELECT r.buyer_id INTO author FROM public.product_reviews r WHERE r.id = review_ref AND r.hidden_at IS NULL;
  IF NOT FOUND OR actor IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM110', MESSAGE = 'Review not found';
  END IF;
  IF author = actor THEN
    RAISE EXCEPTION USING ERRCODE = 'SM114', MESSAGE = 'Authors cannot report their own reviews';
  END IF;
  IF report_reason IS NULL OR report_reason NOT IN ('spam', 'offensive', 'personal_data', 'not_about_product', 'fake', 'other') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM115', MESSAGE = 'Unsupported report reason';
  END IF;
  INSERT INTO public.product_review_reports (review_id, reporter_id, reason, reported_at)
  VALUES (review_ref, actor, report_reason, clock_timestamp())
  ON CONFLICT (review_id, reporter_id) DO UPDATE SET reason = EXCLUDED.reason, reported_at = EXCLUDED.reported_at, resolved_at = NULL;
END;
$$;

CREATE FUNCTION product_review_json(review public.product_reviews) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', (review).id, 'rating', (review).rating, 'text', (review).body,
    'createdAt', (review).created_at, 'edited', (review).updated_at > (review).created_at,
    'reply', CASE WHEN (review).seller_reply IS NULL THEN NULL
      ELSE jsonb_build_object('text', (review).seller_reply, 'at', (review).seller_replied_at) END
  );
$$;

CREATE FUNCTION review_rating_summary(ratings smallint[]) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'count', coalesce(cardinality(ratings), 0),
    'average', CASE WHEN coalesce(cardinality(ratings), 0) = 0 THEN NULL
      ELSE round((SELECT avg(value) FROM unnest(ratings) value), 1)::text END,
    'distribution', jsonb_build_object(
      '5', (SELECT count(*) FROM unnest(ratings) value WHERE value = 5),
      '4', (SELECT count(*) FROM unnest(ratings) value WHERE value = 4),
      '3', (SELECT count(*) FROM unnest(ratings) value WHERE value = 3),
      '2', (SELECT count(*) FROM unnest(ratings) value WHERE value = 2),
      '1', (SELECT count(*) FROM unnest(ratings) value WHERE value = 1))
  );
$$;

CREATE FUNCTION read_public_product_reviews(product uuid, before_review uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH visible_product AS (
    SELECT 1 FROM public.public_catalog_products p WHERE p.public_ref = product
  ),
  cursor_review AS (
    SELECT r.created_at, r.id FROM public.product_reviews r
    WHERE r.id = before_review AND r.product_ref = product AND r.hidden_at IS NULL
  ),
  page AS (
    SELECT r FROM public.product_reviews r
    WHERE r.product_ref = product AND r.hidden_at IS NULL
      AND (before_review IS NULL OR (r.created_at, r.id) < (SELECT created_at, id FROM cursor_review))
    ORDER BY r.created_at DESC, r.id DESC LIMIT 21
  ),
  visible AS (SELECT r FROM page ORDER BY (r).created_at DESC, (r).id DESC LIMIT 20)
  SELECT jsonb_build_object(
    'summary', public.review_rating_summary(ARRAY(
      SELECT r.rating FROM public.product_reviews r WHERE r.product_ref = product AND r.hidden_at IS NULL)),
    'items', coalesce((SELECT jsonb_agg(public.product_review_json(r) ORDER BY (r).created_at DESC, (r).id DESC) FROM visible), '[]'::jsonb),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 20
      THEN (SELECT (r).id FROM visible ORDER BY (r).created_at, (r).id LIMIT 1) ELSE NULL END
  )
  WHERE EXISTS (SELECT 1 FROM visible_product);
$$;

-- Review state of every item in one of the buyer's orders. openUntil is null when no new review is possible.
CREATE FUNCTION read_buyer_order_reviews(order_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH target AS (
    SELECT o.id, o.company_id, o.buyer_id, (
      SELECT max(e.occurred_at) + interval '90 days' FROM public.seller_order_events e
      WHERE e.order_id = o.id AND e.to_status = 'completed'
    ) AS open_until
    FROM public.buyer_orders o
    WHERE o.id = order_ref AND o.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid
      AND o.status = 'completed'
  )
  SELECT jsonb_build_object(
    'openUntil', CASE WHEN t.open_until > statement_timestamp() AND NOT EXISTS (
      SELECT 1 FROM public.company_members m WHERE m.company_id = t.company_id AND m.user_id = t.buyer_id
    ) THEN t.open_until END,
    'items', (SELECT jsonb_agg(jsonb_build_object(
      'productRef', i.product_ref, 'sku', i.sku, 'name', i.name,
      'review', (SELECT public.product_review_json(r) || jsonb_build_object(
          'editableUntil', r.created_at + interval '30 days', 'hidden', r.hidden_at IS NOT NULL)
        FROM public.product_reviews r WHERE r.order_id = i.order_id AND r.product_ref = i.product_ref)
    ) ORDER BY i.sku, i.product_ref) FROM public.buyer_order_items i WHERE i.order_id = t.id)
  )
  FROM target t;
$$;

CREATE FUNCTION list_seller_reviews(before_review uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(false);
  result jsonb;
BEGIN
  WITH page AS (
    SELECT r, i.name, i.sku FROM public.product_reviews r
    JOIN public.buyer_order_items i ON i.order_id = r.order_id AND i.product_ref = r.product_ref
    WHERE r.company_id = company
      AND (before_review IS NULL OR (r.created_at, r.id) < (
        SELECT c.created_at, c.id FROM public.product_reviews c WHERE c.id = before_review AND c.company_id = company))
    ORDER BY r.created_at DESC, r.id DESC LIMIT 51
  ),
  visible AS (SELECT * FROM page ORDER BY (r).created_at DESC, (r).id DESC LIMIT 50)
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(public.product_review_json(r) || jsonb_build_object(
      'orderId', (r).order_id, 'product', jsonb_build_object('ref', (r).product_ref, 'name', name, 'sku', sku),
      'hidden', (r).hidden_at IS NOT NULL) ORDER BY (r).created_at DESC, (r).id DESC) FROM visible), '[]'::jsonb),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 50
      THEN (SELECT (r).id FROM visible ORDER BY (r).created_at, (r).id LIMIT 1) ELSE NULL END
  ) INTO result;
  RETURN result;
END;
$$;

-- Review moderation -------------------------------------------------------------------------------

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
    'review_queue', 'review_decision'
  ))
);

CREATE FUNCTION list_review_moderation_queue() RETURNS jsonb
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
    SELECT r.*, least(
      (SELECT min(p.reported_at) FROM public.product_review_reports p WHERE p.review_id = r.id AND p.resolved_at IS NULL),
      CASE WHEN r.auto_flag IS NOT NULL AND r.flag_resolved_at IS NULL THEN r.created_at END
    ) AS queued_at
    FROM public.product_reviews r
    WHERE (EXISTS (SELECT 1 FROM public.product_review_reports p WHERE p.review_id = r.id AND p.resolved_at IS NULL)
        OR (r.auto_flag IS NOT NULL AND r.flag_resolved_at IS NULL))
      AND r.buyer_id <> actor
      AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = r.company_id AND m.user_id = actor)
    ORDER BY queued_at, r.id LIMIT 50
  )
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(jsonb_build_object(
    'id', q.id, 'rating', q.rating, 'text', q.body, 'createdAt', q.created_at, 'queuedAt', q.queued_at,
    'hidden', q.hidden_at IS NOT NULL, 'autoFlag', CASE WHEN q.flag_resolved_at IS NULL THEN q.auto_flag END,
    'product', (SELECT jsonb_build_object('ref', i.product_ref, 'name', i.name) FROM public.buyer_order_items i
                WHERE i.order_id = q.order_id AND i.product_ref = q.product_ref),
    'seller', (SELECT jsonb_build_object('slug', c.storefront_slug, 'name', coalesce(c.commercial_name, c.legal_name))
               FROM public.companies c WHERE c.id = q.company_id),
    'reports', (SELECT coalesce(jsonb_object_agg(reason, total), '{}'::jsonb) FROM (
      SELECT p.reason, count(*) AS total FROM public.product_review_reports p
      WHERE p.review_id = q.id AND p.resolved_at IS NULL GROUP BY p.reason) counts)
  ) ORDER BY q.queued_at, q.id), '[]'::jsonb)) INTO result FROM queued q;
  PERFORM public.write_moderator_audit('review_queue', 'succeeded', NULL);
  RETURN result;
END;
$$;

CREATE FUNCTION decide_product_review(review_ref uuid, decision text, decision_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  existing public.product_reviews%ROWTYPE;
  event_time timestamptz := clock_timestamp();
BEGIN
  IF NOT public.moderator_mfa_active() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM087', MESSAGE = 'Moderator second factor required';
  END IF;
  IF decision IS NULL OR decision NOT IN ('hide', 'keep', 'restore') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM116', MESSAGE = 'Unsupported review decision';
  END IF;
  IF decision_reason IS NULL OR length(decision_reason) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM117', MESSAGE = 'A decision reason is required';
  END IF;
  SELECT * INTO existing FROM public.product_reviews WHERE id = review_ref FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM110', MESSAGE = 'Review not found';
  END IF;
  IF existing.buyer_id = actor OR EXISTS (
    SELECT 1 FROM public.company_members m WHERE m.company_id = existing.company_id AND m.user_id = actor
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM118', MESSAGE = 'Moderators cannot decide on their own reviews or companies';
  END IF;
  IF decision = 'restore' AND existing.hidden_at IS NULL OR decision = 'hide' AND existing.hidden_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM119', MESSAGE = 'The review is already in this state';
  END IF;

  UPDATE public.product_reviews SET
    hidden_at = CASE decision WHEN 'hide' THEN event_time WHEN 'restore' THEN NULL ELSE hidden_at END,
    hidden_reason = CASE decision WHEN 'hide' THEN decision_reason WHEN 'restore' THEN NULL ELSE hidden_reason END,
    hidden_by = CASE decision WHEN 'hide' THEN actor WHEN 'restore' THEN NULL ELSE hidden_by END,
    flag_resolved_at = CASE WHEN auto_flag IS NOT NULL THEN coalesce(flag_resolved_at, event_time) END
  WHERE id = review_ref;
  UPDATE public.product_review_reports SET resolved_at = event_time WHERE review_id = review_ref AND resolved_at IS NULL;
  INSERT INTO public.product_review_decisions (review_id, moderator_id, decision, reason, decided_at)
  VALUES (review_ref, actor, decision, decision_reason, event_time);
  PERFORM public.write_moderator_audit('review_decision', 'succeeded', review_ref);
  RETURN jsonb_build_object('id', review_ref, 'decision', decision, 'hidden', decision = 'hide'
    OR (decision = 'keep' AND existing.hidden_at IS NOT NULL));
END;
$$;

-- Seller reputation (ADR-002, formula version 1) --------------------------------------------------

-- Pure scoring: smoothed rates with m = 10 pseudo-observations toward fixed conservative priors.
CREATE FUNCTION seller_reputation_score(
  sales integer, cancel_x integer, cancel_n integer, late_x integer, late_n integer,
  claim_x integer, claim_n integer, completion_x integer, completion_n integer
) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $$
  WITH smoothed AS (
    SELECT (cancel_x + 10 * 0.05) / (cancel_n + 10.0) AS cancel,
           (late_x + 10 * 0.10) / (late_n + 10.0) AS late,
           (claim_x + 10 * 0.03) / (claim_n + 10.0) AS claim,
           (completion_x + 10 * 0.85) / (completion_n + 10.0) AS completion
  ),
  scored AS (
    SELECT *, round(100 * (0.35 * completion + 0.25 * (1 - late) + 0.25 * (1 - claim) + 0.15 * (1 - cancel)), 1) AS score
    FROM smoothed
  )
  SELECT jsonb_build_object(
    'formulaVersion', 1,
    'index', score::text,
    'level', CASE
      WHEN sales < 10 THEN NULL
      -- Claims are not measured before buyer protection (M3); their gate applies once they are.
      WHEN score >= 95 AND cancel <= 0.02 AND late <= 0.08 AND (claim_n = 0 OR claim <= 0.02) THEN 5
      WHEN score >= 90 THEN 4
      WHEN score >= 80 THEN 3
      WHEN score >= 65 THEN 2
      ELSE 1 END,
    'smoothed', jsonb_build_object('cancellations', round(cancel, 4)::text, 'lateShipments', round(late, 4)::text,
      'claims', round(claim, 4)::text, 'completion', round(completion, 4)::text)
  ) FROM scored;
$$;

CREATE FUNCTION compute_seller_reputation(company uuid, as_of timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH orders AS (
    SELECT o.id, o.status, o.created_at, o.ship_by,
      (SELECT min(e.occurred_at) FROM public.seller_order_events e WHERE e.order_id = o.id AND e.to_status = 'shipped') AS shipped_at,
      EXISTS (SELECT 1 FROM public.order_cancellations c WHERE c.order_id = o.id
        AND (c.reason = 'no_payment' OR (c.reason = 'buyer_request' AND c.buyer_confirmed_at IS NOT NULL))) AS neutral,
      (SELECT r.requires_goods FROM public.order_returns r WHERE r.order_id = o.id) AS return_requires_goods
    FROM public.buyer_orders o
    WHERE o.company_id = company AND o.created_at > as_of - interval '180 days' AND o.created_at <= as_of
  ),
  sales AS (SELECT * FROM orders WHERE NOT neutral),
  delivery AS (
    SELECT * FROM sales
    WHERE ship_by IS NOT NULL AND return_requires_goods IS DISTINCT FROM false
      AND (shipped_at IS NOT NULL OR ship_by < as_of)
  ),
  mature AS (SELECT * FROM sales WHERE created_at <= as_of - interval '30 days' AND return_requires_goods IS NULL),
  counts AS (
    SELECT (SELECT count(*)::int FROM sales) AS sales,
      (SELECT count(*)::int FROM sales WHERE status = 'cancelled') AS cancel_x,
      (SELECT count(*)::int FROM delivery) AS late_n,
      (SELECT count(*)::int FROM delivery WHERE coalesce(shipped_at, as_of) > ship_by) AS late_x,
      (SELECT count(*)::int FROM mature) AS completion_n,
      (SELECT count(*)::int FROM mature WHERE status = 'completed') AS completion_x
  )
  SELECT public.seller_reputation_score(sales, cancel_x, sales, late_x, late_n, 0, 0, completion_x, completion_n)
    || jsonb_build_object(
      'windowDays', 180, 'asOf', as_of, 'sales', sales,
      'status', CASE WHEN sales < 10 THEN 'insufficient' ELSE 'rated' END,
      'metrics', jsonb_build_object(
        'cancellations', jsonb_build_object('count', cancel_x, 'total', sales),
        'lateShipments', jsonb_build_object('count', late_x, 'total', late_n),
        'completion', jsonb_build_object('count', completion_x, 'total', completion_n),
        'claims', jsonb_build_object('count', 0, 'total', 0, 'measured', false)),
      'ratings', public.review_rating_summary(ARRAY(
        SELECT r.rating FROM public.product_reviews r WHERE r.company_id = company AND r.hidden_at IS NULL)),
      'handlingDays', (SELECT c.handling_days FROM public.companies c WHERE c.id = company))
  FROM counts;
$$;

CREATE FUNCTION read_public_seller_reputation(slug text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT public.compute_seller_reputation(c.id, statement_timestamp()) - 'index' - 'smoothed'
  FROM public.companies c
  WHERE c.storefront_slug = slug AND c.verification_status = 'approved' AND c.published_at IS NOT NULL;
$$;

CREATE FUNCTION read_seller_reputation() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(false);
BEGIN
  RETURN public.compute_seller_reputation(company, statement_timestamp());
END;
$$;

REVOKE ALL ON FUNCTION shipping_deadline(timestamptz, integer), set_order_shipping_deadline(),
  set_company_handling_days(integer), cancel_seller_order(uuid, text), confirm_order_cancellation_request(uuid),
  read_order_service_terms(uuid), submit_product_review(uuid, uuid, integer, text),
  update_product_review(uuid, integer, text), reply_to_product_review(uuid, text), report_product_review(uuid, text),
  product_review_json(public.product_reviews), review_rating_summary(smallint[]),
  read_public_product_reviews(uuid, uuid), read_buyer_order_reviews(uuid), list_seller_reviews(uuid),
  list_review_moderation_queue(), decide_product_review(uuid, text, text),
  seller_reputation_score(integer, integer, integer, integer, integer, integer, integer, integer, integer),
  compute_seller_reputation(uuid, timestamptz), read_public_seller_reputation(text), read_seller_reputation()
  FROM PUBLIC, smpl_app;
GRANT EXECUTE ON FUNCTION set_company_handling_days(integer), cancel_seller_order(uuid, text),
  confirm_order_cancellation_request(uuid), read_order_service_terms(uuid),
  submit_product_review(uuid, uuid, integer, text), update_product_review(uuid, integer, text),
  reply_to_product_review(uuid, text), report_product_review(uuid, text),
  read_public_product_reviews(uuid, uuid), read_buyer_order_reviews(uuid), list_seller_reviews(uuid),
  list_review_moderation_queue(), decide_product_review(uuid, text, text),
  seller_reputation_score(integer, integer, integer, integer, integer, integer, integer, integer, integer),
  read_public_seller_reputation(text), read_seller_reputation()
  TO smpl_app;
