CREATE TYPE "public"."fiscal_status" AS ENUM('not_entered', 'entered', 'invoiced');--> statement-breakpoint
CREATE TYPE "public"."fulfillment_type" AS ENUM('pickup', 'delivery');--> statement-breakpoint
CREATE TYPE "public"."order_actor_type" AS ENUM('staff', 'customer', 'system');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('PENDING_CONFIRMATION', 'AWAITING_PAYMENT', 'CONFIRMED_PAY_AT_STORE', 'PAID', 'PREPARING', 'READY', 'OUT_FOR_DELIVERY', 'COMPLETED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'REFUNDED');--> statement-breakpoint
CREATE TYPE "public"."payment_mode" AS ENUM('online', 'pay_at_store');--> statement-breakpoint
CREATE SEQUENCE "public"."order_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "order" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"public_id" text NOT NULL,
	"unit_id" uuid NOT NULL,
	"customer_id" text,
	"contact_name" text NOT NULL,
	"contact_email" text NOT NULL,
	"contact_phone" text NOT NULL,
	"fulfillment_type" "fulfillment_type" NOT NULL,
	"payment_mode" "payment_mode" NOT NULL,
	"status" "order_status" DEFAULT 'PENDING_CONFIRMATION' NOT NULL,
	"fiscal_status" "fiscal_status" DEFAULT 'not_entered' NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"discount_cents" integer DEFAULT 0 NOT NULL,
	"shipping_cents" integer DEFAULT 0 NOT NULL,
	"total_cents" integer NOT NULL,
	"refunded_cents" integer DEFAULT 0 NOT NULL,
	"store_payment_method" text,
	"store_payment_amount_cents" integer,
	"store_payment_recorded_at" timestamp with time zone,
	"customer_note" text,
	"delivery_address" jsonb,
	"delivery_distance_m" integer,
	"delivery_slot_start" timestamp with time zone,
	"delivery_slot_end" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"trier_sale_number" text,
	"trier_invoice_number" text,
	"trier_invoice_key" text,
	"invoice_cpf_enc" text,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_number_unique" UNIQUE("number"),
	CONSTRAINT "order_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "order_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "order_subtotal_nonneg_chk" CHECK ("order"."subtotal_cents" >= 0),
	CONSTRAINT "order_discount_nonneg_chk" CHECK ("order"."discount_cents" >= 0),
	CONSTRAINT "order_shipping_nonneg_chk" CHECK ("order"."shipping_cents" >= 0),
	CONSTRAINT "order_total_nonneg_chk" CHECK ("order"."total_cents" >= 0),
	CONSTRAINT "order_refunded_nonneg_chk" CHECK ("order"."refunded_cents" >= 0),
	CONSTRAINT "order_refunded_le_total_chk" CHECK ("order"."refunded_cents" <= "order"."total_cents"),
	CONSTRAINT "order_total_formula_chk" CHECK ("order"."total_cents" = "order"."subtotal_cents" + "order"."shipping_cents" - "order"."discount_cents")
);
--> statement-breakpoint
CREATE TABLE "order_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"name_snapshot" text NOT NULL,
	"ean_snapshot" text,
	"trier_code_snapshot" text,
	"unit_price_cents" integer NOT NULL,
	"original_quantity" integer NOT NULL,
	"quantity" integer NOT NULL,
	"line_total_cents" integer NOT NULL,
	"unavailable_reason" text,
	CONSTRAINT "order_item_price_nonneg_chk" CHECK ("order_item"."unit_price_cents" >= 0),
	CONSTRAINT "order_item_orig_qty_pos_chk" CHECK ("order_item"."original_quantity" > 0),
	CONSTRAINT "order_item_qty_bounds_chk" CHECK ("order_item"."quantity" >= 0 AND "order_item"."quantity" <= "order_item"."original_quantity"),
	CONSTRAINT "order_item_line_total_chk" CHECK ("order_item"."line_total_cents" = "order_item"."unit_price_cents" * "order_item"."quantity")
);
--> statement-breakpoint
CREATE TABLE "order_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"revision_no" integer NOT NULL,
	"actor_id" text,
	"reason" text NOT NULL,
	"before" jsonb NOT NULL,
	"after" jsonb NOT NULL,
	"total_before_cents" integer NOT NULL,
	"total_after_cents" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "order_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"from_status" "order_status",
	"to_status" "order_status" NOT NULL,
	"actor_type" "order_actor_type" NOT NULL,
	"actor_id" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order" ADD CONSTRAINT "order_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order" ADD CONSTRAINT "order_customer_id_customer_user_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_revision" ADD CONSTRAINT "order_revision_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_unit_status_created_idx" ON "order" USING btree ("unit_id","status","created_at" desc);--> statement-breakpoint
CREATE INDEX "order_customer_id_idx" ON "order" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "order_contact_email_idx" ON "order" USING btree ("contact_email");--> statement-breakpoint
CREATE INDEX "order_item_order_id_idx" ON "order_item" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "order_revision_order_id_idx" ON "order_revision" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "order_status_history_order_id_created_idx" ON "order_status_history" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE TRIGGER "order_revision_prevent_mutation"
BEFORE UPDATE OR DELETE ON "order_revision"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();--> statement-breakpoint
CREATE TRIGGER "order_status_history_prevent_mutation"
BEFORE UPDATE OR DELETE ON "order_status_history"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT USAGE, SELECT ON SEQUENCE "public"."order_number_seq" TO app;
		GRANT SELECT, INSERT, UPDATE ON TABLE "order", "order_item" TO app;
		REVOKE DELETE ON TABLE "order", "order_item" FROM app;
		GRANT SELECT, INSERT ON TABLE "order_revision", "order_status_history" TO app;
		REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "order_revision", "order_status_history" FROM app;
	END IF;
END
$$;