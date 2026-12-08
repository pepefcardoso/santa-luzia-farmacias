CREATE TABLE "delivery_fee_band" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid NOT NULL,
	"max_distance_m" integer NOT NULL,
	"fee_cents" integer NOT NULL,
	"sort" integer NOT NULL,
	CONSTRAINT "delivery_fee_band_unit_sort_uniq" UNIQUE("unit_id","sort"),
	CONSTRAINT "delivery_fee_band_unit_max_distance_uniq" UNIQUE("unit_id","max_distance_m"),
	CONSTRAINT "delivery_fee_band_max_distance_positive_chk" CHECK ("delivery_fee_band"."max_distance_m" > 0),
	CONSTRAINT "delivery_fee_band_fee_non_negative_chk" CHECK ("delivery_fee_band"."fee_cents" >= 0),
	CONSTRAINT "delivery_fee_band_sort_non_negative_chk" CHECK ("delivery_fee_band"."sort" >= 0)
);
--> statement-breakpoint
CREATE TABLE "delivery_slot_rule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"starts" time NOT NULL,
	"ends" time NOT NULL,
	"slot_minutes" integer NOT NULL,
	"capacity" integer NOT NULL,
	CONSTRAINT "delivery_slot_rule_weekday_range_chk" CHECK ("delivery_slot_rule"."weekday" >= 0 AND "delivery_slot_rule"."weekday" <= 6),
	CONSTRAINT "delivery_slot_rule_starts_before_ends_chk" CHECK ("delivery_slot_rule"."starts" < "delivery_slot_rule"."ends"),
	CONSTRAINT "delivery_slot_rule_slot_minutes_positive_chk" CHECK ("delivery_slot_rule"."slot_minutes" > 0),
	CONSTRAINT "delivery_slot_rule_capacity_min_one_chk" CHECK ("delivery_slot_rule"."capacity" >= 1)
);
--> statement-breakpoint
ALTER TABLE "delivery_fee_band" ADD CONSTRAINT "delivery_fee_band_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_slot_rule" ADD CONSTRAINT "delivery_slot_rule_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_fee_band_unit_sort_idx" ON "delivery_fee_band" USING btree ("unit_id","sort");--> statement-breakpoint
CREATE INDEX "delivery_slot_rule_unit_weekday_starts_idx" ON "delivery_slot_rule" USING btree ("unit_id","weekday","starts");
--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
			"delivery_fee_band",
			"delivery_slot_rule"
		TO app;
	END IF;
END
$$;
