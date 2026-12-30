-- Takes back 125. A decision of the kind "safest" cannot be named without it, so the rollback stops while there are such decisions: nothing is deleted silently.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchase_decisions WHERE kind = 'safest') THEN RAISE EXCEPTION 'There are decisions of the kind safest: keep migration 125 or export them first'; END IF;
END;
$$;
DROP FUNCTION purchase_trail(uuid);
ALTER TABLE purchase_decisions DROP CONSTRAINT purchase_decisions_kind_check;
ALTER TABLE purchase_decisions ADD CONSTRAINT purchase_decisions_kind_check CHECK (kind IN ('cheapest', 'single', 'fastest', 'fewest', 'terms', 'balanced'));
