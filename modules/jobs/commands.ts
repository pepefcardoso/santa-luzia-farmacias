import "server-only";
import { and, eq, inArray, lt, or } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { rateLimit } from "@/lib/db/schema";
import type { DbExecutor } from "@/lib/db/types";
import type {
  JobEnqueueOptions,
  JobHandlerFn,
  JobHandlerOptions,
  JobQueue,
  JobRunOnceOptions,
  JobRunOnceResult,
  JobScheduleDefinition,
} from "./dto";
import { createJobQueue, defaultJobQueue, JobValidationError } from "./queue";
import { job } from "./schema";

export { createJobQueue, defaultJobQueue, JobValidationError };

export function registerHandler<T extends Record<string, unknown>>(
  name: string,
  schema: z.ZodType<T>,
  handler: JobHandlerFn<T>,
  options?: JobHandlerOptions,
): void {
  defaultJobQueue.registerHandler(name, schema, handler, options);
}

export function registerSchedule(schedule: JobScheduleDefinition): void {
  defaultJobQueue.registerSchedule(schedule);
}

export async function enqueue(
  exec: DbExecutor,
  name: string,
  data: Record<string, unknown>,
  options?: JobEnqueueOptions,
): Promise<{ id: string | null; deduped: boolean }> {
  return defaultJobQueue.enqueue(exec, name, data, options);
}

export async function runOnce(
  options?: JobRunOnceOptions,
): Promise<JobRunOnceResult> {
  return defaultJobQueue.runOnce(options);
}

export async function tickScheduler(options?: {
  clock?: import("@/lib/time").Clock;
  db?: DbExecutor;
}): Promise<{ enqueued: number }> {
  return defaultJobQueue.tickScheduler(options);
}

export function startWorker(): void {
  defaultJobQueue.startWorker();
}

export async function stopWorker(options?: {
  timeoutMs?: number;
}): Promise<void> {
  return defaultJobQueue.stopWorker(options);
}

const emptyPayloadSchema = z.object({}).strict();

const DONE_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const FAILED_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const MAINTENANCE_JOB_ARCHIVE_RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;
const RATE_LIMIT_RETENTION_MS = 24 * 60 * 60 * 1_000;

/**
 * Deletes old finished/failed jobs (> 90 days, replacing the legacy `email_outbox` concept
 * since emails use the `job` table per `data-model.md`) and expired `rate_limit` windows (> 24h)
 * in batches (F3a-06).
 */
export async function purgeOldJobsAndRateLimits(deps?: {
  db?: DbExecutor;
  clock?: import("@/lib/time").Clock;
  batchSize?: number;
}): Promise<{ deletedJobsCount: number; deletedRateLimitsCount: number }> {
  const db = deps?.db ?? getDb();
  const nowMs = (deps?.clock ?? (await import("@/lib/time")).systemClock)
    .now()
    .getTime();
  const batchSize = deps?.batchSize ?? 200;
  const jobsCutoff = new Date(nowMs - MAINTENANCE_JOB_ARCHIVE_RETENTION_MS);
  const rateLimitCutoff = new Date(nowMs - RATE_LIMIT_RETENTION_MS);

  let deletedJobsCount = 0;
  while (true) {
    const batch = await db
      .select({ id: job.id })
      .from(job)
      .where(
        and(
          inArray(job.status, ["done", "failed"]),
          lt(job.finishedAt, jobsCutoff),
        ),
      )
      .limit(batchSize);

    if (batch.length === 0) break;

    const deleted = await db
      .delete(job)
      .where(
        inArray(
          job.id,
          batch.map((r) => r.id),
        ),
      )
      .returning({ id: job.id });

    deletedJobsCount += deleted.length;
    if (batch.length < batchSize) break;
  }

  const deletedRateLimits = await db
    .delete(rateLimit)
    .where(lt(rateLimit.windowStart, rateLimitCutoff))
    .returning({ key: rateLimit.key });

  return {
    deletedJobsCount,
    deletedRateLimitsCount: deletedRateLimits.length,
  };
}

/**
 * Registers the baseline F3-00 maintenance jobs on a JobQueue instance:
 * - `maintenance.rate_limit_cleanup` (hourly)
 * - `maintenance.heartbeat` (every 1 minute)
 * - `maintenance.job_cleanup` (daily at 03:00 America/Sao_Paulo: 7d done / 30d failed)
 */
export function registerMaintenanceJobs(
  queue: JobQueue = defaultJobQueue,
  deps?: { db?: DbExecutor },
): void {
  queue.registerHandler(
    "maintenance.rate_limit_cleanup",
    emptyPayloadSchema,
    async (_data, ctx) => {
      const db = deps?.db ?? getDb();
      const cutoff = new Date(ctx.clock.now().getTime() - RATE_LIMIT_RETENTION_MS);
      await db.delete(rateLimit).where(lt(rateLimit.windowStart, cutoff));
    },
    { timeoutMs: 30_000 },
  );
  queue.registerSchedule({
    name: "maintenance.rate_limit_cleanup",
    every: "1h",
  });

  queue.registerHandler(
    "maintenance.heartbeat",
    emptyPayloadSchema,
    async () => {
      // Liveness ping recorded by job completion
    },
    { timeoutMs: 10_000 },
  );
  queue.registerSchedule({
    name: "maintenance.heartbeat",
    every: "1m",
  });

  queue.registerHandler(
    "maintenance.job_cleanup",
    emptyPayloadSchema,
    async (_data, ctx) => {
      const db = deps?.db ?? getDb();
      const nowMs = ctx.clock.now().getTime();
      const doneCutoff = new Date(nowMs - DONE_RETENTION_MS);
      const failedCutoff = new Date(nowMs - FAILED_RETENTION_MS);

      await db
        .delete(job)
        .where(
          or(
            and(eq(job.status, "done"), lt(job.finishedAt, doneCutoff)),
            and(eq(job.status, "failed"), lt(job.finishedAt, failedCutoff)),
          ),
        );
    },
    { timeoutMs: 30_000 },
  );
  queue.registerSchedule({
    name: "maintenance.job_cleanup",
    dailyAt: "03:00",
  });
}
