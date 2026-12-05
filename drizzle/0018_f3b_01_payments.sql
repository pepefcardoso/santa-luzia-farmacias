CREATE TYPE "public"."payment_method" AS ENUM('pix', 'credit_card');--> statement-breakpoint
CREATE TYPE "public"."payment_provider" AS ENUM('pagbank', 'cielo', 'fake');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('PENDING', 'IN_REVIEW', 'PAID', 'FAILED', 'EXPIRED', 'CANCELLED', 'PARTIALLY_REFUNDED', 'REFUNDED');--> statement-breakpoint
CREATE TYPE "public"."refund_status" AS ENUM('requested', 'pending', 'done', 'failed');--> statement-breakpoint
CREATE TABLE "payment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"method" "payment_method" NOT NULL,
	"status" "payment_status" DEFAULT 'PENDING' NOT NULL,
	"amount_cents" integer NOT NULL,
	"installments" integer DEFAULT 1 NOT NULL,
	"provider_ref" text NOT NULL,
	"pix_emv" text,
	"pix_expires_at" timestamp with time zone,
	"failure_code" text,
	"needs_review" boolean DEFAULT false NOT NULL,
	"review_reason" text,
	"idempotency_key" text NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "payment_amount_nonneg_chk" CHECK ("payment"."amount_cents" >= 0),
	CONSTRAINT "payment_installments_pos_chk" CHECK ("payment"."installments" >= 1)
);
--> statement-breakpoint
CREATE TABLE "payment_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"event_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "refund" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payment_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"status" "refund_status" DEFAULT 'requested' NOT NULL,
	"provider_ref" text,
	"reason" text NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refund_amount_pos_chk" CHECK ("refund"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund" ADD CONSTRAINT "refund_payment_id_payment_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payment"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund" ADD CONSTRAINT "refund_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_order_id_idx" ON "payment" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "payment_provider_ref_idx" ON "payment" USING btree ("provider","provider_ref");--> statement-breakpoint
CREATE INDEX "payment_pix_expires_pending_idx" ON "payment" USING btree ("pix_expires_at") WHERE "payment"."method" = 'pix' AND "payment"."status" = 'PENDING';--> statement-breakpoint
CREATE UNIQUE INDEX "payment_one_pending_pix_per_order_uidx" ON "payment" USING btree ("order_id") WHERE "payment"."method" = 'pix' AND "payment"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "payment_needs_review_idx" ON "payment" USING btree ("needs_review") WHERE "payment"."needs_review" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_event_provider_event_uidx" ON "payment_event" USING btree ("provider","event_id");--> statement-breakpoint
CREATE INDEX "payment_event_unprocessed_idx" ON "payment_event" USING btree ("received_at") WHERE "payment_event"."processed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "refund_payment_id_idx" ON "refund" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "refund_order_id_idx" ON "refund" USING btree ("order_id");--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		REVOKE ALL ON TABLE "payment", "payment_event", "refund" FROM app;
		GRANT SELECT, INSERT, UPDATE ON TABLE "payment" TO app;
		GRANT SELECT, INSERT, UPDATE ON TABLE "payment_event" TO app;
		GRANT SELECT, INSERT, UPDATE ON TABLE "refund" TO app;
	END IF;
END
$$;
