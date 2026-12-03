import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Clock } from "@/lib/time";
import type * as schema from "./schema";

export type AppDatabase = NodePgDatabase<typeof schema>;

export type DbTransaction = Parameters<
  Parameters<AppDatabase["transaction"]>[0]
>[0];

export type DbExecutor = AppDatabase | DbTransaction;

export interface CommandDeps {
  db?: DbExecutor;
  clock?: Clock;
}
