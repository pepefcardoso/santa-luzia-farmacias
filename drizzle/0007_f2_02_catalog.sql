CREATE EXTENSION IF NOT EXISTS "unaccent";--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS "pg_trgm";--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.immutable_unaccent(text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
PARALLEL SAFE
AS $$
	SELECT public.unaccent('public.unaccent', $1);
$$;--> statement-breakpoint
CREATE TYPE "public"."product_status" AS ENUM('draft', 'published', 'archived', 'quarantined');--> statement-breakpoint
CREATE TABLE "brand" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "category" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_id" uuid,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"sellable" boolean DEFAULT false NOT NULL,
	"requires_review" boolean DEFAULT false NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "category_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "product" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"category_id" uuid NOT NULL,
	"brand_id" uuid,
	"ean" text,
	"sku" text,
	"trier_code" integer,
	"price_cents" integer DEFAULT 0 NOT NULL,
	"promo_price_cents" integer,
	"promo_starts_at" timestamp with time zone,
	"promo_ends_at" timestamp with time zone,
	"max_per_cart" integer DEFAULT 10 NOT NULL,
	"status" "product_status" DEFAULT 'draft' NOT NULL,
	"quarantine_reason" text,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"published_once" boolean DEFAULT false NOT NULL,
	"search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('portuguese', public.immutable_unaccent(coalesce(name, ''))), 'A') || setweight(to_tsvector('portuguese', public.immutable_unaccent(coalesce(description, ''))), 'B')) STORED,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_slug_unique" UNIQUE("slug"),
	CONSTRAINT "product_price_cents_non_negative_chk" CHECK ("product"."price_cents" >= 0),
	CONSTRAINT "product_promo_price_valid_chk" CHECK ("product"."promo_price_cents" IS NULL OR ("product"."promo_price_cents" >= 0 AND "product"."promo_price_cents" < "product"."price_cents")),
	CONSTRAINT "product_promo_window_valid_chk" CHECK ("product"."promo_starts_at" IS NULL OR "product"."promo_ends_at" IS NULL OR "product"."promo_starts_at" < "product"."promo_ends_at"),
	CONSTRAINT "product_max_per_cart_positive_chk" CHECK ("product"."max_per_cart" > 0)
);
--> statement-breakpoint
ALTER TABLE "category" ADD CONSTRAINT "category_parent_id_category_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."category"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_category_id_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."category"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_brand_id_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brand"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "category_parent_id_idx" ON "category" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "category_sort_name_idx" ON "category" USING btree ("sort","name");--> statement-breakpoint
CREATE UNIQUE INDEX "product_ean_unique_idx" ON "product" USING btree ("ean") WHERE "product"."ean" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "product_sku_unique_idx" ON "product" USING btree ("sku") WHERE "product"."sku" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "product_trier_code_unique_idx" ON "product" USING btree ("trier_code") WHERE "product"."trier_code" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "product_search_vector_gin_idx" ON "product" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "product_name_trgm_idx" ON "product" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "product_category_id_idx" ON "product" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "product_brand_id_idx" ON "product" USING btree ("brand_id");--> statement-breakpoint
CREATE INDEX "product_status_idx" ON "product" USING btree ("status");
--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
			"category",
			"brand"
		TO app;
		GRANT SELECT, INSERT, UPDATE ON TABLE
			"product"
		TO app;
		REVOKE DELETE ON TABLE "product" FROM app;
		GRANT EXECUTE ON FUNCTION public.immutable_unaccent(text) TO app;
	END IF;
END
$$;