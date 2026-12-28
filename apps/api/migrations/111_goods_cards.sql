-- TAP-142, TAP-143: the card of a goods - one identity for requests, researches and the history of a company - and two more ways of a decision.
-- The key is the one of the history (history.ts: goodsKey). Seen by the buying side of its own company only.
CREATE TABLE goods_cards (
  company_id uuid NOT NULL REFERENCES companies (id),
  goods text NOT NULL CHECK (goods ~ '^[0-9a-f]{32}$'),
  card jsonb NOT NULL CHECK (jsonb_typeof(card) = 'object' AND octet_length(card::text) <= 20000),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, goods)
);
ALTER TABLE goods_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE goods_cards FORCE ROW LEVEL SECURITY;
CREATE POLICY goods_cards_owner ON goods_cards TO CURRENT_USER USING (true) WITH CHECK (true);
REVOKE ALL ON goods_cards FROM PUBLIC;

CREATE FUNCTION goods_card_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM public.research_require('read');
  RETURN coalesce((SELECT jsonb_object_agg(goods, card) FROM public.goods_cards WHERE company_id = nullif(current_setting('smpl.company_id', true), '')::uuid), '{}'::jsonb);
END;
$$;

CREATE FUNCTION goods_card_save(goods_key text, content jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE company uuid := nullif(current_setting('smpl.company_id', true), '')::uuid;
BEGIN
  PERFORM public.research_require('buy');
  PERFORM 1 FROM public.companies WHERE id = company FOR UPDATE;
  INSERT INTO public.goods_cards (company_id, goods, card, updated_by) VALUES (company, goods_key, content, nullif(current_setting('smpl.user_id', true), '')::uuid)
  ON CONFLICT (company_id, goods) DO UPDATE SET card = excluded.card, updated_by = excluded.updated_by, updated_at = now();
  IF (SELECT count(*) FROM public.goods_cards WHERE company_id = company) > 5000 THEN RAISE EXCEPTION USING ERRCODE = 'SM141', MESSAGE = 'Too many cards'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION goods_card_list(), goods_card_save(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION goods_card_list(), goods_card_save(text, jsonb) TO smpl_app;

ALTER TABLE purchase_decisions DROP CONSTRAINT purchase_decisions_kind_check;
ALTER TABLE purchase_decisions ADD CONSTRAINT purchase_decisions_kind_check CHECK (kind IN ('cheapest', 'single', 'fastest', 'fewest', 'terms'));
