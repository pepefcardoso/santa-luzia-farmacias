import "server-only";
import { getDb } from "./client";
import type { AppDatabase, DbTransaction } from "./types";

export interface WithTransactionOptions {
  db?: AppDatabase;
}

export async function withTransaction<T>(
  fn: (tx: DbTransaction) => Promise<T>,
  options?: WithTransactionOptions,
): Promise<T> {
  const db = options?.db ?? getDb();
  return db.transaction(fn);
}
