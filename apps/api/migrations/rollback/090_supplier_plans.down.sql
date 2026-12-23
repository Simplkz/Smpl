-- Rollback of 090: no plans, only the daily limit of offers. The recorded payments are deleted: take a copy first if there are any.
CREATE OR REPLACE FUNCTION rfq_quota_offer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rfq-quota:offer:' || NEW.supplier_company_id, 0));
  PERFORM public.rfq_check_quota(NEW.supplier_company_id, 'offers', (
    SELECT count(*) FROM public.offers
    WHERE supplier_company_id = NEW.supplier_company_id AND created_at > statement_timestamp() - interval '24 hours'), 100);
  RETURN NEW;
END;
$$;
DROP FUNCTION plan_record_payment(uuid, text, text), plan_queue(), plan_choose(text), plan_state(), plan_used(uuid), plan_until(uuid);
DROP TABLE plan_payments, company_plans, plan_settings;-- The audit keeps its lines, so the old rule is checked for new ones only.
DO $$
DECLARE rule text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT rule FROM pg_constraint WHERE conrelid = 'moderator_audit'::regclass AND conname = 'moderator_audit_action_check';
  ALTER TABLE moderator_audit DROP CONSTRAINT moderator_audit_action_check;
  EXECUTE 'ALTER TABLE moderator_audit ADD CONSTRAINT moderator_audit_action_check ' || replace(rule, ', ''plan_queue''::text', '') || ' NOT VALID';
END;
$$;
