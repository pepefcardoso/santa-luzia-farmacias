CREATE TABLE "unit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"short_name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unit_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "unit_id" uuid;--> statement-breakpoint
CREATE INDEX "audit_log_unit_id_created_at_idx" ON "audit_log" USING btree ("unit_id","created_at");
--> statement-breakpoint
-- F1-01: Seed reference units (idempotent)
INSERT INTO "unit" ("slug", "name", "short_name")
VALUES
	('km60', 'Unidade KM 60', 'KM 60'),
	('morrotes', 'Unidade Morrotes', 'Morrotes')
ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
-- F1-01: Least-privilege grants for runtime role `app`
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT ON TABLE "unit" TO app;
		REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE "unit" FROM app;
		GRANT SELECT, INSERT ON TABLE "audit_log" TO app;
		REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "audit_log" FROM app;
	END IF;
END
$$;
