CREATE TYPE "public"."setting_scope" AS ENUM('global', 'unit');--> statement-breakpoint
CREATE TABLE "app_setting" (
	"key" text NOT NULL,
	"scope" "setting_scope" NOT NULL,
	"scope_id" uuid DEFAULT '00000000-0000-0000-0000-000000000000' NOT NULL,
	"value" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_setting_key_scope_scope_id_pk" PRIMARY KEY("key","scope","scope_id")
);
--> statement-breakpoint
CREATE TABLE "unit_closure" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid,
	"date" date NOT NULL,
	"opens" time,
	"closes" time,
	"reason" text NOT NULL,
	CONSTRAINT "unit_closure_times_consistent_chk" CHECK (("unit_closure"."opens" IS NULL AND "unit_closure"."closes" IS NULL) OR ("unit_closure"."opens" IS NOT NULL AND "unit_closure"."closes" IS NOT NULL AND "unit_closure"."opens" < "unit_closure"."closes"))
);
--> statement-breakpoint
CREATE TABLE "unit_hours" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"opens" time NOT NULL,
	"closes" time NOT NULL,
	CONSTRAINT "unit_hours_weekday_range_chk" CHECK ("unit_hours"."weekday" >= 0 AND "unit_hours"."weekday" <= 6),
	CONSTRAINT "unit_hours_opens_before_closes_chk" CHECK ("unit_hours"."opens" < "unit_hours"."closes")
);
--> statement-breakpoint
CREATE TABLE "unit_profile" (
	"unit_id" uuid PRIMARY KEY NOT NULL,
	"legal_name" text,
	"cnpj" text,
	"address_line" text NOT NULL,
	"neighborhood" text NOT NULL,
	"city" text NOT NULL,
	"state" text NOT NULL,
	"cep" text NOT NULL,
	"lat" numeric(9, 6),
	"lng" numeric(9, 6),
	"phone" text NOT NULL,
	"whatsapp" text NOT NULL,
	"email" text,
	"pickup_enabled" boolean DEFAULT true NOT NULL,
	"delivery_enabled" boolean DEFAULT false NOT NULL,
	"temporarily_closed" boolean DEFAULT false NOT NULL,
	"notes" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "unit_closure" ADD CONSTRAINT "unit_closure_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_hours" ADD CONSTRAINT "unit_hours_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_profile" ADD CONSTRAINT "unit_profile_unit_id_unit_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."unit"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_setting_scope_scope_id_idx" ON "app_setting" USING btree ("scope","scope_id");--> statement-breakpoint
CREATE INDEX "unit_closure_date_unit_idx" ON "unit_closure" USING btree ("date","unit_id");--> statement-breakpoint
CREATE INDEX "unit_hours_unit_weekday_opens_idx" ON "unit_hours" USING btree ("unit_id","weekday","opens");
--> statement-breakpoint
-- Seed unit_profile for seeded units (km60 and morrotes) from lib/data.ts and app/layout.tsx (email intentionally NULL)
INSERT INTO "unit_profile" (
	"unit_id",
	"address_line",
	"neighborhood",
	"city",
	"state",
	"cep",
	"lat",
	"lng",
	"phone",
	"whatsapp",
	"email",
	"pickup_enabled",
	"delivery_enabled",
	"temporarily_closed"
)
SELECT
	u."id",
	'Rodovia Norberto Brunato, 4598',
	'KM 60',
	'Tubarão',
	'SC',
	'88702-803',
	-28.468013,
	-49.071443,
	'5548991565677',
	'5548991565677',
	NULL,
	true,
	false,
	false
FROM "unit" u
WHERE u."slug" = 'km60'
ON CONFLICT ("unit_id") DO NOTHING;
--> statement-breakpoint
INSERT INTO "unit_profile" (
	"unit_id",
	"address_line",
	"neighborhood",
	"city",
	"state",
	"cep",
	"lat",
	"lng",
	"phone",
	"whatsapp",
	"email",
	"pickup_enabled",
	"delivery_enabled",
	"temporarily_closed"
)
SELECT
	u."id",
	'Rua São João, 398',
	'Morrotes',
	'Tubarão',
	'SC',
	'88704-100',
	-28.480284,
	-49.027966,
	'5548974008106',
	'5548974008106',
	NULL,
	true,
	false,
	false
FROM "unit" u
WHERE u."slug" = 'morrotes'
ON CONFLICT ("unit_id") DO NOTHING;
--> statement-breakpoint
-- Seed unit_hours for KM 60: Mon-Sat (1..6) 08:00-12:00 and 13:30-20:00 (Sunday closed)
INSERT INTO "unit_hours" ("unit_id", "weekday", "opens", "closes")
SELECT u."id", d."weekday", slot."opens"::time, slot."closes"::time
FROM "unit" u
CROSS JOIN (VALUES (1), (2), (3), (4), (5), (6)) AS d("weekday")
CROSS JOIN (VALUES ('08:00', '12:00'), ('13:30', '20:00')) AS slot("opens", "closes")
WHERE u."slug" = 'km60'
  AND NOT EXISTS (
	SELECT 1 FROM "unit_hours" existing
	WHERE existing."unit_id" = u."id"
	  AND existing."weekday" = d."weekday"
	  AND existing."opens" = slot."opens"::time
	  AND existing."closes" = slot."closes"::time
  );
--> statement-breakpoint
-- Seed unit_hours for Morrotes: Mon-Fri (1..5) 08:00-12:00 and 13:30-18:30; Sat (6) 08:00-12:00 (Sunday closed)
INSERT INTO "unit_hours" ("unit_id", "weekday", "opens", "closes")
SELECT u."id", d."weekday", slot."opens"::time, slot."closes"::time
FROM "unit" u
CROSS JOIN (VALUES (1), (2), (3), (4), (5)) AS d("weekday")
CROSS JOIN (VALUES ('08:00', '12:00'), ('13:30', '18:30')) AS slot("opens", "closes")
WHERE u."slug" = 'morrotes'
  AND NOT EXISTS (
	SELECT 1 FROM "unit_hours" existing
	WHERE existing."unit_id" = u."id"
	  AND existing."weekday" = d."weekday"
	  AND existing."opens" = slot."opens"::time
	  AND existing."closes" = slot."closes"::time
  );
--> statement-breakpoint
INSERT INTO "unit_hours" ("unit_id", "weekday", "opens", "closes")
SELECT u."id", 6, '08:00'::time, '12:00'::time
FROM "unit" u
WHERE u."slug" = 'morrotes'
  AND NOT EXISTS (
	SELECT 1 FROM "unit_hours" existing
	WHERE existing."unit_id" = u."id"
	  AND existing."weekday" = 6
	  AND existing."opens" = '08:00'::time
	  AND existing."closes" = '12:00'::time
  );
--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
			"app_setting",
			"unit_profile",
			"unit_hours",
			"unit_closure"
		TO app;
	END IF;
END
$$;
