CREATE TABLE "geocode_cache" (
	"key_hash" text PRIMARY KEY NOT NULL,
	"lat" numeric(9, 6) NOT NULL,
	"lng" numeric(9, 6) NOT NULL,
	"provider" text NOT NULL,
	"precision" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "geocode_cache_key_hash_len_chk" CHECK (length("geocode_cache"."key_hash") = 64),
	CONSTRAINT "geocode_cache_lat_range_chk" CHECK ("geocode_cache"."lat" >= -90 AND "geocode_cache"."lat" <= 90),
	CONSTRAINT "geocode_cache_lng_range_chk" CHECK ("geocode_cache"."lng" >= -180 AND "geocode_cache"."lng" <= 180),
	CONSTRAINT "geocode_cache_precision_chk" CHECK ("geocode_cache"."precision" IN ('address', 'cep')),
	CONSTRAINT "geocode_cache_provider_non_empty_chk" CHECK (length("geocode_cache"."provider") > 0)
);
--> statement-breakpoint
CREATE TABLE "route_cache" (
	"key_hash" text PRIMARY KEY NOT NULL,
	"distance_m" integer NOT NULL,
	"duration_s" integer NOT NULL,
	"provider" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "route_cache_key_hash_len_chk" CHECK (length("route_cache"."key_hash") = 64),
	CONSTRAINT "route_cache_distance_non_negative_chk" CHECK ("route_cache"."distance_m" >= 0),
	CONSTRAINT "route_cache_duration_non_negative_chk" CHECK ("route_cache"."duration_s" >= 0),
	CONSTRAINT "route_cache_provider_non_empty_chk" CHECK (length("route_cache"."provider") > 0)
);
--> statement-breakpoint
CREATE INDEX "geocode_cache_expires_at_idx" ON "geocode_cache" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "route_cache_expires_at_idx" ON "route_cache" USING btree ("expires_at");
--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
			"geocode_cache",
			"route_cache"
		TO app;
	END IF;
END
$$;
