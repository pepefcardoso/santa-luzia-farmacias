import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, lt, sql } from "drizzle-orm";
import type { Logger } from "pino";
import type { z } from "zod";
import { assertNoSensitiveKeys } from "@/lib/db/audit";
import { getDb } from "@/lib/db/client";
import type { DbExecutor } from "@/lib/db/types";
import { logger as defaultLogger } from "@/lib/logger";
import { captureServerException } from "@/lib/observability";
import { systemClock, type Clock } from "@/lib/time";
import type {
  JobEnqueueOptions,
  JobHandlerFn,
  JobHandlerOptions,
  JobQueue,
  JobRunOnceOptions,
  JobRunOnceResult,
  JobScheduleDefinition,
  JobStatsDto,
} from "./dto";
import { getJobStats } from "./queries";
import { buildScheduleDedupeKey, computeBackoffMs } from "./scheduler";
import { job } from "./schema";

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_SCHEDULER_INTERVAL_MS = 15_000;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_STOP_TIMEOUT_MS = 15_000;
const MAX_PAYLOAD_BYTES = 16 * 1024; // 16 KB (F3-00)

export class JobValidationError extends Error {
  readonly code = "JOB_VALIDATION_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "JobValidationError";
  }
}

class JobTimeoutError extends Error {
  readonly code = "JOB_TIMEOUT";

  constructor(name: string, timeoutMs: number) {
    super(`Job "${name}" timed out after ${timeoutMs}ms`);
    this.name = "JobTimeoutError";
  }
}

interface RegisteredHandler {
  schema: z.ZodType<Record<string, unknown>>;
  handler: JobHandlerFn<Record<string, unknown>>;
  timeoutMs: number;
}

interface ClaimedJobRow {
  id: string;
  name: string;
  data: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

export interface CreateJobQueueOptions {
  db?: DbExecutor;
  clock?: Clock;
  logger?: Logger;
  captureException?: (
    error: unknown,
    context?: { tags?: Record<string, string> },
  ) => Promise<unknown>;
  pollIntervalMs?: number;
  schedulerIntervalMs?: number;
  concurrency?: number;
  workerId?: string;
}

function extractSafeErrorCode(error: unknown): string {
  if (error instanceof JobTimeoutError) {
    return error.code;
  }
  if (error instanceof Error) {
    const raw =
      "code" in error && typeof error.code === "string"
        ? error.code
        : error.name || "JOB_ERROR";
    return raw.replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 64) || "JOB_ERROR";
  }
  return "JOB_ERROR";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export function createJobQueue(options?: CreateJobQueueOptions): JobQueue {
  const handlers = new Map<string, RegisteredHandler>();
  const schedules: JobScheduleDefinition[] = [];
  const defaultClock = options?.clock ?? systemClock;
  const log = options?.logger ?? defaultLogger;
  const captureEx = options?.captureException ?? captureServerException;
  const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const schedulerIntervalMs =
    options?.schedulerIntervalMs ?? DEFAULT_SCHEDULER_INTERVAL_MS;
  const concurrency = Math.max(1, options?.concurrency ?? DEFAULT_CONCURRENCY);
  const defaultWorkerId =
    options?.workerId ?? `web-${process.pid}-${randomUUID().slice(0, 8)}`;

  const activeJobs = new Set<Promise<void>>();
  let running = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let schedulerTimer: ReturnType<typeof setInterval> | null = null;
  let pollInProgress = false;

  const getExecutor = (override?: DbExecutor): DbExecutor =>
    override ?? options?.db ?? getDb();

  function registerHandler<T extends Record<string, unknown>>(
    name: string,
    schema: z.ZodType<T>,
    handler: JobHandlerFn<T>,
    handlerOpts?: JobHandlerOptions,
  ): void {
    const timeoutMs = Math.max(100, handlerOpts?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    handlers.set(name, {
      schema: schema as unknown as z.ZodType<Record<string, unknown>>,
      handler: handler as unknown as JobHandlerFn<Record<string, unknown>>,
      timeoutMs,
    });
  }

  function registerSchedule(schedule: JobScheduleDefinition): void {
    if ("dailyAt" in schedule && !/^\d{2}:\d{2}$/.test(schedule.dailyAt)) {
      throw new JobValidationError(
        `Invalid dailyAt format "${schedule.dailyAt}" (expected HH:MM).`,
      );
    }
    const existingIdx = schedules.findIndex((s) => s.name === schedule.name);
    if (existingIdx >= 0) {
      schedules[existingIdx] = schedule;
    } else {
      schedules.push(schedule);
    }
  }

  async function enqueue(
    exec: DbExecutor,
    name: string,
    data: Record<string, unknown>,
    enqueueOpts?: JobEnqueueOptions,
  ): Promise<{ id: string | null; deduped: boolean }> {
    const reg = handlers.get(name);
    if (!reg) {
      throw new JobValidationError(
        `No handler/schema registered for job "${name}".`,
      );
    }

    const parsed = reg.schema.safeParse(data);
    if (!parsed.success) {
      throw new JobValidationError(
        `Invalid payload for job "${name}": ${parsed.error.issues[0]?.message ?? "schema mismatch"}`,
      );
    }

    // F3-00 AC-7: forbid sensitive keys (email, token, password, cpf) and PII values
    assertNoSensitiveKeys(parsed.data);

    // F3-00: cap serialized payload size to 16 KB
    const payloadBytes = Buffer.byteLength(JSON.stringify(parsed.data), "utf8");
    if (payloadBytes > MAX_PAYLOAD_BYTES) {
      throw new JobValidationError(
        `Payload for job "${name}" exceeds 16 KB limit (${payloadBytes} bytes).`,
      );
    }

    const runAt = enqueueOpts?.runAt ?? defaultClock.now();
    const maxAttempts = Math.max(
      1,
      Math.min(20, enqueueOpts?.maxAttempts ?? 3),
    );
    const priority = Math.trunc(enqueueOpts?.priority ?? 0);

    const baseQuery = exec.insert(job).values({
      name,
      data: parsed.data,
      status: "pending",
      priority,
      runAt,
      attempts: 0,
      maxAttempts,
      dedupeKey: enqueueOpts?.dedupeKey ?? null,
    });

    const rows = enqueueOpts?.dedupeKey
      ? await baseQuery
          .onConflictDoNothing({ target: job.dedupeKey })
          .returning({ id: job.id })
      : await baseQuery.returning({ id: job.id });

    if (rows.length === 0) {
      return { id: null, deduped: true };
    }
    return { id: rows[0]!.id, deduped: false };
  }

  async function reclaimStaleJobs(
    db: DbExecutor,
    now: Date,
  ): Promise<number> {
    let reclaimed = 0;

    // Group registered job names by their timeoutMs to minimize queries
    const namesByTimeout = new Map<number, string[]>();
    for (const [name, reg] of handlers.entries()) {
      const list = namesByTimeout.get(reg.timeoutMs) ?? [];
      list.push(name);
      namesByTimeout.set(reg.timeoutMs, list);
    }

    for (const [timeoutMs, names] of namesByTimeout.entries()) {
      const cutoff = new Date(now.getTime() - timeoutMs * 2);
      for (const name of names) {
        const rows = await db
          .update(job)
          .set({
            status: "pending",
            lockedAt: null,
            lockedBy: null,
          })
          .where(
            and(
              eq(job.status, "running"),
              eq(job.name, name),
              lt(job.lockedAt, cutoff),
            ),
          )
          .returning({ id: job.id });
        reclaimed += rows.length;
      }
    }

    return reclaimed;
  }

  async function executeClaimedJob(
    db: DbExecutor,
    row: ClaimedJobRow,
    clock: Clock,
  ): Promise<boolean> {
    const reg = handlers.get(row.name);
    if (!reg) {
      const now = clock.now();
      await db
        .update(job)
        .set({
          status: "failed",
          finishedAt: now,
          lockedAt: null,
          lockedBy: null,
          lastErrorCode: "UNREGISTERED_HANDLER",
        })
        .where(eq(job.id, row.id));
      return false;
    }

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;

    try {
      const parsed = reg.schema.parse(row.data);
      const handlerPromise = reg.handler(parsed, {
        jobId: row.id,
        name: row.name,
        attempts: row.attempts,
        maxAttempts: row.max_attempts,
        signal: controller.signal,
        clock,
      });

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new JobTimeoutError(row.name, reg.timeoutMs));
        }, reg.timeoutMs);
        timer.unref?.();
      });

      await Promise.race([handlerPromise, timeoutPromise]);

      await db
        .update(job)
        .set({
          status: "done",
          finishedAt: clock.now(),
          lockedAt: null,
          lockedBy: null,
          lastErrorCode: null,
        })
        .where(eq(job.id, row.id));

      return true;
    } catch (error) {
      const now = clock.now();
      const errorCode = extractSafeErrorCode(error);

      if (row.attempts < row.max_attempts) {
        const nextRunAt = new Date(
          now.getTime() + computeBackoffMs(row.attempts),
        );
        await db
          .update(job)
          .set({
            status: "pending",
            runAt: nextRunAt,
            lockedAt: null,
            lockedBy: null,
            lastErrorCode: errorCode,
          })
          .where(eq(job.id, row.id));

        log.warn(
          {
            jobId: row.id,
            jobName: row.name,
            attempts: row.attempts,
            maxAttempts: row.max_attempts,
            errorCode,
          },
          "Job failed; rescheduled with backoff",
        );
      } else {
        await db
          .update(job)
          .set({
            status: "failed",
            finishedAt: now,
            lockedAt: null,
            lockedBy: null,
            lastErrorCode: errorCode,
          })
          .where(eq(job.id, row.id));

        log.error(
          {
            jobId: row.id,
            jobName: row.name,
            attempts: row.attempts,
            maxAttempts: row.max_attempts,
            errorCode,
          },
          "Job exhausted max_attempts and failed permanently",
        );

        await captureEx(error, {
          tags: {
            jobName: row.name,
            jobId: row.id,
            errorCode,
          },
        });
      }

      return false;
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async function runOnce(runOpts?: JobRunOnceOptions): Promise<JobRunOnceResult> {
    const db = getExecutor(runOpts?.db);
    const clock = runOpts?.clock ?? defaultClock;
    const workerId = runOpts?.workerId ?? defaultWorkerId;
    const limit = Math.max(1, runOpts?.maxJobs ?? concurrency);
    const now = clock.now();

    const reclaimed = await reclaimStaleJobs(db, now);

    const claimedResult = await db.execute(sql`
      UPDATE "job"
      SET
        "status" = 'running',
        "locked_at" = ${now},
        "locked_by" = ${workerId},
        "attempts" = "attempts" + 1
      WHERE "id" IN (
        SELECT "id"
        FROM "job"
        WHERE "status" = 'pending' AND "run_at" <= ${now}
        ORDER BY "priority" DESC, "run_at" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id", "name", "data", "attempts", "max_attempts"
    `);

    const rows = (claimedResult.rows ?? []) as unknown as ClaimedJobRow[];
    if (rows.length === 0) {
      return { claimed: 0, succeeded: 0, failed: 0, reclaimed };
    }

    let succeeded = 0;
    let failed = 0;

    const promises = rows.map((row) => {
      const p = executeClaimedJob(db, row, clock).then((ok) => {
        if (ok) succeeded += 1;
        else failed += 1;
      });
      activeJobs.add(p);
      void p.finally(() => {
        activeJobs.delete(p);
      });
      return p;
    });

    await Promise.all(promises);

    return {
      claimed: rows.length,
      succeeded,
      failed,
      reclaimed,
    };
  }

  async function tickScheduler(tickOpts?: {
    clock?: Clock;
    db?: DbExecutor;
  }): Promise<{ enqueued: number }> {
    const db = getExecutor(tickOpts?.db);
    const clock = tickOpts?.clock ?? defaultClock;
    const now = clock.now();
    let enqueued = 0;

    for (const schedule of schedules) {
      const dedupeKey = buildScheduleDedupeKey(schedule, now);
      if (!dedupeKey) {
        continue;
      }
      const res = await enqueue(db, schedule.name, schedule.data ?? {}, {
        dedupeKey,
        runAt: now,
      });
      if (!res.deduped) {
        enqueued += 1;
      }
    }

    return { enqueued };
  }

  function scheduleNextPoll(delayMs: number): void {
    if (!running) return;
    pollTimer = setTimeout(() => {
      void pollCycle();
    }, delayMs);
    pollTimer.unref?.();
  }

  async function pollCycle(): Promise<void> {
    if (!running || pollInProgress) return;
    pollInProgress = true;
    let claimed = 0;
    try {
      const res = await runOnce();
      claimed = res.claimed;
    } catch (error) {
      log.error(
        { errorCode: extractSafeErrorCode(error) },
        "Job worker poll cycle failed",
      );
    } finally {
      pollInProgress = false;
      if (running) {
        // Immediate re-poll if work was found (F3-00)
        scheduleNextPoll(claimed > 0 ? 0 : pollIntervalMs);
      }
    }
  }

  function startWorker(): void {
    if (running) return;
    running = true;
    log.info({ workerId: defaultWorkerId }, "Job worker started");

    scheduleNextPoll(pollIntervalMs);

    schedulerTimer = setInterval(() => {
      if (!running) return;
      void tickScheduler().catch((error) => {
        log.error(
          { errorCode: extractSafeErrorCode(error) },
          "Job scheduler tick failed",
        );
      });
    }, schedulerIntervalMs);
    schedulerTimer.unref?.();
  }

  async function stopWorker(stopOpts?: { timeoutMs?: number }): Promise<void> {
    running = false;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (schedulerTimer) {
      clearInterval(schedulerTimer);
      schedulerTimer = null;
    }

    if (activeJobs.size > 0) {
      const timeoutMs = stopOpts?.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
      await Promise.race([
        Promise.allSettled(Array.from(activeJobs)),
        sleep(timeoutMs),
      ]);
    }

    log.info({ workerId: defaultWorkerId }, "Job worker stopped");
  }

  async function stats(statsOpts?: {
    db?: DbExecutor;
    clock?: Clock;
  }): Promise<JobStatsDto> {
    return getJobStats({
      db: getExecutor(statsOpts?.db),
      clock: statsOpts?.clock ?? defaultClock,
    });
  }

  return {
    registerHandler,
    registerSchedule,
    enqueue,
    runOnce,
    tickScheduler,
    startWorker,
    stopWorker,
    getJobStats: stats,
  };
}

export const defaultJobQueue = createJobQueue();
