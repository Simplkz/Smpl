-- TAP-104, found by test/speed.mjs: the public list looked into every open request before taking the newest hundred.
-- The check of one request reads several tables; with its real price known, PostgreSQL walks the newest first and stops at a hundred.
ALTER FUNCTION public.rfq_public_visible(public.purchase_requests) COST 5000;
