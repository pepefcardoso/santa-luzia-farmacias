CREATE TYPE "public"."import_batch_status" AS ENUM('uploaded', 'mapped', 'validated', 'applied', 'failed');--> statement-breakpoint
CREATE TYPE "public"."import_row_status" AS ENUM('ok', 'error', 'quarantine', 'skipped');--> statement-breakpoint
CREATE TABLE "import_batch" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"file_hash" text NOT NULL,
	"filename" text NOT NULL,
	"encoding" text DEFAULT 'utf-8' NOT NULL,
	"delimiter" text DEFAULT ',' NOT NULL,
	"headers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "import_batch_status" DEFAULT 'uploaded' NOT NULL,
	"mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "import_row" (
	"batch_id" uuid NOT NULL,
	"row_no" integer NOT NULL,
	"raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"normalized" jsonb,
	"status" "import_row_status" DEFAULT 'ok' NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "import_row_batch_id_row_no_pk" PRIMARY KEY("batch_id","row_no")
);
--> statement-breakpoint
ALTER TABLE "import_row" ADD CONSTRAINT "import_row_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_batch_status_created_at_idx" ON "import_batch" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "import_batch_file_hash_idx" ON "import_batch" USING btree ("file_hash");--> statement-breakpoint
CREATE INDEX "import_row_batch_status_idx" ON "import_row" USING btree ("batch_id","status");
--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
			"import_batch",
			"import_row"
		TO app;
	END IF;
END
$$;