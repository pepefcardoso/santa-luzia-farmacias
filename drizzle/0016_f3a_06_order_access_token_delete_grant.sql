-- F3a-06: Allow `app` role to delete expired `order_access_token` rows (> 30 days) in `maintenance.cleanup`.
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT DELETE ON TABLE "order_access_token" TO app;
	END IF;
END
$$;
