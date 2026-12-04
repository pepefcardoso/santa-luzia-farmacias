import "server-only";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { err, isErr, ok, type Result } from "@/lib/result";
import { systemClock, type Clock } from "@/lib/time";
import {
  authorize,
  type Actor,
  type ForbiddenError,
} from "@/modules/identity/queries";
import type {
  FailedJobSummaryDto,
  JobNameStatDto,
  JobsHealthDto,
  JobStatsDto,
  JobStatus,
} from "./dto";
import { job } from "./schema";

const DEGRADED_PENDING_AGE_SECONDS = 5 * 60; // 5 minutes (F3-00 AC-11)

export async function getJobStats(options?: {
  db?: DbExecutor;
  clock?: Clock;
}): Promise<JobStatsDto> {
  const db = options?.db ?? getDb();
  const now = (options?.clock ?? systemClock).now();

  const [statusRows, oldestPendingRows, byNameRows, failedRows] =
    await Promise.all([
      db
        .select({
          status: job.status,
          count: sql<number>`count(*)::int`,
        })
        .from(job)
        .groupBy(job.status),
      db
        .select({
          oldestRunAt: sql<Date | string | null>`min(${job.runAt})`,
        })
        .from(job)
        .where(and(eq(job.status, "pending"), lt(job.runAt, now))),
      db
        .select({
          name: job.name,
          status: job.status,
          count: sql<number>`count(*)::int`,
          lastFinishedAt: sql<Date | string | null>`max(${job.finishedAt})`,
        })
        .from(job)
        .groupBy(job.name, job.status),
      db
        .select({
          id: job.id,
          name: job.name,
          attempts: job.attempts,
          maxAttempts: job.maxAttempts,
          lastErrorCode: job.lastErrorCode,
          createdAt: job.createdAt,
          finishedAt: job.finishedAt,
        })
        .from(job)
        .where(eq(job.status, "failed"))
        .orderBy(desc(job.finishedAt), desc(job.createdAt))
        .limit(20),
    ]);

  const totals: Record<JobStatus, number> = {
    pending: 0,
    running: 0,
    done: 0,
    failed: 0,
  };
  for (const row of statusRows) {
    totals[row.status] = Number(row.count);
  }

  let oldestPendingAgeSeconds: number | null = null;
  const oldestRaw = oldestPendingRows[0]?.oldestRunAt;
  if (oldestRaw) {
    const oldestDate =
      oldestRaw instanceof Date ? oldestRaw : new Date(String(oldestRaw));
    if (!Number.isNaN(oldestDate.getTime())) {
      oldestPendingAgeSeconds = Math.max(
        0,
        Math.floor((now.getTime() - oldestDate.getTime()) / 1_000),
      );
    }
  }

  const nameMap = new Map<string, JobNameStatDto>();
  for (const row of byNameRows) {
    let entry = nameMap.get(row.name);
    if (!entry) {
      entry = {
        name: row.name,
        pending: 0,
        running: 0,
        done: 0,
        failed: 0,
        lastFinishedAt: null,
        lastStatus: null,
      };
      nameMap.set(row.name, entry);
    }
    entry[row.status] = Number(row.count);

    if (row.lastFinishedAt) {
      const finishedDate =
        row.lastFinishedAt instanceof Date
          ? row.lastFinishedAt
          : new Date(String(row.lastFinishedAt));
      if (!Number.isNaN(finishedDate.getTime())) {
        const iso = finishedDate.toISOString();
        if (!entry.lastFinishedAt || iso > entry.lastFinishedAt) {
          entry.lastFinishedAt = iso;
          entry.lastStatus = row.status;
        }
      }
    }
  }

  const byName = Array.from(nameMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  const recentFailed: FailedJobSummaryDto[] = failedRows.map((r) => ({
    id: r.id,
    name: r.name,
    attempts: r.attempts,
    maxAttempts: r.maxAttempts,
    lastErrorCode: r.lastErrorCode,
    createdAt: r.createdAt.toISOString(),
    finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
  }));

  return {
    pending: totals.pending,
    running: totals.running,
    done: totals.done,
    failed: totals.failed,
    oldestPendingAgeSeconds,
    byName,
    recentFailed,
  };
}

/**
 * Admin-only view of job queue statistics for `/admin/sistema/jobs` (F3-00).
 */
export async function getAdminJobsOverview(
  actor: Actor,
  deps?: { db?: DbExecutor; clock?: Clock },
): Promise<Result<JobStatsDto, ForbiddenError>> {
  const authz = authorize(actor, "staff.manage");
  if (isErr(authz)) {
    return err(authz.error);
  }
  const stats = await getJobStats(deps);
  return ok(stats);
}

/**
 * Health check probe for `/api/health?deep=1` (F3-00 AC-11).
 * Reports `degraded` when the oldest due pending job is older than 5 minutes;
 * never fails the overall health check with 503.
 */
export async function getJobsHealthStatus(options?: {
  db?: DbExecutor;
  clock?: Clock;
}): Promise<JobsHealthDto> {
  const db = options?.db ?? getDb();
  const now = (options?.clock ?? systemClock).now();

  const [row] = await db
    .select({
      pendingCount: sql<number>`count(*)::int`,
      oldestRunAt: sql<Date | string | null>`min(${job.runAt})`,
    })
    .from(job)
    .where(and(eq(job.status, "pending"), lt(job.runAt, now)));

  const pendingCount = Number(row?.pendingCount ?? 0);
  let oldestPendingAgeSeconds: number | null = null;
  if (row?.oldestRunAt) {
    const oldestDate =
      row.oldestRunAt instanceof Date
        ? row.oldestRunAt
        : new Date(String(row.oldestRunAt));
    if (!Number.isNaN(oldestDate.getTime())) {
      oldestPendingAgeSeconds = Math.max(
        0,
        Math.floor((now.getTime() - oldestDate.getTime()) / 1_000),
      );
    }
  }

  const status =
    oldestPendingAgeSeconds !== null &&
    oldestPendingAgeSeconds > DEGRADED_PENDING_AGE_SECONDS
      ? "degraded"
      : "ok";

  return {
    status,
    pendingCount,
    oldestPendingAgeSeconds,
  };
}
