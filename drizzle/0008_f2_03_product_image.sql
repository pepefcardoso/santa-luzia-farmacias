CREATE TABLE "product_image" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"alt" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_image_dimensions_positive_chk" CHECK ("product_image"."width" > 0 AND "product_image"."height" > 0),
	CONSTRAINT "product_image_sort_non_negative_chk" CHECK ("product_image"."sort" >= 0)
);
--> statement-breakpoint
ALTER TABLE "product_image" ADD CONSTRAINT "product_image_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_image_product_id_sort_idx" ON "product_image" USING btree ("product_id","sort");--> statement-breakpoint
CREATE INDEX "product_image_storage_key_idx" ON "product_image" USING btree ("storage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "product_image_one_primary_per_product_idx" ON "product_image" USING btree ("product_id") WHERE "product_image"."is_primary" = true;
--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "product_image" TO app;
	END IF;
END
$$;