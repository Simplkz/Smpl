-- M3. Buyer protection: a claim on a shipped (or late) order, the seller's answer, escalation to a
-- moderator and a decision. Without online payment Smpl does not hold the buyer's money, so the remedy
-- is the existing return process; moderators see decided claims whose refund was not recorded, and
-- decisions for the buyer count in the seller's reputation (ADR-002, claim_rate).

-- A shipment that never arrived is refunded without returning goods and without restocking them.
ALTER TABLE order_returns
  ADD COLUMN goods_lost boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT order_returns_goods_lost CHECK (NOT goods_lost OR NOT requires_goods);

CREATE OR REPLACE FUNCTION update_seller_order_return(
  order_ref uuid, operation text, transfer_ref text, amount numeric, bank_date date
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
  existing public.order_returns%ROWTYPE;
  paid_total numeric;
  event_time timestamptz;
  line record;
  changed integer := 0;
BEGIN
  PERFORM 1 FROM public.buyer_orders WHERE id = order_ref AND company_id = company FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  SELECT * INTO existing FROM public.order_returns WHERE order_id = order_ref;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM082', MESSAGE = 'Return request required';
  END IF;

  event_time := clock_timestamp();
  IF operation = 'receive' THEN
    IF NOT existing.requires_goods THEN
      RAISE EXCEPTION USING ERRCODE = 'SM083', MESSAGE = 'Order never shipped';
    END IF;
    IF existing.received_at IS NOT NULL THEN RETURN; END IF;
  ELSIF operation = 'refund' THEN
    IF existing.refunded_at IS NOT NULL THEN
      IF (existing.refund_reference, existing.refund_amount_minor, existing.refund_on)
         IS NOT DISTINCT FROM (transfer_ref, amount, bank_date) THEN RETURN; END IF;
      RAISE EXCEPTION USING ERRCODE = 'SM084', MESSAGE = 'Refund already recorded with different details';
    END IF;
    IF existing.requires_goods AND existing.received_at IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'SM085', MESSAGE = 'Confirm returned goods first';
    END IF;
    SELECT amount_minor INTO paid_total FROM public.verified_order_payments
    WHERE order_id = order_ref AND company_id = company;
    IF amount IS DISTINCT FROM paid_total OR amount IS NULL OR
      transfer_ref IS NULL OR transfer_ref !~ '^[A-Z0-9][A-Z0-9._/-]{0,79}$' OR
      bank_date IS NULL OR NOT isfinite(bank_date) OR bank_date > (event_time AT TIME ZONE 'Asia/Oral')::date THEN
      RAISE EXCEPTION USING ERRCODE = 'SM086', MESSAGE = 'Invalid refund transfer or amount';
    END IF;
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'SM082', MESSAGE = 'Unsupported return operation';
  END IF;

  -- Lost goods already left the stock at shipment: nothing to restock and no reservation to release.
  IF operation = 'receive' OR (NOT existing.requires_goods AND NOT existing.goods_lost) THEN
    FOR line IN
      SELECT p.public_ref, i.quantity
      FROM public.buyer_order_items i JOIN public.products p ON p.public_ref = i.product_ref
      WHERE i.order_id = order_ref AND p.company_id = company
      ORDER BY p.public_ref FOR NO KEY UPDATE OF p
    LOOP
      UPDATE public.products
      SET stock = stock + CASE WHEN operation = 'receive' THEN line.quantity ELSE 0 END,
          reserved_stock = reserved_stock - CASE WHEN operation = 'refund' THEN line.quantity ELSE 0 END,
          updated_at = event_time
      WHERE public_ref = line.public_ref AND company_id = company
        AND (operation = 'receive' OR reserved_stock >= line.quantity);
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'SM024', MESSAGE = 'Order inventory is inconsistent';
      END IF;
      changed := changed + 1;
    END LOOP;
    IF changed = 0 OR changed <> (SELECT count(*) FROM public.buyer_order_items WHERE order_id = order_ref) THEN
      RAISE EXCEPTION USING ERRCODE = 'SM024', MESSAGE = 'Order inventory is incomplete';
    END IF;
  END IF;

  IF operation = 'receive' THEN
    UPDATE public.order_returns SET received_at = event_time WHERE order_id = order_ref;
  ELSE
    UPDATE public.order_returns
    SET refunded_at = event_time, refund_reference = transfer_ref, refund_amount_minor = amount, refund_on = bank_date
    WHERE order_id = order_ref;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION read_order_return(order_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'requiresGoods', r.requires_goods, 'goodsLost', r.goods_lost, 'requestedAt', r.requested_at,
    'receivedAt', r.received_at, 'refundedAt', r.refunded_at, 'refundOn', r.refund_on,
    'refundAmountMinor', r.refund_amount_minor::text,
    'status', CASE WHEN r.refunded_at IS NOT NULL THEN 'refunded'
                   WHEN r.received_at IS NOT NULL THEN 'received' ELSE 'requested' END
  )
  FROM public.order_returns r JOIN public.buyer_orders o ON o.id = r.order_id
  WHERE r.order_id = order_ref AND (
    (nullif(current_setting('smpl.company_id', true), '') IS NULL
      AND o.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
    OR (o.company_id = nullif(current_setting('smpl.company_id', true), '')::uuid AND EXISTS (
      SELECT 1 FROM public.company_members m WHERE m.company_id = o.company_id
        AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    ))
  );
$$;

-- Claims -------------------------------------------------------------------------------------------

CREATE TABLE order_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL UNIQUE,
  company_id uuid NOT NULL,
  buyer_id uuid NOT NULL REFERENCES users (id),
  reason text NOT NULL CHECK (reason IN ('not_received', 'not_as_described', 'damaged', 'incomplete')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 10 AND 2000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'responded', 'escalated', 'closed')),
  created_at timestamptz NOT NULL,
  respond_by timestamptz NOT NULL,
  seller_offer text CHECK (seller_offer IN ('return', 'decline')),
  seller_response text CHECK (char_length(seller_response) BETWEEN 1 AND 2000),
  responded_at timestamptz,
  responded_by uuid REFERENCES users (id),
  escalated_at timestamptz,
  escalation_note text CHECK (char_length(escalation_note) BETWEEN 1 AND 1000),
  outcome text CHECK (outcome IN ('withdrawn', 'seller_accepted', 'buyer_favour', 'seller_favour')),
  closed_at timestamptz,
  decided_by uuid REFERENCES users (id),
  decision_reason text CHECK (char_length(decision_reason) BETWEEN 1 AND 1000),
  FOREIGN KEY (order_id, company_id) REFERENCES buyer_orders (id, company_id),
  CHECK ((status = 'closed') = (outcome IS NOT NULL) AND (outcome IS NULL) = (closed_at IS NULL)),
  CHECK ((seller_offer IS NULL) = (responded_at IS NULL) AND (responded_at IS NULL) = (responded_by IS NULL)),
  CHECK (seller_offer IS DISTINCT FROM 'decline' OR seller_response IS NOT NULL),
  CHECK (status <> 'responded' OR seller_offer = 'decline'),
  CHECK (status <> 'escalated' OR escalated_at IS NOT NULL),
  CHECK (escalation_note IS NULL OR escalated_at IS NOT NULL),
  CHECK ((outcome IN ('buyer_favour', 'seller_favour')) IS TRUE = (decided_by IS NOT NULL)
    AND (decided_by IS NULL) = (decision_reason IS NULL)),
  CHECK (outcome IS DISTINCT FROM 'seller_accepted' OR seller_offer = 'return'),
  CHECK (outcome IS DISTINCT FROM 'seller_favour' OR escalated_at IS NOT NULL),
  CHECK (outcome IS DISTINCT FROM 'buyer_favour' OR escalated_at IS NOT NULL)
);

CREATE INDEX order_claims_company_idx ON order_claims (company_id, created_at DESC, id DESC);
CREATE INDEX order_claims_buyer_idx ON order_claims (buyer_id);
CREATE INDEX order_claims_escalated_idx ON order_claims (escalated_at, id) WHERE status = 'escalated';
CREATE INDEX order_claims_open_due_idx ON order_claims (respond_by) WHERE status = 'open';

CREATE TABLE order_claim_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id uuid NOT NULL REFERENCES order_claims (id),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 5242880),
  created_at timestamptz NOT NULL
);
CREATE INDEX order_claim_photos_claim_idx ON order_claim_photos (claim_id, created_at, id);

ALTER TABLE order_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_claim_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON order_claims, order_claim_photos FROM PUBLIC, smpl_app;

-- When the order first reached "shipped"; the claim window counts from it.
CREATE FUNCTION order_shipped_at(order_ref uuid) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT min(e.occurred_at) FROM public.seller_order_events e WHERE e.order_id = order_ref AND e.to_status = 'shipped';
$$;

-- Until when the buyer may open a claim, or NULL when the order does not qualify (now or any more).
CREATE FUNCTION order_claim_deadline(order_ref uuid, at_time timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.order_claims c WHERE c.order_id = o.id) THEN NULL
    WHEN EXISTS (SELECT 1 FROM public.order_returns r WHERE r.order_id = o.id AND r.refunded_at IS NOT NULL) THEN NULL
    WHEN o.status IN ('shipped', 'completed') AND public.order_shipped_at(o.id) + interval '30 days' > at_time THEN
      jsonb_build_object('until', public.order_shipped_at(o.id) + interval '30 days', 'reasons',
        '["not_received", "not_as_described", "damaged", "incomplete"]'::jsonb)
    -- A paid order the seller did not ship in time: only "not received" applies.
    WHEN o.status = 'paid' AND o.ship_by IS NOT NULL AND o.ship_by <= at_time THEN
      jsonb_build_object('until', NULL, 'reasons', '["not_received"]'::jsonb)
  END
  FROM public.buyer_orders o WHERE o.id = order_ref;
$$;

CREATE FUNCTION order_claim_remedy(order_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('requiresGoods', r.requires_goods, 'goodsLost', r.goods_lost,
    'status', CASE WHEN r.refunded_at IS NOT NULL THEN 'refunded'
                   WHEN r.received_at IS NOT NULL THEN 'received' ELSE 'requested' END,
    'refundedAt', r.refunded_at)
  FROM public.order_returns r WHERE r.order_id = order_ref;
$$;

CREATE FUNCTION order_claim_json(c public.order_claims) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', c.id, 'orderId', c.order_id, 'reason', c.reason, 'text', c.body, 'status', c.status,
    'createdAt', c.created_at, 'respondBy', c.respond_by,
    'response', CASE WHEN c.seller_offer IS NOT NULL THEN jsonb_build_object(
      'offer', c.seller_offer, 'text', c.seller_response, 'at', c.responded_at) END,
    'escalation', CASE WHEN c.escalated_at IS NOT NULL THEN jsonb_build_object(
      'at', c.escalated_at, 'note', c.escalation_note) END,
    'outcome', c.outcome, 'closedAt', c.closed_at,
    'decision', CASE WHEN c.decided_by IS NOT NULL THEN jsonb_build_object(
      'reason', c.decision_reason, 'at', c.closed_at) END,
    'canEscalate', c.status = 'responded' OR (c.status = 'open' AND c.respond_by <= statement_timestamp()),
    'photos', coalesce((SELECT jsonb_agg(p.id ORDER BY p.created_at, p.id)
      FROM public.order_claim_photos p WHERE p.claim_id = c.id), '[]'::jsonb),
    'remedy', public.order_claim_remedy(c.order_id)
  );
$$;

-- The remedy for the buyer goes through the return process. A buyer's own return request that has
-- not progressed yet is aligned with the claim (for example, a lost parcel needs no goods back).
CREATE FUNCTION apply_order_claim_remedy(claim public.order_claims) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  order_status text;
  lost boolean;
BEGIN
  SELECT status INTO STRICT order_status FROM public.buyer_orders WHERE id = claim.order_id FOR NO KEY UPDATE;
  lost := order_status <> 'paid' AND claim.reason = 'not_received';
  INSERT INTO public.order_returns AS r (order_id, requires_goods, goods_lost)
  VALUES (claim.order_id, order_status <> 'paid' AND NOT lost, lost)
  ON CONFLICT (order_id) DO UPDATE SET requires_goods = excluded.requires_goods, goods_lost = excluded.goods_lost
  WHERE r.received_at IS NULL AND r.refunded_at IS NULL;
END;
$$;

CREATE FUNCTION open_order_claim(order_ref uuid, claim_reason text, claim_text text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  target public.buyer_orders%ROWTYPE;
  window_info jsonb;
  created public.order_claims%ROWTYPE;
  event_time timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO target FROM public.buyer_orders WHERE id = order_ref AND buyer_id = actor FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM022', MESSAGE = 'Order not found';
  END IF;
  IF claim_reason IS NULL OR claim_reason NOT IN ('not_received', 'not_as_described', 'damaged', 'incomplete') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Unsupported claim reason';
  END IF;
  IF claim_text IS NULL OR char_length(claim_text) NOT BETWEEN 10 AND 2000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM143', MESSAGE = 'Claim text must be 10 to 2000 characters';
  END IF;
  IF EXISTS (SELECT 1 FROM public.order_claims WHERE order_id = order_ref) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'A claim already exists for this order';
  END IF;
  IF EXISTS (SELECT 1 FROM public.order_returns WHERE order_id = order_ref AND refunded_at IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The order is already refunded';
  END IF;
  window_info := public.order_claim_deadline(order_ref, event_time);
  IF window_info IS NULL OR NOT window_info->'reasons' ? claim_reason THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'The order does not qualify for a claim';
  END IF;

  INSERT INTO public.order_claims (order_id, company_id, buyer_id, reason, body, created_at, respond_by)
  VALUES (order_ref, target.company_id, actor, claim_reason, claim_text, event_time,
    public.shipping_deadline(event_time, 2))
  RETURNING * INTO created;
  RETURN public.order_claim_json(created);
END;
$$;

CREATE FUNCTION read_buyer_order_claim(order_ref uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'claim', (SELECT public.order_claim_json(c) FROM public.order_claims c WHERE c.order_id = o.id),
    'available', public.order_claim_deadline(o.id, statement_timestamp())
  )
  FROM public.buyer_orders o
  WHERE o.id = order_ref AND o.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid;
$$;

-- Locks the buyer's own claim for a state change.
CREATE FUNCTION buyer_claim_for_update(order_ref uuid) RETURNS public.order_claims
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  claim public.order_claims%ROWTYPE;
BEGIN
  SELECT * INTO claim FROM public.order_claims
  WHERE order_id = order_ref AND buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM144', MESSAGE = 'Claim not found';
  END IF;
  RETURN claim;
END;
$$;

CREATE FUNCTION withdraw_order_claim(order_ref uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  claim public.order_claims%ROWTYPE := public.buyer_claim_for_update(order_ref);
BEGIN
  IF claim.status = 'closed' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM145', MESSAGE = 'The claim is closed';
  END IF;
  UPDATE public.order_claims SET status = 'closed', outcome = 'withdrawn', closed_at = clock_timestamp()
  WHERE id = claim.id RETURNING * INTO claim;
  RETURN public.order_claim_json(claim);
END;
$$;

CREATE FUNCTION escalate_order_claim(order_ref uuid, note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  claim public.order_claims%ROWTYPE := public.buyer_claim_for_update(order_ref);
  event_time timestamptz := clock_timestamp();
BEGIN
  IF note IS NOT NULL AND char_length(note) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM154', MESSAGE = 'Escalation note must be up to 1000 characters';
  END IF;
  IF claim.status IN ('escalated', 'closed') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM145', MESSAGE = 'The claim cannot be escalated in this state';
  END IF;
  IF claim.status = 'open' AND claim.respond_by > event_time THEN
    RAISE EXCEPTION USING ERRCODE = 'SM146', MESSAGE = 'The seller still has time to respond';
  END IF;
  UPDATE public.order_claims SET status = 'escalated', escalated_at = event_time, escalation_note = note
  WHERE id = claim.id RETURNING * INTO claim;
  RETURN public.order_claim_json(claim);
END;
$$;

CREATE FUNCTION add_order_claim_photo(order_ref uuid, photo bytea) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  claim public.order_claims%ROWTYPE := public.buyer_claim_for_update(order_ref);
BEGIN
  IF claim.status = 'closed' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM145', MESSAGE = 'The claim is closed';
  END IF;
  IF (SELECT count(*) FROM public.order_claim_photos WHERE claim_id = claim.id) >= 3 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM150', MESSAGE = 'At most three photos per claim';
  END IF;
  INSERT INTO public.order_claim_photos (claim_id, content, created_at) VALUES (claim.id, photo, clock_timestamp());
  RETURN public.order_claim_json(claim);
END;
$$;

-- The buyer, members of the seller company, or a moderator with an active second factor.
CREATE FUNCTION read_order_claim_photo(claim_ref uuid, photo_ref uuid) RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT p.content
  FROM public.order_claim_photos p JOIN public.order_claims c ON c.id = p.claim_id
  WHERE p.id = photo_ref AND c.id = claim_ref AND (
    c.buyer_id = nullif(current_setting('smpl.user_id', true), '')::uuid
    OR EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = c.company_id
      AND m.user_id = nullif(current_setting('smpl.user_id', true), '')::uuid)
    OR public.moderator_mfa_active()
  );
$$;

-- Seller side ----------------------------------------------------------------------------------------

CREATE FUNCTION list_seller_claims(state text, before_claim uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(false);
  result jsonb;
BEGIN
  IF state IS NULL OR state NOT IN ('active', 'closed', 'all') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM155', MESSAGE = 'Unsupported claim filter';
  END IF;
  WITH matching AS (
    SELECT c FROM public.order_claims c
    WHERE c.company_id = company
      AND (state = 'all' OR (state = 'closed') = (c.status = 'closed'))
  ), page AS (
    SELECT m.c FROM matching m
    WHERE before_claim IS NULL OR ((m.c).created_at, (m.c).id) < (
      SELECT (x.c).created_at, (x.c).id FROM matching x WHERE (x.c).id = before_claim)
    ORDER BY (m.c).created_at DESC, (m.c).id DESC LIMIT 51
  ), visible AS (
    SELECT c FROM page ORDER BY (c).created_at DESC, (c).id DESC LIMIT 50
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(public.order_claim_json(v.c) || jsonb_build_object(
        'order', (SELECT jsonb_build_object('id', o.id, 'status', o.status, 'totalMinor', o.total_minor::text,
          'items', (SELECT jsonb_agg(jsonb_build_object('name', i.name, 'sku', i.sku, 'quantity', i.quantity)
                    ORDER BY i.name) FROM public.buyer_order_items i WHERE i.order_id = o.id))
          FROM public.buyer_orders o WHERE o.id = (v.c).order_id))
      ORDER BY (v.c).created_at DESC, (v.c).id DESC) FROM visible v), '[]'::jsonb),
    'nextCursor', CASE WHEN (SELECT count(*) FROM page) > 50
      THEN (SELECT (v.c).id FROM visible v ORDER BY (v.c).created_at, (v.c).id LIMIT 1) END,
    'awaitingResponse', (SELECT count(*) FROM public.order_claims WHERE company_id = company AND status = 'open'),
    'active', (SELECT count(*) FROM public.order_claims WHERE company_id = company AND status <> 'closed')
  ) INTO result;
  RETURN result;
END;
$$;

CREATE FUNCTION respond_order_claim(claim_ref uuid, offer text, response text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := public.seller_order_company(true);
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  claim public.order_claims%ROWTYPE;
  event_time timestamptz := clock_timestamp();
BEGIN
  IF offer IS NULL OR offer NOT IN ('return', 'decline') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM147', MESSAGE = 'Unsupported claim response';
  END IF;
  IF response IS NOT NULL AND char_length(response) NOT BETWEEN 1 AND 2000 OR offer = 'decline' AND response IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM148', MESSAGE = 'Explain the response in 1 to 2000 characters';
  END IF;
  SELECT * INTO claim FROM public.order_claims WHERE id = claim_ref AND company_id = company FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM144', MESSAGE = 'Claim not found';
  END IF;
  -- After a decline the moderator decides; the seller may still accept the return at any time.
  IF claim.status = 'closed' OR (offer = 'decline' AND claim.status <> 'open') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM145', MESSAGE = 'The claim cannot be answered in this state';
  END IF;

  IF offer = 'return' THEN
    PERFORM public.apply_order_claim_remedy(claim);
    UPDATE public.order_claims SET seller_offer = 'return', seller_response = response, responded_at = event_time,
      responded_by = actor, status = 'closed', outcome = 'seller_accepted', closed_at = event_time
    WHERE id = claim.id RETURNING * INTO claim;
  ELSE
    UPDATE public.order_claims SET seller_offer = 'decline', seller_response = response, responded_at = event_time,
      responded_by = actor, status = 'responded'
    WHERE id = claim.id RETURNING * INTO claim;
  END IF;
  RETURN public.order_claim_json(claim);
END;
$$;

-- Moderation -------------------------------------------------------------------------------------------

DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT conname INTO STRICT constraint_name FROM pg_constraint
  WHERE conrelid = 'moderator_audit'::regclass AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%question_decision%';
  EXECUTE format('ALTER TABLE moderator_audit DROP CONSTRAINT %I', constraint_name);
END
$$;
ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check CHECK (
  (actor_db_role IS NOT NULL AND action IN ('role_grant', 'role_revoke', 'mfa_invite'))
  OR (actor_user_id IS NOT NULL AND action IN (
    'mfa_setup', 'mfa_enrollment_started', 'mfa_enrollment_completed',
    'mfa_recovery_started', 'mfa_recovery_completed', 'mfa_verify',
    'moderation_queue', 'company_decision', 'company_approve', 'company_reject', 'subscription_payment',
    'review_queue', 'review_decision', 'question_queue', 'question_decision', 'claim_queue', 'claim_decision'
  ))
);

-- "escalated": claims waiting for a decision. "awaiting_refund": the remedy was agreed or decided
-- more than 5 days ago and the seller has not recorded the refund yet.
CREATE FUNCTION list_claim_moderation_queue(state text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  result jsonb;
BEGIN
  IF NOT public.moderator_mfa_active() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM087', MESSAGE = 'Moderator second factor required';
  END IF;
  IF state IS NULL OR state NOT IN ('escalated', 'awaiting_refund') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM156', MESSAGE = 'Unsupported claim queue';
  END IF;
  WITH queued AS (
    SELECT c FROM public.order_claims c
    WHERE c.buyer_id <> actor
      AND NOT EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = c.company_id AND m.user_id = actor)
      AND CASE state
        WHEN 'escalated' THEN c.status = 'escalated'
        ELSE c.outcome IN ('seller_accepted', 'buyer_favour') AND c.closed_at <= clock_timestamp() - interval '5 days'
          AND EXISTS (SELECT 1 FROM public.order_returns r WHERE r.order_id = c.order_id AND r.refunded_at IS NULL)
      END
    ORDER BY coalesce(c.escalated_at, c.closed_at), c.id LIMIT 50
  )
  SELECT jsonb_build_object('items', coalesce(jsonb_agg(public.order_claim_json(q.c) || jsonb_build_object(
      'seller', (SELECT jsonb_build_object('slug', s.storefront_slug, 'name', coalesce(s.commercial_name, s.legal_name))
                 FROM public.companies s WHERE s.id = (q.c).company_id),
      'order', (SELECT jsonb_build_object('status', o.status, 'totalMinor', o.total_minor::text,
                  'shippedAt', public.order_shipped_at(o.id), 'shipBy', o.ship_by,
                  'trackingNumber', o.tracking_number, 'deliveryMethod', o.delivery_method,
                  'items', (SELECT jsonb_agg(jsonb_build_object('name', i.name, 'sku', i.sku, 'quantity', i.quantity)
                            ORDER BY i.name) FROM public.buyer_order_items i WHERE i.order_id = o.id))
                FROM public.buyer_orders o WHERE o.id = (q.c).order_id))
    ORDER BY coalesce((q.c).escalated_at, (q.c).closed_at), (q.c).id), '[]'::jsonb))
  INTO result FROM queued q;
  PERFORM public.write_moderator_audit('claim_queue', 'succeeded', NULL);
  RETURN result;
END;
$$;

CREATE FUNCTION decide_order_claim(claim_ref uuid, decision text, decision_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  actor uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  claim public.order_claims%ROWTYPE;
BEGIN
  IF NOT public.moderator_mfa_active() THEN
    RAISE EXCEPTION USING ERRCODE = 'SM087', MESSAGE = 'Moderator second factor required';
  END IF;
  IF decision IS NULL OR decision NOT IN ('buyer', 'seller') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM151', MESSAGE = 'Unsupported claim decision';
  END IF;
  IF decision_reason IS NULL OR char_length(decision_reason) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM152', MESSAGE = 'A decision reason is required';
  END IF;
  SELECT * INTO claim FROM public.order_claims WHERE id = claim_ref FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM144', MESSAGE = 'Claim not found';
  END IF;
  IF claim.buyer_id = actor OR EXISTS (
    SELECT 1 FROM public.company_members m WHERE m.company_id = claim.company_id AND m.user_id = actor
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM153', MESSAGE = 'Moderators cannot decide on their own orders or companies';
  END IF;
  IF claim.status <> 'escalated' THEN
    RAISE EXCEPTION USING ERRCODE = 'SM145', MESSAGE = 'Only escalated claims are decided';
  END IF;

  IF decision = 'buyer' THEN
    PERFORM public.apply_order_claim_remedy(claim);
  END IF;
  UPDATE public.order_claims SET status = 'closed', closed_at = clock_timestamp(), decided_by = actor,
    decision_reason = decide_order_claim.decision_reason,
    outcome = CASE decision WHEN 'buyer' THEN 'buyer_favour' ELSE 'seller_favour' END
  WHERE id = claim.id RETURNING * INTO claim;
  PERFORM public.write_moderator_audit('claim_decision', 'succeeded', claim_ref);
  RETURN public.order_claim_json(claim);
END;
$$;

-- Reputation: claims decided for the buyer over shipped orders (ADR-002 claim_rate) --------------------

CREATE OR REPLACE FUNCTION compute_seller_reputation(company uuid, as_of timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH orders AS (
    SELECT o.id, o.status, o.created_at, o.ship_by,
      (SELECT min(e.occurred_at) FROM public.seller_order_events e WHERE e.order_id = o.id AND e.to_status = 'shipped') AS shipped_at,
      EXISTS (SELECT 1 FROM public.order_cancellations c WHERE c.order_id = o.id
        AND (c.reason = 'no_payment' OR (c.reason = 'buyer_request' AND c.buyer_confirmed_at IS NOT NULL))) AS neutral,
      (SELECT r.requires_goods FROM public.order_returns r WHERE r.order_id = o.id) AS return_requires_goods,
      (SELECT c.outcome FROM public.order_claims c WHERE c.order_id = o.id AND c.closed_at <= as_of) AS claim_outcome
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
      (SELECT count(*)::int FROM sales WHERE shipped_at IS NOT NULL OR claim_outcome = 'buyer_favour') AS claim_n,
      (SELECT count(*)::int FROM sales WHERE claim_outcome = 'buyer_favour') AS claim_x,
      (SELECT count(*)::int FROM mature) AS completion_n,
      (SELECT count(*)::int FROM mature WHERE status = 'completed') AS completion_x
  )
  SELECT public.seller_reputation_score(sales, cancel_x, sales, late_x, late_n, claim_x, claim_n, completion_x, completion_n)
    || jsonb_build_object(
      'windowDays', 180, 'asOf', as_of, 'sales', sales,
      'status', CASE WHEN sales < 10 THEN 'insufficient' ELSE 'rated' END,
      'metrics', jsonb_build_object(
        'cancellations', jsonb_build_object('count', cancel_x, 'total', sales),
        'lateShipments', jsonb_build_object('count', late_x, 'total', late_n),
        'completion', jsonb_build_object('count', completion_x, 'total', completion_n),
        'claims', jsonb_build_object('count', claim_x, 'total', claim_n, 'measured', true)),
      'ratings', public.review_rating_summary(ARRAY(
        SELECT r.rating FROM public.product_reviews r WHERE r.company_id = company AND r.hidden_at IS NULL)),
      'handlingDays', (SELECT c.handling_days FROM public.companies c WHERE c.id = company))
  FROM counts;
$$;

-- Notifications: claim events and reminders before the shipping and response deadlines -----------------

ALTER TABLE order_notifications ADD COLUMN claim_id uuid REFERENCES order_claims (id);
CREATE INDEX order_notifications_claim_idx ON order_notifications (claim_id) WHERE claim_id IS NOT NULL;

DO $$
DECLARE
  definition text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT definition FROM pg_constraint
  WHERE conrelid = 'order_notifications'::regclass AND conname = 'order_notifications_kind_check';
  EXECUTE 'ALTER TABLE order_notifications DROP CONSTRAINT order_notifications_kind_check';
  -- Keep every existing rule. Claim kinds reference the claim and its order; sellers' copies carry the
  -- company. "ship_due" reminds the seller's owners about an order close to its shipping deadline.
  EXECUTE 'ALTER TABLE order_notifications ADD CONSTRAINT order_notifications_kind_check CHECK (('
    || regexp_replace(definition, '^CHECK \((.*)\)$', '\1')
    || ' AND claim_id IS NULL) OR (kind IN (''claim_opened'', ''claim_response'', ''claim_escalated'','
    || ' ''claim_due'', ''claim_closed'') AND claim_id IS NOT NULL AND order_id IS NOT NULL'
    || ' AND (kind <> ''claim_response'' OR company_id IS NULL)'
    || ' AND (kind NOT IN (''claim_opened'', ''claim_escalated'', ''claim_due'') OR company_id IS NOT NULL)'
    || ' AND order_status IS NULL AND order_event_id IS NULL AND question_id IS NULL'
    || ' AND subscription_period_start IS NULL AND subscription_deadline IS NULL)'
    || ' OR (kind = ''ship_due'' AND order_id IS NOT NULL AND company_id IS NOT NULL AND claim_id IS NULL'
    || ' AND order_status IS NULL AND order_event_id IS NULL AND question_id IS NULL'
    || ' AND subscription_period_start IS NULL AND subscription_deadline IS NULL))';
END
$$;

CREATE UNIQUE INDEX order_notifications_claim_once_idx
  ON order_notifications (claim_id, recipient_id, kind) WHERE claim_id IS NOT NULL;
CREATE UNIQUE INDEX order_notifications_ship_due_once_idx
  ON order_notifications (order_id, recipient_id) WHERE kind = 'ship_due';

-- The function-local settings give the migration owner access through forced RLS.
CREATE POLICY order_notifications_claim_insert ON order_notifications FOR INSERT TO CURRENT_USER WITH CHECK (
  (pg_trigger_depth() > 0 AND claim_id = nullif(current_setting('smpl.claim_notification', true), '')::uuid)
  OR (current_setting('smpl.order_reminder_job', true) = 'on' AND kind IN ('claim_due', 'ship_due'))
);
CREATE POLICY order_notifications_reminder_read ON order_notifications FOR SELECT TO CURRENT_USER USING (
  current_setting('smpl.order_reminder_job', true) = 'on' AND kind IN ('claim_due', 'ship_due')
);
CREATE POLICY company_members_claim_notification ON company_members FOR SELECT TO CURRENT_USER USING (
  role = 'owner' AND (
    (pg_trigger_depth() > 0
      AND company_id = nullif(current_setting('smpl.claim_notification_company', true), '')::uuid)
    OR current_setting('smpl.order_reminder_job', true) = 'on'
  )
);

CREATE FUNCTION notify_order_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.claim_notification = ''
SET smpl.claim_notification_company = ''
AS $$
DECLARE
  event_time timestamptz := clock_timestamp();
BEGIN
  PERFORM set_config('smpl.claim_notification', NEW.id::text, true);
  PERFORM set_config('smpl.claim_notification_company', NEW.company_id::text, true);
  -- Owners answer claims, so they receive the seller-side notifications.
  IF TG_OP = 'INSERT' OR (NEW.status = 'escalated' AND OLD.status <> 'escalated')
     OR (NEW.status = 'closed' AND OLD.status <> 'closed' AND NEW.outcome <> 'seller_accepted') THEN
    INSERT INTO public.order_notifications (recipient_id, kind, order_id, company_id, claim_id, created_at)
    SELECT m.user_id, CASE WHEN TG_OP = 'INSERT' THEN 'claim_opened'
                           WHEN NEW.status = 'escalated' THEN 'claim_escalated' ELSE 'claim_closed' END,
      NEW.order_id, NEW.company_id, NEW.id, event_time
    FROM public.company_members m WHERE m.company_id = NEW.company_id AND m.role = 'owner'
    ON CONFLICT DO NOTHING;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.seller_offer = 'decline' AND OLD.seller_offer IS NULL THEN
    INSERT INTO public.order_notifications (recipient_id, kind, order_id, claim_id, created_at)
    VALUES (NEW.buyer_id, 'claim_response', NEW.order_id, NEW.id, event_time) ON CONFLICT DO NOTHING;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status = 'closed' AND OLD.status <> 'closed' AND NEW.outcome <> 'withdrawn' THEN
    INSERT INTO public.order_notifications (recipient_id, kind, order_id, claim_id, created_at)
    VALUES (NEW.buyer_id, 'claim_closed', NEW.order_id, NEW.id, event_time) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER order_claims_notify AFTER INSERT OR UPDATE OF status, seller_offer ON order_claims
FOR EACH ROW EXECUTE FUNCTION notify_order_claim();

-- Reminders a day before a deadline, created by the background job once per order or claim.
CREATE FUNCTION generate_order_reminders() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET smpl.order_reminder_job = 'on'
AS $$
DECLARE
  checked_at timestamptz := clock_timestamp();
  created integer := 0;
  inserted integer;
BEGIN
  INSERT INTO public.order_notifications (recipient_id, kind, order_id, company_id, created_at)
  SELECT m.user_id, 'ship_due', o.id, o.company_id, checked_at
  FROM public.buyer_orders o
  JOIN public.company_members m ON m.company_id = o.company_id AND m.role = 'owner'
  WHERE o.status = 'paid' AND o.ship_by > checked_at AND o.ship_by <= checked_at + interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM public.order_returns r WHERE r.order_id = o.id)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  created := created + inserted;

  INSERT INTO public.order_notifications (recipient_id, kind, order_id, company_id, claim_id, created_at)
  SELECT m.user_id, 'claim_due', c.order_id, c.company_id, c.id, checked_at
  FROM public.order_claims c
  JOIN public.company_members m ON m.company_id = c.company_id AND m.role = 'owner'
  WHERE c.status = 'open' AND c.respond_by > checked_at AND c.respond_by <= checked_at + interval '1 day'
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN created + inserted;
END;
$$;

REVOKE ALL ON FUNCTION order_shipped_at(uuid), order_claim_deadline(uuid, timestamptz), order_claim_remedy(uuid),
  order_claim_json(public.order_claims), apply_order_claim_remedy(public.order_claims),
  open_order_claim(uuid, text, text), read_buyer_order_claim(uuid), buyer_claim_for_update(uuid),
  withdraw_order_claim(uuid), escalate_order_claim(uuid, text), add_order_claim_photo(uuid, bytea),
  read_order_claim_photo(uuid, uuid), list_seller_claims(text, uuid), respond_order_claim(uuid, text, text),
  list_claim_moderation_queue(text), decide_order_claim(uuid, text, text), notify_order_claim(),
  generate_order_reminders()
  FROM PUBLIC, smpl_app;
GRANT EXECUTE ON FUNCTION open_order_claim(uuid, text, text), read_buyer_order_claim(uuid),
  withdraw_order_claim(uuid), escalate_order_claim(uuid, text), add_order_claim_photo(uuid, bytea),
  read_order_claim_photo(uuid, uuid), list_seller_claims(text, uuid), respond_order_claim(uuid, text, text),
  list_claim_moderation_queue(text), decide_order_claim(uuid, text, text), generate_order_reminders()
  TO smpl_app;
