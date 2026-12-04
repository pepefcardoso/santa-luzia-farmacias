CREATE TABLE "order_access_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"scopes" text[] NOT NULL,
	"label" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_access_token_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "order_access_token" ADD CONSTRAINT "order_access_token_order_id_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_access_token_order_id_idx" ON "order_access_token" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "order_access_token_active_order_idx" ON "order_access_token" USING btree ("order_id","expires_at") WHERE "order_access_token"."revoked_at" IS NULL;--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
		GRANT SELECT, INSERT, UPDATE ON TABLE "order_access_token" TO app;
		REVOKE DELETE ON TABLE "order_access_token" FROM app;
	END IF;
END
$$;