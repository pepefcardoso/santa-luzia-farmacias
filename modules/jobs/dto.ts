import type { z } from "zod";
import type { DbExecutor } from "@/lib/db/types";
import type { Clock } from "@/lib/time";
import type { JobStatus } from "./schema";

export type { JobStatus };

export interface JobEnqueueOptions {
  dedupeKey?: string;
  runAt?: Date;
  maxAttempts?: number;
  priority?: number;
}

export interface JobHandlerContext {
  readonly jobId: string;
  readonly name: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly signal: AbortSignal;
  readonly clock: Clock;
}

export interface JobHandlerOptions {
  /** Handler timeout in milliseconds. Defaults to 30_000 (30s). */
  timeoutMs?: number;
}

export type JobHandlerFn<TData = Record<string, unknown>> = (
  data: TData,
  ctx: JobHandlerContext,
) => Promise<void>;

export type JobScheduleEvery = "1m" | "5m" | "15m" | "1h";

export type JobScheduleDefinition =
  | {
      readonly name: string;
      readonly every: JobScheduleEvery;
      readonly data?: Record<string, unknown>;
    }
  | {
      readonly name: string;
      readonly dailyAt: string;
      readonly data?: Record<string, unknown>;
    };

export interface JobRunOnceOptions {
  clock?: Clock;
  workerId?: string;
  db?: DbExecutor;
  maxJobs?: number;
}

export interface JobRunOnceResult {
  claimed: number;
  succeeded: number;
  failed: number;
  reclaimed: number;
}

export interface JobNameStatDto {
  name: string;
  pending: number;
  running: number;
  done: number;
  failed: number;
  lastFinishedAt: string | null;
  lastStatus: JobStatus | null;
}

export interface FailedJobSummaryDto {
  id: string;
  name: string;
  attempts: number;
  maxAttempts: number;
  lastErrorCode: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface JobStatsDto {
  pending: number;
  running: number;
  done: number;
  failed: number;
  oldestPendingAgeSeconds: number | null;
  byName: JobNameStatDto[];
  recentFailed: FailedJobSummaryDto[];
}

export interface JobsHealthDto {
  status: "ok" | "degraded";
  pendingCount: number;
  oldestPendingAgeSeconds: number | null;
}

export interface JobQueue {
  registerHandler<T extends Record<string, unknown>>(
    name: string,
    schema: z.ZodType<T>,
    handler: JobHandlerFn<T>,
    options?: JobHandlerOptions,
  ): void;
  registerSchedule(schedule: JobScheduleDefinition): void;
  enqueue(
    exec: DbExecutor,
    name: string,
    data: Record<string, unknown>,
    options?: JobEnqueueOptions,
  ): Promise<{ id: string | null; deduped: boolean }>;
  runOnce(options?: JobRunOnceOptions): Promise<JobRunOnceResult>;
  tickScheduler(options?: {
    clock?: Clock;
    db?: DbExecutor;
  }): Promise<{ enqueued: number }>;
  startWorker(): void;
  stopWorker(options?: { timeoutMs?: number }): Promise<void>;
  getJobStats(options?: {
    db?: DbExecutor;
    clock?: Clock;
  }): Promise<JobStatsDto>;
}
