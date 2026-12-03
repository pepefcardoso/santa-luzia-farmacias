CREATE TYPE "public"."stock_movement_reason" AS ENUM('MANUAL_EDIT', 'REVIEW_PAGE', 'IMPORT', 'ORDER_PICKED', 'ORDER_RETURNED');--> statement-breakpoint
CREATE TYPE "public"."stock_reservation_status" AS ENUM('active', 'committed', 'released');--> statement-breakpoint
CREATE TABLE "stock_level" (
	"unit_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"counted_at" timestamp with time zone,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_level_unit_id_product_id_pk" PRIMARY KEY("unit_id","product_id"),
	CONSTRAINT "stock_level_on_hand_non_negative_chk" CHECK ("stock_level"."on_hand" >= 0),
	CONSTRAINT "stock_level_version_non_negative_chk" CHECK ("stock_level"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_movement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"delta" integer NOT NULL,
	"before" integer NOT NULL,
	"after" integer NOT NULL,
	"reason" "stock_movement_reason" NOT NULL,
	"reference_type" text,
	"reference_id" text,
	"actor_id" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movement_after_equals_before_plus_delta_chk" CHECK ("stock_movement"."after" = "stock_movement"."before" + "stock_movement"."delta"),
	CONSTRAINT "stock_movement_non_negative_chk" CHECK ("stock_movement"."before" >= 0 AND "stock_movement"."after" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_reservation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"reference_type" text NOT NULL,
	"reference_id" uuid NOT NULL,
	"status" "stock_reservation_status" DEFAULT 'active' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "stock_reservation_qty_positive_chk" CHECK ("stock_reservation"."qty" > 0)
);
--> statement-breakpoint
ALTER TABLE "stock_level" ADD CONSTRAINT "stock_level_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_level" ADD CONSTRAINT "stock_level_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation" ADD CONSTRAINT "stock_reservation_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation" ADD CONSTRAINT "stock_reservation_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_level_product_id_idx" ON "stock_level" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "stock_movement_product_unit_created_at_idx" ON "stock_movement" USING btree ("product_id","unit_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "stock_reservation_active_unit_product_idx" ON "stock_reservation" USING btree ("unit_id","product_id") WHERE "stock_reservation"."status" = 'active';--> statement-breakpoint
CREATE INDEX "stock_reservation_reference_idx" ON "stock_reservation" USING btree ("reference_type","reference_id");--> statement-breakpoint
CREATE INDEX "stock_reservation_expires_at_idx" ON "stock_reservation" USING btree ("expires_at") WHERE "stock_reservation"."status" = 'active';
--> statement-breakpoint
CREATE TRIGGER "stock_movement_prevent_mutation"
BEFORE UPDATE OR DELETE ON "stock_movement"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_append_only_mutation();
--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT, INSERT, UPDATE ON TABLE "stock_level" TO app;
		REVOKE DELETE ON TABLE "stock_level" FROM app;
		GRANT SELECT, INSERT ON TABLE "stock_movement" TO app;
		REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "stock_movement" FROM app;
		GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "stock_reservation" TO app;
	END IF;
END
$$;