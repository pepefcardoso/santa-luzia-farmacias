import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: ["./lib/db/schema.ts", "./modules/*/schema.ts"],
  out: "./drizzle",
  strict: true,
  verbose: true,
  dbCredentials: {
    url:
      process.env.DATABASE_MIGRATOR_URL ??
      process.env.DATABASE_URL ??
      "postgres://migrator:dev_migrator_password@127.0.0.1:5432/santaluzia_dev",
  },
});
