-- C5 / TAP-027: the buyer's comparison of offers (P0-core). Read-only: no table changes.
-- One table per request: the current request lines with each offer's answer, the best unit price per line, and per
-- offer the totals with delivery, VAT, lead time, validity and marks for incomplete, outdated and expired offers.
-- Only "comparable" offers (active, within validity, answering the current request revision) take part in the marks.
-- The marks (best price per line, lowest total among complete offers, shortest lead time) are hints: the system never
-- picks a winner, the buyer decides (C6). Suppliers are numbered as in rfq_buyer_offers, without the company.

CREATE FUNCTION rfq_buyer_comparison(request uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  buyer uuid := public.rfq_buyer_company();
  found_request public.purchase_requests%ROWTYPE;
  revision public.request_revisions%ROWTYPE;
  result jsonb;
BEGIN
  PERFORM public.rfq_expire_requests();
  SELECT * INTO found_request FROM public.purchase_requests WHERE id = request AND buyer_company_id = buyer;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'SM142', MESSAGE = 'Request not found';
  END IF;
  SELECT * INTO revision FROM public.request_revisions
  WHERE request_id = request AND revision_no = found_request.current_revision;

  WITH numbered AS (
    SELECT o.id, o.status, o.current_version, o.valid_until, c.verification_status = 'approved' AS verified,
      row_number() OVER (ORDER BY o.created_at, o.id) AS supplier_no
    FROM public.offers o JOIN public.companies c ON c.id = o.supplier_company_id
    WHERE o.request_id = request
  ), active AS (
    SELECT n.*, v.request_revision, v.delivery_mode, v.delivery_cost_minor, v.lead_days, v.vat_included, v.comment,
      v.items_total_minor, v.total_minor, v.created_at AS submitted_at,
      n.valid_until <= statement_timestamp() AS expired,
      v.request_revision < found_request.current_revision AS outdated
    FROM numbered n JOIN public.offer_versions v ON v.offer_id = n.id AND v.version_no = n.current_version
    WHERE n.status = 'active'
  ), lines AS (
    SELECT * FROM public.request_items WHERE request_id = request AND revision_no = revision.revision_no
  ), cells AS (
    -- Outdated offers answer other lines: they are listed with their totals but not placed in the line table.
    SELECT a.supplier_no, a.expired, NOT a.expired AS comparable, x.line_no, x.availability, x.unit_price_minor,
      x.offered_qty, x.line_total_minor, x.is_analog, x.analog_note,
      x.availability <> 'unavailable' AND x.offered_qty < l.requested_qty AS short
    FROM active a
    JOIN public.offer_items x ON x.offer_id = a.id AND x.version_no = a.current_version
    JOIN lines l ON l.line_no = x.line_no
    WHERE NOT a.outdated
  ), best AS (
    SELECT line_no, min(unit_price_minor) AS price FROM cells
    WHERE comparable AND availability <> 'unavailable' GROUP BY line_no
  ), coverage AS (
    SELECT supplier_no, count(*) FILTER (WHERE availability <> 'unavailable') AS offered,
      count(*) FILTER (WHERE availability <> 'unavailable' AND NOT short) AS full_lines
    FROM cells GROUP BY supplier_no
  ), offers AS (
    SELECT a.*, NOT a.expired AND NOT a.outdated AS comparable,
      CASE WHEN a.outdated THEN NULL ELSE coalesce(cv.full_lines, 0) = (SELECT count(*) FROM lines) END AS complete,
      CASE WHEN a.outdated THEN NULL ELSE coalesce(cv.offered, 0) END AS offered_lines
    FROM active a LEFT JOIN coverage cv ON cv.supplier_no = a.supplier_no
  ), marks AS (
    SELECT (SELECT min(total_minor) FROM offers WHERE comparable AND complete) AS lowest_total,
      (SELECT min(lead_days) FROM offers WHERE comparable) AS fastest
  )
  SELECT jsonb_build_object(
    'request', jsonb_build_object('id', found_request.id, 'publicNo', found_request.public_no, 'title', found_request.title,
      'status', found_request.status, 'revision', found_request.current_revision, 'offersDueAt', found_request.offers_due_at,
      'vatRequired', revision.vat_required, 'deliveryMode', revision.delivery_mode, 'partialAllowed', revision.partial_allowed,
      'lineCount', (SELECT count(*) FROM lines)),
    'currency', 'KZT',
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'lineNo', l.line_no, 'name', l.name, 'brand', l.brand, 'model', l.model, 'unit', l.unit_code,
        'qty', trim(trailing '.' FROM trim(trailing '0' FROM l.requested_qty::text)), 'analogsAllowed', l.analogs_allowed,
        'bestUnitPriceMinor', b.price::text,
        'offers', coalesce((SELECT jsonb_agg(jsonb_build_object(
            'supplierNo', c.supplier_no, 'availability', c.availability, 'unitPriceMinor', c.unit_price_minor::text,
            'qty', trim(trailing '.' FROM trim(trailing '0' FROM c.offered_qty::text)), 'lineTotalMinor', c.line_total_minor::text,
            'analog', c.is_analog, 'analogNote', c.analog_note, 'short', c.short, 'expired', c.expired,
            'best', c.comparable AND c.availability <> 'unavailable' AND c.unit_price_minor = b.price) ORDER BY c.supplier_no)
          FROM cells c WHERE c.line_no = l.line_no), '[]'::jsonb)
      ) ORDER BY l.line_no) FROM lines l LEFT JOIN best b ON b.line_no = l.line_no), '[]'::jsonb),
    'offers', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'supplierNo', o.supplier_no, 'supplierVerified', o.verified, 'version', o.current_version,
        'status', CASE WHEN o.expired THEN 'expired' ELSE 'active' END, 'outdated', o.outdated, 'comparable', o.comparable,
        'complete', o.complete, 'offeredLines', o.offered_lines, 'requestRevision', o.request_revision,
        'deliveryMode', o.delivery_mode, 'deliveryCostMinor', o.delivery_cost_minor::text,
        'itemsTotalMinor', o.items_total_minor::text, 'totalMinor', o.total_minor::text, 'vatIncluded', o.vat_included,
        'leadDays', o.lead_days, 'validUntil', o.valid_until, 'comment', o.comment, 'submittedAt', o.submitted_at,
        'lowestTotal', o.comparable AND o.complete AND o.total_minor = m.lowest_total,
        'fastest', o.comparable AND o.lead_days = m.fastest) ORDER BY o.supplier_no)
      FROM offers o CROSS JOIN marks m), '[]'::jsonb),
    'summary', (SELECT jsonb_build_object('offers', count(*), 'comparable', count(*) FILTER (WHERE comparable),
        'complete', count(*) FILTER (WHERE comparable AND complete), 'outdated', count(*) FILTER (WHERE outdated),
        'expired', count(*) FILTER (WHERE expired),
        'lowestCompleteTotalMinor', (SELECT lowest_total::text FROM marks), 'shortestLeadDays', (SELECT fastest FROM marks))
      FROM offers)
  ) INTO result;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION rfq_buyer_comparison(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rfq_buyer_comparison(uuid) TO smpl_app;
