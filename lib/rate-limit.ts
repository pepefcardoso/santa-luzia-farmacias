import "server-only";
import { and, eq, lt, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { rateLimit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import { systemClock, type Clock } from "@/lib/time";

export interface RateLimitOptions {
  limit: number;
  windowSeconds: number;
}

export interface RateLimitDeps {
  db?: DbExecutor;
  clock?: Clock;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: Date;
  count: number;
}

function getWindowBounds(now: Date, windowSeconds: number): {
  windowStart: Date;
  resetAt: Date;
} {
  const windowMs = windowSeconds * 1_000;
  const startMs = Math.floor(now.getTime() / windowMs) * windowMs;
  return {
    windowStart: new Date(startMs),
    resetAt: new Date(startMs + windowMs),
  };
}

/**
 * Atomically consumes 1 unit from the fixed-window rate limit bucket in PostgreSQL.
 * Safe under concurrency via INSERT ... ON CONFLICT DO UPDATE.
 */
export async function consume(
  key: string,
  options: RateLimitOptions,
  deps?: RateLimitDeps,
): Promise<RateLimitResult> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const { windowStart, resetAt } = getWindowBounds(
    clock.now(),
    options.windowSeconds,
  );

  const [row] = await db
    .insert(rateLimit)
    .values({
      key,
      windowStart,
      count: 1,
    })
    .onConflictDoUpdate({
      target: [rateLimit.key, rateLimit.windowStart],
      set: {
        count: sql`${rateLimit.count} + 1`,
      },
    })
    .returning({ count: rateLimit.count });

  const count = row?.count ?? 1;
  return {
    allowed: count <= options.limit,
    remaining: Math.max(0, options.limit - count),
    resetAt,
    count,
  };
}

/**
 * Checks whether the current window has already reached `limit` without incrementing.
 */
export async function peekRateLimit(
  key: string,
  options: RateLimitOptions,
  deps?: RateLimitDeps,
): Promise<RateLimitResult> {
  const db = deps?.db ?? getDb();
  const clock = deps?.clock ?? systemClock;
  const { windowStart, resetAt } = getWindowBounds(
    clock.now(),
    options.windowSeconds,
  );

  const [row] = await db
    .select({ count: rateLimit.count })
    .from(rateLimit)
    .where(
      and(eq(rateLimit.key, key), eq(rateLimit.windowStart, windowStart)),
    )
    .limit(1);

  const count = row?.count ?? 0;
  return {
    allowed: count < options.limit,
    remaining: Math.max(0, options.limit - count),
    resetAt,
    count,
  };
}

export async function resetRateLimit(
  key: string,
  deps?: Pick<RateLimitDeps, "db">,
): Promise<void> {
  const db = deps?.db ?? getDb();
  await db.delete(rateLimit).where(eq(rateLimit.key, key));
}

export async function pruneExpiredRateLimits(
  olderThan: Date,
  deps?: Pick<RateLimitDeps, "db">,
): Promise<void> {
  const db = deps?.db ?? getDb();
  await db.delete(rateLimit).where(lt(rateLimit.windowStart, olderThan));
}
