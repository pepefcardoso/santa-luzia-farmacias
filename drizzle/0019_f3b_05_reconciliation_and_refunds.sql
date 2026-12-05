ALTER TABLE "payment" ADD COLUMN "reconcile_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "reconcile_next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "refund" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "refund" ADD COLUMN "failure_code" text;--> statement-breakpoint
ALTER TABLE "refund" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "payment_reconcile_due_idx" ON "payment" USING btree ("updated_at") WHERE "payment"."status" IN ('PENDING', 'IN_REVIEW');--> statement-breakpoint
CREATE UNIQUE INDEX "refund_idempotency_key_uidx" ON "refund" USING btree ("idempotency_key") WHERE "refund"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "refund_pending_review_idx" ON "refund" USING btree ("status","created_at") WHERE "refund"."status" IN ('requested', 'failed');--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_reconcile_attempts_nonneg_chk" CHECK ("payment"."reconcile_attempts" >= 0);--> statement-breakpoint
ALTER TABLE "refund" ADD CONSTRAINT "refund_attempts_nonneg_chk" CHECK ("refund"."attempts" >= 0);