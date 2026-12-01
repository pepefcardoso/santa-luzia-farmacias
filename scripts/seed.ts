import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { auditLog, domainEvent } from "@/lib/db/schema";

export class ProductionSeedForbiddenError extends Error {
  constructor() {
    super("Refusing to run synthetic seed when NODE_ENV=production.");
    this.name = "ProductionSeedForbiddenError";
  }
}

export function assertSeedAllowed(nodeEnv: string | undefined): void {
  if (nodeEnv === "production") {
    throw new ProductionSeedForbiddenError();
  }
}

export async function runSeed(options?: {
  nodeEnv?: string;
  databaseUrl?: string;
}): Promise<void> {
  assertSeedAllowed(options?.nodeEnv ?? process.env.NODE_ENV);

  const connectionString = options?.databaseUrl ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required to run seed.");
  }

  const pool = new Pool({ connectionString, max: 2 });
  try {
    const db = drizzle(pool);
    await db.insert(auditLog).values({
      actorId: "seed-script",
      actorRole: "system",
      action: "seed.initialized",
      entityType: "system",
      entityId: "synthetic-dev",
      payload: { synthetic: true },
    });

    await db.insert(domainEvent).values({
      eventType: "system.seeded",
      aggregateType: "system",
      aggregateId: "synthetic-dev",
      payload: { synthetic: true },
    });
  } finally {
    await pool.end();
  }
}

const isMain =
  typeof process.argv[1] === "string" &&
  process.argv[1].replace(/\\/g, "/").endsWith("scripts/seed.ts");

if (isMain) {
  runSeed()
    .then(() => {
      console.log("Synthetic seed completed.");
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
