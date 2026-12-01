import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "@/lib/db/schema";

export interface IntegrationDbContext {
  migratorPool: Pool;
  appPool: Pool;
  appDb: ReturnType<typeof drizzle<typeof schema>>;
  cleanup: () => Promise<void>;
}

/**
 * Connects to PostgreSQL (CI service container or local compose.dev.yaml),
 * ensures the `app` role exists with least privilege, and applies Drizzle migrations.
 */
export async function setupIntegrationDb(): Promise<IntegrationDbContext> {
  const migratorUrl = process.env.DATABASE_MIGRATOR_URL;
  const appUrl = process.env.DATABASE_URL;
  const appPassword = process.env.APP_DB_PASSWORD ?? "test_app_password";

  if (!migratorUrl || !appUrl) {
    throw new Error(
      "DATABASE_MIGRATOR_URL and DATABASE_URL must be set for integration tests.",
    );
  }

  const migratorPool = new Pool({ connectionString: migratorUrl, max: 5 });

  // Ensure `app` role matches docker/db/init/01-roles.sh even in fresh CI service containers
  await migratorPool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
        CREATE ROLE app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
      END IF;
    END
    $$;
  `);
  await migratorPool.query(
    `ALTER ROLE app WITH PASSWORD '${appPassword.replace(/'/g, "''")}';`,
  );
  await migratorPool.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC;");
  await migratorPool.query("REVOKE CREATE ON SCHEMA public FROM app;");
  await migratorPool.query("GRANT USAGE ON SCHEMA public TO app;");
  await migratorPool.query(
    "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app;",
  );
  await migratorPool.query(
    "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app;",
  );

  const migratorDb = drizzle(migratorPool, { schema });
  await migrate(migratorDb, {
    migrationsFolder: resolve(import.meta.dirname, "../../drizzle"),
  });

  const appPool = new Pool({ connectionString: appUrl, max: 5 });
  const appDb = drizzle(appPool, { schema });

  return {
    migratorPool,
    appPool,
    appDb,
    cleanup: async () => {
      await appPool.end();
      await migratorPool.end();
    },
  };
}
