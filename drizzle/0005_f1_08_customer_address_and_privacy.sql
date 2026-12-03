CREATE TYPE "public"."consent_purpose" AS ENUM('terms', 'privacy', 'marketing_email');--> statement-breakpoint
CREATE TYPE "public"."consent_subject_type" AS ENUM('customer', 'guest');--> statement-breakpoint
CREATE TYPE "public"."privacy_request_status" AS ENUM('pending_verification', 'open', 'in_progress', 'done', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."privacy_request_type" AS ENUM('export', 'erasure');--> statement-breakpoint
CREATE TABLE "customer_address" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" text NOT NULL,
	"label" text NOT NULL,
	"cep" text NOT NULL,
	"street" text NOT NULL,
	"number" text NOT NULL,
	"complement" text,
	"neighborhood" text NOT NULL,
	"city" text NOT NULL,
	"ibge_code" text,
	"reference" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "consent" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_type" "consent_subject_type" NOT NULL,
	"subject_ref" text NOT NULL,
	"purpose" "consent_purpose" NOT NULL,
	"granted" boolean NOT NULL,
	"document_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "privacy_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" text,
	"contact_email" text NOT NULL,
	"type" "privacy_request_type" NOT NULL,
	"status" "privacy_request_status" DEFAULT 'open' NOT NULL,
	"verify_token_hash" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"verified_at" timestamp with time zone,
	"processed_by" text,
	"processed_at" timestamp with time zone,
	"notes" text
);
--> statement-breakpoint
ALTER TABLE "customer_user" ADD COLUMN "terms_version" text;--> statement-breakpoint
ALTER TABLE "customer_user" ADD COLUMN "privacy_version" text;--> statement-breakpoint
ALTER TABLE "customer_user" ADD COLUMN "accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer_address" ADD CONSTRAINT "customer_address_customer_id_customer_user_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_request" ADD CONSTRAINT "privacy_request_customer_id_customer_user_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_address_customer_id_idx" ON "customer_address" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_address_one_default_per_customer_idx" ON "customer_address" USING btree ("customer_id") WHERE "customer_address"."is_default" = true;--> statement-breakpoint
CREATE INDEX "consent_subject_idx" ON "consent" USING btree ("subject_type","subject_ref","created_at");--> statement-breakpoint
CREATE INDEX "privacy_request_customer_id_idx" ON "privacy_request" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "privacy_request_status_idx" ON "privacy_request" USING btree ("status","requested_at");
--> statement-breakpoint
-- F1-08: Least-privilege grants for `app` and append-only enforcement on `consent`
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
			"customer_address",
			"privacy_request"
		TO app;
		GRANT SELECT, INSERT ON TABLE "consent" TO app;
		REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "consent" FROM app;
	END IF;
END
$$;
--> statement-breakpoint
CREATE TRIGGER consent_append_only
BEFORE UPDATE OR DELETE ON "consent"
FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
