-- Takes back 111: the cards of goods go; make a copy first. A decision saved by one of the two new ways cannot be named without them,
-- so the rollback stops while there are such decisions: nothing is deleted silently.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchase_decisions WHERE kind IN ('fewest', 'terms')) THEN RAISE EXCEPTION 'There are decisions of the kinds fewest or terms: keep migration 111 or export them first'; END IF;
END;
$$;
ALTER TABLE purchase_decisions DROP CONSTRAINT purchase_decisions_kind_check;
ALTER TABLE purchase_decisions ADD CONSTRAINT purchase_decisions_kind_check CHECK (kind IN ('cheapest', 'single', 'fastest'));
DROP FUNCTION goods_card_save(text, jsonb), goods_card_list();
DROP TABLE goods_cards;
