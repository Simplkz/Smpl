-- P1 (TAP-042): reviews of confirmed participants.
-- Only the sides of a confirmed deal write: the buyer about a supplier it selected (whole offer or lines), that
-- supplier about the buyer. One review per request, author and subject: a rating of 1-5 and an optional text without
-- contacts. A review is not edited; a moderator may hide it with a reason. The average is shown only from 3 published
-- reviews (ARCHITECTURE.md section 7: "rating counts only with enough reviews") - to the buyer next to an offer and
-- to the operator next to a candidate. It does not change the matching score.
-- Rollback: migrations/rollback/070_company_reviews.down.sql.

CREATE TABLE company_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES purchase_requests (id),
  author_company_id uuid NOT NULL REFERENCES companies (id),
  subject_company_id uuid NOT NULL REFERENCES companies (id),
  author_user_id uuid NOT NULL REFERENCES users (id),
  side text NOT NULL CHECK (side IN ('buyer', 'supplier')),
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body text CHECK (body IS NULL OR char_length(body) BETWEEN 3 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  hidden_at timestamptz,
  hidden_by uuid REFERENCES users (id),
  hidden_reason text CHECK (hidden_reason IS NULL OR char_length(hidden_reason) BETWEEN 3 AND 500),
  UNIQUE (request_id, author_company_id, subject_company_id),
  CHECK (author_company_id <> subject_company_id),
  CHECK ((hidden_at IS NULL) = (hidden_by IS NULL) AND (hidden_at IS NULL) = (hidden_reason IS NULL))
);
CREATE INDEX company_reviews_subject ON company_reviews (subject_company_id, created_at DESC);
ALTER TABLE company_reviews ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON company_reviews FROM PUBLIC, smpl_app;
CREATE POLICY company_reviews_owner ON company_reviews TO CURRENT_USER USING (true) WITH CHECK (true);

-- The confirmed counterparties of a request for one company: for the buyer, every supplier selected as a whole or with
-- an active line allocation; for such a supplier, the buyer. Empty for anyone else.
CREATE FUNCTION rfq_review_counterparties(request uuid, company uuid) RETURNS TABLE (subject uuid, side text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH r AS (SELECT buyer_company_id FROM public.purchase_requests WHERE id = request),
  chosen AS (
    SELECT s.supplier_company_id AS supplier FROM public.request_selections s WHERE s.request_id = request
    UNION
    SELECT a.supplier_company_id FROM public.request_allocations a WHERE a.request_id = request AND a.cancelled_at IS NULL)
  SELECT chosen.supplier, 'buyer' FROM chosen, r WHERE r.buyer_company_id = company
  UNION
  SELECT r.buyer_company_id, 'supplier' FROM r WHERE company IN (SELECT supplier FROM chosen);
$$;
REVOKE ALL ON FUNCTION rfq_review_counterparties(uuid, uuid) FROM PUBLIC;

-- The rating of a company: the number of published reviews, and the average only from three.
CREATE FUNCTION rfq_company_rating(company uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object('count', count(*), 'average', CASE WHEN count(*) >= 3 THEN round(avg(rating), 1) END)
  FROM public.company_reviews WHERE subject_company_id = company AND hidden_at IS NULL;
$$;
REVOKE ALL ON FUNCTION rfq_company_rating(uuid) FROM PUBLIC;

-- What the current company may review on a request, with what it already wrote.
CREATE FUNCTION rfq_request_reviews(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'subjectCompanyId', p.subject, 'subjectName', coalesce(c.commercial_name, c.legal_name), 'side', p.side,
      'review', (SELECT jsonb_build_object('id', v.id, 'rating', v.rating, 'body', v.body, 'createdAt', v.created_at, 'hidden', v.hidden_at IS NOT NULL)
        FROM public.company_reviews v WHERE v.request_id = request AND v.author_company_id = company AND v.subject_company_id = p.subject)
    ) ORDER BY c.legal_name, p.subject), '[]'::jsonb)
    FROM public.rfq_review_counterparties(request, company) p JOIN public.companies c ON c.id = p.subject);
END;
$$;
REVOKE ALL ON FUNCTION rfq_request_reviews(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_request_reviews(uuid) TO smpl_app;

CREATE FUNCTION rfq_review_leave(request uuid, subject uuid, rating integer, body text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
  author uuid := nullif(current_setting('smpl.user_id', true), '')::uuid;
  found_side text;
  text_value text := nullif(btrim(body), '');
  review uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  SELECT p.side INTO found_side FROM public.rfq_review_counterparties(request, company) p WHERE p.subject = rfq_review_leave.subject;
  IF found_side IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  PERFORM public.rfq_require(company, CASE found_side WHEN 'buyer' THEN 'buy' ELSE 'sell' END);
  IF public.rfq_company_blocked(company) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM149', MESSAGE = 'The company is blocked';
  END IF;
  IF rating IS NULL OR rating NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'rating';
  END IF;
  IF text_value IS NOT NULL AND char_length(text_value) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'body';
  END IF;
  IF text_value IS NOT NULL AND (public.pilot_text_has_contacts(text_value) OR text_value ~* '(t\.me/|wa\.me/)') THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'body', DETAIL = 'contacts';
  END IF;
  INSERT INTO public.company_reviews (request_id, author_company_id, subject_company_id, author_user_id, side, rating, body)
  VALUES (request, company, subject, author, found_side, rating, text_value)
  ON CONFLICT (request_id, author_company_id, subject_company_id) DO NOTHING
  RETURNING id INTO review;
  IF review IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'A review is already left';
  END IF;
  RETURN review;
END;
$$;
REVOKE ALL ON FUNCTION rfq_review_leave(uuid, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_review_leave(uuid, uuid, integer, text) TO smpl_app;

-- Reviews about the current company: published ones with the request number, never the author person.
CREATE FUNCTION rfq_company_reviews() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.rfq_require(company, 'read');
  RETURN public.rfq_company_rating(company) || jsonb_build_object('items', (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'rating', v.rating, 'body', v.body, 'side', v.side,
        'requestNo', p.public_no, 'createdAt', v.created_at) ORDER BY v.created_at DESC), '[]'::jsonb)
    FROM (SELECT * FROM public.company_reviews WHERE subject_company_id = company AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 200) v
    JOIN public.purchase_requests p ON p.id = v.request_id));
END;
$$;
REVOKE ALL ON FUNCTION rfq_company_reviews() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_company_reviews() TO smpl_app;

-- Moderation: the latest reviews with both companies, and hiding one with a reason.
CREATE FUNCTION rfq_moderation_reviews() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.rfq_require_moderator();
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'rating', v.rating, 'body', v.body, 'side', v.side,
      'requestNo', p.public_no, 'author', a.legal_name, 'subject', s.legal_name, 'createdAt', v.created_at,
      'hiddenAt', v.hidden_at, 'hiddenReason', v.hidden_reason) ORDER BY v.created_at DESC), '[]'::jsonb)
    FROM (SELECT * FROM public.company_reviews ORDER BY created_at DESC LIMIT 200) v
    JOIN public.purchase_requests p ON p.id = v.request_id
    JOIN public.companies a ON a.id = v.author_company_id JOIN public.companies s ON s.id = v.subject_company_id);
END;
$$;
REVOKE ALL ON FUNCTION rfq_moderation_reviews() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_moderation_reviews() TO smpl_app;

CREATE FUNCTION rfq_review_hide(review uuid, reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  moderator uuid := public.rfq_require_moderator();
  why text := nullif(btrim(reason), '');
BEGIN
  IF why IS NULL OR char_length(why) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = 'SM140', MESSAGE = 'reason';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.company_reviews WHERE id = review) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Review not found';
  END IF;
  UPDATE public.company_reviews SET hidden_at = now(), hidden_by = moderator, hidden_reason = why WHERE id = review AND hidden_at IS NULL;
  RETURN CASE WHEN FOUND THEN 'hidden' ELSE 'already' END;
END;
$$;
REVOKE ALL ON FUNCTION rfq_review_hide(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_review_hide(uuid, text) TO smpl_app;

-- The buyer sees the supplier's rating (count, and the average from three) next to each anonymous offer.
CREATE OR REPLACE FUNCTION rfq_buyer_offers(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  IF NOT EXISTS (SELECT 1 FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer) THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  SELECT coalesce(jsonb_agg(public.rfq_offer_json(n.offer_row, true)
      || jsonb_build_object('supplierNo', n.supplier_no, 'supplierVerified', n.verified,
           'supplierRating', public.rfq_company_rating(n.supplier)) ORDER BY n.supplier_no), '[]'::jsonb)
  INTO result
  FROM (
    SELECT o AS offer_row, o.status, o.supplier_company_id AS supplier, row_number() OVER (ORDER BY o.created_at, o.id) AS supplier_no,
      c.verification_status = 'approved' AS verified
    FROM public.offers o JOIN public.companies c ON c.id = o.supplier_company_id
    WHERE o.request_id = request
  ) AS n
  WHERE n.status = 'active';
  RETURN result;
END;
$$;

-- The operator sees the rating next to each candidate.
CREATE OR REPLACE FUNCTION rfq_invitation_candidates(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  found_request public.purchase_requests%ROWTYPE;
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  found_request := public.rfq_operator_request(request);
  SELECT coalesce(jsonb_agg(entry ORDER BY (entry ->> 'score')::integer DESC, last_invited NULLS FIRST, entry ->> 'legalName', entry ->> 'companyId'), '[]'::jsonb)
  INTO result
  FROM (
    SELECT jsonb_build_object(
        'companyId', c.id, 'legalName', c.legal_name, 'commercialName', c.commercial_name,
        'verification', c.verification_status, 'serviceArea', coalesce(p.service_area, 'city'),
        'delivery', coalesce(p.delivery, false), 'rating', public.rfq_company_rating(c.id),
        'invited', EXISTS (SELECT 1 FROM public.request_invitations i WHERE i.request_id = request AND i.supplier_company_id = c.id)
      ) || public.rfq_supplier_match(c.id, found_request) AS entry,
      (SELECT max(i.invited_at) FROM public.request_invitations i WHERE i.supplier_company_id = c.id AND i.request_id <> request) AS last_invited
    FROM public.companies c LEFT JOIN public.supplier_profiles p ON p.company_id = c.id
    WHERE c.is_supplier AND c.id <> found_request.buyer_company_id AND public.rfq_request_matches(c.id, found_request)
      AND EXISTS (SELECT 1 FROM public.company_members m WHERE m.company_id = c.id)
  ) AS ranked;
  RETURN result;
END;
$$;
