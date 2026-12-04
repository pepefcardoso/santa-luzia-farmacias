import { Pool } from "pg";

export interface BootstrapRolesOptions {
  migratorUrl: string;
  appPassword: string;
}

/**
 * Ensures the least-privilege `app` role exists and has DML-only default privileges
 * in `public` schema, matching `docker/db/init/01-roles.sh`.
 * Safe to run idempotently in CI (`integration`, `e2e`) and local dev.
 */
export async function bootstrapDatabaseRoles(
  pool: Pool,
  appPassword: string,
): Promise<void> {
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app') THEN
        CREATE ROLE app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
      END IF;
    END
    $$;
  `);
  await pool.query(
    `ALTER ROLE app WITH PASSWORD '${appPassword.replace(/'/g, "''")}';`,
  );
  await pool.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC;");
  await pool.query("REVOKE CREATE ON SCHEMA public FROM app;");
  await pool.query("GRANT USAGE ON SCHEMA public TO app;");
  await pool.query(
    "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app;",
  );
  await pool.query(
    "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app;",
  );
}

async function runCli(): Promise<void> {
  const migratorUrl = process.env.DATABASE_MIGRATOR_URL;
  const appPassword = process.env.APP_DB_PASSWORD ?? "test_app_password";

  if (!migratorUrl) {
    throw new Error("DATABASE_MIGRATOR_URL must be set to bootstrap DB roles.");
  }

  const pool = new Pool({ connectionString: migratorUrl, max: 2 });
  try {
    await bootstrapDatabaseRoles(pool, appPassword);
    console.log("Database roles bootstrapped successfully.");
  } finally {
    await pool.end();
  }
}

const isDirectRun =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  process.argv[1].endsWith("db-bootstrap.ts");

if (isDirectRun) {
  runCli().catch((error) => {
    console.error("Failed to bootstrap database roles:", error);
    process.exit(1);
  });
}
