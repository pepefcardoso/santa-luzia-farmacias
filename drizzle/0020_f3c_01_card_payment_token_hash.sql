ALTER TABLE "payment" ADD COLUMN "token_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_token_hash_uidx" ON "payment" USING btree ("token_hash") WHERE "payment"."token_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "payment_card_failed_window_idx" ON "payment" USING btree ("order_id","created_at") WHERE "payment"."method" = 'credit_card' AND "payment"."status" = 'FAILED';