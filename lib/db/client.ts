import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getEnv } from "@/lib/env";
import * as schema from "./schema";
import type { AppDatabase } from "./types";

export type { AppDatabase } from "./types";

let poolInstance: Pool | undefined;
let dbInstance: AppDatabase | undefined;

export function getPool(): Pool {
  if (!poolInstance) {
    const { DATABASE_URL } = getEnv();
    if (!DATABASE_URL) {
      throw new Error("DATABASE_URL is not configured");
    }
    poolInstance = new Pool({
      connectionString: DATABASE_URL,
      max: 10,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      statement_timeout: 10_000,
    });
  }
  return poolInstance;
}

export function getDb(): AppDatabase {
  if (!dbInstance) {
    dbInstance = drizzle(getPool(), { schema });
  }
  return dbInstance;
}

export async function checkDatabaseHealth(timeoutMs = 2_000): Promise<boolean> {
  const { DATABASE_URL } = getEnv();
  if (!DATABASE_URL) {
    return false;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const queryPromise = getPool().query("SELECT 1");
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("DB health timeout")), timeoutMs);
    });
    await Promise.race([queryPromise, timeoutPromise]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export async function closePool(): Promise<void> {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = undefined;
    dbInstance = undefined;
  }
}
