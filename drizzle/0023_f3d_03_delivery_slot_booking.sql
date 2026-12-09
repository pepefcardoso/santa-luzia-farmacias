CREATE TYPE "public"."delivery_slot_booking_status" AS ENUM('tentative', 'confirmed', 'released');--> statement-breakpoint
CREATE TABLE "delivery_slot_booking" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"slot_date" date NOT NULL,
	"starts" time NOT NULL,
	"ends" time NOT NULL,
	"status" "delivery_slot_booking_status" DEFAULT 'tentative' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_slot_booking_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "delivery_slot_booking_starts_before_ends_chk" CHECK ("delivery_slot_booking"."starts" < "delivery_slot_booking"."ends")
);
--> statement-breakpoint
ALTER TABLE "order" ADD COLUMN "delivery_approx" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "delivery_slot_booking" ADD CONSTRAINT "delivery_slot_booking_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_slot_booking" ADD CONSTRAINT "delivery_slot_booking_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_slot_booking_unit_date_slot_status_idx" ON "delivery_slot_booking" USING btree ("unit_id","slot_date","starts","ends","status");--> statement-breakpoint
CREATE INDEX "delivery_slot_booking_active_slot_idx" ON "delivery_slot_booking" USING btree ("unit_id","slot_date","starts","ends") WHERE "delivery_slot_booking"."status" IN ('tentative', 'confirmed');
--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT, INSERT, UPDATE ON TABLE "delivery_slot_booking" TO app;
	END IF;
END
$$;